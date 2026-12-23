//! Vault commands. The vault opens by itself with a key kept in Windows
//! Credential Manager; an older vault made with a master password asks for
//! it once (`vault_unlock` with `remember`).
//! Passwords arrive as strings, are wrapped in `Zeroizing` at once and are
//! never logged. No command returns a secret.

use std::sync::Arc;

use tauri::State;
use zeroize::Zeroizing;

use crate::error::{AppError, ErrorCode};
use crate::session::store::{session_of_secret, SessionStore, SECRET_PREFIX};
use crate::vault::{Vault, VaultError, VaultStatus};

pub type SharedVault = Arc<Vault>;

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

#[tauri::command]
pub async fn vault_status(vault: State<'_, SharedVault>) -> Result<VaultStatus, AppError> {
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
