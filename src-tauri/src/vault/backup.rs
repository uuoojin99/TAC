//! Encrypted backup files: saved sessions and, if chosen, their secrets,
//! sealed with a password of the user's choosing (Argon2id + XChaCha20-Poly1305).

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::crypto::{self, KdfParams, Sealed, SALT_LEN};
use super::{SecretKind, VaultError, MAX_PASSWORD_BYTES, MIN_PASSWORD_CHARS};
use crate::session::store::SavedSession;

const AAD: &[u8] = b"tac-backup-v1";
const FORMAT: &str = "tac-backup";
pub const MAX_BACKUP_BYTES: usize = 32 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
struct BackupFile {
    format: String,
    version: u32,
    kdf: KdfParams,
    salt: String,
    data: Sealed,
}

#[derive(Serialize, Deserialize)]
pub struct BackupSecret {
    /// Session id the secret belongs to.
    pub session: String,
    pub kind: SecretKind,
    pub value: Zeroizing<String>,
}

#[derive(Serialize, Deserialize, Default)]
pub struct BackupData {
    pub sessions: Vec<SavedSession>,
    #[serde(default)]
    pub secrets: Vec<BackupSecret>,
}

pub fn seal(data: &BackupData, password: &str, kdf: KdfParams) -> Result<String, VaultError> {
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(VaultError::Invalid("password"));
    }
    if password.chars().count() < MIN_PASSWORD_CHARS {
        return Err(VaultError::WeakPassword);
    }
    let salt = crypto::random::<SALT_LEN>()?;
    let key = crypto::derive_key(password, &salt, kdf)?;
    let json = Zeroizing::new(serde_json::to_vec(data).map_err(|e| VaultError::Io(e.to_string()))?);
    let file = BackupFile {
        format: FORMAT.into(),
        version: 1,
        kdf,
        salt: crypto::encode(&salt),
        data: crypto::seal(&key, &json, AAD)?,
    };
    serde_json::to_string_pretty(&file).map_err(|e| VaultError::Io(e.to_string()))
}

pub fn open(text: &str, password: &str) -> Result<BackupData, VaultError> {
    if password.len() > MAX_PASSWORD_BYTES {
        return Err(VaultError::WrongPassword);
    }
    let file: BackupFile =
        serde_json::from_str(text).map_err(|_| VaultError::Corrupt("not a backup".into()))?;
    if file.format != FORMAT || file.version != 1 {
        return Err(VaultError::Corrupt("not a backup".into()));
    }
    let salt = crypto::decode(&file.salt)?;
    let key = crypto::derive_key(password, &salt, file.kdf)?;
    let json = crypto::open(&key, &file.data, AAD)?;
    serde_json::from_slice(&json).map_err(|e| VaultError::Corrupt(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::ssh::AuthInput;
    use crate::session::store::Target;

    #[test]
    fn round_trip_and_wrong_password() {
        let data = BackupData {
            sessions: vec![SavedSession {
                id: "abc".into(),
                name: "web".into(),
                folder: String::new(),
                tags: vec![],
                target: Target::Ssh {
                    host: "h".into(),
                    port: 22,
                    user: "u".into(),
                    auth: AuthInput::Password,
                    options: Default::default(),
                },
                last_used: None,
                no_history: false,
                color: None,
                encoding: None,
                log_output: false,
            }],
            secrets: vec![BackupSecret {
                session: "abc".into(),
                kind: SecretKind::Password,
                value: Zeroizing::new("hunter2".into()),
            }],
        };
        let text = seal(&data, "backup password", KdfParams::TEST).unwrap();
        assert!(!text.contains("hunter2") && !text.contains("web"));
        let back = open(&text, "backup password").unwrap();
        assert_eq!(back.sessions, data.sessions);
        assert_eq!(back.secrets[0].value.as_str(), "hunter2");
        assert_eq!(
            open(&text, "other password").err(),
            Some(VaultError::WrongPassword)
        );
        assert!(matches!(open("{}", "x"), Err(VaultError::Corrupt(_))));
        assert_eq!(
            seal(&data, "short", KdfParams::TEST).err(),
            Some(VaultError::WeakPassword)
        );
    }
}
