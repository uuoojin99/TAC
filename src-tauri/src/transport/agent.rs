//! The user's SSH agent: Windows OpenSSH (`ssh-agent` service, a named
//! pipe) first, then Pageant. Keys stay in the agent; it only signs.

use std::time::Duration;

use russh::keys::agent::client::{AgentClient, AgentStream};

pub type Agent = AgentClient<Box<dyn AgentStream + Send + Unpin + 'static>>;

/// The Windows OpenSSH agent's pipe.
#[cfg(windows)]
const OPENSSH_PIPE: &str = r"\\.\pipe\openssh-ssh-agent";
const AGENT_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, thiserror::Error)]
#[error("no ssh agent is running")]
pub struct NoAgent;

/// Connects to the first agent that answers.
pub async fn connect() -> Result<Agent, NoAgent> {
    #[cfg(windows)]
    {
        let pipe =
            tokio::time::timeout(AGENT_TIMEOUT, AgentClient::connect_named_pipe(OPENSSH_PIPE));
        if let Ok(Ok(agent)) = pipe.await {
            return Ok(agent.dynamic());
        }
        let pageant = tokio::time::timeout(AGENT_TIMEOUT, AgentClient::connect_pageant());
        if let Ok(Ok(agent)) = pageant.await {
            return Ok(agent.dynamic());
        }
        Err(NoAgent)
    }
    #[cfg(not(windows))]
    {
        match tokio::time::timeout(AGENT_TIMEOUT, AgentClient::connect_env()).await {
            Ok(Ok(agent)) => Ok(agent.dynamic()),
            _ => Err(NoAgent),
        }
    }
}
