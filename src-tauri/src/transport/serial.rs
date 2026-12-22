//! Serial (COM) ports. The port is blocking, so one thread reads and one
//! writes; they talk to the session through channels.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use super::{TermSize, TerminalTransport, TransportError, TransportEvent, TransportHandle};

pub const BAUD_RATES: &[u32] = &[
    300, 1200, 2400, 4800, 9600, 14400, 19200, 38400, 57600, 115200, 230400, 460800, 921600,
    1_000_000, 2_000_000, 3_000_000,
];
const READ_TIMEOUT: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Parity {
    None,
    Odd,
    Even,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Flow {
    None,
    Software,
    Hardware,
}

/// What the Enter key sends.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Newline {
    Cr,
    Lf,
    CrLf,
}

/// Port settings, the same shape the frontend sends and saved sessions keep.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialSettings {
    pub port: String,
    pub baud: u32,
    pub data_bits: u8,
    pub parity: Parity,
    pub stop_bits: u8,
    pub flow: Flow,
    pub send_newline: Newline,
    /// Show a lone LF from the device as CR LF.
    pub lf_to_crlf: bool,
}

impl SerialSettings {
    pub fn validate(&self) -> Result<(), &'static str> {
        let name = self.port.strip_prefix(r"\\.\").unwrap_or(&self.port);
        let ok = name.len() <= 16
            && name.strip_prefix("COM").is_some_and(|n| {
                !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit())
            });
        // Other platforms name ports differently; allow /dev/tty* there.
        let unix_ok = cfg!(not(windows))
            && self.port.starts_with("/dev/")
            && self.port.len() <= 64
            && !self.port.contains("..");
        if !ok && !unix_ok {
            return Err("port");
        }
        if !BAUD_RATES.contains(&self.baud) {
            return Err("baud");
        }
        if !(5..=8).contains(&self.data_bits) {
            return Err("data bits");
        }
        if !(1..=2).contains(&self.stop_bits) {
            return Err("stop bits");
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PortInfo {
    pub name: String,
    /// USB product or manufacturer, for display.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

pub fn list_ports() -> Result<Vec<PortInfo>, String> {
    let mut ports: Vec<PortInfo> = serialport::available_ports()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|p| PortInfo {
            description: match p.port_type {
                serialport::SerialPortType::UsbPort(u) => u.product.or(u.manufacturer),
                _ => None,
            },
            name: p.port_name,
        })
        .collect();
    // COM2 before COM10.
    ports.sort_by_key(|p| {
        let n: u32 = p
            .name
            .trim_start_matches(|c: char| !c.is_ascii_digit())
            .parse()
            .unwrap_or(u32::MAX);
        (n, p.name.clone())
    });
    Ok(ports)
}

/// Converts the Enter key (CR from the terminal) to the chosen line ending.
pub fn encode(data: &[u8], newline: Newline) -> Vec<u8> {
    if newline == Newline::Cr {
        return data.to_vec();
    }
    let mut out = Vec::with_capacity(data.len() + 2);
    for &b in data {
        if b == b'\r' {
            match newline {
                Newline::Lf => out.push(b'\n'),
                Newline::CrLf => out.extend(b"\r\n"),
                Newline::Cr => out.push(b'\r'),
            }
        } else {
            out.push(b);
        }
    }
    out
}

/// Turns a lone LF into CR LF. `prev_cr` carries a CR across reads.
pub fn decode_lf(data: &[u8], prev_cr: &mut bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 8);
    for &b in data {
        if b == b'\n' && !*prev_cr {
            out.push(b'\r');
        }
        out.push(b);
        *prev_cr = b == b'\r';
    }
    out
}

struct SerialTransport {
    writes: mpsc::Sender<Vec<u8>>,
    closed: Arc<AtomicBool>,
    newline: Newline,
}

#[async_trait]
impl TerminalTransport for SerialTransport {
    async fn write(&self, data: Vec<u8>) -> Result<(), TransportError> {
        self.writes
            .send(encode(&data, self.newline))
            .await
            .map_err(|_| TransportError::Closed)
    }

    async fn resize(&self, _size: TermSize) -> Result<(), TransportError> {
        // A serial line has no window size.
        Ok(())
    }

    async fn close(&self) -> Result<(), TransportError> {
        self.closed.store(true, Ordering::Relaxed);
        Ok(())
    }
}

pub fn open(settings: &SerialSettings) -> Result<TransportHandle, String> {
    settings.validate().map_err(str::to_owned)?;
    let port = serialport::new(&settings.port, settings.baud)
        .data_bits(match settings.data_bits {
            5 => serialport::DataBits::Five,
            6 => serialport::DataBits::Six,
            7 => serialport::DataBits::Seven,
            _ => serialport::DataBits::Eight,
        })
        .parity(match settings.parity {
            Parity::None => serialport::Parity::None,
            Parity::Odd => serialport::Parity::Odd,
            Parity::Even => serialport::Parity::Even,
        })
        .stop_bits(if settings.stop_bits == 2 {
            serialport::StopBits::Two
        } else {
            serialport::StopBits::One
        })
        .flow_control(match settings.flow {
            Flow::None => serialport::FlowControl::None,
            Flow::Software => serialport::FlowControl::Software,
            Flow::Hardware => serialport::FlowControl::Hardware,
        })
        .timeout(READ_TIMEOUT)
        .open()
        .map_err(|e| e.to_string())?;
    let mut writer = port.try_clone().map_err(|e| e.to_string())?;
    let mut reader = port;

    let (events_tx, events) = mpsc::channel(64);
    let (writes, mut writes_rx) = mpsc::channel::<Vec<u8>>(64);
    let closed = Arc::new(AtomicBool::new(false));
    let lf = settings.lf_to_crlf;

    let reader_closed = closed.clone();
    std::thread::Builder::new()
        .name("serial-read".into())
        .spawn(move || {
            let mut buf = vec![0u8; 8192];
            let mut prev_cr = false;
            loop {
                if reader_closed.load(Ordering::Relaxed) {
                    let _ = events_tx.blocking_send(TransportEvent::Exited { code: None });
                    return;
                }
                match reader.read(&mut buf) {
                    Ok(0) => {}
                    Ok(n) => {
                        let data = if lf {
                            decode_lf(&buf[..n], &mut prev_cr)
                        } else {
                            buf[..n].to_vec()
                        };
                        // Blocks while the session is paused: the backpressure.
                        if events_tx.blocking_send(TransportEvent::Data(data)).is_err() {
                            return;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                    Err(e) => {
                        tracing::info!(error = %e, "serial port read ended");
                        let _ = events_tx.blocking_send(TransportEvent::Disconnected);
                        return;
                    }
                }
            }
        })
        .map_err(|e| e.to_string())?;

    let writer_closed = closed.clone();
    std::thread::Builder::new()
        .name("serial-write".into())
        .spawn(move || {
            while let Some(data) = writes_rx.blocking_recv() {
                if writer
                    .write_all(&data)
                    .and_then(|()| writer.flush())
                    .is_err()
                {
                    writer_closed.store(true, Ordering::Relaxed);
                    return;
                }
            }
        })
        .map_err(|e| e.to_string())?;

    Ok(TransportHandle {
        transport: Box::new(SerialTransport {
            writes,
            closed,
            newline: settings.send_newline,
        }),
        events,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(port: &str) -> SerialSettings {
        SerialSettings {
            port: port.into(),
            baud: 115200,
            data_bits: 8,
            parity: Parity::None,
            stop_bits: 1,
            flow: Flow::None,
            send_newline: Newline::Cr,
            lf_to_crlf: false,
        }
    }

    #[test]
    fn validates_settings() {
        assert!(settings("COM3").validate().is_ok());
        assert!(settings(r"\\.\COM12").validate().is_ok());
        assert_eq!(settings("COM").validate(), Err("port"));
        assert_eq!(settings("LPT1").validate(), Err("port"));
        assert_eq!(settings("COM1;rm").validate(), Err("port"));
        let mut s = settings("COM1");
        s.baud = 12345;
        assert_eq!(s.validate(), Err("baud"));
        s.baud = 9600;
        s.data_bits = 9;
        assert_eq!(s.validate(), Err("data bits"));
        let json = r#"{"port":"COM4","baud":9600,"dataBits":7,"parity":"even","stopBits":2,"flow":"hardware","sendNewline":"crLf","lfToCrlf":true}"#;
        let s: SerialSettings = serde_json::from_str(json).unwrap();
        assert_eq!(
            (s.parity, s.flow, s.send_newline),
            (Parity::Even, Flow::Hardware, Newline::CrLf)
        );
    }

    #[test]
    fn converts_line_endings() {
        assert_eq!(encode(b"ls\r", Newline::Cr), b"ls\r");
        assert_eq!(encode(b"ls\r", Newline::Lf), b"ls\n");
        assert_eq!(encode(b"ls\r", Newline::CrLf), b"ls\r\n");
        let mut cr = false;
        assert_eq!(decode_lf(b"a\nb\r", &mut cr), b"a\r\nb\r");
        assert_eq!(decode_lf(b"\nc", &mut cr), b"\nc");
    }
}
