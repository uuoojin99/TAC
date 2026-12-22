//! SCP for servers without the SFTP subsystem. Transfers use the SCP
//! protocol (`scp -f` / `scp -t`); listing and file commands run small
//! POSIX shell commands (`stat -c`, which GNU coreutils and BusyBox have).
//! No resume: SCP always sends whole files.

use async_trait::async_trait;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};

use super::{
    base_name, join, parent, BoxFuture, Capabilities, Entry, EntryKind, FileError, FileProvider,
    ReadStream, Reader, WriteStream, Writer,
};
use crate::transport::ssh::{CommandOutput, SshConnection, SshError};

type Stream = russh::ChannelStream<russh::client::Msg>;

/// Largest listing we read (about 50 000 entries).
const LIST_LIMIT: usize = 8 * 1024 * 1024;

pub struct ScpProvider {
    conn: SshConnection,
}

/// Quotes a value for a POSIX shell.
pub fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

fn ssh_err(e: SshError) -> FileError {
    match e {
        SshError::Timeout => FileError::Io("timed out".into()),
        other => FileError::Io(other.to_string()),
    }
}

/// Maps a failed command to an error from its stderr.
fn command_err(out: &CommandOutput) -> FileError {
    let text = String::from_utf8_lossy(&out.stderr).trim().to_owned();
    let lower = text.to_ascii_lowercase();
    if lower.contains("no such file") {
        FileError::NotFound
    } else if lower.contains("permission denied") || lower.contains("operation not permitted") {
        FileError::PermissionDenied
    } else if lower.contains("file exists") || out.status == Some(EXISTS_STATUS) {
        FileError::Exists
    } else if text.is_empty() {
        FileError::Io(format!("exit status {}", out.status.unwrap_or(255)))
    } else {
        FileError::Io(text)
    }
}

/// Exit status our rename uses when the target exists.
const EXISTS_STATUS: u32 = 17;

impl ScpProvider {
    /// Checks that the server can run the commands SCP mode needs.
    pub async fn open(conn: SshConnection) -> Result<Self, FileError> {
        let p = Self { conn };
        let out = p
            .sh("command -v scp >/dev/null && stat -c %s / >/dev/null")
            .await?;
        if out.status != Some(0) {
            return Err(FileError::Unsupported);
        }
        Ok(p)
    }

    async fn sh(&self, command: &str) -> Result<CommandOutput, FileError> {
        self.conn.run(command, LIST_LIMIT).await.map_err(ssh_err)
    }

    async fn sh_ok(&self, command: &str) -> Result<CommandOutput, FileError> {
        let out = self.sh(command).await?;
        if out.status == Some(0) {
            Ok(out)
        } else {
            Err(command_err(&out))
        }
    }
}

/// Parses `<mode-hex> <size> <mtime> <name>` lines from `stat -c '%f %s %Y %n'`.
fn parse_stat_lines(text: &str) -> Vec<(u32, u64, u64, String)> {
    text.lines()
        .filter_map(|line| {
            let mut parts = line.splitn(4, ' ');
            let mode = u32::from_str_radix(parts.next()?, 16).ok()?;
            let size = parts.next()?.parse().ok()?;
            let mtime = parts.next()?.parse().ok()?;
            let name = parts.next()?.to_owned();
            Some((mode, size, mtime, name))
        })
        .collect()
}

fn kind_of(mode: u32) -> EntryKind {
    match mode & 0o170000 {
        0o040000 => EntryKind::Dir,
        0o100000 => EntryKind::File,
        0o120000 => EntryKind::Link,
        _ => EntryKind::Other,
    }
}

/// Builds entries from the plain and the link-following `stat` output.
fn entries(dir: &str, own: &str, followed: &str) -> Vec<Entry> {
    let targets: std::collections::HashMap<String, (u32, u64)> = parse_stat_lines(followed)
        .into_iter()
        .map(|(m, s, _, n)| (n, (m, s)))
        .collect();
    parse_stat_lines(own)
        .into_iter()
        .filter(|(_, _, _, n)| n != "." && n != ".." && !n.contains('/'))
        .map(|(mode, size, mtime, name)| {
            let link = kind_of(mode) == EntryKind::Link;
            let (kind, size) = match (link, targets.get(&name)) {
                (true, Some(&(m, s))) => (kind_of(m), s),
                _ => (kind_of(mode), size),
            };
            Entry {
                path: join(dir, &name),
                name,
                kind,
                size,
                modified: Some(mtime),
                mode: Some(mode & 0o7777),
                link,
            }
        })
        .collect()
}

/// Reads one SCP acknowledgement: 0 is OK, 1 and 2 carry an error message.
async fn read_ack(s: &mut Stream) -> Result<(), FileError> {
    let code = s
        .read_u8()
        .await
        .map_err(|e| FileError::Io(e.to_string()))?;
    if code == 0 {
        return Ok(());
    }
    let mut msg = Vec::new();
    loop {
        let b = s
            .read_u8()
            .await
            .map_err(|e| FileError::Io(e.to_string()))?;
        if b == b'\n' || msg.len() > 1024 {
            break;
        }
        msg.push(b);
    }
    let text = String::from_utf8_lossy(&msg).trim().to_owned();
    let lower = text.to_ascii_lowercase();
    Err(if lower.contains("no such file") {
        FileError::NotFound
    } else if lower.contains("permission denied") {
        FileError::PermissionDenied
    } else {
        FileError::Io(text)
    })
}

/// A download: the file's bytes, then a final acknowledgement.
struct ScpRead {
    body: tokio::io::Take<Stream>,
}

impl AsyncRead for ScpRead {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.body).poll_read(cx, buf)
    }
}

impl ReadStream for ScpRead {
    fn finish(self: Box<Self>, ok: bool) -> BoxFuture<'static, Result<(), FileError>> {
        Box::pin(async move {
            // Bytes still expected mean the connection ended early.
            let short = self.body.limit() > 0;
            let mut stream = self.body.into_inner();
            let result = if short {
                Err(FileError::Closed)
            } else if ok {
                let r = read_ack(&mut stream).await;
                let _ = stream.write_all(&[0]).await;
                r
            } else {
                Ok(())
            };
            let _ = stream.shutdown().await;
            result
        })
    }
}

/// An upload: header sent, then the bytes, then a final acknowledgement.
struct ScpWrite {
    stream: Stream,
}

impl AsyncWrite for ScpWrite {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        std::pin::Pin::new(&mut self.stream).poll_write(cx, buf)
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

impl WriteStream for ScpWrite {
    fn finish(mut self: Box<Self>, ok: bool) -> BoxFuture<'static, Result<(), FileError>> {
        Box::pin(async move {
            let result = if ok {
                match self.stream.write_all(&[0]).await {
                    Ok(()) => read_ack(&mut self.stream).await,
                    Err(e) => Err(FileError::Io(e.to_string())),
                }
            } else {
                Ok(())
            };
            let _ = self.stream.shutdown().await;
            result
        })
    }
}

const STAT: &str = "stat -c '%f %s %Y %n'";

#[async_trait]
impl FileProvider for ScpProvider {
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            rename: true,
            chmod: true,
            mkdir: true,
            delete: true,
            resume: false,
        }
    }

    async fn home(&self) -> Result<String, FileError> {
        let out = self.sh_ok("pwd").await?;
        let home = String::from_utf8_lossy(&out.stdout).trim().to_owned();
        Ok(if home.starts_with('/') {
            home
        } else {
            "/".into()
        })
    }

    async fn list(&self, path: &str) -> Result<Vec<Entry>, FileError> {
        let globs = ".[!.]* ..?* *";
        let script = format!(
            "cd -- {dir} || exit 2; {STAT} -- {globs} 2>/dev/null; echo ---; {STAT} -L -- {globs} 2>/dev/null; exit 0",
            dir = quote(path)
        );
        let out = self.sh(&script).await?;
        if out.status != Some(0) {
            return Err(command_err(&out));
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let (own, followed) = text.split_once("---\n").unwrap_or((&text, ""));
        Ok(entries(path, own, followed))
    }

    async fn stat(&self, path: &str) -> Result<Entry, FileError> {
        let q = quote(path);
        let out = self
            .sh_ok(&format!(
                "{STAT} -- {q}; echo ---; {STAT} -L -- {q} 2>/dev/null; exit 0"
            ))
            .await?;
        let text = String::from_utf8_lossy(&out.stdout);
        let (own, followed) = text.split_once("---\n").unwrap_or((&text, ""));
        // `%n` prints the path as given; key the entries by its last part.
        let rename = |s: &str| {
            s.lines()
                .map(|l| match l.splitn(4, ' ').collect::<Vec<_>>().as_slice() {
                    [a, b, c, _] => format!("{a} {b} {c} {}", base_name(path)),
                    _ => l.to_owned(),
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        entries(&parent(path), &rename(own), &rename(followed))
            .into_iter()
            .next()
            .ok_or(FileError::NotFound)
    }

    async fn open_read(&self, path: &str, offset: u64) -> Result<Reader, FileError> {
        if offset > 0 {
            return Err(FileError::Unsupported);
        }
        let mut stream = self
            .conn
            .exec_stream(&format!("scp -f -- {}", quote(path)))
            .await
            .map_err(ssh_err)?;
        let io = |e: std::io::Error| FileError::Io(e.to_string());
        stream.write_all(&[0]).await.map_err(io)?;
        // The header: `C<mode> <size> <name>\n`, or an error (1 or 2).
        let first = stream.read_u8().await.map_err(io)?;
        let mut line = Vec::new();
        loop {
            let b = stream.read_u8().await.map_err(io)?;
            if b == b'\n' || line.len() > 4096 {
                break;
            }
            line.push(b);
        }
        let text = String::from_utf8_lossy(&line).into_owned();
        if first != b'C' {
            let lower = text.to_ascii_lowercase();
            return Err(if lower.contains("no such file") {
                FileError::NotFound
            } else if lower.contains("not a regular file") {
                FileError::Unsupported
            } else {
                FileError::Io(text.trim().to_owned())
            });
        }
        let size: u64 = text
            .split(' ')
            .nth(1)
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| FileError::Io("bad scp header".into()))?;
        stream.write_all(&[0]).await.map_err(io)?;
        Ok(Box::new(ScpRead {
            body: stream.take(size),
        }))
    }

    async fn open_write(&self, path: &str, append: bool, size: u64) -> Result<Writer, FileError> {
        if append {
            return Err(FileError::Unsupported);
        }
        let name = base_name(path);
        if name.is_empty() || name.contains(['\n', '/']) {
            return Err(FileError::Io("name".into()));
        }
        let mut stream = self
            .conn
            .exec_stream(&format!("scp -t -- {}", quote(&parent(path))))
            .await
            .map_err(ssh_err)?;
        let io = |e: std::io::Error| FileError::Io(e.to_string());
        read_ack(&mut stream).await?;
        stream
            .write_all(format!("C0644 {size} {name}\n").as_bytes())
            .await
            .map_err(io)?;
        read_ack(&mut stream).await?;
        Ok(Box::new(ScpWrite { stream }))
    }

    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        self.sh_ok(&format!("mkdir -- {}", quote(path)))
            .await
            .map(|_| ())
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        let to = quote(to);
        self.sh_ok(&format!(
            "if [ -e {to} ] || [ -L {to} ]; then exit {EXISTS_STATUS}; fi; mv -- {} {to}",
            quote(from)
        ))
        .await
        .map(|_| ())
    }

    async fn remove(&self, path: &str, is_dir: bool) -> Result<(), FileError> {
        let command = if is_dir { "rmdir --" } else { "rm -f --" };
        self.sh_ok(&format!("{command} {}", quote(path)))
            .await
            .map(|_| ())
    }

    async fn chmod(&self, path: &str, mode: u32) -> Result<(), FileError> {
        self.sh_ok(&format!("chmod {:o} -- {}", mode & 0o7777, quote(path)))
            .await
            .map(|_| ())
    }

    async fn close(&self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_for_the_shell() {
        assert_eq!(quote("it's"), r"'it'\''s'");
        assert_eq!(quote("$(rm -rf /)"), "'$(rm -rf /)'");
    }

    #[test]
    fn parses_stat_output() {
        let own = "41ed 4096 1700000000 src\n81a4 12 1700000001 a b.txt\na1ff 7 1700000002 link\nbad line\n";
        let followed =
            "41ed 4096 1700000000 src\n81a4 12 1700000001 a b.txt\n41ed 4096 1700000003 link\n";
        let list = entries("/home/me", own, followed);
        assert_eq!(list.len(), 3);
        assert_eq!(list[0].kind, EntryKind::Dir);
        assert_eq!(list[0].mode, Some(0o755));
        assert_eq!(list[1].name, "a b.txt");
        assert_eq!(list[1].path, "/home/me/a b.txt");
        assert_eq!((list[2].kind, list[2].link), (EntryKind::Dir, true));
    }
}
