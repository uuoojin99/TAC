import { afterEach, describe, expect, it, vi } from "vitest";
import { emitOutput, removePane, updatePane } from "../files/bridge";
import { forwardInput, getBroadcast, pruneBroadcast, setBroadcast } from "../workspace/broadcast";
import { fillVariables, snippetsFor, variablesOf, type Snippet } from "./api";
import { SECRET_PROMPT } from "./line";
import { MacroError, runSteps } from "./run";

vi.mock("@tauri-apps/api/core", () => ({ invoke: () => Promise.resolve([]) }));

const encoder = new TextEncoder();

function pane(id: string) {
  const sent: string[] = [];
  updatePane(id, { kind: "ssh", sessionId: 1, cwd: null, send: (t) => sent.push(t) });
  return sent;
}

afterEach(() => {
  setBroadcast(null);
  ["a", "b", "c"].forEach(removePane);
  vi.useRealTimers();
});

describe("snippet variables", () => {
  it("finds each placeholder once and fills them", () => {
    const steps = [
      { kind: "send" as const, text: "ssh {{ user }}@{{host}}", enter: true },
      { kind: "wait" as const, ms: 10 },
      { kind: "send" as const, text: "echo {{host}} {{missing}}", enter: false },
    ];
    expect(variablesOf(steps)).toEqual(["user", "host", "missing"]);
    expect(fillVariables("ssh {{ user }}@{{host}} {{x}}", { user: "root", host: "h" })).toBe(
      "ssh root@h {{x}}",
    );
  });

  it("offers global snippets and the session's own", () => {
    const s = (id: string, session: string | null): Snippet => ({
      id,
      name: id,
      session,
      steps: [{ kind: "send", text: id, enter: true }],
    });
    const list = [s("g", null), s("mine", "s1"), s("other", "s2")];
    expect(snippetsFor(list, "s1").map((x) => x.id)).toEqual(["g", "mine"]);
    expect(snippetsFor(list, undefined).map((x) => x.id)).toEqual(["g"]);
  });
});

describe("macros", () => {
  it("types, waits for a prompt that arrives in pieces, then goes on", async () => {
    const sent = pane("a");
    const done = runSteps(
      ["a"],
      [
        { kind: "send", text: "sudo -i", enter: true },
        { kind: "waitFor", text: "root# ", timeoutMs: 2000 },
        { kind: "send", text: "cd {{dir}}", enter: false },
      ],
      { dir: "/srv" },
    );
    await Promise.resolve();
    expect(sent).toEqual(["sudo -i\r"]);
    emitOutput("a", encoder.encode("ro"));
    emitOutput("a", encoder.encode("ot# "));
    await done;
    expect(sent).toEqual(["sudo -i\r", "cd /srv"]);
  });

  it("stops with a timeout when the prompt never comes", async () => {
    vi.useFakeTimers();
    pane("a");
    const done = runSteps(["a"], [{ kind: "waitFor", text: "$ ", timeoutMs: 1000 }], {});
    const failed = expect(done).rejects.toMatchObject({ reason: "timeout", step: 0 });
    await vi.advanceTimersByTimeAsync(1500);
    await failed;
  });

  it("can be cancelled during a wait, and needs a connected pane", async () => {
    pane("a");
    const abort = new AbortController();
    const done = runSteps(["a"], [{ kind: "wait", ms: 60_000 }], {}, abort.signal);
    abort.abort();
    await expect(done).rejects.toBeInstanceOf(MacroError);
    updatePane("b", { kind: "ssh", sessionId: null, cwd: null, send: () => {} });
    await expect(
      runSteps(["b"], [{ kind: "send", text: "x", enter: false }], {}),
    ).rejects.toMatchObject({ reason: "closed" });
  });
});

describe("broadcast", () => {
  it("sends typing to the other targets only", () => {
    pane("a");
    const b = pane("b");
    const c = pane("c");
    setBroadcast(["a", "b"]);
    forwardInput("a", "ls\r");
    forwardInput("c", "no");
    expect(b).toEqual(["ls\r"]);
    expect(c).toEqual([]);
  });

  it("turns off when fewer than two targets are left", () => {
    setBroadcast(["a"]);
    expect(getBroadcast()).toBeNull();
    setBroadcast(["a", "b", "c"]);
    pruneBroadcast(["a", "b"]);
    expect(getBroadcast()).toEqual(["a", "b"]);
    pruneBroadcast(["a"]);
    expect(getBroadcast()).toBeNull();
  });
});

describe("password prompts", () => {
  it("are recognised so their answers are not recorded", () => {
    for (const p of [
      "[sudo] password for kim: ",
      "Enter passphrase for key '/k': ",
      "비밀번호: ",
      "Password:",
    ])
      expect(SECRET_PROMPT.test(p)).toBe(true);
    for (const p of ["kim@host:~$ ", "PS C:\\> ", "mysql> "])
      expect(SECRET_PROMPT.test(p)).toBe(false);
  });
});
