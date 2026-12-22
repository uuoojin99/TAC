import { useSyncExternalStore } from "react";

/**
 * Configurable shortcuts. A chord is written "Ctrl+Alt+Shift+Key" with the
 * modifiers in that order and the key taken from `KeyboardEvent.code`, so
 * it works the same with the Korean IME on.
 */
export const COMMANDS = [
  "newTab",
  "closePane",
  "duplicateTab",
  "renameTab",
  "nextTab",
  "prevTab",
  "splitRight",
  "splitDown",
  "focusLeft",
  "focusRight",
  "focusUp",
  "focusDown",
  "resizeLeft",
  "resizeRight",
  "resizeUp",
  "resizeDown",
  "copy",
  "paste",
  "search",
  "snippets",
  "history",
  "broadcast",
  "forwards",
  "sshKeys",
] as const;

export type Command = (typeof COMMANDS)[number];
export type Bindings = Record<Command, string | null>;

/** Windows Terminal style defaults. */
export const DEFAULT_BINDINGS: Bindings = {
  newTab: "Ctrl+Shift+T",
  closePane: "Ctrl+Shift+W",
  duplicateTab: "Ctrl+Shift+D",
  renameTab: null,
  nextTab: "Ctrl+Tab",
  prevTab: "Ctrl+Shift+Tab",
  splitRight: "Alt+Shift+=",
  splitDown: "Alt+Shift+-",
  focusLeft: "Alt+Left",
  focusRight: "Alt+Right",
  focusUp: "Alt+Up",
  focusDown: "Alt+Down",
  resizeLeft: "Alt+Shift+Left",
  resizeRight: "Alt+Shift+Right",
  resizeUp: "Alt+Shift+Up",
  resizeDown: "Alt+Shift+Down",
  copy: "Ctrl+Shift+C",
  paste: "Ctrl+Shift+V",
  search: "Ctrl+Shift+F",
  snippets: "Ctrl+Shift+S",
  history: "Ctrl+Shift+H",
  broadcast: "Ctrl+Shift+B",
  forwards: null,
  sshKeys: null,
};

const CODE_NAMES: Record<string, string> = {
  Equal: "=",
  Minus: "-",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backquote: "`",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  NumpadAdd: "Num+",
  NumpadSubtract: "Num-",
};

const MODIFIER_CODES = new Set([
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "ShiftLeft",
  "ShiftRight",
  "MetaLeft",
  "MetaRight",
]);

type KeyLike = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

function keyName(code: string): string | null {
  if (CODE_NAMES[code]) return CODE_NAMES[code]!;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return `Num${code.slice(6)}`;
  if (
    ["Tab", "Enter", "Escape", "Space", "Backspace", "Delete", "Insert", "Home", "End"].includes(
      code,
    ) ||
    code === "PageUp" ||
    code === "PageDown"
  ) {
    return code;
  }
  return null;
}

/** The chord for a key event, or `null` for a lone modifier or unknown key. */
export function chordOf(e: KeyLike): string | null {
  if (MODIFIER_CODES.has(e.code)) return null;
  const key = keyName(e.code);
  if (!key) return null;
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Win");
  parts.push(key);
  return parts.join("+");
}

/**
 * Whether a chord may be bound. Without Ctrl or Alt a key would steal plain
 * typing from the terminal, so only function keys may stand alone.
 */
export function isBindable(chord: string): boolean {
  const parts = chord.split("+");
  const key = parts.at(-1) ?? "";
  // "Alt+Shift+=" splits into [..., "="] and "Num+" into [..., "Num", ""].
  const mods = new Set(parts.slice(0, -1));
  return mods.has("Ctrl") || mods.has("Alt") || /^F\d+$/.test(key);
}

/** Commands sharing a chord: chord -> commands (only entries with 2+). */
export function conflicts(bindings: Bindings): Map<string, Command[]> {
  const byChord = new Map<string, Command[]>();
  for (const cmd of COMMANDS) {
    const chord = bindings[cmd];
    if (!chord) continue;
    byChord.set(chord, [...(byChord.get(chord) ?? []), cmd]);
  }
  for (const [chord, cmds] of byChord) if (cmds.length < 2) byChord.delete(chord);
  return byChord;
}

export function commandFor(bindings: Bindings, e: KeyLike): Command | null {
  const chord = chordOf(e);
  if (!chord) return null;
  return COMMANDS.find((c) => bindings[c] === chord) ?? null;
}

/** Keeps known commands with valid chords; the rest use the defaults. */
export function sanitizeBindings(value: unknown): Bindings {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out = { ...DEFAULT_BINDINGS };
  for (const cmd of COMMANDS) {
    const chord = v[cmd];
    if (chord === null) out[cmd] = null;
    else if (typeof chord === "string" && chord.length <= 40 && isBindable(chord)) out[cmd] = chord;
  }
  return out;
}

// Stored in localStorage until the encrypted store arrives (stage 5).
const STORAGE_KEY = "tac.keybindings";

let current: Bindings | null = null;
const listeners = new Set<() => void>();

function load(): Bindings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return sanitizeBindings(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_BINDINGS;
  }
}

export function getBindings(): Bindings {
  current ??= load();
  return current;
}

function save(next: Bindings): void {
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage unavailable: the change lasts for this run only.
  }
  listeners.forEach((l) => l());
}

export function setBinding(cmd: Command, chord: string | null): void {
  if (chord !== null && !isBindable(chord)) return;
  save({ ...getBindings(), [cmd]: chord });
}

export function resetBindings(): void {
  save({ ...DEFAULT_BINDINGS });
}

/** For tests: forget the cached value so the next read loads from storage. */
export function reloadBindings(): void {
  current = null;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBindings(): Bindings {
  return useSyncExternalStore(subscribe, getBindings);
}
