//! Port forwarding over an SSH connection: local (-L), remote (-R) and
//! dynamic SOCKS (-D).

use std::net::SocketAddr;

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::ssh::{SshConnection, SshError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ForwardKind {
    /// Listens here, connects from the server.
    Local,
    /// Listens on the server, connects from here.
    Remote,
    /// A SOCKS proxy here; the server makes the connections.
    Dynamic,
}

/// One forward. For local and dynamic, `bind` is on this PC; for remote it
/// is on the server. `host:port` is where connections go (not for dynamic).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwardSpec {
    pub kind: ForwardKind,
    #[serde(default = "loopback")]
    pub bind_host: String,
    pub bind_port: u16,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
}

fn loopback() -> String {
    "127.0.0.1".into()
}

pub const MAX_FORWARDS: usize = 20;

/// A host name or IP literal; nothing that could look like an option.
pub fn host_ok(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 253
        && !host.starts_with('-')
        && host
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'))
}

impl ForwardSpec {
    pub fn validate(&self) -> Result<(), &'static str> {
        if !host_ok(&self.bind_host) {
            return Err("bindHost");
        }
        if self.bind_port == 0 {
            return Err("bindPort");
        }
        if self.kind != ForwardKind::Dynamic && (!host_ok(&self.host) || self.port == 0) {
            return Err("destination");
        }
        Ok(())
    }
}

/// Accepts local connections and sends each through the server.
pub async fn bind_local(spec: &ForwardSpec) -> Result<TcpListener, std::io::Error> {
    TcpListener::bind((spec.bind_host.as_str(), spec.bind_port)).await
}

/// Serves a local or dynamic forward until the task is aborted.
pub async fn serve(listener: TcpListener, conn: SshConnection, spec: ForwardSpec) {
    loop {
        let Ok((client, from)) = listener.accept().await else {
            continue;
        };
        if conn.is_closed() {
            return;
        }
        let conn = conn.clone();
        let spec = spec.clone();
        tokio::spawn(async move {
            let result = match spec.kind {
                ForwardKind::Local => relay(client, &conn, &spec.host, spec.port, from).await,
                _ => socks(client, &conn, from).await,
            };
            if let Err(e) = result {
                tracing::debug!(error = %e, "forwarded connection ended");
            }
        });
    }
}

#[derive(Debug, thiserror::Error)]
enum RelayError {
    #[error("ssh: {0}")]
    Ssh(#[from] SshError),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("socks: {0}")]
    Socks(&'static str),
}

async fn relay(
    mut client: TcpStream,
    conn: &SshConnection,
    host: &str,
    port: u16,
    from: SocketAddr,
) -> Result<(), RelayError> {
    let mut remote = conn.direct_tcpip(host, port, from).await?;
    tokio::io::copy_bidirectional(&mut client, &mut remote).await?;
    Ok(())
}

/// A minimal SOCKS server: SOCKS5 without authentication and SOCKS4/4a,
/// CONNECT only.
async fn socks(
    mut client: TcpStream,
    conn: &SshConnection,
    from: SocketAddr,
) -> Result<(), RelayError> {
    let version = client.read_u8().await?;
    let (host, port) = match version {
        5 => socks5_request(&mut client).await?,
        4 => socks4_request(&mut client).await?,
        _ => return Err(RelayError::Socks("version")),
    };
    let remote = conn.direct_tcpip(&host, port, from).await;
    let ok = remote.is_ok();
    if version == 5 {
        // Reply: success or general failure, bound address 0.0.0.0:0.
        let code = if ok { 0 } else { 1 };
        client.write_all(&[5, code, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
    } else {
        let code = if ok { 90 } else { 91 };
        client.write_all(&[0, code, 0, 0, 0, 0, 0, 0]).await?;
    }
    let mut remote = remote?;
    tokio::io::copy_bidirectional(&mut client, &mut remote).await?;
    Ok(())
}

async fn socks5_request(client: &mut TcpStream) -> Result<(String, u16), RelayError> {
    let methods = client.read_u8().await?;
    let mut list = vec![0; usize::from(methods)];
    client.read_exact(&mut list).await?;
    if !list.contains(&0) {
        client.write_all(&[5, 0xff]).await?;
        return Err(RelayError::Socks("needs authentication"));
    }
    client.write_all(&[5, 0]).await?;
    let mut head = [0; 4];
    client.read_exact(&mut head).await?;
    if head[0] != 5 || head[1] != 1 {
        // Only CONNECT.
        client.write_all(&[5, 7, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        return Err(RelayError::Socks("command"));
    }
    let host = match head[3] {
        1 => {
            let mut a = [0; 4];
            client.read_exact(&mut a).await?;
            std::net::Ipv4Addr::from(a).to_string()
        }
        3 => {
            let len = client.read_u8().await?;
            let mut name = vec![0; usize::from(len)];
            client.read_exact(&mut name).await?;
            String::from_utf8(name).map_err(|_| RelayError::Socks("name"))?
        }
        4 => {
            let mut a = [0; 16];
            client.read_exact(&mut a).await?;
            std::net::Ipv6Addr::from(a).to_string()
        }
        _ => return Err(RelayError::Socks("address type")),
    };
    let port = client.read_u16().await?;
    if !host_ok(&host) {
        return Err(RelayError::Socks("name"));
    }
    Ok((host, port))
}

async fn socks4_request(client: &mut TcpStream) -> Result<(String, u16), RelayError> {
    let command = client.read_u8().await?;
    let port = client.read_u16().await?;
    let mut ip = [0; 4];
    client.read_exact(&mut ip).await?;
    read_cstring(client).await?; // user id, ignored
    if command != 1 {
        return Err(RelayError::Socks("command"));
    }
    // 0.0.0.x means SOCKS4a: a host name follows.
    let host = if ip[0] == 0 && ip[1] == 0 && ip[2] == 0 && ip[3] != 0 {
        read_cstring(client).await?
    } else {
        std::net::Ipv4Addr::from(ip).to_string()
    };
    if !host_ok(&host) {
        return Err(RelayError::Socks("name"));
    }
    Ok((host, port))
}

async fn read_cstring(client: &mut TcpStream) -> Result<String, RelayError> {
    let mut out = Vec::new();
    loop {
        let b = client.read_u8().await?;
        if b == 0 {
            break;
        }
        if out.len() >= 255 {
            return Err(RelayError::Socks("too long"));
        }
        out.push(b);
    }
    String::from_utf8(out).map_err(|_| RelayError::Socks("name"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_specs() {
        let mut spec = ForwardSpec {
            kind: ForwardKind::Local,
            bind_host: "127.0.0.1".into(),
            bind_port: 8080,
            host: "db.internal".into(),
            port: 5432,
        };
        assert!(spec.validate().is_ok());
        spec.host = "-oProxyCommand".into();
        assert_eq!(spec.validate(), Err("destination"));
        spec.kind = ForwardKind::Dynamic;
        assert!(spec.validate().is_ok());
        spec.bind_port = 0;
        assert_eq!(spec.validate(), Err("bindPort"));
        let parsed: ForwardSpec = serde_json::from_str(
            r#"{"kind":"remote","bindPort":9000,"host":"localhost","port":3000}"#,
        )
        .unwrap();
        assert_eq!(parsed.bind_host, "127.0.0.1");
    }

    #[tokio::test]
    async fn parses_socks_requests() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let client = tokio::spawn(async move {
            let mut s = TcpStream::connect(addr).await.unwrap();
            // SOCKS5, one method (none), CONNECT example.com:443
            s.write_all(&[5, 1, 0]).await.unwrap();
            let mut reply = [0; 2];
            s.read_exact(&mut reply).await.unwrap();
            assert_eq!(reply, [5, 0]);
            let mut req = vec![5, 1, 0, 3, 11];
            req.extend_from_slice(b"example.com");
            req.extend_from_slice(&443u16.to_be_bytes());
            s.write_all(&req).await.unwrap();
            let mut s4 = TcpStream::connect(addr).await.unwrap();
            // SOCKS4a CONNECT db:5432
            let mut req = vec![4, 1];
            req.extend_from_slice(&5432u16.to_be_bytes());
            req.extend_from_slice(&[0, 0, 0, 1, b'u', 0]);
            req.extend_from_slice(b"db\0");
            s4.write_all(&req).await.unwrap();
            (s, s4)
        });
        let (mut a, _) = listener.accept().await.unwrap();
        assert_eq!(a.read_u8().await.unwrap(), 5);
        assert_eq!(
            socks5_request(&mut a).await.unwrap(),
            ("example.com".to_owned(), 443)
        );
        let (mut b, _) = listener.accept().await.unwrap();
        assert_eq!(b.read_u8().await.unwrap(), 4);
        assert_eq!(
            socks4_request(&mut b).await.unwrap(),
            ("db".to_owned(), 5432)
        );
        let _ = client.await.unwrap();
    }
}
