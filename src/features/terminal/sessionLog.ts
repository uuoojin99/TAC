import { invoke } from "@tauri-apps/api/core";
import { getPane, updatePane } from "../files/bridge";

const two = (n: number) => String(n).padStart(2, "0");

/** File name for a log: the session's name and the local start time. */
export function logName(label: string, now = new Date()): string {
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`;
  const time = `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  return `${label}_${date}-${time}`;
}

/**
 * Starts saving a pane's output to `Documents\TAC\logs`. The pane keeps the
 * file path while it logs, and logs again after reconnecting.
 */
export async function startLog(paneId: string, label: string): Promise<void> {
  const sessionId = getPane(paneId)?.sessionId;
  if (sessionId == null) return;
  const path = await invoke<string>("terminal_log_start", { sessionId, name: logName(label) });
  updatePane(paneId, { logging: path });
}

export async function stopLog(paneId: string): Promise<void> {
  const sessionId = getPane(paneId)?.sessionId;
  updatePane(paneId, { logging: undefined });
  if (sessionId != null) await invoke("terminal_log_stop", { sessionId });
}

export const openLogFolder = () => invoke<void>("terminal_log_folder");
