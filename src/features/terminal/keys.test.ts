import { describe, expect, it } from "vitest";
import { keyAction } from "./keys";

const key = (code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  type: "keydown",
  code,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: false,
});

describe("keyAction", () => {
  it("maps Ctrl+Shift+C/V/F to copy, paste and search", () => {
    expect(keyAction(key("KeyC", { ctrl: true, shift: true }))).toBe("copy");
    expect(keyAction(key("KeyV", { ctrl: true, shift: true }))).toBe("paste");
    expect(keyAction(key("KeyF", { ctrl: true, shift: true }))).toBe("search");
  });

  it("leaves plain Ctrl+C to the shell", () => {
    expect(keyAction(key("KeyC", { ctrl: true }))).toBeNull();
  });

  it("turns plain Ctrl+V into a literal ^V instead of a paste", () => {
    expect(keyAction(key("KeyV", { ctrl: true }))).toBe("literal-ctrl-v");
  });

  it("ignores other combinations", () => {
    expect(keyAction(key("KeyV"))).toBeNull();
    expect(keyAction(key("KeyC", { ctrl: true, shift: true, alt: true }))).toBeNull();
    expect(keyAction(key("KeyX", { ctrl: true, shift: true }))).toBeNull();
  });
});
