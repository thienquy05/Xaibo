// XAIBO-PROD-650 (V1M-T15e; design .handoff/v1m-t15e-design.md v2 and its security review; caps D-M-16): the owner setup plan (commands
// shown only; the Claude binary and the config installed root-owned by the owner), the write-once owner-confirmed services baseline,
// admission on every service ready (supervisor first, reconcile, then admit with the leased users; the service always receives an
// admission), the installed config checked byte for byte, the supervisor created once, and main's approval facts (null until every
// contract exists; caps are the D-M-16 constants). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAPS, CLAUDE_BIN, createProvision, readRecord, setupPlan, writeRecord } from '../../src/main/missions/provision.ts';
import { CONFIG_PATH, MISSION_ROOT, XAIBO_SUPPORT } from '../../src/main/missions/setup.ts';
import { CLAUDE_VERSION } from '../../src/main/missions/claude.ts';
import { createMissionRuntime } from '../../src/main/missions/runtime.ts';
import { createLiveSpend, createPendingEnds, createStopMarks } from '../../src/main/missions/authority.ts';
import { tempDir } from '../helpers/tmp.ts';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const NO = { authorSlots: 0, reviewerPrincipal: false, checkPrincipal: false, verified: [] };
const OK_ADMISSION = { authorSlots: 1, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
const LABELS = ['com.apple.cfprefsd.xpc.agent', 'com.apple.trustd.agent'];
const CLAUDE_BYTES = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('claude-bytes')]);

function files() {
  const dir = realpathSync(tempDir('xpv-'));
  const home = join(dir, 'home'), data = join(dir, 'data'), resources = join(dir, 'res');
  for (const d of [home, data, join(resources, 'bin')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(resources, 'bin', 'mission-exec'), 'launcher-bytes');
  const claude = join(dir, 'claude-bin');
  writeFileSync(claude, CLAUDE_BYTES);
  const read = (p: string) => { try { return readFileSync(p); } catch { return null; } };
  const installed = { bytes: null as Buffer | null, rootOwned: true };
  const inspect = (p: string) => { const b = p === CLAUDE_BIN ? installed.bytes : read(p); return b ? { sha: sha(b), macho: [0xcffaedfe, 0xcafebabe, 0xfeedfacf, 0xbebafeca].includes(b.readUInt32BE(0)), rootOwned: p === CLAUDE_BIN ? installed.rootOwned : false } : null; };
  const plan = (claudeInfo: { executable: string; version: string | null } | null = { executable: claude, version: CLAUDE_VERSION }) =>
    setupPlan({ home, dataDir: data, resources, owner: 'fixture', claude: claudeInfo, read, inspect, realpath: realpathSync });
  return { dir, home, data, resources, claude, plan, installed, inspect, read };
}

test('setupPlan: refuses without the bundled launcher or the pinned Claude; otherwise drafts the config with the D-M-16 caps, the root-owned Claude path, user prefixes and the owner-path order, written 0600, and commands that install both (review 1, 12)', () => {
  const f = files();
  assert.deepEqual(f.plan(null), { ok: false, code: 'claude-missing' });
  assert.deepEqual(f.plan({ executable: f.claude, version: '0.0.1' }), { ok: false, code: 'claude-version' });
  const p = f.plan();
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(CLAUDE_BIN, XAIBO_SUPPORT + '/bin/claude-' + CLAUDE_VERSION);
  assert.equal(p.launcherSha256, sha('launcher-bytes'));
  assert.equal(p.claudeSha256, sha(CLAUDE_BYTES));
  assert.deepEqual(p.ownerPaths, [f.home, join(f.home, '.claude'), join(f.home, '.codex'), f.data]);
  const lines = p.configDraft.split('\n');
  const author = lines.find((l) => l.startsWith('contract\tclaude-author\t'))!.split('\t');
  assert.deepEqual(author.slice(0, 4), ['contract', 'claude-author', sha(CLAUDE_BYTES), CLAUDE_BIN]);
  assert.equal(author[author.indexOf('--max-budget-usd') + 1], '1.00');
  const reviewer = lines.find((l) => l.startsWith('contract\tclaude-reviewer\t'))!.split('\t');
  assert.equal(reviewer[reviewer.indexOf('--max-budget-usd') + 1], '0.50');
  assert.ok(lines.includes('contract-user\tclaude-author\txaibo-author-') && lines.includes('contract-user\tclaude-reviewer\txaibo-reviewer-'));
  assert.ok(lines.includes('root\t' + MISSION_ROOT));
  assert.ok(lines.includes('owner-path\t1\t' + f.home) && lines.includes('owner-path\t4\t' + f.data));
  assert.equal(readFileSync(p.draftPath, 'utf8'), p.configDraft);
  assert.equal(statSync(p.draftPath).mode & 0o777, 0o600);
  const all = p.commands.setup.join('\n');
  assert.ok(all.includes("'" + f.claude + "' '" + CLAUDE_BIN + "'"), 'the pinned Claude is installed root-owned');
  assert.ok(all.includes("'" + p.draftPath + "' '" + CONFIG_PATH + "'"));
  assert.deepEqual(setupPlan({ home: f.home, dataDir: f.data, resources: join(f.dir, 'nowhere'), owner: 'fixture', claude: { executable: f.claude, version: CLAUDE_VERSION }, read: () => null, inspect: f.inspect, realpath: realpathSync }), { ok: false, code: 'no-launcher' });
  assert.deepEqual(setupPlan({ home: f.home, dataDir: f.data, resources: f.resources, owner: 'Bad Owner', claude: { executable: f.claude, version: CLAUDE_VERSION }, read: f.read, inspect: f.inspect, realpath: realpathSync }), { ok: false, code: 'setup-invalid' });
  writeFileSync(f.claude, '#!/usr/bin/env node\n');
  assert.deepEqual(f.plan(), { ok: false, code: 'claude-unsupported' }, 'code review 4: an npm shim cannot run under the launcher');
});

test('record: write-once, validated on read (Apple labels only, sorted, unique, <= 64) (review 4, 5)', () => {
  const f = files();
  assert.equal(readRecord(f.data), null);
  assert.equal(writeRecord(f.data, LABELS), true);
  assert.deepEqual(readRecord(f.data), { services: LABELS });
  assert.equal(writeRecord(f.data, LABELS), false, 'write-once');
  for (const bad of [['com.evil.job'], [...LABELS].reverse(), [LABELS[0], LABELS[0]], Array.from({ length: 65 }, (_, i) => 'com.apple.x' + String(i).padStart(3, '0'))]) {
    writeFileSync(join(f.data, 'missions', 'setup.json'), JSON.stringify({ schema: 1, services: bad }));
    assert.equal(readRecord(f.data), 'invalid', JSON.stringify(bad).slice(0, 60));
  }
});

function world(o: { planFail?: { v: boolean }; confirmMs?: number; holdFirstAdmit?: Promise<void>; launcher?: boolean; record?: boolean; config?: 'match' | 'other' | 'none'; exe?: 'match' | 'missing'; admit?: (s: any) => any; probe?: string[] | null; contracts?: string[] } = {}) {
  const f = files();
  const p = f.plan();
  assert.ok(p.ok);
  if (o.record) writeRecord(f.data, LABELS);
  const cfg = { v: o.config ?? 'match' };
  const calls: string[] = [];
  const sent: unknown[] = [];
  const sups: { leases: () => { user: string; state: string }[] }[] = [];
  const leases: { user: string; state: string }[] = [];
  const runtime = { set: 0, booted: 0, setSupervisor(s: unknown) { calls.push('setSupervisor'); this.set++; void s; }, async boot() { calls.push('boot'); this.booted++; return null; } };
  const admitDefault = (s: any) => ({ admission: OK_ADMISSION, admitted: s.principals, problems: [] as { user?: string; code: string }[] });
  const dialogs: unknown[] = [];
  let t = 0;
  const pv = createProvision({
    dataDir: f.data, ownerUid: 501, plan: async () => (o.planFail?.v ? { ok: false as const, code: 'claude-version' } : p),
    launcherPresent: () => o.launcher ?? true,
    readConfig: () => (cfg.v === 'none' ? null : cfg.v === 'other' ? p.configDraft + 'daemon\t/tmp/extra\n' : p.configDraft),
    inspect: () => (o.exe === 'missing' ? null : { sha: sha(CLAUDE_BYTES), macho: true, rootOwned: true }),
    admit: async (s) => { calls.push('admit:' + JSON.stringify(s.leased ?? [])); if (o.holdFirstAdmit && calls.filter((c) => c.startsWith('admit')).length === 1) await o.holdFirstAdmit; return (o.admit ?? admitDefault)(s); },
    probeLabels: async () => o.probe === undefined ? LABELS : o.probe,
    makeSupervisor: (x) => { calls.push('makeSupervisor:' + x.principals.author.join()); const s = { leases: () => leases }; sups.push(s); return s as never; },
    runtime, send: (a) => { sent.push(a); },
    confirm: async (d) => { dialogs.push(d); t += o.confirmMs ?? 1000; return true; }, now: () => t,
    readContract: (id) => ((o.contracts ?? ['claude-author', 'claude-reviewer']).includes(id) ? { line: 'contract\t' + id } : null),
    managed: () => 'none',
  });
  return { f, p, pv, calls, sent, sups, leases, runtime, dialogs, cfg, advance: (ms: number) => { t += ms; } };
}

test('ready: no launcher -> needs-setup, no record -> needs-baseline, a changed config or Claude binary -> problems; each still sends NO_ADMISSION and builds no supervisor (review 3, 6, 14)', async () => {
  for (const [o, state, problem] of [[{ launcher: false }, 'needs-setup', null], [{}, 'needs-baseline', null], [{ record: true, config: 'other' }, 'problems', 'config-changed'],
    [{ record: true, config: 'none' }, 'problems', 'config-changed'], [{ record: true, exe: 'missing' }, 'problems', 'claude-changed']] as const) {
    const w = world(o as never);
    await w.pv.ready();
    const st = await w.pv.status();
    assert.equal(st.state, state, JSON.stringify(o));
    if (problem) assert.deepEqual(st.problems, [problem]);
    assert.equal(st.preview, true, 'review 13');
    assert.deepEqual(w.sent, [NO, NO], 'only NO_ADMISSION was sent');
    assert.equal(w.sups.length, 0);
    assert.equal(w.pv.facts(), null);
  }
});

test('ready with a record: supervisor once from the configured principals, reconcile, then admit with the leased users, and the clean admission is sent (review 2, 7)', async () => {
  const w = world({ record: true });
  w.leases.push({ user: 'xaibo-author-1', state: 'active' });
  await w.pv.ready();
  assert.deepEqual(w.calls, ['admit:[]', 'makeSupervisor:xaibo-author-1', 'setSupervisor', 'boot', 'admit:["xaibo-author-1"]']);
  assert.deepEqual(w.sent, [NO, OK_ADMISSION]);
  assert.equal((await w.pv.status()).state, 'admitted');
  await w.pv.ready();
  assert.equal(w.sups.length, 1, 'never a second supervisor');
  assert.equal(w.runtime.set, 1);
});

test('a stale lease after a crash: user-level contamination still builds the supervisor so reconcile can sweep it; a global launcher problem builds none (review 2)', async () => {
  let n = 0;
  const w = world({ record: true, admit: (s: any) => (++n === 1 ? { admission: NO, admitted: { author: [], reviewer: [], check: [] }, problems: [{ user: 'xaibo-author-1', code: 'contaminated' }] } : { admission: OK_ADMISSION, admitted: s.principals, problems: [] }) });
  await w.pv.ready();
  assert.equal(w.sups.length, 1);
  assert.deepEqual(w.calls.filter((c) => c === 'boot' || c.startsWith('admit')), ['admit:[]', 'boot', 'admit:[]'], 'reconcile before the clean admission');
  assert.deepEqual(w.sent.at(-1), OK_ADMISSION);
  const g = world({ record: true, admit: () => ({ admission: NO, admitted: { author: [], reviewer: [], check: [] }, problems: [{ code: 'launcher-hash' }] }) });
  await g.pv.ready();
  assert.equal(g.sups.length, 0);
  assert.deepEqual(g.sent.at(-1), NO, 'not admitted: NO_ADMISSION');
  assert.deepEqual((await g.pv.status()).problems, ['launcher-hash']);
});

test('baseline: captured from probes, admitted with the candidate, written only after the native confirm; write-once; an unclean probe is refused (review 4, 11)', async () => {
  const w = world();
  await w.pv.ready();
  const r = await w.pv.baseline();
  assert.equal(r.status, 'ok', JSON.stringify(r));
  assert.equal(w.dialogs.length, 1);
  const d = w.dialogs[0] as { buttons: string[]; defaultId: number; detail: string };
  assert.deepEqual([d.buttons[0], d.defaultId], ['Cancel', 0]);
  assert.ok(LABELS.every((l) => d.detail.includes(l)));
  assert.deepEqual(readRecord(w.f.data), { services: LABELS });
  assert.equal((await w.pv.status()).state, 'admitted');
  assert.deepEqual(await w.pv.baseline(), { status: 'refused', code: 'baseline-exists' });
  const u = world({ probe: null });
  await u.pv.ready();
  assert.deepEqual(await u.pv.baseline(), { status: 'refused', code: 'baseline-unclean' });
  assert.equal(readRecord(u.f.data), null);
  const bad = world({ admit: () => ({ admission: NO, admitted: { author: [], reviewer: [], check: [] }, problems: [{ user: 'xaibo-check-1', code: 'persistence' }] }) });
  await bad.pv.ready();
  assert.equal((await bad.pv.baseline()).status, 'locked');
  assert.equal(readRecord(bad.f.data), null, 'never baseline a contaminated user');
});

test('facts: null until admitted cleanly with a supervisor and every contract (check included); then contract line digests, managed state, root and the D-M-16 caps (review 9)', async () => {
  const w = world({ record: true });
  await w.pv.ready();
  assert.equal(w.pv.facts(), null, 'no check contract yet (T15f)');
  assert.equal((await w.pv.status()).factsReason, 'no-check-contract');
  const c = world({ record: true, contracts: ['claude-author', 'claude-reviewer', 'check'] });
  await c.pv.ready();
  const f = c.pv.facts();
  assert.ok(f);
  assert.deepEqual(f.contracts, { author: sha('contract\tclaude-author'), reviewer: sha('contract\tclaude-reviewer'), check: sha('contract\tcheck') });
  assert.deepEqual(f.caps, CAPS);
  assert.deepEqual(CAPS, { author: 1, reviewer: 0.5 });
  assert.equal(f.root, MISSION_ROOT);
  assert.equal(f.managed, 'none');
  c.cfg.v = 'other';
  assert.equal(c.pv.facts(), null, 'code review 3: a config changed after admission gives no facts');
});

test('runtime: setSupervisor once; provisioned follows it (review 8)', () => {
  const dir = tempDir('xrt-');
  const rt = createMissionRuntime({ port: {} as never, reset: () => {}, supervisor: null, pending: createPendingEnds(dir), stops: createStopMarks(dir), live: createLiveSpend(),
    watches: { watch: () => {}, unwatch: () => {}, watching: () => [] }, now: () => 1 });
  assert.equal(rt.provisioned, false);
  rt.setSupervisor({} as never);
  assert.equal(rt.provisioned, true);
  assert.throws(() => rt.setSupervisor({} as never));
});

test('code review 4: once the pinned copy is installed root-owned, the plan pins to it, so an auto-updated live Claude does not turn missions off', () => {
  const f = files();
  f.installed.bytes = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('installed-copy')]);
  const p = f.plan({ executable: f.claude, version: '9.9.9' });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.claudeSha256, sha(f.installed.bytes));
  assert.ok(f.plan(null).ok, 'no live Claude needed once the copy is installed');
  f.installed.rootOwned = false;
  assert.deepEqual(f.plan(), { ok: false, code: 'claude-changed' }, 're-review 1: a pinned copy that is not a root-owned, non-writable regular file is never trusted');
});

test('code review 1, 2: reconcile runs once per service generation even when the plan fails; a result from before a restart is never sent or kept', async () => {
  const planFail = { v: false };
  const w = world({ record: true, planFail });
  await w.pv.ready();
  assert.equal(w.runtime.booted, 1);
  planFail.v = true;
  await w.pv.ready();
  assert.equal(w.runtime.booted, 2, 'the existing supervisor reconciles on the new generation before any early return');
  assert.equal((await w.pv.status()).state, 'unavailable');
  assert.equal((await w.pv.status()).factsReason, 'plan-failed', 're-review 6');
  let release: () => void = () => {};
  const g = world({ record: true, holdFirstAdmit: new Promise<void>((r) => { release = r; }) });
  const p1 = g.pv.ready();
  await new Promise((r) => setTimeout(r, 5));
  const p2 = g.pv.ready();
  release();
  await Promise.all([p1, p2]);
  assert.deepEqual(g.sent.filter((a) => (a as { authorSlots: number }).authorSlots > 0), [OK_ADMISSION], 'only the current generation sends its admission');
  assert.equal(g.sups.length, 1);
});

test('baseline: an early click is a Cancel and starts the 10 s cooldown; an invalid record shows as a problem (review 11, 4)', async () => {
  const w = world({ confirmMs: 100 });
  await w.pv.ready();
  assert.deepEqual(await w.pv.baseline(), { status: 'cancelled' });
  assert.equal(readRecord(w.f.data), null);
  assert.deepEqual(await w.pv.baseline(), { status: 'refused', code: 'cooldown' });
  w.advance(10_001);
  assert.deepEqual(await w.pv.baseline(), { status: 'cancelled' }, 'still too fast, but no longer cooling down');
  const b = world();
  mkdirSync(join(b.f.data, 'missions'), { recursive: true });
  writeFileSync(join(b.f.data, 'missions', 'setup.json'), '{"schema":1,"services":["com.evil.job"]}');
  await b.pv.ready();
  assert.deepEqual([(await b.pv.status()).state, (await b.pv.status()).problems], ['problems', ['baseline-invalid']]);
});
