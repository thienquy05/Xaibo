// V1B-T12a (XAIBO-PROD-720, review r1 #1): the renderer's paint-stage summary (pure, no DOM): from the first delta pushed in
// a frame to the paint that shows it (the coalescer's double rAF). Counts, sum and max only; main.tsx sends take() every 5 s.
// V1B-T12a (XAIBO-PROD-720, review): cancel() drops a pending push that will never paint (a coalescer overflow resync, a visibility change).
// XAIBO-PROD-741 (GB-1 d3): begin() at flush takes the pending start for that batch, and its paint callback passes it back, so a later
// batch never takes an older start; cancel() also bumps the generation, so callbacks already scheduled record nothing.
type PaintBatch = { start: number; gen: number } | null;
export function createPaintStats(): { pushed(now: number): void; begin(): PaintBatch; painted(batch: PaintBatch, now: number): void; cancel(): void; take(): { n: number; sumMs: number; maxMs: number } } {
  let pending: number | null = null, gen = 0, n = 0, sumMs = 0, maxMs = 0;
  const begin = (): PaintBatch => { if (pending === null) return null; const b = { start: pending, gen }; pending = null; return b; };
  return {
    pushed(now) { pending ??= now; }, // later pushes before the flush are ignored
    begin,
    painted(b, now) {
      if (b === null || b.gen !== gen) return;
      const d = now - b.start;
      if (!(d >= 0)) return; // a negative duration is dropped
      n++; sumMs += d; maxMs = Math.max(maxMs, d);
    },
    cancel() { pending = null; gen++; },
    take() { const out = { n, sumMs, maxMs }; n = 0; sumMs = 0; maxMs = 0; return out; },
  };
}
