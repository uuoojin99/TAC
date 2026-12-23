//! Running terminal sessions, keyed by a numeric id the frontend holds.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use encoding_rs::{Encoding, UTF_8};
use serde::Serialize;
use tokio::sync::mpsc;

use super::codec::Codec;
use super::flow::Flow;
use super::log::OutputLog;
use crate::transport::{TerminalTransport, TransportEvent, TransportHandle};

/// Largest batch of output sent to the view in one message.
pub const MAX_BATCH: usize = 64 * 1024;
/// Upper bound on concurrently open sessions.
pub const MAX_SESSIONS: usize = 256;

/// State changes reported to the view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SessionEvent {
    Connected,
    Exited {
        code: Option<u32>,
    },
    Error {
        detail: String,
    },
    /// A network connection dropped (as opposed to the shell exiting).
    Disconnected,
}

/// Where a session's output goes. The Tauri implementation sends over IPC
/// channels; tests use an in-memory sink.
pub trait SessionSink: Send + Sync + 'static {
    /// Returns `false` when the view is gone.
    fn data(&self, bytes: Vec<u8>) -> bool;
    fn event(&self, event: SessionEvent);
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum LogError {
    #[error(transparent)]
    Session(#[from] SessionError),
    #[error("{0}")]
    Io(String),
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum SessionError {
    #[error("session not found")]
    NotFound,
    #[error("too many sessions")]
    TooMany,
}

struct Session {
    transport: Arc<dyn TerminalTransport>,
    flow: Arc<Flow>,
    codec: SharedCodec,
    log: SharedLog,
}

type SharedCodec = Arc<Mutex<Codec>>;
type SharedLog = Arc<Mutex<Option<OutputLog>>>;

type SessionMap = Arc<Mutex<HashMap<u32, Session>>>;

#[derive(Default)]
pub struct SessionManager {
    next_id: AtomicU32,
    sessions: SessionMap,
}

impl SessionManager {
    /// Registers a started transport and begins streaming its output.
    /// `encoding` is the server's character set (UTF-8 when `None`).
    pub fn attach(
        &self,
        handle: TransportHandle,
        sink: impl SessionSink,
        encoding: Option<&'static Encoding>,
    ) -> Result<u32, SessionError> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let transport: Arc<dyn TerminalTransport> = Arc::from(handle.transport);
        let flow = Arc::new(Flow::default());
        let codec = Arc::new(Mutex::new(Codec::new(encoding.unwrap_or(UTF_8))));
        let log: SharedLog = Arc::default();
        {
            let mut map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            if map.len() >= MAX_SESSIONS {
                return Err(SessionError::TooMany);
            }
            map.insert(
                id,
                Session {
                    transport: transport.clone(),
                    flow: flow.clone(),
                    codec: codec.clone(),
                    log: log.clone(),
                },
            );
        }
        sink.event(SessionEvent::Connected);
        tauri::async_runtime::spawn(pump(
            id,
            handle.events,
            sink,
            flow,
            codec,
            log,
            self.sessions.clone(),
        ));
        Ok(id)
    }

    fn get(&self, id: u32) -> Result<(Arc<dyn TerminalTransport>, Arc<Flow>), SessionError> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&id)
            .map(|s| (s.transport.clone(), s.flow.clone()))
            .ok_or(SessionError::NotFound)
    }

    pub fn transport(&self, id: u32) -> Result<Arc<dyn TerminalTransport>, SessionError> {
        self.get(id).map(|(t, _)| t)
    }

    /// Typed input converted to the session's encoding, with the transport
    /// to write it to.
    pub fn input(
        &self,
        id: u32,
        data: Vec<u8>,
    ) -> Result<(Arc<dyn TerminalTransport>, Vec<u8>), SessionError> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let s = map.get(&id).ok_or(SessionError::NotFound)?;
        let data = s
            .codec
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .encode(data);
        Ok((s.transport.clone(), data))
    }

    /// Changes the character set of a running session.
    pub fn set_encoding(&self, id: u32, encoding: &'static Encoding) -> Result<(), SessionError> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let s = map.get(&id).ok_or(SessionError::NotFound)?;
        *s.codec.lock().unwrap_or_else(|e| e.into_inner()) = Codec::new(encoding);
        Ok(())
    }

    /// Starts saving the session's output to a new file in `dir`.
    pub fn start_log(&self, id: u32, dir: &Path, stem: &str) -> Result<PathBuf, LogError> {
        let log = self.log_of(id)?;
        let file = OutputLog::create(dir, stem).map_err(|e| LogError::Io(e.to_string()))?;
        let path = file.path().to_owned();
        *log.lock().unwrap_or_else(|e| e.into_inner()) = Some(file);
        tracing::info!(session = id, "session log started");
        Ok(path)
    }

    /// Stops the session log, if any.
    pub fn stop_log(&self, id: u32) -> Result<(), SessionError> {
        let log = self.log_of(id)?;
        if log
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            .is_some()
        {
            tracing::info!(session = id, "session log stopped");
        }
        Ok(())
    }

    fn log_of(&self, id: u32) -> Result<SharedLog, SessionError> {
        let map = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&id)
            .map(|s| s.log.clone())
            .ok_or(SessionError::NotFound)
    }

    pub fn ack(&self, id: u32, bytes: usize) -> Result<(), SessionError> {
        self.get(id).map(|(_, f)| f.ack(bytes))
    }

    /// Removes the session and returns its transport so the caller can close it.
    pub fn remove(&self, id: u32) -> Result<Arc<dyn TerminalTransport>, SessionError> {
        let session = self
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id)
            .ok_or(SessionError::NotFound)?;
        session.flow.release();
        Ok(session.transport)
    }

    pub fn len(&self) -> usize {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Moves output from a transport to the view, batching what is already
/// queued (no added latency for single keystrokes) and pausing while the
/// view has too much unacknowledged output.
async fn pump(
    id: u32,
    mut events: mpsc::Receiver<TransportEvent>,
    sink: impl SessionSink,
    flow: Arc<Flow>,
    codec: SharedCodec,
    log: SharedLog,
    sessions: SessionMap,
) {
    let mut pending: Option<TransportEvent> = None;
    loop {
        let event = match pending.take() {
            Some(e) => e,
            None => match events.recv().await {
                Some(e) => e,
                None => break,
            },
        };
        match event {
            TransportEvent::Data(mut batch) => {
                while batch.len() < MAX_BATCH {
                    match events.try_recv() {
                        Ok(TransportEvent::Data(more)) => batch.extend_from_slice(&more),
                        Ok(other) => {
                            pending = Some(other);
                            break;
                        }
                        Err(_) => break,
                    }
                }
                let batch = codec
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .decode(batch);
                if batch.is_empty() {
                    // Only part of a character so far.
                    continue;
                }
                {
                    let mut log = log.lock().unwrap_or_else(|e| e.into_inner());
                    if log.as_mut().is_some_and(|f| !f.write(&batch)) {
                        tracing::warn!(session = id, "session log could not be written; stopped");
                        *log = None;
                    }
                }
                flow.sent(batch.len());
                if !sink.data(batch) {
                    break;
                }
                flow.throttle().await;
            }
            TransportEvent::Exited { code } => {
                sink.event(SessionEvent::Exited { code });
                break;
            }
            TransportEvent::Error(detail) => {
                sink.event(SessionEvent::Error { detail });
                break;
            }
            TransportEvent::Disconnected => {
                sink.event(SessionEvent::Disconnected);
                break;
            }
        }
    }
    // Dropping the session drops the transport, which frees the PTY.
    let removed = sessions
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&id);
    if let Some(session) = removed {
        session.flow.release();
        let _ = session.transport.close().await;
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use async_trait::async_trait;

    use super::*;
    use crate::session::flow::HIGH_WATER;
    use crate::transport::{TermSize, TransportError};

    struct NullTransport;

    #[async_trait]
    impl TerminalTransport for NullTransport {
        async fn write(&self, _: Vec<u8>) -> Result<(), TransportError> {
            Ok(())
        }
        async fn resize(&self, _: TermSize) -> Result<(), TransportError> {
            Ok(())
        }
        async fn close(&self) -> Result<(), TransportError> {
            Ok(())
        }
    }

    type Recorded = (Vec<Vec<u8>>, Vec<SessionEvent>);

    #[derive(Clone, Default)]
    struct MemSink(Arc<Mutex<Recorded>>);

    impl SessionSink for MemSink {
        fn data(&self, bytes: Vec<u8>) -> bool {
            self.0.lock().unwrap().0.push(bytes);
            true
        }
        fn event(&self, event: SessionEvent) {
            self.0.lock().unwrap().1.push(event);
        }
    }

    impl MemSink {
        fn total_bytes(&self) -> usize {
            self.0.lock().unwrap().0.iter().map(Vec::len).sum()
        }
        fn events(&self) -> Vec<SessionEvent> {
            self.0.lock().unwrap().1.clone()
        }
    }

    fn handle() -> (mpsc::Sender<TransportEvent>, TransportHandle) {
        let (tx, rx) = mpsc::channel(1024);
        (
            tx,
            TransportHandle {
                transport: Box::new(NullTransport),
                events: rx,
            },
        )
    }

    async fn eventually(mut f: impl FnMut() -> bool) {
        tokio::time::timeout(Duration::from_secs(2), async {
            while !f() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("condition not met in time");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn batches_queued_output_and_reports_exit() {
        let manager = SessionManager::default();
        let (tx, h) = handle();
        // Queue before attaching so the pump sees all chunks at once.
        for _ in 0..10 {
            tx.send(TransportEvent::Data(vec![b'a'; 100]))
                .await
                .unwrap();
        }
        tx.send(TransportEvent::Exited { code: Some(0) })
            .await
            .unwrap();
        let sink = MemSink::default();
        let id = manager.attach(h, sink.clone(), None).unwrap();
        assert_eq!(id, 1);

        eventually(|| sink.events().len() == 2).await;
        assert_eq!(sink.0.lock().unwrap().0.len(), 1, "one batch");
        assert_eq!(sink.total_bytes(), 1000);
        assert_eq!(
            sink.events(),
            [
                SessionEvent::Connected,
                SessionEvent::Exited { code: Some(0) }
            ]
        );
        eventually(|| manager.is_empty()).await;
        assert_eq!(manager.ack(id, 1), Err(SessionError::NotFound));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pauses_until_view_acknowledges() {
        let manager = SessionManager::default();
        let (tx, h) = handle();
        let sink = MemSink::default();
        let id = manager.attach(h, sink.clone(), None).unwrap();

        let chunk = MAX_BATCH;
        let chunks = HIGH_WATER / chunk + 4;
        let producer = tokio::spawn(async move {
            for _ in 0..chunks {
                tx.send(TransportEvent::Data(vec![0; chunk])).await.unwrap();
            }
        });

        // The pump stops once it is past high water.
        eventually(|| sink.total_bytes() > HIGH_WATER).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        let stalled = sink.total_bytes();
        assert!(stalled < chunks * chunk, "pump should be paused");

        // Acknowledging everything lets the rest through.
        manager.ack(id, stalled).unwrap();
        eventually(|| sink.total_bytes() == chunks * chunk).await;
        producer.await.unwrap();
    }

    /// Bulk output in many sessions at once, with a view that acknowledges
    /// as it draws: everything arrives, in big batches, in reasonable time.
    #[tokio::test(flavor = "multi_thread")]
    async fn bulk_output_in_many_sessions() {
        const SESSIONS: usize = 25;
        const PER_SESSION: usize = 8 * 1024 * 1024;
        const CHUNK: usize = 16 * 1024;
        let manager = Arc::new(SessionManager::default());
        let started = std::time::Instant::now();
        let mut work = Vec::new();
        for _ in 0..SESSIONS {
            let (tx, h) = handle();
            let sink = MemSink::default();
            let id = manager.attach(h, sink.clone(), None).unwrap();
            let producer = tokio::spawn(async move {
                for _ in 0..PER_SESSION / CHUNK {
                    if tx
                        .send(TransportEvent::Data(vec![b'x'; CHUNK]))
                        .await
                        .is_err()
                    {
                        return;
                    }
                }
            });
            // The "view": acknowledges what it got, like terminal_ack.
            let m = manager.clone();
            let viewer = tokio::spawn(async move {
                let mut acked = 0;
                while acked < PER_SESSION {
                    let got = sink.total_bytes();
                    if got > acked {
                        let _ = m.ack(id, got - acked);
                        acked = got;
                    }
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
                sink.0.lock().unwrap().0.len()
            });
            work.push((producer, viewer));
        }
        let mut batches = 0;
        for (producer, viewer) in work {
            producer.await.unwrap();
            batches += tokio::time::timeout(Duration::from_secs(60), viewer)
                .await
                .expect("output stalled")
                .unwrap();
        }
        let secs = started.elapsed().as_secs_f64();
        let mib = (SESSIONS * PER_SESSION) as f64 / (1024.0 * 1024.0);
        println!(
            "{mib:.0} MiB in {secs:.2}s ({:.0} MiB/s), {batches} batches",
            mib / secs
        );
        // Batching keeps the number of messages to the view low.
        assert!(batches < SESSIONS * PER_SESSION / CHUNK);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn remove_unknown_session_fails() {
        let manager = SessionManager::default();
        assert!(matches!(manager.remove(42), Err(SessionError::NotFound)));
    }
}
