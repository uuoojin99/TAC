//! Telnet and serial commands. Both are plain byte streams to the session
//! layer, like the other transports.

use tauri::ipc::{Channel, Response};
use tauri::State;

use super::sessions::SharedStore;
use super::terminal::{parse_encoding, validate_size, ChannelSink};
use crate::error::{AppError, ErrorCode};
use crate::session::store::Target;
use crate::session::{SessionEvent, SessionManager};
use crate::transport::serial::{self, PortInfo, SerialSettings};
use crate::transport::telnet::{self, TelnetError, TelnetTarget};

impl From<TelnetError> for AppError {
    fn from(e: TelnetError) -> Self {
        match e {
            TelnetError::Connect(d) => Self::with_detail(ErrorCode::ConnectFailed, d),
            TelnetError::Timeout => Self::new(ErrorCode::ConnectTimeout),
        }
    }
}

/// Records where we went: "last used" for a saved session, otherwise the
/// recent list. Failing to record it is harmless.
pub(crate) fn remember(store: &SharedStore, session_id: Option<&str>, target: Target) {
    let _ = match session_id {
        Some(id) => store.touch(id),
        None => store.add_recent(&target),
    };
}

#[allow(clippy::too_many_arguments)] // each argument is one Tauri command parameter
#[tauri::command]
pub async fn telnet_open(
    sessions: State<'_, SessionManager>,
    store: State<'_, SharedStore>,
    session_id: Option<String>,
    host: String,
    port: u16,
    cols: u16,
    rows: u16,
    encoding: Option<String>,
    on_data: Channel<Response>,
    on_event: Channel<SessionEvent>,
) -> Result<u32, AppError> {
    let size = validate_size(cols, rows)?;
    let encoding = parse_encoding(encoding.as_deref())?;
    let target = TelnetTarget::new(&host, port)
        .map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
    tracing::info!(host = %target.host(), port = target.port(), "telnet connecting");
    let handle = telnet::connect(&target, size).await?;
    let id = sessions.attach(
        handle,
        ChannelSink {
            data: on_data,
            events: on_event,
        },
        encoding,
    )?;
    remember(
        store.inner(),
        session_id.as_deref(),
        Target::Telnet {
            host: target.host().to_owned(),
            port: target.port(),
        },
    );
    tracing::info!(session = id, host = %target.host(), "telnet session opened");
    Ok(id)
}

#[tauri::command]
pub async fn serial_list_ports() -> Result<Vec<PortInfo>, AppError> {
    tauri::async_runtime::spawn_blocking(serial::list_ports)
        .await
        .map_err(|e| AppError::with_detail(ErrorCode::SerialFailed, e.to_string()))?
        .map_err(|d| AppError::with_detail(ErrorCode::SerialFailed, d))
}

#[tauri::command]
pub async fn serial_open(
    sessions: State<'_, SessionManager>,
    store: State<'_, SharedStore>,
    session_id: Option<String>,
    settings: SerialSettings,
    encoding: Option<String>,
    on_data: Channel<Response>,
    on_event: Channel<SessionEvent>,
) -> Result<u32, AppError> {
    let encoding = parse_encoding(encoding.as_deref())?;
    settings
        .validate()
        .map_err(|f| AppError::with_detail(ErrorCode::InvalidInput, f))?;
    let s = settings.clone();
    let handle = tauri::async_runtime::spawn_blocking(move || serial::open(&s))
        .await
        .map_err(|e| AppError::with_detail(ErrorCode::SerialFailed, e.to_string()))?
        .map_err(|d| AppError::with_detail(ErrorCode::SerialFailed, d))?;
    let id = sessions.attach(
        handle,
        ChannelSink {
            data: on_data,
            events: on_event,
        },
        encoding,
    )?;
    tracing::info!(session = id, port = %settings.port, baud = settings.baud, "serial session opened");
    remember(
        store.inner(),
        session_id.as_deref(),
        Target::Serial { settings },
    );
    Ok(id)
}
