// XAIBO-PROD-652 (V1M-T15g; design .handoff/v1m-t15g-design.md v2 B/D and its security review): main's run loop, author and verifier leg.
// One serial drive per run (a second drive joins the first; worker cap 1, D-M-04). Per task: preflight (the verifier can run at all, so no
// author is paid for a task the verifier must refuse) -> start (approved runs) -> watch -> author lease -> the service's next intent ->
// per-lease ACEs -> bindLaunch -> bindAttempt -> launchAttempt (never a spawn before the binding is journaled: D-M-13) -> the end (bounded)
// -> author stop (memoized per lease) -> ACE revoke (the read-back is the authority) -> the verifier in main -> checked / verify-<reason>.
// Anything that fails abandons the intent or parks the task through the service; the service's sweep finishes what a crash left.
import path from 'node:path';
import { launchAttempt } from './launch.ts';
import type { AuthoritySupervisor, LiveSpend, PendingEnds, RunWatches } from './authority.ts';
import { CANARIES, createCheckRunner, readContainment, type CheckSupervisor } from './checks.ts';
import type { Aces } from './aces.ts';
import type { MissionPort } from '../../service/missions/port.ts';
import { infraDigest, pairDigest, runCheckDigest, splitConfig } from '../../service/missions/checks.ts';
import { verify } from '../../service/missions/verification.ts';
import type { Lease } from './supervisor.ts';

type Code = { code: string };
/** Failures of one task (its intent is abandoned or its task parked by the next sweep); anything else ends the drive. */
// re-review L: environment-wide refusals (models, contract/exe/launcher/managed changes) are not here; they end the drive at once
const LOCAL = new Set(['binding', 'head', 'spawn', 'not-intent', 'paths', 'worktree-link', 'worktree-read', 'worktree-write', 'worktree-symlink', 'too-large', 'invalid']);
type Next = { ok: true; attemptId: string; taskId: string; worktreeId: string; cwd: string; root: string; base: string; head: string; writePaths: string[]; scopeSha: string; prompt: string; managed: string };
type StopR = { ok: true; value: { stopped: boolean; elapsedMs?: number; survivors: string[] } } | { ok: false; code: string };
export type LoopSupervisor = Pick<AuthoritySupervisor, 'blocked' | 'blockRun' | 'inflight' | 'stopRun' | 'leases'> & {
  acquire(c: { runId: string; slot: number; role: 'author' }): Promise<{ ok: true; lease: Lease } | { ok: false; code: string }>;
  stop(id: string, reason: string): Promise<StopR>; launch?: (id: string, c: Record<string, unknown>) => unknown;
};
type Verifier = (c: { runId: string; attemptId: string; author: string; authorStop: { stopped: boolean; survivors: string[] } }) => Promise<{ ok: true; evidenceId: string } | { ok: false; reason: string }>;
const within = <T>(p: Promise<T>, ms: number): Promise<T | null> => {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.catch(() => null), new Promise<null>((r) => { t = setTimeout(() => r(null), ms); })]).finally(() => clearTimeout(t));
};
const settle = async <T>(p: Promise<T>): Promise<T | null> => { try { return await p; } catch { return null; } };

export function createRunLoop(o: {
  port: MissionPort; supervisor: () => LoopSupervisor | null; aces: Pick<Aces, 'pending' | 'grant' | 'revoke'>; watches: Pick<RunWatches, 'watch'>;
  preflight: (plan: { ids: string[]; checkDigest: string }) => Promise<string | null>;
  bind: (c: { cwd: string; paths: string[]; prompt: string; managed: string; binding: Record<string, string> }) => { ok: true; digest: string } | { ok: false; code: string };
  start: Parameters<typeof launchAttempt>[0]['start']; startOptions: () => Record<string, unknown>;
  verifier: Verifier; pending: PendingEnds; live: LiveSpend; now: () => number; newSession: () => string;
  /** Review M6: how long to wait for an author's end (default: the attempt minutes, the stop budget and 30 s). */
  endWaitMs?: (limits: { minutes: number }) => number;
}) {
  const drives = new Map<string, Promise<Code>>();
  // code review H2 / security review H1: one author leg at a time across every run (the ACE record is global and worker cap 1 is global).
  // ponytail: a global lock; per-lease records when concurrent leases are admitted.
  let leg: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => { const p = leg.then(fn); leg = p.catch(() => undefined); return p; };
  async function readyFor(runId: string): Promise<string | null> {
    const plan = await settle(o.port.checkPlan(runId)) as { ok: boolean; ids?: string[]; checkDigest?: string } | null;
    if (!plan?.ok || !Array.isArray(plan.ids) || typeof plan.checkDigest !== 'string') return 'unavailable';
    const r = await o.preflight({ ids: plan.ids, checkDigest: plan.checkDigest }).catch(() => 'failed'); // security review M2: a throw is not ready
    return r === null ? null : 'verifier-unavailable';
  }
  /** One task, from the author lease to the verifier's outcome; 'next' means the drive may continue. */
  async function task(runId: string, sup: LoopSupervisor): Promise<string> {
    const acq = await sup.acquire({ runId, slot: 0, role: 'author' });
    if (!acq.ok) return acq.code;
    const lease = acq.lease;
    const stops = new Map<string, Promise<StopR>>(); // review L17: the monitor's stop and ours are one
    const stopOnce = (id: string, why: string) => { let p = stops.get(id); if (!p) { p = sup.stop(id, why); stops.set(id, p); } return p; };
    const wrapped: LoopSupervisor = { ...sup, stop: stopOnce };
    const next = await settle(o.port.nextAttempt({ runId, principal: lease.user })) as Next | { ok: false; code: string } | null;
    if (!next?.ok) { await settle(stopOnce(lease.id, 'idle')); return next ? next.code : 'failed'; }
    let code = 'next';
    let authorStop: { stopped: boolean; survivors: string[] } = { stopped: false, survivors: [] };
    let launched = false;
    try {
      const g = await o.aces.grant({ worktree: next.cwd, root: next.root, user: lease.user, writePaths: next.writePaths });
      if (!g.ok) { await settle(o.port.abandonAttempt(next.attemptId)); return g.code; }
      const binding = { worktreeId: next.worktreeId, base: next.base, head: next.head, principal: lease.user, leaseId: lease.id, attemptId: next.attemptId, session: o.newSession(), scopeSha: next.scopeSha };
      const b = o.bind({ cwd: next.cwd, paths: next.writePaths, prompt: next.prompt, managed: next.managed, binding });
      if (!b.ok) { await settle(o.port.abandonAttempt(next.attemptId)); return 'binding'; }
      // D-M-13: the binding is journaled before anything spawns; a refusal launches nothing
      const ba = await settle(o.port.bindAttempt({ attemptId: next.attemptId, bindingDigest: b.digest }));
      if (!ba?.ok) { await settle(o.port.abandonAttempt(next.attemptId)); return 'binding'; }
      let finished!: () => void;
      const done = new Promise<void>((r) => { finished = r; });
      const l = await launchAttempt({ port: o.port, supervisor: wrapped, runId, leaseId: lease.id, attemptId: next.attemptId, session: binding.session, pending: o.pending, now: o.now, live: o.live,
        start: o.start, onFinished: () => finished(),
        startOptions: { ...o.startOptions(), contract: 'author', cwd: next.cwd, paths: next.writePaths, prompt: next.prompt, binding, approvedManaged: next.managed, intentDigest: b.digest } });
      if (!l.ok) return l.code; // launchAttempt abandoned the intent itself; the sweep parks the task
      launched = true;
      await settle(o.port.taskLaunched(next.attemptId));
      const limits = await settle(o.port.authorize({ runId, action: 'check' }));
      const minutes = limits?.ok ? limits.limits.attempt.minutes : 30;
      const ended = await within(done, o.endWaitMs ? o.endWaitMs({ minutes }) : minutes * 60_000 + 30_000 + 5_000);
      const st = await settle(stopOnce(lease.id, 'ended'));
      authorStop = st?.ok ? { stopped: st.value.stopped, survivors: st.value.survivors } : { stopped: false, survivors: [] };
      if (ended === null) code = 'author-hung';
    } finally {
      await settle(stopOnce(lease.id, 'ended'));
      if (!(await settle(o.aces.revoke()))) code = 'acl-unrevoked';
    }
    if (!launched) return code;
    if (code === 'acl-unrevoked') { await settle(o.port.verifyFailed({ attemptId: next.attemptId, reason: 'acl' })); return code; }
    if (code === 'author-hung') { await settle(o.port.verifyFailed({ attemptId: next.attemptId, reason: 'author-hung' })); return code; }
    const v = await settle(o.verifier({ runId, attemptId: next.attemptId, author: lease.user, authorStop })) ?? { ok: false as const, reason: 'failed' };
    if (v.ok) await settle(o.port.checked(next.attemptId));
    else if (v.reason !== 'not-running') await settle(o.port.verifyFailed({ attemptId: next.attemptId, reason: /^[a-z-]{1,24}$/.test(v.reason) ? v.reason : 'failed' }));
    return 'next';
  }
  async function run(runId: string): Promise<Code> {
    const sup = o.supervisor();
    if (!sup) return { code: 'unprovisioned' };
    if (!(await exclusive(async () => !o.aces.pending() || (await settle(o.aces.revoke())) === true))) return { code: 'acl-unrevoked' }; // review H1: never a lease over leftover entries
    const pre = await readyFor(runId);
    if (pre) return { code: pre };
    const state = await settle(o.port.runState(runId));
    if (state === 'approved') { const s = await settle(o.port.startRun(runId)); if (!s?.ok) return { code: (s as { code?: string } | null)?.code ?? 'failed' }; }
    else if (state !== 'running') return { code: 'not-running' };
    o.watches.watch(runId); // review M9: the watchdog exists before the first lease
    // code review M4: a task-local failure moves on (the next dispatch's sweep parks that task), at most three in a row
    for (let local = 0; ;) {
      if (sup.blocked(runId)) return { code: 'blocked' };
      const again = await readyFor(runId);
      if (again) return { code: again };
      const r = await exclusive(() => task(runId, sup)).catch(() => 'failed');
      if (r === 'next') { local = 0; continue; }
      if (!LOCAL.has(r) || ++local >= 3) return { code: r };
    }
  }
  return {
    /** Code review L5: at boot, leftover entries of a crashed lease are revoked before anything else (inside the author-leg lock). */
    recover: () => exclusive(async () => !o.aces.pending() || (await settle(o.aces.revoke())) === true),
    drive(runId: string): Promise<Code> {
      const cur = drives.get(runId);
      if (cur) return cur;
      const p = run(runId).catch(() => ({ code: 'failed' })).finally(() => drives.delete(runId));
      drives.set(runId, p);
      return p;
    },
  };
}

type Inputs = { ok: true; worktree: string; base: string; head: string; oidFormat: 'sha1' | 'sha256'; writePaths: string[]; checks: { id: string; timeoutSec: number }[]; checkDigest: string;
  checkPrincipals: string[]; entries: { mode: string; oid: string; path: string }[]; next: number | null };
/** Design v2 D: verify in main. Inputs from the service in pages (bounded), the run's bound check digest rebuilt from the installed config
 *  and compared with the grant's before any lease (review H4), the three canaries always, the full authority check before each check
 *  (review M8), the evidence principal the check lease's own user within the grant (review L12). */
export function createMainVerifier(o: {
  port: Pick<MissionPort, 'verifyInputs' | 'checkPlan' | 'attempt' | 'authorize' | 'recordCheckEvidence'>; supervisor: CheckSupervisor & { blocked(runId: string): boolean };
  dataDir: string; root: string; readConfig: () => string | null; containment: () => Promise<{ profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string } | null>;
  ownerUid: number; uidOf: (user: string) => Promise<number | null>;
}): Verifier {
  return async (c) => {
    const pages: Inputs[] = [];
    let total = 0;
    for (let cursor: number | null = 0; cursor !== null;) {
      const p = await settle(o.port.verifyInputs({ attemptId: c.attemptId, cursor })) as Inputs | { ok: false; code: string } | null;
      if (!p?.ok) return { ok: false, reason: p?.code === 'not-running' ? 'not-running' : 'inputs' };
      total += p.entries.length;
      // code review M3/N8: bounded by entries (snapshot.ts maxEntries), always progressing, every page about the same attempt state
      const f = pages[0] ?? p;
      if (total > 50_000 || (p.next !== null && p.next <= cursor) || p.worktree !== f.worktree || p.base !== f.base || p.head !== f.head || p.checkDigest !== f.checkDigest
        || JSON.stringify(p.checks) !== JSON.stringify(f.checks) || JSON.stringify(p.writePaths) !== JSON.stringify(f.writePaths)) return { ok: false, reason: 'inputs' };
      pages.push(p);
      cursor = p.next;
    }
    const first = pages[0]!;
    const plan = await settle(o.port.checkPlan(c.runId)) as { ok: boolean; ids?: string[] } | null;
    const text = o.readConfig();
    if (!plan?.ok || !Array.isArray(plan.ids) || typeof text !== 'string') return { ok: false, reason: 'contract-changed' };
    const split = splitConfig(text);
    const runPairs = plan.ids.map((id) => split.pairs.get(id));
    if (split.problem || runPairs.some((p) => !p) || runCheckDigest(infraDigest(text), runPairs as NonNullable<typeof runPairs[number]>[]) !== first.checkDigest
      || first.checks.some((k) => !split.pairs.has(k.id))) return { ok: false, reason: 'contract-changed' };
    const bound = { infra: infraDigest(text), pairs: Object.fromEntries(first.checks.map((k) => [k.id, pairDigest(split.pairs.get(k.id)!)])) };
    const current = await settle(o.containment());
    const authorUid = await settle(o.uidOf(c.author));
    if (!current || authorUid === null) return { ok: false, reason: 'containment' };
    let user: string | null = null;
    const runner = createCheckRunner({ supervisor: o.supervisor, root: o.root, runId: c.runId, bound, readConfig: o.readConfig, allowed: first.checkPrincipals, onLease: (u) => { user = u; } });
    const r = await verify({
      store: { attempt: (id) => o.port.attempt(id) as never, recordEvidence: (e) => o.port.recordCheckEvidence({ attemptId: e.attemptId, digest: e.digest, body: e.body ?? '' }) as never },
      attemptId: c.attemptId, authorStop: c.authorStop, worktree: first.worktree, head: first.head, base: first.base, oidFormat: first.oidFormat,
      baseTree: pages.flatMap((p) => p.entries), scope: { writePaths: first.writePaths }, checks: first.checks, snapshotRoot: path.join(o.root, 'snapshots'),
      allowedUids: [o.ownerUid, authorUid], identity: { ...current, get principal() { return user ?? 'unavailable'; } }, run: runner, canaries: CANARIES,
      gate: async () => (await settle(o.port.authorize({ runId: c.runId, action: 'check' })))?.ok === true && !o.supervisor.blocked(c.runId),
      containment: { record: readContainment(o.dataDir), current },
    });
    return r.ok && r.evidenceId ? { ok: true, evidenceId: r.evidenceId } : { ok: false, reason: r.ok ? 'journal' : r.reason };
  };
}
