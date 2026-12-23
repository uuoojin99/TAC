import { Channel, invoke } from "@tauri-apps/api/core";

export type ShellKind = "pwsh" | "windows-powershell" | "cmd" | "wsl";

export interface ShellInfo {
  id: string;
  kind: ShellKind;
  distro?: string;
}

export type SessionEvent =
  | { type: "connected" }
  | { type: "exited"; code: number | null }
  | { type: "error"; detail: string }
  | { type: "disconnected" };

export type ErrorCode =
  | "invalid_input"
  | "shell_not_found"
  | "session_not_found"
  | "too_many_sessions"
  | "spawn_failed"
  | "closed"
  | "io"
  | "connect_failed"
  | "connect_timeout"
  | "host_key_changed"
  | "host_key_rejected"
  | "known_hosts_failed"
  | "auth_failed"
  | "key_failed"
  | "cancelled"
  | "protocol_error"
  | "not_found"
  | "vault_missing"
  | "vault_exists"
  | "vault_locked"
  | "wrong_password"
  | "weak_password"
  | "vault_corrupt"
  | "store_failed"
  | "log_failed"
  | "import_failed"
  | "serial_failed"
  | "file_not_found"
  | "file_permission"
  | "file_exists"
  | "file_unsupported"
  | "file_failed"
  | "tls_failed"
  | "no_agent"
  | "jump_failed"
  | "forward_failed"
  | "key_exists";

export interface AppError {
  code: ErrorCode;
  detail?: string;
}

export function isAppError(e: unknown): e is AppError {
  return typeof e === "object" && e !== null && typeof (e as AppError).code === "string";
}

export interface PlatformInfo {
  windowsBuild: number | null;
}

/** Raw output may arrive as an ArrayBuffer or, for small messages, an array. */
export type RawOutput = ArrayBuffer | Uint8Array | number[];

export function toBytes(data: RawOutput): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return Uint8Array.from(data);
}

export const terminalApi = {
  listShells: () => invoke<ShellInfo[]>("list_shells"),
  platformInfo: () => invoke<PlatformInfo>("platform_info"),

  open(
    shellId: string,
    cols: number,
    rows: number,
    onData: (bytes: Uint8Array) => void,
    onEvent: (event: SessionEvent) => void,
  ): Promise<number> {
    const data = new Channel<RawOutput>((m) => onData(toBytes(m)));
    const events = new Channel<SessionEvent>(onEvent);
    return invoke<number>("terminal_open", { shellId, cols, rows, onData: data, onEvent: events });
  },

  write: (sessionId: number, data: Uint8Array) =>
    invoke<void>("terminal_write", { sessionId, data: Array.from(data) }),
  resize: (sessionId: number, cols: number, rows: number) =>
    invoke<void>("terminal_resize", { sessionId, cols, rows }),
  ack: (sessionId: number, bytes: number) => invoke<void>("terminal_ack", { sessionId, bytes }),
  close: (sessionId: number) => invoke<void>("terminal_close", { sessionId }),
};
