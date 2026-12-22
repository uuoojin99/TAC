//! Encrypted credential store.
//!
//! The vault file holds a random data key wrapped with a key derived from the
//! master password (Argon2id), and the secrets encrypted with the data key
//! (XChaCha20-Poly1305). Changing the password only re-wraps the data key.
//! Unlocked, the data key and secrets live only in this process, in
//! zeroizing buffers; locking drops them. The frontend never receives a
//! secret: it can only ask whether one exists.

pub mod backup;
pub mod crypto;
pub mod keystore;

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crypto::{CryptoError, KdfParams, Key, Sealed, SALT_LEN};
use keystore::KeyStore;

pub const MIN_PASSWORD_CHARS: usize = 8;
pub const MAX_PASSWORD_BYTES: usize = 1024;
pub const MAX_SECRET_BYTES: usize = 16 * 1024;
pub const MAX_SECRETS: usize = 10_000;
const AAD_KEY: &[u8] = b"tac-vault-key-v1";
const AAD_DATA: &[u8] = b"tac-vault-data-v1";
/// Default idle time before the vault locks itself.
pub const DEFAULT_AUTO_LOCK_MINUTES: u32 = 15;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum VaultError {
    #[error("no vault yet")]
    Missing,
    #[error("a vault already exists")]
    Exists,
    #[error("the vault is locked")]
    Locked,
    #[error("wrong password")]
    WrongPassword,
    #[error("password too weak")]
    WeakPassword,
    #[error("invalid input: {0}")]
    Invalid(&'static str),
    #[error("vault file is damaged: {0}")]
    Corrupt(String),
    #[error("i/o: {0}")]
    Io(String),
    #[error("crypto: {0}")]
    Crypto(String),
}

impl From<CryptoError> for VaultError {
    fn from(e: CryptoError) -> Self {
        match e {
            CryptoError::Decrypt => Self::WrongPassword,
            CryptoError::Encoding => Self::Corrupt("encoding".into()),
            other => Self::Crypto(other.to_string()),
        }
    }
}

impl From<std::io::Error> for VaultError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e.to_string())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct KdfHeader {
    #[serde(flatten)]
    params: KdfParams,
    salt: String,
}

/// What is written to disk.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultFile {
    version: u32,
    /// Random id, used to name the remembered key in the Credential Manager.
    id: String,
    kdf: KdfHeader,
    key: Sealed,
    data: Sealed,
    auto_lock_minutes: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SecretKind {
    Password,
    Passphrase,
}

#[derive(Serialize, Deserialize)]
struct Secret {
    kind: SecretKind,
    value: Zeroizing<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct VaultData {
    secrets: BTreeMap<String, Secret>,
}

enum State {
    Missing,
    Locked(VaultFile),
    Unlocked {
        file: VaultFile,
        data_key: Key,
        data: VaultData,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub exists: bool,
    pub unlocked: bool,
    pub remembered: bool,
    pub auto_lock_minutes: u32,
}

pub struct Vault {
    path: PathBuf,
    kdf: KdfParams,
    keys: Box<dyn KeyStore>,
    state: Mutex<State>,
    last_used: Mutex<Instant>,
}

fn check_new_password(password: &str) -> Result<(), VaultError> {
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(VaultError::Invalid("password"));
    }
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(VaultError::WeakPassword);
    }
    Ok(())
}

fn check_secret_id(id: &str) -> Result<(), VaultError> {
    let ok = !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '_' | '.'));
    ok.then_some(()).ok_or(VaultError::Invalid("secret id"))
}

impl Vault {
    /// Opens the vault at `path` (it may not exist yet). Nothing is decrypted.
    pub fn open(path: PathBuf, keys: Box<dyn KeyStore>) -> Self {
        Self::with_kdf(path, keys, KdfParams::DEFAULT)
    }

    pub fn with_kdf(path: PathBuf, keys: Box<dyn KeyStore>, kdf: KdfParams) -> Self {
        let state = match Self::read(&path) {
            Ok(Some(file)) => State::Locked(file),
            Ok(None) => State::Missing,
            Err(e) => {
                // Keep the damaged file untouched; the user can still restore a backup.
                tracing::error!(error = %e, "vault file could not be read");
                State::Missing
            }
        };
        Self {
            path,
            kdf,
            keys,
            state: Mutex::new(state),
            last_used: Mutex::new(Instant::now()),
        }
    }

    fn read(path: &Path) -> Result<Option<VaultFile>, VaultError> {
        match fs::read_to_string(path) {
            Ok(text) => {
                let file: VaultFile =
                    serde_json::from_str(&text).map_err(|e| VaultError::Corrupt(e.to_string()))?;
                if file.version != 1 {
                    return Err(VaultError::Corrupt(format!("version {}", file.version)));
                }
                Ok(Some(file))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    /// Writes through a temporary file so a crash never leaves half a vault.
    fn write(&self, file: &VaultFile) -> Result<(), VaultError> {
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("tmp");
        let text = serde_json::to_string_pretty(file).map_err(|e| VaultError::Io(e.to_string()))?;
        fs::write(&tmp, text)?;
        fs::rename(&tmp, &self.path)?;
        Ok(())
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn touch(&self) {
        *self.last_used.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    }

    pub fn status(&self) -> VaultStatus {
        let state = self.lock_state();
        let (exists, unlocked, file) = match &*state {
            State::Missing => (false, false, None),
            State::Locked(f) => (true, false, Some(f)),
            State::Unlocked { file, .. } => (true, true, Some(file)),
        };
        VaultStatus {
            exists,
            unlocked,
            remembered: file.is_some_and(|f| self.keys.load(&f.id).is_some()),
            auto_lock_minutes: file.map_or(DEFAULT_AUTO_LOCK_MINUTES, |f| f.auto_lock_minutes),
        }
    }

    fn seal_data(data_key: &Key, data: &VaultData) -> Result<Sealed, VaultError> {
        let json =
            Zeroizing::new(serde_json::to_vec(data).map_err(|e| VaultError::Io(e.to_string()))?);
        Ok(crypto::seal(data_key, &json, AAD_DATA)?)
    }

    fn wrap(&self, password: &str, data_key: &Key) -> Result<(KdfHeader, Sealed, Key), VaultError> {
        let salt = crypto::random::<SALT_LEN>()?;
        let kek = crypto::derive_key(password, &salt, self.kdf)?;
        let key = crypto::seal(&kek, data_key.as_ref(), AAD_KEY)?;
        let header = KdfHeader {
            params: self.kdf,
            salt: crypto::encode(&salt),
        };
        Ok((header, key, kek))
    }

    /// Creates a new, empty vault and leaves it unlocked.
    pub fn create(&self, password: &str, remember: bool) -> Result<(), VaultError> {
        check_new_password(password)?;
        let mut state = self.lock_state();
        if !matches!(*state, State::Missing) {
            return Err(VaultError::Exists);
        }
        let data_key = crypto::random_key()?;
        let data = VaultData::default();
        let (kdf, key, kek) = self.wrap(password, &data_key)?;
        let file = VaultFile {
            version: 1,
            id: crypto::encode(&crypto::random::<12>()?).replace(['+', '/', '='], ""),
            kdf,
            key,
            data: Self::seal_data(&data_key, &data)?,
            auto_lock_minutes: DEFAULT_AUTO_LOCK_MINUTES,
        };
        self.write(&file)?;
        if remember {
            self.keys.save(&file.id, &kek).map_err(VaultError::Io)?;
        }
        *state = State::Unlocked {
            file,
            data_key,
            data,
        };
        self.touch();
        tracing::info!("vault created");
        Ok(())
    }

    /// Opens the vault without asking anyone: the key that wraps the data key
    /// is random and lives in this PC's credential store (DPAPI), so secrets
    /// stay encrypted at rest and readable only by this Windows account.
    ///
    /// - no vault: creates one that way;
    /// - a vault with a remembered key: unlocks it;
    /// - an older vault whose master password is not remembered: returns
    ///   `Ok(false)` and the user types that password once (`unlock` with
    ///   `remember`), after which it opens by itself too.
    ///
    /// Automatic locking is turned off either way.
    pub fn open_automatic(&self) -> Result<bool, VaultError> {
        let missing = matches!(*self.lock_state(), State::Missing);
        if missing {
            self.create_automatic()?;
        } else if !self.unlock_remembered()? {
            return Ok(false);
        }
        let auto_lock = match &*self.lock_state() {
            State::Unlocked { file, .. } => file.auto_lock_minutes,
            _ => 0,
        };
        if auto_lock != 0 {
            self.set_auto_lock(0)?;
        }
        Ok(true)
    }

    fn create_automatic(&self) -> Result<(), VaultError> {
        let mut state = self.lock_state();
        if !matches!(*state, State::Missing) {
            return Err(VaultError::Exists);
        }
        // A long random password nobody types; its key is kept by Windows.
        let password = Zeroizing::new(crypto::encode(&crypto::random::<32>()?));
        let data_key = crypto::random_key()?;
        let data = VaultData::default();
        let (kdf, key, kek) = self.wrap(&password, &data_key)?;
        let file = VaultFile {
            version: 1,
            id: crypto::encode(&crypto::random::<12>()?).replace(['+', '/', '='], ""),
            kdf,
            key,
            data: Self::seal_data(&data_key, &data)?,
            auto_lock_minutes: 0,
        };
        // Save the key first: a vault file without it could never be opened.
        self.keys.save(&file.id, &kek).map_err(VaultError::Io)?;
        if let Err(e) = self.write(&file) {
            self.keys.remove(&file.id);
            return Err(e);
        }
        *state = State::Unlocked {
            file,
            data_key,
            data,
        };
        self.touch();
        tracing::info!("vault created on this PC");
        Ok(())
    }

    fn unlock_with_kek(&self, file: &VaultFile, kek: &Key) -> Result<(Key, VaultData), VaultError> {
        let raw = crypto::open(kek, &file.key, AAD_KEY)?;
        let data_key: [u8; crypto::KEY_LEN] = raw
            .as_slice()
            .try_into()
            .map_err(|_| VaultError::Corrupt("key length".into()))?;
        let data_key = Zeroizing::new(data_key);
        // A wrong data key here means the file was tampered with, not a wrong password.
        let json = crypto::open(&data_key, &file.data, AAD_DATA)
            .map_err(|_| VaultError::Corrupt("data".into()))?;
        let data: VaultData =
            serde_json::from_slice(&json).map_err(|e| VaultError::Corrupt(e.to_string()))?;
        Ok((data_key, data))
    }

    fn kek_for(file: &VaultFile, password: &str) -> Result<Key, VaultError> {
        let salt = crypto::decode(&file.kdf.salt)?;
        Ok(crypto::derive_key(password, &salt, file.kdf.params)?)
    }

    pub fn unlock(&self, password: &str, remember: bool) -> Result<(), VaultError> {
        if password.len() > MAX_PASSWORD_BYTES {
            return Err(VaultError::WrongPassword);
        }
        let mut state = self.lock_state();
        let file = match &*state {
            State::Missing => return Err(VaultError::Missing),
            State::Unlocked { .. } => return Ok(()),
            State::Locked(f) => f.clone(),
        };
        let kek = Self::kek_for(&file, password)?;
        let (data_key, data) = self.unlock_with_kek(&file, &kek)?;
        if remember {
            self.keys.save(&file.id, &kek).map_err(VaultError::Io)?;
        }
        *state = State::Unlocked {
            file,
            data_key,
            data,
        };
        self.touch();
        tracing::info!("vault unlocked");
        Ok(())
    }

    /// Unlocks with the key remembered on this PC, if there is one.
    pub fn unlock_remembered(&self) -> Result<bool, VaultError> {
        let mut state = self.lock_state();
        let file = match &*state {
            State::Locked(f) => f.clone(),
            State::Unlocked { .. } => return Ok(true),
            State::Missing => return Ok(false),
        };
        let Some(kek) = self.keys.load(&file.id) else {
            return Ok(false);
        };
        match self.unlock_with_kek(&file, &kek) {
            Ok((data_key, data)) => {
                *state = State::Unlocked {
                    file,
                    data_key,
                    data,
                };
                self.touch();
                tracing::info!("vault unlocked with the remembered key");
                Ok(true)
            }
            Err(VaultError::WrongPassword) => {
                // Stale key (password changed elsewhere): forget it.
                self.keys.remove(&file.id);
                Ok(false)
            }
            Err(e) => Err(e),
        }
    }

    pub fn lock(&self) {
        let mut state = self.lock_state();
        if let State::Unlocked { file, .. } = &*state {
            let file = file.clone();
            // Dropping the unlocked state wipes the data key and secrets.
            *state = State::Locked(file);
            tracing::info!("vault locked");
        }
    }

    /// Stops remembering the key on this PC.
    pub fn forget(&self) {
        let state = self.lock_state();
        let id = match &*state {
            State::Locked(f) | State::Unlocked { file: f, .. } => Some(f.id.clone()),
            State::Missing => None,
        };
        if let Some(id) = id {
            self.keys.remove(&id);
        }
    }

    pub fn change_password(&self, old: &str, new: &str) -> Result<(), VaultError> {
        check_new_password(new)?;
        let mut state = self.lock_state();
        let State::Unlocked { file, data_key, .. } = &mut *state else {
            return Err(VaultError::Locked);
        };
        // Ask for the old password even when unlocked, so a passer-by cannot change it.
        let old_kek = Self::kek_for(file, old)?;
        crypto::open(&old_kek, &file.key, AAD_KEY)?;
        let remembered = self.keys.load(&file.id).is_some();
        let (kdf, key, kek) = self.wrap(new, data_key)?;
        let mut next = file.clone();
        next.kdf = kdf;
        next.key = key;
        self.write(&next)?;
        if remembered {
            self.keys.save(&next.id, &kek).map_err(VaultError::Io)?;
        }
        *file = next;
        self.touch();
        tracing::info!("vault password changed");
        Ok(())
    }

    pub fn set_auto_lock(&self, minutes: u32) -> Result<(), VaultError> {
        if minutes > 24 * 60 {
            return Err(VaultError::Invalid("auto-lock"));
        }
        let mut state = self.lock_state();
        let State::Unlocked { file, .. } = &mut *state else {
            return Err(VaultError::Locked);
        };
        let mut next = file.clone();
        next.auto_lock_minutes = minutes;
        self.write(&next)?;
        *file = next;
        Ok(())
    }

    fn update<T>(
        &self,
        f: impl FnOnce(&mut VaultData) -> Result<T, VaultError>,
    ) -> Result<T, VaultError> {
        let mut state = self.lock_state();
        let State::Unlocked {
            file,
            data_key,
            data,
        } = &mut *state
        else {
            return Err(VaultError::Locked);
        };
        let out = f(data)?;
        let mut next = file.clone();
        next.data = Self::seal_data(data_key, data)?;
        self.write(&next)?;
        *file = next;
        self.touch();
        Ok(out)
    }

    pub fn set_secret(
        &self,
        id: &str,
        kind: SecretKind,
        value: Zeroizing<String>,
    ) -> Result<(), VaultError> {
        check_secret_id(id)?;
        if value.is_empty() || value.len() > MAX_SECRET_BYTES {
            return Err(VaultError::Invalid("secret"));
        }
        self.update(|data| {
            if data.secrets.len() >= MAX_SECRETS && !data.secrets.contains_key(id) {
                return Err(VaultError::Invalid("too many secrets"));
            }
            data.secrets.insert(id.to_owned(), Secret { kind, value });
            Ok(())
        })
    }

    pub fn remove_secret(&self, id: &str) -> Result<(), VaultError> {
        self.update(|data| {
            data.secrets.remove(id);
            Ok(())
        })
    }

    /// Removes every secret whose id starts with `prefix` (a deleted session's).
    pub fn remove_prefix(&self, prefix: &str) -> Result<(), VaultError> {
        self.update(|data| {
            data.secrets.retain(|k, _| !k.starts_with(prefix));
            Ok(())
        })
    }

    /// A copy of a secret, for Rust-side use only. `None` when locked or absent.
    pub fn secret(&self, id: &str) -> Option<Zeroizing<String>> {
        let state = self.lock_state();
        let State::Unlocked { data, .. } = &*state else {
            return None;
        };
        let value = data.secrets.get(id).map(|s| s.value.clone());
        drop(state);
        if value.is_some() {
            self.touch();
        }
        value
    }

    /// Ids of stored secrets starting with `prefix`; never their values.
    pub fn secret_ids(&self, prefix: &str) -> Option<Vec<String>> {
        let state = self.lock_state();
        let State::Unlocked { data, .. } = &*state else {
            return None;
        };
        Some(
            data.secrets
                .keys()
                .filter(|k| k.starts_with(prefix))
                .cloned()
                .collect(),
        )
    }

    /// Encrypts other app data (command history) with the data key, so it
    /// opens only while the vault is unlocked. `aad` names what it is.
    pub fn seal_extra(&self, plaintext: &[u8], aad: &[u8]) -> Result<(String, Sealed), VaultError> {
        let state = self.lock_state();
        let State::Unlocked { file, data_key, .. } = &*state else {
            return Err(VaultError::Locked);
        };
        Ok((file.id.clone(), crypto::seal(data_key, plaintext, aad)?))
    }

    /// Opens data sealed by [`Vault::seal_extra`] for this vault (`vault_id`).
    pub fn open_extra(
        &self,
        vault_id: &str,
        sealed: &Sealed,
        aad: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, VaultError> {
        let state = self.lock_state();
        let State::Unlocked { file, data_key, .. } = &*state else {
            return Err(VaultError::Locked);
        };
        if file.id != vault_id {
            // Made with a vault that was since replaced: unreadable.
            return Err(VaultError::Corrupt("other vault".into()));
        }
        Ok(crypto::open(data_key, sealed, aad)?)
    }

    pub fn is_unlocked(&self) -> bool {
        matches!(*self.lock_state(), State::Unlocked { .. })
    }

    /// All secrets, for an encrypted backup. Requires the vault to be unlocked.
    pub fn export_secrets(
        &self,
    ) -> Result<Vec<(String, SecretKind, Zeroizing<String>)>, VaultError> {
        let state = self.lock_state();
        let State::Unlocked { data, .. } = &*state else {
            return Err(VaultError::Locked);
        };
        Ok(data
            .secrets
            .iter()
            .map(|(k, s)| (k.clone(), s.kind, s.value.clone()))
            .collect())
    }

    /// Notes user activity, postponing the automatic lock.
    pub fn note_activity(&self) {
        if matches!(*self.lock_state(), State::Unlocked { .. }) {
            self.touch();
        }
    }

    /// Locks if unlocked and idle longer than the configured time. Returns
    /// `true` when it locked.
    pub fn lock_if_idle(&self) -> bool {
        let minutes = match &*self.lock_state() {
            State::Unlocked { file, .. } => file.auto_lock_minutes,
            _ => return false,
        };
        if minutes == 0 {
            return false;
        }
        let idle = self
            .last_used
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .elapsed();
        if idle >= Duration::from_secs(u64::from(minutes) * 60) {
            self.lock();
            return true;
        }
        false
    }

    #[cfg(test)]
    fn pretend_idle(&self, d: Duration) {
        *self.last_used.lock().unwrap() = Instant::now() - d;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use keystore::MemoryKeyStore;
    use std::sync::Arc;

    struct SharedKeys(Arc<MemoryKeyStore>);
    impl KeyStore for SharedKeys {
        fn save(&self, id: &str, key: &[u8; crypto::KEY_LEN]) -> Result<(), String> {
            self.0.save(id, key)
        }
        fn load(&self, id: &str) -> Option<Key> {
            self.0.load(id)
        }
        fn remove(&self, id: &str) {
            self.0.remove(id)
        }
    }

    fn temp_path(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("tac-vault-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir.join("vault.json")
    }

    fn vault(path: &Path, keys: &Arc<MemoryKeyStore>) -> Vault {
        Vault::with_kdf(
            path.to_owned(),
            Box::new(SharedKeys(keys.clone())),
            KdfParams::TEST,
        )
    }

    fn secret(s: &str) -> Zeroizing<String> {
        Zeroizing::new(s.to_owned())
    }

    #[test]
    fn opens_without_a_master_password() {
        let path = temp_path("auto");
        let keys = Arc::new(MemoryKeyStore::default());
        let v = vault(&path, &keys);
        assert!(v.open_automatic().unwrap());
        v.set_secret("session:a:secret", SecretKind::Password, secret("hunter2"))
            .unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("hunter2"));
        assert_eq!(v.status().auto_lock_minutes, 0);

        // Next start: opens by itself with the key kept on this PC.
        let again = vault(&path, &keys);
        assert!(again.open_automatic().unwrap());
        assert_eq!(
            again.secret("session:a:secret").unwrap().as_str(),
            "hunter2"
        );

        // Without that key (another PC or account) it stays closed.
        let elsewhere = vault(&path, &Arc::new(MemoryKeyStore::default()));
        assert!(!elsewhere.open_automatic().unwrap());
        assert!(elsewhere.secret("session:a:secret").is_none());
    }

    #[test]
    fn an_older_vault_asks_for_its_password_once() {
        let path = temp_path("legacy");
        let keys = Arc::new(MemoryKeyStore::default());
        vault(&path, &keys).create("correct horse", false).unwrap();

        let v = vault(&path, &keys);
        assert!(!v.open_automatic().unwrap());
        v.unlock("correct horse", true).unwrap();
        assert!(vault(&path, &keys).open_automatic().unwrap());
    }

    #[test]
    fn create_store_lock_and_unlock() {
        let path = temp_path("basic");
        let keys = Arc::new(MemoryKeyStore::default());
        let v = vault(&path, &keys);
        assert!(!v.status().exists);
        assert_eq!(
            v.create("short", false).unwrap_err(),
            VaultError::WeakPassword
        );
        v.create("correct horse", false).unwrap();
        v.set_secret(
            "session:a:password",
            SecretKind::Password,
            secret("hunter2"),
        )
        .unwrap();
        assert_eq!(v.secret("session:a:password").unwrap().as_str(), "hunter2");

        // The file holds no plaintext.
        let text = fs::read_to_string(&path).unwrap();
        assert!(!text.contains("hunter2") && !text.contains("session:a"));

        v.lock();
        assert!(v.secret("session:a:password").is_none());
        assert_eq!(
            v.set_secret("x", SecretKind::Password, secret("y"))
                .unwrap_err(),
            VaultError::Locked
        );
        assert_eq!(
            v.unlock("wrong password", false).unwrap_err(),
            VaultError::WrongPassword
        );

        // A fresh process reads the file and unlocks it.
        let v2 = vault(&path, &keys);
        assert_eq!(
            v2.status(),
            VaultStatus {
                exists: true,
                unlocked: false,
                remembered: false,
                auto_lock_minutes: 15
            }
        );
        v2.unlock("correct horse", false).unwrap();
        assert_eq!(v2.secret("session:a:password").unwrap().as_str(), "hunter2");
        assert_eq!(
            v2.secret_ids("session:a:").unwrap(),
            vec!["session:a:password".to_owned()]
        );
        v2.remove_prefix("session:a:").unwrap();
        assert!(v2.secret("session:a:password").is_none());
    }

    #[test]
    fn remembered_key_and_password_change() {
        let path = temp_path("remember");
        let keys = Arc::new(MemoryKeyStore::default());
        let v = vault(&path, &keys);
        v.create("first password", true).unwrap();
        v.set_secret("k", SecretKind::Passphrase, secret("pp"))
            .unwrap();
        v.lock();
        assert!(v.status().remembered);
        assert!(v.unlock_remembered().unwrap());
        assert_eq!(v.secret("k").unwrap().as_str(), "pp");

        assert_eq!(
            v.change_password("not it", "second password").unwrap_err(),
            VaultError::WrongPassword
        );
        v.change_password("first password", "second password")
            .unwrap();
        v.lock();
        assert_eq!(
            v.unlock("first password", false).unwrap_err(),
            VaultError::WrongPassword
        );
        // The remembered key followed the change.
        assert!(v.unlock_remembered().unwrap());
        v.lock();
        v.forget();
        assert!(!v.unlock_remembered().unwrap());
        v.unlock("second password", false).unwrap();
        assert_eq!(v.secret("k").unwrap().as_str(), "pp");
    }

    #[test]
    fn tampered_file_is_rejected() {
        let path = temp_path("tamper");
        let keys = Arc::new(MemoryKeyStore::default());
        let v = vault(&path, &keys);
        v.create("correct horse", false).unwrap();
        v.lock();
        let mut file: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        let ct = file["data"]["ct"].as_str().unwrap().to_owned();
        let mut bytes = crypto::decode(&ct).unwrap();
        bytes[3] ^= 0x80;
        file["data"]["ct"] = serde_json::Value::String(crypto::encode(&bytes));
        fs::write(&path, file.to_string()).unwrap();
        let v2 = vault(&path, &keys);
        assert!(matches!(
            v2.unlock("correct horse", false),
            Err(VaultError::Corrupt(_))
        ));
    }

    #[test]
    fn locks_itself_when_idle() {
        let path = temp_path("idle");
        let keys = Arc::new(MemoryKeyStore::default());
        let v = vault(&path, &keys);
        v.create("correct horse", false).unwrap();
        assert!(!v.lock_if_idle());
        v.pretend_idle(Duration::from_secs(16 * 60));
        assert!(v.lock_if_idle());
        assert!(!v.status().unlocked);

        v.unlock("correct horse", false).unwrap();
        v.set_auto_lock(0).unwrap();
        v.pretend_idle(Duration::from_secs(48 * 3600));
        assert!(!v.lock_if_idle());
    }

    #[test]
    fn validates_ids_and_sizes() {
        let path = temp_path("validate");
        let keys = Arc::new(MemoryKeyStore::default());
        let v = vault(&path, &keys);
        v.create("correct horse", false).unwrap();
        assert!(v
            .set_secret("bad id!", SecretKind::Password, secret("x"))
            .is_err());
        assert!(v
            .set_secret("ok", SecretKind::Password, secret(""))
            .is_err());
        let big = "x".repeat(MAX_SECRET_BYTES + 1);
        assert!(v
            .set_secret("ok", SecretKind::Password, Zeroizing::new(big))
            .is_err());
        assert_eq!(
            v.create("another password", false).unwrap_err(),
            VaultError::Exists
        );
    }
}
