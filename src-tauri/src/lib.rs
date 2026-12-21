//! Application entry point shared by the desktop binary and tests.
//!
//! Planned modules (added stage by stage, see docs/ROADMAP.md):
//! `transport` (terminal protocols), `files` (file protocols),
//! `vault` (encrypted store), `session` (session model), `commands` (Tauri commands).

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
