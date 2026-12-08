// XAIBO-PROD-724 (V1B-T08a; S-33, FR-47, PRD §5.11 "Categories, v1-B", EC-98; design §6.3.1, §6.16.2; .handoff design
// "Review r1"): estimated context category composition. UTF-8 bytes / 4 (~est) per evidenced text; identical text counted
// once; deferred definitions never in used context; estimates over the reported used total -> mismatch, no rescaling;
// Messages/residual only with complete non-message coverage, else Unattributed used; buffer and free space unavailable.
// Evidence: only Codex 0.160.0 session_meta base_instructions (S13 "present") with the generation-0 model unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { answerCategories, categoryInput, compose } from '../../../src/service/usage/categories.ts';
import { CATEGORY_IDS } from '../../../src/shared/ipc.ts';
import { monthlyStore, session } from '../../helpers/monthly.ts';

const t = (n: number, ch = 'a') => ch.repeat(n); // n ASCII bytes
const row = (c: ReturnType<typeof compose>, id: string) => { const r = c.rows.find((x) => x.id === id); assert.ok(r, id); return r; };

test('EC-98: rows always the 12 of design §6.3.1 in order; buffer and free space always unavailable', () => {
  const c = compose(1000, {});
  assert.deepEqual(c.rows.map((r) => r.id), [...CATEGORY_IDS]);
  assert.deepEqual(row(c, 'compactionBuffer'), { id: 'compactionBuffer', tokens: null, reason: 'buffer-not-observed' });
  assert.deepEqual(row(c, 'freeSpace'), { id: 'freeSpace', tokens: null, reason: 'buffer-unavailable' });
  assert.deepEqual(row(c, 'systemPrompt'), { id: 'systemPrompt', tokens: null, reason: 'system-incomplete' });
  assert.deepEqual(row(c, 'mcpTools'), { id: 'mcpTools', tokens: null, reason: 'tool-defs-not-observed' });
  assert.deepEqual(row(c, 'deferredMcpTools'), { id: 'deferredMcpTools', tokens: null, reason: 'deferred-incomplete' });
});

test('EC-98: UTF-8 bytes / 4 rounded up, bytes not characters', () => {
  assert.equal(row(compose(1000, { systemPrompt: { texts: [t(9)] } }), 'systemPrompt').tokens, 3);
  assert.equal(row(compose(1000, { systemPrompt: { texts: ['é'.repeat(4)] } }), 'systemPrompt').tokens, 2); // 8 bytes
});

test('EC-98: identical text counted once in design row order, whatever the evidence object order', () => {
  const d = t(400, 'q');
  const c = compose(1000, { skills: { texts: [d] }, memoryFiles: { texts: [d] } });
  assert.equal(row(c, 'memoryFiles').tokens, 100, 'Memory files (row 3) before Skills (row 4)');
  assert.equal(row(c, 'skills').tokens, 0);
});

test('EC-98: estimates equal to the used total are a valid composition with a zero remainder', () => {
  const c = compose(100, { systemPrompt: { texts: [t(400)] } });
  assert.equal(c.state, 'ok');
  assert.deepEqual(c.remainder, { kind: 'unattributed', tokens: 0, estimated: true });
});

test('EC-98: duplicated skill/instruction text counted once, in row order', () => {
  const dup = t(400, 's');
  const c = compose(1000, { systemPrompt: { texts: [dup] }, skills: { texts: [dup, t(40, 'k')] }, memoryFiles: { texts: [dup] } });
  assert.equal(row(c, 'systemPrompt').tokens, 100);
  assert.equal(row(c, 'memoryFiles').tokens, 0);
  assert.equal(row(c, 'skills').tokens, 10);
  assert.deepEqual(c.remainder, { kind: 'unattributed', tokens: 890, estimated: true });
});

test('EC-98: deferred definitions excluded from used; a deferred copy also loaded counts once (in used)', () => {
  const loaded = t(80, 'l'), deferred = t(400, 'd');
  const c = compose(1000, { systemTools: { texts: [loaded] }, deferredSystemTools: { texts: [deferred, loaded] }, deferredMcpTools: { texts: [t(40, 'm')] } });
  assert.equal(row(c, 'systemTools').tokens, 20);
  assert.equal(row(c, 'deferredSystemTools').tokens, 100);
  assert.equal(row(c, 'deferredMcpTools').tokens, 10);
  assert.deepEqual(c.remainder, { kind: 'unattributed', tokens: 980, estimated: true }, 'deferred never in known');
});

test('EC-98: estimates over the reported used total -> mismatch, no remainder, rows kept unscaled', () => {
  const c = compose(100, { systemPrompt: { texts: [t(800)] }, memoryFiles: { texts: [t(40, 'm')] } });
  assert.equal(c.state, 'mismatch');
  assert.equal(c.remainder, null);
  assert.equal(row(c, 'systemPrompt').tokens, 200);
  assert.equal(row(c, 'memoryFiles').tokens, 10);
  assert.deepEqual(row(c, 'messages'), { id: 'messages', tokens: null, reason: 'incompatible-total' });
});

test('EC-98: Messages/residual only when every non-message used row is complete (empty counts as complete)', () => {
  const all = { systemPrompt: { texts: [t(400)] }, memoryFiles: { texts: [] }, skills: { texts: [] }, mcpInstructions: { texts: [] },
    systemTools: { texts: [t(40, 'x')] }, mcpTools: { texts: [] }, customAgents: { texts: [] } };
  const c = compose(1000, all);
  assert.equal(c.state, 'ok');
  assert.deepEqual(c.remainder, { kind: 'residual', tokens: 890, estimated: true });
  assert.deepEqual(row(c, 'messages'), { id: 'messages', tokens: 890, reason: null });
  const empty = Object.fromEntries(Object.keys(all).map((k) => [k, { texts: [] }]));
  assert.deepEqual(compose(500, empty).remainder, { kind: 'residual', tokens: 500, estimated: true }, 'a residual is always ~est');
  const { skills: _s, ...missing } = all;
  const u = compose(1000, missing);
  assert.deepEqual(u.remainder, { kind: 'unattributed', tokens: 890, estimated: true });
  assert.deepEqual(row(u, 'messages'), { id: 'messages', tokens: null, reason: null }, 'row 1 is the Unattributed remainder');
  assert.deepEqual(row(u, 'skills'), { id: 'skills', tokens: null, reason: 'skills-incomplete' });
});

test('EC-98: nothing known -> Unattributed used is the exact reported total; no total -> no remainder', () => {
  assert.deepEqual(compose(1234, {}).remainder, { kind: 'unattributed', tokens: 1234, estimated: false });
  const n = compose(null, { systemPrompt: { texts: [t(40)] } });
  assert.equal(n.state, 'no-total');
  assert.equal(n.remainder, null);
  assert.equal(row(n, 'systemPrompt').tokens, 10, 'eligible rows kept without a total');
  assert.deepEqual(row(compose(null, {}, 'unknown-generation'), 'messages'), { id: 'messages', tokens: null, reason: 'unknown-generation' });
});

let seq = 0;
function sessionEvent(db: DatabaseSync, sid: number, raw: string, status = 'current') {
  seq++;
  db.prepare(`INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind, source_seq, received_ts, raw, revision_status)
    VALUES (?, 1, 'rollout', 'confirmed', ?, 'session', ?, 1, ?, ?)`).run(sid, `s${seq}`, seq, raw, status);
}
function turnModel(db: DatabaseSync, sid: number, model: string | null) {
  seq++;
  db.prepare("INSERT INTO turns (session_id, schema_version, source, native_turn_id, started_at, model_id) VALUES (?, 1, 'rollout', ?, 1, ?)").run(sid, `t${seq}`, model);
}
function snapshot(db: DatabaseSync, sid: number, generation: number, model: string | null, used: number | null, source = 'rollout') {
  db.prepare(`INSERT INTO context_snapshots (session_id, schema_version, source, generation, model_id, used_tokens, window_tokens, window_basis, percentage, source_locator, as_of, observed_at)
    VALUES (?, 1, ?, ?, ?, ?, 200000, 'reported', NULL, 'x', 1, 1)`).run(sid, source, generation, model, used);
}
const meta = (version: string, text?: unknown) => JSON.stringify({ type: 'session_meta', payload: { id: 'n', cli_version: version, ...(text === undefined ? {} : { base_instructions: { text } }) } });

async function codex(opts: { version?: string; text?: unknown; events?: number; turns?: (string | null)[]; gens?: number; used?: number | null; source?: string } = {}) {
  const db = await monthlyStore();
  const sid = session(db, { profile: 'p2', sid: `cx${++seq}` });
  for (let i = 0; i < (opts.events ?? 1); i++) sessionEvent(db, sid, meta(opts.version ?? '0.160.0', 'text' in opts ? opts.text : t(4000)));
  for (const m of opts.turns ?? ['gpt-y']) turnModel(db, sid, m);
  const gens = opts.gens ?? 1;
  for (let g = 0; g < gens; g++) snapshot(db, sid, g, null, g === gens - 1 ? (opts.used === undefined ? 10_000 : opts.used) : 5, g === gens - 1 ? opts.source ?? 'rollout' : 'rollout');
  return { db, sid };
}

test('Codex 0.160.0: session_meta base_instructions -> System prompt ~est against the latest generation total', async () => {
  const { db, sid } = await codex();
  const i = categoryInput(db, sid);
  assert.equal(i.generation, 0);
  assert.equal(i.used, 10_000);
  const c = compose(i.used, i.evidence, i.totalGap);
  assert.equal(row(c, 'systemPrompt').tokens, 1000);
  assert.deepEqual(c.remainder, { kind: 'unattributed', tokens: 9000, estimated: true });
  assert.equal(row(c, 'skills').reason, 'skills-incomplete', 'host_skills stays unavailable (partial, overlap unverified)');
});

test('Codex: one model across turns and generations keeps the text; a switched or unknown model, another version, missing text -> gap', async () => {
  const same = await codex({ turns: ['gpt-y', 'gpt-y', null], gens: 3 });
  assert.deepEqual(categoryInput(same.db, same.sid).evidence.systemPrompt, { texts: [t(4000)] });
  const gap = async (o: Parameters<typeof codex>[0], reason: string) => {
    const x = await codex(o);
    assert.deepEqual(categoryInput(x.db, x.sid).evidence.systemPrompt, { gap: reason }, JSON.stringify(o));
  };
  await gap({ turns: ['gpt-y', 'gpt-z'] }, 'system-incomplete');
  await gap({ turns: [] }, 'system-incomplete');
  await gap({ turns: [null] }, 'system-incomplete');
  await gap({ version: '0.161.0' }, 'version-untested');
  await gap({ text: undefined }, 'system-incomplete');
  await gap({ text: '' }, 'system-incomplete');
  await gap({ text: 42 }, 'system-incomplete');
  await gap({ events: 0 }, 'system-incomplete');
  await gap({ events: 2 }, 'system-incomplete');
});

// XAIBO-PROD-750 (V1B-CL, T08a low): the worker reads a session_meta raw only up to 8 MiB; a larger one is a gap, never parsed
test('Codex: a session_meta raw over 8 MiB is a gap', async () => {
  const x = await codex({ text: t(8 * 1024 * 1024) });
  assert.deepEqual(categoryInput(x.db, x.sid).evidence.systemPrompt, { gap: 'system-incomplete' });
});

test('Codex: a superseded session event is not counted; unparsable raw is a gap', async () => {
  const { db, sid } = await codex();
  sessionEvent(db, sid, meta('0.160.0', t(8)), 'superseded');
  assert.deepEqual(categoryInput(db, sid).evidence.systemPrompt, { texts: [t(4000)] });
  const b = await codex({ events: 0 });
  sessionEvent(b.db, b.sid, '{not json');
  assert.deepEqual(categoryInput(b.db, b.sid).evidence.systemPrompt, { gap: 'system-incomplete' });
});

test('compaction: no current composition; no snapshot or a session being purged: unknown generation', async () => {
  const c = await codex({ gens: 2, used: 3000, source: 'compaction' });
  const i = categoryInput(c.db, c.sid);
  assert.deepEqual({ generation: i.generation, used: i.used, evidence: i.evidence }, { generation: 1, used: null, evidence: {} });
  assert.equal(compose(i.used, i.evidence, i.totalGap).state, 'no-total');
  const p = await codex();
  p.db.prepare("INSERT INTO suppressions (agent, profile_id, native_session_id, reason, at, purge_phase) SELECT agent, profile_id, native_session_id, 'manual', 1, 'rows' FROM sessions WHERE id = ?").run(p.sid);
  assert.deepEqual(categoryInput(p.db, p.sid), { generation: null, used: null, evidence: {}, totalGap: 'unknown-generation' });
  const n = await codex({ gens: 0 });
  const j = categoryInput(n.db, n.sid);
  assert.deepEqual({ generation: j.generation, used: j.used, totalGap: j.totalGap }, { generation: null, used: null, totalGap: 'unknown-generation' });
});

test('Claude: every row unavailable with its own reason (partial S13 evidence is not used)', async () => {
  const db = await monthlyStore();
  const sid = session(db, { sid: 'cl-1' });
  snapshot(db, sid, 0, 'claude-x', 40_000, 'statusline');
  db.prepare(`INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind, source_seq, received_ts, raw)
    VALUES (?, 1, 'transcript', 'confirmed', 'shape', 'api-request-shape', 1, 1, ?)`).run(sid, JSON.stringify({ type: 'api-request-shape', shape: { system: [{ text: t(4000) }] } }));
  const i = categoryInput(db, sid);
  const c = compose(i.used, i.evidence, i.totalGap);
  assert.deepEqual(c.rows.filter((r) => r.id !== 'messages').map((r) => [r.id, r.tokens, r.reason]), [
    ['systemPrompt', null, 'system-incomplete'], ['memoryFiles', null, 'memory-incomplete'], ['skills', null, 'skills-incomplete'],
    ['mcpInstructions', null, 'instructions-not-observed'], ['systemTools', null, 'system-defs-incomplete'], ['mcpTools', null, 'tool-defs-not-observed'],
    ['customAgents', null, 'agents-incomplete'], ['compactionBuffer', null, 'buffer-not-observed'], ['freeSpace', null, 'buffer-unavailable'],
    ['deferredMcpTools', null, 'deferred-incomplete'], ['deferredSystemTools', null, 'deferred-incomplete'],
  ]);
  assert.deepEqual(c.remainder, { kind: 'unattributed', tokens: 40_000, estimated: false });
});

test('answerCategories: worker reply with numbers and enums only; a second request while busy and a store failure answer failed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xcat-'));
  const file = join(dir, 'xaibo.db');
  const db = await monthlyStore(file);
  const sid = session(db, { profile: 'p2', sid: 'cx-w' });
  sessionEvent(db, sid, meta('0.160.0', t(4000)));
  turnModel(db, sid, 'gpt-y');
  snapshot(db, sid, 0, null, 10_000);
  const [a, b] = await Promise.all([answerCategories(file, { v: 1, type: 'categories', id: 1, session: sid }), answerCategories(file, { v: 1, type: 'categories', id: 2, session: sid })]);
  assert.equal(a.failed, undefined);
  assert.deepEqual({ generation: a.generation, used: a.used, state: a.state, remainder: a.remainder }, { generation: 0, used: 10_000, state: 'ok', remainder: { kind: 'unattributed', tokens: 9000, estimated: true } });
  assert.equal(a.rows.length, 12);
  assert.ok(!JSON.stringify(a).includes('aaaa'), 'no text crosses IPC');
  assert.deepEqual({ failed: b.failed, rows: b.rows }, { failed: true, rows: [] }, 'one job at a time');
  const bad = await answerCategories(join(dir, 'missing', 'x.db'), { v: 1, type: 'categories', id: 3, session: sid });
  assert.deepEqual({ failed: bad.failed, rows: bad.rows, id: bad.id, session: bad.session }, { failed: true, rows: [], id: 3, session: sid });
});
