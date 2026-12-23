import { useSyncExternalStore } from "react";
import type { SessionTarget } from "../workspace/model";

/**
 * What the file panel needs to know about a terminal pane: its backend
 * session id (to open SFTP on the same SSH connection), the folder the shell
 * reported with OSC 7, and a way to type into it.
 */
export interface PaneLink {
  kind: SessionTarget["kind"];
  sessionId: number | null;
  cwd: string | null;
  /** `user@host`, for the panel title. */
  label?: string;
  send: ((text: string) => void) | null;
  /** The saved session id, when it came from one (history scope, snippets). */
  savedId?: string;
  /** Connection state, for the light on the tab. */
  state?: LinkState;
  /** Terminal size, for the status bar. */
  cols?: number;
  rows?: number;
  /** Character set the pane uses now; UTF-8 when unset. */
  encoding?: string;
  /** Path of the file the output is saved to, while it is. */
  logging?: string;
}

export type LinkState = "connecting" | "connected" | "disconnected";

const panes = new Map<string, PaneLink>();
const listeners = new Set<() => void>();
const EMPTY: PaneLink = { kind: "local", sessionId: null, cwd: null, send: null };

export function updatePane(paneId: string, patch: Partial<PaneLink>) {
  panes.set(paneId, { ...(panes.get(paneId) ?? EMPTY), ...patch });
  listeners.forEach((l) => l());
}

export function removePane(paneId: string) {
  outputs.delete(paneId);
  if (panes.delete(paneId)) listeners.forEach((l) => l());
}

export function getPane(paneId: string): PaneLink | null {
  return panes.get(paneId) ?? null;
}

/** Terminal output, decoded, for macros waiting on a prompt. */
const outputs = new Map<string, { decoder: TextDecoder; listeners: Set<(text: string) => void> }>();

export function emitOutput(paneId: string, bytes: Uint8Array) {
  const o = outputs.get(paneId);
  if (!o || o.listeners.size === 0) return;
  const text = o.decoder.decode(bytes, { stream: true });
  o.listeners.forEach((l) => l(text));
}

export function onOutput(paneId: string, listener: (text: string) => void): () => void {
  let o = outputs.get(paneId);
  if (!o) {
    o = { decoder: new TextDecoder(), listeners: new Set() };
    outputs.set(paneId, o);
  }
  o.listeners.add(listener);
  return () => {
    o.listeners.delete(listener);
  };
}

let version = 0;
listeners.add(() => version++);

/** Re-renders when any pane changes (the tab bar's status lights). */
export function usePanesVersion(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}

export function usePane(paneId: string | null): PaneLink | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => (paneId ? (panes.get(paneId) ?? null) : null),
  );
}

/** The path in an OSC 7 report (`file://host/path`), or `null`. */
export function parseOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data.trim());
  if (!m) return null;
  try {
    const path = decodeURIComponent(m[1]!);
    return path.includes("\0") ? null : path;
  } catch {
    return null;
  }
}

/** Quotes a path for a POSIX shell. */
export function shellQuote(path: string): string {
  return `'${path.replace(/'/g, `'\\''`)}'`;
}

/** Reports the shell's folder once. The leading space keeps it out of most histories. */
export const REPORT_CWD = ` printf '\\033]7;file://%s%s\\033\\\\' "$HOSTNAME" "$PWD"\r`;

const PROMPT_LINE = `export PROMPT_COMMAND='printf "\\033]7;file://%s%s\\033\\\\" "$HOSTNAME" "$PWD"'\${PROMPT_COMMAND:+";$PROMPT_COMMAND"}`;

/** Turns on folder reporting for this bash session. */
export const OSC7_SESSION = ` ${PROMPT_LINE}\r`;

/** Adds folder reporting to ~/.bashrc once (marked so it is not added twice), and turns it on now. */
export const OSC7_BASHRC =
  ` grep -q tac-osc7 ~/.bashrc 2>/dev/null || cat >> ~/.bashrc <<'TAC_EOF'\r` +
  `${PROMPT_LINE} # tac-osc7\r` +
  `TAC_EOF\r` +
  OSC7_SESSION;

/** For zsh users, shown as text to copy. */
export const OSC7_ZSH = `precmd() { printf '\\e]7;file://%s%s\\e\\\\' "$HOST" "$PWD" }`;
