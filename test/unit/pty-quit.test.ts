// XAIBO-PROD-688 (V1A-T03a; design §6.15.6; review H4, M3): one main-owned Cancel-default warning before anything stops; admission
// closes at once and reopens on Cancel; confirm ends PTYs before the mission and service shutdown; non-interactive quit skips the dialog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeQuit, createQuitFlow, failedDetail, type Ended } from '../../src/main/pty/quit.ts';

function harness(o: { pending: number; answer?: boolean; endAll?: { failed: boolean; unresolved?: string[] }; /** endAll waits for release(); the failure sheet stays open until its signal aborts */ hold?: boolean }) {
  const log: string[] = [];
  let resolveAsk: (v: boolean) => void = () => {};
  let release: (r: { failed: boolean; unresolved?: string[] }) => void = () => {};
  const signals: AbortSignal[] = [];
  const flow = createQuitFlow({
    pending: () => o.pending,
    ask: (n, signal) => { signals.push(signal); log.push(`ask:${n}`); return o.answer === undefined ? new Promise((r) => { resolveAsk = r; }) : Promise.resolve(o.answer); },
    admission: (open) => log.push(`admission:${open}`),
    endAll: async () => { log.push('endAll'); return o.hold ? new Promise((r) => { release = r; }) : o.endAll ?? { failed: false }; },
    failed: async (names: string[], signal: AbortSignal) => {
      log.push(`failed:${names.join('|')}`);
      if (o.hold && !signal.aborted) await new Promise((r) => signal.addEventListener('abort', r)); // a sheet nobody answers
    },
    shutdown: async () => { log.push('shutdown'); },
    exit: () => log.push('exit'),
    log: (e) => log.push(`log:${e}`),
  });
  return { flow, log, signals, answer: (v: boolean) => resolveAsk(v), release: (r: { failed: boolean; unresolved?: string[] }) => release(r) };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const steps = (l: string[]) => l.filter((x) => !x.startsWith('log:'));

test('no live PTY: no dialog; endAll (GA-6 R-m4), shutdown then exit', async () => {
  const h = harness({ pending: 0 });
  h.flow.request(true);
  await settle(); await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'endAll', 'shutdown', 'exit']);
});

test('Cancel stops nothing and reopens admission', async () => {
  const h = harness({ pending: 2, answer: false });
  h.flow.request(true);
  await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'ask:2', 'admission:true']);
  assert.equal(h.flow.done, false);
});

test('confirm: admission closed, then PTYs end, then missions and service shut down, then exit', async () => {
  const h = harness({ pending: 1, answer: true });
  h.flow.request(true);
  await settle(); await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'ask:1', 'endAll', 'shutdown', 'exit']);
  assert.equal(h.flow.done, true);
});

test('repeated Quit while the warning is open shows one dialog; after Cancel a new Quit asks again', async () => {
  const h = harness({ pending: 1 });
  h.flow.request(true); h.flow.request(true); h.flow.request(true);
  await settle();
  assert.equal(h.log.filter((l) => l.startsWith('ask:')).length, 1);
  h.answer(false);
  await settle();
  h.flow.request(true);
  await settle();
  assert.equal(h.log.filter((l) => l.startsWith('ask:')).length, 2);
});

test('non-interactive quit (SIGTERM, OS shutdown): no dialog; PTYs end before shutdown', async () => {
  const h = harness({ pending: 3 });
  h.flow.request(false);
  await settle(); await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'endAll', 'shutdown', 'exit']);
});

test('code review M-g: a non-interactive quit while the warning is open tears down at once; the late answer does nothing', async () => {
  const h = harness({ pending: 1 });
  h.flow.request(true);
  await settle();
  h.flow.request(false);
  await settle(); await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'ask:1', 'endAll', 'shutdown', 'exit']);
  h.answer(false);
  await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'ask:1', 'endAll', 'shutdown', 'exit'], 'Cancel after shutdown started changes nothing');
});

test('fix re-review H-1: a non-interactive takeover aborts the open warning (its sheet closes); a Cancel does not', async () => {
  const h = harness({ pending: 1 });
  h.flow.request(true);
  await settle();
  assert.equal(h.signals[0]!.aborted, false);
  h.flow.request(false);
  assert.equal(h.signals[0]!.aborted, true);
  const c = harness({ pending: 1, answer: false });
  c.flow.request(true);
  await settle();
  assert.equal(c.signals[0]!.aborted, false);
});

test('GA-1 a3: an interactive Quit whose teardown failed shows the fixed reason with the unresolved terminals before shutdown; a non-interactive one shows nothing', async () => {
  const h = harness({ pending: 1, answer: true, endAll: { failed: true, unresolved: ['Shell · repo-a', 'Codex · repo-b'] } });
  h.flow.request(true);
  await settle(); await settle(); await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'ask:1', 'endAll', 'failed:Shell · repo-a|Codex · repo-b', 'shutdown', 'exit']);
  const n = harness({ pending: 1, endAll: { failed: true, unresolved: ['Shell · repo-a'] } });
  n.flow.request(false);
  await settle(); await settle(); await settle();
  assert.deepEqual(steps(n.log), ['admission:false', 'endAll', 'shutdown', 'exit'], 'no dialog nobody answers');
});

test('review round 1 #1: SIGTERM or OS shutdown during a confirmed Quit\'s teardown: no failure sheet; shutdown and exit still happen', async () => {
  const h = harness({ pending: 1, answer: true, hold: true });
  h.flow.request(true);
  await settle(); await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'ask:1', 'endAll'], 'endAll is running');
  h.flow.request(false);
  h.release({ failed: true, unresolved: ['Shell · repo-a'] });
  await settle(); await settle(); await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'ask:1', 'endAll', 'shutdown', 'exit'], 'no sheet nobody answers');
  assert.equal(h.flow.done, true);
});

test('review round 1 #5: a part whose endAll() throws is a failure with a name (Unknown terminals), beside the other parts\' names', async () => {
  const part = (endAll: () => Promise<Ended>) => ({ pending: () => 1, admission: () => {}, endAll });
  const q = composeQuit([part(async () => { throw new Error('boom'); }), part(async () => ({ failed: true, unresolved: ['Shell · repo-a'] })), part(async () => ({ failed: false }))]);
  assert.deepEqual(await q.endAll(), { failed: true, unresolved: ['Unknown terminals', 'Shell · repo-a'] });
});

// review round 1 #4: main's failure sheet detail (index.ts) is built by a pure helper: names escaped as control.ts esc() does
// (C0, C1 and DEL as \xHH; bidi and zero-width marks as \uHHHH), at most 10 names, then "and N more".
test('review round 1 #4: the Quit failure sheet escapes controls and bidi marks in names and caps the list at 10', () => {
  const head = 'Their processes may still be running:\n';
  assert.equal(failedDetail([]), head + 'Unknown terminals');
  assert.equal(failedDetail(['Shell · a\u{202E}b', 'Codex · c\x1Bd\u{200B}e']), head + 'Shell · a\\u202Eb\nCodex · c\\x1Bd\\u200Be');
  const names = Array.from({ length: 12 }, (_, i) => `Shell · repo-${i}`);
  assert.equal(failedDetail(names), head + names.slice(0, 10).join('\n') + '\nand 2 more');
  assert.equal(failedDetail(names.slice(0, 10)), head + names.slice(0, 10).join('\n'), 'exactly 10: no tail');
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md, Main process) ----

test('GA-6 R-m4: Quit with nothing pending (idle app-server channels only) still ends every part; a failed teardown is logged and shown before shutdown', async () => {
  const h = harness({ pending: 0, endAll: { failed: true, unresolved: ['Codex · work'] } });
  h.flow.request(true);
  for (let i = 0; i < 4; i++) await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'endAll', 'failed:Codex · work', 'shutdown', 'exit']);
  assert.ok(h.log.includes('log:pty_teardown_failed'));
  const n = harness({ pending: 0, endAll: { failed: true, unresolved: ['Codex · work'] } });
  n.flow.request(false);
  for (let i = 0; i < 4; i++) await settle();
  assert.deepEqual(steps(n.log), ['admission:false', 'endAll', 'shutdown', 'exit'], 'non-interactive: no sheet');
  assert.ok(n.log.includes('log:pty_teardown_failed'));
});
