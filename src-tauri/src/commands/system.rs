//! Facts about the host the terminal view needs.

use serde::Serialize;

use tauri::AppHandle;

use crate::error::{AppError, ErrorCode};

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

/// Writes the diagnostic log (secrets masked) to `path`, chosen by the user.
/// `settings` is a short summary of non-secret settings from the view.
#[tauri::command]
pub async fn diag_export(app: AppHandle, path: String, settings: String) -> Result<(), AppError> {
    let target = std::path::PathBuf::from(&path);
    if !target.is_absolute() || path.len() > 1024 || settings.len() > 4096 {
        return Err(AppError::with_detail(ErrorCode::InvalidInput, "path"));
    }
    let version = app.package_info().version.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let text = crate::diag::report(&version, &settings);
        std::fs::write(&target, text)
    })
    .await
    .map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))?
    .map_err(|e| AppError::with_detail(ErrorCode::Io, e.to_string()))?;
    tracing::info!("diagnostic log exported");
    Ok(())
}

/// An unexpected error in the view, for the log.
#[tauri::command]
pub async fn diag_note(level: String, message: String) -> Result<(), AppError> {
    crate::diag::note_from_view(&level, &crate::diag::mask(&message));
    Ok(())
}

#[cfg(windows)]
pub fn windows_build() -> Option<u32> {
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
pub fn windows_build() -> Option<u32> {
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
