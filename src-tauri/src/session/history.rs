//! Command history, kept encrypted with the vault's data key in
//! `history.json`. It is readable and recorded only while the vault is
//! unlocked; locking drops the copy in memory.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::vault::crypto::Sealed;
use crate::vault::{Vault, VaultError};

const AAD: &[u8] = b"tac-history-v1";
pub const MAX_ENTRIES: usize = 5000;
pub const MAX_COMMAND: usize = 4096;
pub const MAX_SCOPE: usize = 200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub command: String,
    /// Which session it was typed in: a saved session id or a target label.
    pub scope: String,
    /// Seconds since 1970.
    pub at: u64,
}

#[derive(Serialize, Deserialize)]
struct HistoryFile {
    version: u32,
    vault: String,
    data: Sealed,
}

pub struct HistoryStore {
    path: PathBuf,
    vault: Arc<Vault>,
    cache: Mutex<Option<Vec<HistoryEntry>>>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// A command worth keeping: one line, no control characters, not too long.
pub fn clean_command(command: &str) -> Option<String> {
    let c = command.trim();
    if c.is_empty() || c.len() > MAX_COMMAND || c.chars().any(|ch| ch.is_control() && ch != '\t') {
        return None;
    }
    Some(c.to_owned())
}

pub fn check_scope(scope: &str) -> bool {
    !scope.is_empty() && scope.len() <= MAX_SCOPE && !scope.chars().any(char::is_control)
}

impl HistoryStore {
    pub fn new(path: PathBuf, vault: Arc<Vault>) -> Self {
        Self {
            path,
            vault,
            cache: Mutex::new(None),
        }
    }

    /// Forgets the decrypted copy (the vault was locked).
    pub fn forget_cache(&self) {
        *self.cache.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }

    fn load(&self) -> Result<Vec<HistoryEntry>, VaultError> {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(t) => t,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(VaultError::Io(e.to_string())),
        };
        let Ok(file) = serde_json::from_str::<HistoryFile>(&text) else {
            return Ok(Vec::new());
        };
        match self.vault.open_extra(&file.vault, &file.data, AAD) {
            Ok(plain) => Ok(serde_json::from_slice(&plain).unwrap_or_default()),
            // From an older vault (or damaged): start again.
            Err(VaultError::Corrupt(_)) => Ok(Vec::new()),
            Err(e) => Err(e),
        }
    }

    fn save(&self, entries: &[HistoryEntry]) -> Result<(), VaultError> {
        let json =
            Zeroizing::new(serde_json::to_vec(entries).map_err(|e| VaultError::Io(e.to_string()))?);
        let (vault, data) = self.vault.seal_extra(&json, AAD)?;
        let text = serde_json::to_string(&HistoryFile {
            version: 1,
            vault,
            data,
        })
        .map_err(|e| VaultError::Io(e.to_string()))?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, text).map_err(|e| VaultError::Io(e.to_string()))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| VaultError::Io(e.to_string()))
    }

    /// Runs `f` on the decrypted entries; saves when it returns `true`.
    fn with<T>(
        &self,
        f: impl FnOnce(&mut Vec<HistoryEntry>) -> (T, bool),
    ) -> Result<T, VaultError> {
        if !self.vault.is_unlocked() {
            self.forget_cache();
            return Err(VaultError::Locked);
        }
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if cache.is_none() {
            *cache = Some(self.load()?);
        }
        let entries = cache.as_mut().expect("loaded above");
        let (value, changed) = f(entries);
        if changed {
            self.save(entries)?;
        }
        Ok(value)
    }

    /// Records a command. Returns `false` when the vault is locked or missing
    /// (nothing is recorded then).
    pub fn add(&self, scope: &str, command: &str) -> Result<bool, VaultError> {
        let Some(command) = clean_command(command) else {
            return Ok(false);
        };
        match self.with(|entries| {
            entries.retain(|e| !(e.scope == scope && e.command == command));
            entries.push(HistoryEntry {
                command,
                scope: scope.to_owned(),
                at: now(),
            });
            if entries.len() > MAX_ENTRIES {
                let extra = entries.len() - MAX_ENTRIES;
                entries.drain(..extra);
            }
            ((), true)
        }) {
            Ok(()) => Ok(true),
            Err(VaultError::Locked | VaultError::Missing) => Ok(false),
            Err(e) => Err(e),
        }
    }

    /// Newest first. `scope` limits to one session; every word of `query`
    /// must appear in the command.
    pub fn search(
        &self,
        scope: Option<&str>,
        query: &str,
        limit: usize,
    ) -> Result<Vec<HistoryEntry>, VaultError> {
        let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
        self.with(|entries| {
            let mut seen = std::collections::HashSet::new();
            let found = entries
                .iter()
                .rev()
                .filter(|e| scope.is_none_or(|s| e.scope == s))
                .filter(|e| {
                    let c = e.command.to_lowercase();
                    words.iter().all(|w| c.contains(w.as_str()))
                })
                // The same command from several sessions shows once in "all".
                .filter(|e| scope.is_some() || seen.insert(e.command.clone()))
                .take(limit)
                .cloned()
                .collect();
            (found, false)
        })
    }

    /// The newest command starting with `prefix` (this session first).
    pub fn suggest(&self, scope: &str, prefix: &str) -> Result<Option<String>, VaultError> {
        if prefix.trim().is_empty() {
            return Ok(None);
        }
        self.with(|entries| {
            let pick = |same: bool| {
                entries
                    .iter()
                    .rev()
                    .filter(|e| (e.scope == scope) == same)
                    .find(|e| e.command.starts_with(prefix) && e.command.len() > prefix.len())
                    .map(|e| e.command.clone())
            };
            (pick(true).or_else(|| pick(false)), false)
        })
    }

    pub fn remove(&self, scope: &str, command: &str) -> Result<(), VaultError> {
        self.with(|entries| {
            let before = entries.len();
            entries.retain(|e| !(e.scope == scope && e.command == command));
            ((), entries.len() != before)
        })
    }

    pub fn clear(&self, scope: Option<&str>) -> Result<(), VaultError> {
        self.with(|entries| {
            match scope {
                Some(s) => entries.retain(|e| e.scope != s),
                None => entries.clear(),
            }
            ((), true)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::crypto::KdfParams;
    use crate::vault::keystore::MemoryKeyStore;

    fn setup(name: &str) -> (Arc<Vault>, HistoryStore, PathBuf) {
        let dir = std::env::temp_dir().join(format!("tac-history-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let vault = Arc::new(Vault::with_kdf(
            dir.join("vault.json"),
            Box::new(MemoryKeyStore::default()),
            KdfParams::TEST,
        ));
        let store = HistoryStore::new(dir.join("history.json"), vault.clone());
        (vault, store, dir)
    }

    #[test]
    fn records_only_while_unlocked_and_stays_encrypted() {
        let (vault, store, dir) = setup("lock");
        assert!(!store.add("a", "ls -la").unwrap());
        vault.create("correct horse", false).unwrap();
        assert!(store.add("a", "ls -la").unwrap());
        assert!(store.add("a", "cd /var/log").unwrap());
        assert!(store.add("b", "cd /var/log").unwrap());
        assert!(store.add("a", "ls -la").unwrap());
        assert!(!store.add("a", "  ").unwrap());
        let text = std::fs::read_to_string(dir.join("history.json")).unwrap();
        assert!(!text.contains("ls -la"));

        let all: Vec<_> = store
            .search(None, "", 10)
            .unwrap()
            .into_iter()
            .map(|e| e.command)
            .collect();
        assert_eq!(all, ["ls -la", "cd /var/log"]);
        assert_eq!(store.search(Some("b"), "", 10).unwrap().len(), 1);
        assert_eq!(
            store.search(None, "VAR", 10).unwrap()[0].command,
            "cd /var/log"
        );
        assert_eq!(store.suggest("b", "ls").unwrap().as_deref(), Some("ls -la"));
        assert_eq!(
            store.suggest("a", "cd /v").unwrap().as_deref(),
            Some("cd /var/log")
        );

        vault.lock();
        assert!(matches!(
            store.search(None, "", 10),
            Err(VaultError::Locked)
        ));
        vault.unlock("correct horse", false).unwrap();
        assert_eq!(store.search(Some("a"), "", 10).unwrap().len(), 2);
        store.clear(Some("a")).unwrap();
        assert_eq!(store.search(None, "", 10).unwrap().len(), 1);
    }

    #[test]
    fn cleans_commands() {
        assert_eq!(clean_command("  git status "), Some("git status".into()));
        assert_eq!(clean_command("a\u{1b}[A"), None);
        assert_eq!(clean_command(&"x".repeat(MAX_COMMAND + 1)), None);
        assert!(check_scope("user@host"));
        assert!(!check_scope(""));
    }
}
