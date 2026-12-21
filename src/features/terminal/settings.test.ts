import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  getTerminalSettings,
  reloadTerminalSettings,
  sanitize,
  updateTerminalSettings,
} from "./settings";

describe("terminal settings", () => {
  beforeEach(() => {
    localStorage.clear();
    reloadTerminalSettings();
  });

  it("falls back to defaults for missing or invalid values", () => {
    expect(sanitize(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitize({ fontFamily: "  ", fontSize: "big", theme: "neon" })).toEqual(
      DEFAULT_SETTINGS,
    );
  });

  it("clamps the font size", () => {
    expect(sanitize({ fontSize: 1 }).fontSize).toBe(FONT_SIZE_MIN);
    expect(sanitize({ fontSize: 500 }).fontSize).toBe(FONT_SIZE_MAX);
    expect(sanitize({ fontSize: 15.6 }).fontSize).toBe(16);
  });

  it("persists updates across reloads", () => {
    updateTerminalSettings({ fontSize: 18, theme: "light" });
    reloadTerminalSettings();
    expect(getTerminalSettings()).toEqual({ ...DEFAULT_SETTINGS, fontSize: 18, theme: "light" });
  });

  it("ignores corrupt storage", () => {
    localStorage.setItem("tac.terminal.settings", "{not json");
    reloadTerminalSettings();
    expect(getTerminalSettings()).toEqual(DEFAULT_SETTINGS);
  });
});
