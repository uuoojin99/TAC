//! Terminal protocols live behind [`TerminalTransport`].
//!
//! A transport is created by its own constructor, which returns a
//! [`TransportHandle`]: the transport (write, resize, close) plus the event
//! stream it produces (output bytes and state changes). The session layer and
//! the UI only see this trait, so adding a protocol means adding an
//! implementation here and nothing else.

pub mod agent;
pub mod forward;
pub mod keys;
pub mod local;
pub mod serial;
pub mod shells;
pub mod ssh;
pub mod telnet;

use async_trait::async_trait;
use tokio::sync::mpsc;

/// Terminal grid size in character cells.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TermSize {
    pub cols: u16,
    pub rows: u16,
}

impl TermSize {
    pub const MIN_COLS: u16 = 2;
    pub const MAX_COLS: u16 = 1000;
    pub const MIN_ROWS: u16 = 1;
    pub const MAX_ROWS: u16 = 500;

    /// Returns `None` when the size is outside the supported range.
    pub fn new(cols: u16, rows: u16) -> Option<Self> {
        let ok = (Self::MIN_COLS..=Self::MAX_COLS).contains(&cols)
            && (Self::MIN_ROWS..=Self::MAX_ROWS).contains(&rows);
        ok.then_some(Self { cols, rows })
    }
}

/// What a transport reports, in order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportEvent {
    /// Bytes from the remote side or the local process.
    Data(Vec<u8>),
    /// The process or connection ended. `code` is the exit code when known.
    Exited { code: Option<u32> },
    /// The transport failed; no more data will follow.
    Error(String),
    /// A network connection dropped unexpectedly.
    Disconnected,
}

#[derive(Debug, thiserror::Error)]
pub enum TransportError {
    #[error("failed to start: {0}")]
    Spawn(String),
    #[error("i/o error: {0}")]
    Io(String),
    #[error("transport is closed")]
    Closed,
}

impl From<std::io::Error> for TransportError {
    fn from(e: std::io::Error) -> Self {
        Self::Io(e.to_string())
    }
}

#[async_trait]
pub trait TerminalTransport: Send + Sync {
    /// Queues bytes for the remote side, in call order.
    async fn write(&self, data: Vec<u8>) -> Result<(), TransportError>;
    /// Tells the remote side the terminal grid changed.
    async fn resize(&self, size: TermSize) -> Result<(), TransportError>;
    /// Ends the session. Calling it again is a no-op.
    async fn close(&self) -> Result<(), TransportError>;
}

/// A running transport and the stream of events it produces.
pub struct TransportHandle {
    pub transport: Box<dyn TerminalTransport>,
    pub events: mpsc::Receiver<TransportEvent>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn term_size_bounds() {
        assert!(TermSize::new(80, 24).is_some());
        assert!(TermSize::new(2, 1).is_some());
        assert!(TermSize::new(1000, 500).is_some());
        assert!(TermSize::new(1, 24).is_none());
        assert!(TermSize::new(80, 0).is_none());
        assert!(TermSize::new(1001, 24).is_none());
        assert!(TermSize::new(80, 501).is_none());
    }
}
