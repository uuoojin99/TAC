//! Saved-session commands: list, save, delete, folders, saved passwords,
//! import from OpenSSH and PuTTY, encrypted backup.
//!
//! The view learns only whether a session has a saved secret, never the
//! secret itself.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::State;
use zeroize::Zeroizing;

use super::vault::{blocking, SharedVault};
use crate::commands::ssh::AuthInput;
use crate::error::{AppError, ErrorCode};
use crate::session::import;
use crate::session::store::{
    secret_id, Recent, SavedSession, SessionInput, SessionStore, StoreError, Target,
};
use crate::vault::backup::{self, BackupData, BackupSecret, MAX_BACKUP_BYTES};
use crate::vault::crypto::KdfParams;
use crate::vault::{SecretKind, Vault, MAX_SECRET_BYTES};

pub type SharedStore = Arc<SessionStore>;

impl From<StoreError> for AppError {
    fn from(e: StoreError) -> Self {
        match e {
            StoreError::Invalid(field) => Self::with_detail(ErrorCode::InvalidInput, field),
            StoreError::NotFound => Self::new(ErrorCode::NotFound),
            StoreError::TooMany => Self::new(ErrorCode::TooManySessions),
            StoreError::Io(d) => Self::with_detail(ErrorCode::StoreFailed, d),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SecretState {
    Saved,
    None,
    /// The vault is locked (or missing), so we cannot tell.
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    #[serde(flatten)]
    pub session: SavedSession,
    pub secret: SecretState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsView {
    pub sessions: Vec<SessionView>,
    pub recent: Vec<Recent>,
}

fn view(vault: &Vault, session: SavedSession) -> SessionView {
    let secret = match vault.secret_ids(&secret_id(&session.id)) {
        None => SecretState::Unknown,
        Some(ids) if ids.is_empty() => SecretState::None,
        Some(_) => SecretState::Saved,
    };
    SessionView { session, secret }
}

/// What a session's secret is for, from its authentication method.
pub(crate) fn secret_kind(target: &Target) -> Option<SecretKind> {
    match target {
        Target::Ssh {
            auth: AuthInput::Key { .. },
            ..
        } => Some(SecretKind::Passphrase),
        Target::Ssh {
            auth: AuthInput::Agent,
            ..
        } => None,
        Target::Ssh { .. } | Target::Ftp { .. } => Some(SecretKind::Password),
        Target::Local { .. } | Target::Telnet { .. } | Target::Serial { .. } => None,
    }
}

fn check_path(path: &str) -> Result<PathBuf, AppError> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || path.len() > 1024 {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "path"));
    }
    Ok(p)
}

#[tauri::command]
pub async fn sessions_list(
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
) -> Result<SessionsView, AppError> {
    Ok(SessionsView {
        sessions: store
            .sessions()
            .into_iter()
            .map(|s| view(&vault, s))
            .collect(),
        recent: store.recent(),
    })
}

#[tauri::command]
pub async fn session_save(
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
    session: SessionInput,
) -> Result<SessionView, AppError> {
    let before = session.id.as_deref().and_then(|id| store.get(id));
    let saved = store.upsert(&session)?;
    // A saved password no longer fits when the authentication method changed.
    if let Some(before) = before {
        if secret_kind(&before.target) != secret_kind(&saved.target) {
            let _ = vault.remove_secret(&secret_id(&saved.id));
        }
    }
    Ok(view(&vault, saved))
}

#[tauri::command]
pub async fn session_delete(
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
    id: String,
) -> Result<(), AppError> {
    store.delete(&id)?;
    // When locked, the secret is removed at the next unlock.
    let _ = vault.remove_secret(&secret_id(&id));
    Ok(())
}

#[tauri::command]
pub async fn session_rename_folder(
    store: State<'_, SharedStore>,
    from: String,
    to: String,
) -> Result<usize, AppError> {
    Ok(store.rename_folder(&from, &to)?)
}

/// Saves (or, with an empty value, removes) a session's password or key
/// passphrase in the vault. The vault must be unlocked.
#[tauri::command]
pub async fn session_set_secret(
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
    id: String,
    value: String,
) -> Result<SessionView, AppError> {
    let value = Zeroizing::new(value);
    let session = store
        .get(&id)
        .ok_or_else(|| AppError::new(ErrorCode::NotFound))?;
    let kind = secret_kind(&session.target).ok_or_else(|| {
        AppError::with_detail(ErrorCode::InvalidInput, "no secret for this session")
    })?;
    if value.is_empty() {
        vault.remove_secret(&secret_id(&id))?;
    } else {
        vault.set_secret(&secret_id(&id), kind, value)?;
    }
    Ok(view(&vault, session))
}

#[tauri::command]
pub async fn recent_clear(store: State<'_, SharedStore>) -> Result<(), AppError> {
    Ok(store.clear_recent()?)
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportSource {
    SshConfig,
    Putty,
}

/// Imports sessions; returns how many were added (duplicates are skipped).
#[tauri::command]
pub async fn sessions_import(
    store: State<'_, SharedStore>,
    source: ImportSource,
) -> Result<usize, AppError> {
    let found = match source {
        ImportSource::SshConfig => import::read_ssh_config(),
        ImportSource::Putty => import::read_putty(),
    }
    .map_err(|d| AppError::with_detail(ErrorCode::ImportFailed, d))?;
    let added = store.add_many(&found)?;
    tracing::info!(
        found = found.len(),
        added = added.iter().flatten().count(),
        "sessions imported"
    );
    Ok(added.iter().flatten().count())
}

#[tauri::command]
pub async fn backup_export(
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
    path: String,
    password: String,
    include_secrets: bool,
) -> Result<(), AppError> {
    let password = Zeroizing::new(password);
    let path = check_path(&path)?;
    let secrets = if include_secrets {
        vault
            .export_secrets()?
            .into_iter()
            .filter_map(|(id, kind, value)| {
                let session = crate::session::store::session_of_secret(&id)?.to_owned();
                Some(BackupSecret {
                    session,
                    kind,
                    value,
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    let data = BackupData {
        sessions: store.sessions(),
        secrets,
    };
    blocking(move || {
        let text = backup::seal(&data, &password, KdfParams::DEFAULT)?;
        write_file(&path, &text)
    })
    .await?;
    tracing::info!(secrets = include_secrets, "backup exported");
    Ok(())
}

fn write_file(path: &Path, text: &str) -> Result<(), AppError> {
    std::fs::write(path, text).map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupImported {
    pub sessions: usize,
    pub secrets: usize,
}

/// Adds the sessions from a backup (with new ids) and, if the vault is
/// unlocked, their secrets. Existing sessions are kept.
#[tauri::command]
pub async fn backup_import(
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
    path: String,
    password: String,
) -> Result<BackupImported, AppError> {
    let password = Zeroizing::new(password);
    let path = check_path(&path)?;
    let data = blocking(move || {
        let meta = std::fs::metadata(&path)
            .map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))?;
        if meta.len() > MAX_BACKUP_BYTES as u64 {
            return Err(AppError::with_detail(
                ErrorCode::VaultCorrupt,
                "file too large",
            ));
        }
        let text = std::fs::read_to_string(&path)
            .map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))?;
        Ok(backup::open(&text, &password)?)
    })
    .await?;
    if !data.secrets.is_empty() && !vault.status().unlocked {
        return Err(AppError::new(ErrorCode::VaultLocked));
    }
    let inputs: Vec<SessionInput> = data
        .sessions
        .iter()
        .map(|s| SessionInput {
            id: None,
            name: s.name.clone(),
            folder: s.folder.clone(),
            tags: s.tags.clone(),
            target: s.target.clone(),
            no_history: s.no_history,
            color: s.color.clone(),
            encoding: s.encoding.clone(),
            log_output: s.log_output,
        })
        .collect();
    let added = store.add_many(&inputs)?;
    let mut secrets = 0;
    for (old, new) in data.sessions.iter().zip(&added) {
        let Some(new) = new else { continue };
        for s in data.secrets.iter().filter(|s| s.session == old.id) {
            if s.value.len() <= MAX_SECRET_BYTES
                && vault
                    .set_secret(&secret_id(&new.id), s.kind, s.value.clone())
                    .is_ok()
            {
                secrets += 1;
            }
        }
    }
    let result = BackupImported {
        sessions: added.iter().flatten().count(),
        secrets,
    };
    tracing::info!(
        sessions = result.sessions,
        secrets = result.secrets,
        "backup imported"
    );
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_kind_follows_auth() {
        let key = Target::Ssh {
            host: "h".into(),
            port: 22,
            user: "u".into(),
            auth: AuthInput::Key {
                path: r"C:\k".into(),
            },
            options: Default::default(),
        };
        assert_eq!(secret_kind(&key), Some(SecretKind::Passphrase));
        let local = Target::Local {
            shell_id: "cmd".into(),
        };
        assert_eq!(secret_kind(&local), None);
        assert!(check_path("relative.tacbak").is_err());
    }
}
