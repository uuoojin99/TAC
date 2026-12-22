//! SSH terminal transport (russh).
//!
//! [`connect`] opens the TCP connection, checks the host key against the
//! app's own known_hosts file, authenticates and starts a shell with a PTY.
//! Anything it needs from the user (accepting a new host key, a password, a
//! key passphrase, keyboard-interactive answers) goes through a
//! [`Prompter`]. Secrets come back as [`Zeroizing`] strings and are wiped
//! when dropped; they are never logged.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use russh::client::{self, KeyboardInteractiveAuthResponse};
use russh::keys::{
    self, HashAlg, PrivateKey, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate,
};
use russh::{ChannelMsg, Disconnect};
use serde::Serialize;
use tokio::sync::mpsc;
use zeroize::Zeroizing;

use super::{TermSize, TerminalTransport, TransportError, TransportEvent, TransportHandle};

/// Largest private key file we read.
const MAX_KEY_FILE: u64 = 64 * 1024;
/// Password and passphrase attempts before giving up.
const MAX_ATTEMPTS: u32 = 3;
/// Rounds of keyboard-interactive questions before giving up.
const MAX_KI_ROUNDS: u32 = 10;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// Agent keys offered before giving up (servers allow about six attempts).
const MAX_AGENT_KEYS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SshAuth {
    Password,
    Key {
        path: PathBuf,
    },
    KeyboardInteractive,
    /// Keys held by the SSH agent (Windows OpenSSH or Pageant).
    Agent,
}

/// Where to connect. Built only through [`SshTarget::new`], which validates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshTarget {
    host: String,
    port: u16,
    user: String,
    auth: SshAuth,
}

impl SshTarget {
    pub fn new(host: &str, port: u16, user: &str, auth: SshAuth) -> Result<Self, &'static str> {
        let host = host.trim();
        // Host names, IPv4 and IPv6 literals. Nothing that could break a
        // known_hosts line or look like an option.
        let host_ok = !host.is_empty()
            && host.len() <= 253
            && !host.starts_with('-')
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '%'));
        if !host_ok {
            return Err("host");
        }
        if port == 0 {
            return Err("port");
        }
        let user_ok = !user.is_empty()
            && user.chars().count() <= 128
            && !user.chars().any(|c| c.is_control() || c.is_whitespace());
        if !user_ok {
            return Err("user");
        }
        if let SshAuth::Key { path } = &auth {
            if !path.is_absolute() || path.as_os_str().len() > 1024 {
                return Err("key path");
            }
        }
        Ok(Self {
            host: host.to_owned(),
            port,
            user: user.to_owned(),
            auth,
        })
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn port(&self) -> u16 {
        self.port
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptField {
    pub text: String,
    pub echo: bool,
}

/// A question for the user while connecting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SshPrompt {
    /// First connection to this host: accept and remember its key?
    #[serde(rename_all = "camelCase")]
    HostKeyUnknown {
        host: String,
        port: u16,
        algorithm: String,
        fingerprint: String,
    },
    #[serde(rename_all = "camelCase")]
    Password {
        user: String,
        host: String,
        retry: bool,
    },
    #[serde(rename_all = "camelCase")]
    Passphrase { path: String, retry: bool },
    #[serde(rename_all = "camelCase")]
    KeyboardInteractive {
        name: String,
        instructions: String,
        fields: Vec<PromptField>,
    },
}

/// The user's answer. `accept` answers a yes/no question; `values` holds
/// one secret per field (one for a password or passphrase).
#[derive(Default)]
pub struct PromptAnswer {
    pub accept: bool,
    pub values: Vec<Zeroizing<String>>,
}

#[async_trait]
pub trait Prompter: Send + Sync {
    /// `None` means the user cancelled.
    async fn ask(&self, prompt: SshPrompt) -> Option<PromptAnswer>;
}

#[derive(Debug, thiserror::Error)]
pub enum SshError {
    #[error("could not connect: {0}")]
    Connect(String),
    #[error("timed out")]
    Timeout,
    /// The host key differs from the one recorded. The connection is refused.
    #[error("host key changed")]
    HostKeyChanged { fingerprint: String, line: usize },
    #[error("host key not accepted")]
    HostKeyRejected,
    #[error("known_hosts: {0}")]
    KnownHosts(String),
    #[error("authentication failed")]
    AuthFailed,
    #[error("could not read the key: {0}")]
    Key(String),
    #[error("cancelled")]
    Cancelled,
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("no ssh agent is running")]
    NoAgent,
    /// A jump host could not reach the next host.
    #[error("jump host {host} could not reach the next host: {detail}")]
    Jump { host: String, detail: String },
}

impl From<russh::Error> for SshError {
    fn from(e: russh::Error) -> Self {
        Self::Protocol(e.to_string())
    }
}

/// Why the host key check refused the server, read after `connect` fails.
#[derive(Debug, Clone)]
enum HostKeyOutcome {
    Changed { fingerprint: String, line: usize },
    Rejected,
    Cancelled,
    StoreFailed(String),
}

struct Handler {
    host: String,
    port: u16,
    known_hosts: PathBuf,
    prompter: Arc<dyn Prompter>,
    outcome: Arc<Mutex<Option<HostKeyOutcome>>>,
    shared: Arc<Shared>,
}

/// What the connection's handler shares with the rest of the app.
#[derive(Default)]
pub(crate) struct Shared {
    /// Remote forwards: (address, port) on the server → where to connect here.
    pub remote: Mutex<std::collections::HashMap<(String, u32), (String, u16)>>,
    /// Whether the server may use our agent (off unless the session asks).
    pub agent_forward: bool,
}

impl Handler {
    fn fail(&self, outcome: HostKeyOutcome) -> Result<bool, russh::Error> {
        *self.outcome.lock().unwrap_or_else(|e| e.into_inner()) = Some(outcome);
        Ok(false)
    }
}

impl client::Handler for Handler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server: &PublicKeyOrCertificate,
    ) -> Result<bool, Self::Error> {
        let key = match server {
            PublicKeyOrCertificate::PublicKey { key, .. } => key.clone(),
            PublicKeyOrCertificate::Certificate(cert) => PublicKey::from(cert.public_key().clone()),
        };
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        match keys::check_known_hosts_path(&self.host, self.port, &key, &self.known_hosts) {
            Ok(true) => Ok(true),
            Ok(false) => {
                let answer = self
                    .prompter
                    .ask(SshPrompt::HostKeyUnknown {
                        host: self.host.clone(),
                        port: self.port,
                        algorithm: key.algorithm().to_string(),
                        fingerprint,
                    })
                    .await;
                match answer {
                    None => self.fail(HostKeyOutcome::Cancelled),
                    Some(a) if !a.accept => self.fail(HostKeyOutcome::Rejected),
                    Some(_) => {
                        if let Err(e) = keys::known_hosts::learn_known_hosts_path(
                            &self.host,
                            self.port,
                            &key,
                            &self.known_hosts,
                        ) {
                            return self.fail(HostKeyOutcome::StoreFailed(e.to_string()));
                        }
                        tracing::info!(host = %self.host, port = self.port, "host key recorded");
                        Ok(true)
                    }
                }
            }
            Err(keys::Error::KeyChanged { line }) => {
                tracing::warn!(host = %self.host, port = self.port, line, "host key changed");
                self.fail(HostKeyOutcome::Changed { fingerprint, line })
            }
            Err(e) => self.fail(HostKeyOutcome::StoreFailed(e.to_string())),
        }
    }

    async fn server_channel_open_forwarded_tcpip(
        &mut self,
        channel: russh::Channel<client::Msg>,
        connected_address: &str,
        connected_port: u32,
        _originator_address: &str,
        _originator_port: u32,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        let to = self
            .shared
            .remote
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&(connected_address.to_owned(), connected_port))
            .cloned();
        let Some((host, port)) = to else {
            // Not one we asked for.
            drop(reply);
            return Ok(());
        };
        reply.accept().await;
        tokio::spawn(async move {
            match tokio::net::TcpStream::connect((host.as_str(), port)).await {
                Ok(mut local) => {
                    let mut remote = channel.into_stream();
                    let _ = tokio::io::copy_bidirectional(&mut remote, &mut local).await;
                }
                Err(e) => tracing::info!(error = %e, "remote forward: local connect failed"),
            }
        });
        Ok(())
    }

    async fn server_channel_open_agent_forward(
        &mut self,
        channel: russh::Channel<client::Msg>,
        reply: client::ChannelOpenHandle,
        _session: &mut client::Session,
    ) -> Result<(), Self::Error> {
        if !self.shared.agent_forward {
            drop(reply);
            return Ok(());
        }
        reply.accept().await;
        tokio::spawn(async move {
            if let Ok(agent) = super::agent::connect().await {
                let mut local = agent.into_inner();
                let mut remote = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut remote, &mut local).await;
            }
        });
        Ok(())
    }
}

/// An authenticated SSH connection that more channels can be opened on
/// (the file panel's SFTP). It ends when the terminal session ends.
#[derive(Clone)]
pub struct SshConnection {
    handle: Arc<client::Handle<Handler>>,
    shared: Arc<Shared>,
}

impl SshConnection {
    pub fn is_closed(&self) -> bool {
        self.handle.is_closed()
    }

    /// Opens a connection from the server to `host:port` (local and SOCKS forwards).
    pub async fn direct_tcpip(
        &self,
        host: &str,
        port: u16,
        from: std::net::SocketAddr,
    ) -> Result<russh::ChannelStream<client::Msg>, SshError> {
        let channel = self
            .handle
            .channel_open_direct_tcpip(
                host,
                u32::from(port),
                from.ip().to_string(),
                u32::from(from.port()),
            )
            .await?;
        Ok(channel.into_stream())
    }

    /// Asks the server to listen on `address:port` and send connections to
    /// `to` here. Returns the port the server listens on.
    pub async fn remote_forward(
        &self,
        address: &str,
        port: u16,
        to: (String, u16),
    ) -> Result<u32, SshError> {
        let key = (address.to_owned(), u32::from(port));
        self.shared
            .remote
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(key.clone(), to.clone());
        match self.handle.tcpip_forward(address, u32::from(port)).await {
            Ok(bound) => {
                if bound != key.1 && bound != 0 {
                    let mut map = self.shared.remote.lock().unwrap_or_else(|e| e.into_inner());
                    map.remove(&key);
                    map.insert((address.to_owned(), bound), to);
                }
                Ok(if bound == 0 { key.1 } else { bound })
            }
            Err(e) => {
                self.shared
                    .remote
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&key);
                Err(e.into())
            }
        }
    }

    pub async fn cancel_remote_forward(&self, address: &str, port: u32) {
        self.shared
            .remote
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&(address.to_owned(), port));
        let _ = self.handle.cancel_tcpip_forward(address, port).await;
    }

    /// Opens a channel running a subsystem (such as `sftp`) and returns it as a byte stream.
    pub async fn open_subsystem(
        &self,
        name: &str,
    ) -> Result<russh::ChannelStream<client::Msg>, SshError> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.request_subsystem(true, name).await?;
        wait_accepted(&mut channel).await?;
        Ok(channel.into_stream())
    }

    /// Runs a command and returns its stdin/stdout as a byte stream (SCP).
    pub async fn exec_stream(
        &self,
        command: &str,
    ) -> Result<russh::ChannelStream<client::Msg>, SshError> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, command).await?;
        wait_accepted(&mut channel).await?;
        Ok(channel.into_stream())
    }

    /// Runs a command to the end and collects its output, up to `limit`
    /// bytes of stdout.
    pub async fn run(&self, command: &str, limit: usize) -> Result<CommandOutput, SshError> {
        let mut channel = self.handle.channel_open_session().await?;
        channel.exec(true, command).await?;
        let mut out = CommandOutput::default();
        let collect = async {
            while let Some(msg) = channel.wait().await {
                match msg {
                    ChannelMsg::Failure => {
                        return Err(SshError::Protocol("command rejected".into()));
                    }
                    ChannelMsg::Data { data } => {
                        if out.stdout.len() + data.len() > limit {
                            return Err(SshError::Protocol("output too large".into()));
                        }
                        out.stdout.extend_from_slice(&data);
                    }
                    ChannelMsg::ExtendedData { data, .. } => {
                        if out.stderr.len() < 4096 {
                            out.stderr.extend_from_slice(&data);
                        }
                    }
                    ChannelMsg::ExitStatus { exit_status } => out.status = Some(exit_status),
                    ChannelMsg::Close => break,
                    _ => {}
                }
            }
            Ok(())
        };
        tokio::time::timeout(COMMAND_TIMEOUT, collect)
            .await
            .map_err(|_| SshError::Timeout)??;
        let _ = channel.close().await;
        Ok(out)
    }
}

/// How long a file command (`ls`, `mv` ...) may run.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Default)]
pub struct CommandOutput {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub status: Option<u32>,
}

/// Waits for the server to accept an exec or subsystem request.
async fn wait_accepted(channel: &mut russh::Channel<client::Msg>) -> Result<(), SshError> {
    let wait = async {
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Success) => return Ok(()),
                Some(ChannelMsg::Failure) | None => {
                    return Err(SshError::Protocol("request rejected".into()))
                }
                Some(_) => {}
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(15), wait)
        .await
        .map_err(|_| SshError::Timeout)?
}

/// A jump host on the way to the target, with who answers its questions.
pub struct Hop {
    pub target: SshTarget,
    pub prompter: Arc<dyn Prompter>,
}

#[derive(Default)]
pub struct ConnectOptions {
    /// Hosts to go through, first one first (ProxyJump).
    pub jumps: Vec<Hop>,
    /// Lets the server use our agent. Off by default.
    pub agent_forward: bool,
}

/// Most jump hosts in a row.
pub const MAX_JUMPS: usize = 5;

fn client_config() -> Arc<client::Config> {
    Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        nodelay: true,
        ..Default::default()
    })
}

/// Key exchange and host key check over `stream`.
async fn handshake<R>(
    stream: R,
    target: &SshTarget,
    known_hosts: &Path,
    prompter: Arc<dyn Prompter>,
    shared: Arc<Shared>,
) -> Result<client::Handle<Handler>, SshError>
where
    R: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let outcome = Arc::new(Mutex::new(None));
    let handler = Handler {
        host: target.host.clone(),
        port: target.port,
        known_hosts: known_hosts.to_owned(),
        prompter,
        outcome: outcome.clone(),
        shared,
    };
    match client::connect_stream(client_config(), stream, handler).await {
        Ok(s) => Ok(s),
        Err(e) => {
            let reason = outcome.lock().unwrap_or_else(|e| e.into_inner()).take();
            Err(match reason {
                Some(HostKeyOutcome::Changed { fingerprint, line }) => {
                    SshError::HostKeyChanged { fingerprint, line }
                }
                Some(HostKeyOutcome::Rejected) => SshError::HostKeyRejected,
                Some(HostKeyOutcome::Cancelled) => SshError::Cancelled,
                Some(HostKeyOutcome::StoreFailed(d)) => SshError::KnownHosts(d),
                None => SshError::Connect(e.to_string()),
            })
        }
    }
}

/// Connects (through any jump hosts), authenticates and starts an interactive shell.
pub async fn connect(
    target: &SshTarget,
    size: TermSize,
    known_hosts: &Path,
    prompter: Arc<dyn Prompter>,
    options: ConnectOptions,
) -> Result<(TransportHandle, SshConnection), SshError> {
    if options.jumps.len() > MAX_JUMPS {
        return Err(SshError::Connect("too many jump hosts".into()));
    }
    let shared = Arc::new(Shared {
        agent_forward: options.agent_forward,
        ..Default::default()
    });
    let mut hops: Vec<(SshTarget, Arc<dyn Prompter>)> = options
        .jumps
        .into_iter()
        .map(|h| (h.target, h.prompter))
        .collect();
    hops.push((target.clone(), prompter));

    // Every hop but the last stays open under the next one.
    let mut via: Vec<Arc<client::Handle<Handler>>> = Vec::new();
    let mut session = None;
    for (i, (hop, hop_prompter)) in hops.iter().enumerate() {
        let last = i + 1 == hops.len();
        let hop_shared = if last { shared.clone() } else { Arc::default() };
        let mut handle = match via.last() {
            None => {
                // The timeout covers TCP and key exchange, but not the time
                // the user spends on the host key question.
                let addr = (hop.host.clone(), hop.port);
                let tcp =
                    tokio::time::timeout(CONNECT_TIMEOUT, tokio::net::TcpStream::connect(addr))
                        .await
                        .map_err(|_| SshError::Timeout)?
                        .map_err(|e| SshError::Connect(e.to_string()))?;
                handshake(tcp, hop, known_hosts, hop_prompter.clone(), hop_shared).await?
            }
            Some(previous) => {
                let jump = &hops[i - 1].0;
                let open = previous.channel_open_direct_tcpip(
                    hop.host.clone(),
                    u32::from(hop.port),
                    "127.0.0.1",
                    0,
                );
                let channel = tokio::time::timeout(CONNECT_TIMEOUT, open)
                    .await
                    .map_err(|_| SshError::Timeout)?
                    .map_err(|e| SshError::Jump {
                        host: jump.host.clone(),
                        detail: e.to_string(),
                    })?;
                handshake(
                    channel.into_stream(),
                    hop,
                    known_hosts,
                    hop_prompter.clone(),
                    hop_shared,
                )
                .await?
            }
        };
        authenticate(&mut handle, hop, hop_prompter.as_ref()).await?;
        if last {
            session = Some(handle);
        } else {
            tracing::info!(host = %hop.host, port = hop.port, "jump host connected");
            via.push(Arc::new(handle));
        }
    }
    let session = session.expect("the target is the last hop");

    let channel = session.channel_open_session().await?;
    if shared.agent_forward {
        // Best effort: the shell still starts if the server refuses.
        let _ = channel.agent_forward(false).await;
    }
    channel
        .request_pty(
            false,
            "xterm-256color",
            u32::from(size.cols),
            u32::from(size.rows),
            0,
            0,
            &[],
        )
        .await?;
    channel.request_shell(false).await?;
    tracing::info!(host = %target.host, port = target.port, jumps = via.len(), "ssh shell started");

    let (events_tx, events) = mpsc::channel(64);
    let (commands, commands_rx) = mpsc::channel(64);
    let session = Arc::new(session);
    let connection = SshConnection {
        handle: session.clone(),
        shared,
    };
    tokio::spawn(run(session, via, channel, commands_rx, events_tx));
    Ok((
        TransportHandle {
            transport: Box::new(SshTransport { commands }),
            events,
        },
        connection,
    ))
}

async fn authenticate(
    session: &mut client::Handle<Handler>,
    target: &SshTarget,
    prompter: &dyn Prompter,
) -> Result<(), SshError> {
    let user = target.user.as_str();
    match &target.auth {
        SshAuth::Password => {
            for attempt in 0..MAX_ATTEMPTS {
                let answer = prompter
                    .ask(SshPrompt::Password {
                        user: user.to_owned(),
                        host: target.host.clone(),
                        retry: attempt > 0,
                    })
                    .await
                    .ok_or(SshError::Cancelled)?;
                let password = answer.values.into_iter().next().unwrap_or_default();
                if session
                    .authenticate_password(user, password.as_str())
                    .await?
                    .success()
                {
                    return Ok(());
                }
            }
            Err(SshError::AuthFailed)
        }
        SshAuth::Key { path } => {
            let key = load_key(path, prompter).await?;
            let hash = session.best_supported_rsa_hash().await?.flatten();
            let result = session
                .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
                .await?;
            if result.success() {
                Ok(())
            } else {
                Err(SshError::AuthFailed)
            }
        }
        SshAuth::Agent => {
            let mut agent = super::agent::connect()
                .await
                .map_err(|_| SshError::NoAgent)?;
            let identities = agent
                .request_identities()
                .await
                .map_err(|e| SshError::Key(e.to_string()))?;
            let hash = session.best_supported_rsa_hash().await?.flatten();
            // Servers allow only a few attempts; try the first keys only.
            for identity in identities.into_iter().take(MAX_AGENT_KEYS) {
                let key = identity.public_key().into_owned();
                match session
                    .authenticate_publickey_with(user, key, hash, &mut agent)
                    .await
                {
                    Ok(r) if r.success() => return Ok(()),
                    Ok(_) => {}
                    // The agent refused to sign with this key: try the next.
                    Err(russh::AgentAuthError::Key(_)) => {}
                    Err(russh::AgentAuthError::Send(_)) => {
                        return Err(SshError::Protocol("connection closed".into()))
                    }
                }
            }
            Err(SshError::AuthFailed)
        }
        SshAuth::KeyboardInteractive => {
            let mut response = session
                .authenticate_keyboard_interactive_start(user, None::<String>)
                .await?;
            for _ in 0..MAX_KI_ROUNDS {
                match response {
                    KeyboardInteractiveAuthResponse::Success => return Ok(()),
                    KeyboardInteractiveAuthResponse::Failure { .. } => {
                        return Err(SshError::AuthFailed)
                    }
                    KeyboardInteractiveAuthResponse::InfoRequest {
                        name,
                        instructions,
                        prompts,
                    } => {
                        let answers: Vec<String> = if prompts.is_empty() {
                            Vec::new()
                        } else {
                            let fields: Vec<PromptField> = prompts
                                .into_iter()
                                .map(|p| PromptField {
                                    text: p.prompt,
                                    echo: p.echo,
                                })
                                .collect();
                            let count = fields.len();
                            let answer = prompter
                                .ask(SshPrompt::KeyboardInteractive {
                                    name,
                                    instructions,
                                    fields,
                                })
                                .await
                                .ok_or(SshError::Cancelled)?;
                            // russh takes plain Strings; our Zeroizing copies are wiped here.
                            let mut values: Vec<String> = answer
                                .values
                                .iter()
                                .map(|v| v.as_str().to_owned())
                                .collect();
                            values.resize(count, String::new());
                            values
                        };
                        response = session
                            .authenticate_keyboard_interactive_respond(answers)
                            .await?;
                    }
                }
            }
            Err(SshError::AuthFailed)
        }
    }
}

/// Reads an OpenSSH, PEM or PuTTY (ppk) key, asking for the passphrase when
/// the key is encrypted.
async fn load_key(path: &Path, prompter: &dyn Prompter) -> Result<PrivateKey, SshError> {
    let meta = std::fs::metadata(path).map_err(|e| SshError::Key(e.to_string()))?;
    if !meta.is_file() || meta.len() > MAX_KEY_FILE {
        return Err(SshError::Key("not a key file".into()));
    }
    let text =
        Zeroizing::new(std::fs::read_to_string(path).map_err(|e| SshError::Key(e.to_string()))?);

    match keys::decode_secret_key(&text, None) {
        Ok(key) => return Ok(key),
        Err(e) if !is_encrypted_error(&e, &text) => return Err(SshError::Key(e.to_string())),
        Err(_) => {}
    }
    for attempt in 0..MAX_ATTEMPTS {
        let answer = prompter
            .ask(SshPrompt::Passphrase {
                path: path.display().to_string(),
                retry: attempt > 0,
            })
            .await
            .ok_or(SshError::Cancelled)?;
        let passphrase = answer.values.into_iter().next().unwrap_or_default();
        if let Ok(key) = keys::decode_secret_key(&text, Some(passphrase.as_str())) {
            return Ok(key);
        }
    }
    Err(SshError::Key("wrong passphrase".into()))
}

/// Whether decoding failed only because a passphrase is needed. PuTTY keys
/// say so in their header instead of returning `KeyIsEncrypted`.
fn is_encrypted_error(e: &keys::Error, text: &str) -> bool {
    if matches!(e, keys::Error::KeyIsEncrypted) {
        return true;
    }
    let ppk_encrypted = text.trim_start().starts_with("PuTTY-User-Key-File-")
        && text
            .lines()
            .find_map(|l| l.strip_prefix("Encryption:"))
            .is_some_and(|v| v.trim() != "none");
    ppk_encrypted
}

enum Command {
    Write(Vec<u8>),
    Resize(TermSize),
    Close,
}

struct SshTransport {
    commands: mpsc::Sender<Command>,
}

#[async_trait]
impl TerminalTransport for SshTransport {
    async fn write(&self, data: Vec<u8>) -> Result<(), TransportError> {
        self.commands
            .send(Command::Write(data))
            .await
            .map_err(|_| TransportError::Closed)
    }

    async fn resize(&self, size: TermSize) -> Result<(), TransportError> {
        self.commands
            .send(Command::Resize(size))
            .await
            .map_err(|_| TransportError::Closed)
    }

    async fn close(&self) -> Result<(), TransportError> {
        // Already closed is fine: close is idempotent.
        let _ = self.commands.send(Command::Close).await;
        Ok(())
    }
}

/// Moves bytes between the SSH channel and the session until either side ends.
async fn run(
    session: Arc<client::Handle<Handler>>,
    via: Vec<Arc<client::Handle<Handler>>>,
    channel: russh::Channel<client::Msg>,
    mut commands: mpsc::Receiver<Command>,
    events: mpsc::Sender<TransportEvent>,
) {
    let (mut reader, writer) = channel.split();
    let mut exit_code = None;
    let end = loop {
        tokio::select! {
            cmd = commands.recv() => match cmd {
                Some(Command::Write(data)) => {
                    if writer.data(&data[..]).await.is_err() {
                        break Some(TransportEvent::Disconnected);
                    }
                }
                Some(Command::Resize(size)) => {
                    let _ = writer
                        .window_change(u32::from(size.cols), u32::from(size.rows), 0, 0)
                        .await;
                }
                Some(Command::Close) | None => {
                    let _ = writer.close().await;
                    break None;
                }
            },
            msg = reader.wait() => match msg {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                    // Waiting here when the view is behind stops reading the
                    // channel, which lets SSH flow control slow the server.
                    if events.send(TransportEvent::Data(data.to_vec())).await.is_err() {
                        break None;
                    }
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => exit_code = Some(exit_status),
                Some(ChannelMsg::Close) => break Some(TransportEvent::Exited { code: exit_code }),
                Some(_) => {}
                // The channel went away without closing: the connection dropped.
                None if exit_code.is_some() => break Some(TransportEvent::Exited { code: exit_code }),
                None => break Some(TransportEvent::Disconnected),
            },
        }
    };
    if let Some(event) = end {
        let _ = events.send(event).await;
    }
    let _ = session
        .disconnect(Disconnect::ByApplication, "", "en")
        .await;
    for hop in via.iter().rev() {
        let _ = hop.disconnect(Disconnect::ByApplication, "", "en").await;
    }
    tracing::info!("ssh session ended");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_validation() {
        let ok = SshTarget::new(" example.com ", 22, "root", SshAuth::Password).unwrap();
        assert_eq!(ok.host(), "example.com");
        assert!(SshTarget::new(
            "192.168.0.10",
            2222,
            "user.name",
            SshAuth::KeyboardInteractive
        )
        .is_ok());
        assert!(SshTarget::new("fe80::1%eth0", 22, "u", SshAuth::Password).is_ok());

        assert_eq!(
            SshTarget::new("", 22, "u", SshAuth::Password).unwrap_err(),
            "host"
        );
        assert_eq!(
            SshTarget::new("-oProxyCommand=x", 22, "u", SshAuth::Password).unwrap_err(),
            "host"
        );
        assert_eq!(
            SshTarget::new("a b", 22, "u", SshAuth::Password).unwrap_err(),
            "host"
        );
        assert_eq!(
            SshTarget::new("h", 0, "u", SshAuth::Password).unwrap_err(),
            "port"
        );
        assert_eq!(
            SshTarget::new("h", 22, "", SshAuth::Password).unwrap_err(),
            "user"
        );
        assert_eq!(
            SshTarget::new("h", 22, "a b", SshAuth::Password).unwrap_err(),
            "user"
        );
        let relative = SshAuth::Key {
            path: PathBuf::from("id_ed25519"),
        };
        assert_eq!(
            SshTarget::new("h", 22, "u", relative).unwrap_err(),
            "key path"
        );
    }

    #[test]
    fn detects_encrypted_ppk() {
        let ppk = "PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: aes256-cbc\n";
        assert!(is_encrypted_error(&keys::Error::CouldNotReadKey, ppk));
        let plain = "PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\n";
        assert!(!is_encrypted_error(&keys::Error::CouldNotReadKey, plain));
        assert!(is_encrypted_error(&keys::Error::KeyIsEncrypted, ""));
    }

    #[test]
    fn prompts_serialize_for_the_view() {
        let p = SshPrompt::HostKeyUnknown {
            host: "h".into(),
            port: 22,
            algorithm: "ssh-ed25519".into(),
            fingerprint: "SHA256:abc".into(),
        };
        assert_eq!(
            serde_json::to_string(&p).unwrap(),
            r#"{"type":"hostKeyUnknown","host":"h","port":22,"algorithm":"ssh-ed25519","fingerprint":"SHA256:abc"}"#
        );
    }
}
