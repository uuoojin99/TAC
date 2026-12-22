import { useSyncExternalStore } from "react";
import { getPane } from "../files/bridge";

/**
 * Typing into several panes at once. While it is on, the window shows a
 * banner with the target list and the target panes are outlined.
 */
let targets: string[] | null = null;
const listeners = new Set<() => void>();

export function setBroadcast(next: string[] | null) {
  targets = next && next.length > 1 ? [...new Set(next)] : null;
  listeners.forEach((l) => l());
}

export function getBroadcast(): string[] | null {
  return targets;
}

export function useBroadcast(): string[] | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => targets,
  );
}

/** Sends what was typed in `from` to the other target panes. */
export function forwardInput(from: string, text: string) {
  if (!targets?.includes(from)) return;
  for (const id of targets) {
    if (id !== from) getPane(id)?.send?.(text);
  }
}

/** Drops panes that closed; turns broadcast off when fewer than two remain. */
export function pruneBroadcast(alive: string[]) {
  if (!targets) return;
  const next = targets.filter((id) => alive.includes(id));
  if (next.length !== targets.length) setBroadcast(next);
}
