// XAIBO-PROD-669 (V1M-T17c1, D-M-36): the declared mission load for the perf suite. Seeds a data dir's store, before the packaged app
// starts, with synthetic mission state through the real mission store: MISSION_LOAD.runs runs in mixed states, one of them with
// MISSION_LOAD.tasks tasks whose attempts all ended with check evidence, and a running run that boot reconciliation pauses. Synthetic
// only (repo:perf-* keys, docs/missions/m* roots that do not exist, so the report checkpoints fail visibly at their scans). No worker
// processes: live launches need the owner's provisioned principals (T17d).
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';

export const MISSION_LOAD = { runs: 20, tasks: 256 } as const;
const C = 'c'.repeat(64);
const session = (n: number) => ['00000000', '0000', '4000', '8000', String(n).padStart(12, '0')].join('-'); // the synthetic all-zero UUID form

/** What the declared load does not exercise (review 2): stated in every result that uses it. */
export const MISSION_LOAD_NOTES = 'Mission state at rest in the same store: no scheduler work after boot (boot reconciliation pauses running runs), no worker '
  + 'launches (T17d), mission journal writes do not compete with hook ingest beyond the boot-time pauses, no report writes to a real repository, the '
  + 'Missions area is not opened (no mission view polling); the check evidence is synthetic (identical bodies). Differences from the baseline within '
  + 'run-to-run noise read as no regression.';

/** Review 1: one more running run (no tasks), added while the app is closed, so the next boot reconciles a running run. */
export async function addRunningRun(dataDir: string, i: number): Promise<void> {
  const s = await openStore({ file: path.join(dataDir, 'xaibo.db'), backupDir: path.join(dataDir, 'backups') });
  try {
    let t = Date.now() - 60_000;
    let n = 0;
    const cmd = () => 'perf-boot-' + i + '-' + (++n);
    const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => t++ });
    const ok = <V>(r: { ok: boolean; value?: V }, what: string): V => { if (!r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value as V; };
    const repoKey = 'repo:perf-boot-' + i;
    const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('synthetic boot run ' + i) }), 'inputs');
    const { runId } = ok(m.createRun({ commandId: cmd(), repoKey, root: 'docs/missions/boot' + i, taskIds: ['T0'], inputsDigest }), 'create');
    approveWithGrant(m, { runId, inputsDigest, cmd, repoKey, now: t });
    ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }), 'start');
  } finally { s.db.close(); }
}

export async function seedMissions(dataDir: string): Promise<{ runs: number; tasks: number; attempts: number; journalRows: number }> {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const s = await openStore({ file: path.join(dataDir, 'xaibo.db'), backupDir: path.join(dataDir, 'backups') });
  try {
    let t = Date.now() - 3600_000;
    let n = 0;
    const cmd = () => 'perf-' + (++n);
    const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => t++ });
    const ok = <V>(r: { ok: boolean; value?: V; code?: string }, what: string): V => { if (!r.ok) throw new Error(what + ': ' + JSON.stringify(r)); return r.value as V; };
    let tasks = 0, attempts = 0;
    for (let i = 0; i < MISSION_LOAD.runs; i++) {
      const taskIds = Array.from({ length: i === 0 ? MISSION_LOAD.tasks : 3 }, (_, k) => 'T' + k);
      const repoKey = 'repo:perf-' + i;
      const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('synthetic perf mission ' + i) }), 'inputs');
      const { runId } = ok(m.createRun({ commandId: cmd(), repoKey, root: 'docs/missions/m' + i, taskIds, inputsDigest }), 'create');
      tasks += taskIds.length;
      if (i % 4 === 3) continue; // a quarter stay drafts
      approveWithGrant(m, { runId, inputsDigest, cmd, repoKey, now: t });
      ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }), 'start');
      if (i === 0) {
        for (const taskId of taskIds) { // every task: claimed, launched, ended, awaiting evidence, with check evidence
          ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }), 'ready');
          ok(m.claim({ commandId: cmd(), runId, taskId, paths: ['src/' + taskId + '.ts'] }), 'claim');
          const attemptId = ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal: 'xaibo-author-1', worktree: 'w-' + taskId, contractDigest: C }), 'intent').attemptId;
          ok(m.transitionAttempt({ ...bindFirst(m, attemptId), commandId: cmd(), attemptId, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 99, session: session(++attempts) }), 'launched');
          ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'running', actor: 'service' }), 'running');
          ok(m.transitionAttempt({ commandId: cmd(), attemptId, to: 'ended', actor: 'supervisor' }), 'ended');
          ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'awaiting-evidence', actor: 'service' }), 'awaiting');
          ok(m.recordEvidence({ commandId: cmd(), attemptId, kind: 'check', digest: 'd'.repeat(64), body: JSON.stringify({ snapshotDigest: 'e'.repeat(64), ok: true, commands: [{ id: 'm' + '0'.repeat(16), exit: 0, cut: false }] }) }), 'evidence');
        }
      } else if (i % 4 === 1) ok(m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service', reason: 'threshold' }), 'pause');
      else if (i % 4 === 2) { ok(m.transitionRun({ commandId: cmd(), runId, to: 'stopping', actor: 'service' }), 'stopping'); ok(m.transitionRun({ commandId: cmd(), runId, to: 'stopped', actor: 'service' }), 'stopped'); }
    }
    const journalRows = Number((s.db.prepare('SELECT count(*) AS n FROM mission_journal').get() as { n: number }).n);
    return { runs: MISSION_LOAD.runs, tasks, attempts, journalRows };
  } finally { s.db.close(); }
}
