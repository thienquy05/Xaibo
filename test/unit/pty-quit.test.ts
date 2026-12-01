// XAIBO-PROD-688 (V1A-T03a; design §6.15.6; review H4, M3): one main-owned Cancel-default warning before anything stops; admission
// closes at once and reopens on Cancel; confirm ends PTYs before the mission and service shutdown; non-interactive quit skips the dialog.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuitFlow } from '../../src/main/pty/quit.ts';

function harness(o: { pending: number; answer?: boolean }) {
  const log: string[] = [];
  let resolveAsk: (v: boolean) => void = () => {};
  const signals: AbortSignal[] = [];
  const flow = createQuitFlow({
    pending: () => o.pending,
    ask: (n, signal) => { signals.push(signal); log.push(`ask:${n}`); return o.answer === undefined ? new Promise((r) => { resolveAsk = r; }) : Promise.resolve(o.answer); },
    admission: (open) => log.push(`admission:${open}`),
    endAll: async () => { log.push('endAll'); return { failed: false }; },
    shutdown: async () => { log.push('shutdown'); },
    exit: () => log.push('exit'),
    log: (e) => log.push(`log:${e}`),
  });
  return { flow, log, signals, answer: (v: boolean) => resolveAsk(v) };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
const steps = (l: string[]) => l.filter((x) => !x.startsWith('log:'));

test('no live PTY: no dialog; shutdown then exit (the existing path)', async () => {
  const h = harness({ pending: 0 });
  h.flow.request(true);
  await settle();
  assert.deepEqual(steps(h.log), ['admission:false', 'shutdown', 'exit']);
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
