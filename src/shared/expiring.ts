// XAIBO-PROD-718 #9: the single-use preview/removal map of main (mono) and the service (Date.now); it stamps entries with its own clock.

/** Launch and worktree previews (main and service must agree): ten minutes, at most eight held. */
export const PREVIEW_MS = 10 * 60_000, PREVIEWS_MAX = 8;

export function expiring<T>(o: { ttlMs: number; max: number; now: () => number }) {
  const m = new Map<string, { at: number; v: T }>();
  return {
    keep(id: string, v: T): void {
      const now = o.now();
      for (const [k, x] of m) if (now - x.at > o.ttlMs) m.delete(k);
      while (m.size >= o.max) m.delete(m.keys().next().value!);
      m.set(id, { at: now, v });
    },
    take(id: unknown, keepIt = false): T | null {
      if (typeof id !== 'string') return null;
      const x = m.get(id);
      if (!keepIt) m.delete(id);
      return x && o.now() - x.at <= o.ttlMs ? x.v : null;
    },
  };
}
