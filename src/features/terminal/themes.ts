import type { ITheme } from "@xterm/xterm";
import type { TerminalTheme } from "./settings";

export const THEMES: Record<TerminalTheme, ITheme> = {
  dark: {
    background: "#0f172a",
    foreground: "#e2e8f0",
    cursor: "#38bdf8",
    cursorAccent: "#0f172a",
    selectionBackground: "#334155",
    black: "#1e293b",
    red: "#f87171",
    green: "#4ade80",
    yellow: "#facc15",
    blue: "#60a5fa",
    magenta: "#c084fc",
    cyan: "#22d3ee",
    white: "#e2e8f0",
    brightBlack: "#64748b",
    brightRed: "#fca5a5",
    brightGreen: "#86efac",
    brightYellow: "#fde047",
    brightBlue: "#93c5fd",
    brightMagenta: "#d8b4fe",
    brightCyan: "#67e8f9",
    brightWhite: "#f8fafc",
  },
  light: {
    background: "#ffffff",
    foreground: "#1e293b",
    cursor: "#0369a1",
    cursorAccent: "#ffffff",
    selectionBackground: "#bfdbfe",
    black: "#1e293b",
    red: "#b91c1c",
    green: "#15803d",
    yellow: "#a16207",
    blue: "#1d4ed8",
    magenta: "#7e22ce",
    cyan: "#0e7490",
    white: "#cbd5e1",
    brightBlack: "#475569",
    brightRed: "#dc2626",
    brightGreen: "#16a34a",
    brightYellow: "#ca8a04",
    brightBlue: "#2563eb",
    brightMagenta: "#9333ea",
    brightCyan: "#0891b2",
    brightWhite: "#0f172a",
  },
};

/** Background colors offered in the pickers. */
export const BACKGROUNDS = [
  "#0f172a",
  "#000000",
  "#1e1e1e",
  "#0b2a1f",
  "#2a0f16",
  "#1f1635",
  "#ffffff",
  "#fdf6e3",
] as const;

export const isHexColor = (c: unknown): c is string =>
  typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c);

/** Relative brightness of `#rrggbb`, 0 (black) to 1 (white). */
export function brightness(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/**
 * The terminal colors for `theme`, on `background` if one is chosen. The
 * text colors follow the background (light text on dark, dark on light),
 * so a picked color never makes the text unreadable.
 */
export function themeFor(theme: TerminalTheme, background?: string | null): ITheme {
  if (!isHexColor(background)) return THEMES[theme];
  const base = THEMES[brightness(background) > 0.55 ? "light" : "dark"];
  return { ...base, background, cursorAccent: background };
}
