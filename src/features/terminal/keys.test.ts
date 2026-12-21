import { describe, expect, it } from "vitest";
import { isLiteralCtrlV } from "./keys";

const key = (code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  code,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
  metaKey: false,
});

describe("isLiteralCtrlV", () => {
  it("matches plain Ctrl+V only", () => {
    expect(isLiteralCtrlV(key("KeyV", { ctrl: true }))).toBe(true);
    expect(isLiteralCtrlV(key("KeyV", { ctrl: true, shift: true }))).toBe(false);
    expect(isLiteralCtrlV(key("KeyV"))).toBe(false);
    expect(isLiteralCtrlV(key("KeyC", { ctrl: true }))).toBe(false);
  });
});
