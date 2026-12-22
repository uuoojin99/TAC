//! SFTP over the SSH connection a terminal already has (no second login).

use async_trait::async_trait;
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::client::fs::File;
use russh_sftp::client::SftpSession;
use russh_sftp::protocol::{FileAttributes, OpenFlags, StatusCode};
use tokio::io::AsyncSeekExt;

use super::{join, Capabilities, Entry, EntryKind, FileError, FileProvider, Reader, Writer};
use crate::transport::ssh::SshConnection;

impl super::ReadStream for File {}

impl super::WriteStream for File {
    fn finish(self: Box<Self>, ok: bool) -> super::BoxFuture<'static, Result<(), FileError>> {
        super::shutdown_writer(self, ok)
    }
}

pub struct SftpProvider {
    session: SftpSession,
}

impl SftpProvider {
    pub async fn open(connection: &SshConnection) -> Result<Self, FileError> {
        let stream = connection
            .open_subsystem("sftp")
            .await
            .map_err(|e| FileError::Io(e.to_string()))?;
        let session = SftpSession::new(stream).await.map_err(map_err)?;
        Ok(Self { session })
    }
}

fn map_err(e: SftpError) -> FileError {
    match e {
        SftpError::Status(s) => match s.status_code {
            StatusCode::NoSuchFile => FileError::NotFound,
            StatusCode::PermissionDenied => FileError::PermissionDenied,
            StatusCode::OpUnsupported => FileError::Unsupported,
            StatusCode::ConnectionLost | StatusCode::NoConnection => FileError::Closed,
            _ => FileError::Io(s.error_message),
        },
        other => FileError::Io(other.to_string()),
    }
}

fn entry(name: String, path: String, attrs: &FileAttributes) -> Entry {
    let kind = if attrs.is_dir() {
        EntryKind::Dir
    } else if attrs.is_symlink() {
        EntryKind::Link
    } else if attrs.is_regular() {
        EntryKind::File
    } else {
        EntryKind::Other
    };
    Entry {
        name,
        path,
        kind,
        size: attrs.len(),
        modified: attrs.mtime.map(u64::from),
        mode: attrs.permissions.map(|p| p & 0o7777),
        link: attrs.is_symlink(),
    }
}

#[async_trait]
impl FileProvider for SftpProvider {
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            rename: true,
            chmod: true,
            mkdir: true,
            delete: true,
            resume: true,
        }
    }

    async fn home(&self) -> Result<String, FileError> {
        self.session
            .canonicalize(".")
            .await
            .map(|s| s.to_string())
            .map_err(map_err)
    }

    async fn list(&self, path: &str) -> Result<Vec<Entry>, FileError> {
        let dir = self.session.read_dir(path).await.map_err(map_err)?;
        let mut out = Vec::new();
        for e in dir {
            let name = e.file_name().to_string();
            if name == "." || name == ".." {
                continue;
            }
            let mut item = entry(name.clone(), join(path, &name), &e.metadata());
            // Show where a link points to: a link to a folder opens like one.
            if item.kind == EntryKind::Link {
                if let Ok(target) = self.session.metadata(item.path.as_str()).await {
                    item.kind = if target.is_dir() {
                        EntryKind::Dir
                    } else {
                        EntryKind::File
                    };
                    item.size = target.len();
                }
            }
            out.push(item);
        }
        Ok(out)
    }

    async fn stat(&self, path: &str) -> Result<Entry, FileError> {
        let attrs = self.session.metadata(path).await.map_err(map_err)?;
        Ok(entry(
            super::base_name(path).to_owned(),
            path.to_owned(),
            &attrs,
        ))
    }

    async fn open_read(&self, path: &str, offset: u64) -> Result<Reader, FileError> {
        let mut file = self.session.open(path).await.map_err(map_err)?;
        if offset > 0 {
            file.seek(std::io::SeekFrom::Start(offset))
                .await
                .map_err(|e| FileError::Io(e.to_string()))?;
        }
        Ok(Box::new(file))
    }

    async fn open_write(&self, path: &str, append: bool, _size: u64) -> Result<Writer, FileError> {
        let flags = if append {
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::APPEND
        } else {
            OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::TRUNCATE
        };
        let mut file = self
            .session
            .open_with_flags(path, flags)
            .await
            .map_err(map_err)?;
        if append {
            // Some servers ignore APPEND; seek to the end to be sure.
            file.seek(std::io::SeekFrom::End(0))
                .await
                .map_err(|e| FileError::Io(e.to_string()))?;
        }
        Ok(Box::new(file))
    }

    async fn mkdir(&self, path: &str) -> Result<(), FileError> {
        self.session.create_dir(path).await.map_err(map_err)
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FileError> {
        if self.session.try_exists(to).await.unwrap_or(false) {
            return Err(FileError::Exists);
        }
        self.session.rename(from, to).await.map_err(map_err)
    }

    async fn remove(&self, path: &str, is_dir: bool) -> Result<(), FileError> {
        if is_dir {
            self.session.remove_dir(path).await.map_err(map_err)
        } else {
            self.session.remove_file(path).await.map_err(map_err)
        }
    }

    async fn chmod(&self, path: &str, mode: u32) -> Result<(), FileError> {
        let current = self.session.metadata(path).await.map_err(map_err)?;
        let kind_bits = current.permissions.unwrap_or(0) & !0o7777;
        let attrs = FileAttributes {
            permissions: Some(kind_bits | (mode & 0o7777)),
            ..FileAttributes::empty()
        };
        self.session
            .set_metadata(path, attrs)
            .await
            .map_err(map_err)
    }

    async fn close(&self) {
        let _ = self.session.close().await;
    }
}
