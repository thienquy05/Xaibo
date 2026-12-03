// XAIBO-PROD-688 (V1A-T03a; plan v1-A setup, design §6.15.2; review H3, H4, M1, M4, M5, L2, L4, L5): the main-process PTY host with an
// injected fake PTY. Opaque handles; bounded input, dims, replay, capacity and exited records; input gated by main; exit after final data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPtyHost, type PtyLike } from '../../src/main/pty/host.ts';
import { ptyEnv } from '../../src/main/pty/env.ts';

class FakePty implements PtyLike {
  pid: number; ptsName = '/dev/ttys042'; written: string[] = []; dims: [number, number] = [0, 0]; killed: string[] = []; queued = 0; gone = false;
  private dataFns: ((d: string) => void)[] = []; private exitFns: ((e: { exitCode: number; signal?: number }) => void)[] = [];
  constructor(pid: number) { this.pid = pid; }
  onData(f: (d: string) => void) { this.dataFns.push(f); return { dispose() {} }; }
  onExit(f: (e: { exitCode: number; signal?: number }) => void) { this.exitFns.push(f); return { dispose() {} }; }
  write(d: string) { this.written.push(d); }
  resize(c: number, r: number) { this.dims = [c, r]; }
  kill(sig?: string) { this.killed.push(sig ?? 'SIGHUP'); }
  emit(d: string) { for (const f of this.dataFns) f(d); }
  exit(code: number, signal?: number) { this.gone = true; for (const f of this.exitFns) f({ exitCode: code, signal }); }
}

function make(o: { live?: number; ringChars?: number; credit?: number; exited?: number; allow?: (h: string) => boolean; failSpawn?: boolean; ps?: () => Map<number, { ppid: number; tty: string; start: string }>; ttys?: string[] } = {}) {
  const ptys: FakePty[] = [];
  const ticks: (() => void)[] = [];
  const spawned: { file: string; args: string[]; env: unknown }[] = [];
  const kills: [number, string][] = [];
  let n = 0;
  const host = createPtyHost({
    spawn: (file, args, opts) => { if (o.failSpawn) throw new Error('posix_spawnp failed.'); spawned.push({ file, args, env: opts.env }); const p = new FakePty(1000 + ptys.length); if (o.ttys?.[ptys.length]) p.ptsName = o.ttys[ptys.length]!; ptys.push(p); return p; },
    ps: o.ps ?? (() => new Map(ptys.filter((p) => !p.gone).map((p) => [p.pid, { ppid: 1, tty: 'ttys042', start: 'S' + p.pid }]))),
    every: (fn) => { ticks.push(fn); return () => { ticks.splice(ticks.indexOf(fn), 1); }; },
    kill: (pid, sig) => { kills.push([pid, sig]); return true; },
    uuid: () => `h-${++n}`,
    sleep: async () => {},
    inputAllowed: o.allow ?? (() => true),
    pending: (p) => (p as FakePty).queued,
    limits: { live: o.live ?? 8, ringChars: o.ringChars ?? 1 << 20, credit: o.credit ?? 1 << 18, exited: o.exited ?? 8 },
  });
  return { host, ptys, spawned, ticks, kills };
}
const goodEnv = () => { const r = ptyEnv({ trusted: { PATH: '/usr/bin' }, envKeys: [], profile: { default: true } }); if (!r.ok) throw new Error('env'); return r.env; };
const req = (extra: Partial<{ cols: number; rows: number; env: Record<string, string> | undefined }> = {}) => ({ file: '/bin/sh', args: ['-i'], cwd: '/tmp', env: goodEnv(), cols: 80, rows: 24, ...extra });
const flush = () => new Promise((r) => setTimeout(r, 0));

test('start spawns the argv directly with the given env object; handles are opaque; no pid or tty leaves the host', () => {
  const { host, spawned } = make();
  const r = host.start(req());
  assert.equal(r.ok, true);
  assert.deepEqual(spawned[0], { file: '/bin/sh', args: ['-i'], env: { PATH: '/usr/bin', TERM: 'xterm-256color' } });
  const live = host.live();
  assert.equal(live.length, 1);
  assert.deepEqual(Object.keys(live[0]!).sort(), ['handle', 'remaining', 'running']);
});

test('start refuses a missing env object (node-pty would fall back to process.env) and bad dims', () => {
  const { host } = make();
  assert.deepEqual(host.start(req({ env: undefined })), { ok: false, reason: 'env' });
  assert.deepEqual(host.start(req({ cols: 0 })), { ok: false, reason: 'dims' });
  assert.deepEqual(host.start(req({ rows: 201 })), { ok: false, reason: 'dims' });
});

test('capacity: the slot is reserved before spawn; a failed spawn releases it; the next start over the cap refuses', () => {
  const failing = make({ live: 1, failSpawn: true });
  assert.deepEqual(failing.host.start(req()), { ok: false, reason: 'spawn-failed' });
  assert.equal(failing.host.pending(), 0);
  const { host } = make({ live: 2 });
  assert.equal(host.start(req()).ok, true);
  assert.equal(host.start(req()).ok, true);
  assert.deepEqual(host.start(req()), { ok: false, reason: 'capacity' });
});

test('admission closed (Quit in progress) refuses new starts; reopening admits again', () => {
  const { host } = make();
  host.admission(false);
  assert.deepEqual(host.start(req()), { ok: false, reason: 'closed' });
  host.admission(true);
  assert.equal(host.start(req()).ok, true);
});

test('write: unknown handle, main-side input gate, size bound and pending-bytes budget', () => {
  let allow = false;
  const { host, ptys } = make({ allow: () => allow });
  const r = host.start(req());
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(host.write('nope', 'x'), 'unknown');
  assert.equal(host.write(r.handle, 'x'), 'denied', 'default deny until bound (T04 feeds the gate)');
  allow = true;
  assert.equal(host.write(r.handle, 'x'.repeat(65_537)), 'too-large');
  assert.equal(host.write(r.handle, 'ls\r'), 'ok');
  assert.deepEqual(ptys[0]!.written, ['ls\r']);
  ptys[0]!.queued = 300_000;
  assert.equal(host.write(r.handle, 'x'), 'busy');
});

test('resize: gated and bounded', () => {
  const { host, ptys } = make();
  const r = host.start(req());
  if (!r.ok) throw new Error('start');
  assert.equal(host.resize(r.handle, 501, 24), 'dims');
  assert.equal(host.resize(r.handle, 120, 40), 'ok');
  assert.deepEqual(ptys[0]!.dims, [120, 40]);
});

test('attach replays the ring with the last seq it includes; live data after it continues without gaps or duplicates', () => {
  const { host, ptys } = make();
  const r = host.start(req());
  if (!r.ok) throw new Error('start');
  ptys[0]!.emit('one '); ptys[0]!.emit('two ');
  const a = host.attach(r.handle)!;
  assert.deepEqual([a.seq, a.data, a.truncated], [2, 'one two ', false]);
  const got: number[] = [];
  host.subscribe((m) => { if ('seq' in m) got.push(m.seq); });
  ptys[0]!.emit('three');
  assert.deepEqual(got, [3]);
});

test('the ring evicts whole chunks past its bound and marks truncation', () => {
  const { host, ptys } = make({ ringChars: 10 });
  const r = host.start(req());
  if (!r.ok) throw new Error('start');
  ptys[0]!.emit('aaaaaa'); ptys[0]!.emit('bbbbbb'); ptys[0]!.emit('cccccc');
  const a = host.attach(r.handle)!;
  assert.equal(a.truncated, true);
  assert.equal(a.data, 'cccccc');
});

test('a subscriber past its byte credit gets one behind notice and no more data until it resumes after re-attaching', () => {
  const { host, ptys } = make({ credit: 8 });
  const r = host.start(req());
  if (!r.ok) throw new Error('start');
  const msgs: string[] = [];
  const sub = host.subscribe((m) => msgs.push('behind' in m ? 'behind' : 'seq' in m ? m.data : 'exit'));
  ptys[0]!.emit('12345'); ptys[0]!.emit('67890'); ptys[0]!.emit('more'); ptys[0]!.emit('again');
  assert.deepEqual(msgs, ['12345', '67890', 'behind']);
  sub.resume(r.handle);
  ptys[0]!.emit('x');
  assert.deepEqual(msgs.at(-1), 'x');
});

test('exit is reported after the final data, as a process fact with code and signal', async () => {
  const { host, ptys } = make();
  const r = host.start(req());
  if (!r.ok) throw new Error('start');
  const msgs: string[] = [];
  host.subscribe((m) => msgs.push('exit' in m ? `exit:${m.exit.code}:${m.exit.signal}` : 'seq' in m ? m.data : 'behind'));
  ptys[0]!.exit(3);
  ptys[0]!.emit('last words');
  await flush(); await flush();
  assert.deepEqual(msgs, ['last words', 'exit:3:null']);
  assert.equal(host.attach(r.handle)!.exit?.code, 3);
});

test('exited records are capped; capacity counts only running PTYs', async () => {
  const { host, ptys } = make({ live: 2, exited: 1 });
  const a = host.start(req()); const b = host.start(req());
  if (!a.ok || !b.ok) throw new Error('start');
  ptys[0]!.exit(0); ptys[1]!.exit(0);
  await flush(); await flush();
  assert.equal(host.live().filter((l) => !l.running).length, 1);
  assert.equal(host.start(req()).ok, true);
});

test('code review M-e: start refuses an environment that ptyEnv did not build (process.env or the trusted env passed by mistake)', () => {
  const { host } = make();
  assert.deepEqual(host.start({ ...req(), env: { PATH: '/usr/bin', TERM: 'xterm-256color' } }), { ok: false, reason: 'env' });
});

test('code review M-a: an unknown write backlog (NaN) fails closed as busy', () => {
  const { host, ptys } = make();
  const r = host.start(req());
  if (!r.ok) throw new Error('start');
  ptys[0]!.queued = Number.NaN;
  assert.equal(host.write(r.handle, 'x'), 'busy');
});

test('code review M-c: a host refresh timer records a quiet background job; after the shell exits it stays pending for Quit', async () => {
  let procs: [number, number, string, string][] = [[1000, 1, 'ttys042', 'S1000']];
  const h = make({ ps: () => new Map(procs.map(([pid, ppid, tty, start]) => [pid, { ppid, tty, start }])) });
  const r = h.host.start(req());
  if (!r.ok) throw new Error('start');
  await flush();
  assert.equal(h.ticks.length, 1, 'one refresh timer while a PTY runs');
  procs.push([1500, 1000, 'ttys042', 'S1500']); // a background job, no output
  h.ticks[0]!(); await flush();
  procs = [[1500, 1, 'ttys042', 'S1500']];
  h.ptys[0]!.exit(0); await flush(); await flush();
  assert.equal(h.host.pending(), 1);
  assert.equal(h.host.live()[0]!.remaining, 1);
  assert.equal(h.ticks.length, 1, 'the timer keeps running while an exited record still has processes');
  procs = [];
  h.ticks[0]!(); await flush();
  assert.equal(h.host.pending(), 0, 'members that died on their own are pruned');
  assert.equal(h.ticks.length, 0, 'the timer stops when nothing is left');
});

test('code review L-c: the exited cap never drops a record that still has processes', async () => {
  let procs: [number, number, string, string][] = [[1000, 1, 'ttys042', 'S1000'], [1001, 1, 'ttys043', 'S1001']];
  const h = make({ exited: 0, ps: () => new Map(procs.map(([pid, ppid, tty, start]) => [pid, { ppid, tty, start }])) });
  const a = h.host.start(req());
  if (!a.ok) throw new Error('start');
  await flush();
  procs.push([1500, 1000, 'ttys042', 'S1500']);
  h.ticks[0]!(); await flush();
  procs = procs.filter(([pid]) => pid !== 1000);
  h.ptys[0]!.exit(0); await flush(); await flush();
  assert.equal(h.host.live().length, 1);
});

test('fix re-review M-1: an exited record kept for its processes beyond the cap frees its replay ring', async () => {
  let procs: [number, number, string, string][] = [[1000, 1, 'ttys042', 'S1000']];
  const h = make({ exited: 0, ps: () => new Map(procs.map(([pid, ppid, tty, start]) => [pid, { ppid, tty, start }])) });
  const r = h.host.start(req());
  if (!r.ok) throw new Error('start');
  await flush();
  h.ptys[0]!.emit('lots of output');
  procs.push([1500, 1000, 'ttys042', 'S1500']);
  h.ticks[0]!(); await flush();
  procs = procs.filter(([pid]) => pid !== 1000);
  h.ptys[0]!.exit(0); await flush(); await flush();
  const a = h.host.attach(r.handle)!;
  assert.equal(a.data, '');
  assert.equal(a.truncated, true);
  assert.equal(h.host.pending(), 1, 'still covered by Quit');
});

test('fix re-review M-2: ending a terminal whose shell identity is still unknown fails visibly instead of reporting clean', async () => {
  const h = make({ ps: () => new Map() });
  const r = h.host.start(req());
  if (!r.ok) throw new Error('start');
  await flush();
  const res = await h.host.end(r.handle);
  assert.equal(res?.failed, true);
});

test('round-3 re-review: beyond the cap the oldest kept-for-processes record loses its replay, the newest keeps it, across refreshes', async () => {
  let procs: [number, number, string, string][] = [[1000, 1, 'ttys042', 'S1000'], [1001, 1, 'ttys043', 'S1001'], [1002, 1, 'ttys044', 'S1002']];
  const h = make({ exited: 1, ttys: ['/dev/ttys042', '/dev/ttys043', '/dev/ttys044'], ps: () => new Map(procs.map(([pid, ppid, tty, start]) => [pid, { ppid, tty, start }])) });
  const a = h.host.start(req()), b = h.host.start(req()), c = h.host.start(req());
  if (!a.ok || !b.ok || !c.ok) throw new Error('start');
  await flush();
  for (const p of h.ptys) p.emit('out-' + p.pid);
  procs.push([1501, 1001, 'ttys043', 'S1501'], [1502, 1002, 'ttys044', 'S1502']);
  h.ticks[0]!(); await flush();
  procs = procs.filter(([pid]) => pid >= 1500);
  for (const p of h.ptys) p.exit(0);
  await flush(); await flush(); await flush();
  h.ticks[0]?.(); await flush();
  h.ticks[0]?.(); await flush();
  assert.equal(h.host.attach(a.handle), null, 'nothing left: dropped');
  assert.equal(h.host.attach(b.handle)!.data, '', 'the oldest record kept for its processes drops its replay');
  assert.equal(h.host.attach(c.handle)!.data, 'out-1002', 'the newest keeps its replay');
});

// ---- v1-A gate round 1, fix unit GA-1 (XAIBO-PROD-711) ----

test('GA-1 a1: a running terminal drops a member whose pid was reused before adding descendants; end() never signals the stranger\'s child', async () => {
  let procs: [number, number, string, string][] = [[1000, 1, 'ttys042', 'S1000'], [200, 1000, '??', 'S200']];
  const h = make({ ps: () => new Map(procs.map(([pid, ppid, tty, start]) => [pid, { ppid, tty, start }])) });
  const r = h.host.start(req());
  if (!r.ok) throw new Error('start');
  await flush();
  assert.equal(h.host.live()[0]!.remaining, 2, 'the shell and its child 200 are recorded');
  procs = [[1000, 1, 'ttys042', 'S1000'], [200, 1, '??', 'S200-reused'], [300, 200, '??', 'S300']]; // 200 exited; a stranger got its pid and forked 300
  h.ticks[0]!(); await flush();
  await h.host.end(r.handle);
  assert.deepEqual(h.kills.filter(([pid]) => pid === 200 || pid === 300), []);
});
