//! Facts about the host the terminal view needs.

use serde::Serialize;

use crate::error::AppError;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    /// Windows build number. xterm.js uses it to match ConPTY's behaviour.
    pub windows_build: Option<u32>,
}

#[tauri::command]
pub async fn platform_info() -> Result<PlatformInfo, AppError> {
    Ok(PlatformInfo {
        windows_build: windows_build(),
    })
}

#[cfg(windows)]
fn windows_build() -> Option<u32> {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    RegKey::predef(HKEY_LOCAL_MACHINE)
        .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        .ok()?
        .get_value::<String, _>("CurrentBuildNumber")
        .ok()?
        .parse()
        .ok()
}

#[cfg(not(windows))]
fn windows_build() -> Option<u32> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn reads_a_plausible_build_number() {
        let build = super::windows_build().expect("build number");
        assert!(build >= 10240, "{build}");
    }
}
