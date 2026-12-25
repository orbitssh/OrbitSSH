// IronRDP exposes a per-session wrapping u32. Sample elapsed wall time because
// busy or throttled renderer processes can delay interval callbacks.
export function sampleRdpPaintRate() {
  let last: { count: number; at: number } | undefined;
  return (count: number, at: number): number | null => {
    if (!last) {
      last = { count, at };
      return null;
    }
    const elapsed = at - last.at;
    if (elapsed <= 0) return null;
    const delta = (count - last.count) >>> 0;
    last = { count, at };
    return Math.round((delta * 1000) / elapsed);
  };
}
