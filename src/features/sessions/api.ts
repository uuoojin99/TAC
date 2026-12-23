import { useSyncExternalStore } from "react";
import type { FtpTarget } from "../files/api";
import { invoke } from "@tauri-apps/api/core";
import type { SerialSettings, TelnetTarget } from "../line/api";
import type { SshTarget } from "../ssh/api";

/** Same shape as the Rust `Target`. */
export type SavedTarget =
  | { kind: "local"; shellId: string }
  | ({ kind: "ssh" } & SshTarget)
  | ({ kind: "telnet" } & TelnetTarget)
  | ({ kind: "serial" } & SerialSettings)
  | ({ kind: "ftp" } & FtpTarget);

export interface SavedSession {
  id: string;
  name: string;
  folder: string;
  tags: string[];
  target: SavedTarget;
  lastUsed: number | null;
  /** Commands typed in this session are not kept in the history. */
  noHistory?: boolean;
  /** Terminal background for this session, `#rrggbb`. */
  color?: string;
  /** Server character set when it is not UTF-8. */
  encoding?: string;
  /** Save the output to a file from the moment it connects. */
  logOutput?: boolean;
  /** Whether a password or passphrase is saved; "unknown" while the vault is locked. */
  secret: "saved" | "none" | "unknown";
}

export interface Recent {
  target: SavedTarget;
  at: number;
}

export interface SessionInput {
  id?: string;
  name: string;
  folder: string;
  tags: string[];
  target: SavedTarget;
  noHistory?: boolean;
  color?: string;
  encoding?: string;
  logOutput?: boolean;
}

interface SessionsView {
  sessions: SavedSession[];
  recent: Recent[];
}

let data: SessionsView = { sessions: [], recent: [] };
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export const sessionsApi = {
  async refresh(): Promise<SessionsView> {
    data = await invoke<SessionsView>("sessions_list");
    emit();
    return data;
  },
  async save(session: SessionInput): Promise<SavedSession> {
    const saved = await invoke<SavedSession>("session_save", { session });
    await sessionsApi.refresh();
    return saved;
  },
  async remove(id: string) {
    await invoke<void>("session_delete", { id });
    await sessionsApi.refresh();
  },
  async renameFolder(from: string, to: string) {
    await invoke<number>("session_rename_folder", { from, to });
    await sessionsApi.refresh();
  },
  /** `value` is a secret: the caller must not keep it. Empty removes it. */
  async setSecret(id: string, value: string) {
    await invoke<SavedSession>("session_set_secret", { id, value });
    await sessionsApi.refresh();
  },
  async clearRecent() {
    await invoke<void>("recent_clear");
    await sessionsApi.refresh();
  },
  async import(source: "sshConfig" | "putty"): Promise<number> {
    const added = await invoke<number>("sessions_import", { source });
    await sessionsApi.refresh();
    return added;
  },
  exportBackup: (path: string, password: string, includeSecrets: boolean) =>
    invoke<void>("backup_export", { path, password, includeSecrets }),
  async importBackup(path: string, password: string) {
    const result = await invoke<{ sessions: number; secrets: number }>("backup_import", {
      path,
      password,
    });
    await sessionsApi.refresh();
    return result;
  },
};

export function useSessions(): SessionsView {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => data,
  );
}

/** For tests. */
export function setSessionsForTest(next: SessionsView) {
  data = next;
  emit();
}
