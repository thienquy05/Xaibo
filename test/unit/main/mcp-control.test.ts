// V1C-T08b (XAIBO-PROD-760, run 399; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 section 4): main's MCP interrupt
// confirmation. The target turn is captured when the request arrives (never at Review); one native dialog at a time, Cancel default,
// the 750 ms click guard, escaped consent facts (a title cannot forge a line), oversize refused; the service's go is handled in one
// synchronous step (entry confirming, current service epoch, admission open, no dispatch record for the session, then one
// compare-and-write on the bound turn); dispatch records survive a service restart and block the session until evidence from the
// originating channel reconciles them. Fake channels and a fake service; no Electron.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createMcpControl, interruptDialog, type McpChannels, type McpControlEntry } from '../../../src/main/mcp-control.ts';
import type { McpControlOffer, ServiceCommand } from '../../../src/shared/ipc.ts';

const REQ = (n: number) => `00000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
const REG = '00000000-0000-4000-8000-000000000401';
const RLO = String.fromCodePoint(0x202e);
const tick = () => new Promise<void>((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 10; i++) await tick(); };

interface Ch { gen: string; agent: string; profile: string; session: string; turn: string | null; controlled: boolean; alive: boolean; ended?: 'stopped' | 'ended'; writes: string[]; refuse?: boolean }
function fakeChannels() {
  const chans = new Map<string, Ch>();
  const api: McpChannels = {
    target: (gen, k) => { for (const [h, c] of chans) if (c.gen === gen && c.agent === k.agent && c.profile === k.profile && c.session === k.sessionId && c.controlled && c.alive) return { handle: h, turn: c.turn }; return null; },
    controlled: (h, gen) => { const c = chans.get(h); return !!c && c.alive && c.controlled && c.gen === gen; },
    evidence: (h, turn) => { const c = chans.get(h); if (!c || !c.alive) return 'ended'; if (c.turn === turn) return c.controlled ? 'current' : 'lost'; return c.ended ?? 'ended'; },
    interrupt: (h, gen, turn) => { const c = chans.get(h); if (!c || !c.alive || !c.controlled || c.gen !== gen || c.turn !== turn) return 'changed'; if (c.refuse) return 'refused'; c.writes.push(turn); return 'written'; },
  };
  return { chans, api };
}

function fx() {
  const app = fakeChannels(), acp = fakeChannels();
  app.chans.set('h1', { gen: 'g1', agent: 'codex', profile: 'p2', session: 'thread-1', turn: 'turn-1', controlled: true, alive: true, writes: [] });
  acp.chans.set('h2', { gen: 'g2', agent: 'fakeacp', profile: 'default', session: 'sess-2', turn: '7', controlled: true, alive: true, writes: [] });
  const sent: ServiceCommand[] = [];
  const dialogs: { d: NonNullable<ReturnType<typeof interruptDialog>>; signal: AbortSignal; resolve: (yes: boolean) => void }[] = [];
  const pushes: McpControlEntry[][] = [];
  let now = 1000, busy = false;
  const m = createMcpControl({
    channels: { 'app-server': app.api, acp: acp.api },
    send: (c) => { sent.push(structuredClone(c)); },
    confirm: (d, signal) => new Promise<boolean>((resolve) => { dialogs.push({ d, signal, resolve }); }),
    push: (l) => { pushes.push(structuredClone(l)); },
    busy: () => busy,
    now: () => now,
    log: () => {},
  });
  const arrive = (n: number, o: Partial<{ agent: string; profile: string; session: string; gen: string; channel: 'app-server' | 'acp' }> = {}) =>
    m.receive({ v: 1, type: 'mcpControl', req: REQ(n), agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'g1', channel: 'app-server', from: { agent: 'claude', profile: 'p1' }, title: 'Synthetic session', ...o });
  const offerOf = (req: string, o: Partial<McpControlOffer> = {}): McpControlOffer => ({ req, title: 'Synthetic session', agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'g1',
    channel: 'app-server', registration: { id: REG, agent: 'claude', profile: 'p1', label: 'Claude Code · Default' }, ...o });
  const last = <T extends ServiceCommand['type']>(type: T) => sent.filter((c) => c.type === type).at(-1) as Extract<ServiceCommand, { type: T }> | undefined;
  const dones = () => sent.filter((c) => c.type === 'mcpControlDone').map((c) => [(c as { req: string }).req, (c as { outcome: string }).outcome]);
  /** Review up to the open dialog (the service offers `offer`). */
  const open = async (n: number, offer: Partial<McpControlOffer> = {}) => {
    const p = m.review(REQ(n));
    await settle();
    const o = last('mcpControlOffer')!;
    m.receive({ v: 1, type: 'mcpControlReply', id: o.id, result: { status: 'offer', offer: offerOf(REQ(n), offer) } });
    await settle();
    return { p };
  };
  const go = () => { const c = last('mcpControlConfirm')!; m.receive({ v: 1, type: 'mcpControlReply', id: c.id, result: { status: 'go' } }); };
  return { m, app, acp, sent, dialogs, pushes, arrive, open, go, last, dones, offerOf, advance: (ms: number) => { now += ms; }, setBusy: (b: boolean) => { busy = b; } };
}
type Fx = ReturnType<typeof fx>;
const state = (f: Fx, n: number) => f.m.list().find((e) => e.req === REQ(n))?.state;
async function confirmed(f: Fx, n = 1) {
  const { p } = await f.open(n);
  f.advance(1000);
  f.dialogs.at(-1)!.resolve(true);
  await settle();
  return { p };
}

describe('arrival', () => {
  test('the target turn is captured; nothing is sent; the entry is pushed (ids only)', async () => {
    const f = fx();
    f.arrive(1);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.m.list(), [{ req: REQ(1), agent: 'codex', profile: 'p2', session: 'thread-1', channel: 'app-server', state: 'pending', from: { agent: 'claude', profile: 'p1' }, title: 'Synthetic session' }]);
    await settle();
    assert.ok(f.pushes.length > 0);
  });
  test('no matching controlled channel -> not-controlled; no running turn -> no-turn', () => {
    const f = fx();
    f.arrive(1, { gen: 'g-other' });
    f.arrive(2, { session: 'thread-x' });
    f.app.chans.get('h1')!.turn = null;
    f.arrive(3);
    assert.deepEqual(f.dones(), [[REQ(1), 'not-controlled'], [REQ(2), 'not-controlled'], [REQ(3), 'no-turn']]);
    assert.deepEqual(f.m.list(), []);
  });
  test('a target captured at arrival is what Interrupt writes, even if Review comes later', async () => {
    const f = fx();
    f.arrive(1);
    const { p } = await confirmed(f);
    assert.equal(f.last('mcpControlConfirm')!.target, 'turn-1');
    f.go();
    await p;
    assert.deepEqual(f.app.chans.get('h1')!.writes, ['turn-1']);
  });
});

describe('the dialog', () => {
  test('exact consent facts; a title cannot forge a line; the transport is never named', () => {
    const reg = { id: REG, agent: 'claude', profile: 'p1', label: 'Claude Code · Default' };
    const d = interruptDialog({ req: REQ(1), title: 'Fix it\nRequested by: someone else' + RLO, agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'g1', channel: 'app-server', registration: reg }, 'turn-1')!;
    assert.deepEqual({ ...d, detail: '' }, { type: 'warning', title: 'Interrupt this turn?', message: 'Interrupt this turn?', detail: '', buttons: ['Cancel', 'Interrupt'],
      defaultId: 0, cancelId: 0, noLink: true });
    assert.equal(d.detail, ['Session: "Fix it\\nRequested by: someone else\\u{202E}" · "codex" / "p2" · Controlled here · ID "thread-1"', 'Turn: "turn-1"',
      `Requested by: "Claude Code · Default" · "claude" / "p1" · Registration ${REG}`, '', 'Only this turn stops.'].join('\n'));
    assert.equal(d.detail.split('\n').filter((l) => l.startsWith('Requested by:')).length, 1);
    const acp = interruptDialog({ req: REQ(1), title: null, agent: 'fakeacp', profile: 'default', session: 'sess-2', gen: 'g2', channel: 'acp', registration: { ...reg, label: 'Unlabeled registration' } }, '7')!;
    assert.match(acp.detail, /^Session: Untitled · /);
    assert.match(acp.detail, /\nTurn: Prompt request 7\n/);
    assert.doesNotMatch(acp.detail + acp.message, /\bacp\b|app-server/i);
    assert.equal(interruptDialog({ req: REQ(1), title: 'x'.repeat(6000), agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'g1', channel: 'app-server', registration: reg }, 'turn-1'),
      null, 'over budget: refused, never cut');
  });
  test('Interrupt after the guard: confirm carries the captured turn; go writes it synchronously; requested goes back', async () => {
    const f = fx();
    f.arrive(1);
    const { p } = await confirmed(f);
    assert.equal(f.dialogs.length, 1);
    const c = f.last('mcpControlConfirm')!;
    assert.deepEqual(c, { v: 1, type: 'mcpControlConfirm', id: c.id, req: REQ(1), gen: 'g1', target: 'turn-1' });
    assert.equal(state(f, 1), 'confirming');
    f.go();
    assert.deepEqual(f.app.chans.get('h1')!.writes, ['turn-1'], 'written in the reply handler, before any await');
    assert.deepEqual(f.dones(), [[REQ(1), 'requested']]);
    assert.equal(await p, 'requested');
    assert.equal(state(f, 1), 'requested');
  });
  test('Cancel and an early click are cancelled; nothing is confirmed', async () => {
    for (const early of [false, true]) {
      const f = fx();
      f.arrive(1);
      const { p } = await f.open(1);
      if (early) { f.advance(749); f.dialogs[0]!.resolve(true); } else { f.advance(5000); f.dialogs[0]!.resolve(false); }
      assert.equal(await p, 'cancelled');
      assert.deepEqual(f.dones(), [[REQ(1), 'cancelled']]);
      assert.equal(f.last('mcpControlConfirm'), undefined);
      assert.equal(state(f, 1), 'cancelled');
    }
  });
  test('an offer that disagrees with the entry, a refused offer and an oversize offer never open a dialog', async () => {
    for (const offer of [{ gen: 'g-x' }, { session: 'thread-9' }, { channel: 'acp' as const }, { title: 'x'.repeat(6000) }]) {
      const f = fx();
      f.arrive(1);
      assert.equal(await (await f.open(1, offer)).p, 'expired', JSON.stringify(offer).slice(0, 40));
      assert.equal(f.dialogs.length, 0);
      assert.deepEqual(f.dones(), [[REQ(1), 'expired']]);
    }
    const f = fx();
    f.arrive(1);
    const p = f.m.review(REQ(1));
    await settle();
    f.m.receive({ v: 1, type: 'mcpControlReply', id: f.last('mcpControlOffer')!.id, result: { status: 'refused' } });
    assert.equal(await p, 'expired');
    assert.equal(f.dialogs.length, 0);
  });
  test('one dialog at a time: a second Review is busy and its entry stays', async () => {
    const f = fx();
    f.arrive(1);
    f.app.chans.set('h3', { gen: 'g3', agent: 'codex', profile: 'p2', session: 'thread-3', turn: 'turn-3', controlled: true, alive: true, writes: [] });
    f.arrive(2, { session: 'thread-3', gen: 'g3' });
    void f.open(1);
    await settle();
    assert.equal(await f.m.review(REQ(2)), 'busy');
    assert.equal(state(f, 2), 'pending');
  });
});

describe('the binding holds until the write', () => {
  test('turn replaced while the dialog is open: the dialog is aborted, expired goes back, a late Interrupt sends nothing', async () => {
    const f = fx();
    f.arrive(1);
    const { p } = await f.open(1);
    f.app.chans.get('h1')!.turn = 'turn-2';
    f.m.changed();
    assert.equal(f.dialogs[0]!.signal.aborted, true);
    f.advance(1000);
    f.dialogs[0]!.resolve(true);
    assert.equal(await p, 'expired');
    assert.equal(f.last('mcpControlConfirm'), undefined);
    assert.deepEqual(f.dones(), [[REQ(1), 'expired']]);
  });
  for (const [name, change] of [
    ['turn replaced', (f: Fx) => { f.app.chans.get('h1')!.turn = 'turn-2'; }],
    ['generation replaced', (f: Fx) => { f.app.chans.get('h1')!.gen = 'g1b'; }],
    ['control lost', (f: Fx) => { f.app.chans.get('h1')!.controlled = false; }],
  ] as const) {
    test(`${name} between the confirmation and the go: nothing is written, expired`, async () => {
      const f = fx();
      f.arrive(1);
      const { p } = await confirmed(f);
      change(f); // no registry push in between: the go itself must catch it
      f.go();
      assert.deepEqual(f.app.chans.get('h1')!.writes, []);
      assert.deepEqual(f.dones(), [[REQ(1), 'expired']]);
      assert.equal(await p, 'expired');
    });
  }
  for (const [name, act] of [
    ['Quit (admission closed)', (f: Fx) => { f.m.admission(false); }],
    ['a service exit (old epoch)', (f: Fx) => { f.m.serviceExit(); }],
    ['the service expiring it', (f: Fx) => { f.m.receive({ v: 1, type: 'mcpControlGone', req: REQ(1) }); }],
  ] as const) {
    test(`a go after ${name} writes nothing`, async () => {
      const f = fx();
      f.arrive(1);
      const { p } = await confirmed(f);
      act(f);
      f.go();
      assert.deepEqual(f.app.chans.get('h1')!.writes, []);
      assert.equal(await p, 'expired');
      assert.equal(state(f, 1), 'expired');
    });
  }
  test('a second go writes nothing more', async () => {
    const f = fx();
    f.arrive(1);
    const { p } = await confirmed(f);
    f.go();
    f.go();
    await p;
    assert.deepEqual(f.app.chans.get('h1')!.writes, ['turn-1']);
    assert.deepEqual(f.dones(), [[REQ(1), 'requested']]);
  });
  test('two registrations against the same turn: one write; the other request expires', async () => {
    const f = fx();
    f.arrive(1);
    f.arrive(2);
    const { p } = await confirmed(f);
    f.go();
    await p;
    assert.equal(state(f, 2), 'expired');
    assert.deepEqual(f.dones(), [[REQ(1), 'requested'], [REQ(2), 'expired']]);
    assert.equal(await f.m.review(REQ(2)), 'expired');
    assert.deepEqual(f.app.chans.get('h1')!.writes, ['turn-1']);
  });
  test('a write the channel refuses is failed and leaves no dispatch record', async () => {
    const f = fx();
    f.app.chans.get('h1')!.refuse = true;
    f.arrive(1);
    const { p } = await confirmed(f);
    f.go();
    assert.equal(await p, 'failed');
    assert.deepEqual(f.dones(), [[REQ(1), 'failed']]);
    f.arrive(2);
    assert.equal(state(f, 2), 'pending', 'no record blocks the session');
  });
  test('Gone and a service exit while confirming with no reply settle the entry and release the wait', async () => {
    for (const act of [(f: Fx) => f.m.receive({ v: 1, type: 'mcpControlGone', req: REQ(1) }), (f: Fx) => f.m.serviceExit()]) {
      const f = fx();
      f.arrive(1);
      const { p } = await confirmed(f);
      act(f);
      assert.equal(await p, 'expired');
      assert.equal(state(f, 1), 'expired');
    }
  });
});

describe('review fixes (V1C-T08b reviews)', () => {
  test('another native sheet open: Review is busy before any offer; the entry stays', async () => {
    const f = fx();
    f.arrive(1);
    f.setBusy(true);
    assert.equal(await f.m.review(REQ(1)), 'busy');
    assert.equal(f.last('mcpControlOffer'), undefined);
    assert.equal(state(f, 1), 'pending');
  });
  test('frames out but the interrupt not written (uncertain): unavailable, and the record stays until evidence', async () => {
    const f = fx();
    f.app.api.interrupt = () => 'uncertain';
    f.arrive(1);
    const { p } = await confirmed(f);
    f.go();
    assert.equal(await p, 'unavailable');
    assert.deepEqual(f.dones(), [[REQ(1), 'unavailable']]);
    f.arrive(2);
    assert.deepEqual(f.dones().at(-1), [REQ(2), 'busy'], 'the session stays blocked');
  });
  test('the registration id is escaped like every other service-supplied fact', () => {
    const d = interruptDialog({ req: REQ(1), title: null, agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'g1', channel: 'app-server',
      registration: { id: 'x' + RLO, agent: 'claude', profile: 'p1', label: 'L' } }, 'turn-1')!;
    assert.match(d.detail, /Registration x\\u\{202E\}/);
  });
  test('at most 32 pending entries in main; more are busy', () => {
    const f = fx();
    for (let i = 0; i < 33; i++) {
      f.app.chans.set(`hx${i}`, { gen: `gx${i}`, agent: 'codex', profile: 'p2', session: `thread-x${i}`, turn: 't', controlled: true, alive: true, writes: [] });
      f.arrive(40 + i, { session: `thread-x${i}`, gen: `gx${i}` });
    }
    assert.equal(f.m.list().filter((e) => e.state === 'pending').length, 32);
    assert.deepEqual(f.dones(), [[REQ(72), 'busy']]);
  });
});

describe('dispatch records', () => {
  async function dispatched() {
    const f = fx();
    f.arrive(1);
    const { p } = await confirmed(f);
    f.go();
    await p;
    return f;
  }
  test('a record blocks new requests for the session from any registration, across a service restart', async () => {
    const f = await dispatched();
    f.m.serviceExit();
    f.arrive(2);
    assert.deepEqual(f.dones().at(-1), [REQ(2), 'busy']);
    assert.equal(state(f, 1), 'requested');
  });
  test('reconciled only by evidence from the originating channel: stopped, ended, or unavailable while lost', async () => {
    const f = await dispatched();
    const c = f.app.chans.get('h1')!;
    c.controlled = false;
    f.m.changed();
    assert.equal(state(f, 1), 'unavailable', 'lost: still unresolved');
    f.arrive(2);
    assert.deepEqual(f.dones().at(-1), [REQ(2), 'busy']);
    c.controlled = true;
    c.turn = null;
    c.ended = 'stopped';
    f.m.changed();
    assert.equal(state(f, 1), 'stopped');
    c.turn = 'turn-9';
    f.arrive(4);
    assert.equal(state(f, 4), 'pending', 'reconciled: the session takes requests again');
  });
  test('the channel process ending reconciles as ended', async () => {
    const f = await dispatched();
    f.app.chans.get('h1')!.alive = false;
    f.m.changed();
    assert.equal(state(f, 1), 'ended');
  });
});

describe('retention', () => {
  test('pending and unresolved entries always stay; at most 8 settled ones are kept; only settled ones can be dismissed', () => {
    const f = fx();
    for (let i = 1; i <= 12; i++) { f.app.chans.get('h1')!.turn = `turn-${i}`; f.arrive(i); f.m.receive({ v: 1, type: 'mcpControlGone', req: REQ(i) }); }
    assert.equal(f.m.list().length, 8);
    f.app.chans.set('h3', { gen: 'g3', agent: 'codex', profile: 'p2', session: 'thread-3', turn: 'turn-3', controlled: true, alive: true, writes: [] });
    f.arrive(20, { session: 'thread-3', gen: 'g3' });
    assert.equal(f.m.dismiss(REQ(20)), false, 'pending: no dismiss');
    assert.equal(f.m.dismiss(REQ(12)), true);
    assert.ok(f.m.list().some((e) => e.req === REQ(20)));
    assert.equal(f.m.list().some((e) => e.req === REQ(12)), false);
  });
});
