// Bound the wait for each remote CLIPRDR SIZE/RANGE response. A late response
// must not revive a timed-out or disposed transfer.
export const REMOTE_CLIPBOARD_REQUEST_TIMEOUT_MS = 30_000;

export class ClipboardRequestTracker<T> {
  private pending = new Map<number, { value: T; timer: ReturnType<typeof setTimeout> }>();
  constructor(private readonly timeoutMs = REMOTE_CLIPBOARD_REQUEST_TIMEOUT_MS) {}

  set(id: number, value: T, onTimeout: (value: T) => void): void {
    this.delete(id);
    const timer = setTimeout(() => {
      const current = this.pending.get(id);
      if (!current || current.timer !== timer) return;
      this.pending.delete(id);
      onTimeout(current.value);
    }, this.timeoutMs);
    this.pending.set(id, { value, timer });
  }

  take(id: number): T | undefined {
    const current = this.pending.get(id);
    this.delete(id);
    return current?.value;
  }

  delete(id: number): void {
    const current = this.pending.get(id);
    if (!current) return;
    clearTimeout(current.timer);
    this.pending.delete(id);
  }

  drain(): T[] {
    const values = [...this.pending.values()].map((entry) => entry.value);
    for (const id of [...this.pending.keys()]) this.delete(id);
    return values;
  }
}
