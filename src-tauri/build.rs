/// App commands the frontend may call. Each one gets an `allow-<name>`
/// permission that must be granted in `capabilities/` before it works.
const COMMANDS: &[&str] = &[
    "platform_info",
    "list_shells",
    "terminal_open",
    "terminal_write",
    "terminal_resize",
    "terminal_ack",
    "terminal_close",
    "ssh_open",
    "ssh_prompt_answer",
    "ssh_prompt_cancel",
    "files_open_sftp",
    "files_open_ftp",
    "files_close",
    "files_list",
    "files_mkdir",
    "files_rename",
    "files_chmod",
    "files_delete",
    "files_download",
    "files_upload",
    "files_cancel",
    "telnet_open",
    "serial_list_ports",
    "serial_open",
    "vault_status",
    "vault_create",
    "vault_unlock",
    "vault_unlock_remembered",
    "vault_lock",
    "vault_forget",
    "vault_change_password",
    "vault_set_auto_lock",
    "sessions_list",
    "session_save",
    "session_delete",
    "session_rename_folder",
    "session_set_secret",
    "recent_clear",
    "sessions_import",
    "backup_export",
    "backup_import",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
