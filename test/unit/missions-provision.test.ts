// XAIBO-PROD-650 (V1M-T15e; design .handoff/v1m-t15e-design.md v2 and its security review; caps D-M-16): the owner setup plan (commands
// shown only; the Claude binary and the config installed root-owned by the owner), the write-once owner-confirmed services baseline,
// admission on every service ready (supervisor first, reconcile, then admit with the leased users; the service always receives an
// admission), the installed config checked byte for byte, the supervisor created once, and main's approval facts (null until every
// contract exists; caps are the D-M-16 constants). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAPS, CLAUDE_BIN, createProvision, readRecord, setupPlan, writeRecord } from '../../src/main/missions/provision.ts';
import { CONFIG_PATH, MISSION_ROOT, XAIBO_SUPPORT } from '../../src/main/missions/setup.ts';
import { CLAUDE_VERSION } from '../../src/main/missions/claude.ts';
import { checkPair, infraDigest, splitConfig } from '../../src/service/missions/checks.ts';
import { PROFILE } from '../../src/service/missions/containment.ts';
import { createMissionRuntime } from '../../src/main/missions/runtime.ts';
import { createLiveSpend, createPendingEnds, createStopMarks } from '../../src/main/missions/authority.ts';
import { tempDir } from '../helpers/tmp.ts';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const NO = { authorSlots: 0, reviewerPrincipal: false, checkPrincipal: false, verified: [] };
const OK_ADMISSION = { authorSlots: 1, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
const LABELS = ['com.apple.cfprefsd.xpc.agent', 'com.apple.trustd.agent'];
const SYSTEM_TOOLS = ['/usr/bin/sandbox-exec', '/bin/ls', '/usr/bin/mktemp']; // V1M-T15f: real root-owned macOS binaries, pinned by the draft
const macSkip = process.platform !== 'darwin' && 'macOS-only: the launcher needs CommonCrypto and the setup plan pins /usr/bin/sandbox-exec (missions are macOS-only until v1-D)'; // the fixture pins the real root-owned check tools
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
  const inspect = (p: string) => { const b = p === CLAUDE_BIN ? installed.bytes : read(p); return b ? { sha: sha(b), macho: [0xcffaedfe, 0xcafebabe, 0xfeedfacf, 0xbebafeca].includes(b.readUInt32BE(0)), rootOwned: p === CLAUDE_BIN ? installed.rootOwned : SYSTEM_TOOLS.includes(p) } : null; };
  const plan = (claudeInfo: { executable: string; version: string | null } | null = { executable: claude, version: CLAUDE_VERSION }) =>
    setupPlan({ home, dataDir: data, resources, owner: 'fixture', claude: claudeInfo, read, inspect, realpath: realpathSync, platform: 'darwin' });
  return { dir, home, data, resources, claude, plan, installed, inspect, read };
}

test('setupPlan: refuses without the bundled launcher or the pinned Claude; otherwise drafts the config with the D-M-16 caps, the root-owned Claude path, user prefixes and the owner-path order, written 0600, and commands that install both (review 1, 12)', { skip: macSkip }, () => {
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
  assert.deepEqual(setupPlan({ home: f.home, dataDir: f.data, resources: join(f.dir, 'nowhere'), owner: 'fixture', claude: { executable: f.claude, version: CLAUDE_VERSION }, read: () => null, inspect: f.inspect, realpath: realpathSync, platform: 'darwin' }), { ok: false, code: 'no-launcher' });
  assert.deepEqual(setupPlan({ home: f.home, dataDir: f.data, resources: f.resources, owner: 'Bad Owner', claude: { executable: f.claude, version: CLAUDE_VERSION }, read: f.read, inspect: f.inspect, realpath: realpathSync, platform: 'darwin' }), { ok: false, code: 'setup-invalid' });
  // XAIBO-PROD-790 (V1D-T04a, decision D): no check containment on Linux: refused first, whatever else is in place
  assert.deepEqual(setupPlan({ home: f.home, dataDir: f.data, resources: f.resources, owner: 'fixture', claude: { executable: f.claude, version: CLAUDE_VERSION }, read: f.read, inspect: f.inspect, realpath: realpathSync, platform: 'linux' }), { ok: false, code: 'linux-unsupported' });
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

function world(o: { planFail?: { v: boolean }; confirmMs?: number; holdFirstAdmit?: Promise<void>; launcher?: boolean; record?: boolean; config?: 'match' | 'other' | 'none'; extra?: string; secure?: boolean; resolve?: string | null; exe?: 'match' | 'missing'; admit?: (s: any) => any; probe?: string[] | null; contracts?: string[] } = {}) {
  const f = files();
  const p = f.plan();
  assert.ok(p.ok);
  if (o.record) writeRecord(f.data, LABELS);
  const cfg = { v: o.config ?? 'match', extra: o.extra ?? '' };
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
    readConfig: () => (cfg.v === 'none' ? null : cfg.v === 'other' ? p.configDraft + 'daemon\t/tmp/extra\n' : p.configDraft + cfg.extra),
    secure: () => o.secure ?? true,
    resolve: (n) => (o.resolve === undefined ? '/usr/local/bin/' + n : o.resolve),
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

test('XAIBO-PROD-796 (L05c-F4): on Linux the first status read names the Linux reason, before ready() has planned', async () => {
  const pv = createProvision({ dataDir: '/srv/xb-none', ownerUid: 1, platform: 'linux' } as never);
  const st = await pv.status();
  assert.equal(st.state, 'unavailable');
  assert.deepEqual(st.problems, ['linux-unsupported']);
  assert.deepEqual((await createProvision({ dataDir: '/srv/xb-none', ownerUid: 1, platform: 'darwin' } as never).status()).problems, []);
  // review 2: a failed plan read on Linux keeps the Linux reason (so no containment button comes back)
  const failing = createProvision({ dataDir: '/srv/xb-none', ownerUid: 1, platform: 'linux', send: () => {}, plan: async () => { throw new Error('x'); } } as never);
  await failing.ready();
  assert.deepEqual((await failing.status()).problems, ['linux-unsupported']);
});

test('ready: no launcher -> needs-setup, no record -> needs-baseline, a changed config or Claude binary -> problems; each still sends NO_ADMISSION and builds no supervisor (review 3, 6, 14)', { skip: macSkip }, async () => {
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

test('ready with a record: supervisor once from the configured principals, reconcile, then admit with the leased users, and the clean admission is sent (review 2, 7)', { skip: macSkip }, async () => {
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

test('a stale lease after a crash: user-level contamination still builds the supervisor so reconcile can sweep it; a global launcher problem builds none (review 2)', { skip: macSkip }, async () => {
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

test('baseline: captured from probes, admitted with the candidate, written only after the native confirm; write-once; an unclean probe is refused (review 4, 11)', { skip: macSkip }, async () => {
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

test('facts: null until admitted cleanly with a supervisor and every contract (check included); then contract line digests, managed state, root and the D-M-16 caps (review 9)', { skip: macSkip }, async () => {
  const w = world({ record: true });
  await w.pv.ready();
  const f0 = w.pv.facts();
  assert.ok(f0, 'V1M-T15f: the draft carries the check contract');
  assert.equal((await w.pv.status()).factsReason, null);
  assert.deepEqual(f0.checks, [], 'no mission check installed yet');
  const n = world({ record: true, contracts: ['claude-author'] });
  await n.pv.ready();
  assert.equal(n.pv.facts(), null);
  assert.equal((await n.pv.status()).factsReason, 'no-contract');
  const pair = checkPair({ executable: 'node', args: ['--test'], cwd: '.', timeoutSec: 60 }, '/usr/local/bin/node', sha(CLAUDE_BYTES));
  const c = world({ record: true, extra: pair.exe + '\n' + pair.cmd + '\n' });
  await c.pv.ready();
  assert.equal((await c.pv.status()).state, 'admitted', 'valid appended mission lines are not a config change');
  const f = c.pv.facts();
  assert.ok(f);
  assert.deepEqual(f.contracts, { author: sha('contract\tclaude-author'), reviewer: sha('contract\tclaude-reviewer'), check: infraDigest(c.p.configDraft) });
  assert.deepEqual(f.checks, [pair], 'L2: the full installed line pairs');
  const insecure = world({ record: true, extra: pair.exe + '\n' + pair.cmd + '\n', secure: false });
  await insecure.pv.ready();
  assert.deepEqual(insecure.pv.facts()?.checks, [], 'review L1: an executable off a root-owned chain is left out');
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

test('code review 4: once the pinned copy is installed root-owned, the plan pins to it, so an auto-updated live Claude does not turn missions off', { skip: macSkip }, () => {
  const f = files();
  f.installed.bytes = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('installed-copy')]);
  const p = f.plan({ executable: f.claude, version: '9.9.9' });
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(p.claudeSha256, sha(f.installed.bytes));
  assert.ok(f.plan(null).ok, 'no live Claude needed once the copy is installed');
  f.installed.rootOwned = false;
  assert.deepEqual(f.plan(), { ok: false, code: 'claude-changed' }, 're-review 1: a pinned copy that is not a root-owned, non-writable regular file is never trusted');
});

test('code review 1, 2: reconcile runs once per service generation even when the plan fails; a result from before a restart is never sent or kept', { skip: macSkip }, async () => {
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

test('baseline: an early click is a Cancel and starts the 10 s cooldown; an invalid record shows as a problem (review 11, 4)', { skip: macSkip }, async () => {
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

test('XAIBO-PROD-651 (V1M-T15f): setupPlan pins sandbox-exec, the check profile (draft written 0600 with the PROFILE bytes), limits and the three canaries; a check tool that is not a root-owned Mach-O refuses check-tools (review H1)', { skip: macSkip }, () => {
  const f = files();
  const p = f.plan();
  assert.ok(p.ok, JSON.stringify(p));
  const lines = p.configDraft.trimEnd().split('\n');
  const tool = (x: string) => sha(readFileSync(x));
  assert.ok(lines.includes('sandbox-exec\t/usr/bin/sandbox-exec\t' + tool('/usr/bin/sandbox-exec')));
  assert.ok(lines.includes('check-profile\t' + XAIBO_SUPPORT + '/check.sb\t' + sha(PROFILE)));
  assert.ok(lines.includes('check-limits\t' + (1 << 30) + '\t600'));
  assert.ok(lines.includes('check-exe\tc-ls\t/bin/ls\t' + tool('/bin/ls') + '\t/bin'));
  assert.ok(lines.includes('check-exe\tc-mktemp\t/usr/bin/mktemp\t' + tool('/usr/bin/mktemp') + '\t/usr/bin'));
  assert.ok(lines.includes('check-cmd\tcanary-run\tc-ls\t.\t.'));
  assert.ok(lines.includes('check-cmd\tcanary-write\tc-mktemp\t.\t/private/tmp/xaibo-canary.XXXXXXXX'));
  assert.ok(lines.includes('check-cmd\tcanary-read\tc-ls\t.\t/Users'));
  assert.equal(readFileSync(p.profileDraft, 'utf8'), PROFILE);
  assert.equal(statSync(p.profileDraft).mode & 0o777, 0o600);
  assert.ok(p.commands.setup.some((c) => c.includes(p.profileDraft) && c.includes(XAIBO_SUPPORT + '/check.sb')));
  const g = files();
  const r = setupPlan({ home: g.home, dataDir: g.data, resources: g.resources, owner: 'fixture', claude: { executable: g.claude, version: CLAUDE_VERSION }, read: g.read, realpath: realpathSync, platform: 'darwin',
    inspect: (x) => (x === '/usr/bin/mktemp' ? { sha: 'a'.repeat(64), macho: true, rootOwned: false } : g.inspect(x)) });
  assert.deepEqual(r, { ok: false, code: 'check-tools' });
});

test('XAIBO-PROD-651 (V1M-T15f): installed() refuses tampered or foreign mission lines and anything else added (review H2)', { skip: macSkip }, async () => {
  const pair = checkPair({ executable: 'node', args: ['--test'], cwd: '.', timeoutSec: 60 }, '/usr/local/bin/node', sha(CLAUDE_BYTES));
  for (const extra of [pair.cmd + '\n', pair.exe.replace(/\t[^\t]*$/, '\t/') + '\n' + pair.cmd + '\n', 'check-cmd\tunit\tc-ls\t.\n', pair.exe + '\n' + pair.cmd + '\n' + pair.cmd + '\n']) {
    const w = world({ record: true, extra });
    await w.pv.ready();
    assert.deepEqual((await w.pv.status()).problems, ['config-changed'], JSON.stringify(extra));
    assert.equal(w.pv.facts(), null);
  }
});

test('XAIBO-PROD-651 (V1M-T15f): checkDraft shows the lines a run still needs and one idempotent install of a complete draft (base + the run first + other installed lines), never an append; problems per check (review H2, L1)', { skip: macSkip }, async () => {
  const k1 = { executable: 'node', args: ['--test'], cwd: '.', timeoutSec: 60 };
  const k2 = { executable: 'node', args: ['--lint'], cwd: 'src', timeoutSec: 60 };
  const old = checkPair({ executable: 'node', args: ['--old'], cwd: '.', timeoutSec: 60 }, '/usr/local/bin/node', sha(CLAUDE_BYTES));
  const w = world({ record: true, extra: old.exe + '\n' + old.cmd + '\n' });
  await w.pv.ready();
  const d = w.pv.checkDraft([k1, k2, { ...k1, executable: 'scripts/test.sh' }]);
  assert.deepEqual(d.problems, [{ index: 2, code: 'repo-executable' }]);
  assert.equal(d.command, null, 'no command while a check cannot be installed');
  const r = w.pv.checkDraft([k1, k2]);
  assert.deepEqual(r.problems, []);
  const p1 = checkPair(k1, '/usr/local/bin/node', sha(CLAUDE_BYTES)), p2 = checkPair(k2, '/usr/local/bin/node', sha(CLAUDE_BYTES));
  assert.deepEqual(r.missing, [p1.cmd, p2.cmd], 'the exe line is already installed (shared)');
  assert.equal(r.command, "sudo install -o root -g wheel -m 0644 '" + r.draftPath + "' '" + CONFIG_PATH + "'");
  const text = readFileSync(r.draftPath!, 'utf8');
  assert.ok(text.startsWith(w.p.configDraft), 'the base draft first');
  assert.equal(text.slice(w.p.configDraft.length), p1.exe + '\n' + p1.cmd + '\n' + p2.cmd + '\n' + old.cmd + '\n', 'the run first, then other installed lines');
  assert.equal(statSync(r.draftPath!).mode & 0o777, 0o600);
  w.cfg.extra = text.slice(w.p.configDraft.length);
  assert.deepEqual(w.pv.checkDraft([k1, k2]), { missing: [], problems: [], command: null, draftPath: null }, 'installed: nothing to do');
  const s = world({ record: true, secure: false });
  await s.pv.ready();
  assert.deepEqual(s.pv.checkDraft([k1]).problems, [{ index: 0, code: 'not-secure' }]);
  const nf = world({ record: true, resolve: null });
  await nf.pv.ready();
  assert.deepEqual(nf.pv.checkDraft([k1]).problems, [{ index: 0, code: 'not-found' }], 'a name found in no trusted folder');
  const many = Array.from({ length: 30 }, (_, i) => ({ ...k1, args: [String(i)] }));
  assert.deepEqual(w.pv.checkDraft(many).problems, [{ index: -1, code: 'capacity' }], 'canaries + 30 > 32 check-cmd lines');
});

test('XAIBO-PROD-651 code review M1 / security review L3: after a tool upgrade the draft carries one exe line per id (the new one) and drops installed pairs bound to the old line; the draft is named by its content', { skip: macSkip }, async () => {
  const k1 = { executable: 'node', args: ['--test'], cwd: '.', timeoutSec: 60 };
  const stale = checkPair({ executable: 'node', args: ['--old'], cwd: '.', timeoutSec: 60 }, '/usr/local/bin/node', 'f'.repeat(64)); // the hash before the upgrade
  const w = world({ record: true, extra: stale.exe + '\n' + stale.cmd + '\n' });
  await w.pv.ready();
  const r = w.pv.checkDraft([k1]);
  const p1 = checkPair(k1, '/usr/local/bin/node', sha(CLAUDE_BYTES));
  const text = readFileSync(r.draftPath!, 'utf8');
  assert.equal(text.slice(w.p.configDraft.length), p1.exe + '\n' + p1.cmd + '\n', 'no second exe line under the same id; the stale pair is pruned');
  assert.equal(splitConfig(text).problem, null, 'the installed draft is a valid config');
  assert.match(r.draftPath!, /mission-exec\.conf\.checks\.[0-9a-f]{16}\.draft$/);
  assert.ok(r.draftPath!.includes(sha(text).slice(0, 16)), 'the shown name names the content');
});

test('XAIBO-PROD-651 re-review L-B: writing a new content-named install draft removes the older ones', { skip: macSkip }, async () => {
  const w = world({ record: true });
  await w.pv.ready();
  const a = w.pv.checkDraft([{ executable: 'node', args: ['--a'], cwd: '.', timeoutSec: 60 }]);
  const b = w.pv.checkDraft([{ executable: 'node', args: ['--b'], cwd: '.', timeoutSec: 60 }]);
  assert.notEqual(a.draftPath, b.draftPath);
  assert.deepEqual(readdirSync(join(w.f.data, 'missions')).filter((n) => n.startsWith('mission-exec.conf.checks.')), [b.draftPath!.split('/').pop()]);
});
