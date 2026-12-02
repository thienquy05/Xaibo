// V1A-T11 (S-40, FR-55, EC-112; design .handoff v1a-t11 incl. review fixes M1, M3, L1, L3, L4, L5, L6): the per-handle terminal
// status in main and its wiring into the PTY host. Reports reach the service only for a PTY main bound to a session, keyed by
// main's binding, never by the sequence; latest wins, at most one message per handle per 250 ms; a clear (exit, RIS, clear,
// unbind) goes at once and cancels anything pending; exit forgets the handle. XAIBO-PROD-706 (D-A-15 Part A, review A-H1): a probe is
// answered only for a handle main opened to answer, once, for the exact body "?", in the start window before bind or input.
// Fake send, fake clock, mocked timers and a fake PTY; synthetic ids only.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScanner, createTermBinder, createTermStatus, MAX_FAULTS, PROBE_ANSWER, PROBE_REPLY, PROBE_WINDOW_MS, type ScanEvent } from '../../../src/main/pty/osc7501.ts';
import { createPtyHost, type PtyLike } from '../../../src/main/pty/host.ts';
import { ptyEnv } from '../../../src/main/pty/env.ts';
import { parseServiceCommand, type ServiceCommand } from '../../../src/shared/ipc.ts';

type Cmd = Extract<ServiceCommand, { type: 'terminalStatus' }>;
const K1 = { agent: 'claude', profile: 'p1', sid: '00000000-0000-4000-8000-0000000f1101' };
const K2 = { agent: 'codex', profile: 'p2', sid: '00000000-0000-4000-8000-0000000f1102' };
const rep = (body: string) => `\x1b]7501;${body}\x07`;
const core = (m: Cmd) => ({ agent: m.agent, profile: m.profile, sid: m.sid, state: m.state, kind: m.kind, at: m.at });

/** A TermStatus with a fake clock; every message must parse as a ServiceCommand, and seq rises within a session's generation. */
function rig(ctx: TestContext, o: { scanner?: () => { push(chunk: string): ScanEvent[] } } = {}) {
  ctx.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let now = 1_000;
  const sent: Cmd[] = [];
  const last = new Map<string, number>();
  const t = createTermStatus({
    send: (m) => {
      assert.deepEqual(parseServiceCommand(m), m, 'a well-formed terminalStatus command');
      const c = m as Cmd;
      const k = `${c.sid}/${c.gen}`;
      assert.ok(c.seq > (last.get(k) ?? 0), 'seq rises within a generation, clears included');
      last.set(k, c.seq);
      sent.push(c);
    },
    now: () => now,
    mono: () => now, // the fake clock drives both; the L2 test below separates them
    ...o,
  });
  return { t, sent, at: (ms: number) => { now = ms; }, wait: (ms: number) => { now += ms; ctx.mock.timers.tick(ms); } };
}

test('unbound: reports are scanned but nothing is sent', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.ingress('h1', rep('state=working'));
  wait(1000);
  assert.deepEqual(sent, []);
});

test('bind sends the last report with its original ingress time; nothing when there is none', (ctx) => {
  const { t, sent, at, wait } = rig(ctx);
  t.open('h1');
  assert.equal(t.bind('h1', K1), true);
  wait(300);
  assert.equal(sent.length, 0, 'no report yet: nothing to send');
  t.open('h2');
  at(2_000);
  t.ingress('h2', rep('state=blocked:kind=permission'));
  at(9_000);
  assert.equal(t.bind('h2', K2), true);
  wait(300);
  assert.equal(sent.length, 1);
  assert.deepEqual(core(sent[0]!), { ...K2, state: 'blocked', kind: 'permission', at: 2_000 });
  assert.ok(Number.isSafeInteger(sent[0]!.gen) && sent[0]!.gen > 0);
});

test('1000 reports in one chunk send one message: the latest', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', Array.from({ length: 1000 }, (_, i) => rep(i % 2 ? 'state=working' : 'state=idle')).join('') + rep('state=blocked:kind=question'));
  wait(250);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0]!.state, sent[0]!.kind], ['blocked', 'question']);
});

test('a flood across chunks: at most one message per 250 ms per handle; latest wins', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  for (let i = 0; i < 100; i++) { t.ingress('h1', rep(i % 2 ? 'state=working' : 'state=idle')); wait(10); }
  t.ingress('h1', rep('state=done'));
  wait(500);
  assert.ok(sent.length <= 1000 / 250 + 2, `${sent.length} messages in ~1 s`);
  assert.equal(sent.at(-1)!.state, 'done');
});

test('an unchanged state is not resent', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', rep('state=working'));
  wait(300);
  const n = sent.length;
  t.ingress('h1', rep('state=working') + rep('state=working'));
  wait(600);
  assert.equal(sent.length, n);
});

test('RIS, state=clear and exit each send a clear at once', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  for (const clear of ['\x1bc', rep('state=clear'), null]) {
    t.ingress('h1', rep('state=working'));
    wait(300);
    assert.equal(sent.at(-1)!.state, 'working');
    t.ingress('h1', clear);
    assert.deepEqual([sent.at(-1)!.state, sent.at(-1)!.kind, sent.at(-1)!.sid], [null, null, K1.sid], `cleared by ${JSON.stringify(clear)} without waiting`);
  }
});

test('review M1: exit forgets the handle; later data, a pending report and a rebind do nothing', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', rep('state=working'));
  t.ingress('h1', rep('state=blocked:kind=permission')); // pending inside the throttle window
  t.ingress('h1', null);
  const n = sent.length;
  assert.equal(sent.at(-1)!.state, null, 'the clear goes at once');
  wait(1000);
  t.ingress('h1', rep('state=working')); // node-pty can deliver data after exit
  wait(1000);
  assert.equal(sent.length, n, 'nothing after the clear');
  assert.equal(t.bind('h1', K1), false, 'an exited handle never binds');
});

test('review M1: a pending throttled report is never sent after a clear', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', rep('state=working'));
  t.ingress('h1', rep('state=blocked:kind=permission'));
  t.ingress('h1', '\x1bc');
  const n = sent.length;
  assert.equal(sent.at(-1)!.state, null);
  wait(1000);
  assert.equal(sent.length, n, 'the pending report and its timer were cancelled');
});

test('review M1/M3: an unknown handle is ignored and never binds', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.ingress('never-opened', rep('state=working'));
  assert.equal(t.bind('never-opened', K1), false);
  wait(500);
  assert.deepEqual(sent, []);
});

test('review M3: rebinding bumps the generation; binding to another key first clears the old key', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', rep('state=working'));
  wait(300);
  const g1 = sent.at(-1)!.gen;
  t.unbind('h1');
  assert.deepEqual([sent.at(-1)!.state, sent.at(-1)!.sid, sent.at(-1)!.gen], [null, K1.sid, g1], 'unbind clears under the bound generation');
  t.ingress('h1', rep('state=idle'));
  wait(300);
  assert.equal(sent.at(-1)!.state, null, 'unbound: nothing sent');
  assert.equal(t.bind('h1', K1), true);
  wait(300);
  const g2 = sent.at(-1)!.gen;
  assert.deepEqual([sent.at(-1)!.state, sent.at(-1)!.sid], ['idle', K1.sid]);
  assert.ok(g2 > g1, 'a new generation');
  const n = sent.length;
  assert.equal(t.bind('h1', K2), true);
  wait(300);
  const [clear, moved] = sent.slice(n);
  assert.deepEqual([clear!.sid, clear!.gen, clear!.state], [K1.sid, g2, null], 'the old key is cleared first');
  assert.deepEqual([moved!.sid, moved!.state], [K2.sid, 'idle']);
  assert.ok(moved!.gen > g2);
});

test('probes send nothing (probe answering off)', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', rep('?') + rep('?:states=idle,working'));
  wait(500);
  assert.deepEqual(sent, []);
});

test('review L4: resend re-sends the latest of each bound handle under a new generation, with its original time', (ctx) => {
  const { t, sent, at, wait } = rig(ctx);
  for (const h of ['h1', 'h2', 'h3']) t.open(h);
  at(1_500);
  t.bind('h1', K1);
  t.ingress('h1', rep('state=working'));
  t.ingress('h2', rep('state=idle')); // unbound
  t.bind('h3', K2); // bound, nothing reported
  wait(300);
  const before = sent.at(-1)!;
  const n = sent.length;
  at(20_000);
  t.resend();
  wait(300);
  assert.equal(sent.length, n + 1);
  assert.deepEqual(core(sent.at(-1)!), core(before));
  assert.ok(sent.at(-1)!.gen > before.gen);
});

test('code review L-1: resend keeps only the handles still controlled; the others are cleared and unbound', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  for (const h of ['h1', 'h2']) t.open(h);
  t.bind('h1', K1);
  t.bind('h2', K2);
  t.ingress('h1', rep('state=working'));
  t.ingress('h2', rep('state=idle'));
  wait(300);
  const n = sent.length;
  t.resend((h) => h === 'h1');
  wait(300);
  assert.deepEqual(sent.slice(n).map((m) => [m.sid, m.state]).sort(), [[K1.sid, 'working'], [K2.sid, null]].sort());
  const m = sent.length;
  t.ingress('h2', rep('state=blocked:kind=question'));
  wait(600);
  assert.equal(sent.length, m, 'h2 is unbound: nothing more for it');
});

// code review M-2: the main wiring as a pure helper: an embedded launch's PTY binds its terminal status only once the bridge made it
// Controlled here, whichever comes first (registration or the service binding); at most 32 launches wait.
test('code review M-2: the binder binds only a controlled terminal, in either order, and keeps at most 32 waiting', () => {
  const binds: [string, string][] = [];
  const controlled = new Set<string>();
  const b = createTermBinder({ term: { bind: (h, k) => { binds.push([h, k.sid]); return true; } }, controlled: (h) => controlled.has(h) });
  b.add('L1', 'h1', K1);
  b.bound('L1');
  assert.equal(binds.length, 0, 'not controlled yet');
  controlled.add('h1');
  b.bound('L1');
  b.bound('L1');
  assert.deepEqual(binds, [['h1', K1.sid]], 'once, after the bridge binds');
  controlled.add('h2');
  b.add('L2', 'h2', K2);
  assert.deepEqual(binds.at(-1), ['h2', K2.sid], 'the binding arrived before registration');
  b.bound('unknown');
  for (let i = 0; i < 40; i++) b.add(`W${i}`, `w${i}`, K1);
  for (let i = 0; i < 40; i++) controlled.add(`w${i}`);
  for (let i = 0; i < 40; i++) b.bound(`W${i}`);
  assert.deepEqual(binds.slice(2).map(([h]) => h), Array.from({ length: 32 }, (_, i) => `w${i + 8}`), 'the oldest 8 were dropped');
});

test('review L1: a scanner fault clears the handle, a new scanner takes over, and repeated faults stop scanning', (ctx) => {
  let made = 0;
  const faulty = () => { made++; const s = createScanner(); return { push: (c: string) => { if (c === 'BOOM') throw new Error('synthetic fault'); return s.push(c); } }; };
  const { t, sent, wait } = rig(ctx, { scanner: faulty });
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', rep('state=working'));
  wait(300);
  assert.doesNotThrow(() => t.ingress('h1', 'BOOM'));
  assert.equal(sent.at(-1)!.state, null, 'a fault clears the claim');
  t.ingress('h1', rep('state=idle'));
  wait(300);
  assert.equal(sent.at(-1)!.state, 'idle', 'a fresh scanner parses again');
  assert.ok(made >= 2);
  for (let i = 1; i < MAX_FAULTS; i++) assert.doesNotThrow(() => t.ingress('h1', 'BOOM'));
  const n = sent.length;
  t.ingress('h1', rep('state=working'));
  wait(500);
  assert.equal(sent.length, n, `after ${MAX_FAULTS} faults the handle is no longer scanned`);
});

test('review L5: counters count reports and drops by reason; no message or counter carries msg, title or app', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  const canary = 'XaiboCanary' + Math.random().toString(36).slice(2).replace(/[^a-z0-9]/g, '');
  const b64 = Buffer.from(canary).toString('base64');
  t.open('h1');
  t.bind('h1', K1);
  t.ingress('h1', rep(`state=working:msg=${b64}:title=${canary}:app=${canary}`) + rep('state=working:id=3') + '\x1b]7501;state=wo\x01rking\x07'
    + rep('state=idle:x=' + 'a'.repeat(5000)) + '\x1b]7501;state=working\x18');
  wait(300);
  const c = t.counters();
  assert.deepEqual(c, { osc7501Reports: 1, osc7501Dropped: { oversize: 1, malformed: 1, aborted: 1, child: 1 }, osc7501ProbesUnanswered: 0 });
  const out = JSON.stringify(sent) + JSON.stringify(c);
  assert.equal(out.includes(canary) || out.includes(b64), false);
});

test('review L3: the PTY environment advertises no program-status capability', () => {
  const r = ptyEnv({ trusted: { PATH: '/usr/bin', TERM_PROGRAM: 'Xaibo', TERM_PROGRAM_VERSION: '1', LC_TERMINAL: 'Xaibo' }, envKeys: [], profile: { default: true } });
  assert.ok(r.ok);
  assert.equal(r.env.TERM, 'xterm-256color');
  for (const k of Object.keys(r.env)) assert.equal(/TERM_PROGRAM|LC_TERMINAL|7501|PROGRAM_STATUS/i.test(k), false, k);
  assert.equal(Object.values(r.env).some((v) => v.includes('7501')), false);
});

test('review M3: bind and unbind are main-only: no bridge op, preload or renderer file reaches the terminal status', () => {
  const root = join(import.meta.dirname, '../../../src');
  const files = [join(root, 'main/pty/bridge.ts'), join(root, 'main/preload.cts'),
    ...readdirSync(join(root, 'renderer'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => join(root, 'renderer', f))];
  for (const f of files) assert.equal(/osc7501|createTermStatus|terminalStatus/.test(readFileSync(f, 'utf8')), false, f);
});

// The host wiring (fake PTY): a record at spawn, original output scanned before the ring push, never on attach, exit after the
// final data, and a throwing ingress never breaks output.
class FakePty implements PtyLike {
  pid = 4242; ptsName = '/dev/ttys042'; written: string[] = [];
  private dataFns: ((d: string) => void)[] = []; private exitFns: ((e: { exitCode: number; signal?: number }) => void)[] = [];
  onData(f: (d: string) => void) { this.dataFns.push(f); return { dispose() {} }; }
  onExit(f: (e: { exitCode: number; signal?: number }) => void) { this.exitFns.push(f); return { dispose() {} }; }
  write(d: string) { this.written.push(d); }
  resize() {}
  kill() {}
  emit(d: string) { for (const f of this.dataFns) f(d); }
  exit(code: number) { for (const f of this.exitFns) f({ exitCode: code }); }
}
function hostWith(term: { open(handle: string): void; ingress(handle: string, chunk: string | null): void }) {
  const ptys: FakePty[] = [];
  const host = createPtyHost({
    spawn: () => { const p = new FakePty(); ptys.push(p); return p; },
    ps: () => new Map(), every: () => () => {}, kill: () => true, uuid: () => 'h-1', sleep: async () => {},
    inputAllowed: () => true, pending: () => 0, term,
  });
  const env = ptyEnv({ trusted: { PATH: '/usr/bin' }, envKeys: [], profile: { default: true } });
  if (!env.ok) throw new Error('env');
  const r = host.start({ file: '/bin/sh', args: ['-i'], cwd: '/tmp', env: env.env, cols: 80, rows: 24 });
  if (!r.ok) throw new Error('start ' + r.reason);
  return { host, handle: r.handle, p: ptys[0]! };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test('host: a record at spawn; original output is scanned before the ring push; attach never scans', () => {
  const calls: unknown[][] = [];
  const ringAtScan: string[] = [];
  let host: ReturnType<typeof hostWith>['host'] | undefined;
  const w = hostWith({ open: (h) => calls.push(['open', h]), ingress: (h, c) => { calls.push(['in', h, c]); ringAtScan.push(host?.attach(h)?.data ?? ''); } });
  host = w.host;
  assert.deepEqual(calls, [['open', w.handle]]);
  w.p.emit('abc');
  assert.deepEqual(calls.at(-1), ['in', w.handle, 'abc']);
  assert.deepEqual(ringAtScan, [''], 'scanned before the chunk enters the replay ring');
  host.attach(w.handle);
  host.attach(w.handle);
  assert.equal(calls.length, 2, 'replay is display only');
});

test('host: exit reaches the terminal status as ingress(null) after the final data', async () => {
  const calls: unknown[][] = [];
  const w = hostWith({ open: () => {}, ingress: (h, c) => calls.push([h, c]) });
  w.p.exit(0);
  w.p.emit('late');
  await flush(); await flush();
  assert.deepEqual(calls.slice(-2), [[w.handle, 'late'], [w.handle, null]]);
});

test('host: a throwing ingress never breaks output', () => {
  const w = hostWith({ open: () => {}, ingress: () => { throw new Error('synthetic'); } });
  const seen: string[] = [];
  w.host.subscribe((m) => { if ('data' in m) seen.push(m.data); });
  assert.doesNotThrow(() => w.p.emit('x'));
  assert.deepEqual(seen, ['x']);
  assert.equal(w.host.attach(w.handle)!.data, 'x');
});

test('review L6: a probe with extra fields through the host sends nothing and writes nothing to the PTY', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  const w = hostWith(t);
  t.bind(w.handle, K1);
  w.p.emit(rep('?:states=idle,working:version=1'));
  wait(500);
  assert.deepEqual(sent, []);
  assert.deepEqual(w.p.written, []);
});

// XAIBO-PROD-706 (V1A D-A-15 Part A; FR-55, S-40, EC-112; design .handoff/v1a-d15-design.md Part A with its review adoption A-H1): the
// answer decision. ingress returns how many probes in this chunk to answer: at most one per handle ever, only for a handle main opened
// to answer, only the exact body "?", only within PROBE_WINDOW_MS of open (spawn) and before the handle was ever bound. Every other probe
// is counted unanswered. Nothing refills the budget. The host-side write is test/unit/pty/host-probe.test.ts.
const probe = (end = '\x07') => `\x1b]7501;?${end}`;

test('D-A-15: the reply and the allowlist are exactly the S15 evidence; the window is at most ~5 s', () => {
  assert.equal(PROBE_REPLY, '\x1b]7501;?\x1b\\', 'the spec rev 0.4 minimal reply, no CR or LF');
  assert.deepEqual([...PROBE_ANSWER], [['claude', '2.1.334'], ['agy', '1.5.6']]);
  assert.ok(PROBE_WINDOW_MS > 0 && PROBE_WINDOW_MS <= 5_000, String(PROBE_WINDOW_MS));
});

test('D-A-15: a handle opened without answer never answers; each probe is counted unanswered', (ctx) => {
  const { t, sent } = rig(ctx);
  t.open('h1');
  assert.equal(t.ingress('h1', probe()), 0);
  assert.equal(t.ingress('h1', probe('\x1b\\')), 0);
  assert.equal(t.counters().osc7501ProbesUnanswered, 2);
  assert.deepEqual(sent, []);
});

test('D-A-15 review A-H1: one answer per handle; a second probe and an echo of our own reply are never answered', (ctx) => {
  const { t, sent, wait } = rig(ctx);
  t.open('h1', true);
  assert.equal(t.ingress('h1', 'banner ' + probe() + probe()), 1, 'two probes in one chunk: one answer');
  assert.equal(t.ingress('h1', PROBE_REPLY), 0, 'our reply is byte-identical to a probe: its echo is never answered');
  assert.equal(t.ingress('h1', probe()), 0);
  assert.equal(t.counters().osc7501ProbesUnanswered, 3);
  t.open('h2', true);
  assert.equal(t.ingress('h2', probe('\x1b\\')), 1, 'the budget is per handle');
  wait(500);
  assert.deepEqual(sent, [], 'a probe is never a report');
});

test('D-A-15 review A-H1: only the exact body "?" is answered, never "?:..."', (ctx) => {
  const { t } = rig(ctx);
  t.open('h1', true);
  assert.equal(t.ingress('h1', '\x1b]7501;?:states=idle,working\x07'), 0);
  assert.equal(t.ingress('h1', '\x1b]7501;?:x\x1b\\'), 0);
  assert.equal(t.counters().osc7501ProbesUnanswered, 2);
});

test('D-A-15 review A-H1: answered only inside the start window measured from open', (ctx) => {
  const { t, at } = rig(ctx);
  at(10_000);
  t.open('early', true);
  t.open('late', true);
  at(10_000 + PROBE_WINDOW_MS - 1);
  assert.equal(t.ingress('early', probe()), 1);
  at(10_000 + PROBE_WINDOW_MS + 1);
  assert.equal(t.ingress('late', probe()), 0, 'after the window');
  assert.equal(t.counters().osc7501ProbesUnanswered, 1);
});

test('D-A-15 review A-H1: binding closes the window for good; unbind does not reopen it', (ctx) => {
  const { t } = rig(ctx);
  t.open('h1', true);
  t.bind('h1', K1);
  assert.equal(t.ingress('h1', probe()), 0);
  t.open('h2', true);
  t.bind('h2', K2);
  t.unbind('h2');
  assert.equal(t.ingress('h2', probe()), 0);
});

test('D-A-15: a probe split across chunks is answered once, at its end', (ctx) => {
  const { t } = rig(ctx);
  t.open('h1', true);
  assert.equal(t.ingress('h1', '\x1b]75'), 0);
  assert.equal(t.ingress('h1', '01;?\x1b'), 0);
  assert.equal(t.ingress('h1', '\\'), 1);
});

test('D-A-15 review A-H1: RIS, state=clear, resend or a scanner fault never refill the budget', (ctx) => {
  const faulty = () => { const s = createScanner(); return { push: (c: string) => { if (c === 'BOOM') throw new Error('synthetic fault'); return s.push(c); } }; };
  const { t } = rig(ctx, { scanner: faulty });
  t.open('h1', true);
  assert.equal(t.ingress('h1', probe()), 1);
  t.ingress('h1', '\x1bc');
  t.ingress('h1', rep('state=clear'));
  t.resend();
  assert.equal(t.ingress('h1', 'BOOM'), 0, 'a fault answers nothing');
  assert.equal(t.ingress('h1', probe()), 0);
});

test('D-A-15: exit answers nothing and forgets the handle; an unknown handle answers nothing', (ctx) => {
  const { t } = rig(ctx);
  t.open('h1', true);
  assert.equal(t.ingress('h1', null), 0);
  assert.equal(t.ingress('h1', probe()), 0, 'data after exit');
  assert.equal(t.ingress('never-opened', probe()), 0);
});

// XAIBO-PROD-706 code review L1: the host says whether it can write (window still open on its side, PTY running, input queue known and
// under budget) and passes it as ingress's third argument; a probe it cannot answer is counted unanswered, never spent.
test('code review L1: a probe the host cannot answer is counted unanswered', (ctx) => {
  const { t } = rig(ctx);
  t.open('h1', true);
  assert.equal(t.ingress('h1', probe(), false), 0);
  assert.equal(t.counters().osc7501ProbesUnanswered, 1);
});

// XAIBO-PROD-706 code review L2: the start window runs on a monotonic clock (mono), never the wall clock (now keeps the throttle).
test('code review L2: the start window follows the monotonic clock, not wall-clock steps', () => {
  let wall = 1_000_000_000, mono = 10_000;
  const t = createTermStatus({ send: () => {}, now: () => wall, mono: () => mono });
  t.open('back', true);
  t.open('ahead', true);
  wall -= 3_600_000; // the wall clock stepped back an hour after spawn
  mono += PROBE_WINDOW_MS + 1;
  assert.equal(t.ingress('back', probe()), 0, 'the window closed on the monotonic clock');
  let wall2 = 1_000_000_000, mono2 = 10_000;
  const u = createTermStatus({ send: () => {}, now: () => wall2, mono: () => mono2 });
  u.open('h1', true);
  wall2 += 3_600_000; // the wall clock stepped forward an hour
  mono2 += 1_000;
  assert.equal(u.ingress('h1', probe()), 1, 'still inside the window on the monotonic clock');
  assert.equal(t.ingress('ahead', probe()), 0);
});
