import { invoke } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";

export type Step =
  | { kind: "send"; text: string; enter: boolean }
  | { kind: "wait"; ms: number }
  | { kind: "waitFor"; text: string; timeoutMs: number };

export interface Snippet {
  id: string;
  name: string;
  /** A saved session id, or null for every session. */
  session: string | null;
  steps: Step[];
}

export interface HistoryEntry {
  command: string;
  scope: string;
  at: number;
}

export const MAX_WAIT_MS = 10 * 60 * 1000;

let snippets: Snippet[] = [];
let loaded = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export const snippetsApi = {
  async refresh() {
    snippets = await invoke<Snippet[]>("snippets_list");
    loaded = true;
    notify();
  },
  async save(snippet: Omit<Snippet, "id"> & { id?: string }) {
    const saved = await invoke<Snippet>("snippet_save", {
      snippet: { ...snippet, id: snippet.id ?? null },
    });
    snippets = snippets.some((s) => s.id === saved.id)
      ? snippets.map((s) => (s.id === saved.id ? saved : s))
      : [...snippets, saved];
    notify();
    return saved;
  },
  async remove(id: string) {
    await invoke<void>("snippet_delete", { id });
    snippets = snippets.filter((s) => s.id !== id);
    notify();
  },
};

export function useSnippets(): Snippet[] {
  const list = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snippets,
  );
  useEffect(() => {
    if (!loaded) void snippetsApi.refresh().catch(() => {});
  }, []);
  return list;
}

export function setSnippetsForTest(list: Snippet[]) {
  snippets = list;
  loaded = true;
  notify();
}

export const historyApi = {
  add: (scope: string, command: string) => invoke<boolean>("history_add", { scope, command }),
  search: (scope: string | null, query: string, limit = 200) =>
    invoke<HistoryEntry[]>("history_search", { scope, query, limit }),
  suggest: (scope: string, prefix: string) =>
    invoke<string | null>("history_suggest", { scope, prefix }),
  remove: (scope: string, command: string) => invoke<void>("history_remove", { scope, command }),
  clear: (scope: string | null) => invoke<void>("history_clear", { scope }),
};

/** `{{name}}` placeholders in order, each once. */
export function variablesOf(steps: Step[]): string[] {
  const names: string[] = [];
  for (const s of steps) {
    if (s.kind !== "send") continue;
    for (const m of s.text.matchAll(/\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g)) {
      if (!names.includes(m[1]!)) names.push(m[1]!);
    }
  }
  return names;
}

export function fillVariables(text: string, values: Record<string, string>): string {
  return text.replace(/\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g, (all, name: string) =>
    name in values ? values[name]! : all,
  );
}

/** Snippets offered in a session: global ones and the session's own. */
export function snippetsFor(list: Snippet[], sessionId: string | undefined): Snippet[] {
  return list.filter((s) => s.session === null || s.session === sessionId);
}

/** A one-line text of a snippet, for search and suggestions. */
export function snippetText(s: Snippet): string {
  return s.steps
    .filter((x): x is Extract<Step, { kind: "send" }> => x.kind === "send")
    .map((x) => x.text)
    .join(" ; ");
}

/** History settings: on by default. */
const HISTORY_KEY = "tac.history";
export interface HistorySettings {
  record: boolean;
  suggest: boolean;
}
export function loadHistorySettings(): HistorySettings {
  try {
    const raw = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "{}") as Partial<HistorySettings>;
    return { record: raw.record !== false, suggest: raw.suggest !== false };
  } catch {
    return { record: true, suggest: true };
  }
}
let historySettings = loadHistorySettings();
const historyListeners = new Set<() => void>();
export function getHistorySettings() {
  return historySettings;
}
export function setHistorySettings(next: HistorySettings) {
  historySettings = next;
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Kept for this run only.
  }
  historyListeners.forEach((l) => l());
}
export function useHistorySettings(): HistorySettings {
  return useSyncExternalStore(
    (l) => {
      historyListeners.add(l);
      return () => historyListeners.delete(l);
    },
    () => historySettings,
  );
}
