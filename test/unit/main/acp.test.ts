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
import { createExactVersion } from '../../../src/main/launch/version.ts';
import { isPtyEnv } from '../../../src/main/pty/env.ts';
import { composeQuit, createQuitFlow } from '../../../src/main/pty/quit.ts';
import type { Snapshot } from '../../../src/main/pty/teardown.ts';
import { MAX_FRAME } from '../../../src/shared/hook-protocol.ts';
import type { RunResult } from '../../../src/service/spawn.ts';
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

/** A scripted child: answers initialize (with the given agentCapabilities), session/new, session/load and session/resume;
 *  registers its pid in the fake process table. */
function fakeHold(procs: Snapshot, o: { fail?: (n: number) => boolean; bad?: boolean; order?: string[]; caps?: Record<string, unknown>; /** GA-6: method -> reply delay in ms (null: never answered) */ answer?: Record<string, number | null> } = {}) {
  const calls: Call[] = [];
  const hold = (file: string, args: readonly string[], opts: HoldOpts) => {
    const pid = 4000 + calls.length + 1;
    const call: Call = { file, args, opts, written: [], kills: [], pid };
    calls.push(call);
    if (o.fail?.(calls.length)) { queueMicrotask(() => opts.onExit(null, null)); return { write: () => false, end() {}, kill: () => false }; }
    procs.set(pid, { ppid: process.pid, tty: '??', start: `S${pid}` });
    const reply = (x: object, ms?: number | null) => {
      if (ms === null) return;
      const out = () => opts.onLine(JSON.stringify({ jsonrpc: '2.0', ...x }));
      if (ms === undefined) queueMicrotask(out); else setTimeout(out, ms);
    };
    return {
      pid,
      write(s: string) {
        for (const l of s.split('\n').filter(Boolean)) {
          const m = JSON.parse(l) as Msg;
          call.written.push(m);
          if (m.method === 'initialize' && o.bad) queueMicrotask(() => { o.order?.push('bad'); opts.onLine('{"jsonrpc":"2.0","id":'); }); // a protocol error
          else if (m.method === 'initialize') reply({ id: m.id, result: { protocolVersion: 1, agentCapabilities: o.caps ?? { loadSession: true } } });
          if (m.method === 'session/new') reply({ id: m.id, result: { sessionId: `sess-${pid}` } }, o.answer?.['session/new']);
          if (m.method === 'session/load' || m.method === 'session/resume') reply({ id: m.id, result: {} }, o.answer?.[m.method]);
        }
        return true;
      },
      end() { o.order?.push('end'); },
      kill(signal: string) { call.kills.push(signal); procs.delete(pid); return true; },
    };
  };
  return { hold, calls };
}

type Liveness = 'live' | 'uncertain' | 'not-live';
interface Options {
  version?: string | null; confirm?: boolean; grant?: boolean; fail?: (n: number) => boolean; psDown?: boolean; stored?: { acp: boolean; agent?: string; cwd?: string; liveness?: Liveness; nativeId?: string } | null; locked?: boolean;
  /** review fixes: a scripted version probe (the executable realpath, the sha256 and the launch environment), a malformed initialize reply, deadlines */
  versionFn?: (exeReal: string, sha256: string, env: Record<string, string>) => Promise<string | null>; bad?: boolean; limits?: { deadlines?: Record<string, number> };
  /** D-A-15 Part B: the agent id (grant key <id>-acp), its declaration, the initialize capabilities, the login PATH, the grant click time */
  id?: string; decl?: typeof ACP; caps?: Record<string, unknown>; loginPath?: string; clickMs?: number;
  /** XAIBO-PROD-708 review L2: called on every stored() read (1-based count) with the executable path */
  onStored?: (n: number, exe: string) => void;
  /** XAIBO-PROD-710: main's push of the channel list to the window */
  push?: (list: unknown[]) => void;
  /** GA-6: delayed or missing agent replies; the grant and End sheets as scripted; the profile label */
  answer?: Record<string, number | null>; confirmGrant?: (d: unknown, signal?: AbortSignal) => Promise<boolean>; confirmEnd?: (...a: unknown[]) => Promise<boolean>; profileLabel?: string;
}
async function registry(o: Options = {}) {
  const dir = realpathSync.native(tempDir('xacp-main-'));
  const home = join(dir, 'home'), work = join(dir, 'work'), other = join(dir, 'other'), bin = join(dir, 'bin'), dataDir = join(dir, 'data');
  for (const d of [home, work, other, bin]) mkdirSync(d);
  const id = o.id ?? AGENT;
  const exe = join(bin, id);
  writeFileSync(exe, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  if (o.grant !== false) await grantLaunch(dataDir, `${id}-acp`, { exe, template: ARGS, envKeys: [] }, 'bundled', await fingerprint(exe));
  const procs: Snapshot = new Map();
  const order: string[] = [], sent: { generation?: string }[] = [];
  const fh = fakeHold(procs, { ...(o.fail ? { fail: o.fail } : {}), ...(o.bad ? { bad: true } : {}), ...(o.caps ? { caps: o.caps } : {}), ...(o.answer ? { answer: o.answer } : {}), order });
  const asks: unknown[][] = [], versions: unknown[][] = [], killed: [number, string][] = [];
  let n = 0, mono = 0, reads = 0, liveness: Liveness = o.stored?.liveness ?? 'not-live';
  const reg = createAcpRegistry({
    dataDir,
    trusted: { PATH: '/usr/bin:/bin', HOME: home, LANG: 'en_US.UTF-8', ANTHROPIC_API_KEY: 'canary-key', XAIBO_DATA_DIR: dataDir },
    agent: (x: string) => (x === id || x === 'other' ? { displayName: 'Fake agent', exe, names: [id], acp: o.decl ?? ACP, ...(o.loginPath ? { loginPath: o.loginPath } : {}) } : null),
    version: async (...a: unknown[]) => { versions.push(a); return o.versionFn ? o.versionFn(...(a as [string, string, Record<string, string>])) : o.version === undefined ? '1.0.0' : o.version; },
    profile: () => ({ default: true }),
    confirmGrant: async (...a: unknown[]) => { asks.push(a); mono += o.clickMs ?? 1_000; return o.confirmGrant ? o.confirmGrant(a[0], a[1] as AbortSignal | undefined) : o.confirm ?? false; },
    confirmEnd: async (...a: unknown[]) => (o.confirmEnd ? o.confirmEnd(...a) : true),
    ...(o.profileLabel ? { profileLabel: () => o.profileLabel! } : {}),
    mono: () => mono, // D-A-15 Part B: the grant dialog's click delay and cooldown (flow.ts CLICK_MS, COOLDOWN_MS)
    // each stored session its own native id (code review L3: one native session is one lock, whatever its stored number)
    stored: (session: number) => { o.onStored?.(++reads, exe); return o.stored ? { agent: o.stored.agent ?? id, profile: 'default', nativeId: o.stored.nativeId ?? (session === 1 ? 'sess-stored' : `sess-stored-${session}`), cwd: o.stored.cwd ?? other, acp: o.stored.acp, liveness } : null; },
    locked: () => o.locked ?? false,
    send: (c: unknown) => { sent.push(c as { generation?: string }); },
    log: () => {},
    ps: async () => { order.push('ps'); return o.psDown ? null : new Map(procs); },
    kill: (pid: number, signal: string) => { killed.push([pid, signal]); return procs.delete(pid); },
    sleep: async () => {},
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    hold: fh.hold,
    ...(o.push ? { push: o.push } : {}),
    ...(o.limits ? { limits: o.limits as never } : {}),
  });
  reg.window(1);
  // XAIBO-PROD-708 review M1: the launch flow passes the executable its preview showed
  const start = (q: Record<string, unknown> = {}) => reg.start({ agent: id, profileId: 'default', cwd: work, op: 'start', exe, ...q });
  return { reg, fh, procs, asks, versions, killed, exe, dataDir, work, other, start, order, sent,
    tick: (ms: number) => { mono += ms; }, setLiveness: (l: Liveness) => { liveness = l; } };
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
    failed: async () => {}, // GA-1 a3: QuitDeps requires the failure sheet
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
  assert.equal((await start({ agent: AGENT, profileId: 'default', cwd: r.work, op: 'load', session: 1, exe: r.exe })).ok, true);
});

// ---- XAIBO-PROD-708 (V1A D-A-15 Part B; design .handoff/v1a-d15-design.md Part B with its review adoption: B-M2, B-L2; S-30,
// EC-20, EC-88): Agent protocol for agy 1.5.6. The agy declaration is injected here (acp-enable.test.ts pins that main reads it from
// the bundled catalog); the fake child answers initialize with agy's capability shape (ACP 2.4: camelCase plus snake_case duplicates
// and a vendor _meta).

const AGY = { args: ['acp'], protocolVersion: 1, verified: [{ version: '1.5.6', operations: ['start', 'load', 'resume', 'permission'], evidence: 'V1A-ACP-T1 2.4b; D-A-14, D-A-15' }] };
const SESSION_CAPS = { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {} };
const AGY_CAPS = { loadSession: true, load_session: true, sessionCapabilities: SESSION_CAPS, session_capabilities: SESSION_CAPS,
  promptCapabilities: { image: true, embeddedContext: true }, _meta: { 'vendor.example/auth': { logout: {} } } };
const NO_VERIFIED = 'No verified agent protocol support';
const ENABLED = new Set(['initialize', 'session/new', 'session/prompt', 'session/cancel', 'session/load', 'session/resume']);
const agy = (o: Options = {}) => registry({ id: 'agy', decl: AGY, caps: AGY_CAPS, version: '1.5.6', ...o });

test('D-A-15 Part B: agy 1.5.6 is offered start, load and resume (reason null); start, Load and Resume all run', async () => {
  const r = await agy({ stored: { acp: true } });
  assert.deepEqual((['start', 'load', 'resume'] as const).map((op) => r.reg.reason('agy', op)), [null, null, null]);
  assert.equal((await r.start()).ok, true, 'start');
  assert.equal((await r.start({ op: 'load', session: 1 })).ok, true, 'load');
  const s = await r.start({ op: 'resume', session: 2 });
  assert.equal(s.ok, true, `resume: ${JSON.stringify(s)}`);
});

test('D-A-15 Part B: Resume sends exactly session/resume { sessionId, cwd, mcpServers: [] } in the stored folder, never session/new or load', async () => {
  const r = await agy({ stored: { acp: true } });
  assert.equal((await r.start({ op: 'resume', session: 1 })).ok, true);
  const c = r.fh.calls[0]!;
  assert.equal(c.opts.cwd, realpathSync.native(r.other), 'the stored session folder, not the requested one');
  assert.deepEqual(c.written.map((m) => m.method), ['initialize', 'session/resume']);
  assert.deepEqual(c.written[1]!.params, { sessionId: 'sess-stored', cwd: c.opts.cwd, mcpServers: [] });
});

test('D-A-15 Part B: Resume refused without the acp mark (unavailable), under the EC-20 lock (controlled), unverified (NO_VERIFIED) or not advertised (NO_RESUME, torn down)', async () => {
  const unmarked = await agy({ stored: { acp: false } });
  assert.deepEqual(await unmarked.start({ op: 'resume', session: 1 }), { ok: false, reason: 'unavailable' });
  const locked = await agy({ stored: { acp: true }, locked: true });
  assert.deepEqual(await locked.start({ op: 'resume', session: 1 }), { ok: false, reason: 'controlled' });
  const unverified = await agy({ stored: { acp: true }, decl: { ...AGY, verified: [{ ...AGY.verified[0]!, operations: ['start', 'load', 'permission'] }] } });
  assert.deepEqual(await unverified.start({ op: 'resume', session: 1 }), { ok: false, reason: NO_VERIFIED });
  assert.equal(unverified.reg.reason('agy', 'resume'), NO_VERIFIED);
  for (const x of [unmarked, locked, unverified]) assert.equal(x.fh.calls.length, 0, 'nothing spawned');
  // only snake_case (or _meta) advertises resume: not advertised (camelCase only)
  const silent = await agy({ stored: { acp: true }, caps: { loadSession: true, session_capabilities: SESSION_CAPS, _meta: { sessionCapabilities: SESSION_CAPS } } });
  assert.deepEqual(await silent.start({ op: 'resume', session: 1 }), { ok: false, reason: 'Agent protocol resume unsupported' });
  const c = silent.fh.calls[0]!;
  assert.equal(c.written.some((m) => m.method === 'session/resume'), false, 'never sent');
  assert.ok(silent.killed.some(([pid]) => pid === c.pid), 'the agent is torn down');
});

test('D-A-15 Part B: only exactly 1.5.6 of the granted bytes (exactVersion): 1.5.7, 1.5.6-rc.1, 1.5.6.1, a failed run or bytes changed during the run = NO_VERIFIED', async () => {
  const out = (stdout: string, code = 0): RunResult => ({ code, signal: null, stdout: Buffer.from(stdout), timedOut: false, overflow: false, error: false });
  const cases: [string, (file: string) => RunResult, boolean][] = [
    ['1.5.6', () => out('1.5.6\n'), true],
    ['1.5.7', () => out('1.5.7\n'), false],
    ['prerelease', () => out('1.5.6-rc.1\n'), false],
    ['four parts', () => out('1.5.6.1\n'), false],
    ['non-zero exit', () => out('1.5.6\n', 1), false],
    ['bytes changed during the run', (file) => { writeFileSync(file, '#!/bin/sh\necho swapped\n'); return out('1.5.6\n'); }, false],
  ];
  for (const [why, run, ok] of cases) {
    const r = await agy({ versionFn: createExactVersion({ run: async (file: string) => run(file) }) });
    const s = await r.start();
    if (ok) assert.equal(s.ok, true, `${why}: ${JSON.stringify(s)}`);
    else { assert.deepEqual(s, { ok: false, reason: NO_VERIFIED }, why); assert.equal(r.fh.calls.length, 0, why); }
  }
});

test('D-A-15 Part B (review A-L2, B-L2): the version probe and the agent get the one ptyEnv environment, PATH from the login environment', async () => {
  const r = await agy({ loginPath: '/login/bin:relative:/usr/bin:/bin' });
  assert.equal((await r.start()).ok, true);
  const probe = r.versions[0]![2] as Record<string, string> | undefined;
  assert.equal(isPtyEnv(probe), true, "the probe never runs with main's own environment");
  const env = r.fh.calls[0]!.opts.env;
  assert.equal(env.PATH, '/login/bin:/usr/bin:/bin', 'absolute login PATH entries only (T07 review M4)');
  assert.equal(probe!.PATH, env.PATH, 'the probe runs with the launch environment');
});

test('D-A-15 Part B (review B-M2): Load and Resume are refused while the session is live or uncertain, and read again right before spawn', async () => {
  for (const liveness of ['live', 'uncertain'] as const) for (const op of ['load', 'resume']) {
    const r = await agy({ stored: { acp: true, liveness } });
    assert.deepEqual(await r.start({ op, session: 1 }), { ok: false, reason: 'concurrent' }, `${op} ${liveness}`);
    assert.equal(r.fh.calls.length, 0);
  }
  for (const op of ['load', 'resume']) {
    let r!: Awaited<ReturnType<typeof agy>>;
    r = await agy({ stored: { acp: true }, versionFn: async () => { r.setLiveness('live'); return '1.5.6'; } });
    assert.deepEqual(await r.start({ op, session: 1 }), { ok: false, reason: 'concurrent' }, `${op}: live by the time of the spawn`);
    assert.equal(r.fh.calls.length, 0);
    assert.equal(r.reg.pending(), 0);
    assert.equal(r.reg.controlled(1), false, 'the reservation is released');
  }
});

test('D-A-15 Part B: a grant confirmed within 750 ms of the dialog opening counts as Cancel; a cancelled or declined dialog does not reopen for 5 s', async () => {
  const r = await agy({ grant: false, confirm: true, clickMs: 100 });
  assert.deepEqual(await r.start(), { ok: false, reason: 'cancelled' });
  assert.deepEqual(Object.keys(readGrants(r.dataDir)), [], 'nothing granted');
  assert.equal(r.fh.calls.length, 0);
  r.tick(1_000);
  assert.deepEqual(await r.start(), { ok: false, reason: 'busy' }, 'cooldown');
  assert.equal(r.asks.length, 1, 'no second dialog within the cooldown');
  r.tick(5_000);
  await r.start();
  assert.equal(r.asks.length, 2, 'after the cooldown the dialog opens again');
  const d = await agy({ grant: false, confirm: false });
  assert.deepEqual(await d.start(), { ok: false, reason: 'grant required' });
  assert.deepEqual(await d.start(), { ok: false, reason: 'busy' }, 'a declined dialog starts the cooldown too');
  assert.equal(d.asks.length, 1);
});

test('D-A-15 Part B: across start, prompt, Interrupt, Load, Resume and End the agent only sees enabled methods (never session/list, session/close or authenticate)', async () => {
  const r = await agy({ stored: { acp: true } });
  const a = await r.start();
  assert.equal(a.ok, true);
  const h = a.ok ? a.handle : '';
  r.reg.acknowledge(r.sent[0]!.generation!, true);
  assert.deepEqual(await r.reg.handle({ op: 'prompt', handle: h, text: 'hi' }, 1), { ok: true, result: 'sent' });
  assert.deepEqual(await r.reg.handle({ op: 'cancel', handle: h }, 1), { ok: true, result: 'sent' });
  assert.equal((await r.start({ op: 'load', session: 1 })).ok, true, 'load');
  assert.equal((await r.start({ op: 'resume', session: 2 })).ok, true, 'resume');
  assert.deepEqual(await r.reg.handle({ op: 'end', handle: h }, 1), { ok: true, result: 'ended' });
  const methods = new Set(r.fh.calls.flatMap((c) => c.written.flatMap((m) => (m.method ? [m.method] : []))));
  assert.deepEqual([...methods].filter((m) => !ENABLED.has(m)), []);
  for (const m of ['session/list', 'session/close', 'authenticate']) assert.equal(methods.has(m), false, m);
  assert.ok(methods.has('session/resume') && methods.has('session/load'));
});

// ---- XAIBO-PROD-708 code review (.handoff/v1a-708-review.md): M1, L2, L3 at the registry.

test('review M1: start refuses an executable other than the one the preview showed (changed); nothing spawned', async () => {
  const r = await agy({ stored: { acp: true } });
  for (const op of ['start', 'load', 'resume'] as const)
    assert.deepEqual(await r.start({ op, session: 1, exe: '/synthetic/other/agy' }), { ok: false, reason: 'changed' }, op);
  assert.equal(r.fh.calls.length, 0);
  assert.equal(r.asks.length, 0, 'no grant dialog for it either');
});

test('review L2: the liveness re-read comes before the final grant revalidation: bytes swapped during it are refused, nothing spawned', async () => {
  for (const op of ['load', 'resume'] as const) {
    const r = await agy({ stored: { acp: true }, onStored: (n, exe) => { if (n === 2) writeFileSync(exe, '#!/bin/sh\necho swapped\n'); } });
    assert.deepEqual(await r.start({ op, session: 1 }), { ok: false, reason: 'renewal required' }, op);
    assert.equal(r.fh.calls.length, 0, op);
    assert.equal(r.reg.controlled(1), false, 'the reservation is released');
  }
});

test('review L3: a start channel still running, or whose End teardown failed, locks its (agent, profile, session id) for Load and Resume', async () => {
  const NATIVE = 'sess-4001'; // the fake child's session/new answer for the first spawn (pid 4001)
  for (const op of ['load', 'resume'] as const) {
    const r = await agy({ stored: { acp: true, nativeId: NATIVE } });
    assert.equal((await r.start()).ok, true);
    assert.equal(r.reg.controlled(1, { agent: 'agy', profile: 'default', thread: NATIVE }), true, 'matched by native id');
    assert.equal(r.reg.controlled(1, { agent: 'agy', profile: 'default', thread: 'sess-other' }), false);
    assert.deepEqual(await r.start({ op, session: 1 }), { ok: false, reason: 'controlled' }, `${op}: the start channel runs`);
    assert.equal(r.fh.calls.length, 1, op);
  }
  const f = await agy({ stored: { acp: true, nativeId: NATIVE }, psDown: true });
  const s = await f.start();
  assert.equal(s.ok, true);
  assert.deepEqual(await f.reg.handle({ op: 'end', handle: s.ok ? s.handle : '' }, 1), { ok: true, result: 'failed' });
  for (const op of ['load', 'resume'] as const) assert.deepEqual(await f.start({ op, session: 1 }), { ok: false, reason: 'controlled' }, `${op}: teardown failed`);
  assert.equal(f.fh.calls.length, 1);
});

// ---- XAIBO-PROD-710 (V1A-T06b; design .handoff/v1a-t06b-design.md scope 1) ----

test('T06b: the list names agent, profile, native id and whether a turn runs; every change is pushed to the window', async () => {
  const pushes: unknown[][] = [];
  const r = await registry({ push: (l: unknown[]) => { pushes.push(l); } });
  assert.equal((await r.start()).ok, true);
  const list = (await r.reg.handle({ op: 'list' }, 1)) as { ok: true; channels: Record<string, unknown>[] };
  const c = list.channels[0]!;
  assert.deepEqual(Object.keys(c).sort(), ['active', 'agent', 'authority', 'coverage', 'handle', 'nativeId', 'pending', 'permission', 'profile', 'profileLabel', 'session', 'title']); // GA-2 f5: the profile label is listed
  assert.deepEqual([c.agent, c.profile, c.active], [AGENT, 'default', false]);
  assert.match(String(c.nativeId), /^sess-\d+$/, 'the session id of its own session/new answer');
  await tick(10);
  assert.ok(pushes.length > 0, 'pushed');
  assert.deepEqual(pushes.at(-1), list.channels, 'the push is the list');
});

test('T06b review M1, M4: active while a prompt runs and a second prompt is refused busy; the ack is pushed to the window', async () => {
  const pushes: { authority: string; active: boolean }[][] = [];
  const r = await registry({ push: (l: unknown[]) => { pushes.push(l as never); } });
  const a = await r.start();
  const h = a.ok ? a.handle : '';
  r.reg.acknowledge(r.sent[0]!.generation!, true);
  await tick(10);
  assert.equal(pushes.at(-1)?.[0]?.authority, 'controlled', 'M4: the acknowledgement reaches the window');
  assert.deepEqual(await r.reg.handle({ op: 'prompt', handle: h, text: 'hi' }, 1), { ok: true, result: 'sent' });
  await tick(10);
  assert.equal(pushes.at(-1)?.[0]?.active, true, 'M1: a turn runs until the prompt is answered');
  assert.deepEqual(await r.reg.handle({ op: 'prompt', handle: h, text: 'again' }, 1), { ok: true, result: 'busy' });
});

// ---- XAIBO-PROD-710 code review M2 (T06b review M4): every state change reaches the window; changes in one tick are one push ----

test('review M2: service loss, ack timeout, agent exit, End and a window change each push the new list; one tick = one push', async () => {
  type Pushed = { handle: string; authority: string; pending: { card: string; token: string | null }[] }[];
  const PERM = (sid: string) => JSON.stringify({ jsonrpc: '2.0', id: 'p-1', method: 'session/request_permission', params: { sessionId: sid,
    toolCall: { toolCallId: 'T-1', title: 'Write file', kind: 'edit', locations: [{ path: 'notes.txt' }] }, options: [{ optionId: 'o-allow', name: 'Allow', kind: 'allow_once' }] } });
  async function setup(o: Options = {}, ack = true) {
    const pushes: Pushed[] = [];
    const r = await registry({ ...o, push: (l: unknown[]) => { pushes.push(l as Pushed); } });
    const s = await r.start();
    assert.equal(s.ok, true);
    if (ack) r.reg.acknowledge(r.sent[0]!.generation!, true);
    await tick(10);
    return { r, pushes, handle: s.ok ? s.handle : '' };
  }
  const rows: [string, Options, boolean, (x: Awaited<ReturnType<typeof setup>>) => unknown, (last: Pushed, x: Awaited<ReturnType<typeof setup>>) => void][] = [
    ['service loss', {}, true, (x) => x.r.reg.serviceLost(), (l) => assert.equal(l[0]!.authority, 'stale')],
    ['ack timeout', { limits: { deadlines: { ack: 50 } } }, false, () => tick(150), (l) => assert.equal(l[0]!.authority, 'stale')],
    ['agent exit', {}, true, (x) => x.r.fh.calls[0]!.opts.onExit(0, null), (l) => assert.equal(l[0]!.authority, 'lost')],
    ['End', {}, true, (x) => x.r.reg.handle({ op: 'end', handle: x.handle }, 1), (l, x) => assert.equal(l.some((c) => c.handle === x.handle), false)],
  ];
  for (const [why, o, ack, act, check] of rows) {
    const x = await setup(o, ack);
    const n = x.pushes.length;
    await act(x);
    await tick(10);
    assert.ok(x.pushes.length > n, `${why}: pushed`);
    check(x.pushes.at(-1)!, x);
  }
  const w = await setup();
  w.r.fh.calls[0]!.opts.onLine(PERM('sess-4001'));
  await tick(10);
  const before = w.pushes.at(-1)![0]!.pending[0]!;
  w.r.reg.window(2);
  await tick(10);
  const after = w.pushes.at(-1)![0]!.pending[0]!;
  assert.equal(after.card, before.card, 'window change: the same card');
  assert.notEqual(after.token, before.token, 'window change: a new token');
  const n = w.pushes.length;
  w.r.reg.serviceLost();
  w.r.reg.window(1);
  await tick(10);
  assert.equal(w.pushes.length, n + 1, 'several changes in one tick: one push');
});

// ---- v1-A gate round 1, GA-3 (.handoff/gateA-r1-triage.md) ----

test('GA-3 d1: a running Agent protocol channel reports its cwd for the worktree in-use check', async () => {
  const r = await registry();
  assert.equal((await r.start()).ok, true);
  assert.deepEqual((r.reg as unknown as { cwds(): string[] }).cwds(), [realpathSync.native(r.work)]);
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md, Main process) ----

test('GA-6 R-M1: a session/new answered after the ack deadline still binds: the ack timer starts at the first batch sent, not at spawn', async () => {
  const r = await registry({ limits: { deadlines: { ack: 50 } }, answer: { 'session/new': 100 } });
  const s = await r.start();
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.ok(r.sent.length > 0, 'session.start reached the service (not dropped as stale before anything was sent)');
  r.reg.acknowledge(r.sent[0]!.generation!, true);
  assert.equal(await authority(r), 'controlled');
});

test('GA-6 R-M2: Quit while a Load waits for an agent that never answers: endAll closes the not-ready channel and resolves within the teardown grace', async () => {
  const r = await registry({ stored: { acp: true }, answer: { 'session/load': null }, limits: { deadlines: { load: 3_000 } } });
  const s = r.start({ op: 'load', session: 1 });
  while (!r.fh.calls[0]?.written.some((m) => m.method === 'session/load')) await tick(2);
  r.reg.admission(false);
  const res = await Promise.race([r.reg.endAll(), tick(1_000).then(() => 'timeout' as const)]);
  assert.notEqual(res, 'timeout', 'endAll does not wait for the load deadline');
  assert.deepEqual(res, { failed: false });
  assert.equal((await s).ok, false);
  assert.equal(r.reg.pending(), 0);
});

test('GA-6 R-M2: Quit while the grant sheet is open: admission(false) aborts it (abort = Cancel), endAll resolves and nothing spawns', async () => {
  const r = await registry({ grant: false, confirmGrant: (_d, signal) => new Promise<boolean>((res) => signal?.addEventListener('abort', () => res(true))) });
  const s = r.start();
  while (!r.asks.length) await tick(2);
  r.reg.admission(false);
  const res = await Promise.race([r.reg.endAll(), tick(1_000).then(() => 'timeout' as const)]);
  assert.notEqual(res, 'timeout', 'endAll does not wait on an open grant sheet');
  assert.deepEqual(res, { failed: false });
  assert.equal((await s).ok, false, 'an aborted sheet is Cancel');
  assert.equal(r.fh.calls.length, 0, 'nothing spawned');
  assert.deepEqual(readGrants(r.dataDir), {}, 'no grant recorded');
});

test('GA-6 R-m6: the Agent protocol End sheet names agent, profile and cwd, with a right-to-left override in the folder shown escaped', async () => {
  const RLO = String.fromCodePoint(0x202e);
  const ends: unknown[][] = [];
  const r = await registry({ profileLabel: 'Work profile', confirmEnd: async (...a: unknown[]) => { ends.push(a); return true; } });
  const dir = join(r.work, '..', `pro${RLO}js`);
  mkdirSync(dir);
  const s = await r.start({ cwd: dir });
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.deepEqual(await r.reg.handle({ op: 'end', handle: s.ok ? s.handle : '' }, 1), { ok: true, result: 'ended' });
  const detail = ends[0]!.filter((x): x is string => typeof x === 'string').join('\n');
  assert.equal(detail.includes(RLO), false, `no raw bidi override: ${JSON.stringify(detail)}`);
  assert.match(detail, /\\u\{?202E\}?/i, 'the override shown as an escape');
  assert.match(detail, /Fake agent/);
  assert.match(detail, /Work profile/, 'the profile');
  assert.ok(detail.includes(join(r.work, '..')), `the cwd, not only its folder name: ${JSON.stringify(detail)}`);
});

// ---- V1C-T08b (XAIBO-PROD-760; plan V1C-T08 record F r4 section 4): the MCP control adapter ----

test('V1C-T08b: MCP adapter: target by generation with the in-flight prompt; compare-and-write on that prompt; a replacement client never reconciles an older one', async () => {
  const r = await registry();
  const a = await r.start(), b = await r.start();
  const h1 = a.ok ? a.handle : '', h2 = b.ok ? b.handle : '';
  const g1 = r.sent[0]!.generation!, g2 = r.sent[1]!.generation!;
  r.reg.acknowledge(g1, true);
  r.reg.acknowledge(g2, true);
  const views = ((await r.reg.handle({ op: 'list' }, 1)) as Listed).channels as unknown as { handle: string; agent: string; profile: string; nativeId: string | null }[];
  const v1 = views.find((v) => v.handle === h1)!;
  const key = { agent: v1.agent, profile: v1.profile, sessionId: v1.nativeId! };
  assert.deepEqual(r.reg.mcp.target(g1, key), { handle: h1, turn: null });
  assert.equal(r.reg.mcp.target(g2, key), null, 'another channel\'s generation');
  await r.reg.handle({ op: 'prompt', handle: h1, text: 'hi' }, 1);
  await r.reg.handle({ op: 'prompt', handle: h2, text: 'hi' }, 1);
  const p1 = r.fh.calls[0]!.written.filter((m) => m.method === 'session/prompt').at(-1)!;
  const p2 = r.fh.calls[1]!.written.filter((m) => m.method === 'session/prompt').at(-1)!;
  assert.equal(p1.id, p2.id, 'prompt ids are client-local');
  const n = String(p1.id);
  assert.deepEqual(r.reg.mcp.target(g1, key), { handle: h1, turn: n });
  assert.equal(r.reg.mcp.interrupt(h1, g1, String(Number(n) + 1)), 'changed');
  assert.equal(r.fh.calls[0]!.written.some((m) => m.method === 'session/cancel'), false);
  assert.equal(r.reg.mcp.interrupt(h1, g1, n), 'written');
  assert.equal(r.fh.calls[0]!.written.some((m) => m.method === 'session/cancel'), true);
  r.fh.calls[1]!.opts.onLine(JSON.stringify({ jsonrpc: '2.0', id: p2.id, result: { stopReason: 'cancelled' } }));
  await new Promise((x) => setImmediate(x));
  assert.equal(r.reg.mcp.evidence(h1, n), 'current', 'the other client settling the same prompt number says nothing about this one');
  r.fh.calls[0]!.opts.onLine(JSON.stringify({ jsonrpc: '2.0', id: p1.id, result: { stopReason: 'cancelled' } }));
  await new Promise((x) => setImmediate(x));
  assert.equal(r.reg.mcp.evidence(h1, n), 'stopped');
});

test('V1C-T08b code review 2: a closed client with its process still running is not evidence; the close-settled prompt proves nothing', async () => {
  const r = await registry();
  const a = await r.start();
  const h = a.ok ? a.handle : '';
  const gen = r.sent[0]!.generation!;
  r.reg.acknowledge(gen, true);
  await r.reg.handle({ op: 'prompt', handle: h, text: 'hi' }, 1);
  const n = String(r.fh.calls[0]!.written.filter((m) => m.method === 'session/prompt').at(-1)!.id);
  assert.equal(r.reg.mcp.interrupt(h, gen, n), 'written');
  r.fh.calls[0]!.opts.onLine('{"jsonrpc":"2.0","id":'); // a protocol error closes the client; no process exit yet
  await new Promise((x) => setImmediate(x));
  assert.equal(r.reg.mcp.evidence(h, n), 'lost');
});
