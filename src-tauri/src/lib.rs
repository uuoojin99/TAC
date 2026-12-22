//! Application entry point shared by the desktop binary and tests.
//!
//! Modules: `transport` (terminal protocols), `session` (running sessions),
//! `commands` (Tauri commands), `error` (errors sent to the frontend).
//! `transport::ssh` and `commands::ssh` handle SSH.
//! Still to come (see docs/ROADMAP.md): `files` (file protocols), `vault`.

pub mod commands;
pub mod error;
pub mod session;
pub mod transport;

use commands::ssh::{self, PromptBroker};
use commands::terminal::{self, ShellRegistry};
use session::SessionManager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(ShellRegistry::default())
        .manage(SessionManager::default())
        .manage(PromptBroker::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            commands::system::platform_info,
            terminal::list_shells,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_ack,
            terminal::terminal_close,
            ssh::ssh_open,
            ssh::ssh_prompt_answer,
            ssh::ssh_prompt_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
