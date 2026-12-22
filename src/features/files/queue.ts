import { useSyncExternalStore } from "react";
import { isAppError } from "../terminal/api";
import { filesApi, newTransferId, type Progress } from "./api";

/**
 * The transfer queue, shared by every file browser. Jobs wait their turn
 * (a few run at once), can be paused (stopped, then resumed from where they
 * were when the protocol allows it), cancelled and retried. When the target
 * already exists the overwrite policy decides, or the user is asked.
 */

export type Policy = "ask" | "overwrite" | "resume" | "skip";
export type JobState =
  "queued" | "running" | "asking" | "paused" | "done" | "failed" | "cancelled" | "skipped";

export interface StartOptions {
  overwrite: boolean;
  resume: boolean;
}

export interface JobInput {
  direction: "up" | "down";
  name: string;
  /** Where it goes, for display (folder or server). */
  where: string;
  canResume: boolean;
  run: (
    transferId: number,
    opts: StartOptions,
    onProgress: (p: Progress) => void,
  ) => Promise<unknown>;
  onDone?: () => void;
}

export interface Job extends Omit<JobInput, "run" | "onDone"> {
  id: number;
  state: JobState;
  done: number;
  total: number;
  error?: unknown;
}

interface Internal {
  job: Job;
  input: JobInput;
  transferId: number | null;
  opts: StartOptions;
  stopAs: "paused" | "cancelled" | null;
}

export interface QueueSettings {
  concurrency: number;
  policy: Policy;
}

const SETTINGS_KEY = "tac.files.queue";
export const DEFAULT_QUEUE: QueueSettings = { concurrency: 2, policy: "ask" };
export const MAX_CONCURRENCY = 5;

export function loadQueueSettings(): QueueSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as Partial<QueueSettings>;
    const concurrency =
      Number.isInteger(raw.concurrency) && raw.concurrency! >= 1
        ? Math.min(raw.concurrency!, MAX_CONCURRENCY)
        : DEFAULT_QUEUE.concurrency;
    const policy = (["ask", "overwrite", "resume", "skip"] as const).includes(raw.policy as Policy)
      ? (raw.policy as Policy)
      : DEFAULT_QUEUE.policy;
    return { concurrency, policy };
  } catch {
    return { ...DEFAULT_QUEUE };
  }
}

let settings = loadQueueSettings();
let nextJob = 0;
const items: Internal[] = [];
/** A choice made with "apply to the rest" until the queue is idle again. */
let batchPolicy: Exclude<Policy, "ask"> | null = null;
let snapshot: { jobs: Job[]; asking: Job | null; settings: QueueSettings } = {
  jobs: [],
  asking: null,
  settings,
};
const listeners = new Set<() => void>();

function publish() {
  const asking = items.find((i) => i.job.state === "asking")?.job ?? null;
  snapshot = { jobs: items.map((i) => i.job), asking, settings };
  listeners.forEach((l) => l());
}

function set(item: Internal, patch: Partial<Job>) {
  item.job = { ...item.job, ...patch };
}

export function setQueueSettings(next: QueueSettings) {
  settings = {
    concurrency: Math.min(Math.max(1, Math.round(next.concurrency)), MAX_CONCURRENCY),
    policy: next.policy,
  };
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Kept for this run only.
  }
  pump();
  publish();
}

function pump() {
  let running = items.filter((i) => i.job.state === "running").length;
  for (const item of items) {
    if (running >= settings.concurrency) break;
    if (item.job.state === "queued") {
      running++;
      start(item);
    }
  }
  const busy = items.some((i) => ["queued", "running", "asking"].includes(i.job.state));
  if (!busy) batchPolicy = null;
}

function decide(item: Internal, policy: Exclude<Policy, "ask">) {
  if (policy === "skip") {
    set(item, { state: "skipped" });
    return;
  }
  const resume = policy === "resume" && item.job.canResume;
  item.opts = { overwrite: !resume, resume };
  set(item, { state: "queued" });
}

function start(item: Internal) {
  const transferId = newTransferId();
  item.transferId = transferId;
  item.stopAs = null;
  set(item, { state: "running", error: undefined });
  item.input
    .run(transferId, item.opts, (p) => {
      if (item.transferId !== transferId) return;
      set(item, { done: p.done, total: p.total });
      publish();
    })
    .then(() => {
      set(item, { state: "done", total: Math.max(item.job.total, item.job.done) });
      item.input.onDone?.();
    })
    .catch((e: unknown) => {
      if (isAppError(e) && e.code === "file_exists" && !item.opts.overwrite && !item.opts.resume) {
        const policy = batchPolicy ?? settings.policy;
        if (policy === "ask") set(item, { state: "asking" });
        else decide(item, policy);
      } else if (isAppError(e) && e.code === "cancelled") {
        set(item, { state: item.stopAs ?? "cancelled" });
      } else {
        set(item, { state: "failed", error: e });
      }
    })
    .finally(() => {
      item.transferId = null;
      pump();
      publish();
    });
}

export function enqueue(input: JobInput): number {
  const id = ++nextJob;
  items.push({
    job: {
      id,
      direction: input.direction,
      name: input.name,
      where: input.where,
      canResume: input.canResume,
      state: "queued",
      done: 0,
      total: 0,
    },
    input,
    transferId: null,
    opts: { overwrite: false, resume: false },
    stopAs: null,
  });
  pump();
  publish();
  return id;
}

function find(id: number) {
  return items.find((i) => i.job.id === id);
}

function stop(id: number, as: "paused" | "cancelled") {
  const item = find(id);
  if (!item) return;
  if (item.job.state === "running" && item.transferId !== null) {
    item.stopAs = as;
    void filesApi.cancel(item.transferId).catch(() => {});
  } else if (["queued", "asking", "paused"].includes(item.job.state)) {
    if (as === "paused" && item.job.state === "paused") return;
    // A job that has not started keeps its options; it starts again later.
    set(item, { state: as });
    pump();
    publish();
  }
}

export const queue = {
  pause: (id: number) => stop(id, "paused"),
  cancel: (id: number) => stop(id, "cancelled"),
  /** Continues a paused job, or tries a failed or cancelled one again. */
  resume(id: number) {
    const item = find(id);
    if (!item || !["paused", "failed", "cancelled"].includes(item.job.state)) return;
    // A partial file is ours: continue it when the protocol can, otherwise
    // replace it. Before any byte moved, the original choice still applies
    // (so an unrelated file is never appended to).
    if (item.job.done > 0) {
      item.opts = item.job.canResume
        ? { overwrite: false, resume: true }
        : { overwrite: true, resume: false };
    }
    set(item, { state: "queued", done: item.opts.resume ? item.job.done : 0 });
    pump();
    publish();
  },
  /** Answers the "already exists" question. */
  answer(id: number, choice: Exclude<Policy, "ask">, forRest: boolean) {
    const item = find(id);
    if (!item || item.job.state !== "asking") return;
    if (forRest) {
      batchPolicy = choice;
      for (const other of items) if (other.job.state === "asking") decide(other, choice);
    } else {
      decide(item, choice);
    }
    pump();
    publish();
  },
  clearFinished() {
    for (let i = items.length - 1; i >= 0; i--) {
      if (["done", "skipped", "cancelled"].includes(items[i]!.job.state)) items.splice(i, 1);
    }
    publish();
  },
};

export function useQueue() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => snapshot,
  );
}

/** Test helper: empties the queue. */
export function resetQueueForTest() {
  items.length = 0;
  batchPolicy = null;
  settings = loadQueueSettings();
  publish();
}
