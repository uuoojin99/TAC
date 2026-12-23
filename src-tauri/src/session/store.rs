//! Saved sessions and recent connections, in `sessions.json`.
//!
//! The file holds connection details only (host, port, user, key path).
//! Passwords and passphrases are kept in the vault under [`secret_id`].

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::commands::ssh::{validate_target, AuthInput};
use crate::files::ftp::FtpTarget;
use crate::transport::forward::{ForwardSpec, MAX_FORWARDS};
use crate::transport::serial::SerialSettings;
use crate::transport::ssh::MAX_JUMPS;
use crate::transport::telnet::TelnetTarget;
use crate::vault::crypto;

pub const MAX_SESSIONS: usize = 5000;
pub const MAX_RECENT: usize = 10;
const MAX_NAME: usize = 100;
const MAX_FOLDER_DEPTH: usize = 8;
const MAX_SEGMENT: usize = 64;
const MAX_TAGS: usize = 16;
const MAX_TAG: usize = 32;

/// SSH extras, kept out of the JSON when unused.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshOptions {
    /// Saved SSH sessions to go through first, in order (ProxyJump).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub jumps: Vec<String>,
    /// Forwards started with the session.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub forwards: Vec<ForwardSpec>,
    /// Lets the server use this PC's SSH agent. Off unless chosen.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub agent_forward: bool,
}

impl SshOptions {
    pub fn validate(&self) -> Result<(), StoreError> {
        if self.jumps.len() > MAX_JUMPS || self.jumps.iter().any(|j| j.is_empty() || j.len() > 64) {
            return Err(StoreError::Invalid("jumps"));
        }
        if self.forwards.len() > MAX_FORWARDS || self.forwards.iter().any(|f| f.validate().is_err())
        {
            return Err(StoreError::Invalid("forwards"));
        }
        Ok(())
    }
}

/// What a session connects to. Same shape as the frontend's `SessionTarget`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Target {
    Local {
        shell_id: String,
    },
    Ssh {
        host: String,
        port: u16,
        user: String,
        auth: AuthInput,
        #[serde(flatten, default)]
        options: SshOptions,
    },
    Telnet {
        host: String,
        port: u16,
    },
    Serial {
        #[serde(flatten)]
        settings: SerialSettings,
    },
    /// FTP or FTPS. A file-only session: it opens a file browser tab.
    Ftp {
        #[serde(flatten)]
        ftp: FtpTarget,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSession {
    pub id: String,
    pub name: String,
    /// `""` for the top level, otherwise `a/b/c`.
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub target: Target,
    /// Milliseconds since 1970.
    #[serde(default)]
    pub last_used: Option<u64>,
    /// Commands typed in this session are not kept in the history.
    #[serde(default)]
    pub no_history: bool,
    /// Terminal background for this session, `#rrggbb`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Server character set other than UTF-8, such as `euc-kr`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    /// Save the output to a file from the moment it connects.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub log_output: bool,
}

/// A session as the editor sends it. No id means a new session.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInput {
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub target: Target,
    #[serde(default)]
    pub no_history: bool,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub encoding: Option<String>,
    #[serde(default)]
    pub log_output: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recent {
    pub target: Target,
    pub at: u64,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct StoreFile {
    version: u32,
    sessions: Vec<SavedSession>,
    #[serde(default)]
    recent: Vec<Recent>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum StoreError {
    #[error("invalid {0}")]
    Invalid(&'static str),
    #[error("not found")]
    NotFound,
    #[error("too many sessions")]
    TooMany,
    #[error("i/o: {0}")]
    Io(String),
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// The vault entry holding a session's password or key passphrase.
pub fn secret_id(session_id: &str) -> String {
    format!("session:{session_id}:secret")
}

pub const SECRET_PREFIX: &str = "session:";

/// The session id inside a [`secret_id`], if it is one.
pub fn session_of_secret(secret: &str) -> Option<&str> {
    secret.strip_prefix(SECRET_PREFIX)?.split(':').next()
}

/// A terminal color: `#rrggbb`, or none.
fn check_color(color: Option<&str>) -> Result<Option<String>, StoreError> {
    match color {
        None | Some("") => Ok(None),
        Some(c)
            if c.len() == 7
                && c.starts_with('#')
                && c[1..].bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            Ok(Some(c.to_ascii_lowercase()))
        }
        Some(_) => Err(StoreError::Invalid("color")),
    }
}

/// A character set from `session::codec`; UTF-8 (the default) is kept as none.
fn check_encoding(encoding: Option<&str>) -> Result<Option<String>, StoreError> {
    match encoding {
        None | Some("") | Some("utf-8") => Ok(None),
        Some(e) if crate::session::codec::by_name(e).is_some() => Ok(Some(e.to_owned())),
        Some(_) => Err(StoreError::Invalid("encoding")),
    }
}

fn new_id() -> Result<String, StoreError> {
    let bytes = crypto::random::<9>().map_err(|e| StoreError::Io(e.to_string()))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

fn clean_text(s: &str, max: usize) -> Option<String> {
    let s = s.trim();
    (!s.is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control))
        .then(|| s.to_owned())
}

/// Normalizes `a / b/` to `a/b`. Empty segments are dropped.
pub fn clean_folder(folder: &str) -> Result<String, StoreError> {
    let parts: Vec<String> = folder
        .split('/')
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| clean_text(p, MAX_SEGMENT).ok_or(StoreError::Invalid("folder")))
        .collect::<Result<_, _>>()?;
    if parts.len() > MAX_FOLDER_DEPTH {
        return Err(StoreError::Invalid("folder"));
    }
    Ok(parts.join("/"))
}

pub fn validate_target_input(target: &Target) -> Result<Target, StoreError> {
    match target {
        Target::Local { shell_id } => {
            let ok = !shell_id.is_empty()
                && shell_id.len() <= 128
                && shell_id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'));
            ok.then(|| target.clone())
                .ok_or(StoreError::Invalid("shell"))
        }
        Target::Ssh {
            host,
            port,
            user,
            auth,
            options,
        } => {
            validate_target(host, *port, user, auth.clone())
                .map_err(|_| StoreError::Invalid("target"))?;
            options.validate()?;
            Ok(Target::Ssh {
                host: host.trim().to_owned(),
                port: *port,
                user: user.clone(),
                auth: auth.clone(),
                options: options.clone(),
            })
        }
        Target::Telnet { host, port } => {
            let t = TelnetTarget::new(host, *port).map_err(|_| StoreError::Invalid("target"))?;
            Ok(Target::Telnet {
                host: t.host().to_owned(),
                port: t.port(),
            })
        }
        Target::Serial { settings } => {
            settings
                .validate()
                .map_err(|_| StoreError::Invalid("serial"))?;
            Ok(target.clone())
        }
        Target::Ftp { ftp } => {
            ftp.validate().map_err(|_| StoreError::Invalid("target"))?;
            Ok(Target::Ftp {
                ftp: FtpTarget {
                    host: ftp.host.trim().to_owned(),
                    ..ftp.clone()
                },
            })
        }
    }
}

fn validate(input: &SessionInput) -> Result<(String, String, Vec<String>, Target), StoreError> {
    let name = clean_text(&input.name, MAX_NAME).ok_or(StoreError::Invalid("name"))?;
    let folder = clean_folder(&input.folder)?;
    if input.tags.len() > MAX_TAGS {
        return Err(StoreError::Invalid("tags"));
    }
    let mut tags: Vec<String> = Vec::new();
    for t in &input.tags {
        let t = clean_text(t, MAX_TAG).ok_or(StoreError::Invalid("tags"))?;
        if !tags.contains(&t) {
            tags.push(t);
        }
    }
    let target = validate_target_input(&input.target)?;
    Ok((name, folder, tags, target))
}

pub struct SessionStore {
    path: PathBuf,
    file: Mutex<StoreFile>,
}

impl SessionStore {
    pub fn open(path: PathBuf) -> Self {
        let file = match fs::read_to_string(&path) {
            Ok(text) => match serde_json::from_str::<StoreFile>(&text) {
                Ok(f) => f,
                Err(e) => {
                    // Keep the unreadable file for the user to recover.
                    tracing::error!(error = %e, "sessions file could not be read");
                    let _ = fs::copy(&path, path.with_extension("json.bad"));
                    StoreFile::default()
                }
            },
            Err(_) => StoreFile::default(),
        };
        Self {
            path,
            file: Mutex::new(file),
        }
    }

    fn guard(&self) -> std::sync::MutexGuard<'_, StoreFile> {
        self.file.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(path: &Path, file: &StoreFile) -> Result<(), StoreError> {
        let io = |e: std::io::Error| StoreError::Io(e.to_string());
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(io)?;
        }
        let mut file = file.clone();
        file.version = 1;
        let text =
            serde_json::to_string_pretty(&file).map_err(|e| StoreError::Io(e.to_string()))?;
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, text).map_err(io)?;
        fs::rename(&tmp, path).map_err(io)
    }

    fn change<T>(
        &self,
        f: impl FnOnce(&mut StoreFile) -> Result<T, StoreError>,
    ) -> Result<T, StoreError> {
        let mut guard = self.guard();
        let mut next = guard.clone();
        let out = f(&mut next)?;
        Self::save(&self.path, &next)?;
        *guard = next;
        Ok(out)
    }

    pub fn sessions(&self) -> Vec<SavedSession> {
        self.guard().sessions.clone()
    }

    pub fn recent(&self) -> Vec<Recent> {
        self.guard().recent.clone()
    }

    pub fn get(&self, id: &str) -> Option<SavedSession> {
        self.guard().sessions.iter().find(|s| s.id == id).cloned()
    }

    pub fn upsert(&self, input: &SessionInput) -> Result<SavedSession, StoreError> {
        let (name, folder, tags, target) = validate(input)?;
        let color = check_color(input.color.as_deref())?;
        let encoding = check_encoding(input.encoding.as_deref())?;
        self.change(|file| match &input.id {
            Some(id) => {
                let s = file
                    .sessions
                    .iter_mut()
                    .find(|s| &s.id == id)
                    .ok_or(StoreError::NotFound)?;
                s.name = name;
                s.folder = folder;
                s.tags = tags;
                s.target = target;
                s.no_history = input.no_history;
                s.color = color;
                s.encoding = encoding;
                s.log_output = input.log_output;
                Ok(s.clone())
            }
            None => {
                if file.sessions.len() >= MAX_SESSIONS {
                    return Err(StoreError::TooMany);
                }
                let s = SavedSession {
                    id: new_id()?,
                    name,
                    folder,
                    tags,
                    target,
                    last_used: None,
                    no_history: input.no_history,
                    color: color.clone(),
                    encoding: encoding.clone(),
                    log_output: input.log_output,
                };
                file.sessions.push(s.clone());
                Ok(s)
            }
        })
    }

    /// Adds many sessions at once (import), skipping ones that already exist
    /// with the same name, folder and target. Returns, for each input, the
    /// session added for it.
    pub fn add_many(
        &self,
        inputs: &[SessionInput],
    ) -> Result<Vec<Option<SavedSession>>, StoreError> {
        self.change(|file| {
            let mut added = Vec::new();
            for input in inputs {
                let (Ok((name, folder, tags, target)), Ok(color), Ok(encoding)) = (
                    validate(input),
                    check_color(input.color.as_deref()),
                    check_encoding(input.encoding.as_deref()),
                ) else {
                    added.push(None);
                    continue;
                };
                let exists = file
                    .sessions
                    .iter()
                    .any(|s| s.name == name && s.folder == folder && s.target == target);
                if exists {
                    added.push(None);
                    continue;
                }
                if file.sessions.len() >= MAX_SESSIONS {
                    return Err(StoreError::TooMany);
                }
                let s = SavedSession {
                    id: new_id()?,
                    name,
                    folder,
                    tags,
                    target,
                    last_used: None,
                    no_history: input.no_history,
                    color: color.clone(),
                    encoding: encoding.clone(),
                    log_output: input.log_output,
                };
                file.sessions.push(s.clone());
                added.push(Some(s));
            }
            Ok(added)
        })
    }

    pub fn delete(&self, id: &str) -> Result<(), StoreError> {
        if !valid_id(id) {
            return Err(StoreError::Invalid("id"));
        }
        self.change(|file| {
            let before = file.sessions.len();
            file.sessions.retain(|s| s.id != id);
            if file.sessions.len() == before {
                return Err(StoreError::NotFound);
            }
            Ok(())
        })
    }

    /// Renames a folder and everything under it. Returns how many moved.
    pub fn rename_folder(&self, from: &str, to: &str) -> Result<usize, StoreError> {
        let from = clean_folder(from)?;
        let to = clean_folder(to)?;
        if from.is_empty() {
            return Err(StoreError::Invalid("folder"));
        }
        self.change(|file| {
            let mut n = 0;
            for s in &mut file.sessions {
                let rest = if s.folder == from {
                    Some("")
                } else {
                    s.folder.strip_prefix(&format!("{from}/"))
                };
                if let Some(rest) = rest {
                    let joined = [to.as_str(), rest]
                        .iter()
                        .filter(|p| !p.is_empty())
                        .copied()
                        .collect::<Vec<_>>()
                        .join("/");
                    s.folder = clean_folder(&joined)?;
                    n += 1;
                }
            }
            Ok(n)
        })
    }

    pub fn touch(&self, id: &str) -> Result<(), StoreError> {
        self.change(|file| {
            let s = file
                .sessions
                .iter_mut()
                .find(|s| s.id == id)
                .ok_or(StoreError::NotFound)?;
            s.last_used = Some(now_ms());
            Ok(())
        })
    }

    /// Remembers a quick connection. The newest comes first; duplicates move up.
    pub fn add_recent(&self, target: &Target) -> Result<(), StoreError> {
        let target = validate_target_input(target)?;
        self.change(|file| {
            file.recent.retain(|r| r.target != target);
            file.recent.insert(
                0,
                Recent {
                    target,
                    at: now_ms(),
                },
            );
            file.recent.truncate(MAX_RECENT);
            Ok(())
        })
    }

    pub fn clear_recent(&self) -> Result<(), StoreError> {
        self.change(|file| {
            file.recent.clear();
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tac-store-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        dir.join("sessions.json")
    }

    fn ssh(host: &str) -> Target {
        Target::Ssh {
            host: host.into(),
            port: 22,
            user: "root".into(),
            auth: AuthInput::Password,
            options: Default::default(),
        }
    }

    #[test]
    fn encodings_are_listed_ones() {
        assert_eq!(check_encoding(Some("utf-8")).unwrap(), None);
        assert_eq!(
            check_encoding(Some("euc-kr")).unwrap().as_deref(),
            Some("euc-kr")
        );
        assert!(check_encoding(Some("utf-7")).is_err());
    }

    #[test]
    fn colors_are_hex_or_nothing() {
        assert_eq!(
            check_color(Some("#1E293B")).unwrap().as_deref(),
            Some("#1e293b")
        );
        assert_eq!(check_color(Some("")).unwrap(), None);
        assert!(check_color(Some("red")).is_err());
        assert!(check_color(Some("#12345g")).is_err());
    }

    fn input(name: &str, folder: &str, target: Target) -> SessionInput {
        SessionInput {
            id: None,
            name: name.into(),
            folder: folder.into(),
            tags: vec!["prod".into(), "prod".into(), " db ".into()],
            target,
            no_history: false,
            color: None,
            encoding: None,
            log_output: false,
        }
    }

    #[test]
    fn sessions_survive_a_restart() {
        let path = temp("restart");
        let store = SessionStore::open(path.clone());
        let a = store
            .upsert(&input(" web ", " servers / eu /", ssh("web.example")))
            .unwrap();
        assert_eq!(a.name, "web");
        assert_eq!(a.folder, "servers/eu");
        assert_eq!(a.tags, vec!["prod", "db"]);
        store.touch(&a.id).unwrap();
        store.add_recent(&ssh("10.0.0.1")).unwrap();

        let again = SessionStore::open(path);
        let s = again.get(&a.id).unwrap();
        assert!(s.last_used.is_some());
        assert_eq!(again.recent()[0].target, ssh("10.0.0.1"));
    }

    #[test]
    fn rejects_bad_input() {
        let store = SessionStore::open(temp("bad"));
        assert_eq!(
            store.upsert(&input("", "", ssh("h"))).unwrap_err(),
            StoreError::Invalid("name")
        );
        assert_eq!(
            store.upsert(&input("x", "", ssh("bad host"))).unwrap_err(),
            StoreError::Invalid("target")
        );
        let deep = ["a"; 9].join("/");
        assert!(store.upsert(&input("x", &deep, ssh("h"))).is_err());
        let mut edit = input("x", "", ssh("h"));
        edit.id = Some("nope".into());
        assert_eq!(store.upsert(&edit).unwrap_err(), StoreError::NotFound);
    }

    #[test]
    fn folders_rename_with_children_and_recent_dedupes() {
        let store = SessionStore::open(temp("folders"));
        store.upsert(&input("a", "lab", ssh("a"))).unwrap();
        store.upsert(&input("b", "lab/vm", ssh("b"))).unwrap();
        store.upsert(&input("c", "labs", ssh("c"))).unwrap();
        assert_eq!(store.rename_folder("lab", "home/lab").unwrap(), 2);
        let mut folders: Vec<_> = store.sessions().into_iter().map(|s| s.folder).collect();
        folders.sort();
        assert_eq!(folders, vec!["home/lab", "home/lab/vm", "labs"]);

        for i in 0..12 {
            store.add_recent(&ssh(&format!("h{i}"))).unwrap();
        }
        store.add_recent(&ssh("h5")).unwrap();
        let recent = store.recent();
        assert_eq!(recent.len(), MAX_RECENT);
        assert_eq!(recent[0].target, ssh("h5"));
        assert_eq!(recent.iter().filter(|r| r.target == ssh("h5")).count(), 1);
    }

    #[test]
    fn import_skips_duplicates_and_delete_works() {
        let store = SessionStore::open(temp("import"));
        let batch = vec![
            input("a", "", ssh("a")),
            input("a", "", ssh("a")),
            input("", "", ssh("x")),
        ];
        let count = |v: Vec<Option<SavedSession>>| v.into_iter().flatten().count();
        assert_eq!(count(store.add_many(&batch).unwrap()), 1);
        assert_eq!(count(store.add_many(&batch).unwrap()), 0);
        let id = store.sessions()[0].id.clone();
        assert_eq!(session_of_secret(&secret_id(&id)), Some(id.as_str()));
        store.delete(&id).unwrap();
        assert!(store.sessions().is_empty());
        assert_eq!(store.delete(&id).unwrap_err(), StoreError::NotFound);
    }

    #[test]
    fn target_matches_frontend_shape() {
        let t: Target = serde_json::from_str(r#"{"kind":"local","shellId":"pwsh"}"#).unwrap();
        assert_eq!(
            t,
            Target::Local {
                shell_id: "pwsh".into()
            }
        );
        let serial: Target = serde_json::from_str(
            r#"{"kind":"serial","port":"COM3","baud":9600,"dataBits":8,"parity":"none","stopBits":1,"flow":"none","sendNewline":"cr","lfToCrlf":false}"#,
        )
        .unwrap();
        assert!(validate_target_input(&serial).is_ok());
        let telnet: Target =
            serde_json::from_str(r#"{"kind":"telnet","host":"router","port":23}"#).unwrap();
        assert!(validate_target_input(&telnet).is_ok());
        let json = serde_json::to_string(&ssh("h")).unwrap();
        assert_eq!(
            json,
            r#"{"kind":"ssh","host":"h","port":22,"user":"root","auth":{"kind":"password"}}"#
        );
    }
}
