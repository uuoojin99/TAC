//! Importing sessions from OpenSSH `~/.ssh/config` and PuTTY saved sessions.
//! Only connection details are read; nothing secret is imported.

use std::path::{Path, PathBuf};

use super::store::{SessionInput, Target};
use crate::commands::ssh::AuthInput;

pub const SSH_CONFIG_FOLDER: &str = "OpenSSH";
pub const PUTTY_FOLDER: &str = "PuTTY";
const MAX_CONFIG_BYTES: usize = 1024 * 1024;

fn home() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn default_user() -> String {
    std::env::var("USERNAME")
        .or_else(|_| std::env::var("USER"))
        .unwrap_or_else(|_| "root".into())
}

fn unquote(s: &str) -> &str {
    s.strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(s)
}

fn expand_home(path: &str, home: Option<&Path>) -> Option<String> {
    let path = unquote(path);
    let expanded = match (
        path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")),
        home,
    ) {
        (Some(rest), Some(h)) => rest
            .split(['/', '\\'])
            .filter(|p| !p.is_empty())
            .fold(h.to_path_buf(), |p, s| p.join(s)),
        (Some(_), None) => return None,
        (None, _) => PathBuf::from(path),
    };
    // Tokens like %d or ${VAR} are not expanded; such entries are skipped.
    let s = expanded.to_string_lossy().into_owned();
    (expanded.is_absolute() && !s.contains('%') && !s.contains("${")).then_some(s)
}

#[derive(Default, Clone)]
struct HostBlock {
    names: Vec<String>,
    host_name: Option<String>,
    user: Option<String>,
    port: Option<u16>,
    identity: Option<String>,
}

/// Parses OpenSSH client config text. Wildcard hosts are not sessions, but
/// `Host *` values fill in what a host leaves out. `Match` blocks and
/// `Include` are skipped.
pub fn parse_ssh_config(text: &str, home: Option<&Path>) -> Vec<SessionInput> {
    let mut blocks: Vec<HostBlock> = Vec::new();
    let mut defaults = HostBlock::default();
    // None: outside any block or in a Match block.
    let mut current: Option<usize> = None;
    let mut in_star = false;
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let (key, value) = match line.split_once(|c: char| c.is_whitespace() || c == '=') {
            Some((k, v)) => (
                k.to_ascii_lowercase(),
                v.trim_start_matches(|c: char| c.is_whitespace() || c == '=')
                    .trim(),
            ),
            None => continue,
        };
        match key.as_str() {
            "host" => {
                let patterns: Vec<&str> = value.split_whitespace().map(unquote).collect();
                in_star = patterns == ["*"];
                let names: Vec<String> = patterns
                    .iter()
                    .filter(|p| !p.contains(['*', '?', '!']))
                    .map(|p| (*p).to_owned())
                    .collect();
                if names.is_empty() {
                    current = None;
                } else {
                    blocks.push(HostBlock {
                        names,
                        ..Default::default()
                    });
                    current = Some(blocks.len() - 1);
                }
            }
            "match" => {
                current = None;
                in_star = false;
            }
            _ => {
                let target = match current {
                    Some(i) => &mut blocks[i],
                    None if in_star => &mut defaults,
                    None => continue,
                };
                // First value wins, as in OpenSSH.
                match key.as_str() {
                    "hostname" if target.host_name.is_none() => {
                        target.host_name = Some(unquote(value).to_owned())
                    }
                    "user" if target.user.is_none() => {
                        target.user = Some(unquote(value).to_owned())
                    }
                    "port" if target.port.is_none() => target.port = value.parse().ok(),
                    "identityfile" if target.identity.is_none() => {
                        target.identity = expand_home(value, home)
                    }
                    _ => {}
                }
            }
        }
    }

    let user = default_user();
    let mut out = Vec::new();
    for b in blocks {
        let identity = b.identity.or_else(|| defaults.identity.clone());
        for name in &b.names {
            let host = b.host_name.clone().unwrap_or_else(|| name.clone());
            if host.contains('%') {
                continue;
            }
            out.push(SessionInput {
                id: None,
                name: name.clone(),
                folder: SSH_CONFIG_FOLDER.into(),
                tags: Vec::new(),
                no_history: false,
                color: None,
                encoding: None,
                log_output: false,
                target: Target::Ssh {
                    host,
                    port: b.port.or(defaults.port).unwrap_or(22),
                    user: b
                        .user
                        .clone()
                        .or_else(|| defaults.user.clone())
                        .unwrap_or_else(|| user.clone()),
                    auth: match &identity {
                        Some(path) => AuthInput::Key { path: path.clone() },
                        None => AuthInput::Password,
                    },
                    options: Default::default(),
                },
            });
        }
    }
    out
}

/// Reads `~/.ssh/config`. A missing file means nothing to import.
pub fn read_ssh_config() -> Result<Vec<SessionInput>, String> {
    let home = home().ok_or("no home folder")?;
    let path = home.join(".ssh").join("config");
    let bytes = match std::fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    if bytes.len() > MAX_CONFIG_BYTES {
        return Err("config file too large".into());
    }
    Ok(parse_ssh_config(
        &String::from_utf8_lossy(&bytes),
        Some(&home),
    ))
}

/// PuTTY stores session names percent-encoded.
pub fn putty_name(encoded: &str) -> String {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && bytes[i + 1].is_ascii_hexdigit()
            && bytes[i + 2].is_ascii_hexdigit()
        {
            if let Ok(b) = u8::from_str_radix(&encoded[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// One PuTTY session's values, as read from the registry.
pub struct PuttyValues {
    pub name: String,
    pub protocol: String,
    pub host: String,
    pub port: u32,
    pub user: String,
    pub key_file: String,
}

pub fn putty_session(v: &PuttyValues) -> Option<SessionInput> {
    if v.protocol != "ssh" || v.host.is_empty() {
        return None;
    }
    // "user@host" in HostName overrides UserName, as in PuTTY.
    let (user, host) = match v.host.rsplit_once('@') {
        Some((u, h)) => (u.to_owned(), h.to_owned()),
        None => (v.user.clone(), v.host.clone()),
    };
    let user = if user.is_empty() {
        default_user()
    } else {
        user
    };
    let port = u16::try_from(v.port).ok().filter(|p| *p != 0).unwrap_or(22);
    let auth = if v.key_file.is_empty() {
        AuthInput::Password
    } else {
        AuthInput::Key {
            path: v.key_file.clone(),
        }
    };
    Some(SessionInput {
        id: None,
        name: v.name.clone(),
        folder: PUTTY_FOLDER.into(),
        tags: Vec::new(),
        no_history: false,
        color: None,
        encoding: None,
        log_output: false,
        target: Target::Ssh {
            host,
            port,
            user,
            auth,
            options: Default::default(),
        },
    })
}

#[cfg(windows)]
pub fn read_putty() -> Result<Vec<SessionInput>, String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let root = match RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\SimonTatham\PuTTY\Sessions")
    {
        Ok(k) => k,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut out = Vec::new();
    for key in root.enum_keys().flatten().take(super::store::MAX_SESSIONS) {
        let Ok(sub) = root.open_subkey(&key) else {
            continue;
        };
        let text = |name: &str| sub.get_value::<String, _>(name).unwrap_or_default();
        let values = PuttyValues {
            name: putty_name(&key),
            protocol: text("Protocol"),
            host: text("HostName"),
            port: sub.get_value::<u32, _>("PortNumber").unwrap_or(22),
            user: text("UserName"),
            key_file: text("PublicKeyFile"),
        };
        out.extend(putty_session(&values));
    }
    Ok(out)
}

#[cfg(not(windows))]
pub fn read_putty() -> Result<Vec<SessionInput>, String> {
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ssh_parts(s: &SessionInput) -> (String, u16, String, AuthInput) {
        match &s.target {
            Target::Ssh {
                host,
                port,
                user,
                auth,
                ..
            } => (host.clone(), *port, user.clone(), auth.clone()),
            _ => panic!("not ssh"),
        }
    }

    #[test]
    fn parses_ssh_config() {
        let home = if cfg!(windows) {
            PathBuf::from(r"C:\Users\me")
        } else {
            PathBuf::from("/home/me")
        };
        let text = r#"
# comment
Host *
    User fallback
    ServerAliveInterval 30

Host web web-alias
    HostName 10.0.0.5
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host db
    User=admin
    port 22
    User ignored

Host *.internal !bastion
    User x

Match host foo
    User matched
Host jump
    HostName %h.example
"#;
        let sessions = parse_ssh_config(text, Some(&home));
        let names: Vec<_> = sessions.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["web", "web-alias", "db"]);
        let (host, port, user, auth) = ssh_parts(&sessions[0]);
        assert_eq!(
            (host.as_str(), port, user.as_str()),
            ("10.0.0.5", 2222, "fallback")
        );
        let key = home
            .join(".ssh")
            .join("id_ed25519")
            .to_string_lossy()
            .into_owned();
        assert_eq!(auth, AuthInput::Key { path: key });
        let (host, port, user, auth) = ssh_parts(&sessions[2]);
        assert_eq!(
            (host.as_str(), port, user.as_str(), auth),
            ("db", 22, "admin", AuthInput::Password)
        );
        assert!(sessions.iter().all(|s| s.folder == SSH_CONFIG_FOLDER));
    }

    #[test]
    fn decodes_putty_sessions() {
        assert_eq!(putty_name("My%20Server%2Fprod"), "My Server/prod");
        assert_eq!(putty_name("100%"), "100%");
        let v = PuttyValues {
            name: "lab".into(),
            protocol: "ssh".into(),
            host: "pi@192.168.0.9".into(),
            port: 2200,
            user: "ignored".into(),
            key_file: String::new(),
        };
        let s = putty_session(&v).unwrap();
        assert_eq!(
            ssh_parts(&s),
            ("192.168.0.9".into(), 2200, "pi".into(), AuthInput::Password)
        );
        let telnet = PuttyValues {
            protocol: "telnet".into(),
            ..v
        };
        assert!(putty_session(&telnet).is_none());
    }
}
