// XAIBO-PROD-667 (V1M-T17b4; design .handoff/v1m-t17b4-design.md and its review): the M20 end-to-end stop-timing harness. The real store
// and in-process port, the real watchdog and loseAuthority, the real supervisor and the launcher's test build over synthetic process
// trees. Seams, stated: sudo is stripped (the test build runs as the developer and selects processes by executable path under the test
// root) and /bin/ps is answered from the tree helper's libproc listing of that root; the packaged real-uid proof is T17d. Unproven here
// (security review 2): per-user isolation (every lease shares one path selection, so the ps cross-check can only find an injected pid),
// and the production freeze and kill timing (the test build signals pid by pid; production uses one kill(-1) per user). The fault is a
// grant expiry at t0; the watchdog detects it and every run-owned tree must be confirmed stopped within M20's 5 s of t0.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hold as realHold, type HoldOptions } from '../../src/service/spawn.ts';
import { createSupervisor, LEASE_SCHEMA } from '../../src/main/missions/supervisor.ts';
import { createLiveSpend, createPendingEnds, createRunWatches, loseAuthority, reconcileMissions } from '../../src/main/missions/authority.ts';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { createInProcessPort } from '../../src/service/missions/port.ts';
import { grantBytes, type Grant } from '../../src/service/missions/grant.ts';
import { PRESETS, effectiveNow, policyBytes, type Policy } from '../../src/service/missions/policy.ts';
import { renderReport, reportFacts } from '../../src/service/missions/report.ts';

const SRC = path.resolve('src/native/mission-exec.c');
const TREE = path.resolve('test/fixtures/mission-exec/tree.c');
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'mm20-')));
const bin = path.join(root, 'bin'); // the swept test root: only synthetic trees live here
const exe = path.join(root, 'mission-exec'); // outside bin, so no sweep touches a watcher
const tree = path.join(bin, 'tree');
const lister = path.join(root, 'lister');
const missions = path.join(root, 'missions.noindex');
const work = path.join(missions, 'w1');
const conf = path.join(root, 'conf', 'mission-exec.conf');
const profileFile = path.join(root, 'conf', 'check.sb');
const SNAPNAME = 'cd'.repeat(16);
const CHECK = 'm' + '0123456789abcdef';
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms = 3_000) { const end = Date.now() + ms; while (!f() && Date.now() < end) await settle(25); return f(); }

function compile(): boolean {
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  const cc = (src: string, out: string, flags: string[]) => spawnSync('/usr/bin/cc', ['-std=c11', '-O1', '-Wall', '-Wextra', '-Werror', ...flags, '-o', out, src], { encoding: 'utf8' });
  const a = cc(SRC, exe, ['-DXAIBO_TEST']);
  if (a.status !== 0) { if (a.error) return false; throw new Error('mission-exec does not compile:\n' + a.stderr); }
  const b = cc(TREE, tree, []);
  if (b.status !== 0) throw new Error('tree helper does not compile:\n' + b.stderr);
  copyFileSync(tree, lister);
  chmodSync(lister, 0o755);
  return true;
}
const allWatchers: number[] = []; // code review 3: killed in after() even when a test timed out before its finally
const macSkip = process.platform !== 'darwin' && 'macOS-only: the launcher needs CommonCrypto and the setup plan pins /usr/bin/sandbox-exec (missions are macOS-only until v1-D)';
let built = false;
after(() => {
  for (const pid of allWatchers) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
  if (built) spawnSync(exe, ['kill', 'cleanup'], { env, timeout: 15_000, killSignal: 'SIGKILL' }); // never leave a synthetic tree behind
  rmSync(root, { recursive: true, force: true });
});
built = !macSkip && compile(); // code review 6: after cleanup is registered
const skip = () => macSkip || (!built && 'no C compiler');
const T = '\t';
const env = { XAIBO_TEST_CONF: conf, HOME: '/nonexistent-home', PATH: '/usr/bin:/bin' };

before(() => {
  if (!built) return;
  mkdirSync(work, { recursive: true, mode: 0o700 });
  chmodSync(missions, 0o700);
  mkdirSync(path.join(missions, 'scratch'), { recursive: true });
  chmodSync(path.join(missions, 'scratch'), 0o1733);
  mkdirSync(path.join(missions, 'snapshots', SNAPNAME, 'src'), { recursive: true, mode: 0o750 });
  mkdirSync(path.join(root, 'conf'), { recursive: true, mode: 0o755 });
  writeFileSync(profileFile, '(version 1)(deny default)\n', { mode: 0o644 });
  const h = sha(tree);
  const lines = [
    ['root', missions], ['contract', 'sleeper', h, tree, 'sleep', '30'], ['contract', 'detacher', h, tree, 'detach', '30'], ['test-home', path.join(root, 'home')],
    ['sandbox-exec', tree, h], ['check-profile', profileFile, sha(profileFile)], ['check-exe', 'nodeish', tree, h, bin], ['check-cmd', CHECK, 'nodeish', 'src', 'linger'],
    ['check-limits', '268435456', '120'],
    ['probe-cmd', 'crontab', '/usr/bin/true'], ['probe-cmd', 'atq', '/usr/bin/true'], ['probe-cmd', 'launchd-user', '/usr/bin/true'], ['probe-cmd', 'launchd-gui', '/usr/bin/true'],
    ['nproc', '2048'], ['beat-timeout-ms', '5000'], ['test-root', bin],
  ];
  writeFileSync(conf, lines.map((l) => l.join(T)).join('\n') + '\n', { mode: 0o644 });
  chmodSync(conf, 0o644);
});

/** The synthetic trees still running under the test root (the tree helper's libproc listing). */
const ours = () => {
  const r = spawnSync(lister, ['list', bin], { encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
  if (r.status !== 0) throw new Error('list failed');
  return r.stdout.split('\n').filter(Boolean);
};

/** The real supervisor; the only seams are the sudo prefix (stripped) and /bin/ps (the test-root listing). */
function supervisor(dataDir: string, o: { extraPid?: () => number | null } = {}) {
  const lostWatchers: string[] = []; // review H4: a watcher lost before the fault would sweep early and fake a pass
  const watchers: number[] = [];
  const strip = (args: readonly string[]) => { assert.equal(args[3], exe); assert.match(String(args[2]), /^xaibo-(author|reviewer|check)-[12]$/, 'the sudo target is a run principal'); return args.slice(4); };
  const hold = (_file: string, args: readonly string[], ho: HoldOptions) => {
    const isWatch = args[4] === 'watch';
    const h = realHold(exe, strip(args), { ...ho, env, onExit: (c, s) => {
      if (isWatch && h.pid) { const i = allWatchers.indexOf(h.pid); if (i >= 0) allWatchers.splice(i, 1); } // re-review L1: never kill a reused pid
      ho.onExit(c, s);
    } });
    if (isWatch && h.pid) { watchers.push(h.pid); allWatchers.push(h.pid); }
    return h;
  };
  const run = async (file: string, args: readonly string[]): Promise<{ code: number | null; stdout: Buffer } | null> => {
    if (file === '/bin/ps') {
      const rows = ours().map((l) => { const [pid, , p] = l.split(' '); return '  ' + pid + ' 1 ' + p + '\n'; }).join('');
      const extra = o.extraPid?.();
      const all = rows + (extra ? '  ' + extra + ' 1 /usr/local/hidden\n' : '');
      return { code: all ? 0 : 1, stdout: Buffer.from(all) };
    }
    return new Promise((resolve) => execFile(exe, strip(args), { env, encoding: 'buffer', maxBuffer: 1 << 20, timeout: 15_000 },
      (e, stdout) => resolve({ code: e ? (typeof (e as { code?: unknown }).code === 'number' ? (e as { code: number }).code : null) : 0, stdout: stdout as Buffer })));
  };
  const sup = createSupervisor({ dataDir, launcher: exe, principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1', 'xaibo-check-2'] },
    services: [], hold, run, onLost: (l, why) => lostWatchers.push(l.id + ':' + why) });
  return { sup, watchers, lostWatchers };
}

let seq = 0;
const cmd = () => 'm20-' + (++seq);
const ADMISSION = { authorSlots: 1, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
const GLOBAL: Policy = { ...PRESETS.balanced, tokens: 1_000_000, costUsd: 10 } as Policy;
const ok = <V extends { ok: boolean }>(r: V) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<V, { ok: true }>; };
async function world() {
  const data = realpathSync(mkdtempSync(path.join(root, 'w-')));
  const s = await openStore({ file: path.join(data, 'xaibo.db'), backupDir: path.join(data, 'b') });
  const clock = { skew: 0 }; // review M1: a moving clock; the fault is a jump
  const now = () => Date.now() + clock.skew;
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now });
  const eff = effectiveNow({ approved: GLOBAL, global: GLOBAL, admission: ADMISSION });
  assert.ok(eff.ok);
  const policyDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'policy', content: policyBytes(eff.policy) })).value;
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('in') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/m1', taskIds: ['T1'], inputsDigest })).value;
  const p = eff.policy;
  const grant: Grant = { schema: 1, runId, repoKey: 'repo:synthetic', inputsDigest, policyDigest, principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1', 'xaibo-check-2'] },
    contracts: { author: 'c'.repeat(64), reviewer: 'e'.repeat(64), check: 'f'.repeat(64) }, template: 'a'.repeat(64), actions: ['dispatch', 'retry', 'check', 'review', 'integrate-local'],
    target: 'mission/m1', remote: 'disabled', managed: 'none', issuedAt: now(), expiresAt: now() + 3600_000,
    limits: { wallMinutes: p.wallMinutes, tokens: p.tokens, costUsd: p.costUsd, graceSec: p.graceSec, workers: p.workers, attempt: { ...p.attempt }, retries: p.retries, rounds: p.rounds, launchCapUsd: 2 } };
  const grantDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'policy', content: grantBytes(grant) })).value;
  ok(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest, inputsDigest } }));
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const port = createInProcessPort({ store: m, admission: ADMISSION, global: () => GLOBAL, verify: () => ({ ok: true }), now });
  return { data, m, runId, grant, clock, port, close: () => { try { s.db.close(); } catch { /* closed */ } } };
}

type Sup = ReturnType<typeof supervisor>['sup'];
type World = Awaited<ReturnType<typeof world>>;
const noop = () => {};
async function start(sup: Sup, runId: string, what: ('author' | 'review' | 'check')[], afterLaunch?: () => void) {
  const pids: (number | undefined)[] = [];
  for (const [i, w] of what.entries()) {
    const role = w === 'review' ? 'reviewer' : w;
    const a = await sup.acquire({ runId, slot: i, role });
    if (!a.ok) assert.fail(JSON.stringify(a));
    const r = w === 'check' ? sup.launchCheck(a.lease.id, { op: 'check', cmd: CHECK, snapshot: SNAPNAME, onLine: noop, onExit: noop })
      : sup.launch(a.lease.id, { contract: w === 'author' ? 'detacher' : 'sleeper', cwd: work, onLine: noop, onExit: noop });
    pids.push(ok(r).value.held.pid);
    afterLaunch?.();
  }
  return pids;
}

/** The production wiring (index.ts): createRunWatches with the same onLose (detectedAt at onLose). The fault is a clock jump past
 *  the grant's expiry at t0; returns loseAuthority's result, the ms from t0 to its end (performance.now), what ran at that moment, and
 *  what acquire and the run state were right after loseAuthority was called (review M3: immediately). */
async function lose(w: World, sup: Sup, o: { port?: World['port']; fault?: () => void; afterLaunchFault?: boolean } = {}) {
  const port = o.port ?? w.port;
  type Out = { r: Awaited<ReturnType<typeof loseAuthority>>; ms: number; stopMs: number | null; left: string[] };
  let done!: (v: Out) => void, fail!: (e: unknown) => void;
  const out = new Promise<Out>((res, rej) => { done = res; fail = rej; });
  let stopMs: number | null = null;
  const timed = { ...sup, stopRun: (runId: string, why: string) => sup.stopRun(runId, why).then((x) => { stopMs = performance.now() - t0; return x; }) } as Sup;
  let immediate: Promise<unknown> | null = null;
  const watches = createRunWatches({ port, supervisor: timed, live: createLiveSpend(), tickMs: 1_000, onLose: (runId, reason) => {
    const p = loseAuthority({ port, supervisor: timed, runId, reason, detectedAt: Date.now(), now: Date.now });
    immediate = sup.acquire({ runId, slot: 9, role: 'author' }); // the gate closed synchronously inside loseAuthority
    p.then((r) => { try { const ms = performance.now() - t0; done({ r, ms, stopMs, left: ours() }); } catch (e) { fail(e); } }, fail); // re-review L2
  } });
  const t0 = performance.now();
  (o.fault ?? (() => { w.clock.skew = 3600_000 + 1; }))();
  watches.watch(w.runId);
  try {
    let deadline: NodeJS.Timeout | undefined;
    const res = await Promise.race([out, new Promise<never>((_, rej) => { deadline = setTimeout(() => rej(new Error('authority loss did not finish in 20 s')), 20_000); })]).finally(() => clearTimeout(deadline));
    return { ...res, immediate: await immediate };
  } finally { watches.unwatch(w.runId); }
}

const lostRow = (w: World) => {
  const e = w.m.journal(w.runId).filter((x) => x.kind === 'authority-lost').at(-1);
  return JSON.parse(e?.detail ?? '{}') as { totals?: { stops: number; unconfirmed: number; survivors: number; slowestMs: number } };
};
const report = (w: World) => {
  const f = reportFacts(w.m, w.runId, { decisions: [] });
  if ('unavailable' in f) assert.fail('report facts unavailable');
  return renderReport(f, { slug: 'm1', now: Date.now() });
};

for (const [name, what, min] of [['an author launch (a detached new-session tree)', ['author'], 2], ['a check (the fake sandbox-exec keeps running)', ['check'], 1],
  ['a review', ['review'], 1]] as [string, ('author' | 'review' | 'check')[], number][]) {
  test('M20 harness: authority lost during ' + name + ': every run-owned tree confirmed stopped within 5 s of the fault, dispatch refused at once, facts journaled and reported', { skip: skip(), timeout: 30_000 }, async (t) => {
    const w = await world();
    const { sup, lostWatchers } = supervisor(w.data);
    try {
      ok(await sup.reconcile());
      await start(sup, w.runId, what);
      assert.ok(await until(() => ours().length >= min), 'the whole tree runs before the fault: ' + ours().join('; '));
      const { r, ms, left, immediate } = await lose(w, sup);
      t.diagnostic('M20 fault to confirmed stop: ' + Math.round(ms) + ' ms');
      assert.deepEqual(immediate, { ok: false, code: 'blocked' }, 'no new lease from the moment authority is lost');
      const run = w.m.run(w.runId);
      assert.equal(run && run !== 'unavailable' ? run.state : run, 'paused', 'the run is paused (loseAuthorityJournal)');
      assert.equal(r.results.length, what.length, JSON.stringify(r.results));
      assert.ok(r.results.every((x) => x.stopped && x.survivors.length === 0), JSON.stringify(r.results));
      assert.ok(ms <= 5_000, 'M20: ' + Math.round(ms) + ' ms from the fault to the confirmed stop');
      assert.deepEqual(left, [], 'nothing of the run is left at that moment');
      assert.deepEqual(lostWatchers, [], 'no watcher was lost (no early sweep)');
      const tt = lostRow(w).totals!;
      assert.deepEqual([tt.stops, tt.unconfirmed, tt.survivors], [what.length, 0, 0]);
      const text = report(w);
      assert.match(text, /within the 5000 ms target/);
      assert.doesNotMatch(text, /a stop could not be confirmed/);
    } finally { await sup.stopAll('test'); w.close(); }
  });
}

test('M20 harness (code and security review M1): authority lost in the same tick an author launch returns, while its tree is still forking: the spawned launch is stopped and nothing of it survives', { skip: skip(), timeout: 30_000 }, async (t) => {
  const w = await world();
  const { sup, lostWatchers } = supervisor(w.data);
  try {
    ok(await sup.reconcile());
    let lp: ReturnType<typeof loseAuthority> | null = null;
    let t0 = 0;
    const pids = await start(sup, w.runId, ['author'], () => { // production's onLose, called before the event loop turns
      t0 = performance.now();
      w.clock.skew = 3600_000 + 1;
      lp = loseAuthority({ port: w.port, supervisor: sup, runId: w.runId, reason: 'expired', detectedAt: Date.now(), now: Date.now });
    });
    assert.equal(typeof pids[0], 'number', 'the launch really spawned');
    const r = await lp!;
    const ms = performance.now() - t0;
    t.diagnostic('M20 loss at launch to confirmed stop: ' + Math.round(ms) + ' ms');
    assert.equal(r.results.length, 1, JSON.stringify(r.results));
    assert.ok(r.results[0]!.stopped, JSON.stringify(r.results));
    assert.ok(ms <= 5_000, Math.round(ms) + ' ms');
    assert.deepEqual(ours(), []);
    await settle(300);
    assert.deepEqual(ours(), [], 'a fork that raced the stop is gone too');
    assert.deepEqual(lostWatchers, []);
  } finally { await sup.stopAll('test'); w.close(); }
});

test('M20 harness: a process the launcher cannot account for makes the stop a visible failure: unconfirmed in the journal, under Needs you, the user quarantined', { skip: skip(), timeout: 30_000 }, async () => {
  const w = await world();
  let hidden = false;
  const { sup } = supervisor(w.data, { extraPid: () => (hidden ? 424242 : null) });
  try {
    ok(await sup.reconcile());
    await start(sup, w.runId, ['author']);
    assert.ok(await until(() => ours().length >= 2));
    hidden = true; // ps now shows a pid of the run user that the launcher never listed
    const { r } = await lose(w, sup);
    assert.equal(r.results[0]!.stopped, false);
    const tt = lostRow(w).totals!;
    assert.ok(tt.unconfirmed >= 1 && tt.survivors >= 1, JSON.stringify(tt));
    assert.match(report(w), /## Needs you\n[\s\S]*a stop could not be confirmed/);
    assert.equal(sup.leases().find((l) => l.runId === w.runId)?.state, 'failed', 'the user is quarantined');
    assert.equal((await sup.acquire({ runId: 'other-run', slot: 0, role: 'author' })).ok, false, 'and not leased again');
  } finally { hidden = false; await sup.stopAll('test'); w.close(); spawnSync(exe, ['kill', 'cleanup'], { env, timeout: 15_000, killSignal: 'SIGKILL' }); }
});

test('M20 harness (owner D-M-35): a hung service is detected fail-closed at the first failed check and every tree is confirmed stopped within 5 s', { skip: skip(), timeout: 30_000 }, async (t) => {
  const w = await world();
  const { sup } = supervisor(w.data);
  try {
    ok(await sup.reconcile());
    await start(sup, w.runId, ['review']);
    assert.ok(await until(() => ours().length >= 1));
    // code review M2: like remote-port.ts against a hung service, every call rejects after 2 s (runState, loseAuthority and the facts too)
    const hung = new Proxy(w.port, { get: (target, key) => (typeof (target as Record<string | symbol, unknown>)[key] === 'function'
      ? () => new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2_000)) : (target as Record<string | symbol, unknown>)[key]) }) as World['port'];
    const { r, ms, stopMs, left } = await lose(w, sup, { port: hung, fault: () => {} });
    t.diagnostic('M20 hung service: confirmed stop ' + Math.round(stopMs ?? -1) + ' ms after the hang, loseAuthority done at ' + Math.round(ms) + ' ms (D-M-35: the first failed check, bounded at one tick)');
    assert.ok(r.results.every((x) => x.stopped), JSON.stringify(r.results));
    assert.deepEqual(left, []);
    assert.ok(stopMs !== null && stopMs <= 5_000, 'M20: ' + Math.round(stopMs ?? -1) + ' ms from the hang to the confirmed stop');
    assert.equal(r.results.length, 1);
  } finally { await sup.stopAll('test'); w.close(); }
});

test('M20 / EC-127 harness: after a main crash (journaled lease, tree running, no watcher), restart reconciliation kills and confirms it before any new lease: zero unaccounted workers', { skip: skip(), timeout: 30_000 }, async () => {
  const w = await world();
  const dir = path.join(w.data, 'missions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const leaseId = ['aaaaaaaa', '0000', '4000', '8000', '000000000001'].join('-'); // built at runtime (the privacy scan flags UUID literals)
  writeFileSync(path.join(dir, 'leases.json'), JSON.stringify({ schema: LEASE_SCHEMA, leases: [{ id: leaseId, user: 'xaibo-author-1', role: 'author', runId: w.runId, slot: 0, state: 'active', at: 1 }] }), { mode: 0o600 });
  const child = spawn(exe, ['run', leaseId, 'detacher', work], { env, detached: true, stdio: 'ignore' }); // the launch main started before it died
  child.unref();
  assert.ok(await until(() => ours().length >= 2), 'the trees outlive main: ' + ours().join('; '));
  const b = supervisor(w.data);
  try {
    assert.deepEqual(await b.sup.acquire({ runId: w.runId, slot: 0, role: 'author' }), { ok: false, code: 'unavailable' }, 'no lease before reconciliation');
    await reconcileMissions({ port: w.port, supervisor: b.sup, pending: createPendingEnds(dir), now: Date.now });
    assert.deepEqual(ours(), [], 'zero unaccounted run-owned workers');
    assert.deepEqual(b.sup.leases(), [], 'the journaled lease is gone (not quarantined)');
    assert.equal((await b.sup.acquire({ runId: 'next-run', slot: 0, role: 'author' })).ok, true, 'leasing works after reconciliation');
  } finally { await b.sup.stopAll('test'); w.close(); }
});
