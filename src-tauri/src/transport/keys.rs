//! SSH key files in the user's `.ssh` folder: list, generate, and the
//! command that adds a public key to a server's `authorized_keys`.
//! Private keys are written to disk only; they never leave Rust.

use std::path::{Path, PathBuf};

use russh::keys::ssh_key::{Algorithm, HashAlg, LineEnding, PrivateKey, PublicKey};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

/// Largest `.pub` file read.
const MAX_PUB: u64 = 16 * 1024;
const MAX_KEYS: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyType {
    Ed25519,
    Rsa,
}

/// A key pair as the key screen shows it. The public key is not a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub name: String,
    /// The private key file (what a session uses).
    pub path: String,
    pub algorithm: String,
    pub fingerprint: String,
    pub comment: String,
    pub public_key: String,
}

#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    #[error("invalid {0}")]
    Invalid(&'static str),
    #[error("a key with this name already exists")]
    Exists,
    #[error("io: {0}")]
    Io(String),
    #[error("key: {0}")]
    Key(String),
}

impl From<std::io::Error> for KeyError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e.to_string())
    }
}

impl From<russh::keys::ssh_key::Error> for KeyError {
    fn from(e: russh::keys::ssh_key::Error) -> Self {
        Self::Key(e.to_string())
    }
}

pub fn ssh_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(|h| PathBuf::from(h).join(".ssh"))
}

/// A file name for a new key: letters, digits, `.`, `_`, `-`.
pub fn check_name(name: &str) -> Result<(), KeyError> {
    let ok = !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && !name.ends_with(".pub")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    ok.then_some(()).ok_or(KeyError::Invalid("name"))
}

fn info(private: &Path, public: &PublicKey) -> Result<KeyInfo, KeyError> {
    Ok(KeyInfo {
        name: private
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: private.display().to_string(),
        algorithm: public.algorithm().as_str().to_owned(),
        fingerprint: public.fingerprint(HashAlg::Sha256).to_string(),
        comment: AsRef::<str>::as_ref(public.comment()).to_owned(),
        public_key: public.to_openssh()?,
    })
}

/// Reads a public key file.
pub fn read_public(path: &Path) -> Result<PublicKey, KeyError> {
    let meta = std::fs::metadata(path)?;
    if !meta.is_file() || meta.len() > MAX_PUB {
        return Err(KeyError::Invalid("public key"));
    }
    let text = std::fs::read_to_string(path)?;
    Ok(PublicKey::from_openssh(text.trim())?)
}

/// Key pairs in `dir`: every `x.pub` that has a private file `x` beside it.
pub fn list(dir: &Path) -> Vec<KeyInfo> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut keys: Vec<KeyInfo> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let private = path.to_str()?.strip_suffix(".pub").map(PathBuf::from)?;
            if !private.is_file() {
                return None;
            }
            let public = read_public(&path).ok()?;
            info(&private, &public).ok()
        })
        .take(MAX_KEYS)
        .collect();
    keys.sort_by(|a, b| a.name.cmp(&b.name));
    keys
}

/// Makes a key pair `dir/name` and `dir/name.pub`. With a passphrase the
/// private key is encrypted (OpenSSH format, AES-256-CTR, bcrypt KDF).
pub fn generate(
    dir: &Path,
    name: &str,
    kind: KeyType,
    comment: &str,
    passphrase: Option<Zeroizing<String>>,
) -> Result<KeyInfo, KeyError> {
    check_name(name)?;
    if comment.len() > 200 || comment.chars().any(char::is_control) {
        return Err(KeyError::Invalid("comment"));
    }
    let private_path = dir.join(name);
    let public_path = dir.join(format!("{name}.pub"));
    if private_path.exists() || public_path.exists() {
        return Err(KeyError::Exists);
    }
    std::fs::create_dir_all(dir)?;
    let algorithm = match kind {
        KeyType::Ed25519 => Algorithm::Ed25519,
        KeyType::Rsa => Algorithm::Rsa { hash: None },
    };
    let mut rng = rand::rng();
    let mut key = PrivateKey::random(&mut rng, algorithm)?;
    key.set_comment(comment);
    let key = match passphrase.as_deref().filter(|p| !p.is_empty()) {
        Some(p) => key.encrypt(&mut rng, p.as_bytes())?,
        None => key,
    };
    let text = key.to_openssh(LineEnding::LF)?;
    // `create_new` so an existing file is never overwritten.
    write_new(&private_path, text.as_bytes())?;
    let public = key.public_key().clone();
    let line = format!("{}\n", public.to_openssh()?);
    if let Err(e) = write_new(&public_path, line.as_bytes()) {
        let _ = std::fs::remove_file(&private_path);
        return Err(e);
    }
    tracing::info!(algorithm = public.algorithm().as_str(), "ssh key generated");
    info(&private_path, &public)
}

fn write_new(path: &Path, bytes: &[u8]) -> Result<(), KeyError> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => KeyError::Exists,
            _ => KeyError::Io(e.to_string()),
        })?;
    file.write_all(bytes)?;
    file.sync_all()?;
    Ok(())
}

/// A POSIX shell command that adds `key` to `~/.ssh/authorized_keys` once.
/// Prints `added` or `present`.
pub fn install_command(key: &PublicKey) -> Result<String, KeyError> {
    let line = key.to_openssh()?;
    let q = crate::files::scp::quote(&line);
    Ok(format!(
        "umask 077; mkdir -p ~/.ssh && touch ~/.ssh/authorized_keys && \
         if grep -qxF -- {q} ~/.ssh/authorized_keys; then echo present; \
         else printf '%s\\n' {q} >> ~/.ssh/authorized_keys && echo added; fi"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_lists_and_never_overwrites() {
        let dir = std::env::temp_dir().join(format!("tac-keys-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let made = generate(&dir, "id_test", KeyType::Ed25519, "me@pc", None).unwrap();
        assert_eq!(made.algorithm, "ssh-ed25519");
        assert!(made.public_key.ends_with(" me@pc"));
        let enc = generate(
            &dir,
            "id_locked",
            KeyType::Ed25519,
            "",
            Some(Zeroizing::new("correct horse".into())),
        )
        .unwrap();
        let text = std::fs::read_to_string(dir.join("id_locked")).unwrap();
        assert!(PrivateKey::from_openssh(&text).unwrap().is_encrypted());
        assert!(matches!(
            generate(&dir, "id_test", KeyType::Ed25519, "", None),
            Err(KeyError::Exists)
        ));
        let names: Vec<_> = list(&dir).into_iter().map(|k| k.name).collect();
        assert_eq!(names, ["id_locked", "id_test"]);
        assert_eq!(list(&dir)[0].fingerprint, enc.fingerprint);
        assert!(check_name("../x").is_err());
        assert!(check_name("id.pub").is_err());
    }

    #[test]
    fn install_command_quotes_the_key() {
        let key = PublicKey::from_openssh(
            "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl it's me",
        )
        .unwrap();
        let cmd = install_command(&key).unwrap();
        assert!(cmd.contains(r"'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl it'\''s me'"));
    }
}
