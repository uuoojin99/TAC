//! "Remember on this PC": keeps the derived vault key in the Windows
//! Credential Manager, which protects it with DPAPI for the signed-in user.

use std::collections::HashMap;
use std::sync::Mutex;

use zeroize::Zeroizing;

use super::crypto::{Key, KEY_LEN};

pub trait KeyStore: Send + Sync {
    fn save(&self, id: &str, key: &[u8; KEY_LEN]) -> Result<(), String>;
    fn load(&self, id: &str) -> Option<Key>;
    fn remove(&self, id: &str);
}

const SERVICE: &str = "TAC vault key";

/// The Windows Credential Manager.
#[cfg(windows)]
pub struct WindowsKeyStore;

#[cfg(windows)]
impl WindowsKeyStore {
    fn entry(id: &str) -> Result<keyring_core::Entry, String> {
        let store = windows_native_keyring_store::Store::new().map_err(|e| e.to_string())?;
        let store: std::sync::Arc<keyring_core::CredentialStore> = store;
        keyring_core::Entry::new_in_store(&store, SERVICE, id).map_err(|e| e.to_string())
    }
}

#[cfg(windows)]
impl KeyStore for WindowsKeyStore {
    fn save(&self, id: &str, key: &[u8; KEY_LEN]) -> Result<(), String> {
        Self::entry(id)?.set_secret(key).map_err(|e| e.to_string())
    }

    fn load(&self, id: &str) -> Option<Key> {
        let bytes = Zeroizing::new(Self::entry(id).ok()?.get_secret().ok()?);
        let key: [u8; KEY_LEN] = bytes.as_slice().try_into().ok()?;
        Some(Zeroizing::new(key))
    }

    fn remove(&self, id: &str) {
        if let Ok(entry) = Self::entry(id) {
            let _ = entry.delete_credential();
        }
    }
}

/// In-memory store for tests and non-Windows builds.
#[derive(Default)]
pub struct MemoryKeyStore(Mutex<HashMap<String, Zeroizing<[u8; KEY_LEN]>>>);

impl KeyStore for MemoryKeyStore {
    fn save(&self, id: &str, key: &[u8; KEY_LEN]) -> Result<(), String> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.to_owned(), Zeroizing::new(*key));
        Ok(())
    }

    fn load(&self, id: &str) -> Option<Key> {
        self.0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }

    fn remove(&self, id: &str) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }
}

/// The store this platform uses.
pub fn platform() -> Box<dyn KeyStore> {
    #[cfg(windows)]
    {
        Box::new(WindowsKeyStore)
    }
    #[cfg(not(windows))]
    {
        Box::new(MemoryKeyStore::default())
    }
}
