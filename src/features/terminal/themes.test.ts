import { describe, expect, it } from "vitest";
import { brightness, THEMES, themeFor } from "./themes";

describe("themeFor", () => {
  it("keeps the theme without a color of its own", () => {
    expect(themeFor("dark", null)).toBe(THEMES.dark);
    expect(themeFor("dark", "red")).toBe(THEMES.dark);
  });

  it("puts readable text on the chosen background", () => {
    const light = themeFor("dark", "#fdf6e3");
    expect(light.background).toBe("#fdf6e3");
    expect(light.foreground).toBe(THEMES.light.foreground);
    const dark = themeFor("light", "#0b2a1f");
    expect(dark.foreground).toBe(THEMES.dark.foreground);
    expect(brightness("#ffffff")).toBe(1);
  });
});
