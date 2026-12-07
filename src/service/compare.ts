// XAIBO-PROD-722 (V1B-T07a; S-16, US-10, PRD §6.5, §5.5, §5.12; design §6.16.1; .handoff design "Review r1" + "T07a API"):
// the Compare aggregate. One row per agent with at least one eligible session; each metric carries its own value,
// covered/eligible counts on its basis, Observed subtotal and Aggregate coverage uncertain flags, and a fixed reason when
// unavailable. Missing values stay null, never 0; nothing is imputed or prorated. Sources: normalized usage message rows
// (Codex cached input already subtracted at ingest; cache write unverified/unavailable for Codex/agy stays uncovered),
// request estimates (usage LEFT JOIN cost_estimates; a missing estimate is pending) and an agent-reported total only for
// a session wholly in range without a model filter (replaces, never adds; children make it uncertain), turns, tool calls
// (current revision, subagents included), Claude is_error results (rejections are not errors) and confirmed status
// evidence through callApprovals for capable agents in sessions wholly in range. A model filter keeps only per-record
// metrics. Trashed and purging sessions are excluded. Read-only; answerCompare runs it in a worker (this module).
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { COMPARE_ROWS, type CompareFilter, type CompareMetric, type CompareMetricId, type CompareReason, type CompareRow, type PortMessage, type PortRequest } from '../shared/ipc.ts';
import { REJECTED } from './adapters/claude/status-map.ts';
import { safeTs, sessionEvidence } from './api.ts';
import { groupWhere } from './history/map.ts';
import { notPurging } from './history/suppression.ts';
import { callApprovals, claudeCallError } from './session-detail.ts';
import { runWorker } from './worker.ts';

type Basis = CompareMetric['basis'];
type S = { id: number; agent: string; profile_id: string; native_session_id: string; started_at: number | null; last_activity: number | null };
type Usage = { n: number; ci: number; si: number; cr: number; sr: number; cw: number; sw: number; co: number; so: number; priced: number; micros: number; full: number; child: number };
// ponytail: capabilities per agent kind (adapters as of v1-B); refine per agent version when an adapter gains evidence.
const CAN: Partial<Record<CompareMetricId, string[]>> = {
  turns: ['claude', 'codex'], activeTime: ['codex'], cacheWrite: ['claude'], toolErrors: ['claude'], failedTurns: ['claude', 'codex'], permissionRequests: ['claude', 'codex'],
  permissionDenials: ['claude'], interventions: ['codex'],
};
const EVIDENCE = ['failedTurns', 'permissionRequests', 'permissionDenials', 'interventions'] as const;
const PER_SESSION = ['turns', 'wallTime', 'activeTime', 'toolCalls', 'toolErrors', ...EVIDENCE] as const;
// review r2: per-request budgets, so one heavy range reads an honest subtotal instead of timing out (past a budget the rest is
// uncovered). ponytail: fixed sizes; tune from measured Apply latency.
const RAW_BUDGET = 64 * 1024 * 1024, RESULT_MAX = 1024 * 1024, EVIDENCE_TOTAL = 500_000;
const JSON_AT = (path: string) => `CASE WHEN json_valid(e.coverage) THEN json_extract(e.coverage, '${path}') END`; // a malformed value is unknown (monthly.ts)
const OVERLAY = 'LEFT JOIN overlays o ON o.agent = s.agent AND o.profile_id = s.profile_id AND o.native_session_id = s.native_session_id';
// revision_status sits after raw (api.ts EV_INFO); an event linked from another session hides the call (api.ts review L6)
const CURRENT = (e: string) => `(${e}.session_id = c.session_id AND EXISTS (SELECT 1 FROM events x INDEXED BY events_current_seq WHERE x.session_id = ${e}.session_id
  AND x.source = ${e}.source AND x.source_seq = ${e}.source_seq AND x.id = ${e}.id AND x.revision_status = 'current'))`;

function metric(value: number | null, covered: number | null, eligible: number | null, basis: Basis, o: { uncertain?: boolean; reason?: CompareReason | null } = {}): CompareMetric {
  const none = eligible === 0;
  const v = none ? null : value;
  return { value: v, covered, eligible, basis, subtotal: v !== null && covered !== null && eligible !== null && covered < eligible, uncertain: o.uncertain ?? false,
    reason: o.reason ?? (none ? 'no-eligible' : v === null && eligible !== null && covered === 0 ? 'none-covered' : null) };
}
const blank = (basis: Basis, reason: CompareReason): CompareMetric => ({ value: null, covered: null, eligible: null, basis, subtotal: false, uncertain: false, reason });
const BASIS: Record<CompareMetricId, Basis> = {
  sessions: 'sessions', turns: 'sessions', wallTime: 'sessions', activeTime: 'turns', input: 'requests', cacheRead: 'requests', cacheWrite: 'requests',
  output: 'requests', cost: 'sessions', toolCalls: 'sessions', toolErrors: 'calls', failedTurns: 'sessions', permissionRequests: 'sessions',
  permissionDenials: 'sessions', interventions: 'sessions', findings: 'sessions',
};

export function compareRows(db: DatabaseSync, f: CompareFilter): CompareRow[] {
  const model = f.model;
  const g = f.group ? groupWhere(f.group) : { where: ['o.trashed_at IS NULL'], args: [] as (string | number)[] };
  const agents = f.agent !== null ? [f.agent] : (db.prepare('SELECT DISTINCT agent FROM sessions ORDER BY agent').all() as { agent: string }[]).map((r) => r.agent);
  // two index-friendly scans (sessions_agent_activity): with an activity time, then start-only sessions; times through safeTs
  const scan = (range: string) => db.prepare(`SELECT s.id, s.agent, s.profile_id, s.native_session_id, ${safeTs('s.started_at')} AS started_at,
      ${safeTs('s.last_activity')} AS last_activity FROM sessions s ${OVERLAY} WHERE s.agent = ? AND ${notPurging(db)} AND ${g.where.join(' AND ')} AND ${range}`);
  const scans = [scan('s.last_activity >= ? AND coalesce(s.started_at, s.last_activity) < ?'), scan('s.last_activity IS NULL AND s.started_at >= ? AND s.started_at < ?')];
  // a record without its own time takes its session's (monthly.ts review M2), so totals match the ledger
  const at = (expr: string) => `coalesce(${expr}, ?) >= ? AND coalesce(${expr}, ?) < ?`;
  const usage = db.prepare(`SELECT count(*) AS n, count(u.uncached_input) AS ci, total(u.uncached_input) AS si, count(u.cache_read) AS cr, total(u.cache_read) AS sr,
      count(u.cache_write) AS cw, total(u.cache_write) AS sw, count(u.output) AS co, total(u.output) AS so, count(CASE WHEN e.amount_usd >= 0 THEN 1 END) AS priced,
      total(CASE WHEN e.amount_usd >= 0 THEN round(e.amount_usd * 1000000) END) AS micros,
      count(CASE WHEN e.amount_usd >= 0 AND ${JSON_AT('$.coverage')} = 'full' THEN 1 END) AS full,
      count(CASE WHEN ${JSON_AT('$.child')} = 1 THEN 1 END) AS child
    FROM usage u LEFT JOIN events ev ON ev.id = u.event_id
    LEFT JOIN cost_estimates e ON e.session_id = u.session_id AND e.covered_scope = 'usage:' || u.source || ':' || u.identity
    WHERE u.session_id = ? AND u.scope = 'message' AND ${at('u.source_ts, ev.source_ts, ev.received_ts')}
      AND (? IS NULL OR coalesce(${JSON_AT('$.model')}, u.model_id) = ?)`);
  const reported = db.prepare("SELECT amount_usd AS usd FROM cost_estimates WHERE session_id = ? AND basis = 'agent_reported' AND amount_usd >= 0 ORDER BY id LIMIT 1");
  const turns = db.prepare(`SELECT count(*) AS n, count(CASE WHEN started_at IS NOT NULL AND ended_at >= started_at THEN 1 END) AS timed,
      total(CASE WHEN started_at IS NOT NULL AND ended_at >= started_at THEN ended_at - started_at END) AS ms
    FROM turns WHERE session_id = ? AND ${at('started_at, ended_at')}`);
  const calls = db.prepare(`SELECT count(*) AS n FROM tool_calls c LEFT JOIN events a ON a.id = c.args_event_id
    WHERE c.session_id = ? AND ${at('a.source_ts, a.received_ts')} AND (a.id IS NULL OR ${CURRENT('a')})`);
  // an oversized result is never read (raw NULL: unknown); the request budget below bounds the rest
  const results = db.prepare(`SELECT c.native_call_id AS id, CASE WHEN octet_length(r.raw) <= ${RESULT_MAX} THEN r.raw END AS raw FROM tool_calls c
    JOIN events r ON r.id = c.result_event_id LEFT JOIN events a ON a.id = c.args_event_id
    WHERE c.session_id = ? AND ${at('a.source_ts, a.received_ts')} AND (a.id IS NULL OR ${CURRENT('a')}) AND ${CURRENT('r')} AND instr(r.raw, '"is_error":') > 0`);

  const rows: CompareRow[] = [];
  let rawRead = 0, evRead = 0;
  for (const agent of agents) {
    const can = (k: CompareMetricId) => !CAN[k] || CAN[k]!.includes(agent);
    const t = { usage: { n: 0, ci: 0, si: 0, cr: 0, sr: 0, cw: 0, sw: 0, co: 0, so: 0 }, costEligible: 0, costFull: 0, micros: 0, costKnown: false, uncertain: false, opaque: false,
      turns: 0, timed: 0, activeMs: 0, whole: 0, wallMs: 0, calls: 0, errKnown: 0, errors: 0, ev: 0, failed: 0, requests: 0, denials: 0, interrupts: 0 };
    let n = 0;
    for (const s of scans.flatMap((q) => q.all(agent, ...g.args, f.from, f.to) as S[])) {
      const fallback = s.last_activity ?? s.started_at;
      const range = [fallback, f.from, fallback, f.to];
      const u = usage.get(s.id, ...range, model, model) as Usage;
      if (model !== null && u.n === 0) continue; // under a model filter a session counts only with usage attributed to it
      n++;
      for (const k of ['n', 'ci', 'si', 'cr', 'sr', 'cw', 'sw', 'co', 'so'] as const) t.usage[k] += u[k];
      const whole = s.started_at !== null && s.last_activity !== null && s.started_at >= f.from && s.last_activity < f.to && s.last_activity >= s.started_at;
      const rep = (reported.get(s.id) as { usd: number } | undefined)?.usd;
      if (rep !== undefined && whole && model === null) { // the agent's own total replaces its requests (cost.ts selectSessionCost)
        t.costEligible++; t.micros += Math.round(rep * 1e6); t.costKnown = true;
        if (u.child > 0) t.uncertain = true; else t.costFull++;
      } else {
        // XAIBO-PROD-741 (GB-1 c4): its total is excluded, yet it stays in the cost population (coverage and the opaque-excluded reason)
        if (rep !== undefined) { t.opaque = true; if (u.n === 0) t.costEligible++; }
        if (u.n > 0) { t.costEligible++; if (u.full === u.n) t.costFull++; }
        if (u.priced > 0) { t.micros += u.micros; t.costKnown = true; }
      }
      if (model !== null) continue;
      const tr = turns.get(s.id, ...range) as { n: number; timed: number; ms: number };
      t.turns += tr.n; t.timed += tr.timed; t.activeMs += tr.ms;
      if (whole) { t.whole++; t.wallMs += s.last_activity! - s.started_at!; }
      t.calls += (calls.get(s.id, ...range) as { n: number }).n;
      if (can('toolErrors')) {
        for (const r of results.iterate(s.id, ...range) as Iterable<{ id: string; raw: string | null }>) {
          if (r.raw === null || (rawRead += r.raw.length) > RAW_BUDGET) continue; // unknown past the budget
          const e = claudeCallError(r.raw, r.id, REJECTED); // a user rejection reads false: not a tool error
          if (e !== null) { t.errKnown++; if (e) t.errors++; }
        }
      }
      if (whole) {
        // null past EVIDENCE_MAX/RAW_BUDGET, or past this request's evidence budget: the session stays uncovered
        const evs = evRead > EVIDENCE_TOTAL ? null : sessionEvidence(db, s);
        evRead += evs?.length ?? 0;
        if (evs && evs.some((e) => e.conf === 'confirmed')) {
          t.ev++;
          for (const e of evs) if (e.conf === 'confirmed') { if (e.k === 'turn.error') t.failed++; else if (e.k === 'interrupt') t.interrupts++; }
          for (const state of callApprovals(evs).values()) {
            if (state !== 'not_requested') t.requests++;
            if (state === 'denied') t.denials++;
          }
        }
      }
    }
    if (n === 0) continue;
    const u = t.usage, sum = (covered: number, total: number) => (covered > 0 ? total : null);
    const m = {} as Record<CompareMetricId, CompareMetric>;
    m.sessions = metric(n, n, n, 'sessions');
    m.input = metric(sum(u.ci, u.si), u.ci, u.n, 'requests');
    m.cacheRead = metric(sum(u.cr, u.sr), u.cr, u.n, 'requests');
    m.cacheWrite = can('cacheWrite') ? metric(sum(u.cw, u.sw), u.cw, u.n, 'requests') : blank('requests', 'unsupported'); // Codex relation-unverified, agy unavailable
    m.output = metric(sum(u.co, u.so), u.co, u.n, 'requests');
    m.cost = metric(t.costKnown ? t.micros / 1e6 : null, t.costFull, t.costEligible, 'sessions',
      { uncertain: t.uncertain, reason: t.costEligible === 0 ? 'no-eligible' : t.costKnown ? null : t.opaque ? 'opaque-excluded' : 'priced-none' });
    m.findings = blank('sessions', 'not-recorded');
    if (model !== null) for (const k of PER_SESSION) m[k] = blank(BASIS[k], 'not-attributable');
    else {
      m.turns = can('turns') ? metric(t.turns, n, n, 'sessions') : blank('sessions', 'unsupported');
      m.wallTime = metric(sum(t.whole, t.wallMs / 1000), t.whole, n, 'sessions');
      m.activeTime = can('activeTime') ? metric(sum(t.timed, t.activeMs / 1000), t.timed, t.turns, 'turns') : blank('turns', 'unsupported'); // only Codex reports turn ends
      m.toolCalls = metric(t.calls, n, n, 'sessions');
      m.toolErrors = can('toolErrors') ? metric(sum(t.errKnown, t.errors), t.errKnown, t.calls, 'calls') : blank('calls', 'unsupported');
      const ev = (k: (typeof EVIDENCE)[number], v: number) => (can(k) ? metric(sum(t.ev, v), t.ev, n, 'sessions') : blank('sessions', 'unsupported'));
      m.failedTurns = ev('failedTurns', t.failed);
      m.permissionRequests = ev('permissionRequests', t.requests);
      m.permissionDenials = ev('permissionDenials', t.denials);
      m.interventions = ev('interventions', t.interrupts);
    }
    rows.push({ agent, metrics: m });
  }
  return rows.slice(0, COMPARE_ROWS); // more agent ids than a reply carries: the first by id (adapters define far fewer)
}

const TIMEOUT_MS = 30_000;
// ponytail: running clears when runWorker rejects; after a timeout the terminated worker may finish its current SQLite step
// alongside the next job (one statement per session, short). Wait for the worker's exit if overlap ever shows.
let running = false;
/** The port answer: compareRows in a worker on its own read-only connection (one snapshot), one job at a time; busy, a
 *  timeout or a store error answer failed with no rows (the renderer offers Retry). */
export async function answerCompare(file: string, req: PortRequest & { type: 'compare' }, log: (code: string) => void = () => {}): Promise<PortMessage & { type: 'compare' }> {
  const failed = (): PortMessage & { type: 'compare' } => ({ v: 1, type: 'compare', id: req.id, asOf: Date.now(), rows: [], failed: true });
  if (running) { log('compare_busy'); return failed(); }
  running = true;
  try {
    const r = await runWorker<{ ok: true; rows: CompareRow[] }>(new URL(import.meta.url), { xaiboCompare: { file, filter: req.filter } }, TIMEOUT_MS);
    return { v: 1, type: 'compare', id: req.id, asOf: Date.now(), rows: r.rows };
  } catch (e) {
    log(e instanceof Error && /^(timeout|store|error|exit-\d+)$/.test(e.message) ? `compare_${e.message.replace(/-\d+$/, '')}` : 'compare_failed');
    return failed();
  } finally { running = false; }
}

const job = (workerData as { xaiboCompare?: { file: string; filter: CompareFilter } } | null)?.xaiboCompare;
if (!isMainThread && job) {
  try {
    const db = new DatabaseSync(job.file, { readOnly: true, timeout: 5000 });
    try {
      db.exec('BEGIN');
      const rows = compareRows(db, job.filter);
      db.exec('COMMIT');
      parentPort!.postMessage({ ok: true, rows });
    } finally { db.close(); }
  } catch { parentPort!.postMessage({ ok: false }); }
}
