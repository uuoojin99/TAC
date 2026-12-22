//! Snippets and macros in `snippets.json` (not encrypted: no secrets go in
//! them, and the editor says so). A snippet is a list of steps; a plain
//! snippet has one `send` step. `{{name}}` in a sent text is asked for when
//! it runs.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

const MAX_SNIPPETS: usize = 1000;
const MAX_STEPS: usize = 50;
const MAX_TEXT: usize = 8 * 1024;
const MAX_NAME: usize = 100;
/// Longest wait in a macro step.
pub const MAX_WAIT_MS: u32 = 10 * 60 * 1000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Step {
    /// Types `text`, then Enter when `enter` is set.
    Send { text: String, enter: bool },
    /// Waits a fixed time.
    Wait { ms: u32 },
    /// Waits until the output shows `text` (a prompt), up to `timeout_ms`.
    WaitFor { text: String, timeout_ms: u32 },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snippet {
    pub id: String,
    pub name: String,
    /// A saved session id, or `None` for every session.
    #[serde(default)]
    pub session: Option<String>,
    pub steps: Vec<Step>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetInput {
    pub id: Option<String>,
    pub name: String,
    pub session: Option<String>,
    pub steps: Vec<Step>,
}

#[derive(Debug, thiserror::Error)]
pub enum SnippetError {
    #[error("invalid {0}")]
    Invalid(&'static str),
    #[error("not found")]
    NotFound,
    #[error("io: {0}")]
    Io(String),
}

#[derive(Default, Serialize, Deserialize)]
struct SnippetFile {
    version: u32,
    snippets: Vec<Snippet>,
}

pub struct SnippetStore {
    path: PathBuf,
    data: Mutex<Vec<Snippet>>,
}

fn validate(input: &SnippetInput) -> Result<(), SnippetError> {
    let name = input.name.trim();
    if name.is_empty() || name.len() > MAX_NAME || name.chars().any(char::is_control) {
        return Err(SnippetError::Invalid("name"));
    }
    if input.steps.is_empty() || input.steps.len() > MAX_STEPS {
        return Err(SnippetError::Invalid("steps"));
    }
    if let Some(s) = &input.session {
        if s.is_empty() || s.len() > 64 {
            return Err(SnippetError::Invalid("session"));
        }
    }
    for step in &input.steps {
        match step {
            Step::Send { text, .. } => {
                if text.len() > MAX_TEXT {
                    return Err(SnippetError::Invalid("text"));
                }
            }
            Step::Wait { ms } => {
                if *ms > MAX_WAIT_MS {
                    return Err(SnippetError::Invalid("wait"));
                }
            }
            Step::WaitFor { text, timeout_ms } => {
                if text.is_empty() || text.len() > 256 || *timeout_ms > MAX_WAIT_MS {
                    return Err(SnippetError::Invalid("waitFor"));
                }
            }
        }
    }
    Ok(())
}

fn new_id() -> String {
    let bytes: [u8; 8] = crate::vault::crypto::random().unwrap_or([0; 8]);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

impl SnippetStore {
    pub fn open(path: PathBuf) -> Self {
        let data = std::fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str::<SnippetFile>(&t).ok())
            .map(|f| f.snippets)
            .unwrap_or_default();
        Self {
            path,
            data: Mutex::new(data),
        }
    }

    fn write(&self, list: &[Snippet]) -> Result<(), SnippetError> {
        let text = serde_json::to_string_pretty(&SnippetFile {
            version: 1,
            snippets: list.to_vec(),
        })
        .map_err(|e| SnippetError::Io(e.to_string()))?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, text).map_err(|e| SnippetError::Io(e.to_string()))?;
        std::fs::rename(&tmp, &self.path).map_err(|e| SnippetError::Io(e.to_string()))
    }

    pub fn list(&self) -> Vec<Snippet> {
        self.data.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn save(&self, input: SnippetInput) -> Result<Snippet, SnippetError> {
        validate(&input)?;
        let mut list = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let snippet = Snippet {
            id: input.id.clone().unwrap_or_else(new_id),
            name: input.name.trim().to_owned(),
            session: input.session,
            steps: input.steps,
        };
        let mut next = list.clone();
        match next.iter_mut().find(|s| s.id == snippet.id) {
            Some(existing) => *existing = snippet.clone(),
            None if input.id.is_some() => return Err(SnippetError::NotFound),
            None => {
                if next.len() >= MAX_SNIPPETS {
                    return Err(SnippetError::Invalid("too many"));
                }
                next.push(snippet.clone());
            }
        }
        self.write(&next)?;
        *list = next;
        Ok(snippet)
    }

    pub fn delete(&self, id: &str) -> Result<(), SnippetError> {
        let mut list = self.data.lock().unwrap_or_else(|e| e.into_inner());
        let next: Vec<Snippet> = list.iter().filter(|s| s.id != id).cloned().collect();
        if next.len() == list.len() {
            return Err(SnippetError::NotFound);
        }
        self.write(&next)?;
        *list = next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_validates_and_reloads() {
        let dir = std::env::temp_dir().join(format!("tac-snippets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("snippets.json");
        let store = SnippetStore::open(path.clone());
        let saved = store
            .save(SnippetInput {
                id: None,
                name: " deploy ".into(),
                session: None,
                steps: vec![
                    Step::Send {
                        text: "cd {{dir}}".into(),
                        enter: true,
                    },
                    Step::WaitFor {
                        text: "$ ".into(),
                        timeout_ms: 5000,
                    },
                ],
            })
            .unwrap();
        assert_eq!(saved.name, "deploy");
        let bad = SnippetInput {
            id: None,
            name: "x".into(),
            session: None,
            steps: vec![Step::Wait {
                ms: MAX_WAIT_MS + 1,
            }],
        };
        assert!(store.save(bad).is_err());
        let json = std::fs::read_to_string(&path).unwrap();
        assert!(json.contains("\"kind\": \"waitFor\""));
        assert_eq!(SnippetStore::open(path.clone()).list(), vec![saved.clone()]);
        store.delete(&saved.id).unwrap();
        assert!(SnippetStore::open(path).list().is_empty());
    }
}
