//! Telnet over TCP with the minimum option negotiation a terminal needs:
//! ECHO and SUPPRESS-GO-AHEAD (character mode), NAWS (window size) and
//! TERMINAL-TYPE. Everything else is refused. Telnet is not encrypted; the
//! UI warns before every connection.

use std::time::Duration;

use async_trait::async_trait;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

use super::{TermSize, TerminalTransport, TransportError, TransportEvent, TransportHandle};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const TERMINAL_TYPE: &[u8] = b"XTERM-256COLOR";

pub const IAC: u8 = 255;
pub const DONT: u8 = 254;
pub const DO: u8 = 253;
pub const WONT: u8 = 252;
pub const WILL: u8 = 251;
pub const SB: u8 = 250;
pub const SE: u8 = 240;
pub const OPT_ECHO: u8 = 1;
pub const OPT_SGA: u8 = 3;
pub const OPT_TTYPE: u8 = 24;
pub const OPT_NAWS: u8 = 31;
const TTYPE_SEND: u8 = 1;
const TTYPE_IS: u8 = 0;
/// Longest subnegotiation kept; longer ones are dropped.
const MAX_SB: usize = 512;

/// Where to connect. Built through [`TelnetTarget::new`], which validates.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TelnetTarget {
    host: String,
    port: u16,
}

impl TelnetTarget {
    pub fn new(host: &str, port: u16) -> Result<Self, &'static str> {
        let host = host.trim();
        let ok = !host.is_empty()
            && host.len() <= 253
            && !host.starts_with('-')
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '%'));
        if !ok {
            return Err("host");
        }
        if port == 0 {
            return Err("port");
        }
        Ok(Self {
            host: host.to_owned(),
            port,
        })
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    pub fn port(&self) -> u16 {
        self.port
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Data,
    Iac,
    /// After WILL/WONT/DO/DONT, waiting for the option byte.
    Verb(u8),
    Sb,
    SbIac,
}

/// The Telnet state machine, without any I/O, so it can be tested alone.
pub struct Telnet {
    state: State,
    sb: Vec<u8>,
    /// Options we agreed to perform (WILL sent) and ones the server performs.
    local: [bool; 256],
    remote: [bool; 256],
    size: TermSize,
}

/// Result of feeding received bytes: terminal data and bytes to send back.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Parsed {
    pub data: Vec<u8>,
    pub reply: Vec<u8>,
}

impl Telnet {
    pub fn new(size: TermSize) -> Self {
        Self {
            state: State::Data,
            sb: Vec::new(),
            local: [false; 256],
            remote: [false; 256],
            size,
        }
    }

    fn naws(&self) -> Vec<u8> {
        let mut out = vec![IAC, SB, OPT_NAWS];
        for v in [self.size.cols, self.size.rows] {
            for b in v.to_be_bytes() {
                // A 255 inside a subnegotiation is doubled.
                out.push(b);
                if b == IAC {
                    out.push(IAC);
                }
            }
        }
        out.extend([IAC, SE]);
        out
    }

    fn negotiate(&mut self, verb: u8, opt: u8, reply: &mut Vec<u8>) {
        let i = usize::from(opt);
        let ours = matches!(opt, OPT_NAWS | OPT_TTYPE | OPT_SGA);
        let theirs = matches!(opt, OPT_ECHO | OPT_SGA);
        // Answer only when the state changes, so the two sides never loop.
        match verb {
            DO if ours && !self.local[i] => {
                self.local[i] = true;
                reply.extend([IAC, WILL, opt]);
                if opt == OPT_NAWS {
                    reply.extend(self.naws());
                }
            }
            DO if !ours => reply.extend([IAC, WONT, opt]),
            DONT if self.local[i] => {
                self.local[i] = false;
                reply.extend([IAC, WONT, opt]);
            }
            WILL if theirs && !self.remote[i] => {
                self.remote[i] = true;
                reply.extend([IAC, DO, opt]);
            }
            WILL if !theirs => reply.extend([IAC, DONT, opt]),
            WONT if self.remote[i] => {
                self.remote[i] = false;
                reply.extend([IAC, DONT, opt]);
            }
            _ => {}
        }
    }

    fn subnegotiation(&mut self, reply: &mut Vec<u8>) {
        if self.sb.first() == Some(&OPT_TTYPE)
            && self.sb.get(1) == Some(&TTYPE_SEND)
            && self.local[usize::from(OPT_TTYPE)]
        {
            reply.extend([IAC, SB, OPT_TTYPE, TTYPE_IS]);
            reply.extend(TERMINAL_TYPE);
            reply.extend([IAC, SE]);
        }
        self.sb.clear();
    }

    /// Parses bytes from the server.
    pub fn receive(&mut self, input: &[u8]) -> Parsed {
        let mut out = Parsed::default();
        for &b in input {
            self.state = match (self.state, b) {
                (State::Data, IAC) => State::Iac,
                (State::Data, _) => {
                    out.data.push(b);
                    State::Data
                }
                (State::Iac, IAC) => {
                    out.data.push(IAC);
                    State::Data
                }
                (State::Iac, WILL | WONT | DO | DONT) => State::Verb(b),
                (State::Iac, SB) => {
                    self.sb.clear();
                    State::Sb
                }
                // NOP, GA, and other commands carry nothing for us.
                (State::Iac, _) => State::Data,
                (State::Verb(verb), opt) => {
                    self.negotiate(verb, opt, &mut out.reply);
                    State::Data
                }
                (State::Sb, IAC) => State::SbIac,
                (State::Sb, _) => {
                    if self.sb.len() < MAX_SB {
                        self.sb.push(b);
                    }
                    State::Sb
                }
                (State::SbIac, SE) => {
                    self.subnegotiation(&mut out.reply);
                    State::Data
                }
                (State::SbIac, IAC) => {
                    if self.sb.len() < MAX_SB {
                        self.sb.push(IAC);
                    }
                    State::Sb
                }
                (State::SbIac, _) => State::Sb,
            };
        }
        out
    }

    /// Bytes to send when the window size changes (nothing before NAWS is agreed).
    pub fn resize(&mut self, size: TermSize) -> Vec<u8> {
        self.size = size;
        if self.local[usize::from(OPT_NAWS)] {
            self.naws()
        } else {
            Vec::new()
        }
    }
}

/// Escapes outgoing data: IAC is doubled, and a bare CR (the Enter key)
/// becomes CR LF, the Telnet end of line.
pub fn encode(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 4);
    for (i, &b) in data.iter().enumerate() {
        match b {
            IAC => out.extend([IAC, IAC]),
            b'\r' if data.get(i + 1) != Some(&b'\n') => out.extend(b"\r\n"),
            _ => out.push(b),
        }
    }
    out
}

enum Command {
    Write(Vec<u8>),
    Resize(TermSize),
    Close,
}

struct TelnetTransport {
    commands: mpsc::Sender<Command>,
}

#[async_trait]
impl TerminalTransport for TelnetTransport {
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
        let _ = self.commands.send(Command::Close).await;
        Ok(())
    }
}

#[derive(Debug, thiserror::Error)]
pub enum TelnetError {
    #[error("connect failed: {0}")]
    Connect(String),
    #[error("timed out")]
    Timeout,
}

pub async fn connect(
    target: &TelnetTarget,
    size: TermSize,
) -> Result<TransportHandle, TelnetError> {
    let addr = (target.host.clone(), target.port);
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(addr))
        .await
        .map_err(|_| TelnetError::Timeout)?
        .map_err(|e| TelnetError::Connect(e.to_string()))?;
    let _ = stream.set_nodelay(true);
    let (events_tx, events) = mpsc::channel(64);
    let (commands, commands_rx) = mpsc::channel(64);
    tokio::spawn(run(stream, size, commands_rx, events_tx));
    Ok(TransportHandle {
        transport: Box::new(TelnetTransport { commands }),
        events,
    })
}

async fn run(
    stream: TcpStream,
    size: TermSize,
    mut commands: mpsc::Receiver<Command>,
    events: mpsc::Sender<TransportEvent>,
) {
    let (mut reader, mut writer) = stream.into_split();
    let mut telnet = Telnet::new(size);
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        tokio::select! {
            read = reader.read(&mut buf) => {
                let n = match read {
                    Ok(0) | Err(_) => {
                        let _ = events.send(TransportEvent::Disconnected).await;
                        return;
                    }
                    Ok(n) => n,
                };
                let parsed = telnet.receive(&buf[..n]);
                if !parsed.reply.is_empty() && writer.write_all(&parsed.reply).await.is_err() {
                    let _ = events.send(TransportEvent::Disconnected).await;
                    return;
                }
                // A full event queue makes us wait: that is the backpressure.
                if !parsed.data.is_empty() && events.send(TransportEvent::Data(parsed.data)).await.is_err() {
                    return;
                }
            }
            cmd = commands.recv() => {
                let bytes = match cmd {
                    Some(Command::Write(data)) => encode(&data),
                    Some(Command::Resize(size)) => telnet.resize(size),
                    Some(Command::Close) | None => {
                        let _ = writer.shutdown().await;
                        let _ = events.send(TransportEvent::Exited { code: None }).await;
                        return;
                    }
                };
                if !bytes.is_empty() && writer.write_all(&bytes).await.is_err() {
                    let _ = events.send(TransportEvent::Disconnected).await;
                    return;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    fn size() -> TermSize {
        TermSize::new(80, 24).unwrap()
    }

    #[test]
    fn negotiates_supported_options_once() {
        let mut t = Telnet::new(size());
        let p = t.receive(&[
            IAC, DO, OPT_NAWS, b'h', b'i', IAC, WILL, OPT_ECHO, IAC, DO, 99,
        ]);
        assert_eq!(p.data, b"hi");
        let mut expected = vec![
            IAC, WILL, OPT_NAWS, IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE,
        ];
        expected.extend([IAC, DO, OPT_ECHO, IAC, WONT, 99]);
        assert_eq!(p.reply, expected);
        // Asking again does not loop.
        assert!(t
            .receive(&[IAC, DO, OPT_NAWS, IAC, WILL, OPT_ECHO])
            .reply
            .is_empty());
        assert_eq!(
            t.resize(TermSize::new(255, 50).unwrap()),
            vec![IAC, SB, OPT_NAWS, 0, 255, 255, 0, 50, IAC, SE]
        );
    }

    #[test]
    fn answers_terminal_type_and_unescapes_data() {
        let mut t = Telnet::new(size());
        assert!(t.resize(size()).is_empty());
        t.receive(&[IAC, DO, OPT_TTYPE]);
        let p = t.receive(&[
            IAC, SB, OPT_TTYPE, TTYPE_SEND, IAC, SE, b'a', IAC, IAC, b'b',
        ]);
        let mut expected = vec![IAC, SB, OPT_TTYPE, TTYPE_IS];
        expected.extend(TERMINAL_TYPE);
        expected.extend([IAC, SE]);
        assert_eq!(p.reply, expected);
        assert_eq!(p.data, vec![b'a', IAC, b'b']);
        // Split across reads.
        let mut t = Telnet::new(size());
        assert_eq!(t.receive(&[b'x', IAC]).data, b"x");
        assert_eq!(t.receive(&[WILL]).data, b"");
        assert_eq!(t.receive(&[OPT_SGA, b'y']).reply, vec![IAC, DO, OPT_SGA]);
    }

    #[test]
    fn encodes_input() {
        assert_eq!(encode(b"ls\r"), b"ls\r\n");
        assert_eq!(encode(b"a\r\nb"), b"a\r\nb");
        assert_eq!(encode(&[IAC]), vec![IAC, IAC]);
        assert!(TelnetTarget::new("bad host", 23).is_err());
        assert!(TelnetTarget::new("router.lan", 0).is_err());
    }

    #[tokio::test]
    async fn talks_to_a_server() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            s.write_all(&[IAC, DO, OPT_NAWS]).await.unwrap();
            s.write_all(b"login: ").await.unwrap();
            let mut got = Vec::new();
            let mut buf = [0u8; 64];
            while !got.ends_with(b"root\r\n") {
                let n = s.read(&mut buf).await.unwrap();
                assert!(n > 0);
                got.extend_from_slice(&buf[..n]);
            }
            got
        });
        let target = TelnetTarget::new("127.0.0.1", port).unwrap();
        let mut handle = connect(&target, size()).await.unwrap();
        let mut seen = Vec::new();
        while !seen.ends_with(b"login: ") {
            match handle.events.recv().await.unwrap() {
                TransportEvent::Data(d) => seen.extend(d),
                other => panic!("unexpected {other:?}"),
            }
        }
        handle.transport.write(b"root\r".to_vec()).await.unwrap();
        let got = server.await.unwrap();
        assert!(got.starts_with(&[IAC, WILL, OPT_NAWS, IAC, SB, OPT_NAWS, 0, 80, 0, 24, IAC, SE]));
        assert!(got.ends_with(b"root\r\n"));
        assert_eq!(
            handle.events.recv().await,
            Some(TransportEvent::Disconnected)
        );
    }
}
