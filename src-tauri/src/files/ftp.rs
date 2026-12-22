//! FTP and FTPS (explicit `AUTH TLS` or implicit TLS). FTPS always checks
//! the server certificate against the Windows certificate store; there is
//! no switch to turn that off.
//!
//! FTP has one command at a time per connection, so every transfer opens
//! its own connection and the browsing connection stays free.

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use suppaftp::list::{File as ListFile, ListParser, PosixPexQuery};
use suppaftp::tokio::{AsyncRustlsConnector, AsyncRustlsStream, ImplAsyncFtpStream};
use suppaftp::tokio_rustls::TlsConnector;
use suppaftp::types::FileType;
use suppaftp::{FtpError, Mode, Status};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use zeroize::Zeroizing;

use super::{
    base_name, parent, BoxFuture, Capabilities, Entry, EntryKind, FileError, FileProvider,
    ReadStream, Reader, WriteStream, Writer,
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

type Stream = ImplAsyncFtpStream<AsyncRustlsStream>;
type Transfer = suppaftp::tokio::TransferStream<AsyncRustlsStream>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FtpSecurity {
    /// Plain FTP: user name, password and files are not encrypted.
    None,
    /// `AUTH TLS` on the normal port (usually 21).
    Explicit,
    /// TLS from the first byte (usually port 990).
    Implicit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FtpTarget {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub security: FtpSecurity,
    /// Active mode is rarely needed; passive is the default.
    #[serde(default)]
    pub active: bool,
}

impl FtpTarget {
    pub fn validate(&self) -> Result<(), &'static str> {
        let host_ok = !self.host.is_empty()
            && self.host.len() <= 253
            && self
                .host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'));
        if !host_ok {
            return Err("host");
        }
        if self.port == 0 {
            return Err("port");
        }
        if self.user.is_empty()
            || self.user.len() > 255
            || self.user.chars().any(|c| c.is_control())
        {
            return Err("user");
        }
        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum FtpConnectError {
    #[error("could not connect: {0}")]
    Connect(String),
    #[error("timed out")]
    Timeout,
    #[error("login failed")]
    AuthFailed,
    #[error("tls: {0}")]
    Tls(String),
    #[error("{0}")]
    Protocol(String),
}

fn response_text(e: &FtpError) -> String {
    match e {
        FtpError::UnexpectedResponse(r) => r.to_string(),
        other => other.to_string(),
    }
}

fn map_err(e: FtpError) -> FileError {
    match &e {
        FtpError::ConnectionError(_) => FileError::Closed,
        FtpError::UnexpectedResponse(r) if r.status == Status::NotAvailable => FileError::Closed,
        FtpError::UnexpectedResponse(r)
            if matches!(
                r.status,
                Status::NotImplemented | Status::NotImplementedParameter
            ) =>
        {
            FileError::Unsupported
        }
        _ => FileError::Io(response_text(&e)),
    }
}

/// TLS settings: the platform verifier (Windows certificate store, with
/// revocation checks) and the ring crypto provider.
fn tls_connector() -> Result<AsyncRustlsConnector, FtpConnectError> {
    use rustls_platform_verifier::BuilderVerifierExt;
    // ring, like russh: aws-lc-rs needs CMake and NASM to build on Windows.
    // rustls marks it deprecated only for lacking post-quantum key exchange.
    #[allow(deprecated)]
    let provider = rustls::crypto::ring::default_provider();
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
        .with_safe_default_protocol_versions()
        .and_then(|b| b.with_platform_verifier())
        .map_err(|e| FtpConnectError::Tls(e.to_string()))?
        .with_no_client_auth();
    Ok(AsyncRustlsConnector::from(TlsConnector::from(Arc::new(
        config,
    ))))
}

/// Connects and logs in.
pub async fn connect(target: &FtpTarget, password: &str) -> Result<Stream, FtpConnectError> {
    let tcp = tokio::time::timeout(
        CONNECT_TIMEOUT,
        TcpStream::connect((target.host.as_str(), target.port)),
    )
    .await
    .map_err(|_| FtpConnectError::Timeout)?
    .map_err(|e| FtpConnectError::Connect(e.to_string()))?;
    let tls_error = |e: FtpError| match e {
        FtpError::SecureError(d) => FtpConnectError::Tls(d),
        other => FtpConnectError::Protocol(response_text(&other)),
    };
    let setup = async {
        let mut stream = match target.security {
            FtpSecurity::None => Stream::connect_with_stream(tcp)
                .await
                .map_err(|e| FtpConnectError::Protocol(response_text(&e)))?,
            FtpSecurity::Explicit => Stream::connect_with_stream(tcp)
                .await
                .map_err(|e| FtpConnectError::Protocol(response_text(&e)))?
                .into_secure(tls_connector()?, &target.host)
                .await
                .map_err(tls_error)?,
            FtpSecurity::Implicit => {
                Stream::connect_secure_implicit_with_stream(tcp, tls_connector()?, &target.host)
                    .await
                    .map_err(tls_error)?
            }
        };
        if target.active {
            stream = stream.active_mode(CONNECT_TIMEOUT);
        } else {
            stream.set_mode(Mode::Passive);
            // Servers behind NAT often announce a private address for
            // passive mode; use the control connection's address instead.
            stream.set_passive_nat_workaround(true);
        }
        match stream.login(target.user.as_str(), password).await {
            Ok(()) => {}
            Err(FtpError::UnexpectedResponse(r))
                if matches!(r.status, Status::NotLoggedIn | Status::InvalidCredentials) =>
            {
                return Err(FtpConnectError::AuthFailed)
            }
            Err(e) => return Err(FtpConnectError::Protocol(response_text(&e))),
        }
        stream
            .transfer_type(FileType::Binary)
            .await
            .map_err(|e| FtpConnectError::Protocol(response_text(&e)))?;
        Ok(stream)
    };
    tokio::time::timeout(CONNECT_TIMEOUT * 2, setup)
        .await
        .map_err(|_| FtpConnectError::Timeout)?
}

pub struct FtpProvider {
    target: FtpTarget,
    password: Zeroizing<String>,
    control: Mutex<Option<Stream>>,
    mlsd: bool,
}

impl FtpProvider {
    /// Wraps a logged-in connection. The password is kept (in Rust only) to
    /// open a connection per transfer and to reconnect after an idle timeout.
    pub async fn new(target: FtpTarget, password: Zeroizing<String>, mut stream: Stream) -> Self {
        let mlsd = stream
            .feat()
            .await
            .map(|f| f.keys().any(|k| k.eq_ignore_ascii_case("MLST")))
            .unwrap_or(false);
        Self {
            target,
            password,
            control: Mutex::new(Some(stream)),
            mlsd,
        }
    }

    async fn fresh(&self) -> Result<Stream, FileError> {
        connect(&self.target, &self.password)
            .await
            .map_err(|e| FileError::Io(e.to_string()))
    }

    /// Runs a command on the browsing connection, reconnecting once if the
    /// server closed it (idle timeout).
    async fn run<T, F>(&self, f: F) -> Result<T, FileError>
    where
        F: for<'a> Fn(&'a mut Stream) -> BoxFuture<'a, Result<T, FtpError>>,
    {
        let mut guard = self.control.lock().await;
        for attempt in 0..2 {
            if guard.is_none() {
                *guard = Some(self.fresh().await?);
            }
            let stream = guard.as_mut().expect("connected above");
            match f(stream).await {
                Ok(v) => return Ok(v),
                Err(e) => {
                    let err = map_err(e);
                    if err == FileError::Closed && attempt == 0 {
                        *guard = None;
                        continue;
                    }
                    return Err(err);
                }
            }
        }
        Err(FileError::Closed)
    }

    async fn list_raw(&self, path: &str) -> Result<Vec<ListFile>, FileError> {
        let mlsd = self.mlsd;
        let path = path.to_owned();
        let lines = self
            .run(move |s| {
                let path = path.clone();
                Box::pin(async move {
                    if mlsd {
                        s.mlsd(Some(&path)).await
                    } else {
                        s.list(Some(&path)).await
                    }
                })
            })
            .await?;
        Ok(lines
            .iter()
            .filter_map(|l| {
                if mlsd {
                    ListParser::parse_mlsd(l).ok()
                } else {
                    l.parse::<ListFile>().ok()
                }
            })
            .filter(|f| f.name() != "." && f.name() != "..")
            .collect())
    }
}

fn mode_of(f: &ListFile) -> u32 {
    let mut mode = 0;
    for (who, shift) in [
        (PosixPexQuery::Owner, 6),
        (PosixPexQuery::Group, 3),
        (PosixPexQuery::Others, 0),
    ] {
        let bits = (u32::from(f.can_read(who)) << 2)
            | (u32::from(f.can_write(who)) << 1)
            | u32::from(f.can_execute(who));
        mode |= bits << shift;
    }
    mode
}

fn to_entry(dir: &str, f: &ListFile) -> Entry {
    let kind = if f.is_directory() {
        EntryKind::Dir
    } else if f.is_file() {
        EntryKind::File
    } else if f.is_symlink() {
        EntryKind::Link
    } else {
        EntryKind::Other
    };
    let modified = f
        .modified()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_secs())
        .filter(|&s| s > 0 && SystemTime::now() > UNIX_EPOCH + Duration::from_secs(s / 2));
    let mode = mode_of(f);
    Entry {
        name: f.name().to_owned(),
        path: super::join(dir, f.name()),
        kind,
        size: f.size() as u64,
        modified,
        mode: (mode != 0).then_some(mode),
        link: f.is_symlink(),
    }
}

/// A download on its own connection.
struct FtpRead {
    stream: Option<Transfer>,
    conn: Stream,
}

impl AsyncRead for FtpRead {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.stream.as_mut() {
            Some(s) => std::pin::Pin::new(s).poll_read(cx, buf),
            None => std::task::Poll::Ready(Ok(())),
        }
    }
}

impl ReadStream for FtpRead {
    fn finish(mut self: Box<Self>, ok: bool) -> BoxFuture<'static, Result<(), FileError>> {
        Box::pin(async move {
            let stream = self.stream.take();
            let result = match stream {
                Some(s) if ok => s.finish().await.map_err(map_err),
                Some(s) => self.conn.abort(s).await.map(|_| ()).or(Ok(())),
                None => Ok(()),
            };
            let _ = self.conn.quit().await;
            result
        })
    }
}

/// An upload on its own connection.
struct FtpWrite {
    stream: Option<Transfer>,
    conn: Stream,
}

impl AsyncWrite for FtpWrite {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        match self.stream.as_mut() {
            Some(s) => std::pin::Pin::new(s).poll_write(cx, buf),
            None => std::task::Poll::Ready(Err(std::io::ErrorKind::BrokenPipe.into())),
        }
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.stream.as_mut() {
            Some(s) => std::pin::Pin::new(s).poll_flush(cx),
            None => std::task::Poll::Ready(Ok(())),
        }
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        match self.stream.as_mut() {
            Some(s) => std::pin::Pin::new(s).poll_shutdown(cx),
            None => std::task::Poll::Ready(Ok(())),
        }
    }
}

impl WriteStream for FtpWrite {
    fn finish(mut self: Box<Self>, ok: bool) -> BoxFuture<'static, Result<(), FileError>> {
        Box::pin(async move {
            let result = match self.stream.take() {
                Some(s) if ok => s.finish().await.map_err(map_err),
                Some(s) => self.conn.abort(s).await.map(|_| ()).or(Ok(())),
                None => Ok(()),
            };
            let _ = self.conn.quit().await;
            result
        })
    }
}

#[async_trait]
impl FileProvider for FtpProvider {
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            rename: true,
            // SITE CHMOD works on most Unix servers; others answer with an error.
            chmod: true,
            mkdir: true,
            delete: true,
            resume: true,
        }
    }

    async fn home(&self) -> Result<String, FileError> {
        self.run(|s| Box::pin(s.pwd())).await
    }

    async fn list(&self, path: &str) -> Result<Vec<Entry>, FileError> {
        Ok(self
            .list_raw(path)
            .await?
            .iter()
            .map(|f| to_entry(path, f))
            .collect())
    }

    async fn stat(&self, path: &str) -> Result<Entry, FileError> {
        let name = base_name(path);
        let dir = parent(path);
        self.list_raw(&dir)
            .await?
            .iter()
            .find(|f| f.name() == name)
            .map(|f| to_entry(&dir, f))
            .ok_or(FileError::NotFound)
    }

    async fn open_read(&self, path: &str, offset: u64) -> Result<Reader, FileError> {
        let mut conn = self.fresh().await?;
        if offset > 0 {
            let offset = usize::try_from(offset).map_err(|_| FileError::Unsupported)?;
            conn.resume_transfer(offset).await.map_err(map_err)?;
        }
        let stream = conn.retr_as_stream(path).await.map_err(map_err)?;
        Ok(Box::new(FtpRead {
            stream: Some(stream),
            conn,
        }))
    }

    async fn open_write(&self, path: &str, append: bool, _size: u64) -> Result<Writer, FileError> {
        let mut conn = self.fresh().await?;
        let stream = if append {
            conn.append_with_stream(path).await
        } else {
            conn.put_with_stream(path).await
        }
        .map_err(map_err)?;
        Ok(Box::new(FtpWrite {
            stream: Some(stream),
            conn,
        }))
    }

    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        let path = path.to_owned();
        self.run(move |s| {
            let path = path.clone();
            Box::pin(async move { s.mkdir(&path).await })
        })
        .await
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        if self.stat(to).await.is_ok() {
            return Err(FileError::Exists);
        }
        let (from, to) = (from.to_owned(), to.to_owned());
        self.run(move |s| {
            let (from, to) = (from.clone(), to.clone());
            Box::pin(async move { s.rename(&from, &to).await })
        })
        .await
    }

    async fn remove(&self, path: &str, is_dir: bool) -> Result<(), FileError> {
        let path = path.to_owned();
        self.run(move |s| {
            let path = path.clone();
            Box::pin(async move {
                if is_dir {
                    s.rmdir(&path).await
                } else {
                    s.rm(&path).await
                }
            })
        })
        .await
    }

    async fn chmod(&self, path: &str, mode: u32) -> Result<(), FileError> {
        let command = format!("CHMOD {:o} {path}", mode & 0o7777);
        self.run(move |s| {
            let command = command.clone();
            Box::pin(async move { s.site(command).await.map(|_| ()) })
        })
        .await
    }

    async fn close(&self) {
        if let Some(mut s) = self.control.lock().await.take() {
            let _ = s.quit().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_targets() {
        let t = FtpTarget {
            host: "ftp.example.com".into(),
            port: 21,
            user: "me".into(),
            security: FtpSecurity::Explicit,
            active: false,
        };
        assert!(t.validate().is_ok());
        assert!(FtpTarget {
            host: "a b".into(),
            ..t.clone()
        }
        .validate()
        .is_err());
        assert!(FtpTarget {
            port: 0,
            ..t.clone()
        }
        .validate()
        .is_err());
        assert!(FtpTarget {
            user: "a\nb".into(),
            ..t
        }
        .validate()
        .is_err());
    }

    #[test]
    fn parses_listings() {
        let unix: ListFile = "drwxr-x---  2 me staff 4096 Nov  5 13:01 photos"
            .parse()
            .unwrap();
        let e = to_entry("/home", &unix);
        assert_eq!(e.kind, EntryKind::Dir);
        assert_eq!(e.path, "/home/photos");
        assert_eq!(e.mode, Some(0o750));
        let dos: ListFile = "10-23-24  03:25PM              1024 report.txt"
            .parse()
            .unwrap();
        let e = to_entry("/", &dos);
        assert_eq!(
            (e.kind, e.size, e.path.as_str()),
            (EntryKind::File, 1024, "/report.txt")
        );
        let mlsx =
            ListParser::parse_mlsd("type=file;size=12;modify=20240101120000;UNIX.mode=0644; a.txt")
                .unwrap();
        assert_eq!(to_entry("/x", &mlsx).size, 12);
    }
}
