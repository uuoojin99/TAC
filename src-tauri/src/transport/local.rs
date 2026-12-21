//! Local shells (PowerShell, cmd, WSL) over ConPTY via `portable-pty`.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;

use async_trait::async_trait;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use tokio::sync::mpsc;

use super::shells::ShellSpec;
use super::{TermSize, TerminalTransport, TransportError, TransportEvent, TransportHandle};

/// Bytes read from the PTY per read call.
const READ_CHUNK: usize = 16 * 1024;
/// Output chunks buffered before the reader thread blocks. When the UI falls
/// behind, the session pump stops draining this queue, the reader blocks, and
/// ConPTY in turn stops the shell: this is the end of the backpressure chain.
const EVENT_QUEUE: usize = 64;
/// Pending input writes before `write` waits.
const INPUT_QUEUE: usize = 256;

pub struct LocalShellTransport {
    master: Mutex<Box<dyn MasterPty + Send>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    input: mpsc::Sender<Vec<u8>>,
    closed: AtomicBool,
}

impl LocalShellTransport {
    pub fn spawn(spec: &ShellSpec, size: TermSize) -> Result<TransportHandle, TransportError> {
        let pair = native_pty_system()
            .openpty(pty_size(size))
            .map_err(|e| TransportError::Spawn(e.to_string()))?;

        let mut cmd = CommandBuilder::new(&spec.program);
        cmd.args(&spec.args);
        if let Some(home) = std::env::var_os("USERPROFILE") {
            cmd.cwd(home);
        }
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| TransportError::Spawn(e.to_string()))?;
        // The slave handle must be dropped so the PTY closes when the child exits.
        drop(pair.slave);

        let mut reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| TransportError::Spawn(e.to_string()))?;
        let mut writer = pair
            .master
            .take_writer()
            .map_err(|e| TransportError::Spawn(e.to_string()))?;
        let killer = child.clone_killer();

        let (event_tx, event_rx) = mpsc::channel(EVENT_QUEUE);
        let (input_tx, mut input_rx) = mpsc::channel::<Vec<u8>>(INPUT_QUEUE);

        // Reader: PTY output -> events. Blocking I/O, so a plain thread.
        let tx = event_tx.clone();
        thread::Builder::new()
            .name("pty-reader".into())
            .spawn(move || {
                let mut buf = vec![0u8; READ_CHUNK];
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if tx
                                .blocking_send(TransportEvent::Data(buf[..n].to_vec()))
                                .is_err()
                            {
                                break;
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
            })?;

        // Writer: queued input -> PTY, in order.
        thread::Builder::new()
            .name("pty-writer".into())
            .spawn(move || {
                while let Some(data) = input_rx.blocking_recv() {
                    if writer
                        .write_all(&data)
                        .and_then(|()| writer.flush())
                        .is_err()
                    {
                        break;
                    }
                }
            })?;

        // Waiter: reports the exit code.
        thread::Builder::new()
            .name("pty-waiter".into())
            .spawn(move || {
                let event = match child.wait() {
                    Ok(status) => TransportEvent::Exited {
                        code: Some(status.exit_code()),
                    },
                    Err(e) => TransportEvent::Error(e.to_string()),
                };
                let _ = event_tx.blocking_send(event);
            })?;

        Ok(TransportHandle {
            transport: Box::new(Self {
                master: Mutex::new(pair.master),
                killer: Mutex::new(killer),
                input: input_tx,
                closed: AtomicBool::new(false),
            }),
            events: event_rx,
        })
    }
}

fn pty_size(size: TermSize) -> PtySize {
    PtySize {
        rows: size.rows,
        cols: size.cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

#[async_trait]
impl TerminalTransport for LocalShellTransport {
    async fn write(&self, data: Vec<u8>) -> Result<(), TransportError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(TransportError::Closed);
        }
        self.input
            .send(data)
            .await
            .map_err(|_| TransportError::Closed)
    }

    async fn resize(&self, size: TermSize) -> Result<(), TransportError> {
        if self.closed.load(Ordering::Acquire) {
            return Err(TransportError::Closed);
        }
        self.master
            .lock()
            .map_err(|_| TransportError::Closed)?
            .resize(pty_size(size))
            .map_err(|e| TransportError::Io(e.to_string()))
    }

    async fn close(&self) -> Result<(), TransportError> {
        if self.closed.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        if let Ok(mut killer) = self.killer.lock() {
            // The child may already have exited; that is not an error here.
            let _ = killer.kill();
        }
        Ok(())
    }
}

impl Drop for LocalShellTransport {
    fn drop(&mut self) {
        if !self.closed.load(Ordering::Acquire) {
            if let Ok(mut killer) = self.killer.lock() {
                let _ = killer.kill();
            }
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::transport::shells::{detect_shells, ShellKind};

    fn windows_powershell() -> ShellSpec {
        detect_shells()
            .into_iter()
            .find(|s| s.info.kind == ShellKind::WindowsPowershell)
            .expect("Windows PowerShell is present on every supported Windows")
    }

    /// Reads events until the accumulated output contains `needle`.
    /// ConPTY asks for the cursor position (`ESC[6n`) on start and waits for
    /// the answer; xterm.js answers it in the app, so the test does it here.
    async fn read_until(
        transport: &dyn TerminalTransport,
        events: &mut mpsc::Receiver<TransportEvent>,
        needle: &str,
    ) -> String {
        let mut out = Vec::new();
        let fut = async {
            while let Some(ev) = events.recv().await {
                if let TransportEvent::Data(d) = ev {
                    if d.windows(4).any(|w| w == b"\x1b[6n") {
                        transport.write(b"\x1b[1;1R".to_vec()).await.unwrap();
                    }
                    out.extend_from_slice(&d);
                    if String::from_utf8_lossy(&out).contains(needle) {
                        break;
                    }
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(30), fut)
            .await
            .unwrap_or_else(|_| {
                panic!(
                    "timed out waiting for {needle:?}; got {:?}",
                    String::from_utf8_lossy(&out)
                )
            });
        String::from_utf8_lossy(&out).into_owned()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn powershell_round_trip_with_korean() {
        let size = TermSize::new(120, 30).unwrap();
        let TransportHandle {
            transport,
            mut events,
        } = LocalShellTransport::spawn(&windows_powershell(), size).expect("spawn");

        // Computed output, so the match cannot come from the input echo.
        transport
            .write(
                "Write-Output ('rt-' + (6*7) + '-' + '한글')\r"
                    .as_bytes()
                    .to_vec(),
            )
            .await
            .unwrap();
        read_until(transport.as_ref(), &mut events, "rt-42-한글").await;

        transport
            .resize(TermSize::new(100, 20).unwrap())
            .await
            .unwrap();

        transport.write(b"exit 3\r".to_vec()).await.unwrap();
        let exit = tokio::time::timeout(Duration::from_secs(30), async {
            while let Some(ev) = events.recv().await {
                if let TransportEvent::Exited { code } = ev {
                    return code;
                }
            }
            None
        })
        .await
        .expect("shell did not exit");
        assert_eq!(exit, Some(3));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn close_is_idempotent_and_blocks_writes() {
        let handle =
            LocalShellTransport::spawn(&windows_powershell(), TermSize::new(80, 24).unwrap())
                .expect("spawn");
        handle.transport.close().await.unwrap();
        handle.transport.close().await.unwrap();
        assert!(matches!(
            handle.transport.write(b"x".to_vec()).await,
            Err(TransportError::Closed)
        ));
    }
}
