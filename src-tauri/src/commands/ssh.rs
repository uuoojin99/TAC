//! SSH commands: open a session and answer the questions it asks while
//! connecting (host key, password, passphrase, keyboard-interactive).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, Response};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;
use zeroize::Zeroizing;

use super::forward::Forwards;
use super::sessions::SharedStore;
use super::terminal::{parse_encoding, validate_size, ChannelSink};
use super::vault::SharedVault;
use crate::error::{AppError, ErrorCode};
use crate::session::store::{secret_id, SshOptions, Target};
use crate::session::{SessionEvent, SessionManager};
use crate::transport::ssh::{
    self, ConnectOptions, Hop, PromptAnswer, Prompter, SshAuth, SshError, SshPrompt, SshTarget,
};

/// How long a question may stay unanswered before the connection gives up.
const PROMPT_TIMEOUT: Duration = Duration::from_secs(600);
/// Limits on an answer from the view.
const MAX_ANSWER_VALUES: usize = 16;
const MAX_ANSWER_LEN: usize = 4096;

/// Each answer carries whether the user ticked "save the password".
type Pending = Mutex<HashMap<u32, oneshot::Sender<Option<(PromptAnswer, bool)>>>>;

/// The secret the user typed and asked to save, kept until the connection
/// succeeds; then it goes into the vault for the saved session.
pub(crate) type Kept = Arc<Mutex<Option<Zeroizing<String>>>>;

/// Live SSH connections by terminal session id, so the file panel can open
/// SFTP on the connection a terminal already has.
#[derive(Default)]
pub struct SshConnections(Mutex<HashMap<u32, ssh::SshConnection>>);

impl SshConnections {
    fn insert(&self, id: u32, c: ssh::SshConnection) {
        let mut map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, c| !c.is_closed());
        map.insert(id, c);
    }

    pub fn get(&self, id: u32) -> Option<ssh::SshConnection> {
        let map = self.0.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&id).filter(|c| !c.is_closed()).cloned()
    }

    pub fn remove(&self, id: u32) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    }
}

/// Questions waiting for an answer from the view, by id.
#[derive(Default)]
pub struct PromptBroker {
    next: AtomicU32,
    pending: Arc<Pending>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptRequest {
    id: u32,
    prompt: SshPrompt,
}

pub(crate) struct ChannelPrompter {
    channel: Channel<PromptRequest>,
    pending: Arc<Pending>,
    next: Arc<AtomicU32>,
    kept: Kept,
}

impl ChannelPrompter {
    /// Where the secret to save ends up, if the user asks to save it.
    pub(crate) fn kept(&self) -> Kept {
        self.kept.clone()
    }
}

/// A question whose answer is the session's one secret.
fn asks_secret(prompt: &SshPrompt) -> bool {
    match prompt {
        SshPrompt::Password { .. } | SshPrompt::Passphrase { .. } => true,
        SshPrompt::KeyboardInteractive { fields, .. } => fields.len() == 1 && !fields[0].echo,
        SshPrompt::HostKeyUnknown { .. } => false,
    }
}

#[async_trait]
impl Prompter for ChannelPrompter {
    async fn ask(&self, prompt: SshPrompt) -> Option<PromptAnswer> {
        let id = self.next.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        let secret = asks_secret(&prompt);
        let (tx, rx) = oneshot::channel();
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, tx);
        let answer = if self.channel.send(PromptRequest { id, prompt }).is_ok() {
            tokio::time::timeout(PROMPT_TIMEOUT, rx)
                .await
                .ok()
                .and_then(Result::ok)
                .flatten()
        } else {
            None
        };
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        let (answer, remember) = match answer {
            Some((a, remember)) => (Some(a), remember),
            None => (None, false),
        };
        if secret {
            // The latest answer wins: a retry without the box ticked saves nothing.
            *self.kept.lock().unwrap_or_else(|e| e.into_inner()) = answer
                .as_ref()
                .filter(|a| remember && a.accept)
                .and_then(|a| a.values.first().cloned());
        }
        answer
    }
}

/// Answers the first password, passphrase or one-field keyboard-interactive
/// question with the session's saved secret; anything after that (a retry,
/// a host key question) goes to the user.
struct SavedSecretPrompter {
    inner: ChannelPrompter,
    secret: Mutex<Option<Zeroizing<String>>>,
}

#[async_trait]
impl Prompter for SavedSecretPrompter {
    async fn ask(&self, prompt: SshPrompt) -> Option<PromptAnswer> {
        let fits = match &prompt {
            SshPrompt::Password { retry, .. } | SshPrompt::Passphrase { retry, .. } => !retry,
            other => asks_secret(other),
        };
        if fits {
            let saved = self.secret.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some(value) = saved {
                return Some(PromptAnswer {
                    accept: true,
                    values: vec![value],
                });
            }
        }
        self.inner.ask(prompt).await
    }
}

impl PromptBroker {
    pub(crate) fn prompter(&self, channel: Channel<PromptRequest>) -> ChannelPrompter {
        // Ids only need to be unique while pending; share one counter.
        let start = self.next.fetch_add(1 << 16, Ordering::Relaxed);
        ChannelPrompter {
            channel,
            pending: self.pending.clone(),
            next: Arc::new(AtomicU32::new(start)),
            kept: Kept::default(),
        }
    }

    fn answer(
        &self,
        id: u32,
        answer: Option<PromptAnswer>,
        remember: bool,
    ) -> Result<(), AppError> {
        let sender = self
            .pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id)
            .ok_or_else(|| AppError::new(ErrorCode::InvalidInput))?;
        let _ = sender.send(answer.map(|a| (a, remember)));
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AuthInput {
    Password,
    Key { path: String },
    KeyboardInteractive,
    Agent,
}

pub fn validate_target(
    host: &str,
    port: u16,
    user: &str,
    auth: AuthInput,
) -> Result<SshTarget, AppError> {
    let auth = match auth {
        AuthInput::Password => SshAuth::Password,
        AuthInput::KeyboardInteractive => SshAuth::KeyboardInteractive,
        AuthInput::Agent => SshAuth::Agent,
        AuthInput::Key { path } => SshAuth::Key {
            path: PathBuf::from(path),
        },
    };
    SshTarget::new(host, port, user, auth)
        .map_err(|field| AppError::with_detail(ErrorCode::InvalidInput, field))
}

impl From<SshError> for AppError {
    fn from(e: SshError) -> Self {
        match e {
            SshError::Connect(d) => Self::with_detail(ErrorCode::ConnectFailed, d),
            SshError::Timeout => Self::new(ErrorCode::ConnectTimeout),
            // The new fingerprint helps the user compare with the server's.
            SshError::HostKeyChanged { fingerprint, line } => Self::with_detail(
                ErrorCode::HostKeyChanged,
                format!("{fingerprint} (known_hosts:{line})"),
            ),
            SshError::HostKeyRejected => Self::new(ErrorCode::HostKeyRejected),
            SshError::KnownHosts(d) => Self::with_detail(ErrorCode::KnownHostsFailed, d),
            SshError::AuthFailed => Self::new(ErrorCode::AuthFailed),
            SshError::Key(d) => Self::with_detail(ErrorCode::KeyFailed, d),
            SshError::Cancelled => Self::new(ErrorCode::Cancelled),
            SshError::Protocol(d) => Self::with_detail(ErrorCode::ProtocolError, d),
            SshError::NoAgent => Self::new(ErrorCode::NoAgent),
            SshError::Jump { host, detail } => {
                Self::with_detail(ErrorCode::JumpFailed, format!("{host}: {detail}"))
            }
        }
    }
}

/// A prompter that answers the first secret question with `saved`, if any.
fn prompter_for(
    prompts: &PromptBroker,
    on_prompt: &Channel<PromptRequest>,
    saved: Option<Zeroizing<String>>,
) -> (Arc<dyn Prompter>, Kept) {
    let inner = prompts.prompter(on_prompt.clone());
    let kept = inner.kept();
    let prompter: Arc<dyn Prompter> = match saved {
        Some(secret) => Arc::new(SavedSecretPrompter {
            inner,
            secret: Mutex::new(Some(secret)),
        }),
        None => Arc::new(inner),
    };
    (prompter, kept)
}

/// Saves the secret the user asked to keep, once the connection worked.
pub(crate) fn save_kept(store: &SharedStore, vault: &SharedVault, session: &str, kept: &Kept) {
    let Some(value) = kept.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return;
    };
    let kind = store
        .get(session)
        .and_then(|s| super::sessions::secret_kind(&s.target));
    if let Some(kind) = kind {
        match vault.set_secret(&secret_id(session), kind, value) {
            Ok(()) => tracing::info!("saved the secret for a session"),
            Err(e) => tracing::warn!(error = %e, "could not save the secret"),
        }
    }
}

/// The jump hosts of a connection: saved SSH sessions, each with its own
/// saved secret.
fn jump_hops(
    store: &SharedStore,
    vault: &SharedVault,
    prompts: &PromptBroker,
    on_prompt: &Channel<PromptRequest>,
    jumps: &[String],
    own: Option<&str>,
) -> Result<Vec<Hop>, AppError> {
    if jumps.len() > ssh::MAX_JUMPS {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "jumps"));
    }
    let mut seen = std::collections::HashSet::new();
    jumps
        .iter()
        .map(|id| {
            if Some(id.as_str()) == own || !seen.insert(id.clone()) {
                return Err(AppError::with_detail(ErrorCode::InvalidInput, "jumps"));
            }
            let saved = store
                .get(id)
                .ok_or_else(|| AppError::with_detail(ErrorCode::NotFound, "jump"))?;
            let Target::Ssh {
                host,
                port,
                user,
                auth,
                ..
            } = saved.target
            else {
                return Err(AppError::with_detail(ErrorCode::InvalidInput, "jumps"));
            };
            Ok(Hop {
                target: validate_target(&host, port, &user, auth)?,
                prompter: prompter_for(prompts, on_prompt, vault.secret(&secret_id(id))).0,
            })
        })
        .collect()
}

#[allow(clippy::too_many_arguments)] // each argument is one Tauri command parameter
#[tauri::command]
pub async fn ssh_open(
    app: AppHandle,
    sessions: State<'_, SessionManager>,
    prompts: State<'_, PromptBroker>,
    store: State<'_, SharedStore>,
    vault: State<'_, SharedVault>,
    connections: State<'_, SshConnections>,
    forwards: State<'_, Forwards>,
    session_id: Option<String>,
    host: String,
    port: u16,
    user: String,
    auth: AuthInput,
    options: Option<SshOptions>,
    cols: u16,
    rows: u16,
    encoding: Option<String>,
    on_data: Channel<Response>,
    on_event: Channel<SessionEvent>,
    on_prompt: Channel<PromptRequest>,
) -> Result<u32, AppError> {
    let size = validate_size(cols, rows)?;
    let encoding = parse_encoding(encoding.as_deref())?;
    let target = validate_target(&host, port, &user, auth.clone())?;
    let options = options.unwrap_or_default();
    options.validate()?;
    // A saved session must exist; its saved secret is used if the vault is open.
    let saved_secret = match &session_id {
        Some(id) => {
            store
                .get(id)
                .ok_or_else(|| AppError::new(ErrorCode::NotFound))?;
            vault.secret(&secret_id(id))
        }
        None => None,
    };
    let jumps = jump_hops(
        &store,
        &vault,
        &prompts,
        &on_prompt,
        &options.jumps,
        session_id.as_deref(),
    )?;
    let known_hosts = app
        .path()
        .app_data_dir()
        .map_err(|e| AppError::with_detail(ErrorCode::KnownHostsFailed, e.to_string()))?
        .join("known_hosts");
    let (prompter, kept) = prompter_for(&prompts, &on_prompt, saved_secret);
    tracing::info!(host = %target.host(), port = target.port(), jumps = jumps.len(), "ssh connecting");
    let connect = ConnectOptions {
        jumps,
        agent_forward: options.agent_forward,
    };
    let (handle, connection) = ssh::connect(&target, size, &known_hosts, prompter, connect)
        .await
        .map_err(|e| {
            tracing::info!(host = %target.host(), error = %e, "ssh connect failed");
            AppError::from(e)
        })?;
    let id = sessions.attach(
        handle,
        ChannelSink {
            data: on_data,
            events: on_event,
        },
        encoding,
    )?;
    connections.insert(id, connection.clone());
    // Saved forwards start now; one that fails shows in the forward list.
    for spec in &options.forwards {
        let _ = forwards.start(id, &connection, spec.clone()).await;
    }
    tracing::info!(session = id, host = %target.host(), "ssh session opened");
    if let Some(saved) = &session_id {
        save_kept(&store, &vault, saved, &kept);
    }
    // Remember where we went: saved sessions get a "last used" time, quick
    // connections go to the recent list. Failing to record this is harmless.
    let _ = match &session_id {
        Some(saved) => store.touch(saved),
        None => store.add_recent(&Target::Ssh {
            host,
            port,
            user,
            auth,
            options: SshOptions::default(),
        }),
    };
    Ok(id)
}

/// Answers a question. `values` carries secrets: they are wiped after use
/// and never logged.
#[tauri::command]
pub async fn ssh_prompt_answer(
    prompts: State<'_, PromptBroker>,
    prompt_id: u32,
    accept: bool,
    values: Vec<String>,
    remember: Option<bool>,
) -> Result<(), AppError> {
    let values: Vec<Zeroizing<String>> = values.into_iter().map(Zeroizing::new).collect();
    if values.len() > MAX_ANSWER_VALUES || values.iter().any(|v| v.len() > MAX_ANSWER_LEN) {
        return Err(AppError::with_detail(
            ErrorCode::InvalidInput,
            "answer too long",
        ));
    }
    prompts.answer(
        prompt_id,
        Some(PromptAnswer { accept, values }),
        remember.unwrap_or(false),
    )
}

#[tauri::command]
pub async fn ssh_prompt_cancel(
    prompts: State<'_, PromptBroker>,
    prompt_id: u32,
) -> Result<(), AppError> {
    prompts.answer(prompt_id, None, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_errors_become_invalid_input() {
        let err = validate_target("bad host", 22, "u", AuthInput::Password).unwrap_err();
        assert_eq!(err.code, ErrorCode::InvalidInput);
        assert_eq!(err.detail.as_deref(), Some("host"));
        assert!(validate_target(
            "h",
            22,
            "u",
            AuthInput::Key {
                path: r"C:\keys\id".into()
            }
        )
        .is_ok());
    }

    #[test]
    fn unknown_prompt_ids_are_rejected() {
        let broker = PromptBroker::default();
        assert_eq!(
            broker.answer(7, None, false).unwrap_err().code,
            ErrorCode::InvalidInput
        );
    }

    #[test]
    fn auth_input_shape() {
        let a: AuthInput = serde_json::from_str(r#"{"kind":"key","path":"C:\\k"}"#).unwrap();
        assert!(matches!(a, AuthInput::Key { .. }));
        let a: AuthInput = serde_json::from_str(r#"{"kind":"keyboardInteractive"}"#).unwrap();
        assert!(matches!(a, AuthInput::KeyboardInteractive));
    }
}
