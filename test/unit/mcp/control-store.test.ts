// V1C-T08a (XAIBO-PROD-759, run 398; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 sections 2-3): the service's
// MCP control request store. Admission (denied -> busy -> not-controlled, capacity before any visibility answer), the immutable
// request record, pending -> committed -> settled, revalidation at offer and confirm without admission caps, one commit per
// request, expiry only before the commit, every main result terminal, the commit timeout and the per-registration cooldown.
// Synthetic ids only; visibility through the record-B predicate is covered by the integration test.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Grant } from '../../../src/mcp/grants.ts';
import { COMMIT_MS, COOLDOWN, CONTROL_LIMITS, createControlStore, type ControlOutcome } from '../../../src/service/mcp-control.ts';
import { MCP_TITLE_MAX } from '../../../src/shared/ipc.ts';

const reg = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`;
const SCOPE = { profiles: [{ agent: 'codex', profile: 'p2' }], projects: [{ kind: 'repo' as const, key: '/tmp/xaibo-fixture/r1/.git' }] };
const grantOf = (n: number, o: Partial<Grant> = {}): Grant => ({ id: reg(n), client: { agent: 'claude', profile: 'p1' }, credential: 'A'.repeat(43), revision: 1,
  created_at: 1, sessions: SCOPE, usage: [], control: true, ...o });
const K = (n: number) => n.toString(16).padStart(16, '0');
const keyOf = (n: number) => ({ agent: 'codex', profile: 'p2', sessionId: `thread-${n}` });
const sk = (k: { agent: string; profile: string; sessionId: string }) => `${k.agent}\0${k.profile}\0${k.sessionId}`;

function fx() {
  const grants = new Map<string, Grant>();
  for (let i = 1; i <= 6; i++) grants.set(reg(i), grantOf(i));
  // rows 1..6 visible; row n has k = K(n) and session thread-n; row 9 is not visible to anyone
  const rows = new Map<number, { k: string; key: ReturnType<typeof keyOf>; title: string | null }>();
  for (let i = 1; i <= 6; i++) rows.set(i, { k: K(i), key: keyOf(i), title: `Synthetic session ${i}` });
  const holders = new Map<string, { gen: string; channel: 'app-server' | 'acp' | 'pty' }>();
  for (let i = 1; i <= 6; i++) holders.set(sk(keyOf(i)), { gen: `gen-${i}`, channel: i === 2 ? 'acp' : 'app-server' });
  const events: Record<string, unknown>[] = [];
  let now = 1_000_000;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let tid = 0;
  const store = createControlStore({
    grant: (id) => grants.get(id) ?? null,
    resolve: (_g, id, k) => { const r = rows.get(id); return r && r.k === k ? { key: { ...r.key }, title: r.title } : null; },
    holder: (key) => { const h = holders.get(sk(key)); return h ? { ...h } : null; },
    label: (c) => `${c.agent} · ${c.profile}`,
    emit: (e) => { events.push(e as unknown as Record<string, unknown>); },
    now: () => now,
    setTimer: (fn, ms) => { timers.set(++tid, { at: now + ms, fn }); return tid; },
    clearTimer: (t) => { timers.delete(t as number); },
  });
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); }
  };
  const peer = () => { const out: ControlOutcome[] = []; return { out, done: (o: ControlOutcome) => { out.push(o); } }; };
  /** Admits row n for registration r; returns the request id (asserts pending). */
  const admit = (r: number, n: number, p = peer()) => {
    const a = store.admit(grants.get(reg(r))!, { id: n, k: K(n) }, p);
    assert.equal(a.status, 'pending', JSON.stringify(a));
    return { req: (a as { req: string }).req, p };
  };
  /** Offer, then confirm (main always fetches the offer first). */
  const go = (req: string, gen: string, target: string) => { store.offer(req); return store.confirm(req, gen, target); };
  return { store, grants, rows, holders, events, advance, peer, admit, go, get now() { return now; } };
}

describe('admission', () => {
  test('denied before anything else: control off or no session grant', () => {
    const f = fx();
    f.grants.set(reg(1), grantOf(1, { control: false }));
    assert.deepEqual(f.store.admit(f.grants.get(reg(1))!, { id: 1, k: K(1) }, f.peer()), { status: 'done', outcome: 'denied' });
    assert.deepEqual(f.store.admit(grantOf(3, { sessions: null }), { id: 1, k: K(1) }, f.peer()), { status: 'done', outcome: 'denied' });
    assert.equal(f.events.length, 0);
  });
  test('not-controlled: invisible, wrong k, no live holder and a terminal-only channel answer alike', () => {
    const f = fx();
    f.holders.delete(sk(keyOf(3)));
    f.holders.set(sk(keyOf(4)), { gen: 'gen-4', channel: 'pty' });
    const g = f.grants.get(reg(1))!;
    for (const s of [{ id: 9, k: K(9) }, { id: 1, k: K(2) }, { id: 3, k: K(3) }, { id: 4, k: K(4) }]) {
      assert.deepEqual(f.store.admit(g, s, f.peer()), { status: 'done', outcome: 'not-controlled' }, JSON.stringify(s));
    }
    assert.equal(f.events.length, 0);
    assert.equal(f.store.size, 0);
  });
  test('admitted: an ids-only mcpControl event goes to main', () => {
    const f = fx();
    const { req } = f.admit(1, 2);
    assert.match(req, /^[0-9a-f-]{36}$/);
    assert.deepEqual(f.events, [{ v: 1, type: 'mcpControl', req, agent: 'codex', profile: 'p2', session: 'thread-2', gen: 'gen-2', channel: 'acp', from: { agent: 'claude', profile: 'p1' }, title: 'Synthetic session 2' }]);
    assert.equal(f.store.size, 1);
  });
  test('busy: one open request per registration, at most CONTROL_LIMITS.global in all', () => {
    const f = fx();
    assert.equal(CONTROL_LIMITS.global, 4);
    f.admit(1, 1);
    assert.deepEqual(f.store.admit(f.grants.get(reg(1))!, { id: 2, k: K(2) }, f.peer()), { status: 'done', outcome: 'busy' });
    f.admit(2, 2); f.admit(3, 3); f.admit(4, 4);
    assert.deepEqual(f.store.admit(f.grants.get(reg(5))!, { id: 5, k: K(5) }, f.peer()), { status: 'done', outcome: 'busy' });
  });
  test('capacity answers before visibility or control (no oracle while full)', () => {
    const f = fx();
    f.admit(1, 1); f.admit(2, 2); f.admit(3, 3); f.admit(4, 4);
    assert.deepEqual(f.store.admit(f.grants.get(reg(5))!, { id: 9, k: K(9) }, f.peer()), { status: 'done', outcome: 'busy' }, 'invisible row while full: busy');
  });
});

describe('offer and confirm', () => {
  test('offer: the authoritative facts and the label; works with every slot taken (revalidation is not admission)', () => {
    const f = fx();
    const { req } = f.admit(1, 1);
    f.admit(2, 2); f.admit(3, 3); f.admit(4, 4);
    assert.deepEqual(f.store.offer(req), { req, title: 'Synthetic session 1', agent: 'codex', profile: 'p2', session: 'thread-1', gen: 'gen-1', channel: 'app-server',
      registration: { id: reg(1), agent: 'claude', profile: 'p1', label: 'claude · p1' } });
    assert.equal(f.go(req, 'gen-1', 'turn-a'), true, 'go with all four slots taken');
  });
  test('rejected without confirmation: a request nobody confirms never becomes requested', () => {
    const f = fx();
    const { req, p } = f.admit(1, 1);
    f.advance(24 * 3600_000);
    assert.deepEqual(p.out, [], 'no time limit and no outcome without main');
    f.store.done(req, 'requested'); // a main result the pending state does not accept
    assert.deepEqual(p.out, []);
    f.store.done(req, 'cancelled');
    assert.deepEqual(p.out, ['cancelled']);
  });
  for (const [name, change] of [
    ['revision change', (f: ReturnType<typeof fx>) => { f.grants.set(reg(1), grantOf(1, { revision: 2 })); }],
    ['control turned off', (f: ReturnType<typeof fx>) => { f.grants.set(reg(1), grantOf(1, { control: false })); }],
    ['revocation', (f: ReturnType<typeof fx>) => { f.grants.delete(reg(1)); }],
    ['row re-key (the id now names another session)', (f: ReturnType<typeof fx>) => { f.rows.set(1, { k: K(1), key: keyOf(5), title: null }); }],
    ['row no longer visible', (f: ReturnType<typeof fx>) => { f.rows.delete(1); }],
    ['generation replaced', (f: ReturnType<typeof fx>) => { f.holders.set(sk(keyOf(1)), { gen: 'gen-1b', channel: 'app-server' }); }],
    ['control lost', (f: ReturnType<typeof fx>) => { f.holders.delete(sk(keyOf(1))); }],
  ] as const) {
    test(`offer and confirm refuse after ${name}; the request expires and main hears it`, () => {
      for (const step of ['offer', 'confirm'] as const) {
        const f = fx();
        const { req, p } = f.admit(1, 1);
        if (step === 'confirm') assert.ok(f.store.offer(req));
        change(f);
        if (step === 'offer') assert.equal(f.store.offer(req), null);
        else assert.equal(f.store.confirm(req, 'gen-1', 'turn-a'), false);
        assert.deepEqual(p.out, ['expired'], step);
        assert.deepEqual(f.events.at(-1), { v: 1, type: 'mcpControlGone', req });
        assert.equal(f.store.size, 0);
      }
    });
  }
  test('one commit per request: replay, a second confirm, another request\'s id, a wrong generation or no target are refused', () => {
    const f = fx();
    const a = f.admit(1, 1), b = f.admit(2, 2);
    assert.equal(f.store.confirm(b.req, 'gen-1', 'turn-a'), false, 'generation of another request');
    assert.deepEqual(b.p.out, ['expired']);
    assert.equal(f.store.confirm(a.req, 'gen-1', ''), false, 'no target');
    const c = f.admit(3, 3);
    assert.equal(f.go(c.req, 'gen-3', 'turn-c'), true);
    assert.equal(f.store.confirm(c.req, 'gen-3', 'turn-c'), false, 'replay');
    assert.equal(f.store.confirm('00000000-0000-4000-8000-000000000999', 'gen-3', 'turn-c'), false, 'unknown');
  });
  test('a confirm without a prior offer is refused and expires the request', () => {
    const f = fx();
    const { req, p } = f.admit(1, 1);
    assert.equal(f.store.confirm(req, 'gen-1', 'turn-a'), false);
    assert.deepEqual(p.out, ['expired']);
  });
  test('late confirmation after expiry and after the peer closed is refused', () => {
    const f = fx();
    const a = f.admit(1, 1);
    f.store.genEnded('gen-1');
    assert.equal(f.store.confirm(a.req, 'gen-1', 't'), false);
    const b = f.admit(2, 2);
    f.store.closed(b.req);
    assert.equal(f.store.offer(b.req), null);
    assert.equal(f.store.confirm(b.req, 'gen-2', 't'), false);
  });
});

describe('outcomes', () => {
  test('cancelled stays cancelled on the wire (never expired) and main is not told back', () => {
    const f = fx();
    const { req, p } = f.admit(1, 1);
    const n = f.events.length;
    f.store.done(req, 'cancelled');
    assert.deepEqual(p.out, ['cancelled']);
    assert.equal(f.events.length, n, 'no mcpControlGone for a main-originated result');
    assert.equal(f.store.size, 0);
  });
  test('every pre-commit main result is terminal: not-controlled, no-turn, busy, expired', () => {
    for (const o of ['not-controlled', 'no-turn', 'busy', 'expired'] as const) {
      const f = fx();
      const { req, p } = f.admit(1, 1);
      f.store.done(req, o);
      assert.deepEqual(p.out, [o]);
      assert.equal(f.store.size, 0, o);
      f.store.done(req, 'cancelled');
      assert.deepEqual(p.out, [o], 'a second result is ignored');
    }
  });
  test('after the commit: main\'s result is the outcome; pre-commit results are ignored', () => {
    for (const o of ['requested', 'expired', 'failed'] as const) {
      const f = fx();
      const { req, p } = f.admit(1, 1);
      assert.equal(f.go(req, 'gen-1', 'turn-a'), true);
      f.store.done(req, 'cancelled');
      f.store.done(req, 'no-turn');
      assert.deepEqual(p.out, []);
      f.store.done(req, o);
      assert.deepEqual(p.out, [o]);
      assert.equal(f.store.size, 0);
    }
  });
  test('after the commit: revocation, generation loss and peer close never produce expired', () => {
    const f = fx();
    const { req, p } = f.admit(1, 1);
    assert.equal(f.go(req, 'gen-1', 'turn-a'), true);
    f.store.grantChanged(reg(1));
    f.store.genEnded('gen-1');
    assert.deepEqual(p.out, []);
    f.store.closed(req);
    f.store.done(req, 'requested');
    assert.deepEqual(p.out, [], 'the closed peer gets nothing; the outcome is dropped');
    assert.equal(f.store.size, 0);
  });
  test('no main result within COMMIT_MS after the commit -> unavailable; a late result is ignored', () => {
    const f = fx();
    const { req, p } = f.admit(1, 1);
    assert.equal(f.go(req, 'gen-1', 'turn-a'), true);
    f.advance(COMMIT_MS - 1);
    assert.deepEqual(p.out, []);
    f.advance(1);
    assert.deepEqual(p.out, ['unavailable']);
    f.store.done(req, 'requested');
    assert.deepEqual(p.out, ['unavailable']);
    assert.equal(f.store.size, 0);
  });
});

describe('expiry before the commit', () => {
  test('peer close, a grant write for the registration and generation loss expire it and tell main', () => {
    const f = fx();
    const a = f.admit(1, 1), b = f.admit(2, 2), c = f.admit(3, 3);
    f.store.closed(a.req);
    f.store.grantChanged(reg(2));
    f.store.genEnded('gen-3');
    assert.deepEqual([a.p.out, b.p.out, c.p.out], [['expired'], ['expired'], ['expired']]);
    assert.deepEqual(f.events.filter((e) => e.type === 'mcpControlGone').map((e) => e.req), [a.req, b.req, c.req]);
    assert.equal(f.store.size, 0);
  });
  test('a grant write while pending expires it and leaves no cooldown behind', () => {
    const f = fx();
    const a = f.admit(1, 1);
    f.store.grantChanged(reg(1));
    assert.deepEqual(a.p.out, ['expired']);
    f.admit(1, 1); // admitted at once
  });
  test('main never hearing of a request (emit throws) holds no slot', () => {
    const f = fx();
    const store = createControlStore({ grant: (id) => f.grants.get(id) ?? null, resolve: (_g, id, k) => (k === K(id) ? { key: keyOf(id), title: null } : null),
      holder: (key) => ({ gen: `gen-${key.sessionId}`, channel: 'app-server' }), label: () => 'x', emit: () => { throw new Error('closed'); },
      now: () => 0, setTimer: () => 0, clearTimer: () => undefined });
    assert.deepEqual(store.admit(f.grants.get(reg(1))!, { id: 1, k: K(1) }, f.peer()), { status: 'done', outcome: 'unavailable' });
    assert.equal(store.size, 0);
  });
  test('a grant write or generation loss elsewhere leaves it alone', () => {
    const f = fx();
    const a = f.admit(1, 1);
    f.store.grantChanged(reg(2));
    f.store.genEnded('gen-2');
    assert.deepEqual(a.p.out, []);
    assert.equal(f.store.size, 1);
  });
});

describe('cooldown', () => {
  test('30 s after a decline, doubling per consecutive one to 10 min; a grant write clears it; requested resets it', () => {
    const f = fx();
    assert.deepEqual(COOLDOWN, { baseMs: 30_000, maxMs: 600_000 });
    const g = () => f.grants.get(reg(1))!;
    let r = f.admit(1, 1);
    f.store.done(r.req, 'cancelled');
    assert.deepEqual(f.store.admit(g(), { id: 1, k: K(1) }, f.peer()), { status: 'done', outcome: 'busy' });
    f.advance(30_000);
    r = f.admit(1, 1);
    f.store.closed(r.req); // a pending expiry counts too
    f.advance(59_999);
    assert.deepEqual(f.store.admit(g(), { id: 1, k: K(1) }, f.peer()), { status: 'done', outcome: 'busy' }, 'second: 60 s');
    f.advance(1);
    for (let i = 0; i < 8; i++) { r = f.admit(1, 1); f.store.done(r.req, 'cancelled'); f.advance(600_000); }
    r = f.admit(1, 1); f.store.done(r.req, 'cancelled');
    f.advance(599_999);
    assert.equal(f.store.admit(g(), { id: 1, k: K(1) }, f.peer()).status, 'done', 'capped at 10 min');
    f.store.grantChanged(reg(1));
    r = f.admit(1, 1);
    assert.equal(f.go(r.req, 'gen-1', 't'), true);
    f.store.done(r.req, 'requested');
    r = f.admit(1, 1);
    f.store.done(r.req, 'cancelled');
    f.advance(30_000);
    f.admit(1, 1); // back to 30 s after requested reset the count
  });
  test('not-controlled, no-turn and busy results do not start a cooldown', () => {
    const f = fx();
    for (const o of ['not-controlled', 'no-turn', 'busy'] as const) {
      const r = f.admit(1, 1);
      f.store.done(r.req, o);
    }
    f.admit(1, 1);
  });
});

describe('consent facts over the bound [c2]', () => {
  test('a title over 8192 characters answers unavailable at admission: nothing sent to main, nothing held, the requester hears it', () => {
    const f = fx();
    f.rows.set(1, { k: K(1), key: keyOf(1), title: 'x'.repeat(MCP_TITLE_MAX + 1) });
    const p = f.peer();
    assert.deepEqual(f.store.admit(f.grants.get(reg(1))!, { id: 1, k: K(1) }, p), { status: 'done', outcome: 'unavailable' });
    assert.deepEqual([f.events.length, f.store.size], [0, 0]);
    f.rows.set(2, { k: K(2), key: keyOf(2), title: 'x'.repeat(MCP_TITLE_MAX) });
    f.admit(2, 2); // the bound itself is admitted
    assert.equal(f.events.length, 1);
  });

  test('GC-1 review 5: a session renamed past 8192 characters after admission expires at the offer instead of reaching main', () => {
    const f = fx();
    const { req } = f.admit(1, 1);
    f.rows.set(1, { k: K(1), key: keyOf(1), title: 'x'.repeat(MCP_TITLE_MAX + 1) });
    assert.equal(f.store.offer(req), null);
    assert.equal(f.store.size, 0);
  });
});
