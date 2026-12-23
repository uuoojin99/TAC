//! Errors returned to the frontend.
//!
//! The frontend shows a translated message for `code`; `detail` is extra
//! technical context (an OS error text). Never put secrets in `detail`.

use serde::Serialize;

use crate::session::manager::{LogError, SessionError};
use crate::transport::TransportError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    InvalidInput,
    ShellNotFound,
    SessionNotFound,
    TooManySessions,
    SpawnFailed,
    Closed,
    Io,
    ConnectFailed,
    ConnectTimeout,
    HostKeyChanged,
    HostKeyRejected,
    KnownHostsFailed,
    AuthFailed,
    KeyFailed,
    Cancelled,
    ProtocolError,
    NotFound,
    VaultMissing,
    VaultExists,
    VaultLocked,
    WrongPassword,
    WeakPassword,
    VaultCorrupt,
    StoreFailed,
    LogFailed,
    ImportFailed,
    SerialFailed,
    FileNotFound,
    FilePermission,
    FileExists,
    FileUnsupported,
    FileFailed,
    TlsFailed,
    NoAgent,
    JumpFailed,
    ForwardFailed,
    KeyExists,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppError {
    pub code: ErrorCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl AppError {
    pub fn new(code: ErrorCode) -> Self {
        Self { code, detail: None }
    }

    pub fn with_detail(code: ErrorCode, detail: impl Into<String>) -> Self {
        Self {
            code,
            detail: Some(detail.into()),
        }
    }
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.detail {
            Some(d) => write!(f, "{:?}: {d}", self.code),
            None => write!(f, "{:?}", self.code),
        }
    }
}

impl std::error::Error for AppError {}

impl From<TransportError> for AppError {
    fn from(e: TransportError) -> Self {
        match e {
            TransportError::Spawn(d) => Self::with_detail(ErrorCode::SpawnFailed, d),
            TransportError::Io(d) => Self::with_detail(ErrorCode::Io, d),
            TransportError::Closed => Self::new(ErrorCode::Closed),
        }
    }
}

impl From<LogError> for AppError {
    fn from(e: LogError) -> Self {
        match e {
            LogError::Session(e) => e.into(),
            LogError::Io(d) => Self::with_detail(ErrorCode::LogFailed, d),
        }
    }
}

impl From<SessionError> for AppError {
    fn from(e: SessionError) -> Self {
        match e {
            SessionError::NotFound => Self::new(ErrorCode::SessionNotFound),
            SessionError::TooMany => Self::new(ErrorCode::TooManySessions),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_code_and_optional_detail() {
        let e = AppError::new(ErrorCode::SessionNotFound);
        assert_eq!(
            serde_json::to_string(&e).unwrap(),
            r#"{"code":"session_not_found"}"#
        );
        let e: AppError = TransportError::Spawn("boom".into()).into();
        assert_eq!(
            serde_json::to_string(&e).unwrap(),
            r#"{"code":"spawn_failed","detail":"boom"}"#
        );
    }
}
