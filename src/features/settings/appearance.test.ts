import { describe, expect, it } from "vitest";
import { ACCENTS, getAppearance, setAppearance, toggleTheme } from "./appearance";

describe("appearance", () => {
  it("starts light, toggles and applies the accent", () => {
    localStorage.clear();
    expect(getAppearance()).toEqual({ mode: "light", accent: "blue" });
    setAppearance({ accent: "green" });
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe(ACCENTS.green.light);
    toggleTheme();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe(ACCENTS.green.dark);
    expect(JSON.parse(localStorage.getItem("tac.appearance")!)).toEqual({
      mode: "dark",
      accent: "green",
    });
    setAppearance({ mode: "light", accent: "blue" });
  });
});
