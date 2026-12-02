// XAIBO V1A-T06 (design .handoff/v1a-t06-design.md with its adopted review fixes; FR-25, CRED14, EC-20): main's Agent protocol
// channel registry with a scripted stand-in for hold() and ps (no real child): at most 4 live channels reserved before spawn and
// released on any failure; the launch grant (key <agent>-acp) revalidated immediately before spawn; the version check bound to
// the revalidated executable (review M6); only a ptyEnv-built environment (review L3); cwd provenance (review L4); Load only for
// ACP-originated sessions outside the EC-20 lock; teardown that never reports stopped without recorded identities (review H2);
// Quit covering exited channels with processes left; the typed renderer ops; acp command bounds (review M5); one Quit warning
// for PTYs and channels together. Synthetic temp folders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAcpRegistry } from '../../../src/main/acp.ts';
import { fingerprint, grantLaunch, readGrants } from '../../../src/main/launch/grants.ts';
import { isPtyEnv } from '../../../src/main/pty/env.ts';
import { composeQuit, createQuitFlow } from '../../../src/main/pty/quit.ts';
import type { Snapshot } from '../../../src/main/pty/teardown.ts';
import { MAX_FRAME } from '../../../src/shared/hook-protocol.ts';
import { parseAcpOp, parseServiceCommand } from '../../../src/shared/ipc.ts';
import { tempDir } from '../../helpers/tmp.ts';

const AGENT = 'fakeacp';
const ARGS = ['acp'];
const ACP = { args: ARGS, protocolVersion: 1, verified: [{ version: '1.0.0', operations: ['start', 'load', 'permission'], evidence: 'synthetic' }] };
const H1 = '00000000-0000-4000-8000-0000000a0001';
const TOKEN = '00000000-0000-4000-8000-0000000a0002';

type Msg = { id?: number | string; method?: string; params?: Record<string, unknown> };
type HoldOpts = { env: Record<string, string>; cwd?: string; maxLine?: number; maxStdin?: number; onLine(l: string): void; onOverflow?(): void; onExit(code: number | null, signal: string | null): void };
interface Call { file: string; args: readonly string[]; opts: HoldOpts; written: Msg[]; kills: string[]; pid: number }

/** A scripted child: answers initialize, session/new and session/load; registers its pid in the fake process table. */
function fakeHold(procs: Snapshot, o: { fail?: (n: number) => boolean; bad?: boolean; order?: string[] } = {}) {
  const calls: Call[] = [];
  const hold = (file: string, args: readonly string[], opts: HoldOpts) => {
    const pid = 4000 + calls.length + 1;
    const call: Call = { file, args, opts, written: [], kills: [], pid };
    calls.push(call);
    if (o.fail?.(calls.length)) { queueMicrotask(() => opts.onExit(null, null)); return { write: () => false, end() {}, kill: () => false }; }
    procs.set(pid, { ppid: process.pid, tty: '??', start: `S${pid}` });
    const reply = (x: object) => queueMicrotask(() => opts.onLine(JSON.stringify({ jsonrpc: '2.0', ...x })));
    return {
      pid,
      write(s: string) {
        for (const l of s.split('\n').filter(Boolean)) {
          const m = JSON.parse(l) as Msg;
          call.written.push(m);
          if (m.method === 'initialize' && o.bad) queueMicrotask(() => { o.order?.push('bad'); opts.onLine('{"jsonrpc":"2.0","id":'); }); // a protocol error
          else if (m.method === 'initialize') reply({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
          if (m.method === 'session/new') reply({ id: m.id, result: { sessionId: `sess-${pid}` } });
          if (m.method === 'session/load') reply({ id: m.id, result: {} });
        }
        return true;
      },
      end() { o.order?.push('end'); },
      kill(signal: string) { call.kills.push(signal); procs.delete(pid); return true; },
    };
  };
  return { hold, calls };
}

interface Options {
  version?: string | null; confirm?: boolean; grant?: boolean; fail?: (n: number) => boolean; psDown?: boolean; stored?: { acp: boolean; agent?: string; cwd?: string } | null; locked?: boolean;
  /** review fixes: a scripted version probe (it gets the executable realpath), a malformed initialize reply, deadlines */
  versionFn?: (exeReal: string) => Promise<string | null>; bad?: boolean; limits?: { deadlines?: Record<string, number> };
}
async function registry(o: Options = {}) {
  const dir = realpathSync.native(tempDir('xacp-main-'));
  const home = join(dir, 'home'), work = join(dir, 'work'), other = join(dir, 'other'), bin = join(dir, 'bin'), dataDir = join(dir, 'data');
  for (const d of [home, work, other, bin]) mkdirSync(d);
  const exe = join(bin, AGENT);
  writeFileSync(exe, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  if (o.grant !== false) await grantLaunch(dataDir, `${AGENT}-acp`, { exe, template: ARGS, envKeys: [] }, 'bundled', await fingerprint(exe));
  const procs: Snapshot = new Map();
  const order: string[] = [], sent: { generation?: string }[] = [];
  const fh = fakeHold(procs, { ...(o.fail ? { fail: o.fail } : {}), ...(o.bad ? { bad: true } : {}), order });
  const asks: unknown[][] = [], versions: unknown[][] = [], killed: [number, string][] = [];
  let n = 0;
  const reg = createAcpRegistry({
    dataDir,
    trusted: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'en_US.UTF-8', ANTHROPIC_API_KEY: 'canary-key', XAIBO_DATA_DIR: dataDir },
    agent: (id: string) => (id === AGENT || id === 'other' ? { displayName: 'Fake agent', exe, names: [AGENT], acp: ACP } : null),
    version: async (...a: unknown[]) => { versions.push(a); return o.versionFn ? o.versionFn(a[0] as string) : o.version === undefined ? '1.0.0' : o.version; },
    profile: () => ({ default: true }),
    confirmGrant: async (...a: unknown[]) => { asks.push(a); return o.confirm ?? false; },
    confirmEnd: async () => true,
    stored: () => (o.stored ? { agent: o.stored.agent ?? AGENT, profile: 'default', nativeId: 'sess-stored', cwd: o.stored.cwd ?? other, acp: o.stored.acp } : null),
    locked: () => o.locked ?? false,
    send: (c: unknown) => { sent.push(c as { generation?: string }); },
    log: () => {},
    ps: async () => { order.push('ps'); return o.psDown ? null : new Map(procs); },
    kill: (pid: number, signal: string) => { killed.push([pid, signal]); return procs.delete(pid); },
    sleep: async () => {},
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    hold: fh.hold,
    ...(o.limits ? { limits: o.limits as never } : {}),
  });
  reg.window(1);
  const start = (q: Record<string, unknown> = {}) => reg.start({ agent: AGENT, profileId: 'default', cwd: work, op: 'start', ...q });
  return { reg, fh, procs, asks, versions, killed, exe, dataDir, work, other, start, order, sent };
}

test('a 5th live channel is refused (capacity); at most 4 are reserved before spawn', async () => {
  const r = await registry();
  for (let i = 0; i < 4; i++) assert.equal((await r.start()).ok, true, `channel ${i + 1}`);
  assert.deepEqual(await r.start(), { ok: false, reason: 'capacity' });
  assert.equal(r.fh.calls.length, 4, 'the refused one never spawned');
  assert.equal(r.reg.pending(), 4);
});

test('a slot is released when the spawn fails or the grant is missing', async () => {
  const r = await registry({ fail: (n) => n === 1 });
  assert.equal((await r.start()).ok, false, 'spawn failure');
  assert.equal((await r.start({ agent: 'other' })).ok, false, 'no grant for other-acp and the dialog was declined');
  for (let i = 0; i < 4; i++) assert.equal((await r.start()).ok, true, `channel ${i + 1}`);
  assert.deepEqual(await r.start(), { ok: false, reason: 'capacity' });
});

test('no grant: the dialog shows the executable and its arguments; a confirmed grant is recorded under <agent>-acp', async () => {
  const declined = await registry({ grant: false });
  assert.deepEqual(await declined.start(), { ok: false, reason: 'grant required' });
  assert.equal(declined.fh.calls.length, 0);
  const r = await registry({ grant: false, confirm: true });
  assert.equal((await r.start()).ok, true);
  assert.ok(JSON.stringify(r.asks).includes(r.exe) && JSON.stringify(r.asks).includes('acp'), 'the dialog names the executable and arguments');
  assert.deepEqual(Object.keys(readGrants(r.dataDir)), [`${AGENT}-acp`]);
});

test('the grant is revalidated immediately before spawn: swapped executable bytes are refused and nothing is spawned', async () => {
  const r = await registry();
  writeFileSync(r.exe, '#!/bin/sh\necho swapped\n');
  assert.deepEqual(await r.start(), { ok: false, reason: 'renewal required' });
  assert.equal(r.fh.calls.length, 0);
  assert.equal(r.reg.pending(), 0, 'the slot was released');
});

test('spawn uses the granted realpath and the catalog args, the frame bound before parsing and the stdin cap (review M5)', async () => {
  const r = await registry();
  await r.start();
  const c = r.fh.calls[0]!;
  assert.equal(c.file, realpathSync.native(r.exe));
  assert.deepEqual([...c.args], ARGS);
  assert.equal(c.opts.maxLine, MAX_FRAME);
  assert.equal(typeof c.opts.onOverflow, 'function', 'an oversized line is dropped whole and reported');
  assert.equal(c.opts.maxStdin, 1 << 20);
});

test('review L3: only a ptyEnv-built environment reaches hold: no credential or Xaibo key (CRED14)', async () => {
  const r = await registry();
  await r.start();
  const env = r.fh.calls[0]!.opts.env;
  assert.equal(isPtyEnv(env), true);
  assert.equal('ANTHROPIC_API_KEY' in env || 'XAIBO_DATA_DIR' in env, false);
  assert.equal(JSON.stringify(env).includes('canary-key'), false);
});

test('review L4: session/new uses the spawn cwd (validated realpath); Load uses the stored session cwd, not the requested one', async () => {
  const r = await registry({ stored: { acp: true } });
  await r.start();
  const a = r.fh.calls[0]!;
  assert.equal(a.opts.cwd, realpathSync.native(r.work));
  assert.equal(a.written.find((m) => m.method === 'session/new')!.params!['cwd'], a.opts.cwd);
  assert.equal((await r.start({ op: 'load', session: 1 })).ok, true);
  const b = r.fh.calls[1]!;
  assert.equal(b.opts.cwd, realpathSync.native(r.other));
  assert.deepEqual(b.written.find((m) => m.method === 'session/load')!.params, { sessionId: 'sess-stored', cwd: b.opts.cwd, mcpServers: [] });
  assert.equal((await r.start({ cwd: 'relative/dir' })).ok, false, 'an unvalidated cwd never spawns');
});

test('Load only for a stored session an ACP channel of the same agent recorded, and never while it is locked (EC-20)', async () => {
  for (const o of [{ stored: { acp: false } }, { stored: { acp: true, agent: 'other' } }, { stored: { acp: true }, locked: true }, { stored: null }] as Options[]) {
    const r = await registry(o);
    assert.equal((await r.start({ op: 'load', session: 1 })).ok, false, JSON.stringify(o));
    assert.equal(r.fh.calls.length, 0, JSON.stringify(o));
  }
});

test('review M6: the version check is bound to the revalidated executable; an unverified or unknown version disables the operation', async () => {
  const r = await registry();
  await r.start();
  const fp = (await fingerprint(r.exe))!;
  assert.deepEqual(r.versions[0]!.slice(0, 2), [fp.exeReal, fp.exeSha256]);
  for (const version of ['2.0.0', null]) {
    const x = await registry({ version });
    assert.deepEqual(await x.start(), { ok: false, reason: 'No verified agent protocol support' }, String(version));
    assert.equal(x.fh.calls.length, 0);
  }
});

test('review H2: ps fails at spawn and on retry: End reports failed, the channel stays in Quit\'s count, the direct child is killed', async () => {
  const r = await registry({ psDown: true });
  const s = await r.start();
  assert.equal(s.ok, true);
  assert.deepEqual(await r.reg.handle({ op: 'end', handle: s.handle }, 1), { ok: true, result: 'failed' });
  assert.ok(r.reg.pending() >= 1, 'never reported stopped');
  assert.ok(r.fh.calls[0]!.kills.length > 0, 'signalled through its own handle (safe from pid reuse until reaped)');
});

test('Quit with an exited channel that still has descendants: counted by pending() and torn down', async () => {
  const r = await registry();
  await r.start();
  const child = r.fh.calls[0]!;
  r.procs.set(9001, { ppid: child.pid, tty: '??', start: 'S9001' });
  await r.reg.refresh();
  r.procs.delete(child.pid);
  r.procs.set(9001, { ppid: 1, tty: '??', start: 'S9001' }); // reparented after its parent exited
  child.opts.onExit(0, null);
  assert.equal(r.reg.pending(), 1);
  assert.deepEqual(await r.reg.endAll(), { failed: false });
  assert.ok(r.killed.some(([pid]) => pid === 9001));
  assert.equal(r.reg.pending(), 0);
});

test('renderer ops: typed and bounded only; method, executable, env, args or pid keys and unknown ops are invalid', () => {
  const valid = [
    { op: 'list' }, { op: 'prompt', handle: H1, text: 'hi' }, { op: 'cancel', handle: H1 },
    { op: 'respond', handle: H1, token: TOKEN, optionId: 'opt-allow' }, { op: 'end', handle: H1 },
  ];
  for (const v of valid) assert.deepEqual(parseAcpOp(v), v, JSON.stringify(v));
  const bad: unknown[] = [
    ...['method', 'exe', 'executable', 'env', 'args', 'pid', 'params', 'raw'].map((k) => ({ op: 'prompt', handle: H1, text: 'hi', [k]: 'x' })),
    { op: 'raw', handle: H1 }, { op: 'prompt', handle: H1, text: 'x'.repeat(64 * 1024 + 1) }, { op: 'prompt', handle: 'not-a-uuid', text: 'hi' },
    { op: 'respond', handle: H1, token: 'not-a-uuid', optionId: 'o' }, { op: 'respond', handle: H1, token: TOKEN, optionId: 'o'.repeat(129) },
    Object.assign(Object.create({ op: 'list' }) as object, {}), [{ op: 'list' }], null, 'list',
  ];
  for (const b of bad) assert.equal(parseAcpOp(b), null, JSON.stringify(b));
});

test('review M5: an acp command is bounded (<= 256 events, <= 1 MiB serialized) and every event must parse as report v1', () => {
  const ev = (i: number, content = 'x') => ({ v: 1, delivery_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, session_id: 'sess-0001', producer_id: 'acp', producer_seq: i, event: 'content.upsert', source_ts: '2026-01-01T00:00:00.000Z', item_id: `live:g:${i}`, payload: { revision: 1, role: 'assistant', kind: 'message', content, chunk_index: 0, final: true } });
  const cmd = (events: unknown[], over: Record<string, unknown> = {}) => ({ v: 1, type: 'acp', agent: AGENT, profile: 'default', session: 'sess-0001', generation: 'gen-1', history: false, events, ...over });
  assert.deepEqual(parseServiceCommand(cmd([ev(1)])), cmd([ev(1)]));
  assert.equal(parseServiceCommand(cmd(Array.from({ length: 257 }, (_, i) => ev(i)))), null, '257 events');
  assert.equal(parseServiceCommand(cmd([ev(1, 'y'.repeat(1 << 20))])), null, 'over 1 MiB');
  assert.equal(parseServiceCommand(cmd([{ ...ev(1), v: 2 }])), null, 'an event that is not report v1');
  assert.equal(parseServiceCommand(cmd([ev(1)], { history: 'yes' })), null);
  assert.equal(parseServiceCommand(cmd([ev(1)], { exe: '/bin/sh' })), null, 'unknown key');
});

test('Quit composition: one warning covers PTYs and Agent protocol channels; confirm ends both before shutdown', async () => {
  const log: string[] = [];
  const part = (name: string, n: number) => ({ pending: () => n, admission: (open: boolean) => { log.push(`${name}:admission:${open}`); }, endAll: async () => { log.push(`${name}:endAll`); return { failed: false }; } });
  const flow = createQuitFlow({
    ...composeQuit([part('pty', 2), part('acp', 1)]),
    ask: async (n: number) => { log.push(`ask:${n}`); return true; },
    shutdown: async () => { log.push('shutdown'); },
    exit: () => { log.push('exit'); },
    log: (e: string) => { log.push(`log:${e}`); },
  });
  flow.request(true);
  for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(log.filter((l) => l.startsWith('ask:')), ['ask:3'], 'one warning');
  assert.ok(['pty:admission:false', 'acp:admission:false', 'pty:endAll', 'acp:endAll'].every((x) => log.includes(x)));
  assert.ok(log.indexOf('acp:endAll') < log.indexOf('shutdown') && log.indexOf('pty:endAll') < log.indexOf('shutdown'));
});

test('review L5: the fake agent row enters only by injection: the registry reads no environment switch', () => {
  const src = readFileSync(join(import.meta.dirname, '..', '..', '..', 'src', 'main', 'acp.ts'), 'utf8');
  assert.equal(/process\.env|XAIBO_E2E|XAIBO_ACP/.test(src), false);
});

// ---- Security review fixes (fresh review of the T06 change: M-2, L-1..L-4) ------------------------------------------------

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Listed = { ok: true; channels: { handle: string; authority: string }[] };
const authority = async (r: Awaited<ReturnType<typeof registry>>) => ((await r.reg.handle({ op: 'list' }, 1)) as Listed).channels[0]?.authority;

test('review M-2: Quit during an in-flight launch: nothing spawns once admission closed, and endAll waits for the launch', async () => {
  let release!: () => void;
  const gate = new Promise<void>((res) => { release = res; });
  const r = await registry({ versionFn: async () => { await gate; return '1.0.0'; } });
  const s = r.start();
  while (!r.versions.length) await tick(2); // the launch is past its admission check, before hold()
  r.reg.admission(false);
  let ended = false;
  const all = r.reg.endAll().then((x) => { ended = true; return x; });
  await tick(20);
  assert.equal(ended, false, 'endAll waits for the launch in flight');
  release();
  assert.deepEqual(await s, { ok: false, reason: 'closed' }, 'admission is checked again right before spawn');
  assert.deepEqual(await all, { failed: false });
  assert.equal(r.fh.calls.length, 0, 'no orphan: nothing was spawned');
  assert.equal(r.reg.pending(), 0);
});

test('review L-1: on a protocol error the processes are recorded (ps) before the child stdin ends', async () => {
  const r = await registry({ bad: true });
  assert.deepEqual(await r.start(), { ok: false, reason: 'protocol-error' });
  const after = r.order.slice(r.order.indexOf('bad'));
  assert.ok(after.includes('end'), `stdin ends: ${after.join()}`);
  const ps = after.indexOf('ps');
  assert.ok(ps !== -1 && ps < after.indexOf('end'), `a snapshot first, then stdin ends: ${after.join()}`);
});

test('review L-2: a binding the service never acknowledges is stale at the ack deadline (fail closed, the agent kept); a late ack grants nothing', async () => {
  const r = await registry({ limits: { deadlines: { ack: 50 } } });
  const s = await r.start();
  assert.equal(s.ok, true);
  assert.equal(await authority(r), 'pending');
  await tick(150);
  assert.equal(await authority(r), 'stale', 'no acknowledgement within the deadline: no control');
  r.reg.acknowledge(r.sent[0]!.generation!, true);
  assert.equal(await authority(r), 'stale', 'a late acknowledgement of that generation is ignored');
  assert.deepEqual(await r.reg.handle({ op: 'prompt', handle: s.ok ? s.handle : '', text: 'x' }, 1), { ok: true, result: 'unavailable' });
  assert.deepEqual(r.fh.calls[0]!.kills, [], 'the agent keeps running (OQ-5); a rebind can restore control');
});

test('review L-3: the version is probed first and the grant revalidated last: bytes swapped during the probe are refused', async () => {
  const r = await registry({ versionFn: async (exeReal) => { writeFileSync(exeReal, '#!/bin/sh\necho swapped\n'); return '1.0.0'; } });
  assert.deepEqual(await r.start(), { ok: false, reason: 'renewal required' });
  assert.equal(r.fh.calls.length, 0, 'nothing spawned');
  assert.equal(r.reg.pending(), 0, 'the slot was released');
});

test('review L-4: two concurrent Loads of one stored session: the second is refused controlled (EC-20 lock from reservation)', async () => {
  const r = await registry({ stored: { acp: true }, versionFn: async () => { await tick(20); return '1.0.0'; } });
  const [a, b] = await Promise.all([r.start({ op: 'load', session: 1 }), r.start({ op: 'load', session: 1 })]);
  assert.deepEqual([a, b].filter((x) => x.ok).length, 1, JSON.stringify([a, b]));
  assert.deepEqual([a, b].find((x) => !x.ok), { ok: false, reason: 'controlled' });
  assert.equal(r.fh.calls.length, 1);
});

test('review L-4: start works when called without its object (no unbound this)', async () => {
  const r = await registry({ stored: { acp: true } });
  const { start } = r.reg;
  assert.equal((await start({ agent: AGENT, profileId: 'default', cwd: r.work, op: 'load', session: 1 })).ok, true);
});
