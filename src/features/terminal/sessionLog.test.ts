import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPane, removePane, updatePane } from "../files/bridge";
import { logName, startLog, stopLog } from "./sessionLog";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
}));

beforeEach(() => {
  invoke.mockReset();
  removePane("p1");
});

describe("session log", () => {
  it("names the file after the session and the local time", () => {
    expect(logName("web", new Date(2026, 11, 3, 9, 5, 7))).toBe("web_20261203-090507");
  });

  it("starts and stops for the pane's session", async () => {
    updatePane("p1", { kind: "ssh", sessionId: 4 });
    invoke.mockResolvedValueOnce("C:\\Docs\\TAC\\logs\\web.log");
    await startLog("p1", "web");
    expect(invoke).toHaveBeenCalledWith("terminal_log_start", {
      sessionId: 4,
      name: expect.stringMatching(/^web_\d{8}-\d{6}$/),
    });
    expect(getPane("p1")?.logging).toBe("C:\\Docs\\TAC\\logs\\web.log");
    await stopLog("p1");
    expect(invoke).toHaveBeenLastCalledWith("terminal_log_stop", { sessionId: 4 });
    expect(getPane("p1")?.logging).toBeUndefined();
  });
});
