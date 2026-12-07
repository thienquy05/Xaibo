// XAIBO-PROD-733 (V1B-T05a; EC-89, S-19, D-B-08, PRD §5.5, setup record "Content" and "Correlation and precedence"; design
// .handoff/v1b-t05-design.md r1 with design review r1): authenticated OTLP/HTTP JSON payloads into the private store. mapOtlp is
// pure: it walks resource/scope/record (logs, metric data points, spans), copies only names, times, attributes, log bodies and point
// values (never span events, links, exemplars or trace ids), removes identity attributes at every depth (user.*, enduser.*,
// organization.*, host.name/id/ip/mac, process.owner; D-B-08 choice 2) and URL userinfo, and keeps the rest, content included (P1).
// Correlation ids are Claude session.id and Codex conversation.id only (S8 2.6); generic gen_ai.conversation.id stays an attribute
// (no producer qualified, owner point O3). Noise Codex logs/metrics and Claude/Codex traces (not configured) are dropped and counted.
// createOtelIngest stores the records in one writer transaction per payload: identity is the registration's (never service.name or
// any payload field), nothing is written to sessions, events, usage, tool calls, turns or status evidence (OTel never drives status;
// correlation is a read-time join on the native id, never by time), a suppressed session's record is refused with the report-intake
// rule, and every payload updates the registration's receipt (first/last, the first-data row). Bounds (diff review M2): OTEL_MAX_RECORDS
// and OTEL_PAYLOAD_BYTES of record JSON per payload (checked before hashing, so one transaction stays small), OTEL_RECORD_BYTES per
// record, OTEL_DAY_BYTES per registration per local day (past it the day is spent). Usage stays raw (owner point O1).
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isObj } from '../../../shared/ipc.ts';
import { MARKER, refuses, type Marker } from '../../history/suppression.ts';
import type { OtlpSignal } from '../../receivers/otlp.ts';
import type { Registration } from '../../receivers/registrations.ts';
import type { Writer } from '../../store/writer.ts';

export const OTEL_MAX_RECORDS = 2_000, OTEL_RECORD_BYTES = 64 << 10, OTEL_PAYLOAD_BYTES = 4 << 20;
/** ponytail: a fixed budget per registration and local day; make it a setting if a real producer needs more. */
export const OTEL_DAY_BYTES = 64 << 20;
const MAX_DEPTH = 4, MAX_ATTRS = 256, MAX_NAME = 256, MIN_TS = Date.UTC(2000, 0, 1), DAY_MS = 86_400_000;

type Json = string | number | boolean | Json[] | { [k: string]: Json };
type Obj = Record<string, unknown>;
/** json: `data` as stored (stringified once). */
export interface OtelRecord { signal: OtlpSignal; name: string; nativeSession: string | null; dedup: string; sourceTs: number | null; data: { [k: string]: Json }; json: string }

const ENVELOPE: Record<OtlpSignal, [string, string, string]> = { logs: ['resourceLogs', 'scopeLogs', 'logRecords'], metrics: ['resourceMetrics', 'scopeMetrics', 'metrics'], traces: ['resourceSpans', 'scopeSpans', 'spans'] };
const IDENTITY = new Set(['user.email', 'user.account_uuid', 'user.account_id', 'user.id', 'organization.id', 'host.name', 'host.id', 'host.ip', 'host.mac', 'process.owner']);
const identity = (k: string) => IDENTITY.has(k) || k.startsWith('user.') || k.startsWith('enduser.') || k.startsWith('organization.');
const okKey = (k: unknown): k is string => typeof k === 'string' && k.length > 0 && k.length <= MAX_NAME && k !== '__proto__' && k !== 'constructor' && k !== 'prototype' && !identity(k);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
// diff review L5: userinfo runs to the last @ before the host (WHATWG URL)
const CREDENTIALS = /^([a-z][a-z0-9+.-]*:\/\/)[^/?#\s]*@/i;
/** A non-negative or negative decimal integer (OTLP JSON sends 64-bit integers as strings): a number when safe, else the string. */
const int = (v: unknown): number | string | undefined => {
  if (typeof v === 'number') return Number.isSafeInteger(v) ? v : undefined;
  if (typeof v !== 'string' || !/^-?\d{1,20}$/.test(v)) return undefined;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : v;
};
/** A finite number; string doubles ("1.5", "NaN") are dropped (diff review nit: not seen from the S8 producers). */
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof int(v) === 'number' ? (int(v) as number) : undefined);

/** An OTLP AnyValue as JSON; undefined when unsupported or deeper than MAX_DEPTH (dropped). */
function value(v: unknown, depth: number): Json | undefined {
  if (!isObj(v)) return undefined;
  if (typeof v['stringValue'] === 'string') return v['stringValue'].replace(CREDENTIALS, '$1');
  if (typeof v['boolValue'] === 'boolean') return v['boolValue'];
  if ('intValue' in v) return int(v['intValue']);
  if ('doubleValue' in v) return num(v['doubleValue']);
  if (typeof v['bytesValue'] === 'string') return v['bytesValue'];
  if (depth >= MAX_DEPTH) return undefined;
  if (isObj(v['arrayValue'])) return list(v['arrayValue']['values']).slice(0, MAX_ATTRS).flatMap((x) => { const y = value(x, depth + 1); return y === undefined ? [] : [y]; });
  if (isObj(v['kvlistValue'])) return kv(v['kvlistValue']['values'], depth + 1);
  return undefined;
}
/** Key-value pairs into `into` (a later key wins); identity, prototype, empty or over-long keys are dropped; at most MAX_ATTRS per
 *  layer, so resource attributes never crowd out a record's own keys (diff review L6). */
function kv(xs: unknown, depth: number, into: { [k: string]: Json } = {}): { [k: string]: Json } {
  let n = 0;
  for (const a of list(xs)) {
    if (n >= MAX_ATTRS) break;
    if (!okKey(a['key'])) continue;
    const x = value(a['value'], depth);
    if (x !== undefined) { into[a['key']] = x; n++; }
  }
  return into;
}
function time(v: unknown, now: number): number | null {
  const n = typeof v === 'string' && /^\d{1,20}$/.test(v) ? Number(BigInt(v) / 1_000_000n) : typeof v === 'number' && Number.isFinite(v) ? Math.floor(v / 1e6) : null;
  return n !== null && n >= MIN_TS && n <= now + DAY_MS ? n : null;
}

const NAME = /^[A-Za-z][A-Za-z0-9_.-]{0,255}$/;
const CLAUDE_METRICS = new Set(['claude_code.token.usage', 'claude_code.cost.usage', 'claude_code.session.count', 'claude_code.active_time.total']);
const CODEX_LOGS = new Set(['codex.api_request', 'codex.user_prompt', 'codex.tool_decision', 'codex.tool_result', 'codex.conversation_starts', 'codex.turn_ttft']);
const CODEX_METRICS = new Set(['codex.turn.token_usage']);
const GENERIC_METRICS = new Set(['gen_ai.client.token.usage', 'gen_ai.client.operation.duration']);
// XAIBO-PROD-742 (GB-2 3): the log events Claude Code documents; a Claude log with neither one of these nor a session.id is noise
// XAIBO-PROD-743 (GB-3 N1): every S8-verified Claude event name is known (kept without a session.id, never noise)
const CLAUDE_LOGS = new Set(['claude_code.user_prompt', 'claude_code.tool_result', 'claude_code.api_request', 'claude_code.api_error', 'claude_code.tool_decision',
  'claude_code.assistant_response', 'claude_code.mcp_server_connection', 'claude_code.plugin_loaded', 'claude_code.managed_settings_resolved']);
const SESSION_KEY: Record<string, string> = { claude: 'session.id', codex: 'conversation.id' };
const sessionOf = (agent: string, attrs: { [k: string]: Json }) => {
  const key = SESSION_KEY[agent], s = key ? attrs[key] : undefined;
  return typeof s === 'string' && s.length > 0 && s.length <= MAX_NAME ? s : null;
};
function keep(agent: string, signal: OtlpSignal, name: string, attrs: { [k: string]: Json }): boolean {
  if (agent === 'claude') return (signal === 'logs' && (CLAUDE_LOGS.has(name) || sessionOf(agent, attrs) !== null)) || (signal === 'metrics' && CLAUDE_METRICS.has(name));
  if (agent === 'codex') {
    if (signal === 'metrics') return CODEX_METRICS.has(name);
    return signal === 'logs' && (CODEX_LOGS.has(name) || (name === 'codex.sse_event' && Object.keys(attrs).some((k) => k.endsWith('_token_count'))));
  }
  return signal !== 'metrics' || GENERIC_METRICS.has(name);
}
const logName = (agent: string, r: Obj, attrs: { [k: string]: Json }) => {
  const body = isObj(r['body']) ? r['body']['stringValue'] : undefined;
  const raw = [r['eventName'], attrs['event.name'], body].find((x): x is string => typeof x === 'string' && NAME.test(x));
  if (!raw) return 'log';
  const name = agent === 'claude' && !raw.startsWith('claude_code.') ? 'claude_code.' + raw : raw;
  return name.length <= MAX_NAME ? name : 'log'; // diff review M1: the prefix never breaks the name CHECK
};
const named = (v: unknown, fallback: string) => (typeof v === 'string' && v.length > 0 && v.length <= MAX_NAME ? v : fallback);
const POINTS = ['sum', 'gauge', 'histogram', 'exponentialHistogram', 'summary'];
function point(p: Obj): Json | undefined {
  const x = num(p['asDouble']) ?? num(p['asInt']);
  if (x !== undefined) return x;
  const h: { [k: string]: Json } = {};
  for (const k of ['count', 'sum', 'min', 'max']) { const y = num(p[k]); if (y !== undefined) h[k] = y; }
  return Object.keys(h).length ? h : undefined;
}

/** dropped: every record not stored (noise included); limited: XAIBO-PROD-741 (GB-1 a2): those of them a size or count cap dropped. */
export function mapOtlp(agent: string, signal: OtlpSignal, body: unknown, now: number): { records: OtelRecord[]; dropped: number; limited: number } {
  const records: OtelRecord[] = [];
  let dropped = 0, limited = 0;
  let bytes = 0; // record JSON built for this payload, stored or not: the work bound
  const full = () => records.length >= OTEL_MAX_RECORDS || bytes >= OTEL_PAYLOAD_BYTES;
  const push = (name: string, rawTime: unknown, attrs: { [k: string]: Json }, extra: { [k: string]: Json }) => {
    if (!keep(agent, signal, name, attrs)) { dropped++; return; }
    const data = { attributes: attrs, ...extra }, json = JSON.stringify(data), size = Buffer.byteLength(json);
    bytes += size;
    if (size > OTEL_RECORD_BYTES || bytes > OTEL_PAYLOAD_BYTES) { dropped++; limited++; return; }
    const nativeSession = sessionOf(agent, attrs);
    const p = attrs['prompt.id'], q = attrs['event.sequence'];
    const dedup = agent === 'claude' && signal === 'logs' && nativeSession !== null && typeof p === 'string' && p.length <= MAX_NAME && typeof q === 'number'
      ? `seq:${nativeSession}:${p}:${q}` // PRD §5.5: the Claude OTel dedup key (each part at most 256 characters, diff review nit)
      : 'sha256:' + createHash('sha256').update(JSON.stringify([signal, name, typeof rawTime === 'string' || typeof rawTime === 'number' ? rawTime : null]) + json).digest('hex');
    records.push({ signal, name, nativeSession, dedup, sourceTs: time(rawTime, now), data, json });
  };
  const [rk, sk, ik] = ENVELOPE[signal];
  for (const res of list(isObj(body) ? body[rk] : undefined)) {
    const base = kv(isObj(res['resource']) ? res['resource']['attributes'] : undefined, 0);
    for (const sc of list(res[sk])) {
      const scoped = kv(isObj(sc['scope']) ? sc['scope']['attributes'] : undefined, 0, { ...base });
      for (const r of list(sc[ik])) {
        if (signal === 'metrics') {
          const name = named(r['name'], 'metric');
          for (const kind of POINTS) {
            for (const p of list(isObj(r[kind]) ? r[kind]['dataPoints'] : undefined)) {
              if (full()) { dropped++; limited++; continue; } // counted, never decoded
              const v = point(p);
              push(name, p['timeUnixNano'], kv(p['attributes'], 0, { ...scoped }), v === undefined ? {} : { value: v });
            }
          }
          continue;
        }
        if (full()) { dropped++; limited++; continue; }
        const attrs = kv(r['attributes'], 0, { ...scoped });
        if (signal === 'logs') {
          const b = value(r['body'], 0);
          push(logName(agent, r, attrs), r['timeUnixNano'] ?? r['observedTimeUnixNano'], attrs, b === undefined ? {} : { body: b });
        } else {
          const end = time(r['endTimeUnixNano'], now);
          push(named(r['name'], 'span'), r['startTimeUnixNano'], attrs, end === null ? {} : { end });
        }
      }
    }
  }
  return { records, dropped, limited };
}

const localDay = (ts: number) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const INSERT = `INSERT INTO otel_records (registration_id, agent, profile_key, signal, name, native_session_id, dedup, source_ts, received_ts, attrs)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (registration_id, dedup) DO NOTHING`;
// XAIBO-PROD-741 (GB-1 a2): dropped counts the records Xaibo's limits dropped (caps, day budget); noise and suppression refusals are intended filtering
const RECEIPT = `INSERT INTO otel_receipts (registration_id, agent, profile_key, first_ts, last_ts, day, day_bytes, uncorrelated_logs, correlated_logs, dropped)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (registration_id) DO UPDATE SET last_ts = max(last_ts, excluded.last_ts), day = excluded.day,
  day_bytes = excluded.day_bytes, uncorrelated_logs = uncorrelated_logs + excluded.uncorrelated_logs, correlated_logs = correlated_logs + excluded.correlated_logs,
  dropped = dropped + excluded.dropped`;

/** One payload in one transaction; a throw (a full store) rolls it back and is the receiver's counted gap. */
export function ingestOtlp(writer: Writer, reg: Registration, signal: OtlpSignal, body: unknown, receivedTs: number, budget = OTEL_DAY_BYTES): { stored: number; dropped: number } {
      const m = mapOtlp(reg.agent, signal, body, receivedTs);
      return writer.transact((db) => {
        const marker = db.prepare(MARKER), put = db.prepare(INSERT);
        const cur = db.prepare('SELECT day, day_bytes FROM otel_receipts WHERE registration_id = ?').get(reg.id) as { day: string; day_bytes: number } | undefined;
        const today = localDay(receivedTs), day = cur && cur.day > today ? cur.day : today; // a clock stepped back keeps the newer day's budget
        let used = cur?.day === day ? cur.day_bytes : 0, stored = 0, dropped = m.dropped, limited = m.limited, uncorrelated = 0, correlated = 0;
        for (const r of m.records) {
          if (r.nativeSession !== null && refuses(marker.get(reg.agent, reg.profile_key, r.nativeSession) as Marker | undefined, r.sourceTs === null ? null : Math.min(r.sourceTs, receivedTs))) { dropped++; continue; }
          const size = Buffer.byteLength(r.json);
          if (used + size > budget) { used = budget; dropped++; limited++; continue; } // the day is spent: nothing more until the next one
          if (Number(put.run(reg.id, reg.agent, reg.profile_key, r.signal, r.name, r.nativeSession, r.dedup, r.sourceTs, receivedTs, r.json).changes)) { stored++; used += size; if (r.signal === 'logs') { if (r.nativeSession === null) uncorrelated++; else correlated++; } }
        }
        db.prepare(RECEIPT).run(reg.id, reg.agent, reg.profile_key, receivedTs, receivedTs, day, used, uncorrelated, correlated, limited);
        return { stored, dropped };
      });
}

/** XAIBO-PROD-742 (GB-2 2): a payload the receiver lost after admission (its queue-full 503, or ingestOtlp failing after the 200) is a
 *  drop of that registration: its record count (estimated from the envelope; 1 when the body cannot be walked) is added to the receipt's
 *  dropped, so the Telemetry row says content is incomplete. Counts only, never content; first/last and the day budget are untouched on
 *  an existing receipt. */
export function recordOtlpLoss(writer: Writer, reg: Registration, signal: OtlpSignal, body: unknown, receivedTs: number): void {
  writeLoss(writer, reg, lossCount(signal, body), receivedTs, receivedTs);
}

function lossCount(signal: OtlpSignal, body: unknown): number {
  const [rk, sk, ik] = ENVELOPE[signal];
  const items = list(isObj(body) ? body[rk] : undefined).flatMap((res) => list(res[sk])).flatMap((sc) => list(sc[ik]));
  return !isObj(body) || !Array.isArray(body[rk]) ? 1
    : signal === 'metrics' ? items.reduce((a, r) => a + POINTS.reduce((b, k) => b + list(isObj(r[k]) ? r[k]['dataPoints'] : undefined).length, 0), 0) : items.length;
}

function writeLoss(writer: Writer, reg: Registration, n: number, firstTs: number, lastTs: number): void {
  if (n <= 0) return;
  writer.transact((db) => {
    db.prepare(`INSERT INTO otel_receipts (registration_id, agent, profile_key, first_ts, last_ts, day, day_bytes, uncorrelated_logs, correlated_logs, dropped)
      VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?) ON CONFLICT (registration_id) DO UPDATE SET dropped = dropped + excluded.dropped`)
      .run(reg.id, reg.agent, reg.profile_key, firstTs, lastTs, localDay(lastTs), n);
  });
}

/** XAIBO-PROD-743 (GB-3 S1): a loss whose own write fails (a full or failing store) never vanishes: it stays pending in memory per
 *  registration, the receipt read through the ledger includes it, and the next successful write (a later record, or flush() after a
 *  successful ingest) adds the whole pending count to otel_receipts.dropped once. record and flush never throw. ponytail: pending is
 *  in memory only, so a service stop while the store is failing loses it; persist it if that is ever seen. */
export function createLossLedger(writer: Writer) {
  const pend = new Map<string, { reg: Registration; n: number; first: number; last: number }>();
  // XAIBO-PROD-744 (GB-4 N2): an entry being written is skipped by a reentrant flush (the Writer's disk-full recovery callback runs
  // inside the first successful transact), so one pending count is written once
  const busy = new Set<string>();
  const write = (id: string) => {
    const p = pend.get(id);
    if (!p || busy.has(id)) return;
    busy.add(id);
    try { writeLoss(writer, p.reg, p.n, p.first, p.last); pend.delete(id); } catch { /* still pending: the next write retries */ } finally { busy.delete(id); }
  };
  return {
    record(reg: Registration, signal: OtlpSignal, body: unknown, receivedTs: number): void {
      try {
        const n = lossCount(signal, body);
        if (n <= 0) return;
        const p = pend.get(reg.id);
        pend.set(reg.id, p ? { reg, n: p.n + n, first: Math.min(p.first, receivedTs), last: Math.max(p.last, receivedTs) } : { reg, n, first: receivedTs, last: receivedTs });
        write(reg.id);
      } catch { /* never throws */ }
    },
    flush(): void { for (const id of [...pend.keys()]) write(id); },
    pending: (registrationId: string): number => pend.get(registrationId)?.n ?? 0,
    receipt(db: DatabaseSync, registrationId: string): ReturnType<typeof readReceipt> {
      const r = readReceipt(db, registrationId), p = pend.get(registrationId);
      if (!p) return r;
      return r ? { ...r, dropped: r.dropped + p.n } : { firstAt: p.first, lastAt: p.last, correlation: null, dropped: p.n };
    },
  };
}
/** XAIBO-PROD-735 (V1B-T05c): a registration's first-data receipt for the Telemetry row: first and last receipt, and correlation from
 *  stored log records only (diff review M1): 'missing' once one lacked a native session id, 'native' when all had one, null with no log
 *  record (no claim). Null when nothing arrived. ponytail (diff review L3): a store that cannot answer also reads as nothing yet; add a
 *  distinct unavailable state if that is ever seen. */
export function readReceipt(db: DatabaseSync, registrationId: string): { firstAt: number; lastAt: number; correlation: 'native' | 'missing' | null; dropped: number } | null {
  try {
    const r = db.prepare('SELECT first_ts, last_ts, uncorrelated_logs, correlated_logs, dropped FROM otel_receipts WHERE registration_id = ?').get(registrationId) as
      { first_ts: number; last_ts: number; uncorrelated_logs: number; correlated_logs: number; dropped: number } | undefined;
    return r ? { firstAt: r.first_ts, lastAt: r.last_ts, correlation: r.uncorrelated_logs > 0 ? 'missing' : r.correlated_logs > 0 ? 'native' : null, dropped: r.dropped } : null;
  } catch { return null; }
}

export type PruneCursor = { ts: number; id: number };
/** One batch: looks at up to `limit` records received before `cutoff` after `after` (keyset on otel_records_received, diff review
 *  M3: records a live session holds are passed over, never rescanned) and deletes those no session holds (uncorrelated, or their
 *  session is gone); a session's own records go with its purge. `next` is null when the range is done. The caller paces. */
export function pruneOtel(writer: Writer, cutoff: number, after: PruneCursor = { ts: -Infinity, id: 0 }, limit = 500): { deleted: number; next: PruneCursor | null } {
  return writer.transact((db) => {
    const seen = db.prepare(`SELECT id, received_ts AS ts FROM otel_records WHERE received_ts < ? AND (received_ts > ? OR (received_ts = ? AND id > ?))
      ORDER BY received_ts, id LIMIT ?`).all(cutoff, after.ts, after.ts, after.id, limit) as { id: number; ts: number }[];
    if (!seen.length) return { deleted: 0, next: null };
    const deleted = Number(db.prepare(`DELETE FROM otel_records WHERE id IN (SELECT value FROM json_each(?)) AND (native_session_id IS NULL OR NOT EXISTS
      (SELECT 1 FROM sessions s WHERE s.agent = otel_records.agent AND s.profile_id = otel_records.profile_key AND s.native_session_id = otel_records.native_session_id))`)
      .run(JSON.stringify(seen.map((r) => r.id))).changes);
    const last = seen.at(-1)!;
    return { deleted, next: seen.length < limit ? null : { ts: last.ts, id: last.id } };
  });
}
