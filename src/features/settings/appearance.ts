import { useSyncExternalStore } from "react";

export type ThemeMode = "light" | "dark";

/** Accent colors, each with a shade for the light and the dark theme. */
export const ACCENTS = {
  blue: { light: "#0284c7", dark: "#38bdf8" },
  teal: { light: "#0d9488", dark: "#2dd4bf" },
  green: { light: "#16a34a", dark: "#4ade80" },
  purple: { light: "#7c3aed", dark: "#a78bfa" },
  orange: { light: "#ea580c", dark: "#fb923c" },
  pink: { light: "#db2777", dark: "#f472b6" },
  slate: { light: "#475569", dark: "#94a3b8" },
} as const;
export type AccentId = keyof typeof ACCENTS;

export interface Appearance {
  mode: ThemeMode;
  accent: AccentId;
}

export const DEFAULT_APPEARANCE: Appearance = { mode: "light", accent: "blue" };
const KEY = "tac.appearance";

function sanitize(v: unknown): Appearance {
  const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  return {
    mode: o.mode === "dark" ? "dark" : "light",
    accent:
      typeof o.accent === "string" && o.accent in ACCENTS
        ? (o.accent as AccentId)
        : DEFAULT_APPEARANCE.accent,
  };
}

function load(): Appearance {
  try {
    return sanitize(JSON.parse(localStorage.getItem(KEY) ?? "null"));
  } catch {
    return DEFAULT_APPEARANCE;
  }
}

let current: Appearance | null = null;
const listeners = new Set<() => void>();

export function getAppearance(): Appearance {
  current ??= load();
  return current;
}

/** Puts the theme on the page: `data-theme` and the accent color. */
export function applyAppearance(a: Appearance = getAppearance()): void {
  const root = document.documentElement;
  root.dataset.theme = a.mode;
  root.style.setProperty("--accent", ACCENTS[a.accent][a.mode]);
}

export function setAppearance(patch: Partial<Appearance>): void {
  current = sanitize({ ...getAppearance(), ...patch });
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Not remembered this time.
  }
  applyAppearance(current);
  listeners.forEach((l) => l());
}

export function toggleTheme(): void {
  setAppearance({ mode: getAppearance().mode === "dark" ? "light" : "dark" });
}

export function useAppearance(): Appearance {
  return useSyncExternalStore((l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  }, getAppearance);
}
