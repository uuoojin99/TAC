import { getPane, onOutput } from "../files/bridge";
import { fillVariables, type Step } from "./api";

export class MacroError extends Error {
  constructor(
    public reason: "timeout" | "closed" | "cancelled",
    public step: number,
  ) {
    super(reason);
  }
}

/** Keeps the end of the output, enough to find a prompt that came in pieces. */
const TAIL = 4096;

/**
 * Runs the steps in each pane in order: types text, waits, or waits for a
 * prompt in the output. Several panes (broadcast) run side by side.
 */
export function runSteps(
  paneIds: string[],
  steps: Step[],
  values: Record<string, string>,
  signal?: AbortSignal,
): Promise<void> {
  return Promise.all(paneIds.map((id) => runIn(id, steps, values, signal))).then(() => {});
}

async function runIn(
  paneId: string,
  steps: Step[],
  values: Record<string, string>,
  signal?: AbortSignal,
) {
  // Output is watched from the start, so a prompt that arrives right after
  // a `send` is not missed.
  let tail = "";
  let wake: (() => void) | null = null;
  const off = onOutput(paneId, (text) => {
    tail = (tail + text).slice(-TAIL);
    wake?.();
  });
  try {
    for (const [i, step] of steps.entries()) {
      if (signal?.aborted) throw new MacroError("cancelled", i);
      const pane = getPane(paneId);
      if (!pane?.send || pane.sessionId === null) throw new MacroError("closed", i);
      if (step.kind === "send") {
        tail = "";
        pane.send(fillVariables(step.text, values) + (step.enter ? "\r" : ""));
      } else if (step.kind === "wait") {
        await sleep(step.ms, signal, i);
      } else {
        const want = fillVariables(step.text, values);
        const deadline = Date.now() + step.timeoutMs;
        while (!tail.includes(want)) {
          const left = deadline - Date.now();
          if (left <= 0) throw new MacroError("timeout", i);
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, Math.min(left, 500));
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
            signal?.addEventListener("abort", () => wake?.(), { once: true });
          });
          wake = null;
          if (signal?.aborted) throw new MacroError("cancelled", i);
        }
        tail = "";
      }
    }
  } finally {
    off();
  }
}

function sleep(ms: number, signal: AbortSignal | undefined, step: number) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new MacroError("cancelled", step));
      },
      { once: true },
    );
  });
}
