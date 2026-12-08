// XAIBO-PROD-550 (D-P5-15 item 4): one worker-thread run for the usage ledger (usage/ledger.ts) and Clear usage history
// (usage/clear.ts), and (XAIBO-PROD-750) the shared port-job helpers oneAtATime/workerJob for compare, categories and inspector.
// The caller passes its own module URL (its worker entry sits at the bottom of that module) and the
// workerData. The worker answers one message: {ok: true, ...} resolves with it, {ok: false} rejects 'store'. Only the
// first outcome counts (the worker's exit follows its message); every other outcome rejects with a fixed code
// (timeout, error, exit-N), never a message text or path. Design review M1: the listeners stay attached after the first
// outcome, so a late 'error' (after terminate on timeout) is absorbed, never uncaught.
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

/** The fixed codes runWorker rejects with. */
export const WORKER_CODE = /^(timeout|store|error|exit-\d+)$/;

export function runWorker<T extends { ok: true }>(url: URL, workerData: unknown, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const done = (f: () => void) => { if (settled) return; settled = true; clearTimeout(timer); f(); };
    const fail = (code: string) => done(() => reject(new Error(code)));
    let w: Worker;
    try { w = new Worker(url, { workerData }); } catch { return fail('error'); } // review M2: no path from a constructor error
    timer = setTimeout(() => { void w.terminate(); fail('timeout'); }, timeoutMs);
    w.once('message', (m: T | { ok: false }) => (m.ok ? done(() => resolve(m)) : fail('store')));
    w.on('error', () => fail('error'));
    w.once('exit', (c) => fail(`exit-${c}`));
  });
}

/** XAIBO-PROD-750 (V1B-CL #1): one port job at a time per caller (compare, categories, inspector). A second request while one
 *  runs is refused (logs `<prefix>_busy`); a rejection logs `<prefix>_<timeout|store|error|exit>`, else `<prefix>_failed`;
 *  both answer the caller's failed().
 *  ponytail: running clears when runWorker rejects; after a timeout the terminated worker may finish its current SQLite step
 *  alongside the next job (one statement per session, short). Wait for the worker's exit if overlap ever shows. */
export function oneAtATime(prefix: string): <T>(log: (code: string) => void, failed: () => T, run: () => Promise<T>) => Promise<T> {
  let running = false;
  return async (log, failed, run) => {
    if (running) { log(`${prefix}_busy`); return failed(); }
    running = true;
    try { return await run(); } catch (e) {
      log(e instanceof Error && WORKER_CODE.test(e.message) ? `${prefix}_${e.message.replace(/-\d+$/, '')}` : `${prefix}_failed`);
      return failed();
    } finally { running = false; }
  };
}

/** The worker side of a port job: when this thread was started with workerData[key], fn runs on its own read-only connection
 *  and its result is posted as {ok: true, ...}; any throw posts {ok: false} (runWorker rejects 'store'). */
export function workerJob<J extends { file: string }>(key: string, fn: (db: DatabaseSync, job: J) => object): void {
  const job = (workerData as Record<string, J | undefined> | null)?.[key];
  if (isMainThread || !job) return;
  try {
    const db = new DatabaseSync(job.file, { readOnly: true, timeout: 5000 });
    try { parentPort!.postMessage({ ok: true, ...fn(db, job) }); } finally { db.close(); }
  } catch { parentPort!.postMessage({ ok: false }); }
}
