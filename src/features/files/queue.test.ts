import { afterEach, describe, expect, it, vi } from "vitest";
import {
  enqueue,
  queue,
  resetQueueForTest,
  setQueueSettings,
  useQueue,
  type StartOptions,
} from "./queue";
import { renderHook } from "@testing-library/react";

const cancel = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { transferId: number }) => {
    if (cmd === "files_cancel") cancel(args.transferId);
    return Promise.resolve();
  },
  Channel: class {},
}));

/** A transfer the test finishes by hand. */
function controllable() {
  const calls: { opts: StartOptions; resolve: () => void; reject: (e: unknown) => void }[] = [];
  const run = (_id: number, opts: StartOptions) =>
    new Promise((resolve, reject) => calls.push({ opts, resolve: () => resolve(""), reject }));
  return { calls, run };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const states = () => renderHook(() => useQueue()).result.current.jobs.map((j) => j.state);

afterEach(() => resetQueueForTest());

describe("transfer queue", () => {
  it("runs only as many as allowed at once", async () => {
    setQueueSettings({ concurrency: 2, policy: "ask" });
    const t = controllable();
    for (const name of ["a", "b", "c"])
      enqueue({ direction: "up", name, where: "/", canResume: true, run: t.run });
    expect(states()).toEqual(["running", "running", "queued"]);
    t.calls[0]!.resolve();
    await tick();
    expect(states()).toEqual(["done", "running", "running"]);
  });

  it("asks when the file exists, then overwrites", async () => {
    setQueueSettings({ concurrency: 1, policy: "ask" });
    const t = controllable();
    const id = enqueue({
      direction: "down",
      name: "a",
      where: "C:\\",
      canResume: true,
      run: t.run,
    });
    t.calls[0]!.reject({ code: "file_exists" });
    await tick();
    expect(states()).toEqual(["asking"]);
    queue.answer(id, "overwrite", false);
    expect(t.calls[1]!.opts).toEqual({ overwrite: true, resume: false });
  });

  it("skips or resumes by policy", async () => {
    setQueueSettings({ concurrency: 1, policy: "skip" });
    const t = controllable();
    enqueue({ direction: "up", name: "a", where: "/", canResume: true, run: t.run });
    t.calls[0]!.reject({ code: "file_exists" });
    await tick();
    expect(states()).toEqual(["skipped"]);

    setQueueSettings({ concurrency: 1, policy: "resume" });
    enqueue({ direction: "up", name: "b", where: "/", canResume: false, run: t.run });
    t.calls[1]!.reject({ code: "file_exists" });
    await tick();
    // SCP can't resume: it overwrites instead.
    expect(t.calls[2]!.opts).toEqual({ overwrite: true, resume: false });
  });

  it("pauses a running transfer and continues it from where it was", async () => {
    setQueueSettings({ concurrency: 1, policy: "ask" });
    let progress: ((p: { done: number; total: number }) => void) | null = null;
    const calls: StartOptions[] = [];
    let fail: (e: unknown) => void = () => {};
    const id = enqueue({
      direction: "down",
      name: "big",
      where: "C:\\",
      canResume: true,
      run: (_id, opts, onProgress) => {
        calls.push(opts);
        progress = onProgress;
        return new Promise((_, reject) => (fail = reject));
      },
    });
    progress!({ done: 500, total: 1000 });
    queue.pause(id);
    expect(cancel).toHaveBeenCalled();
    fail({ code: "cancelled" });
    await tick();
    expect(states()).toEqual(["paused"]);
    queue.resume(id);
    expect(calls[1]).toEqual({ overwrite: false, resume: true });
  });

  it("retries a failed transfer and cancels a waiting one", async () => {
    setQueueSettings({ concurrency: 1, policy: "ask" });
    const t = controllable();
    const a = enqueue({ direction: "up", name: "a", where: "/", canResume: true, run: t.run });
    const b = enqueue({ direction: "up", name: "b", where: "/", canResume: true, run: t.run });
    queue.cancel(b);
    t.calls[0]!.reject({ code: "file_failed" });
    await tick();
    expect(states()).toEqual(["failed", "cancelled"]);
    queue.resume(a);
    expect(states()).toEqual(["running", "cancelled"]);
    // Nothing moved yet, so the first choice still applies (no blind append).
    expect(t.calls[1]!.opts).toEqual({ overwrite: false, resume: false });
    queue.clearFinished();
    expect(states()).toEqual(["running"]);
  });
});
