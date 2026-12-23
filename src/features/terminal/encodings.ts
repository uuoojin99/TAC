import { invoke } from "@tauri-apps/api/core";
import { getPane, updatePane } from "../files/bridge";

/** Character sets a remote session can use (same list as Rust `session::codec`). */
export const ENCODINGS = [
  { id: "utf-8", label: "UTF-8" },
  { id: "euc-kr", label: "EUC-KR (CP949)" },
  { id: "shift_jis", label: "Shift_JIS" },
  { id: "gb18030", label: "GB18030" },
  { id: "big5", label: "Big5" },
  { id: "windows-1252", label: "Windows-1252" },
] as const;

export type EncodingId = (typeof ENCODINGS)[number]["id"];

export function encodingLabel(id: string | undefined): string {
  return ENCODINGS.find((e) => e.id === id)?.label ?? "UTF-8";
}

/** Switches a running pane's character set; kept for its next reconnect too. */
export async function setPaneEncoding(paneId: string, id: EncodingId): Promise<void> {
  const pane = getPane(paneId);
  if (pane?.sessionId != null) {
    await invoke("terminal_set_encoding", { sessionId: pane.sessionId, encoding: id });
  }
  updatePane(paneId, { encoding: id === "utf-8" ? undefined : id });
}
