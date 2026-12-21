//! Detects the local shells that can be opened.
//!
//! The UI only ever sees [`ShellInfo`] (an id and what kind of shell it is).
//! The program path and arguments stay here, so the frontend cannot ask the
//! backend to start an arbitrary executable.

use std::path::{Path, PathBuf};

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ShellKind {
    /// PowerShell 7+ (`pwsh.exe`)
    Pwsh,
    /// Windows PowerShell 5.1 (`powershell.exe`)
    WindowsPowershell,
    Cmd,
    Wsl,
}

/// What the frontend gets: no paths, no arguments.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellInfo {
    pub id: String,
    pub kind: ShellKind,
    /// WSL distribution name, for display.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub distro: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellSpec {
    pub info: ShellInfo,
    pub program: PathBuf,
    pub args: Vec<String>,
}

impl ShellSpec {
    fn new(kind: ShellKind, id: &str, program: PathBuf, args: &[&str]) -> Self {
        Self {
            info: ShellInfo {
                id: id.to_owned(),
                kind,
                distro: None,
            },
            program,
            args: args.iter().map(|a| (*a).to_owned()).collect(),
        }
    }
}

/// All shells available on this PC, in menu order.
pub fn detect_shells() -> Vec<ShellSpec> {
    let system_root = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let system32 = system_root.join("System32");

    let mut shells = Vec::new();

    let program_files = std::env::var_os("ProgramFiles").map(PathBuf::from);
    let pwsh = program_files
        .map(|p| p.join(r"PowerShell\7\pwsh.exe"))
        .filter(|p| p.is_file())
        .or_else(|| find_in_path("pwsh.exe", std::env::var_os("PATH").as_deref()));
    if let Some(pwsh) = pwsh {
        shells.push(ShellSpec::new(ShellKind::Pwsh, "pwsh", pwsh, &["-NoLogo"]));
    }

    let powershell = system32.join(r"WindowsPowerShell\v1.0\powershell.exe");
    if powershell.is_file() {
        shells.push(ShellSpec::new(
            ShellKind::WindowsPowershell,
            "powershell",
            powershell,
            &["-NoLogo"],
        ));
    }

    let cmd = system32.join("cmd.exe");
    if cmd.is_file() {
        shells.push(ShellSpec::new(ShellKind::Cmd, "cmd", cmd, &[]));
    }

    let wsl = system32.join("wsl.exe");
    if wsl.is_file() {
        shells.extend(wsl_specs(&wsl, wsl_distributions()));
    }

    shells
}

/// Builds one entry per WSL distribution. Docker Desktop's internal
/// distributions are not shells a user wants, so they are skipped.
pub fn wsl_specs(wsl_exe: &Path, distros: Vec<String>) -> Vec<ShellSpec> {
    let mut seen = std::collections::HashSet::new();
    distros
        .into_iter()
        .map(|d| d.trim().to_owned())
        .filter(|d| !d.is_empty() && !d.starts_with("docker-desktop"))
        .filter(|d| seen.insert(d.to_lowercase()))
        .map(|distro| ShellSpec {
            info: ShellInfo {
                id: format!("wsl:{distro}"),
                kind: ShellKind::Wsl,
                distro: Some(distro.clone()),
            },
            program: wsl_exe.to_path_buf(),
            args: vec!["-d".into(), distro, "--cd".into(), "~".into()],
        })
        .collect()
}

/// Installed WSL distributions, from the per-user registry.
#[cfg(windows)]
fn wsl_distributions() -> Vec<String> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let Ok(lxss) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Lxss")
    else {
        return Vec::new();
    };
    lxss.enum_keys()
        .filter_map(Result::ok)
        .filter_map(|guid| lxss.open_subkey(guid).ok())
        .filter_map(|key| key.get_value::<String, _>("DistributionName").ok())
        .collect()
}

#[cfg(not(windows))]
fn wsl_distributions() -> Vec<String> {
    Vec::new()
}

fn find_in_path(exe: &str, path_var: Option<&std::ffi::OsStr>) -> Option<PathBuf> {
    std::env::split_paths(path_var?)
        .map(|dir| dir.join(exe))
        .find(|p| p.is_file())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wsl_specs_skip_docker_blanks_and_duplicates() {
        let specs = wsl_specs(
            Path::new(r"C:\Windows\System32\wsl.exe"),
            vec![
                "Ubuntu".into(),
                "docker-desktop".into(),
                "docker-desktop-data".into(),
                " ".into(),
                "ubuntu".into(),
                "Debian".into(),
            ],
        );
        let ids: Vec<_> = specs.iter().map(|s| s.info.id.as_str()).collect();
        assert_eq!(ids, ["wsl:Ubuntu", "wsl:Debian"]);
        assert_eq!(specs[0].args, ["-d", "Ubuntu", "--cd", "~"]);
        assert_eq!(specs[0].info.distro.as_deref(), Some("Ubuntu"));
    }

    #[test]
    fn shell_info_serializes_without_paths() {
        let spec = ShellSpec::new(
            ShellKind::WindowsPowershell,
            "powershell",
            PathBuf::from(r"C:\secret\powershell.exe"),
            &[],
        );
        let json = serde_json::to_string(&spec.info).unwrap();
        assert_eq!(json, r#"{"id":"powershell","kind":"windows-powershell"}"#);
    }

    #[test]
    fn find_in_path_finds_file() {
        let dir = std::env::temp_dir().join(format!("tac-path-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("fake-shell.exe");
        std::fs::write(&exe, b"").unwrap();
        let path = std::env::join_paths([Path::new(r"C:\does-not-exist"), &dir]).unwrap();
        assert_eq!(find_in_path("fake-shell.exe", Some(&path)), Some(exe));
        assert_eq!(find_in_path("missing.exe", Some(&path)), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn detects_builtin_windows_shells() {
        let ids: Vec<_> = detect_shells().into_iter().map(|s| s.info.id).collect();
        assert!(ids.contains(&"powershell".to_owned()), "{ids:?}");
        assert!(ids.contains(&"cmd".to_owned()), "{ids:?}");
    }
}
