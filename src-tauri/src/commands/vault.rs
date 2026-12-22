//! Vault commands: master password, lock and unlock, "remember on this PC".
//! Passwords arrive as strings, are wrapped in `Zeroizing` at once and are
//! never logged. No command returns a secret.

use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, State};
use zeroize::Zeroizing;

use super::history::SharedHistory;
use crate::error::{AppError, ErrorCode};
use crate::session::store::{session_of_secret, SessionStore, SECRET_PREFIX};
use crate::vault::{Vault, VaultError, VaultStatus};

pub type SharedVault = Arc<Vault>;

/// Sent when the vault locks itself after being idle.
pub const LOCKED_EVENT: &str = "vault-locked";
const IDLE_CHECK: Duration = Duration::from_secs(20);

impl From<VaultError> for AppError {
    fn from(e: VaultError) -> Self {
        match e {
            VaultError::Missing => Self::new(ErrorCode::VaultMissing),
            VaultError::Exists => Self::new(ErrorCode::VaultExists),
            VaultError::Locked => Self::new(ErrorCode::VaultLocked),
            VaultError::WrongPassword => Self::new(ErrorCode::WrongPassword),
            VaultError::WeakPassword => Self::new(ErrorCode::WeakPassword),
            VaultError::Invalid(field) => Self::with_detail(ErrorCode::InvalidInput, field),
            VaultError::Corrupt(d) => Self::with_detail(ErrorCode::VaultCorrupt, d),
            VaultError::Io(d) | VaultError::Crypto(d) => {
                Self::with_detail(ErrorCode::StoreFailed, d)
            }
        }
    }
}

/// Key derivation takes a moment: run it off the async threads.
pub(crate) async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::with_detail(ErrorCode::StoreFailed, e.to_string()))?
}

/// Removes secrets of sessions that were deleted while the vault was locked.
fn prune_orphans(vault: &Vault, store: &SessionStore) {
    let Some(ids) = vault.secret_ids(SECRET_PREFIX) else {
        return;
    };
    let sessions = store.sessions();
    for id in ids {
        let orphan = session_of_secret(&id).is_some_and(|s| !sessions.iter().any(|x| x.id == s));
        if orphan {
            let _ = vault.remove_secret(&id);
        }
    }
}

/// Locks the vault when it has been idle for its auto-lock time.
pub fn spawn_auto_lock(app: AppHandle, vault: SharedVault, history: SharedHistory) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(IDLE_CHECK).await;
            if vault.lock_if_idle() {
                history.forget_cache();
                tracing::info!("vault locked after being idle");
                let _ = app.emit(LOCKED_EVENT, ());
            }
        }
    });
}

#[tauri::command]
pub async fn vault_status(vault: State<'_, SharedVault>) -> Result<VaultStatus, AppError> {
    Ok(vault.status())
}

#[tauri::command]
pub async fn vault_create(
    vault: State<'_, SharedVault>,
    password: String,
    remember: bool,
) -> Result<VaultStatus, AppError> {
    let password = Zeroizing::new(password);
    let v = vault.inner().clone();
    blocking(move || Ok(v.create(&password, remember)?)).await?;
    Ok(vault.status())
}

#[tauri::command]
pub async fn vault_unlock(
    vault: State<'_, SharedVault>,
    store: State<'_, Arc<SessionStore>>,
    password: String,
    remember: bool,
) -> Result<VaultStatus, AppError> {
    let password = Zeroizing::new(password);
    let v = vault.inner().clone();
    blocking(move || Ok(v.unlock(&password, remember)?)).await?;
    prune_orphans(&vault, &store);
    Ok(vault.status())
}

/// Unlocks with the key remembered on this PC. `false` when there is none.
#[tauri::command]
pub async fn vault_unlock_remembered(
    vault: State<'_, SharedVault>,
    store: State<'_, Arc<SessionStore>>,
) -> Result<bool, AppError> {
    let v = vault.inner().clone();
    let unlocked = blocking(move || Ok(v.unlock_remembered()?)).await?;
    if unlocked {
        prune_orphans(&vault, &store);
    }
    Ok(unlocked)
}

/// Opens (or creates) the vault with no master password; see
/// `Vault::open_automatic`. The status says `unlocked: false` only for an
/// older vault whose password must be typed once.
#[tauri::command]
pub async fn vault_open_auto(
    vault: State<'_, SharedVault>,
    store: State<'_, Arc<SessionStore>>,
) -> Result<VaultStatus, AppError> {
    let v = vault.inner().clone();
    if blocking(move || Ok(v.open_automatic()?)).await? {
        prune_orphans(&vault, &store);
    }
    Ok(vault.status())
}

#[tauri::command]
pub async fn vault_lock(
    vault: State<'_, SharedVault>,
    history: State<'_, SharedHistory>,
) -> Result<VaultStatus, AppError> {
    vault.lock();
    history.forget_cache();
    Ok(vault.status())
}

#[tauri::command]
pub async fn vault_forget(vault: State<'_, SharedVault>) -> Result<VaultStatus, AppError> {
    vault.forget();
    Ok(vault.status())
}

#[tauri::command]
pub async fn vault_change_password(
    vault: State<'_, SharedVault>,
    old: String,
    new: String,
) -> Result<VaultStatus, AppError> {
    let old = Zeroizing::new(old);
    let new = Zeroizing::new(new);
    let v = vault.inner().clone();
    blocking(move || Ok(v.change_password(&old, &new)?)).await?;
    Ok(vault.status())
}

#[tauri::command]
pub async fn vault_set_auto_lock(
    vault: State<'_, SharedVault>,
    minutes: u32,
) -> Result<VaultStatus, AppError> {
    vault.set_auto_lock(minutes)?;
    Ok(vault.status())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_errors_map_to_codes() {
        assert_eq!(
            AppError::from(VaultError::Locked).code,
            ErrorCode::VaultLocked
        );
        assert_eq!(
            AppError::from(VaultError::WrongPassword).code,
            ErrorCode::WrongPassword
        );
        let e = AppError::from(VaultError::Invalid("secret"));
        assert_eq!(
            (e.code, e.detail.as_deref()),
            (ErrorCode::InvalidInput, Some("secret"))
        );
    }
}
