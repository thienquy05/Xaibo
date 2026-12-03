// XAIBO-PROD-688 (V1A-T03a; design §6.15.6; review H4, M3): Quit with live PTYs. One main-owned Cancel-default warning before anything
// stops; repeated Quit while it is open is coalesced; admission closes at once (no new PTY can start mid-quit) and reopens on Cancel.
// Confirm ends the PTYs, then the existing mission and service shutdown runs. A non-interactive quit (SIGTERM, OS shutdown) cannot
// show a dialog nobody answers: it tears down directly. A teardown failure is logged (counts only) and the quit goes on; GA-1 a3
// (§6.15.6): an interactive Quit first shows it (a fixed reason and the unresolved terminal names) before the shutdown.
import { esc } from '../appserver/control.ts';

/** unresolved: the titles of the terminals and channels whose teardown failed. */
export type Ended = { failed: boolean; unresolved?: string[] };
export interface QuitDeps {
  /** Running PTYs, spawn reservations and exited PTYs with processes left. */
  pending(): number;
  /** The native warning; true only for Quit. The signal closes it when a non-interactive quit takes over (fix re-review H-1). */
  ask(n: number, signal: AbortSignal): Promise<boolean>;
  admission(open: boolean): void;
  endAll(): Promise<Ended>;
  /** GA-1 a3: main's failure sheet; the signal closes it when a non-interactive quit takes over. */
  failed(names: string[], signal: AbortSignal): Promise<void>;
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
    endAll: async () => {
      const rs = await Promise.all(parts.map((p) => p.endAll().catch((): Ended => ({ failed: true, unresolved: ['Unknown terminals'] })))); // review round 1 #5
      return { failed: rs.some((r) => r.failed), unresolved: rs.flatMap((r) => r.unresolved ?? []) };
    },
  };
}

/** review round 1 #4: the failure sheet's detail; names escaped as control.ts does and capped at 10. */
export function failedDetail(names: string[]): string {
  const shown = names.slice(0, 10).map(esc);
  if (names.length > 10) shown.push(`and ${names.length - 10} more`);
  return `Their processes may still be running:\n${shown.length ? shown.join('\n') : 'Unknown terminals'}`;
}

export function createQuitFlow(d: QuitDeps) {
  let phase: 'idle' | 'asking' | 'stopping' | 'done' = 'idle';
  let forced = false; // review round 1 #1: a non-interactive request arrived; no sheet from then on
  let asking: AbortController | null = null;
  const stop = async (ptys: boolean, interactive = false) => {
    phase = 'stopping';
    if (ptys) {
      const r = await d.endAll().catch((): Ended => ({ failed: true }));
      if (r.failed) d.log('pty_teardown_failed');
      if (r.failed && interactive && !forced) { asking = new AbortController(); await d.failed(r.unresolved ?? [], asking.signal).catch(() => undefined); }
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
      if (!interactive) { forced = true; asking?.abort(); } // fix re-review H-1, GA-1 a3: closes the open warning or failure sheet
      if (phase === 'asking' && !interactive) { void stop(true); return; }
      if (phase !== 'idle') return;
      phase = 'asking';
      d.admission(false);
      const n = d.pending();
      if (n === 0) { void stop(true, interactive); return; } // GA-6 R-m4: idle app-server channels still end, and a failure is shown
      if (!interactive) { void stop(true); return; }
      asking = new AbortController();
      void d.ask(n, asking.signal).catch(() => false).then((ok) => {
        if (phase !== 'asking') return; // answered after a non-interactive quit took over
        if (ok) return stop(true, true);
        phase = 'idle';
        d.admission(true);
        d.log('quit_cancelled');
      });
    },
  };
}
