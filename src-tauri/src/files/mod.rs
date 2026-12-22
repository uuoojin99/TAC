//! File protocols live behind [`FileProvider`], the file-side counterpart of
//! `TerminalTransport`. The file panel and transfers only see this trait, so
//! SCP and FTP (stage 8) are new implementations and no UI changes.

pub mod ftp;
pub mod scp;
pub mod sftp;
pub mod transfer;

use async_trait::async_trait;
use serde::Serialize;
use std::future::Future;
use std::pin::Pin;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    File,
    Dir,
    Link,
    Other,
}

/// One file or folder, for display. Paths use `/`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub kind: EntryKind,
    pub size: u64,
    /// Seconds since 1970, when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<u64>,
    /// Unix permission bits (`0o755`), when the protocol has them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<u32>,
    /// A symbolic link (`kind` is what it points to, when known).
    pub link: bool,
}

/// What a provider can do beyond listing and transfers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub rename: bool,
    pub chmod: bool,
    pub mkdir: bool,
    pub delete: bool,
    /// Can resume a transfer from an offset (stage 8).
    pub resume: bool,
}

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum FileError {
    #[error("not found")]
    NotFound,
    #[error("permission denied")]
    PermissionDenied,
    #[error("already exists")]
    Exists,
    #[error("not supported")]
    Unsupported,
    #[error("connection closed")]
    Closed,
    #[error("{0}")]
    Io(String),
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// A remote file being read. `finish` ends the transfer (FTP reads the
/// server's reply here); `ok` is false when the copy failed or was cancelled.
pub trait ReadStream: AsyncRead + Send + Unpin {
    fn finish(self: Box<Self>, _ok: bool) -> BoxFuture<'static, Result<(), FileError>> {
        Box::pin(async { Ok(()) })
    }
}

/// A remote file being written. `finish` flushes and closes it.
pub trait WriteStream: AsyncWrite + Send + Unpin {
    fn finish(self: Box<Self>, ok: bool) -> BoxFuture<'static, Result<(), FileError>>;
}

pub type Reader = Box<dyn ReadStream>;
pub type Writer = Box<dyn WriteStream>;

/// `finish` for writers that only need shutting down.
pub fn shutdown_writer<W: AsyncWrite + Send + Unpin + 'static>(
    mut w: Box<W>,
    ok: bool,
) -> BoxFuture<'static, Result<(), FileError>> {
    Box::pin(async move {
        let r = w.shutdown().await;
        if ok {
            r.map_err(|e| FileError::Io(e.to_string()))
        } else {
            Ok(())
        }
    })
}

#[async_trait]
pub trait FileProvider: Send + Sync {
    fn capabilities(&self) -> Capabilities;
    /// The folder the panel starts in (usually the user's home).
    async fn home(&self) -> Result<String, FileError>;
    /// Entries of a folder, without `.` and `..`.
    async fn list(&self, path: &str) -> Result<Vec<Entry>, FileError>;
    async fn stat(&self, path: &str) -> Result<Entry, FileError>;
    /// Reads a file from `offset`.
    async fn open_read(&self, path: &str, offset: u64) -> Result<Reader, FileError>;
    /// Writes a file of `size` bytes (SCP needs it up front). With `append`,
    /// keeps what is there (resume); otherwise creates or truncates.
    async fn open_write(&self, path: &str, append: bool, size: u64) -> Result<Writer, FileError>;
    async fn mkdir(&self, path: &str) -> Result<(), FileError>;
    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError>;
    /// Removes a file, or an empty folder.
    async fn remove(&self, path: &str, is_dir: bool) -> Result<(), FileError>;
    async fn chmod(&self, path: &str, mode: u32) -> Result<(), FileError>;
    async fn close(&self);
}

/// Joins a folder and a name with `/`.
pub fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

/// The folder above `path` (`/` stays `/`).
pub fn parent(path: &str) -> String {
    let trimmed = path.trim_end_matches('/');
    match trimmed.rfind('/') {
        Some(0) | None => "/".into(),
        Some(i) => trimmed[..i].into(),
    }
}

/// Last part of a path.
pub fn base_name(path: &str) -> &str {
    path.trim_end_matches('/').rsplit('/').next().unwrap_or("")
}

/// A remote path from the view: not empty, no NUL, bounded.
pub fn check_remote(path: &str) -> Result<(), &'static str> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        return Err("path");
    }
    Ok(())
}

/// A single file or folder name: no separators, not `.` or `..`.
pub fn check_name(name: &str) -> Result<(), &'static str> {
    let bad = name.is_empty()
        || name.len() > 255
        || name == "."
        || name == ".."
        || name.contains(['/', '\0']);
    if bad {
        Err("name")
    } else {
        Ok(())
    }
}

/// A remote name made safe for a Windows file name: reserved characters
/// become `_`, reserved device names get a `_` prefix, trailing dots and
/// spaces are removed.
pub fn windows_name(name: &str) -> Option<String> {
    let mut out: String = name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    while out.ends_with(['.', ' ']) {
        out.pop();
    }
    if out.is_empty() || out == "." || out == ".." {
        return None;
    }
    let stem = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.len() == 4
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        out.insert(0, '_');
    }
    Some(out)
}

/// `rwxr-xr-x` from permission bits.
pub fn mode_string(mode: u32) -> String {
    let mut s = String::with_capacity(9);
    for shift in [6, 3, 0] {
        let bits = (mode >> shift) & 7;
        s.push(if bits & 4 != 0 { 'r' } else { '-' });
        s.push(if bits & 2 != 0 { 'w' } else { '-' });
        s.push(if bits & 1 != 0 { 'x' } else { '-' });
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths() {
        assert_eq!(join("/home/u", "a"), "/home/u/a");
        assert_eq!(join("/", "a"), "/a");
        assert_eq!(parent("/home/u/"), "/home");
        assert_eq!(parent("/home"), "/");
        assert_eq!(parent("/"), "/");
        assert_eq!(base_name("/var/log/syslog"), "syslog");
        assert!(check_name("a.txt").is_ok());
        assert!(check_name("..").is_err());
        assert!(check_name("a/b").is_err());
        assert!(check_remote("").is_err());
    }

    #[test]
    fn windows_names() {
        assert_eq!(
            windows_name("re:port?.txt").as_deref(),
            Some("re_port_.txt")
        );
        assert_eq!(windows_name("con.log").as_deref(), Some("_con.log"));
        assert_eq!(windows_name("COM1").as_deref(), Some("_COM1"));
        assert_eq!(windows_name("COMMIT").as_deref(), Some("COMMIT"));
        assert_eq!(windows_name("name. ").as_deref(), Some("name"));
        assert_eq!(windows_name(".."), None);
        assert_eq!(mode_string(0o754), "rwxr-xr--");
    }
}
