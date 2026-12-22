//! Port forwards of running SSH sessions, and SSH key commands.

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use tauri::State;
use zeroize::Zeroizing;

use super::ssh::SshConnections;
use crate::error::{AppError, ErrorCode};
use crate::transport::forward::{self, ForwardKind, ForwardSpec, MAX_FORWARDS};
use crate::transport::keys::{self, KeyError, KeyInfo, KeyType};
use crate::transport::ssh::SshConnection;

/// A forward as the list shows it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardInfo {
    pub id: u32,
    pub spec: ForwardSpec,
    /// Why it is not running (the port is taken, the server refused ...).
    pub error: Option<String>,
}

struct Running {
    info: ForwardInfo,
    task: Option<tauri::async_runtime::JoinHandle<()>>,
    /// For a remote forward: what to cancel on the server.
    remote: Option<(String, u32)>,
    conn: SshConnection,
}

/// Forwards by terminal session id.
#[derive(Default)]
pub struct Forwards {
    next: Mutex<u32>,
    running: Mutex<HashMap<u32, Vec<Running>>>,
}

impl Forwards {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Vec<Running>>> {
        self.running.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Starts a forward. It is listed even when it fails, with the reason.
    pub async fn start(
        &self,
        session: u32,
        conn: &SshConnection,
        spec: ForwardSpec,
    ) -> Result<ForwardInfo, AppError> {
        spec.validate()
            .map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
        if self.lock().get(&session).map_or(0, Vec::len) >= MAX_FORWARDS {
            return Err(AppError::with_detail(ErrorCode::InvalidInput, "too many"));
        }
        let id = {
            let mut n = self.next.lock().unwrap_or_else(|e| e.into_inner());
            *n = n.wrapping_add(1);
            *n
        };
        let mut running = Running {
            info: ForwardInfo {
                id,
                spec: spec.clone(),
                error: None,
            },
            task: None,
            remote: None,
            conn: conn.clone(),
        };
        match spec.kind {
            ForwardKind::Local | ForwardKind::Dynamic => match forward::bind_local(&spec).await {
                Ok(listener) => {
                    let conn = conn.clone();
                    let spec = spec.clone();
                    running.task = Some(tauri::async_runtime::spawn(forward::serve(
                        listener, conn, spec,
                    )));
                }
                Err(e) => running.info.error = Some(e.to_string()),
            },
            ForwardKind::Remote => {
                match conn
                    .remote_forward(
                        &spec.bind_host,
                        spec.bind_port,
                        (spec.host.clone(), spec.port),
                    )
                    .await
                {
                    Ok(port) => running.remote = Some((spec.bind_host.clone(), port)),
                    Err(e) => running.info.error = Some(e.to_string()),
                }
            }
        }
        tracing::info!(session, kind = ?spec.kind, port = spec.bind_port, ok = running.info.error.is_none(), "port forward");
        let info = running.info.clone();
        self.lock().entry(session).or_default().push(running);
        Ok(info)
    }

    pub fn list(&self, session: u32) -> Vec<ForwardInfo> {
        self.lock()
            .get(&session)
            .map(|v| v.iter().map(|r| r.info.clone()).collect())
            .unwrap_or_default()
    }

    pub async fn stop(&self, session: u32, id: u32) -> Result<(), AppError> {
        let running = {
            let mut map = self.lock();
            let list = map
                .get_mut(&session)
                .ok_or_else(|| AppError::new(ErrorCode::NotFound))?;
            let at = list
                .iter()
                .position(|r| r.info.id == id)
                .ok_or_else(|| AppError::new(ErrorCode::NotFound))?;
            list.remove(at)
        };
        Self::shut(running).await;
        Ok(())
    }

    /// Stops every forward of a session (it closed).
    pub fn stop_all(&self, session: u32) {
        let list = self.lock().remove(&session).unwrap_or_default();
        if list.is_empty() {
            return;
        }
        tauri::async_runtime::spawn(async move {
            for r in list {
                Self::shut(r).await;
            }
        });
    }

    async fn shut(r: Running) {
        if let Some(task) = r.task {
            task.abort();
        }
        if let Some((address, port)) = r.remote {
            if !r.conn.is_closed() {
                r.conn.cancel_remote_forward(&address, port).await;
            }
        }
    }
}

fn connection(connections: &SshConnections, session: u32) -> Result<SshConnection, AppError> {
    connections
        .get(session)
        .ok_or_else(|| AppError::new(ErrorCode::SessionNotFound))
}

#[tauri::command]
pub async fn ssh_forward_list(
    forwards: State<'_, Forwards>,
    session: u32,
) -> Result<Vec<ForwardInfo>, AppError> {
    Ok(forwards.list(session))
}

#[tauri::command]
pub async fn ssh_forward_add(
    forwards: State<'_, Forwards>,
    connections: State<'_, SshConnections>,
    session: u32,
    spec: ForwardSpec,
) -> Result<ForwardInfo, AppError> {
    let conn = connection(&connections, session)?;
    forwards.start(session, &conn, spec).await
}

#[tauri::command]
pub async fn ssh_forward_remove(
    forwards: State<'_, Forwards>,
    session: u32,
    id: u32,
) -> Result<(), AppError> {
    forwards.stop(session, id).await
}

impl From<KeyError> for AppError {
    fn from(e: KeyError) -> Self {
        match e {
            KeyError::Invalid(f) => Self::with_detail(ErrorCode::InvalidInput, f),
            KeyError::Exists => Self::new(ErrorCode::KeyExists),
            KeyError::Io(d) => Self::with_detail(ErrorCode::Io, d),
            KeyError::Key(d) => Self::with_detail(ErrorCode::KeyFailed, d),
        }
    }
}

fn ssh_dir() -> Result<std::path::PathBuf, AppError> {
    keys::ssh_dir().ok_or_else(|| AppError::with_detail(ErrorCode::Io, "no home folder"))
}

/// Key pairs in `~/.ssh`. Public parts only.
#[tauri::command]
pub async fn keys_list() -> Result<Vec<KeyInfo>, AppError> {
    let dir = ssh_dir()?;
    tauri::async_runtime::spawn_blocking(move || keys::list(&dir))
        .await
        .map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))
}

/// Makes a key pair in `~/.ssh`. The passphrase is a secret: wiped after use.
#[tauri::command]
pub async fn keys_generate(
    name: String,
    kind: KeyType,
    comment: String,
    passphrase: Option<String>,
) -> Result<KeyInfo, AppError> {
    let passphrase = passphrase.map(Zeroizing::new);
    if passphrase.as_ref().is_some_and(|p| p.len() > 1024) {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "passphrase"));
    }
    let dir = ssh_dir()?;
    tauri::async_runtime::spawn_blocking(move || {
        keys::generate(&dir, &name, kind, &comment, passphrase)
    })
    .await
    .map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))?
    .map_err(AppError::from)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Installed {
    Added,
    Present,
}

/// Adds the public key of a listed key pair to the server's
/// `~/.ssh/authorized_keys`, over the terminal's connection.
#[tauri::command]
pub async fn keys_install(
    connections: State<'_, SshConnections>,
    session: u32,
    name: String,
) -> Result<Installed, AppError> {
    keys::check_name(&name)?;
    let conn = connection(&connections, session)?;
    let public = keys::read_public(&ssh_dir()?.join(format!("{name}.pub")))?;
    let command = keys::install_command(&public)?;
    let out = conn.run(&command, 1024).await?;
    let text = String::from_utf8_lossy(&out.stdout);
    match (out.status, text.trim()) {
        (Some(0), "added") => Ok(Installed::Added),
        (Some(0), "present") => Ok(Installed::Present),
        _ => Err(AppError::with_detail(
            ErrorCode::ProtocolError,
            String::from_utf8_lossy(&out.stderr).trim().to_owned(),
        )),
    }
}
