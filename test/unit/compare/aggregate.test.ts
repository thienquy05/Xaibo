// XAIBO-PROD-722 (V1B-T07a; S-16, US-10, PRD §6.5, §5.5, §5.12; design §6.16.1; .handoff design "Review r1" + "T07a API"):
// the Compare aggregate. One row per agent; every metric has its own value, covered/eligible and basis; missing values are
// unavailable (null), never 0; no imputation, no prorating of opaque totals, no double counting (Codex cached input,
// reported vs request cost, Claude duplicate permission requests); trashed sessions excluded; a model filter keeps only
// per-record metrics; evidence metrics only for capable agents with confirmed evidence in sessions wholly in range.
process.env.TZ = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { answerCompare, compareRows } from '../../../src/service/compare.ts';
import { liveMonthly } from '../../../src/service/usage/monthly.ts';
import { COMPARE_METRICS, type CompareFilter } from '../../../src/shared/ipc.ts';
import { monthlyStore, reportedCost, request, SECRET, seedHistory, session, turn } from '../../helpers/monthly.ts';

const H = 3_600_000, DAY = 24 * H;
const FROM = Date.UTC(2026, 11, 1), TO = Date.UTC(2027, 0, 1), D = FROM + 2 * DAY;
const ALL: CompareFilter = { agent: null, model: null, group: null, from: FROM, to: TO };
const REJECT = "The user doesn't want to proceed with this tool use. The tool use was rejected.";

let seq = 0;
function event(db: DatabaseSync, sid: number, ts: number, raw: string | null, sub: string | null = null) {
  seq++;
  return Number(db.prepare(`INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind, source_seq, source_ts, received_ts, raw, subagent_native_id)
    VALUES (?, 1, 'transcript', 'confirmed', ?, 'message', ?, ?, ?, ?, ?)`).run(sid, `e${seq}`, seq, ts, ts, raw, sub).lastInsertRowid);
}
const result = (id: string, isError: boolean | null, text = 'done') => JSON.stringify({ message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(isError === null ? {} : { is_error: isError }) }] } });
function call(db: DatabaseSync, sid: number, id: string, ts: number, res: string | null, sub: string | null = null) {
  const a = event(db, sid, ts, '{}', sub), r = res === null ? null : event(db, sid, ts + 1000, res, sub);
  db.prepare("INSERT INTO tool_calls (session_id, schema_version, sources, native_call_id, tool, args_event_id, result_event_id) VALUES (?, 1, '[\"transcript\"]', ?, 'Bash', ?, ?)").run(sid, id, a, r);
}
function evidence(db: DatabaseSync, agent: string, profile: string, nsid: string, ts: number, evs: object[], confidence: 'confirmed' | 'inferred' = 'confirmed') {
  seq++;
  db.prepare('INSERT INTO status_evidence (agent, native_session_id, dedup, ts, rank, seq, confidence, ev, profile_id) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)')
    .run(agent, nsid, `d${seq}`, ts, seq, confidence, JSON.stringify(evs), profile);
}

async function fixture() {
  const db = await monthlyStore();
  // s1: Claude, wholly in range; two turns without an end edge; three requests (one missing cache write, one untimed + unpriced)
  const s1 = session(db, { sid: 'cmp-1', started: D, last: D + 2 * H });
  turn(db, s1, 't1', D + 60_000, 'claude-x'); turn(db, s1, 't2', D + 2 * 60_000, 'claude-x');
  request(db, s1, { identity: 'r1', ts: D + H, model: 'claude-x', input: 10, read: 5, write: 2, output: 3, cost: { usd: 1, coverage: 'full', rev: 1 } });
  request(db, s1, { identity: 'r2', ts: D + H, model: 'claude-y', input: 4, write: null, output: 1, cost: { usd: 0.5, coverage: 'partial', rev: 1 } });
  request(db, s1, { identity: 'r3', ts: null, model: 'claude-x', input: 1, output: 1 }); // untimed: takes the session's time; pending price
  call(db, s1, 'c1', D + 10_000, result('c1', false));
  call(db, s1, 'c2', D + 20_000, result('c2', true, 'boom'));
  call(db, s1, 'c3', D + 30_000, result('c3', true, REJECT)); // a rejection, not an error
  call(db, s1, 'c4', D + 40_000, null, 'sub-1'); // subagent call without a result
  const ev = (ts: number, evs: object[]) => evidence(db, 'claude', 'p1', 'cmp-1', ts, evs);
  ev(D + 10_000, [{ k: 'tool.start', id: 'c1' }]);
  ev(D + 11_000, [{ k: 'request', kind: 'permission', id: null }]); // PermissionRequest
  ev(D + 12_000, [{ k: 'tool.end', id: 'c1' }]);
  ev(D + 20_000, [{ k: 'tool.start', id: 'c2' }]);
  ev(D + 21_000, [{ k: 'request', kind: 'permission', id: null }]); // PermissionRequest
  ev(D + 21_500, [{ k: 'request', kind: 'permission', id: null }]); // Notification permission_prompt: the same dialog
  ev(D + 22_000, [{ k: 'resolve', id: 'c2', outcome: 'denied' }]);
  ev(D + 50_000, [{ k: 'turn.error' }]);
  // s2: Claude, crosses the range start: its reported total is never used; its in-range request is
  const s2 = session(db, { sid: 'cmp-2', started: FROM - 5 * DAY, last: FROM + DAY });
  request(db, s2, { identity: 'r4', ts: FROM + H, model: 'claude-x', input: 7, read: 0, write: 0, output: 2, cost: { usd: 2, coverage: 'full', rev: 1 } });
  reportedCost(db, s2, 9);
  // s3: Claude in range but trashed: excluded everywhere
  const s3 = session(db, { sid: 'cmp-3', started: D, last: D + H });
  request(db, s3, { identity: 'r5', ts: D + H, model: 'claude-x', input: 1000, output: 1000, cost: { usd: 100, coverage: 'full', rev: 1 } });
  db.prepare("INSERT INTO overlays (agent, profile_id, native_session_id, trashed_at) VALUES ('claude', 'p1', 'cmp-3', ?)").run(D);
  // s4: Codex, wholly in range; one turn with both edges; cached input already subtracted in the stored value; one interrupt
  const s4 = session(db, { profile: 'p2', sid: 'cmp-4', started: D, last: D + H });
  db.prepare("INSERT INTO turns (session_id, schema_version, source, native_turn_id, started_at, ended_at, model_id) VALUES (?, 1, 'rollout', 'x1', ?, ?, 'gpt-y')").run(s4, D, D + 90_000);
  request(db, s4, { identity: '0:100', ts: D + 60_000, model: null, input: 60, read: 20, write: null, output: 40, cost: { usd: 2, coverage: 'full', rev: 1, model: 'gpt-y' } });
  evidence(db, 'codex', 'p2', 'cmp-4', D + 70_000, [{ k: 'interrupt' }]);
  // outside the range: never counted
  const s5 = session(db, { sid: 'cmp-5', started: FROM - 10 * DAY, last: FROM - 9 * DAY });
  request(db, s5, { identity: 'r6', ts: FROM - 9 * DAY, input: 500, output: 500 });
  return { db, s1, s2, s4 };
}
const rowOf = (rows: ReturnType<typeof compareRows>, agent: string) => { const r = rows.find((x) => x.agent === agent); assert.ok(r, agent); return r; };

test('rows: one per agent with eligible sessions, sorted; every metric present; trashed and out-of-range sessions excluded', async () => {
  const { db } = await fixture();
  const rows = compareRows(db, ALL);
  assert.deepEqual(rows.map((r) => r.agent), ['claude', 'codex']);
  for (const r of rows) assert.deepEqual(Object.keys(r.metrics).sort(), [...COMPARE_METRICS].sort());
  const c = rowOf(rows, 'claude').metrics;
  assert.deepEqual([c.sessions.value, c.sessions.covered, c.sessions.eligible, c.sessions.basis], [2, 2, 2, 'sessions']);
  assert.equal(c.input.value, 10 + 4 + 1 + 7, 'trashed s3 and out-of-range s5 never counted');
  assert.deepEqual(compareRows(db, { ...ALL, agent: 'gemini' }), []);
});

test('tokens: each component its own coverage; missing is uncovered (subtotal), never 0; Codex cache write uncovered; Codex cached not added', async () => {
  const { db } = await fixture();
  const rows = compareRows(db, ALL);
  const c = rowOf(rows, 'claude').metrics, x = rowOf(rows, 'codex').metrics;
  assert.deepEqual([c.input.covered, c.input.eligible, c.input.basis, c.input.subtotal], [4, 4, 'requests', false]);
  assert.deepEqual([c.cacheWrite.value, c.cacheWrite.covered, c.cacheWrite.eligible, c.cacheWrite.subtotal], [2, 3, 4, true]);
  assert.deepEqual([c.cacheRead.value, c.output.value], [5, 3 + 1 + 1 + 2]);
  assert.deepEqual([x.input.value, x.cacheRead.value, x.output.value], [60, 20, 40], 'stored normalized values summed as they are');
  assert.deepEqual([x.cacheWrite.value, x.cacheWrite.reason], [null, 'unsupported'], 'Codex cache write is relation-unverified');
});

test('cost: request estimates in micros; pending and partial sessions are not covered; a reported total crossing the range is never used', async () => {
  const { db } = await fixture();
  const c = rowOf(compareRows(db, ALL), 'claude').metrics.cost;
  assert.deepEqual([c.value, c.covered, c.eligible, c.basis, c.subtotal, c.uncertain], [3.5, 1, 2, 'sessions', true, false]);
  const x = rowOf(compareRows(db, ALL), 'codex').metrics.cost;
  assert.deepEqual([x.value, x.covered, x.eligible], [2, 1, 1]);
});

test('cost: a session wholly in range uses its reported total instead of its requests (never both); child rows make it uncertain', async () => {
  const db = await monthlyStore();
  const s = session(db, { sid: 'rep-1', started: D, last: D + H });
  request(db, s, { identity: 'q1', ts: D + 1, model: 'claude-x', input: 1, output: 1, cost: { usd: 1, coverage: 'full', rev: 1 } });
  reportedCost(db, s, 4);
  let m = rowOf(compareRows(db, ALL), 'claude').metrics.cost;
  assert.deepEqual([m.value, m.covered, m.eligible, m.uncertain], [4, 1, 1, false]);
  db.prepare("UPDATE cost_estimates SET coverage = json_set(coverage, '$.child', json('true')) WHERE covered_scope = 'usage:transcript:q1'").run();
  m = rowOf(compareRows(db, ALL), 'claude').metrics.cost;
  assert.deepEqual([m.value, m.uncertain], [4, true], 'children are not added to a reported total; inclusion uncertain');
  const f = rowOf(compareRows(db, { ...ALL, model: 'claude-x' }), 'claude').metrics.cost;
  assert.equal(f.value, 1, 'a model filter never uses the opaque reported total');
  const only = await monthlyStore();
  const s2 = session(only, { sid: 'rep-2', started: FROM - DAY, last: D });
  request(only, s2, { identity: 'q2', ts: D, model: 'claude-x', input: 1, output: 1 }); // no estimate yet
  reportedCost(only, s2, 4);
  const o = rowOf(compareRows(only, ALL), 'claude').metrics.cost;
  assert.deepEqual([o.value, o.reason], [null, 'opaque-excluded']);
});

test('time: wall time only for sessions wholly in range; active time only from turns with both edges', async () => {
  const { db } = await fixture();
  const rows = compareRows(db, ALL);
  const c = rowOf(rows, 'claude').metrics, x = rowOf(rows, 'codex').metrics;
  assert.deepEqual([c.wallTime.value, c.wallTime.covered, c.wallTime.eligible, c.wallTime.subtotal], [7200, 1, 2, true]);
  assert.deepEqual([c.activeTime.value, c.activeTime.reason, c.activeTime.basis], [null, 'unsupported', 'turns'], 'Claude reports no turn end');
  assert.deepEqual([x.activeTime.value, x.activeTime.covered, x.activeTime.eligible], [90, 1, 1]);
  assert.deepEqual([c.turns.value, x.turns.value], [2, 1]);
});

test('tools: calls incl. subagent calls; errors only from boolean is_error, rejections excluded; unsupported for Codex', async () => {
  const { db } = await fixture();
  const rows = compareRows(db, ALL);
  const c = rowOf(rows, 'claude').metrics, x = rowOf(rows, 'codex').metrics;
  assert.deepEqual([c.toolCalls.value, c.toolCalls.basis], [4, 'sessions']);
  assert.deepEqual([c.toolErrors.value, c.toolErrors.covered, c.toolErrors.eligible, c.toolErrors.basis], [1, 3, 4, 'calls']);
  assert.deepEqual([x.toolErrors.value, x.toolErrors.reason], [null, 'unsupported']);
});

test('evidence: distinct permission calls (no duplicate request), denials, failed turns, interventions; capable agents only; findings not recorded', async () => {
  const { db } = await fixture();
  const rows = compareRows(db, ALL);
  const c = rowOf(rows, 'claude').metrics, x = rowOf(rows, 'codex').metrics;
  assert.deepEqual([c.permissionRequests.value, c.permissionRequests.covered, c.permissionRequests.eligible], [2, 1, 2]);
  assert.deepEqual([c.permissionDenials.value, c.failedTurns.value], [1, 1]);
  assert.deepEqual([c.interventions.value, c.interventions.reason], [null, 'unsupported']);
  assert.deepEqual([x.interventions.value, x.interventions.covered, x.interventions.eligible], [1, 1, 1]);
  assert.deepEqual([x.failedTurns.value, x.failedTurns.covered], [0, 1], 'a covered session without failures is an observed 0');
  assert.deepEqual([x.permissionDenials.value, x.permissionDenials.reason], [null, 'unsupported']);
  for (const m of [c.findings, x.findings]) assert.deepEqual([m.value, m.covered, m.eligible, m.reason], [null, null, null, 'not-recorded']);
});

test('model filter: sessions and request metrics follow the model; other metrics are not attributable', async () => {
  const { db } = await fixture();
  const c = rowOf(compareRows(db, { ...ALL, model: 'claude-y' }), 'claude').metrics;
  assert.deepEqual([c.sessions.value, c.input.value, c.cost.value], [1, 4, 0.5]);
  for (const k of ['turns', 'wallTime', 'activeTime', 'toolCalls', 'toolErrors', 'failedTurns', 'permissionRequests', 'permissionDenials', 'interventions'] as const) {
    assert.deepEqual([c[k].value, c[k].reason], [null, 'not-attributable'], k);
  }
  const x = rowOf(compareRows(db, { ...ALL, model: 'gpt-y' }), 'codex').metrics;
  assert.equal(x.input.value, 60, 'a Codex request takes the model stored with its estimate');
});

test('project filter: a repository group selects its sessions only', async () => {
  const { db, s1 } = await fixture();
  db.prepare("UPDATE sessions SET repo_key = 'repo-a' WHERE id = ?").run(s1);
  const rows = compareRows(db, { ...ALL, group: { project: null, at: { repo: 'repo-a', worktree: null } } });
  assert.deepEqual(rows.map((r) => [r.agent, r.metrics.sessions.value]), [['claude', 1]]);
});

test('empty eligible population reads no-eligible, never 100%', async () => {
  const db = await monthlyStore();
  session(db, { sid: 'bare', started: D, last: D + H }); // a session with no requests, calls or turns
  const c = rowOf(compareRows(db, ALL), 'claude').metrics;
  assert.deepEqual([c.input.value, c.input.covered, c.input.eligible, c.input.reason], [null, 0, 0, 'no-eligible']);
  assert.deepEqual([c.toolErrors.value, c.toolErrors.reason], [null, 'no-eligible']);
});

// review r2: one corrupt value never fails the whole reply; nothing covered says so
test('robust: inverted session times stay uncovered (never negative); malformed coverage reads unknown; start-only after the range is out; none-covered', async () => {
  const db = await monthlyStore();
  const s = session(db, { sid: 'inv', started: D + H, last: D }); // last before start
  db.prepare("INSERT INTO usage (session_id, schema_version, source, identity, scope, model_id, uncached_input, cache_read, cache_write, output, source_ts) VALUES (?, 1, 'transcript', 'bad', 'message', 'claude-x', 1, 0, 0, 1, ?)").run(s, D);
  db.prepare("INSERT INTO cost_estimates (session_id, schema_version, source, covered_scope, amount_usd, basis, coverage) VALUES (?, 1, 'transcript', 'usage:transcript:bad', 0.25, 'token_table', 'not json')").run(s);
  call(db, s, 'n1', D, null); // a call without a result
  session(db, { sid: 'late', started: null, last: TO + DAY }); // no start, last activity after the range
  const c = rowOf(compareRows(db, ALL), 'claude').metrics;
  assert.equal(c.sessions.value, 1, 'the start-only session after the range is out');
  assert.deepEqual([c.wallTime.value, c.wallTime.covered, c.wallTime.eligible, c.wallTime.reason], [null, 0, 1, 'none-covered']);
  assert.deepEqual([c.cost.value, c.cost.covered, c.cost.eligible], [0.25, 0, 1], 'malformed coverage: priced, not known full');
  assert.deepEqual([c.toolErrors.value, c.toolErrors.covered, c.toolErrors.eligible, c.toolErrors.reason], [null, 0, 1, 'none-covered']);
});

test('month to date: Compare token sums equal the ledger for the same untrashed store', async () => {
  const db = await monthlyStore();
  seedHistory(db);
  const nov = { ...ALL, from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 11, 1) };
  const ledger = liveMonthly(db, SECRET).usage.filter((u) => u.month === '2026-11');
  for (const agent of ['claude', 'codex']) {
    const l = ledger.filter((u) => u.agent === agent), m = rowOf(compareRows(db, nov), agent).metrics;
    const sum = (k: 'uncachedInput' | 'output') => l.reduce((a, u) => a + u[k], 0);
    assert.deepEqual([m.input.value, m.output.value], [sum('uncachedInput'), sum('output')], agent);
  }
});

test('answerCompare runs in a worker on its own read-only connection; a second request while one runs is refused', { timeout: 60_000 }, async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'xcompare-')), 'xaibo.db');
  const db = await monthlyStore(file);
  const s = session(db, { sid: 'w-1', started: D, last: D + H });
  request(db, s, { identity: 'w1', ts: D, model: 'claude-x', input: 3, output: 4 });
  const req = { v: 1 as const, type: 'compare' as const, id: 7, filter: ALL };
  const [a, b] = await Promise.all([answerCompare(file, req), answerCompare(file, { ...req, id: 8 })]);
  assert.equal(a.id, 7);
  assert.equal(a.failed, undefined);
  assert.equal(a.rows[0]?.metrics.input.value, 3);
  assert.deepEqual([b.id, b.failed, b.rows], [8, true, []]);
});

// Gate B r1 c4 (XAIBO-PROD-741): a session crossing the range start with an agent-reported total and no in-range usage stays in the
// cost population (its total excluded), so coverage never reads complete without it.
test('cost: an opaque session without in-range usage is eligible and uncovered; alone it reads opaque-excluded', async () => {
  const db = await monthlyStore();
  const op = session(db, { sid: 'op-1', started: FROM - DAY, last: D });
  reportedCost(db, op, 4);
  const whole = session(db, { sid: 'op-2', started: D, last: D + H });
  request(db, whole, { identity: 'o1', ts: D + 1, model: 'claude-x', input: 1, output: 1, cost: { usd: 1, coverage: 'full', rev: 1 } });
  const c = rowOf(compareRows(db, ALL), 'claude').metrics.cost;
  assert.deepEqual([c.value, c.covered, c.eligible, c.subtotal], [1, 1, 2, true]);
  const only = await monthlyStore();
  reportedCost(only, session(only, { sid: 'op-3', started: FROM - DAY, last: D }), 4);
  const o = rowOf(compareRows(only, ALL), 'claude').metrics.cost;
  assert.deepEqual([o.value, o.reason], [null, 'opaque-excluded']);
});
