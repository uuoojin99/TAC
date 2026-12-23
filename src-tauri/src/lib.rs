//! Application entry point shared by the desktop binary and tests.
//!
//! Modules: `transport` (terminal protocols), `session` (running and saved
//! sessions), `vault` (encrypted secrets), `commands` (Tauri commands),
//! `error` (errors sent to the frontend).
//! `files` holds the file protocols behind `FileProvider`.

pub mod commands;
pub mod diag;
pub mod error;
pub mod files;
pub mod session;
pub mod transport;
pub mod vault;

use std::sync::Arc;

use commands::ssh::{self, PromptBroker};
use commands::terminal::{self, ShellRegistry};
use commands::{sessions, vault as vault_cmd};
use session::history::HistoryStore;
use session::snippets::SnippetStore;
use session::store::SessionStore;
use session::SessionManager;
use tauri::Manager;
use vault::{keystore, Vault};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    diag::init();
    tauri::Builder::default()
        .manage(ShellRegistry::default())
        .manage(SessionManager::default())
        .manage(PromptBroker::default())
        .manage(ssh::SshConnections::default())
        .manage(commands::files::FileSessions::default())
        .manage(commands::forward::Forwards::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // Reopens the window where it was, at its last size (or maximized).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            diag::log_to(&dir.join("logs"));
            tracing::info!(version = %app.package_info().version, "TAC started");
            let vault = Arc::new(Vault::open(dir.join("vault.json"), keystore::platform()));
            app.manage(vault.clone());
            app.manage(Arc::new(SessionStore::open(dir.join("sessions.json"))));
            let history = Arc::new(HistoryStore::new(dir.join("history.json"), vault.clone()));
            app.manage(history.clone());
            app.manage(Arc::new(SnippetStore::open(dir.join("snippets.json"))));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::system::platform_info,
            terminal::list_shells,
            terminal::terminal_open,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_ack,
            terminal::terminal_set_encoding,
            terminal::terminal_log_start,
            terminal::terminal_log_stop,
            terminal::terminal_log_folder,
            terminal::terminal_close,
            ssh::ssh_open,
            ssh::ssh_prompt_answer,
            ssh::ssh_prompt_cancel,
            commands::forward::ssh_forward_list,
            commands::forward::ssh_forward_add,
            commands::forward::ssh_forward_remove,
            commands::forward::keys_list,
            commands::forward::keys_generate,
            commands::forward::keys_install,
            commands::system::diag_export,
            commands::system::diag_note,
            commands::history::history_add,
            commands::history::history_search,
            commands::history::history_suggest,
            commands::history::history_remove,
            commands::history::history_clear,
            commands::history::snippets_list,
            commands::history::snippet_save,
            commands::history::snippet_delete,
            commands::files::files_open_sftp,
            commands::files::files_open_ftp,
            commands::files::files_close,
            commands::files::files_list,
            commands::files::files_mkdir,
            commands::files::files_rename,
            commands::files::files_chmod,
            commands::files::files_delete,
            commands::files::files_download,
            commands::files::files_upload,
            commands::files::files_cancel,
            commands::line::telnet_open,
            commands::line::serial_list_ports,
            commands::line::serial_open,
            vault_cmd::vault_status,
            vault_cmd::vault_open_auto,
            vault_cmd::vault_unlock,
            sessions::sessions_list,
            sessions::session_save,
            sessions::session_delete,
            sessions::session_rename_folder,
            sessions::session_set_secret,
            sessions::recent_clear,
            sessions::sessions_import,
            sessions::backup_export,
            sessions::backup_import,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
