// V1C-T05c (XAIBO-PROD-755, run 394; PRD FR-40 usage + §5.12, plan V1C-T05 record C section 4): every monetary value the MCP returns
// carries estimated, currency, basis, coverage, counts, gaps, as_of, the applicable price revisions and reasons, from the selected
// contributions only: an agent-reported total replaces calculated requests (no revision), owner fallback stays visible, mixed
// revisions are bounded, uncertainty is kept, a time window counts only in-window requests and flags excluded opaque totals, and
// no estimate at all is null with no-priced-component. Synthetic store, hand-written expectations.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { closeAll, grantOf, mcpStore, R1, scopeOf, toolsOn, type Store } from './helpers.ts';

after(closeAll);
const grant = grantOf(scopeOf([{ kind: 'repo', key: R1 }]));
const MONEY_KEYS = ['amount_usd', 'estimated', 'currency', 'basis', 'bases', 'coverage', 'counts', 'gaps', 'as_of', 'revisions', 'reasons'];
let hash = 0;
function rev(s: Store, revision: string, source: 'bundled' | 'override' = 'bundled', at = 1) {
  return Number(s.db.prepare("INSERT INTO price_revisions (schema_version, source, revision, prices_as_of, content_hash, body, accepted_at) VALUES (1, ?, ?, ?, ?, '{}', ?)")
    .run(source, revision, `2026-0${(at % 9) + 1}-01`, `h${++hash}`, at).lastInsertRowid);
}
let scope = 0;
function cost(s: Store, sid: number, o: { basis?: string; amount?: number | null; cov?: string; gaps?: string[]; child?: boolean; rev?: number | null; reason?: string | null; asOf?: number | null } = {}) {
  const reported = o.basis === 'agent_reported';
  s.db.prepare(`INSERT INTO cost_estimates (session_id, schema_version, source, covered_scope, amount_usd, basis, coverage, price_revision_id, unavailable_reason, as_of)
    VALUES (?, 1, 'transcript', ?, ?, ?, ?, ?, ?, ?)`).run(sid, reported ? 'session:statusline' : `usage:transcript:r${++scope}`, o.amount === undefined ? 0.1 : o.amount,
    o.basis ?? 'token_table', JSON.stringify({ coverage: o.cov ?? 'full', gaps: o.gaps ?? [], model: 'm-a', child: o.child === true }), o.rev ?? null, o.reason ?? null,
    o.asOf === undefined ? (reported ? null : 100) : o.asOf);
}
const near = (a: unknown, b: number) => assert.ok(typeof a === 'number' && Math.abs(a - b) < 1e-9, `${String(a)} != ${b}`);
const summaryCost = (s: Store, sid: number) => toolsOn(s.file, grant).call('session', { ref: `s${sid}` }).json!.cost as Record<string, unknown>;
const usageCost = (s: Store, args: Record<string, unknown> = {}) => toolsOn(s.file, grant).call('usage', { kind: 'sessions', ...args }).json!;

describe('money metadata', () => {
  test('calculated requests: every field, the revision and the latest as_of', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    const a = rev(s, 'rev-a');
    cost(s, sid, { amount: 0.1, rev: a, asOf: 100 });
    cost(s, sid, { amount: 0.2, rev: a, asOf: 200 });
    const m = summaryCost(s, sid);
    for (const k of MONEY_KEYS) assert.ok(Object.hasOwn(m, k), k);
    near(m.amount_usd, 0.3);
    assert.deepEqual([m.estimated, m.currency, m.basis, m.bases, m.coverage, m.as_of], [true, 'USD', 'token_table', ['token_table'], 'full', 200]);
    assert.deepEqual(m.counts, { requests: 2, priced: 2, unpriced: 0, sessions: 1 });
    assert.deepEqual(m.revisions, [{ revision: 'rev-a', prices_as_of: '2026-02-01', source: 'bundled' }]);
    assert.deepEqual([m.gaps, m.reasons], [[], []]);
  });

  test('an agent-reported total replaces the requests: no revision, its own as_of', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    cost(s, sid, { amount: 0.1, rev: rev(s, 'rev-a') });
    cost(s, sid, { basis: 'agent_reported', amount: 0.9 });
    const m = summaryCost(s, sid);
    near(m.amount_usd, 0.9);
    assert.deepEqual([m.basis, m.bases, m.revisions, m.as_of, m.coverage], ['agent_reported', ['agent_reported'], [], null, 'full']);
  });

  test('owner fallback stays visible; several bases are mixed', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    cost(s, sid, { basis: 'owner_fallback', amount: 0.05, rev: rev(s, 'owner', 'override') });
    cost(s, sid, { amount: 0.1, rev: rev(s, 'rev-a') });
    const m = summaryCost(s, sid);
    assert.deepEqual([m.basis, m.bases], ['mixed', ['owner_fallback', 'token_table']]);
    assert.equal((m.revisions as unknown[]).length, 2);
  });

  test('unavailable amounts keep their reasons; gaps are listed; no estimate at all is no-priced-component', async () => {
    const s = await mcpStore();
    const sid = s.session({}), empty = s.session({});
    cost(s, sid, { amount: null, cov: 'none', reason: 'unpriced-model' });
    const m = summaryCost(s, sid);
    assert.deepEqual([m.amount_usd, m.coverage, m.reasons], [null, 'unavailable', ['unpriced-model']]);
    const p = s.session({});
    cost(s, p, { amount: 0.1, cov: 'partial', gaps: ['cache_write'] });
    const pm = summaryCost(s, p);
    assert.deepEqual([pm.coverage, pm.gaps], ['partial', ['cache_write']]);
    const e = summaryCost(s, empty);
    assert.deepEqual([e.amount_usd, e.coverage, e.reasons, e.counts], [null, 'unavailable', ['no-priced-component'], { requests: 0, priced: 0, unpriced: 0, sessions: 1 }]);
  });

  test('mixed revisions are bounded, newest first', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    for (let i = 1; i <= 6; i++) cost(s, sid, { amount: 0.01, rev: rev(s, `rev-${i}`, 'bundled', i) });
    const m = summaryCost(s, sid);
    assert.deepEqual((m.revisions as { revision: string }[]).map((r) => r.revision), ['rev-6', 'rev-5', 'rev-4', 'rev-3']);
    assert.equal(m.revisions_more, true);
  });

  test('aggregates keep uncertainty; a time window counts in-window requests only and flags excluded opaque totals', async () => {
    const s = await mcpStore();
    const a = s.session({}), b = s.session({});
    cost(s, a, { amount: 0.1, child: true, asOf: 150 });       // child work under a reported total: uncertain
    cost(s, a, { basis: 'agent_reported', amount: 0.5 });
    cost(s, b, { amount: 0.2, asOf: 120 });
    cost(s, b, { amount: 0.4, asOf: 900 });                     // outside the window below
    const all = usageCost(s).cost as Record<string, unknown>;
    near(all.amount_usd, 1.1);
    assert.equal(all.coverage, 'uncertain');
    const win = usageCost(s, { since: 100, until: 500 }).cost as Record<string, unknown>;
    near(win.amount_usd, 0.3);
    assert.deepEqual([win.opaque_excluded, win.coverage], [true, 'partial']);
    const none = usageCost(s, { since: 2000 }).cost as Record<string, unknown>;
    assert.deepEqual([none.amount_usd, none.coverage], [null, 'unavailable']);
    assert.ok((none.reasons as string[]).includes('no-priced-component'));
  });
});

describe('more than 64 price revisions [a2]', () => {
  test('65 sessions on revisions 1..65: the usage page lists the newest four (65..62), not the newest of the first 64', async () => {
    const s = await mcpStore();
    for (let i = 1; i <= 65; i++) cost(s, s.session({}), { amount: 0.01, rev: rev(s, `rev-${i}`, 'bundled', i) });
    const m = usageCost(s).cost as Record<string, unknown>;
    assert.deepEqual((m.revisions as { revision: string }[]).map((r) => r.revision), ['rev-65', 'rev-64', 'rev-63', 'rev-62']);
    assert.equal(m.revisions_more, true);
  });
});
