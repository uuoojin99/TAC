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
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
