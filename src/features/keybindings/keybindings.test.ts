import { beforeEach, describe, expect, it } from "vitest";
import {
  chordOf,
  commandFor,
  conflicts,
  DEFAULT_BINDINGS,
  getBindings,
  isBindable,
  reloadBindings,
  resetBindings,
  sanitizeBindings,
  setBinding,
} from "./keybindings";

const ev = (code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({
  code,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
  metaKey: false,
});

describe("chordOf", () => {
  it("names chords from physical keys in a fixed modifier order", () => {
    expect(chordOf(ev("KeyT", { ctrl: true, shift: true }))).toBe("Ctrl+Shift+T");
    expect(chordOf(ev("Equal", { alt: true, shift: true }))).toBe("Alt+Shift+=");
    expect(chordOf(ev("ArrowLeft", { alt: true }))).toBe("Alt+Left");
    expect(chordOf(ev("Tab", { ctrl: true }))).toBe("Ctrl+Tab");
    expect(chordOf(ev("F2"))).toBe("F2");
  });

  it("ignores lone modifiers and unknown keys", () => {
    expect(chordOf(ev("ShiftLeft", { shift: true }))).toBeNull();
    expect(chordOf(ev("IntlRo", { ctrl: true }))).toBeNull();
  });
});

describe("bindings", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadBindings();
  });

  it("only allows chords that cannot steal plain typing", () => {
    expect(isBindable("Ctrl+K")).toBe(true);
    expect(isBindable("Alt+Shift+-")).toBe(true);
    expect(isBindable("F2")).toBe(true);
    expect(isBindable("Shift+A")).toBe(false);
    expect(isBindable("A")).toBe(false);
  });

  it("defaults have no conflicts and resolve commands", () => {
    expect(conflicts(DEFAULT_BINDINGS).size).toBe(0);
    expect(commandFor(DEFAULT_BINDINGS, ev("KeyT", { ctrl: true, shift: true }))).toBe("newTab");
    expect(commandFor(DEFAULT_BINDINGS, ev("Minus", { alt: true, shift: true }))).toBe("splitDown");
    expect(commandFor(DEFAULT_BINDINGS, ev("KeyC", { ctrl: true }))).toBeNull();
  });

  it("reports conflicts", () => {
    const b = { ...DEFAULT_BINDINGS, search: "Ctrl+Shift+T" };
    expect(conflicts(b).get("Ctrl+Shift+T")).toEqual(["newTab", "search"]);
  });

  it("persists changes, keeps unbinds and drops invalid values", () => {
    setBinding("renameTab", "F2");
    setBinding("search", null);
    setBinding("newTab", "T"); // not bindable: ignored
    reloadBindings();
    const b = getBindings();
    expect(b.renameTab).toBe("F2");
    expect(b.search).toBeNull();
    expect(b.newTab).toBe("Ctrl+Shift+T");

    resetBindings();
    expect(getBindings()).toEqual(DEFAULT_BINDINGS);
    expect(sanitizeBindings({ newTab: 42, bogus: "Ctrl+X" })).toEqual(DEFAULT_BINDINGS);
  });
});
