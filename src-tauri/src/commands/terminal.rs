//! Terminal commands: list shells, open, write, resize, acknowledge, close.

use std::path::PathBuf;
use std::sync::Mutex;

use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State};

use crate::error::{AppError, ErrorCode};
use crate::session::codec;
use crate::session::{SessionEvent, SessionManager, SessionSink};
use crate::transport::local::LocalShellTransport;
use crate::transport::shells::{detect_shells, ShellInfo, ShellSpec};
use crate::transport::TermSize;

/// Largest single write accepted from the view (a big paste).
pub const MAX_WRITE: usize = 1024 * 1024;

/// Shells found by the last `list_shells`; `terminal_open` only accepts these.
#[derive(Default)]
pub struct ShellRegistry(Mutex<Vec<ShellSpec>>);

impl ShellRegistry {
    fn refresh(&self) -> Vec<ShellInfo> {
        let shells = detect_shells();
        let infos = shells.iter().map(|s| s.info.clone()).collect();
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = shells;
        infos
    }

    fn find(&self, id: &str) -> Option<ShellSpec> {
        let mut shells = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if shells.is_empty() {
            *shells = detect_shells();
        }
        shells.iter().find(|s| s.info.id == id).cloned()
    }
}

/// Sends a session's output and events to the view over IPC channels.
pub struct ChannelSink {
    pub data: Channel<Response>,
    pub events: Channel<SessionEvent>,
}

impl SessionSink for ChannelSink {
    fn data(&self, bytes: Vec<u8>) -> bool {
        self.data.send(Response::new(bytes)).is_ok()
    }

    fn event(&self, event: SessionEvent) {
        let _ = self.events.send(event);
    }
}

pub fn validate_size(cols: u16, rows: u16) -> Result<TermSize, AppError> {
    TermSize::new(cols, rows).ok_or_else(|| {
        AppError::with_detail(ErrorCode::InvalidInput, format!("size {cols}x{rows}"))
    })
}

pub fn validate_write(data: &[u8]) -> Result<(), AppError> {
    if data.len() > MAX_WRITE {
        return Err(AppError::with_detail(
            ErrorCode::InvalidInput,
            format!("write of {} bytes", data.len()),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn list_shells(registry: State<'_, ShellRegistry>) -> Result<Vec<ShellInfo>, AppError> {
    Ok(registry.refresh())
}

#[tauri::command]
pub async fn terminal_open(
    registry: State<'_, ShellRegistry>,
    sessions: State<'_, SessionManager>,
    shell_id: String,
    cols: u16,
    rows: u16,
    on_data: Channel<Response>,
    on_event: Channel<SessionEvent>,
) -> Result<u32, AppError> {
    let size = validate_size(cols, rows)?;
    let spec = registry
        .find(&shell_id)
        .ok_or_else(|| AppError::new(ErrorCode::ShellNotFound))?;
    let handle = LocalShellTransport::spawn(&spec, size)?;
    let id = sessions.attach(
        handle,
        ChannelSink {
            data: on_data,
            events: on_event,
        },
        None,
    )?;
    tracing::info!(session = id, shell = %spec.info.id, "terminal opened");
    Ok(id)
}

#[tauri::command]
pub async fn terminal_write(
    sessions: State<'_, SessionManager>,
    session_id: u32,
    data: Vec<u8>,
) -> Result<(), AppError> {
    validate_write(&data)?;
    // Input is never logged: it may contain passwords typed at a prompt.
    let (transport, data) = sessions.input(session_id, data)?;
    transport.write(data).await?;
    Ok(())
}

#[tauri::command]
pub async fn terminal_resize(
    sessions: State<'_, SessionManager>,
    session_id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), AppError> {
    let size = validate_size(cols, rows)?;
    sessions.transport(session_id)?.resize(size).await?;
    Ok(())
}

#[tauri::command]
pub async fn terminal_ack(
    sessions: State<'_, SessionManager>,
    session_id: u32,
    bytes: u32,
) -> Result<(), AppError> {
    sessions.ack(session_id, bytes as usize)?;
    Ok(())
}

/// Changes a running session's character set (see `session::codec`).
#[tauri::command]
pub async fn terminal_set_encoding(
    sessions: State<'_, SessionManager>,
    session_id: u32,
    encoding: String,
) -> Result<(), AppError> {
    let encoding = parse_encoding(Some(&encoding))?;
    sessions.set_encoding(session_id, encoding.unwrap_or(encoding_rs::UTF_8))?;
    Ok(())
}

/// An encoding name from the frontend; `None` means UTF-8.
pub fn parse_encoding(
    name: Option<&str>,
) -> Result<Option<&'static encoding_rs::Encoding>, AppError> {
    match name {
        None => Ok(None),
        Some(n) => codec::by_name(n)
            .map(Some)
            .ok_or_else(|| AppError::with_detail(ErrorCode::InvalidInput, "encoding")),
    }
}

/// Where session logs go: `Documents\TAC\logs`.
fn logs_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    app.path()
        .document_dir()
        .map(|d| d.join("TAC").join("logs"))
        .map_err(|e| AppError::with_detail(ErrorCode::LogFailed, e.to_string()))
}

/// Starts saving a session's output. `name` becomes the file name (made
/// safe in Rust); returns the file's full path for the screen.
#[tauri::command]
pub async fn terminal_log_start(
    app: AppHandle,
    sessions: State<'_, SessionManager>,
    session_id: u32,
    name: String,
) -> Result<String, AppError> {
    if name.len() > 200 {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "name"));
    }
    let path = sessions.start_log(session_id, &logs_dir(&app)?, &name)?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn terminal_log_stop(
    sessions: State<'_, SessionManager>,
    session_id: u32,
) -> Result<(), AppError> {
    sessions.stop_log(session_id)?;
    Ok(())
}

/// Opens the logs folder in Explorer.
#[tauri::command]
pub async fn terminal_log_folder(app: AppHandle) -> Result<(), AppError> {
    let dir = logs_dir(&app)?;
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::with_detail(ErrorCode::LogFailed, e.to_string()))?;
    std::process::Command::new("explorer.exe")
        .arg(&dir)
        .spawn()
        .map_err(|e| AppError::with_detail(ErrorCode::LogFailed, e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub async fn terminal_close(
    sessions: State<'_, SessionManager>,
    connections: State<'_, super::ssh::SshConnections>,
    forwards: State<'_, super::forward::Forwards>,
    session_id: u32,
) -> Result<(), AppError> {
    connections.remove(session_id);
    forwards.stop_all(session_id);
    let transport = sessions.remove(session_id)?;
    transport.close().await?;
    tracing::info!(session = session_id, "terminal closed");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn size_validation() {
        assert!(validate_size(80, 24).is_ok());
        let err = validate_size(0, 24).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidInput);
        assert!(validate_size(80, 9999).is_err());
    }

    #[test]
    fn write_validation() {
        assert!(validate_write(&vec![0; MAX_WRITE]).is_ok());
        assert_eq!(
            validate_write(&vec![0; MAX_WRITE + 1]).unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn registry_rejects_unknown_ids() {
        let registry = ShellRegistry::default();
        assert!(registry.find(r"C:\Windows\System32\calc.exe").is_none());
        assert!(registry.find("wsl:../../evil").is_none());
    }
}
