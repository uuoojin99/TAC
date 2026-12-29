import { useSyncExternalStore } from "react";

export type TerminalTheme = "dark" | "light";

export interface TerminalSettings {
  fontFamily: string;
  fontSize: number;
  theme: TerminalTheme;
  /** `#rrggbb` instead of the theme's background; `null` keeps the theme's. */
  background: string | null;
  /** Let server programs copy to the clipboard (OSC 52, write only). */
  serverCopy: boolean;
  /** Copy text as soon as it is selected with the mouse. */
  copyOnSelect: boolean;
}

export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 36;

/** No bundled font: the first installed one wins. */
export const DEFAULT_FONT_FAMILY =
  '"Cascadia Mono", "D2Coding", "Malgun Gothic", Consolas, monospace';

export const DEFAULT_SETTINGS: TerminalSettings = {
  fontFamily: DEFAULT_FONT_FAMILY,
  fontSize: 14,
  theme: "dark",
  background: null,
  serverCopy: true,
  copyOnSelect: true,
};

// Stored in localStorage until the encrypted store arrives (stage 5).
const STORAGE_KEY = "tac.terminal.settings";

/** Keeps only valid fields; anything else falls back to the default. */
export function sanitize(value: unknown): TerminalSettings {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const fontFamily =
    typeof v.fontFamily === "string" && v.fontFamily.trim() !== "" && v.fontFamily.length <= 300
      ? v.fontFamily.trim()
      : DEFAULT_SETTINGS.fontFamily;
  const size = typeof v.fontSize === "number" ? Math.round(v.fontSize) : NaN;
  const fontSize = Number.isFinite(size)
    ? Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size))
    : DEFAULT_SETTINGS.fontSize;
  const theme = v.theme === "light" || v.theme === "dark" ? v.theme : DEFAULT_SETTINGS.theme;
  const background =
    typeof v.background === "string" && /^#[0-9a-fA-F]{6}$/.test(v.background)
      ? v.background.toLowerCase()
      : null;
  const serverCopy = typeof v.serverCopy === "boolean" ? v.serverCopy : DEFAULT_SETTINGS.serverCopy;
  const copyOnSelect =
    typeof v.copyOnSelect === "boolean" ? v.copyOnSelect : DEFAULT_SETTINGS.copyOnSelect;
  return { fontFamily, fontSize, theme, background, serverCopy, copyOnSelect };
}

function load(): TerminalSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitize(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let current: TerminalSettings | null = null;
const listeners = new Set<() => void>();

export function getTerminalSettings(): TerminalSettings {
  current ??= load();
  return current;
}

export function updateTerminalSettings(patch: Partial<TerminalSettings>): void {
  current = sanitize({ ...getTerminalSettings(), ...patch });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // Storage unavailable: the change lasts for this run only.
  }
  listeners.forEach((l) => l());
}

export function resetTerminalSettings(): void {
  updateTerminalSettings(DEFAULT_SETTINGS);
}

/** For tests: forget the cached value so the next read loads from storage. */
export function reloadTerminalSettings(): void {
  current = null;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTerminalSettings(): TerminalSettings {
  return useSyncExternalStore(subscribe, getTerminalSettings);
}
