// XAIBO-PROD-689 (V1A-T03b; plan v1-A shared security boundaries; design §6.15.2): the renderer-facing PTY bridge in main. Bounded typed
// ops on opaque handles that main registered; nothing about the process (pid, tty, cwd, env, argv) leaves main; input follows the
// registered authority; End is confirmed in main (Cancel default) and never reported as ended without a clean teardown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPtyBridge } from '../../src/main/pty/bridge.ts';
import { CSP } from '../../src/main/policy.ts';
import { ptyStubRow } from '../../src/main/pty/bridge.ts';

type Msg = Record<string, unknown>;
function make(o: { confirm?: boolean | (() => Promise<boolean>); endResult?: { failed: boolean } | null; endWait?: Promise<void> } = {}) {
  const calls: unknown[][] = []; const sent: Msg[] = []; let fn: ((m: Msg) => void) | null = null;
  const live = new Map<string, { running: boolean }>([['h-1', { running: true }], ['h-2', { running: true }], ['h-9', { running: true }]]);
  const host = {
    live: () => [...live.entries()].map(([handle, r]) => ({ handle, running: r.running, remaining: 0 })),
    attach: (h: string) => (calls.push(['attach', h]), live.has(h) ? { seq: 4, data: 'abcd', truncated: false, exit: null } : null),
    write: (h: string, d: string) => (calls.push(['write', h, d]), 'ok' as const),
    resize: (h: string, c: number, r: number) => (calls.push(['resize', h, c, r]), 'ok' as const),
    end: async (h: string) => (calls.push(['end', h]), await o.endWait, o.endResult === undefined ? { targets: 1, hupSurvivors: 0, killed: 0, failed: false } : o.endResult === null ? null : { targets: 1, hupSurvivors: 0, killed: 0, ...o.endResult }),
    subscribe: (f: (m: Msg) => void) => { fn = f; return { ack: (h: string, n: number) => calls.push(['ack', h, n]), resume: (h: string) => calls.push(['resume', h]), close: () => calls.push(['close']) }; },
  };
  const confirms: string[] = []; const signals: AbortSignal[] = [];
  const bridge = createPtyBridge({
    host: host as never, send: (m) => sent.push(m as Msg),
    confirmEnd: async (title, signal) => { confirms.push(title); signals.push(signal); return typeof o.confirm === 'function' ? o.confirm() : o.confirm ?? true; },
  });
  bridge.register('h-1', { title: 'Test terminal', session: 7, authority: 'controlled', cols: 80, rows: 24 });
  bridge.register('h-2', { title: 'Second', session: null, authority: 'unbound', cols: 100, rows: 30 });
  return { bridge, calls, sent, confirms, signals, live, emit: (m: Msg) => fn!(m) };
}

test('list: only registered terminals, only title, session, authority and process state (no pid, tty, cwd, env or argv)', async () => {
  const { bridge } = make();
  const r = await bridge.handle({ op: 'list' }) as { ok: true; terminals: Msg[] };
  assert.equal(r.ok, true);
  assert.deepEqual(r.terminals, [
    { handle: 'h-1', title: 'Test terminal', session: 7, authority: 'controlled', running: true, exit: null, cols: 80, rows: 24, launch: null },
    { handle: 'h-2', title: 'Second', session: null, authority: 'unbound', running: true, exit: null, cols: 100, rows: 30, launch: null },
  ]);
});

test('inputAllowed follows the registered authority; unknown and unbound handles are denied', () => {
  const { bridge } = make();
  assert.equal(bridge.inputAllowed('h-1'), true);
  assert.equal(bridge.inputAllowed('h-2'), false);
  assert.equal(bridge.inputAllowed('h-9'), false);
  assert.equal(bridge.inputAllowed('nope'), false);
});

test('malformed requests are refused without touching the host', async () => {
  const { bridge, calls } = make();
  for (const bad of [null, 'list', 1, [], {}, { op: 'spawn', file: '/bin/sh' }, { op: 'attach' }, { op: 'attach', handle: 5 }, { op: 'attach', handle: 'x'.repeat(65) },
    { op: 'write', handle: 'h-1' }, { op: 'write', handle: 'h-1', data: 7 }, { op: 'write', handle: 'h-1', data: 'x'.repeat(65_537) },
    { op: 'resize', handle: 'h-1', cols: 80.5, rows: 24 }, { op: 'resize', handle: 'h-1', cols: '80', rows: 24 }, { op: 'ack', handle: 'h-1', n: -1 }, { op: 'ack', handle: 'h-1', n: 1.5 },
    { op: 'list', __proto__: { op: 'end' } }, Object.create({ op: 'list' })])
    assert.deepEqual(await bridge.handle(bad), { ok: false, code: 'invalid' }, JSON.stringify(bad)?.slice(0, 50));
  assert.deepEqual(calls, []);
});

test('a handle main never registered is unknown to every op, even when the host has it', async () => {
  const { bridge, calls } = make();
  for (const r of [{ op: 'attach', handle: 'h-9' }, { op: 'write', handle: 'h-9', data: 'x' }, { op: 'resize', handle: 'h-9', cols: 80, rows: 24 }, { op: 'end', handle: 'h-9' }, { op: 'ack', handle: 'h-9', n: 1 }])
    assert.deepEqual(await bridge.handle(r), { ok: false, code: 'unknown' });
  assert.deepEqual(calls, []);
});

test('attach returns the replay with the PTY size and resumes live delivery in the same step; write, resize and ack go to the host', async () => {
  const { bridge, calls, emit } = make();
  assert.deepEqual(await bridge.handle({ op: 'attach', handle: 'h-1' }), { ok: true, replay: { seq: 4, data: 'abcd', truncated: false, exit: null, cols: 80, rows: 24 } });
  assert.deepEqual(calls.splice(0), [['attach', 'h-1'], ['resume', 'h-1']]);
  assert.deepEqual(await bridge.handle({ op: 'write', handle: 'h-1', data: 'ls\r' }), { ok: true, result: 'ok' });
  assert.deepEqual(await bridge.handle({ op: 'resize', handle: 'h-1', cols: 100, rows: 30 }), { ok: true, result: 'ok' });
  emit({ handle: 'h-1', seq: 5, data: 'x'.repeat(10) });
  assert.deepEqual(await bridge.handle({ op: 'ack', handle: 'h-1', n: 4 }), { ok: true });
  assert.deepEqual(calls, [['write', 'h-1', 'ls\r'], ['resize', 'h-1', 100, 30], ['ack', 'h-1', 4]]);
  const r = await bridge.handle({ op: 'list' }) as unknown as { terminals: Msg[] };
  assert.deepEqual([r.terminals[0]!.cols, r.terminals[0]!.rows], [100, 30]); // a successful resize is the new PTY size
});

test('ack is clamped to what main sent and the view has not acked yet, so a renderer cannot switch backpressure off (review M6)', async () => {
  const { bridge, calls, emit } = make();
  emit({ handle: 'h-1', seq: 5, data: 'x'.repeat(10) });
  await bridge.handle({ op: 'ack', handle: 'h-1', n: 1_000_000 });
  await bridge.handle({ op: 'ack', handle: 'h-1', n: 5 });
  assert.deepEqual(calls.filter((x) => x[0] === 'ack'), [['ack', 'h-1', 10], ['ack', 'h-1', 0]]);
  await bridge.handle({ op: 'attach', handle: 'h-1' }); // re-attach: outstanding starts again from zero
  emit({ handle: 'h-1', seq: 6, data: 'yy' });
  await bridge.handle({ op: 'ack', handle: 'h-1', n: 9 });
  assert.deepEqual(calls.filter((x) => x[0] === 'ack').at(-1), ['ack', 'h-1', 2]);
});

test('host messages are forwarded; exit is kept for the list; register announces a change', () => {
  const { bridge, sent, emit } = make();
  assert.deepEqual(sent.splice(0), [{ changed: true }, { changed: true }]);
  emit({ handle: 'h-1', seq: 5, data: 'e' });
  emit({ handle: 'h-1', exit: { code: 3, signal: null } });
  emit({ handle: 'h-9', seq: 1, data: 'unregistered' });
  assert.deepEqual(sent, [{ handle: 'h-1', seq: 5, data: 'e' }, { handle: 'h-1', exit: { code: 3, signal: null } }, { changed: true }]);
  return bridge.handle({ op: 'list' }).then((r) => assert.deepEqual((r as unknown as { terminals: Msg[] }).terminals[0]!.exit, { code: 3, signal: null }));
});

test('a terminal the host dropped leaves the list', async () => {
  const { bridge, live } = make();
  live.delete('h-2');
  const r = await bridge.handle({ op: 'list' }) as unknown as { terminals: Msg[] };
  assert.deepEqual(r.terminals.map((t) => t.handle), ['h-1']);
  assert.deepEqual(await bridge.handle({ op: 'attach', handle: 'h-2' }), { ok: false, code: 'unknown' });
});

test('End: Cancel stops nothing; confirm ends through main; a failed or unproven teardown is failed, never ended', async () => {
  { const { bridge, calls, confirms } = make({ confirm: false });
    assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-1' }), { ok: true, result: 'cancelled' });
    assert.deepEqual(calls, []); assert.deepEqual(confirms, ['Test terminal']); }
  { const { bridge, calls } = make();
    assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-1' }), { ok: true, result: 'ended' });
    assert.deepEqual(calls, [['end', 'h-1']]); }
  { const { bridge } = make({ endResult: { failed: true } });
    assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-1' }), { ok: true, result: 'failed' }); }
  // code review 7: the host forgets an exited terminal only when no recorded process is left
  { const { bridge } = make({ endResult: null });
    assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-1' }), { ok: true, result: 'ended' }); }
});

test('End: one confirmation per window at a time; another End while it is open is busy (review L11)', { timeout: 2_000 }, async () => {
  let open!: (v: boolean) => void;
  const { bridge, confirms } = make({ confirm: () => new Promise((r) => { open = r; }) });
  const first = bridge.handle({ op: 'end', handle: 'h-1' });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-1' }), { ok: true, result: 'busy' });
  assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-2' }), { ok: true, result: 'busy' });
  open(false);
  assert.deepEqual(await first, { ok: true, result: 'cancelled' });
  assert.equal(confirms.length, 1);
});

test('End: abort (Quit taking over) closes an open confirmation and ends nothing (review L11)', { timeout: 2_000 }, async () => {
  const { bridge, calls, signals } = make({ confirm: () => new Promise<boolean>(() => {}) });
  const first = bridge.handle({ op: 'end', handle: 'h-1' });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(signals[0]!.aborted, false);
  bridge.abort();
  assert.equal(signals[0]!.aborted, true);
  assert.deepEqual(await first, { ok: true, result: 'cancelled' });
  assert.deepEqual(calls.filter((x) => x[0] === 'end'), []);
});

test('CSP: inline <style> elements allowed for xterm only, style attributes and everything else unchanged (review L8); meta matches header', () => {
  assert.equal(CSP, "default-src 'self'; connect-src 'self'; style-src 'self'; style-src-elem 'self' 'unsafe-inline'");
  const html = readFileSync(new URL('../../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(html, new RegExp(`<meta http-equiv="Content-Security-Policy" content="${CSP.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}">`));
});

test('the PTY test route is read only from the trusted env (XAIBO_E2E marker) with an explicit data dir; it alone registers controlled (review L7)', () => {
  const src = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8');
  assert.match(src, /ptyStubRow\(trusted\)/);
  assert.equal(src.match(/authority: 'controlled'/g)?.length, 1);
  for (const f of ['bridge.ts', 'host.ts', 'quit.ts', 'env.ts', 'teardown.ts']) assert.doesNotMatch(readFileSync(new URL(`../../src/main/pty/${f}`, import.meta.url), 'utf8'), /authority: 'controlled'/, f);
  assert.doesNotMatch(src, /XAIBO_PTY_STUB/); // read only by ptyStubRow, from the trusted env
  assert.match(src, /inputAllowed: \(h\) => bridge\.inputAllowed\(h\)/);
});

test('ptyStubRow: a positive integer row id, only under the E2E marker and an explicit XAIBO_DATA_DIR', () => {
  assert.equal(ptyStubRow({ XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/x', XAIBO_PTY_STUB: '7' }), 7);
  for (const env of [{ XAIBO_DATA_DIR: '/tmp/x', XAIBO_PTY_STUB: '7' }, { XAIBO_E2E: '1', XAIBO_PTY_STUB: '7' }, { XAIBO_E2E: '1', XAIBO_DATA_DIR: '', XAIBO_PTY_STUB: '7' },
    { XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/x', XAIBO_PTY_STUB: '0' }, { XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/x', XAIBO_PTY_STUB: '7.5' }, { XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/x', XAIBO_PTY_STUB: '1e3' },
    { XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/x' }])
    assert.equal(ptyStubRow(env), null, JSON.stringify(env));
});

test('End: the sheet slot stays taken until teardown finishes (code review 5)', { timeout: 2_000 }, async () => {
  let done!: () => void;
  const { bridge, confirms } = make({ endWait: new Promise<void>((r) => { done = r; }) });
  const first = bridge.handle({ op: 'end', handle: 'h-1' });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-2' }), { ok: true, result: 'busy' });
  done();
  assert.deepEqual(await first, { ok: true, result: 'ended' });
  assert.equal(confirms.length, 1);
});

test('End: after abort (Quit) no new sheet opens until admission reopens (code review 5)', { timeout: 2_000 }, async () => {
  const { bridge, confirms, calls } = make();
  bridge.abort();
  assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-1' }), { ok: true, result: 'cancelled' });
  assert.equal(confirms.length, 0);
  bridge.reopen();
  assert.deepEqual(await bridge.handle({ op: 'end', handle: 'h-1' }), { ok: true, result: 'ended' });
  assert.equal(confirms.length, 1);
  assert.deepEqual(calls.filter((x) => x[0] === 'end'), [['end', 'h-1']]);
});

test('index.ts: Quit admission closes End sheets and Cancel reopens them; the panel is keyed by terminal handle', () => {
  const src = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(!open\) bridge\.abort\(\); else bridge\.reopen\(\);/);
  const os = readFileSync(new URL('../../src/renderer/workspace/OpenSession.tsx', import.meta.url), 'utf8');
  assert.match(os, /<TerminalPanel key=\{term\.handle\}/);
});

// XAIBO-PROD-699 (V1A-T07; design §6.15.2, EC-20): an embedded launch registers its terminal unbound under its provisional row's key;
// only the service's binding of that row (reliable session evidence) makes it Controlled here, and only while it runs. The lock main
// checks before a resume is the same fact.
test('bind: the provisional row binding makes a running embedded terminal Controlled here; never an exited one or an unknown key', async () => {
  const { bridge, sent, live } = make();
  const KEY = '00000000-0000-4000-8000-0000000e0701';
  bridge.register('h-9', { title: 'Claude Code · proj', session: null, authority: 'unbound', cols: 80, rows: 24, launch: KEY });
  assert.equal(bridge.inputAllowed('h-9'), false, 'unbound: no input until reliable session binding');
  assert.equal(bridge.controlled(42), false);
  bridge.bind('00000000-0000-4000-8000-0000000e0799', 42);
  assert.equal(bridge.inputAllowed('h-9'), false, 'another row binding changes nothing');
  sent.length = 0;
  bridge.bind(KEY, 42);
  assert.deepEqual([bridge.inputAllowed('h-9'), bridge.controlled(42), bridge.controlled(7), sent], [true, true, true, [{ changed: true }]]);
  const r = await bridge.handle({ op: 'list' }) as { ok: true; terminals: Msg[] };
  assert.deepEqual(r.terminals.find((t) => t.handle === 'h-9'), { handle: 'h-9', title: 'Claude Code · proj', session: 42, authority: 'controlled', running: true, exit: null, cols: 80, rows: 24, launch: KEY });
  live.set('h-9', { running: false });
  assert.equal(bridge.controlled(42), false, 'an exited terminal holds no lock');
  bridge.register('h-2', { title: 'Late', session: null, authority: 'unbound', cols: 80, rows: 24, launch: '00000000-0000-4000-8000-0000000e0702' });
  live.set('h-2', { running: false });
  bridge.bind('00000000-0000-4000-8000-0000000e0702', 43);
  assert.equal(bridge.controlled(43), false, 'a terminal that exited before binding is never controlled');
});

// T07 review H1/M1: a resume's embedded terminal locks its session from spawn (before and whatever its binding), a bind that arrives
// before the terminal registers is kept (bounded) and applied at registration, and service loss revokes input but never the lock.
test('review H1/M1: lock from spawn, early binds applied, service loss revokes input and keeps the lock', async () => {
  const { bridge, live } = make();
  const KEY = '00000000-0000-4000-8000-0000000e0721', EARLY = '00000000-0000-4000-8000-0000000e0722';
  bridge.register('h-9', { title: 'Resume', session: null, authority: 'unbound', cols: 80, rows: 24, launch: KEY, lock: 42 });
  assert.deepEqual([bridge.controlled(42), bridge.inputAllowed('h-9')], [true, false], 'locked from spawn, no input until bound');
  bridge.bind(EARLY, 43); // the service bound a row before main registered its terminal
  live.set('h-3', { running: true });
  bridge.register('h-3', { title: 'Early', session: null, authority: 'unbound', cols: 80, rows: 24, launch: EARLY });
  assert.deepEqual([bridge.controlled(43), bridge.inputAllowed('h-3')], [true, true], 'the early binding applies at registration');
  const k = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  for (let i = 0; i < 40; i++) bridge.bind(k(i), 100 + i); // bounded, oldest dropped
  live.set('h-30', { running: true }); live.set('h-39', { running: true });
  bridge.register('h-30', { title: 'Dropped', session: null, authority: 'unbound', cols: 80, rows: 24, launch: k(0) });
  bridge.register('h-39', { title: 'Kept', session: null, authority: 'unbound', cols: 80, rows: 24, launch: k(39) });
  assert.deepEqual([bridge.inputAllowed('h-30'), bridge.inputAllowed('h-39'), bridge.controlled(100), bridge.controlled(139)], [false, true, false, true], 'the 32-entry early cap drops key 0 and keeps key 39');
  bridge.lost();
  const r = await bridge.handle({ op: 'list' }) as { ok: true; terminals: Msg[] };
  assert.equal(r.terminals.find((t) => t.handle === 'h-3')!.authority, 'lost');
  assert.deepEqual([bridge.inputAllowed('h-3'), bridge.inputAllowed('h-1'), bridge.controlled(43), bridge.controlled(7)], [false, false, true, true], 'input off, locks kept');
  bridge.bind(EARLY, 43);
  assert.equal(bridge.inputAllowed('h-3'), false, 'no automatic rebind after a loss');
});

test('re-review N1: a binding for another session never controls a resume terminal locked to its session (early or registered)', async () => {
  const { bridge, live } = make();
  const A = '00000000-0000-4000-8000-0000000e0741', B = '00000000-0000-4000-8000-0000000e0742';
  bridge.bind(A, 99); // early, for the wrong session
  live.set('h-5', { running: true });
  bridge.register('h-5', { title: 'Resume', session: null, authority: 'unbound', cols: 80, rows: 24, launch: A, lock: 42 });
  assert.deepEqual([bridge.inputAllowed('h-5'), bridge.controlled(99)], [false, false], 'early path');
  live.set('h-6', { running: true });
  bridge.register('h-6', { title: 'Resume', session: null, authority: 'unbound', cols: 80, rows: 24, launch: B, lock: 42 });
  bridge.bind(B, 99);
  assert.deepEqual([bridge.inputAllowed('h-6'), bridge.controlled(99), bridge.controlled(42)], [false, false, true], 'registered path; the lock stays');
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../../src/main/index.ts', import.meta.url), 'utf8');
  assert.match(main, /onProvisionalBound: \(b\) => \{ for \(const x of b\.bound\) \{ bridge\.bind\(x\.key, x\.session\); bindTerm\(x\.key\); \} \}/, 'main wires the service binding to the bridge, then the terminal status (V1A-T11)');
});
