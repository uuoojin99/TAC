//! Copying between a [`FileProvider`] and the local disk, with progress,
//! cancellation and resume from an offset.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde::Serialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeekExt, AsyncWrite, AsyncWriteExt};

use super::{FileError, FileProvider};

const CHUNK: usize = 64 * 1024;
const PROGRESS_EVERY: Duration = Duration::from_millis(150);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub done: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum TransferError {
    #[error("cancelled")]
    Cancelled,
    #[error("{0}")]
    File(#[from] FileError),
    #[error("local: {0}")]
    Local(String),
}

fn local(e: std::io::Error) -> TransferError {
    TransferError::Local(e.to_string())
}

fn remote_err(e: std::io::Error) -> TransferError {
    TransferError::File(FileError::Io(e.to_string()))
}

/// Copies `reader` to `writer` until EOF, reporting progress. `done` starts
/// at the resume offset. Read and write errors are labelled by `read_err`
/// and `write_err` (local disk or remote).
#[allow(clippy::too_many_arguments)] // all plain inputs of one copy loop
async fn pump(
    reader: &mut (dyn AsyncRead + Send + Unpin),
    writer: &mut (dyn AsyncWrite + Send + Unpin),
    read_err: fn(std::io::Error) -> TransferError,
    write_err: fn(std::io::Error) -> TransferError,
    mut done: u64,
    total: u64,
    cancel: &AtomicBool,
    progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<u64, TransferError> {
    let mut buf = vec![0u8; CHUNK];
    let mut last = Instant::now();
    progress(Progress { done, total });
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(TransferError::Cancelled);
        }
        let n = reader.read(&mut buf).await.map_err(read_err)?;
        if n == 0 {
            break;
        }
        writer.write_all(&buf[..n]).await.map_err(write_err)?;
        done += n as u64;
        if last.elapsed() >= PROGRESS_EVERY {
            last = Instant::now();
            progress(Progress {
                done,
                total: total.max(done),
            });
        }
    }
    writer.flush().await.map_err(write_err)?;
    progress(Progress {
        done,
        total: total.max(done),
    });
    Ok(done)
}

/// Downloads `remote` to `local_path`. With `resume`, continues after the
/// bytes already on disk.
pub async fn download(
    provider: &dyn FileProvider,
    remote: &str,
    local_path: &Path,
    resume: bool,
    cancel: &AtomicBool,
    progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<u64, TransferError> {
    let total = provider.stat(remote).await?.size;
    let offset = if resume && provider.capabilities().resume {
        tokio::fs::metadata(local_path)
            .await
            .map(|m| m.len())
            .unwrap_or(0)
            .min(total)
    } else {
        0
    };
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(offset == 0)
        .open(local_path)
        .await
        .map_err(local)?;
    if offset > 0 {
        file.set_len(offset).await.map_err(local)?;
        file.seek(std::io::SeekFrom::Start(offset))
            .await
            .map_err(local)?;
    }
    let mut reader = provider.open_read(remote, offset).await?;
    let copied = pump(
        &mut reader,
        &mut file,
        remote_err,
        local,
        offset,
        total,
        cancel,
        progress,
    )
    .await;
    let finished = reader.finish(copied.is_ok()).await;
    let done = copied?;
    finished?;
    file.shutdown().await.map_err(local)?;
    Ok(done)
}

/// Uploads `local_path` to `remote`. With `resume`, appends after the bytes
/// the server already has.
pub async fn upload(
    provider: &dyn FileProvider,
    local_path: &Path,
    remote: &str,
    resume: bool,
    cancel: &AtomicBool,
    progress: &(dyn Fn(Progress) + Send + Sync),
) -> Result<u64, TransferError> {
    let total = tokio::fs::metadata(local_path).await.map_err(local)?.len();
    let offset = if resume && provider.capabilities().resume {
        provider
            .stat(remote)
            .await
            .map(|e| e.size)
            .unwrap_or(0)
            .min(total)
    } else {
        0
    };
    let mut file = tokio::fs::File::open(local_path).await.map_err(local)?;
    if offset > 0 {
        file.seek(std::io::SeekFrom::Start(offset))
            .await
            .map_err(local)?;
    }
    let mut writer = provider.open_write(remote, offset > 0, total).await?;
    let copied = pump(
        &mut file,
        &mut writer,
        local,
        remote_err,
        offset,
        total,
        cancel,
        progress,
    )
    .await;
    let finished = writer.finish(copied.is_ok()).await;
    let done = copied?;
    finished?;
    Ok(done)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::files::{Capabilities, Entry, EntryKind, Reader, Writer};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    /// An in-memory provider for tests.
    #[derive(Default)]
    pub struct MemoryProvider {
        pub files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
    }

    impl crate::files::ReadStream for std::io::Cursor<Vec<u8>> {}

    impl crate::files::WriteStream for MemWriter {
        fn finish(
            self: Box<Self>,
            ok: bool,
        ) -> crate::files::BoxFuture<'static, Result<(), FileError>> {
            crate::files::shutdown_writer(self, ok)
        }
    }

    struct MemWriter {
        files: Arc<Mutex<HashMap<String, Vec<u8>>>>,
        path: String,
    }

    impl tokio::io::AsyncWrite for MemWriter {
        fn poll_write(
            self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
            buf: &[u8],
        ) -> std::task::Poll<std::io::Result<usize>> {
            self.files
                .lock()
                .unwrap()
                .entry(self.path.clone())
                .or_default()
                .extend_from_slice(buf);
            std::task::Poll::Ready(Ok(buf.len()))
        }
        fn poll_flush(
            self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }
        fn poll_shutdown(
            self: std::pin::Pin<&mut Self>,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<std::io::Result<()>> {
            std::task::Poll::Ready(Ok(()))
        }
    }

    #[async_trait::async_trait]
    impl FileProvider for MemoryProvider {
        fn capabilities(&self) -> Capabilities {
            Capabilities {
                rename: true,
                chmod: false,
                mkdir: true,
                delete: true,
                resume: true,
            }
        }
        async fn home(&self) -> Result<String, FileError> {
            Ok("/".into())
        }
        async fn list(&self, _: &str) -> Result<Vec<Entry>, FileError> {
            Ok(Vec::new())
        }
        async fn stat(&self, path: &str) -> Result<Entry, FileError> {
            let files = self.files.lock().unwrap();
            let data = files.get(path).ok_or(FileError::NotFound)?;
            Ok(Entry {
                name: path.into(),
                path: path.into(),
                kind: EntryKind::File,
                size: data.len() as u64,
                modified: None,
                mode: None,
                link: false,
            })
        }
        async fn open_read(&self, path: &str, offset: u64) -> Result<Reader, FileError> {
            let data = self
                .files
                .lock()
                .unwrap()
                .get(path)
                .cloned()
                .ok_or(FileError::NotFound)?;
            Ok(Box::new(std::io::Cursor::new(
                data[offset as usize..].to_vec(),
            )))
        }
        async fn open_write(
            &self,
            path: &str,
            append: bool,
            _size: u64,
        ) -> Result<Writer, FileError> {
            if !append {
                self.files.lock().unwrap().insert(path.into(), Vec::new());
            }
            Ok(Box::new(MemWriter {
                files: self.files.clone(),
                path: path.into(),
            }))
        }
        async fn mkdir(&self, _: &str) -> Result<(), FileError> {
            Ok(())
        }
        async fn rename(&self, _: &str, _: &str) -> Result<(), FileError> {
            Ok(())
        }
        async fn remove(&self, path: &str, _: bool) -> Result<(), FileError> {
            self.files.lock().unwrap().remove(path);
            Ok(())
        }
        async fn chmod(&self, _: &str, _: u32) -> Result<(), FileError> {
            Err(FileError::Unsupported)
        }
        async fn close(&self) {}
    }

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("tac-transfer-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn download_upload_resume_and_cancel() {
        let p = MemoryProvider::default();
        let data: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        p.files.lock().unwrap().insert("/big".into(), data.clone());
        let dir = temp("dl");
        let local_path = dir.join("big");
        let no = AtomicBool::new(false);
        let seen = Mutex::new(Vec::new());
        let report = |pr: Progress| seen.lock().unwrap().push(pr);

        // Pretend an earlier download stopped part way.
        std::fs::write(&local_path, &data[..70_000]).unwrap();
        download(&p, "/big", &local_path, true, &no, &report)
            .await
            .unwrap();
        assert_eq!(std::fs::read(&local_path).unwrap(), data);
        let seen = seen.into_inner().unwrap();
        assert_eq!(seen.first().unwrap().done, 70_000);
        assert_eq!(
            *seen.last().unwrap(),
            Progress {
                done: 200_000,
                total: 200_000
            }
        );

        // Upload resumes after what the server has.
        p.files
            .lock()
            .unwrap()
            .insert("/up".into(), data[..1000].to_vec());
        upload(&p, &local_path, "/up", true, &no, &|_| {})
            .await
            .unwrap();
        assert_eq!(p.files.lock().unwrap()["/up"], data);

        let yes = AtomicBool::new(true);
        let err = download(&p, "/big", &dir.join("c"), false, &yes, &|_| {})
            .await
            .unwrap_err();
        assert_eq!(err, TransferError::Cancelled);
        assert!(matches!(
            download(&p, "/missing", &dir.join("m"), false, &no, &|_| {}).await,
            Err(TransferError::File(FileError::NotFound))
        ));
    }
}
