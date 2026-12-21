import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AckBatcher, InputQueue } from "./flow";

describe("AckBatcher", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends immediately once the threshold is reached", () => {
    const send = vi.fn();
    const b = new AckBatcher(send, 100, 16);
    b.add(60);
    expect(send).not.toHaveBeenCalled();
    b.add(50);
    expect(send).toHaveBeenCalledWith(110);
  });

  it("sends small amounts after the delay", () => {
    const send = vi.fn();
    const b = new AckBatcher(send, 100, 16);
    b.add(10);
    b.add(5);
    vi.advanceTimersByTime(15);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledExactlyOnceWith(15);
  });

  it("drops pending counts on dispose", () => {
    const send = vi.fn();
    const b = new AckBatcher(send, 100, 16);
    b.add(10);
    b.dispose();
    vi.advanceTimersByTime(100);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("InputQueue", () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  const text = (b: Uint8Array) => new TextDecoder().decode(b);

  it("keeps order and merges input typed while a write is in flight", async () => {
    const sent: string[] = [];
    let release!: () => void;
    const first = new Promise<void>((r) => (release = r));
    const send = vi.fn(async (d: Uint8Array) => {
      sent.push(text(d));
      if (sent.length === 1) await first;
    });
    const q = new InputQueue(send);

    q.push(bytes("a"));
    q.push(bytes("b"));
    q.push(bytes("한"));
    expect(sent).toEqual(["a"]);

    release();
    await vi.waitFor(() => expect(sent).toEqual(["a", "b한"]));
  });

  it("reports errors and keeps going", async () => {
    const onError = vi.fn();
    const sent: string[] = [];
    const send = vi.fn(async (d: Uint8Array) => {
      sent.push(text(d));
      if (sent.length === 1) throw new Error("boom");
    });
    const q = new InputQueue(send, onError);
    q.push(bytes("x"));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    q.push(bytes("y"));
    await vi.waitFor(() => expect(sent).toEqual(["x", "y"]));
  });

  it("splits very large input into bounded chunks", async () => {
    const sizes: number[] = [];
    const q = new InputQueue(async (d) => void sizes.push(d.length), undefined, 4);
    q.push(bytes("ab"));
    q.push(bytes("cd"));
    q.push(bytes("ef"));
    await vi.waitFor(() => expect(sizes.reduce((a, b) => a + b, 0)).toBe(6));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4);
  });
});
