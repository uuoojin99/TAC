//! File panel commands. A file session is opened on a terminal's SSH
//! connection and addressed by its own id afterwards.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

use super::sessions::SharedStore;
use super::ssh::{PromptBroker, PromptRequest, SshConnections};
use super::vault::SharedVault;
use crate::error::{AppError, ErrorCode};
use crate::files::ftp::{self, FtpConnectError, FtpProvider, FtpTarget};
use crate::files::scp::ScpProvider;
use crate::files::sftp::SftpProvider;
use crate::files::transfer::{self, Progress, TransferError};
use crate::files::{self, Capabilities, Entry, EntryKind, FileError, FileProvider};
use crate::session::store::{secret_id, Target};
use crate::transport::ssh::{Prompter, SshPrompt};

/// Most entries removed by one recursive delete.
const MAX_DELETE: usize = 10_000;

#[derive(Default)]
pub struct FileSessions {
    next: AtomicU32,
    providers: Mutex<HashMap<u32, Arc<dyn FileProvider>>>,
    transfers: Mutex<HashMap<u32, Arc<AtomicBool>>>,
}

impl FileSessions {
    fn get(&self, id: u32) -> Result<Arc<dyn FileProvider>, AppError> {
        self.providers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&id)
            .cloned()
            .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound))
    }

    fn add(&self, p: Arc<dyn FileProvider>) -> u32 {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        self.providers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, p);
        id
    }

    fn start_transfer(&self, id: u32) -> Result<Arc<AtomicBool>, AppError> {
        let mut map = self.transfers.lock().unwrap_or_else(|e| e.into_inner());
        if map.contains_key(&id) {
            return Err(AppError::with_detail(
                ErrorCode::InvalidInput,
                "transfer id in use",
            ));
        }
        let flag = Arc::new(AtomicBool::new(false));
        map.insert(id, flag.clone());
        Ok(flag)
    }

    fn end_transfer(&self, id: u32) {
        self.transfers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
    }
}

impl From<FileError> for AppError {
    fn from(e: FileError) -> Self {
        match e {
            FileError::NotFound => Self::new(ErrorCode::FileNotFound),
            FileError::PermissionDenied => Self::new(ErrorCode::FilePermission),
            FileError::Exists => Self::new(ErrorCode::FileExists),
            FileError::Unsupported => Self::new(ErrorCode::FileUnsupported),
            FileError::Closed => Self::new(ErrorCode::Closed),
            FileError::Io(d) => Self::with_detail(ErrorCode::FileFailed, d),
        }
    }
}

impl From<TransferError> for AppError {
    fn from(e: TransferError) -> Self {
        match e {
            TransferError::Cancelled => Self::new(ErrorCode::Cancelled),
            TransferError::File(f) => f.into(),
            TransferError::Local(d) => Self::with_detail(ErrorCode::Io, d),
        }
    }
}

fn remote(path: &str) -> Result<&str, AppError> {
    files::check_remote(path).map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
    Ok(path)
}

fn local_path(path: &str) -> Result<PathBuf, AppError> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || path.len() > 4096 {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "local path"));
    }
    Ok(p)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    pub id: u32,
    /// `sftp`, `scp` or `ftp`, shown in the panel.
    pub protocol: &'static str,
    pub home: String,
    pub capabilities: Capabilities,
}

impl From<FtpConnectError> for AppError {
    fn from(e: FtpConnectError) -> Self {
        match e {
            FtpConnectError::Connect(d) => Self::with_detail(ErrorCode::ConnectFailed, d),
            FtpConnectError::Timeout => Self::new(ErrorCode::ConnectTimeout),
            FtpConnectError::AuthFailed => Self::new(ErrorCode::AuthFailed),
            FtpConnectError::Tls(d) => Self::with_detail(ErrorCode::TlsFailed, d),
            FtpConnectError::Protocol(d) => Self::with_detail(ErrorCode::ProtocolError, d),
        }
    }
}

/// Password tries before giving up, like most SSH servers.
const FTP_TRIES: usize = 3;

/// Connects to an FTP or FTPS server. The password comes from the saved
/// session (when the vault is open) or is asked with `on_prompt`; it stays
/// in Rust.
#[allow(clippy::too_many_arguments)] // each argument is one Tauri command parameter
#[tauri::command]
pub async fn files_open_ftp(
    files: State<'_, FileSessions>,
    prompts: State<'_, PromptBroker>,
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
    session_id: Option<String>,
    target: FtpTarget,
    on_prompt: Channel<PromptRequest>,
) -> Result<Opened, AppError> {
    target
        .validate()
        .map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
    let mut saved = match &session_id {
        Some(id) => {
            store
                .get(id)
                .ok_or_else(|| AppError::new(ErrorCode::NotFound))?;
            vault.secret(&secret_id(id))
        }
        None => None,
    };
    let prompter = prompts.prompter(on_prompt);
    let kept = prompter.kept();
    tracing::info!(host = %target.host, port = target.port, security = ?target.security, "ftp connecting");
    let mut retry = false;
    let mut tries = 0;
    let (stream, password) = loop {
        let password = match saved.take() {
            Some(p) => p,
            None => {
                let answer = prompter
                    .ask(SshPrompt::Password {
                        user: target.user.clone(),
                        host: target.host.clone(),
                        retry,
                    })
                    .await
                    .ok_or_else(|| AppError::new(ErrorCode::Cancelled))?;
                tries += 1;
                answer.values.into_iter().next().unwrap_or_default()
            }
        };
        match ftp::connect(&target, &password).await {
            Ok(stream) => break (stream, password),
            Err(FtpConnectError::AuthFailed) if tries < FTP_TRIES => retry = true,
            Err(e) => {
                tracing::info!(host = %target.host, error = %e, "ftp connect failed");
                return Err(e.into());
            }
        }
    };
    let provider = FtpProvider::new(target.clone(), password, stream).await;
    let home = provider.home().await?;
    let capabilities = provider.capabilities();
    let id = files.add(Arc::new(provider));
    if let Some(saved) = &session_id {
        super::ssh::save_kept(store.inner(), vault.inner(), saved, &kept);
    }
    super::line::remember(
        store.inner(),
        session_id.as_deref(),
        Target::Ftp { ftp: target },
    );
    tracing::info!(files = id, "ftp opened");
    Ok(Opened {
        id,
        protocol: "ftp",
        home,
        capabilities,
    })
}

/// Opens SFTP on the SSH connection of terminal session `session_id`.
#[tauri::command]
pub async fn files_open_sftp(
    files: State<'_, FileSessions>,
    connections: State<'_, SshConnections>,
    session_id: u32,
) -> Result<Opened, AppError> {
    let connection = connections
        .get(session_id)
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound))?;
    // SFTP first; servers without the subsystem fall back to SCP.
    let (provider, protocol): (Arc<dyn FileProvider>, &'static str) = match SftpProvider::open(
        &connection,
    )
    .await
    {
        Ok(p) => (Arc::new(p), "sftp"),
        Err(sftp_error) => {
            tracing::info!(session = session_id, error = %sftp_error, "sftp unavailable, trying scp");
            match ScpProvider::open(connection).await {
                Ok(p) => (Arc::new(p), "scp"),
                Err(_) => return Err(sftp_error.into()),
            }
        }
    };
    let home = provider.home().await?;
    let capabilities = provider.capabilities();
    let id = files.add(provider);
    tracing::info!(
        files = id,
        session = session_id,
        protocol,
        "file session opened"
    );
    Ok(Opened {
        id,
        protocol,
        home,
        capabilities,
    })
}

#[tauri::command]
pub async fn files_close(files: State<'_, FileSessions>, id: u32) -> Result<(), AppError> {
    let p = files
        .providers
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    if let Some(p) = p {
        p.close().await;
    }
    Ok(())
}

#[tauri::command]
pub async fn files_list(
    files: State<'_, FileSessions>,
    id: u32,
    path: String,
) -> Result<Vec<Entry>, AppError> {
    Ok(files.get(id)?.list(remote(&path)?).await?)
}

#[tauri::command]
pub async fn files_mkdir(
    files: State<'_, FileSessions>,
    id: u32,
    dir: String,
    name: String,
) -> Result<(), AppError> {
    files::check_name(&name).map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
    Ok(files
        .get(id)?
        .mkdir(&files::join(remote(&dir)?, &name))
        .await?)
}

#[tauri::command]
pub async fn files_rename(
    files: State<'_, FileSessions>,
    id: u32,
    path: String,
    name: String,
) -> Result<String, AppError> {
    files::check_name(&name).map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
    let from = remote(&path)?;
    let to = files::join(&files::parent(from), &name);
    files.get(id)?.rename(from, &to).await?;
    Ok(to)
}

#[tauri::command]
pub async fn files_chmod(
    files: State<'_, FileSessions>,
    id: u32,
    path: String,
    mode: u32,
) -> Result<(), AppError> {
    if mode > 0o7777 {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "mode"));
    }
    Ok(files.get(id)?.chmod(remote(&path)?, mode).await?)
}

/// Deletes a file, or a folder and everything in it. Returns how many
/// entries were removed.
#[tauri::command]
pub async fn files_delete(
    files: State<'_, FileSessions>,
    id: u32,
    path: String,
    is_dir: bool,
) -> Result<usize, AppError> {
    let p = files.get(id)?;
    let path = remote(&path)?;
    if path == "/" {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "root"));
    }
    if !is_dir {
        p.remove(path, false).await?;
        return Ok(1);
    }
    // Depth first: collect everything, then remove children before parents.
    let mut order: Vec<(String, bool)> = Vec::new();
    let mut stack = vec![path.to_owned()];
    while let Some(dir) = stack.pop() {
        order.push((dir.clone(), true));
        for e in p.list(&dir).await? {
            if order.len() + stack.len() > MAX_DELETE {
                return Err(AppError::with_detail(
                    ErrorCode::InvalidInput,
                    "too many files",
                ));
            }
            // A link is removed as a file, never followed.
            if e.kind == EntryKind::Dir && !e.link {
                stack.push(e.path);
            } else {
                order.push((e.path, false));
            }
        }
    }
    let count = order.len();
    for (item, dir) in order.into_iter().rev() {
        p.remove(&item, dir).await?;
    }
    tracing::info!(files = id, count, "folder deleted");
    Ok(count)
}

#[allow(clippy::too_many_arguments)] // each argument is one Tauri command parameter
#[tauri::command]
pub async fn files_download(
    files: State<'_, FileSessions>,
    id: u32,
    transfer_id: u32,
    path: String,
    local_dir: String,
    overwrite: bool,
    resume: bool,
    on_progress: Channel<Progress>,
) -> Result<String, AppError> {
    let p = files.get(id)?;
    let path = remote(&path)?.to_owned();
    let name = files::windows_name(files::base_name(&path))
        .ok_or_else(|| AppError::with_detail(ErrorCode::InvalidInput, "name"))?;
    let dest = local_path(&local_dir)?.join(name);
    if dest.exists() && !overwrite && !resume {
        return Err(AppError::with_detail(
            ErrorCode::FileExists,
            dest.to_string_lossy(),
        ));
    }
    let cancel = files.start_transfer(transfer_id)?;
    let result = transfer::download(&*p, &path, &dest, resume, &cancel, &|pr| {
        let _ = on_progress.send(pr);
    })
    .await;
    files.end_transfer(transfer_id);
    result?;
    Ok(dest.to_string_lossy().into_owned())
}

#[allow(clippy::too_many_arguments)] // each argument is one Tauri command parameter
#[tauri::command]
pub async fn files_upload(
    files: State<'_, FileSessions>,
    id: u32,
    transfer_id: u32,
    local: String,
    dir: String,
    overwrite: bool,
    resume: bool,
    on_progress: Channel<Progress>,
) -> Result<String, AppError> {
    let p = files.get(id)?;
    let src = local_path(&local)?;
    if !src.is_file() {
        return Err(AppError::with_detail(
            ErrorCode::FileUnsupported,
            "not a file",
        ));
    }
    let name = src
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| AppError::with_detail(ErrorCode::InvalidInput, "name"))?
        .to_owned();
    files::check_name(&name).map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
    let dest = files::join(remote(&dir)?, &name);
    if !overwrite && !resume && p.stat(&dest).await.is_ok() {
        return Err(AppError::with_detail(ErrorCode::FileExists, dest));
    }
    let cancel = files.start_transfer(transfer_id)?;
    let result = transfer::upload(&*p, &src, &dest, resume, &cancel, &|pr| {
        let _ = on_progress.send(pr);
    })
    .await;
    files.end_transfer(transfer_id);
    result?;
    Ok(dest)
}

#[tauri::command]
pub async fn files_cancel(
    files: State<'_, FileSessions>,
    transfer_id: u32,
) -> Result<(), AppError> {
    if let Some(flag) = files
        .transfers
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&transfer_id)
    {
        flag.store(true, Ordering::Relaxed);
    }
    Ok(())
}
