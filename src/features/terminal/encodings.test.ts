import { beforeEach, describe, expect, it, vi } from "vitest";
import { getPane, removePane, updatePane } from "../files/bridge";
import { encodingLabel, setPaneEncoding } from "./encodings";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
}));

beforeEach(() => {
  invoke.mockReset();
  removePane("p1");
});

describe("encodings", () => {
  it("labels unknown or missing encodings as UTF-8", () => {
    expect(encodingLabel("euc-kr")).toBe("EUC-KR (CP949)");
    expect(encodingLabel(undefined)).toBe("UTF-8");
  });

  it("switches a running pane and remembers the choice", async () => {
    updatePane("p1", { kind: "ssh", sessionId: 7 });
    await setPaneEncoding("p1", "euc-kr");
    expect(invoke).toHaveBeenCalledWith("terminal_set_encoding", {
      sessionId: 7,
      encoding: "euc-kr",
    });
    expect(getPane("p1")?.encoding).toBe("euc-kr");
    await setPaneEncoding("p1", "utf-8");
    expect(getPane("p1")?.encoding).toBeUndefined();
  });
});
