/**
 * Terminal key bindings. Copy and paste are only on Ctrl+Shift+C / V, so
 * plain Ctrl+C (interrupt) and Ctrl+V (literal next) always reach the shell.
 * Stage 2 makes these configurable.
 */
export type KeyAction = "copy" | "paste" | "search" | "literal-ctrl-v" | null;

type KeyLike = Pick<KeyboardEvent, "type" | "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

export function keyAction(e: KeyLike): KeyAction {
  if (!e.ctrlKey || e.altKey || e.metaKey) return null;
  if (e.shiftKey) {
    switch (e.code) {
      case "KeyC":
        return "copy";
      case "KeyV":
        return "paste";
      case "KeyF":
        return "search";
      default:
        return null;
    }
  }
  // The browser would turn plain Ctrl+V into a paste; send ^V instead.
  return e.code === "KeyV" ? "literal-ctrl-v" : null;
}

export const CTRL_V = "\x16";
