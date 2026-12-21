/**
 * Fixed terminal key handling that is not a configurable shortcut.
 * Copy, paste and search are commands in `keybindings` (Ctrl+Shift+C/V/F by
 * default); plain Ctrl+C and Ctrl+V always go to the shell.
 */
type KeyLike = Pick<KeyboardEvent, "code" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">;

/** Plain Ctrl+V: the browser would paste; the shell should get ^V instead. */
export function isLiteralCtrlV(e: KeyLike): boolean {
  return e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && e.code === "KeyV";
}

export const CTRL_V = "\x16";
