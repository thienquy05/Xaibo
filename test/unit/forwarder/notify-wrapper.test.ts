// XAIBO-PROD-737 (V1B-T06b; EC-29, plan v1-B V1B-T06, setup record "Notify runtime"; design .handoff/v1b-t06-design.md r1 §3, §6,
// §7): the forwarder's notify mode, run as Codex runs the xaibo-notify shim (argv: notify <profile key> <trailing args>). The original
// notifier comes only from the private manifest (or the retired file), runs without a shell with every trailing argument appended
// once, keeps its output, exit code and signal, and is never time-limited; the capture is optional, minimal and silent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Envelope } from '../../../src/shared/hook-protocol.ts';
import { notifyArgv } from '../../../src/service/integrations/notify.ts';
import { startSocketServer } from '../../../src/service/receivers/socket.ts';
import { tempDir } from '../../helpers/tmp.ts';

const REPO = join(import.meta.dirname, '..', '..', '..');
const FWD = join(REPO, 'src', 'forwarder', 'forwarder.ts');
const SHIM = join(REPO, 'src', 'forwarder', 'xaibo-notify');
const KEY = 'p1';
// ELECTRON_RUN_AS_NODE: under test:electron the exec path is Electron
const ENV: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
const CANARY = 'notify-message-canary';
const NOTE = { type: 'agent-turn-complete', 'thread-id': 'synthetic-thread-1', 'turn-id': 'synthetic-turn-1', cwd: '/tmp/xaibo-fixture/notify',
  'input-messages': [CANARY], 'last-assistant-message': CANARY };
const NOTE_ARG = JSON.stringify(NOTE);
// The original notifier: records its argv and a few env values, writes to both streams, then exits as told.
const RECORDER = [
  "import { writeFileSync } from 'node:fs';",
  'const e = process.env;',
  "writeFileSync(e.REC_OUT, JSON.stringify({ argv: process.argv.slice(2), data: e.XAIBO_DATA_DIR ?? null, canary: e.REC_CANARY ?? null, path: e.PATH ?? null }));",
  "process.stdout.write('orig-out'); process.stderr.write('orig-err');",
  'if (e.REC_SLEEP) await new Promise((r) => setTimeout(r, Number(e.REC_SLEEP)));',
  'if (e.REC_SIGNAL) { process.kill(process.pid, e.REC_SIGNAL); await new Promise((r) => setTimeout(r, 2000)); }',
  'process.exitCode = Number(e.REC_EXIT ?? 0);',
].join('\n');

interface Setup { original?: string[] | null; state?: string; key?: string; mode?: number; manifest?: boolean }
/** A short data dir (socket path limit) with a private integrations/bin and a codex-notify entry naming `original` (null: none). */
function setup(o: Setup = {}) {
  const dir = realpathSync(tempDir('xn-'));
  const integ = join(dir, 'integrations');
  mkdirSync(join(integ, 'bin'), { recursive: true });
  chmodSync(integ, 0o700); chmodSync(join(integ, 'bin'), 0o700);
  const rec = join(dir, 'recorder.mjs');
  writeFileSync(rec, RECORDER);
  const original = o.original === undefined ? [process.execPath, rec] : o.original;
  const argv = notifyArgv(dir, o.key ?? KEY);
  if (o.manifest !== false) {
    const entry = { id: randomUUID(), target: join(dir, 'config.toml'), route: 'codex-notify', state: o.state ?? 'applied', existed: true, preHash: 'x',
      postHash: 'y', owned: [{ pointer: '/notify', value: argv, ...(original ? { old: original } : {}) }], created: [], backup: null,
      at: new Date(0).toISOString(), profileKey: o.key ?? KEY };
    writeFileSync(join(integ, 'manifest.json'), JSON.stringify({ v: 1, entries: [entry] }), { mode: o.mode ?? 0o600 });
  }
  return { dir, rec, original, out: join(dir, 'rec.json') };
}
type S = ReturnType<typeof setup>;
const recorded = (s: S) => (existsSync(s.out) ? JSON.parse(readFileSync(s.out, 'utf8')) as { argv: string[]; data: string | null; canary: string | null; path: string | null } : null);
const env = (s: S, extra: NodeJS.ProcessEnv = {}) => ({ ...ENV, XAIBO_DATA_DIR: s.dir, REC_OUT: s.out, ...extra });
const notify = (s: S, args: string[] = [KEY, NOTE_ARG], extra: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, [FWD, 'notify', ...args], { cwd: s.dir, env: env(s, extra), timeout: 10_000 });
type Run = { stdout: Buffer; stderr: Buffer; status: number | null; signal: NodeJS.Signals | null };
const silent0 = (r: Run, what: string) => {
  assert.equal(r.status, 0, what + ': exit'); assert.equal(r.signal, null, what + ': signal');
  assert.equal(r.stdout.length + r.stderr.length, 0, what + ': no output (' + JSON.stringify(r.stderr.toString().slice(0, 200)) + ')');
};
function notifyAsync(s: S, args: string[] = [KEY, NOTE_ARG], extra: NodeJS.ProcessEnv = {}, onSpawn?: (pid: number) => void, slowMs = 0): Promise<Run> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [FWD, 'notify', ...args], { cwd: s.dir, env: env(s, extra) });
    const o: Buffer[] = []; const e: Buffer[] = [];
    if (slowMs) { c.stdout.pause(); setTimeout(() => c.stdout.resume(), slowMs); }
    c.stdout.on('data', (b: Buffer) => o.push(b)); c.stderr.on('data', (b: Buffer) => e.push(b));
    if (onSpawn) onSpawn(c.pid!);
    c.on('close', (status, signal) => resolve({ stdout: Buffer.concat(o), stderr: Buffer.concat(e), status, signal }));
  });
}
async function listener(dir: string) {
  const got: Envelope[] = [];
  const server = await startSocketServer({ dataDir: dir, onEnvelope: async (e) => { got.push(e); return { status: 'accepted', code: 'ok' }; } });
  return { got, close: () => server.close() };
}

test('the original gets its own argv plus the notification once, literally, without a shell; output and env pass through', () => {
  const base = setup();
  const s = setup({ original: [process.execPath, base.rec, 'a b', '$(touch pwned)', "it's", '*'] });
  const r = notify(s, [KEY, NOTE_ARG], { REC_OUT: s.out, REC_CANARY: 'c1', PATH: '/usr/bin:/bin:/opt/xaibo-canary' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.toString(), 'orig-out', 'the original writes straight to our stdout');
  assert.equal(r.stderr.toString(), 'orig-err');
  const got = recorded(s);
  assert.deepEqual(got?.argv, ['a b', '$(touch pwned)', "it's", '*', NOTE_ARG]);
  assert.ok(!existsSync(join(s.dir, 'pwned')), 'no shell ran');
  assert.equal(got?.data, null, 'XAIBO_DATA_DIR is not passed on (O-T06-2)');
  assert.equal(got?.canary, 'c1', 'the rest of the environment is inherited');
  assert.equal(got?.path, '/usr/bin:/bin:/opt/xaibo-canary', 'PATH untouched');
});

test('every trailing argument is appended in order; none appended when Codex gives none', () => {
  const s = setup();
  assert.equal(notify(s, [KEY, 'x', 'y z', NOTE_ARG]).status, 0);
  assert.deepEqual(recorded(s)?.argv, ['x', 'y z', NOTE_ARG]);
  const t = setup();
  assert.equal(notify(t, [KEY]).status, 0);
  assert.deepEqual(recorded(t)?.argv, []);
});

test('exit code and signal of the original are mirrored; an un-raisable signal exits 128 + n', () => {
  for (const n of [1, 7, 255]) assert.equal(notify(setup(), [KEY, NOTE_ARG], { REC_EXIT: String(n) }).status, n, 'exit ' + n);
  const k = notify(setup(), [KEY, NOTE_ARG], { REC_SIGNAL: 'SIGTERM' });
  assert.equal(k.signal, 'SIGTERM');
  const p = notify(setup({ original: ['/bin/sh', '-c', 'kill -PIPE $$'] }));
  assert.equal(p.status, 128 + 13);
});

test('never time-limited: a 300 ms original finishes and its exit code is kept', () => {
  const t0 = performance.now();
  const r = notify(setup(), [KEY, NOTE_ARG], { REC_SLEEP: '300', REC_EXIT: '4' });
  assert.equal(r.status, 4);
  assert.ok(performance.now() - t0 >= 300);
});

test('SIGTERM to the wrapper is forwarded to the original and mirrored', { timeout: 15_000 }, async () => {
  const s = setup();
  const t0 = performance.now();
  let pid = 0;
  const done = notifyAsync(s, [KEY, NOTE_ARG], { REC_SLEEP: '8000' }, (p) => { pid = p; });
  while (!recorded(s) && performance.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 20));
  assert.ok(recorded(s), 'the original started');
  process.kill(pid, 'SIGTERM');
  const r = await done;
  assert.equal(r.signal, 'SIGTERM');
  assert.ok(performance.now() - t0 < 6000, 'the original stopped with it');
});

test('capture failures still run the original: no service, malformed, oversized, non-object, missing type', () => {
  // the oversized case only where one argument can exceed the 256 KiB cap: Linux refuses any single argument over 128 KiB
  // (MAX_ARG_STRLEN) at spawn, so there the wrapper can never receive one (PR #35 CI)
  const big = process.platform === 'darwin' ? [JSON.stringify({ ...NOTE, pad: 'x'.repeat(300 * 1024) })] : [];
  for (const arg of ['{not json', '"x".repeat', ...big, '[1,2]', JSON.stringify({ 'thread-id': 't' })]) {
    const s = setup();
    const r = notify(s, [KEY, arg]);
    assert.equal(r.status, 0, arg.slice(0, 20));
    assert.equal(r.stdout.toString(), 'orig-out', arg.slice(0, 20));
    assert.deepEqual(recorded(s)?.argv, [arg], 'appended byte for byte: ' + arg.slice(0, 20));
  }
});

test('capture with the service up: one minimal codex envelope, no message text; the original still runs', { timeout: 15_000 }, async () => {
  const s = setup();
  const l = await listener(s.dir);
  try {
    const r = await notifyAsync(s);
    assert.equal(r.status, 0);
    assert.equal(recorded(s)?.argv.at(-1), NOTE_ARG);
    assert.equal(l.got.length, 1);
    const e = l.got[0]!;
    assert.equal(e.agent, 'codex'); assert.equal(e.event, 'notify'); assert.equal(e.profile_key, KEY);
    assert.equal(e.session_id, 'synthetic-thread-1'); assert.equal(e.cwd, '/tmp/xaibo-fixture/notify');
    assert.deepEqual(e.payload, { hook_event_name: 'notify', type: 'agent-turn-complete', session_id: 'synthetic-thread-1', turn_id: 'synthetic-turn-1', cwd: '/tmp/xaibo-fixture/notify' });
    assert.ok(!JSON.stringify(l.got).includes(CANARY), 'no notification text leaves');
  } finally { await l.close(); }
});

test('no original (absent notify replaced): capture only, no output, exit 0', { timeout: 15_000 }, async () => {
  const s = setup({ original: null });
  const l = await listener(s.dir);
  try {
    const r = await notifyAsync(s);
    silent0(r, 'no original');
    assert.equal(l.got.length, 1);
  } finally { await l.close(); }
});

test('no trusted original: nothing runs, no output, exit 0 (no manifest, foreign key, readable manifest, no data dir)', () => {
  const cases: [string, S, string[], NodeJS.ProcessEnv][] = [
    ['no manifest', setup({ manifest: false }), [KEY, NOTE_ARG], {}],
    ['another profile', setup({ key: 'p2' }), [KEY, NOTE_ARG], {}],
    ['group-readable manifest', setup({ mode: 0o644 }), [KEY, NOTE_ARG], {}],
    ['reverted entry', setup({ state: 'reverted' }), [KEY, NOTE_ARG], {}],
    ['bad profile key', setup(), ['../p1', NOTE_ARG], {}],
  ];
  for (const [what, s, args, extra] of cases) { silent0(notify(s, args, extra), what); assert.equal(recorded(s), null, what); }
  const s = setup();
  silent0(notify(s, [KEY, NOTE_ARG], { XAIBO_DATA_DIR: 'relative' }), 'relative data dir');
  assert.equal(recorded(s), null);
});

test('a pending entry and the retired file name the original', () => {
  const p = setup({ state: 'pending' });
  assert.equal(notify(p).status, 0);
  assert.deepEqual(recorded(p)?.argv, [NOTE_ARG]);
  const r = setup({ manifest: false });
  writeFileSync(join(r.dir, 'integrations', 'notify-retired.json'), JSON.stringify([{ argv: notifyArgv(r.dir, 'other'), original: null },
    { argv: notifyArgv(r.dir, KEY), original: [process.execPath, r.rec, 'retired'] }]), { mode: 0o600 });
  assert.equal(notify(r).status, 0);
  assert.deepEqual(recorded(r)?.argv, ['retired', NOTE_ARG]);
});

test('review M1: a manifest written through a symlinked data dir still names the original (the shim gives the physical dir)', () => {
  const s = setup({ manifest: false });
  const bin = join(s.dir, 'integrations', 'bin');
  copyFileSync(SHIM, join(bin, 'xaibo-notify'));
  const link = join(realpathSync(tempDir('xl-')), 'data');
  symlinkSync(s.dir, link);
  writeFileSync(join(s.dir, 'integrations', 'manifest.json'), JSON.stringify({ v: 1, entries: [{ id: randomUUID(), route: 'codex-notify', state: 'applied',
    owned: [{ pointer: '/notify', value: notifyArgv(link, KEY), old: [process.execPath, s.rec] }] }] }), { mode: 0o600 });
  assert.equal(notify(s).status, 0);
  assert.deepEqual(recorded(s)?.argv, [NOTE_ARG]);
  const r = setup({ manifest: false });
  copyFileSync(SHIM, join(r.dir, 'integrations', 'bin', 'xaibo-notify'));
  const link2 = join(realpathSync(tempDir('xl-')), 'data');
  symlinkSync(r.dir, link2);
  writeFileSync(join(r.dir, 'integrations', 'notify-retired.json'), JSON.stringify([{ argv: notifyArgv(link2, KEY), original: [process.execPath, r.rec, 'retired'] }]), { mode: 0o600 });
  assert.equal(notify(r).status, 0);
  assert.deepEqual(recorded(r)?.argv, ['retired', NOTE_ARG]);
  const other = setup({ manifest: false, key: 'p2' });
  copyFileSync(SHIM, join(other.dir, 'integrations', 'bin', 'xaibo-notify'));
  writeFileSync(join(other.dir, 'integrations', 'manifest.json'), JSON.stringify({ v: 1, entries: [{ id: randomUUID(), route: 'codex-notify', state: 'applied',
    owned: [{ pointer: '/notify', value: notifyArgv(link, 'p2'), old: [process.execPath, other.rec] }] }] }), { mode: 0o600 });
  silent0(notify(other, ['p2', NOTE_ARG]), 'another data dir with the same key');
});

test('review L4b: 1 MiB from the original reaches a slow reader whole (our stdout is never made non-blocking)', { timeout: 15_000 }, async () => {
  const r = await notifyAsync(setup({ original: ['/bin/sh', '-c', 'head -c 1048576 /dev/zero'] }), [KEY, NOTE_ARG], {}, undefined, 300);
  assert.equal(r.status, 0);
  assert.equal(r.stdout.length, 1 << 20);
  assert.equal(r.stderr.length, 0);
});

test('a self-chained original (the notify shim or the forwarder, by path, link or PATH) is never run', () => {
  const marker = (s: S) => '#!/bin/sh\necho ran > \'' + s.out + '\'\n';
  for (const how of ['shim', 'forwarder', 'link', 'path', 'case', 'hardlink'] as const) {
    const s = setup({ original: [] });
    const bin = join(s.dir, 'integrations', 'bin');
    for (const f of ['xaibo-notify', 'xaibo-forwarder']) { writeFileSync(join(bin, f), marker(s)); chmodSync(join(bin, f), 0o755); }
    let original: string[];
    if (how === 'link') { symlinkSync(join(bin, 'xaibo-notify'), join(s.dir, 'other-name')); original = [join(s.dir, 'other-name')]; }
    else if (how === 'hardlink') { linkSync(join(bin, 'xaibo-notify'), join(s.dir, 'other-name')); original = [join(s.dir, 'other-name')]; }
    else if (how === 'case') original = [join(bin, 'XAIBO-NOTIFY')]; // review L3: case-insensitive APFS (on a case-sensitive volume it is simply missing: 127)
    else original = [how === 'path' ? 'xaibo-notify' : join(bin, how === 'shim' ? 'xaibo-notify' : 'xaibo-forwarder')];
    writeFileSync(join(s.dir, 'integrations', 'manifest.json'), JSON.stringify({ v: 1, entries: [{ id: randomUUID(), route: 'codex-notify', state: 'applied',
      owned: [{ pointer: '/notify', value: notifyArgv(s.dir, KEY), old: original }] }] }), { mode: 0o600 });
    const r = notify(s, [KEY, NOTE_ARG], how === 'path' ? { PATH: bin + ':/usr/bin:/bin' } : {});
    if (how === 'case' && !existsSync(original[0]!)) { assert.equal(r.status, 127); continue; }
    silent0(r, how);
    assert.ok(!existsSync(s.out), how + ': not run');
  }
});

test('an original that cannot start: 127 when missing, 126 when not executable, no output', () => {
  silent0(notify(setup({ original: [] })), 'an empty original is no original');
  const m = notify(setup({ original: ['/nonexistent/xaibo-notify-original'] }));
  assert.equal(m.status, 127); assert.equal(m.stdout.length + m.stderr.length, 0);
  const s = setup();
  const plain = join(s.dir, 'plain');
  writeFileSync(plain, 'data'); chmodSync(plain, 0o644);
  const n = notify(setup({ original: [plain] }));
  assert.equal(n.status, 126); assert.equal(n.stdout.length + n.stderr.length, 0);
});

test('the forwarder and notify shim pass the privacy scan (comments included; the pre-commit scan would refuse them)', () => {
  const r = spawnSync(process.execPath, [join(REPO, 'scripts', 'privacy-scan.ts'), FWD, SHIM], { env: ENV, timeout: 30_000 });
  assert.equal(r.status, 0, r.stdout.toString());
});

test('xaibo-notify shim: execs the forwarder with the data dir from its own location; PATH and env untouched; refuses a writable bin', () => {
  const s = setup();
  const bin = join(s.dir, 'integrations', 'bin');
  copyFileSync(SHIM, join(bin, 'xaibo-notify')); chmodSync(join(bin, 'xaibo-notify'), 0o755);
  writeFileSync(join(bin, 'xaibo-forwarder'), '#!/bin/sh\nexec \'' + process.execPath + '\' \'' + FWD + '\' "$@"\n'); chmodSync(join(bin, 'xaibo-forwarder'), 0o755);
  const run = () => spawnSync(join(bin, 'xaibo-notify'), [KEY, NOTE_ARG], { env: { ELECTRON_RUN_AS_NODE: '1', REC_OUT: s.out, REC_CANARY: 'c2', PATH: '/usr/bin:/bin:/opt/xaibo-canary' }, timeout: 10_000 });
  const r = run();
  assert.equal(r.status, 0, r.stderr.toString());
  assert.equal(r.stdout.toString(), 'orig-out');
  const got = recorded(s);
  assert.deepEqual(got?.argv, [NOTE_ARG]);
  assert.equal(got?.data, null); assert.equal(got?.canary, 'c2'); assert.equal(got?.path, '/usr/bin:/bin:/opt/xaibo-canary');
  writeFileSync(s.out, '');
  chmodSync(bin, 0o720);
  silent0(run(), 'group-writable bin');
  assert.equal(readFileSync(s.out, 'utf8'), '', 'nothing ran');
});
