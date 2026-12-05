// V1B-T12a (XAIBO-PROD-720, review r1 #1): the renderer's paint-stage summary (pure, no DOM): from the first delta pushed in
// a frame to the paint that shows it (the coalescer's double rAF). Counts, sum and max only; main.tsx sends take() every 5 s.
// V1B-T12a (XAIBO-PROD-720, review): cancel() drops a pending push that will never paint (a coalescer overflow resync, a visibility change).
export function createPaintStats(): { pushed(now: number): void; painted(now: number): void; cancel(): void; take(): { n: number; sumMs: number; maxMs: number } } {
  let pending: number | null = null, n = 0, sumMs = 0, maxMs = 0;
  return {
    pushed(now) { pending ??= now; }, // later pushes before the paint are ignored
    painted(now) {
      if (pending === null) return;
      const d = now - pending;
      pending = null;
      if (!(d >= 0)) return; // a negative duration is dropped
      n++; sumMs += d; maxMs = Math.max(maxMs, d);
    },
    cancel() { pending = null; },
    take() { const out = { n, sumMs, maxMs }; n = 0; sumMs = 0; maxMs = 0; return out; },
  };
}
