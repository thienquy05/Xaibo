// XAIBO-PROD-733 (V1B-T05a; EC-89, D-B-08, PRD §5.5, design .handoff/v1b-t05-design.md r1): the OTLP ingest into the private store.
// EC-89: a payload without a verified session id is stored uncorrelated and changes no session, event, usage, tool-call, turn or
// status row; a Claude session.id joins its session only at read time; the binding is the registration's, never service.name;
// a duplicate payload stores nothing new; identity values never reach the database file or its WAL; a suppressed session's records
// are refused with the report-intake rule and a purge deletes them; pruneOtel removes old uncorrelated or orphaned records only;
// the per-registration day budget drops records past it; every payload, even one storing nothing, updates the receipt.
process.env.TZ = 'UTC';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeAdapter } from '../../../src/service/adapters/claude/index.ts';
import * as otel from '../../../src/service/adapters/generic/otel.ts';
import { ingestOtlp, OTEL_MAX_RECORDS, pruneOtel, readReceipt } from '../../../src/service/adapters/generic/otel.ts';
import { purgeSession } from '../../../src/service/history/purge.ts';
import { runRetention } from '../../../src/service/retention/job.ts';
import { setRetention } from '../../../src/service/retention/policy.ts';
import type { Registration } from '../../../src/service/receivers/registrations.ts';
import { claudeProfile, count } from '../../helpers/claude-profile.ts';
import { SECRET } from '../../helpers/monthly.ts';

const FX = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic', 'otel');
const load = (rel: string): unknown => JSON.parse(readFileSync(join(FX, rel), 'utf8'));
const S = '00000000-0000-4000-8000-000000001000'; // the usage-basic fixture session
const reg = (agent = 'claude', id = 'reg-otel-1', profile = 'p1'): Registration => ({ id, agent, profile_key: profile, token_sha256: '0'.repeat(64), created_at: 0, channel: 'otlp' });
const ROWS = ['sessions', 'events', 'usage', 'tool_calls', 'turns', 'status_evidence', 'context_snapshots'];

async function setup(o: { dayBytes?: number } = {}) {
  const p = await claudeProfile(['usage-basic']);
  await new ClaudeAdapter({ db: p.db, writer: p.writer, profileId: 'p1', root: p.root, intervalMs: 60_000 }).backfill();
  const ingest = { ingest: (r: Registration, s: 'logs' | 'metrics' | 'traces', b: unknown, t: number) => ingestOtlp(p.writer, r, s, b, t, o.dayBytes) };
  const rows = () => Object.fromEntries(ROWS.map((t) => [t, count(p.db, `SELECT count(*) FROM ${t}`)]));
  const sid = (p.db.prepare('SELECT id FROM sessions WHERE native_session_id = ?').get(S) as { id: number }).id;
  return { ...p, ingest, rows, sid, dataDir: join(p.tmp, 'data') };
}

test('EC-89: records without a verified session id are stored uncorrelated; no session row changes; status untouched', async () => {
  const h = await setup();
  const before = h.rows();
  const now = Date.now();
  const r1 = h.ingest.ingest(reg('codex', 'reg-codex', 'p1'), 'metrics', load('codex-0.160.0/metrics.json'), now);
  const r2 = h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'traces', load('generic/traces.json'), now);
  assert.deepEqual([r1.stored, r2.stored], [1, 1]);
  assert.equal(count(h.db, 'SELECT count(*) FROM otel_records WHERE native_session_id IS NULL'), 2, 'stored with the uncorrelated flag');
  assert.deepEqual(h.rows(), before, 'no session, event, usage, tool-call, turn, status or context row changed');
});

test('a Claude session.id joins its session at read time only; service.name never changes the binding', async () => {
  const h = await setup();
  const before = h.rows();
  const r = h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), Date.now());
  assert.equal(r.stored, 3);
  assert.deepEqual(h.rows(), before);
  const joined = count(h.db, `SELECT count(*) FROM otel_records o JOIN sessions s ON s.agent = o.agent AND s.profile_id = o.profile_key
    AND s.native_session_id = o.native_session_id WHERE s.id = ?`, h.sid);
  assert.equal(joined, 3);
  h.ingest.ingest(reg('claude', 'reg-otel-2'), 'traces', load('generic/traces.json'), Date.now()); // claude traces: dropped
  h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'traces', load('generic/traces.json'), Date.now()); // service.name says codex
  assert.deepEqual(h.db.prepare("SELECT DISTINCT agent, profile_key FROM otel_records WHERE registration_id = 'reg-acme'").all().map((x) => ({ ...x })), [{ agent: 'acme-agent', profile_key: 'acme-1' }]);
  assert.equal(count(h.db, "SELECT count(*) FROM otel_records WHERE agent = 'codex'"), 0);
});

test('a duplicate payload stores nothing new; the receipt keeps the first time and moves the last', async () => {
  const h = await setup();
  const t1 = Date.now() - 5_000, t2 = Date.now();
  h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), t1);
  const again = h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), t2);
  assert.equal(again.stored, 0);
  assert.equal(count(h.db, 'SELECT count(*) FROM otel_records'), 3);
  const r = h.db.prepare("SELECT first_ts, last_ts, agent, profile_key FROM otel_receipts WHERE registration_id = 'reg-otel-1'").get() as Record<string, unknown>;
  assert.deepEqual({ ...r }, { first_ts: t1, last_ts: t2, agent: 'claude', profile_key: 'p1' });
  const empty = h.ingest.ingest(reg('codex', 'reg-codex'), 'logs', { resourceLogs: [] }, t2);
  assert.equal(empty.stored, 0);
  assert.equal(count(h.db, "SELECT count(*) FROM otel_receipts WHERE registration_id = 'reg-codex'"), 1, 'an empty payload is still a receipt');
});

test('identity values never reach the database file or its WAL (F1)', async () => {
  const h = await setup();
  for (const [agent, signal, rel] of [['claude', 'logs', 'claude-2.1.337/logs.json'], ['claude', 'metrics', 'claude-2.1.337/metrics.json'], ['codex', 'logs', 'codex-0.160.0/logs.json'],
    ['codex', 'metrics', 'codex-0.160.0/metrics.json'], ['acme-agent', 'logs', 'generic/logs.json'], ['acme-agent', 'traces', 'generic/traces.json']] as const) {
    h.ingest.ingest(reg(agent, 'reg-' + agent), signal, load(rel), Date.now());
  }
  assert.ok(count(h.db, 'SELECT count(*) FROM otel_records') >= 10);
  const file = join(h.dataDir, 'xaibo.db');
  for (const f of [file, file + '-wal']) {
    let bytes: Buffer;
    try { bytes = readFileSync(f); } catch { continue; }
    assert.equal(bytes.includes('IDENTITY-CANARY'), false, f);
  }
  h.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  assert.equal(readFileSync(file).includes('IDENTITY-CANARY'), false, 'after checkpoint');
  assert.equal(readFileSync(file).includes('fixture prompt text'), true, 'P1: received Codex content is kept privately');
});

test('FR-11: a purge deletes the session\'s records; afterwards records timed before the purge, or with no time, are refused (F2)', async () => {
  const h = await setup();
  h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), Date.now());
  const at = Date.now();
  await purgeSession(h.writer, h.sid, { dataDir: h.dataDir, backupDir: join(h.dataDir, 'backups'), secret: SECRET, now: at, reason: 'manual' });
  assert.equal(count(h.db, 'SELECT count(*) FROM otel_records WHERE native_session_id = ?', S), 0, 'purged with the session');
  const late = h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), Date.now());
  assert.equal(late.stored, 0, 'records timed before the purge are refused');
  const untimed = { resourceLogs: [{ scopeLogs: [{ logRecords: [{ body: { stringValue: 'claude_code.user_prompt' }, attributes: [{ key: 'session.id', value: { stringValue: S } }, { key: 'event.name', value: { stringValue: 'user_prompt' } }] }] }] }] };
  assert.equal(h.ingest.ingest(reg(), 'logs', untimed, Date.now()).stored, 0, 'no readable time: refused');
  const other = h.ingest.ingest(reg('codex', 'reg-codex'), 'metrics', load('codex-0.160.0/metrics.json'), Date.now());
  assert.equal(other.stored, 1, 'other sessions and uncorrelated records are unaffected');
});

test('pruneOtel removes old uncorrelated or orphaned records, never a record of a live session or a recent one', async () => {
  const h = await setup();
  const old = Date.now() - 90 * 86_400_000;
  h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), old); // correlated with a live session: kept
  h.ingest.ingest(reg('codex', 'reg-codex'), 'metrics', load('codex-0.160.0/metrics.json'), old); // uncorrelated: pruned
  h.ingest.ingest(reg('codex', 'reg-codex'), 'logs', load('codex-0.160.0/logs.json'), old); // codex conversation with no session: orphan, pruned
  h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'traces', load('generic/traces.json'), Date.now()); // recent: kept
  const gone = pruneOtel(h.writer, Date.now() - 30 * 86_400_000);
  assert.deepEqual(gone, { deleted: 5, next: null });
  assert.deepEqual(h.db.prepare('SELECT registration_id AS r, count(*) AS n FROM otel_records GROUP BY 1 ORDER BY 1').all().map((x) => ({ ...x })),
    [{ r: 'reg-acme', n: 1 }, { r: 'reg-otel-1', n: 3 }]);
});

test('F4: past the registration\'s day budget records are dropped until the next local day', async () => {
  const h = await setup({ dayBytes: 600 });
  const day1 = Date.UTC(2026, 11, 1, 10);
  const a = h.ingest.ingest(reg('codex', 'reg-codex'), 'logs', load('codex-0.160.0/logs.json'), day1);
  assert.ok(a.stored >= 1 && a.stored < 4, `some stored, then the budget stops it (${a.stored})`);
  assert.ok(a.dropped > 3);
  const b = h.ingest.ingest(reg('codex', 'reg-codex'), 'metrics', load('codex-0.160.0/metrics.json'), day1 + 60_000);
  assert.equal(b.stored, 0, 'same day: over budget');
  const c = h.ingest.ingest(reg('codex', 'reg-codex'), 'metrics', load('codex-0.160.0/metrics.json'), day1 + 86_400_000);
  assert.equal(c.stored, 1, 'next day: a fresh budget');
  assert.equal(h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'traces', load('generic/traces.json'), day1).stored, 1, 'budgets are per registration');
});

const claudeAt = (ts: number) => ({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: String(BigInt(ts) * 1000000n), body: { stringValue: 'claude_code.user_prompt' },
  attributes: [{ key: 'session.id', value: { stringValue: S } }, { key: 'event.name', value: { stringValue: 'user_prompt' } }, { key: 'n', value: { intValue: ts } }] }] }] }] });

test('diff review L7: after a retention purge a record timed after it is accepted; a future time is judged by the receive time', async () => {
  const h = await setup();
  const at = Date.now() - 60_000;
  await purgeSession(h.writer, h.sid, { dataDir: h.dataDir, backupDir: join(h.dataDir, 'backups'), secret: SECRET, now: at, reason: 'retention' });
  assert.equal(h.ingest.ingest(reg(), 'logs', claudeAt(at - 1000), Date.now()).stored, 0, 'timed before the purge: refused');
  assert.equal(h.ingest.ingest(reg(), 'logs', claudeAt(at - 1000 + 60_000 * 30), at - 1000).stored, 0, 'a time ahead of a receive time before the purge: refused');
  assert.equal(h.ingest.ingest(reg(), 'logs', claudeAt(at + 1000), Date.now()).stored, 1, 'timed after the purge: new activity, accepted');
});

test('F4: one payload stores at most OTEL_MAX_RECORDS rows', async () => {
  const h = await setup();
  const rec = (i: number) => ({ body: { stringValue: 'fixture.event' }, attributes: [{ key: 'i', value: { intValue: i } }] });
  const r = h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'logs', { resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: OTEL_MAX_RECORDS + 10 }, (_, i) => rec(i)) }] }] }, Date.now());
  assert.deepEqual(r, { stored: OTEL_MAX_RECORDS, dropped: 10 });
  assert.equal(count(h.db, 'SELECT count(*) FROM otel_records'), OTEL_MAX_RECORDS);
});

test('runRetention prunes old uncorrelated telemetry by the history retention age and keeps recent records', async () => {
  const h = await setup();
  setRetention(h.db, { days: 30 });
  h.ingest.ingest(reg('codex', 'reg-codex'), 'metrics', load('codex-0.160.0/metrics.json'), Date.now() - 90 * 86_400_000);
  h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'traces', load('generic/traces.json'), Date.now());
  await runRetention(h.writer, h.db, { dataDir: h.dataDir, backupDir: join(h.dataDir, 'backups'), secret: SECRET, now: Date.now(), active: () => false });
  assert.deepEqual(h.db.prepare('SELECT registration_id AS r FROM otel_records').all().map((x) => ({ ...x })), [{ r: 'reg-acme' }]);
});

test('XAIBO-PROD-735 (V1B-T05c): readReceipt gives first and last receipt and correlation from stored log records only', async () => {
  const h = await setup();
  assert.equal(readReceipt(h.db, 'reg-otel-1'), null);
  const t1 = Date.now() - 1_000, t2 = Date.now();
  h.ingest.ingest(reg('codex', 'reg-codex'), 'metrics', load('codex-0.160.0/metrics.json'), t1);
  assert.deepEqual(readReceipt(h.db, 'reg-codex'), { firstAt: t1, lastAt: t1, correlation: null, dropped: 0 }, 'metrics only: no claim (diff review M1)');
  h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), t1);
  h.ingest.ingest(reg(), 'metrics', load('codex-0.160.0/metrics.json'), t2); // metrics never count
  assert.deepEqual(readReceipt(h.db, 'reg-otel-1'), { firstAt: t1, lastAt: t2, correlation: 'native', dropped: 0 });
  h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'logs', load('generic/logs.json'), t2);
  assert.deepEqual(readReceipt(h.db, 'reg-acme'), { firstAt: t2, lastAt: t2, correlation: 'missing', dropped: 0 });
});

// Gate B r1 a2 (XAIBO-PROD-741): limit drops (day budget, record and payload caps) are counted in the receipt; a suppression marker's
// refusal is intended filtering, never a drop.
test('readReceipt counts day-budget drops; records a suppression marker refuses are not drops', async () => {
  const h = await setup({ dayBytes: 1 });
  const r = h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'logs', load('generic/logs.json'), Date.now());
  assert.equal(r.stored, 0, 'the budget takes nothing');
  assert.ok((readReceipt(h.db, 'reg-acme') as { dropped?: number } | null)?.dropped! > 0, 'the receipt says records were dropped');
  const g = await setup();
  await purgeSession(g.writer, g.sid, { dataDir: g.dataDir, backupDir: join(g.dataDir, 'backups'), secret: SECRET, now: Date.now(), reason: 'manual' });
  assert.equal(g.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), Date.now()).stored, 0, 'refused by the marker');
  assert.equal((readReceipt(g.db, 'reg-otel-1') as { dropped?: number } | null)?.dropped, 0, 'a marker refusal is not a drop');
});

// Gate B r1 a3 (XAIBO-PROD-741): each OTel prune batch rereads the retention setting; Never set during the run stops pruning.
test('runRetention stops pruning telemetry once retention changes to Never mid-run', async () => {
  const h = await setup();
  setRetention(h.db, { days: 30 });
  const rec = (i: number) => ({ body: { stringValue: 'fixture.event' }, attributes: [{ key: 'i', value: { intValue: i } }] });
  const n = 1_200; // more than one 500-record batch
  h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'logs', { resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: n }, (_, i) => rec(i)) }] }] }, Date.now() - 90 * 86_400_000);
  assert.equal(count(h.db, 'SELECT count(*) FROM otel_records'), n);
  let first = true;
  const log = (event: string) => { if (event === 'otel_pruned' && first) { first = false; setRetention(h.db, 'never'); } };
  await runRetention(h.writer, h.db, { dataDir: h.dataDir, backupDir: join(h.dataDir, 'backups'), secret: SECRET, now: Date.now(), active: () => false, log });
  assert.equal(first, false, 'one batch was pruned before the change');
  assert.ok(count(h.db, 'SELECT count(*) FROM otel_records') >= n - 500, 'no batch after the change to Never');
});

// Gate B r2 (GB-2, XAIBO-PROD-742): a payload lost after admission (the receiver's queue-full 503, or onPayload throwing after the 200)
// is a drop of that registration: recordOtlpLoss adds it to the receipt's dropped count, so the Telemetry row says content is incomplete.
type RecordLoss = (writer: unknown, reg: Registration, signal: 'logs' | 'metrics' | 'traces', body: unknown, receivedTs: number) => unknown;
test('recordOtlpLoss: a payload lost after admission increases that registration\'s receipt dropped count, no other', async () => {
  const recordOtlpLoss = (otel as unknown as { recordOtlpLoss?: RecordLoss }).recordOtlpLoss;
  assert.equal(typeof recordOtlpLoss, 'function', 'otel.ts exports recordOtlpLoss');
  const h = await setup();
  const t = Date.now() - 1_000;
  h.ingest.ingest(reg(), 'logs', load('claude-2.1.337/logs.json'), t);
  h.ingest.ingest(reg('acme-agent', 'reg-acme', 'acme-1'), 'logs', load('generic/logs.json'), t);
  assert.equal(readReceipt(h.db, 'reg-otel-1')?.dropped, 0);
  recordOtlpLoss!(h.writer, reg(), 'logs', load('claude-2.1.337/logs.json'), t + 500);
  assert.ok((readReceipt(h.db, 'reg-otel-1')?.dropped ?? 0) > 0, 'the lost payload is counted as dropped');
  assert.equal(readReceipt(h.db, 'reg-acme')?.dropped, 0, 'another registration is unaffected');
  assert.equal(count(h.db, 'SELECT count(*) FROM otel_records'), 4, 'nothing stored for the lost payload');
});

// Gate B r2 (GB-2, XAIBO-PROD-742): the boot wiring: the receiver's onLoss reaches recordOtlpLoss (a source check; a runtime queue-full
// at boot cannot be produced deterministically).
test('boot passes the receiver an onLoss that records the loss in the receipt', () => {
  const src = readFileSync(join(import.meta.dirname, '..', '..', '..', 'src', 'service', 'boot.ts'), 'utf8');
  const call = src.slice(src.indexOf('createOtlp({'), src.indexOf('createOtlp({') + 800);
  assert.ok(/onLoss\b[\s\S]{0,200}recordOtlpLoss\(/.test(call), 'boot.ts createOtlp({ ... }) passes an onLoss that calls recordOtlpLoss');
});
