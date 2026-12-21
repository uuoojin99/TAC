/**
 * Collects "bytes rendered" counts from xterm.js write callbacks and reports
 * them to the backend in batches. The backend pauses output while too much
 * is unacknowledged (512 KiB, resuming at 128 KiB), so the batch size and
 * delay here must stay well below those numbers.
 */
export class AckBatcher {
  private pending = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (bytes: number) => void,
    private readonly threshold = 32 * 1024,
    private readonly delayMs = 16,
  ) {}

  add(bytes: number): void {
    if (bytes <= 0) return;
    this.pending += bytes;
    if (this.pending >= this.threshold) {
      this.flush();
    } else if (this.timer === null) {
      this.timer = setTimeout(() => this.flush(), this.delayMs);
    }
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.pending > 0) {
      const n = this.pending;
      this.pending = 0;
      this.send(n);
    }
  }

  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending = 0;
  }
}

/**
 * Sends input to the backend strictly in order, one request at a time.
 * Input typed while a request is in flight is merged into the next one.
 */
export class InputQueue {
  private queue: Uint8Array[] = [];
  private busy = false;
  private disposed = false;

  constructor(
    private readonly send: (data: Uint8Array) => Promise<void>,
    private readonly onError: (e: unknown) => void = () => {},
    private readonly maxChunk = 512 * 1024,
  ) {}

  push(data: Uint8Array): void {
    if (this.disposed || data.length === 0) return;
    this.queue.push(data);
    void this.drain();
  }

  dispose(): void {
    this.disposed = true;
    this.queue = [];
  }

  private takeChunk(): Uint8Array {
    let size = 0;
    let count = 0;
    for (const part of this.queue) {
      if (count > 0 && size + part.length > this.maxChunk) break;
      size += part.length;
      count++;
    }
    const parts = this.queue.splice(0, count);
    if (parts.length === 1) return parts[0]!;
    const out = new Uint8Array(size);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }

  private async drain(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (!this.disposed && this.queue.length > 0) {
        const chunk = this.takeChunk();
        try {
          await this.send(chunk);
        } catch (e) {
          this.onError(e);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
