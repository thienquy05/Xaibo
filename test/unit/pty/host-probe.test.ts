// XAIBO-PROD-706 (V1A D-A-15 Part A; FR-55, S-40, EC-112; design .handoff/v1a-d15-design.md Part A with its review adoption A-H1):
// the PTY host's one write path for the OSC 7501 probe answer. Main decides at spawn (StartRequest.answerProbe, built in main from
// launch facts only); the terminal status decides per probe (one per handle, exact "?", start window, before bind); the host closes
// the window at the first owner input and writes exactly PROBE_REPLY to the PTY only while it runs and its input queue is known and
// under budget. The reply bypasses inputAllowed on purpose (a main constant, before binding). Replay (attach) never answers.
// Fake PTY and fake clock; synthetic sequences only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPtyHost, type HostDeps, type PtyLike, type StartRequest } from '../../../src/main/pty/host.ts';
import { createTermStatus, PROBE_REPLY, PROBE_WINDOW_MS } from '../../../src/main/pty/osc7501.ts';
import { ptyEnv } from '../../../src/main/pty/env.ts';

const PROBE = '\x1b]7501;?\x07';
const K = { agent: 'claude', profile: 'p1', sid: '00000000-0000-4000-8000-0000000f1501' };
const INPUT_BUDGET = 256 * 1024; // host.ts

class FakePty implements PtyLike {
  pid = 4243; ptsName = '/dev/ttys043'; written: string[] = []; throws = false;
  private dataFns: ((d: string) => void)[] = []; private exitFns: ((e: { exitCode: number; signal?: number }) => void)[] = [];
  onData(f: (d: string) => void) { this.dataFns.push(f); return { dispose() {} }; }
  onExit(f: (e: { exitCode: number; signal?: number }) => void) { this.exitFns.push(f); return { dispose() {} }; }
  write(d: string) { if (this.throws) throw new Error('synthetic: fd closed'); this.written.push(d); }
  resize() {}
  kill() {}
  emit(d: string) { for (const f of this.dataFns) f(d); }
  exit(code: number) { for (const f of this.exitFns) f({ exitCode: code }); }
}

function rig(o: { answer?: boolean; pending?: number; pendingThrows?: boolean; inputAllowed?: boolean; term?: HostDeps['term'] } = {}) {
  let now = 1_000, pending = o.pending ?? 0;
  const term = createTermStatus({ send: () => {}, now: () => now, mono: () => now });
  const ptys: FakePty[] = [];
  const host = createPtyHost({
    spawn: () => { const p = new FakePty(); ptys.push(p); return p; },
    ps: () => new Map(), every: () => () => {}, kill: () => true, uuid: () => crypto.randomUUID(), sleep: async () => {},
    inputAllowed: () => o.inputAllowed ?? true, pending: () => { if (o.pendingThrows) throw new Error('synthetic'); return pending; }, term: o.term ?? term,
  });
  const env = ptyEnv({ trusted: { PATH: '/usr/bin' }, envKeys: [], profile: { default: true } });
  if (!env.ok) throw new Error('env');
  const q: StartRequest = { file: '/bin/sh', args: ['-i'], cwd: '/tmp', env: env.env, cols: 80, rows: 24, ...(o.answer === undefined ? {} : { answerProbe: o.answer }) };
  const r = host.start(q);
  if (!r.ok) throw new Error('start ' + r.reason);
  return { host, term, handle: r.handle, p: ptys[0]!, at: (ms: number) => { now = ms; }, setPending: (n: number) => { pending = n; } };
}

test('D-A-15: an answering PTY gets exactly PROBE_REPLY once; our echoed reply and later probes get nothing', () => {
  const w = rig({ answer: true });
  w.p.emit('banner ' + PROBE);
  assert.deepEqual(w.p.written, [PROBE_REPLY]);
  assert.equal(/[\r\n]/.test(PROBE_REPLY), false, 'the reply can never submit a line');
  w.p.emit(PROBE_REPLY); // a child that echoes its input
  w.p.emit(PROBE);
  assert.deepEqual(w.p.written, [PROBE_REPLY]);
});

test('D-A-15: a StartRequest without answerProbe (a plain shell, any other program) never gets a reply', () => {
  for (const answer of [undefined, false]) {
    const w = rig({ answer });
    w.p.emit(PROBE);
    assert.deepEqual(w.p.written, [], String(answer));
  }
});

test('D-A-15: the host opens the terminal status with main\'s decision', () => {
  for (const answer of [true, false, undefined]) {
    const opens: unknown[] = [];
    rig({ answer, term: { open: (...a: unknown[]) => { opens.push(a[1]); }, ingress: () => 0 } });
    assert.equal(opens.length, 1);
    assert.equal(opens[0] === true, answer === true, String(answer));
  }
});

test('D-A-15: the reply bypasses inputAllowed (the renderer\'s input gate); owner input stays denied', () => {
  const w = rig({ answer: true, inputAllowed: false });
  w.p.emit(PROBE);
  assert.deepEqual(w.p.written, [PROBE_REPLY]);
  assert.equal(w.host.write(w.handle, 'x'), 'denied');
  assert.deepEqual(w.p.written, [PROBE_REPLY]);
});

test('D-A-15 review A-H1: the first owner input closes the window', () => {
  const w = rig({ answer: true });
  assert.equal(w.host.write(w.handle, 'a'), 'ok');
  w.p.emit(PROBE);
  assert.deepEqual(w.p.written, ['a']);
});

test('D-A-15 review A-H1: binding closes the window', () => {
  const w = rig({ answer: true });
  assert.equal(w.term.bind(w.handle, K), true);
  w.p.emit(PROBE);
  assert.deepEqual(w.p.written, []);
});

test('D-A-15 review A-H1: a probe after the start window gets nothing', () => {
  const w = rig({ answer: true });
  w.at(1_000 + PROBE_WINDOW_MS + 1);
  w.p.emit(PROBE);
  assert.deepEqual(w.p.written, []);
});

test('D-A-15: an exited PTY gets nothing (node-pty can deliver data after exit)', () => {
  const w = rig({ answer: true });
  w.p.exit(0);
  w.p.emit(PROBE);
  assert.deepEqual(w.p.written, []);
});

test('D-A-15: an unknown (NaN) or over-budget input queue gets nothing (fail closed)', () => {
  for (const pending of [Number.NaN, INPUT_BUDGET + 1]) {
    const w = rig({ answer: true, pending });
    w.p.emit(PROBE);
    assert.deepEqual(w.p.written, [], String(pending));
  }
});

test('D-A-15: replay never answers: attaching to a ring that holds an unanswered probe writes nothing', () => {
  const w = rig({ answer: true, pending: Number.NaN });
  w.p.emit(PROBE);
  w.setPending(0);
  assert.ok(w.host.attach(w.handle)!.data.includes(PROBE));
  w.host.attach(w.handle);
  assert.deepEqual(w.p.written, []);
});

test('D-A-15: a throwing terminal status answers nothing and output still flows', () => {
  const w = rig({ answer: true, term: { open: () => {}, ingress: () => { throw new Error('synthetic'); } } });
  const seen: string[] = [];
  w.host.subscribe((m) => { if ('data' in m) seen.push(m.data); });
  w.p.emit(PROBE);
  assert.deepEqual(w.p.written, []);
  assert.deepEqual(seen, [PROBE]);
});

// XAIBO-PROD-706 code review L1: a probe counts as answered only when the host actually writes the reply; a refused write (queue
// unknown or over budget, PTY exited) or an owner input before the probe counts it unanswered.
test('code review L1: a refused write or an owner input first leaves the probe counted unanswered', () => {
  for (const pending of [Number.NaN, 256 * 1024 + 1]) {
    const w = rig({ answer: true, pending });
    w.p.emit(PROBE);
    assert.equal(w.term.counters().osc7501ProbesUnanswered, 1, String(pending));
  }
  const typed = rig({ answer: true });
  assert.equal(typed.host.write(typed.handle, 'a'), 'ok');
  typed.p.emit(PROBE);
  assert.equal(typed.term.counters().osc7501ProbesUnanswered, 1, 'owner input first');
  const exited = rig({ answer: true });
  exited.p.exit(0);
  exited.p.emit(PROBE);
  assert.equal(exited.term.counters().osc7501ProbesUnanswered, 1, 'exited');
  const answered = rig({ answer: true });
  answered.p.emit(PROBE);
  assert.equal(answered.term.counters().osc7501ProbesUnanswered, 0, 'written: answered');
});

// XAIBO-PROD-706 code review L3: a throwing reply write or queue check never loses the output chunk nor escapes into node-pty.
test('code review L3: a throwing reply write or queue check keeps the chunk and never throws out of onData', () => {
  for (const o of [{ writeThrows: true }, { pendingThrows: true }]) {
    const w = rig({ answer: true, pendingThrows: o.pendingThrows === true });
    w.p.throws = o.writeThrows === true;
    const seen: string[] = [];
    w.host.subscribe((m) => { if ('data' in m) seen.push(m.data); });
    assert.doesNotThrow(() => w.p.emit('banner ' + PROBE), JSON.stringify(o));
    assert.deepEqual(seen, ['banner ' + PROBE], 'published');
    assert.equal(w.host.attach(w.handle)!.data, 'banner ' + PROBE, 'in the replay ring');
    assert.deepEqual(w.p.written, []);
  }
});
