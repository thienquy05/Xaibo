// XAIBO-PROD-688 (V1A-T03a; design §6.15.6; review H4, M3): Quit with live PTYs. One main-owned Cancel-default warning before anything
// stops; repeated Quit while it is open is coalesced; admission closes at once (no new PTY can start mid-quit) and reopens on Cancel.
// Confirm ends the PTYs, then the existing mission and service shutdown runs. A non-interactive quit (SIGTERM, OS shutdown) cannot
// show a dialog nobody answers: it tears down directly. A teardown failure is logged (counts only) and the quit goes on.
export interface QuitDeps {
  /** Running PTYs, spawn reservations and exited PTYs with processes left. */
  pending(): number;
  /** The native warning; true only for Quit. The signal closes it when a non-interactive quit takes over (fix re-review H-1). */
  ask(n: number, signal: AbortSignal): Promise<boolean>;
  admission(open: boolean): void;
  endAll(): Promise<{ failed: boolean }>;
  /** missions.quit() then supervisor.stop(). */
  shutdown(): Promise<void>;
  exit(): void;
  log(event: string): void;
}

/** XAIBO-PROD-701 (V1A-T06): Quit over several process owners (the PTY host, the Agent protocol channels): one count, so one
 *  warning; admission closes and reopens for all; every part ends (in parallel), and any failure is the quit's failure. */
export function composeQuit(parts: readonly Pick<QuitDeps, 'pending' | 'admission' | 'endAll'>[]): Pick<QuitDeps, 'pending' | 'admission' | 'endAll'> {
  return {
    pending: () => parts.reduce((n, p) => n + p.pending(), 0),
    admission: (open) => { for (const p of parts) p.admission(open); },
    endAll: async () => ({ failed: (await Promise.all(parts.map((p) => p.endAll().catch(() => ({ failed: true }))))).some((r) => r.failed) }),
  };
}

export function createQuitFlow(d: QuitDeps) {
  let phase: 'idle' | 'asking' | 'stopping' | 'done' = 'idle';
  let asking: AbortController | null = null;
  const stop = async (ptys: boolean) => {
    phase = 'stopping';
    if (ptys) {
      const r = await d.endAll().catch(() => ({ failed: true }));
      if (r.failed) d.log('pty_teardown_failed');
    }
    await d.shutdown().catch(() => d.log('shutdown_failed'));
    phase = 'done';
    d.exit();
  };
  return {
    get done() { return phase === 'done'; },
    get busy() { return phase !== 'idle'; },
    request(interactive: boolean) {
      // code review M-g: SIGTERM or OS shutdown while the warning is open cannot wait for an answer
      if (phase === 'asking' && !interactive) { asking?.abort(); void stop(true); return; }
      if (phase !== 'idle') return;
      phase = 'asking';
      d.admission(false);
      const n = d.pending();
      if (n === 0) { void stop(false); return; }
      if (!interactive) { void stop(true); return; }
      asking = new AbortController();
      void d.ask(n, asking.signal).catch(() => false).then((ok) => {
        if (phase !== 'asking') return; // answered after a non-interactive quit took over
        if (ok) return stop(true);
        phase = 'idle';
        d.admission(true);
        d.log('quit_cancelled');
      });
    },
  };
}
