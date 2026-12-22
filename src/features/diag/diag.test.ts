import { describe, expect, it, vi } from "vitest";
import { settingsSummary, watchViewErrors } from "./diag";

const invoke = vi.fn(() => Promise.resolve());
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...(a as [])) }));

describe("diagnostics", () => {
  it("summarises only the app's own settings", () => {
    localStorage.clear();
    localStorage.setItem("tac.terminal", '{"fontSize":14}');
    localStorage.setItem("other", "x");
    expect(settingsSummary()).toBe('tac.terminal={"fontSize":14}');
  });

  it("logs unexpected errors from the view", () => {
    const target = new EventTarget() as unknown as Window;
    watchViewErrors(target);
    const e = new Event("unhandledrejection") as Event & { reason: unknown };
    e.reason = new TypeError("x is undefined");
    target.dispatchEvent(e);
    expect(invoke).toHaveBeenCalledWith("diag_note", {
      level: "error",
      message: "unhandled: TypeError: x is undefined",
    });
  });
});
