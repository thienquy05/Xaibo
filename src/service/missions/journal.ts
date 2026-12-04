// XAIBO-PROD-632 (V1M-T01; plan v1-M, design .handoff/v1m-t01-design.md and its security review): the service-owned mission
// store. Every authority change is one writer transaction under synchronous=FULL + fullfsync (a commit survives power loss
// on macOS, where plain fsync leaves the drive cache unflushed), journaled once per idempotent command id with a digest of
// the whole request. Refusals are results, never throws. A storage failure (disk full, I/O, corruption, a connection left in a
// transaction) halts the store: every later action is refused until the service restarts, while requestStop still answers
// at once (M20). Owner widening needs a single-use approval bound to the run's grant digest; dispatch needs a running,
// unlatched run; verification needs valid check and review evidence of the task's latest ended attempt.
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isDiskFull } from '../store/db.ts';
import type { Writer } from '../store/writer.ts';
import { claimConflict } from './tasks.ts';
import { PATTERNS } from '../../shared/secret-patterns.ts';
import { familyOf } from './review.ts';
import { MAX_MESSAGES, type LaunchUsage, type Tokens } from './ingestion.ts';
import { CEILINGS } from './ceilings.ts';
import { ATTEMPT_STATES, DISPATCH, permitted, RUN_STATES, TASK_STATES, type Actor, type AttemptState, type Kind, type RunState, type TaskState } from './state.ts';

export const MISSION_SCHEMA = 1;
const DAY_MS = 86_400_000;
/** Q41: private evidence is kept through the run and at least 45 days after it ended (V1M-T17f3: 45 days of retention age too). */
export const RETENTION_MS = 45 * DAY_MS;
/** kv: the wall time of the previous mission retention pass (V1M-T17f3). */
const RETENTION_PASS_KEY = 'missions.retention.lastPassAt';
export const MAX_SNAPSHOT_BYTES = 1 << 20;
const MAX_TEXT = 1024;
const MAX_REASON = 256;
const MAX_BODY = CEILINGS.evidenceBytes.max;
/** XAIBO-PROD-683 (Gate M GM-4 a1): command ids are composite (prefix, run, task, worktree ids), so they get their own bound. */
const CMD = /^[\x21-\x7e]{1,512}$/;
const MAX_ITEMS = 256;
const MAX_EVIDENCE = 64;
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[\x21-\x7e]{1,128}$/;
const EVIDENCE_KINDS = ['check', 'review', 'snapshot', 'ingest'] as const;
// SQLite primary codes that mean the store itself failed: READONLY, IOERR, CORRUPT, FULL, CANTOPEN, NOTADB (review M8).
const STORAGE = new Set([8, 10, 11, 13, 14, 26]); // + READONLY (code review L7)

export type Refusal = 'halted' | 'invalid' | 'not-found' | 'conflict' | 'unavailable' | 'not-running' | 'stopped' | 'busy' | 'evidence' | 'failed' | 'authority' | 'unknown-ownership' | 'blocked' | 'binding';
export type Result<T> = { ok: true; value: T; duplicate?: true } | { ok: false; code: Refusal };
export type HaltReason = 'read-only' | 'journal-failed' | 'stopped';
export type EvidenceKind = typeof EVIDENCE_KINDS[number];
/** V1M-T02 (XAIBO-PROD-633, security review H1): draft -> approved also names the run's immutable inputs digest. */
export interface Approval { approvalId: string; grantDigest: string; inputsDigest?: string }
type Sys = 'service' | 'supervisor';
interface RunRow { id: string; state: RunState; schema_version: number; pause_reason: string | null; grant_digest: string | null; inputs_digest: string | null }
interface Entry<T> { value: T; runId: string | null; kind: string; subject: string; from?: string | null; to?: string | null; actor: Actor; approvalId?: string; detail?: string }

export interface MissionStoreOptions {
  db: DatabaseSync; writer: Writer; readOnly?: boolean; now?: () => number; newId?: () => string;
  onHalt?: (reason: HaltReason) => void;
  /** Fault injection for tests: 'commit' runs inside the transaction after its writes, 'restore' after COMMIT. */
  fault?: (stage: 'commit' | 'restore') => void;
}

class Refuse extends Error { readonly code: Refusal; constructor(code: Refusal) { super(code); this.code = code; } }
const refuse = (code: Refusal): never => { throw new Refuse(code); };
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
/** Code review H1: a typed string check, so undefined never passes as the text "undefined". */
const str = (x: unknown): x is string => typeof x === 'string' && ID.test(x);
const text = (s: unknown, max = MAX_TEXT): s is string => typeof s === 'string' && s.length > 0 && s.length <= max && !s.includes('\0');
const ids = (a: unknown, max = MAX_ITEMS): a is string[] => Array.isArray(a) && a.length > 0 && a.length <= max && a.every(str) && new Set(a).size === a.length;
const isSys = (a: unknown): a is Sys => a === 'service' || a === 'supervisor';
/** V1M-T15a review M5: the only qualified reviewer contract is Claude Code (D-M-03); the agent comes from it, never from a caller. */
const REVIEWER_AGENT = 'claude-code';
/** V1M-T15a review M6: question records from an author result: at most five, a short category and a bounded length, nothing else. */
const questionsOk = (q: unknown): boolean => q === undefined || (Array.isArray(q) && q.length <= 5 && q.every((x) => !!x && typeof x === 'object' && Object.keys(x).length === 2
  && typeof (x as { category?: unknown }).category === 'string' && /^[a-z-]{1,32}$/.test((x as { category: string }).category)
  && Number.isSafeInteger((x as { length?: unknown }).length) && (x as { length: number }).length >= 0 && (x as { length: number }).length <= 1024));
const INVALID: Result<never> = { ok: false, code: 'invalid' };
const AGENT = /^[a-z0-9-]{1,64}$/;
const VERIFIED_PARK = new Set(['conflict', 'blocked-dependency', 'escalate', 'large-resolution', 'scope', 'containment']);
const ESC_KINDS = ['conflict', 'question', 'escalate', 'rounds', 'large-resolution', 'finding', 'scope', 'containment', 'blocked-dependency'] as const;
/** Q38 / review M8: R1 and R5 pause (v1-M has no declared expected-long-work source, so never a mere warning); R2-R4 retry once, then escalate. */
const findingAction = (rule: string, count: number): 'pause' | 'retry' | 'escalate' => (rule === 'R1' || rule === 'R5' ? 'pause' : count <= 1 ? 'retry' : 'escalate');
/** V1M-T13 review H4: these question categories always park; so does every runtime question from agent output. */
export const MANDATORY_QUESTIONS = ['acceptance', 'authority', 'secrets', 'spending', 'dependencies', 'destruction'];
const REASON = /^[a-z-]{1,32}$/;
const COVERAGE = ['full', 'partial', 'unavailable'];
const count = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0;
/** XAIBO-PROD-664: the limit guard's facts for an end, when given. */
const limitsOk = (l: unknown) => l === undefined || (!!l && typeof l === 'object' && count((l as { turns?: unknown }).turns) && count((l as { overshoot?: unknown }).overshoot)
  && ((l as { observationDelayMs?: unknown }).observationDelayMs === null || count((l as { observationDelayMs?: unknown }).observationDelayMs)));
const TOKEN_KEYS = ['uncachedInput', 'cacheRead', 'cacheWrite', 'output'] as const;
const nonNeg = (x: unknown) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
/** V1M-T10 review M9: a launch's usage crosses a trust boundary, so its invariants are checked strictly. */
function usageOk(u: unknown): u is LaunchUsage {
  if (!u || typeof u !== 'object') return false;
  const v = u as LaunchUsage;
  const t = v.tokens as unknown as Record<string, unknown> | null;
  return !!t && typeof t === 'object' && Object.keys(t).length === 4 && TOKEN_KEYS.every((k) => nonNeg(t[k]))
    && COVERAGE.includes(v.tokenCoverage) && COVERAGE.includes(v.coverage) && (v.basis === 'agent_reported' || v.basis === 'token_table')
    && nonNeg(v.amountUsd) && (v.coverage === 'unavailable') === (v.amountUsd === null)
    && Array.isArray(v.gaps) && v.gaps.length <= 16 && v.gaps.every((g) => typeof g === 'string' && REASON.test(g)) && new Set(v.gaps).size === v.gaps.length
    && (v.coverage !== 'full' || v.gaps.length === 0) && Number.isSafeInteger(v.messages) && v.messages >= 0 && v.messages <= MAX_MESSAGES
    && (v.priceRevisionId === undefined || v.priceRevisionId === null || (Number.isSafeInteger(v.priceRevisionId) && v.priceRevisionId >= 0));
}
const exitOk = (e: unknown): e is { code: number | null; signal: string | null } => !!e && typeof e === 'object'
  && ((e as { code: unknown }).code === null || Number.isSafeInteger((e as { code: unknown }).code))
  && ((e as { signal: unknown }).signal === null || (typeof (e as { signal: unknown }).signal === 'string' && /^SIG[A-Z0-9]{1,16}$/.test((e as { signal: string }).signal)))
;
/** V1M-T11 review L1: exit (null, null) is only a reconciled restart, never a launch that ran. */
const exitFits = (e: { code: number | null; signal: string | null }, u: LaunchUsage) => e.code !== null || e.signal !== null || u.gaps.includes('restart');
const RESTART_USAGE: LaunchUsage = { tokens: { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null }, tokenCoverage: 'unavailable', amountUsd: null,
  basis: 'token_table', coverage: 'unavailable', gaps: ['restart'], messages: 0 };
/** V1M-T10 review M10: unknown on either side counts as the same family. */
export const sameFamily = (a: string | null, b: string | null) => { const fa = a ? familyOf(a) : null, fb = b ? familyOf(b) : null; return fa === null || fb === null || fa === fb; };

export function createMissionStore(o: MissionStoreOptions) {
  const { db, writer } = o;
  const now = o.now ?? Date.now;
  const newId = o.newId ?? randomUUID;
  let halted: HaltReason | null = o.readOnly ? 'read-only' : null;
  const latched = new Set<string>(); // review M7: Stop is honoured in memory even when its journal write fails
  if (!halted) db.exec('PRAGMA checkpoint_fullfsync = ON');

  /** Code review L8: a halted store (possibly without the mission tables) reads unavailable instead of throwing. */
  const read = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch (e) { if (halted) return fallback; throw e; } };
  const halt = (reason: HaltReason) => { if (halted) return; halted = reason; o.onHalt?.(reason); };
  const restore = () => db.exec('PRAGMA synchronous = NORMAL; PRAGMA fullfsync = OFF');

  function act<T>(commandId: string, request: Record<string, unknown>, body: (d: DatabaseSync) => Entry<T>): Result<T> {
    if (halted) return { ok: false, code: 'halted' };
    if (typeof commandId !== 'string' || !CMD.test(commandId)) return INVALID;
    const digest = sha(JSON.stringify(request));
    const r = write((d) => {
      const prior = d.prepare('SELECT request_digest, result FROM mission_journal WHERE command_id = ?').get(commandId) as { request_digest: string; result: string } | undefined;
      if (prior) return prior.request_digest === digest ? { dup: true, value: JSON.parse(prior.result) as T } : refuse('conflict');
      if (typeof request.approvalId === 'string' && d.prepare('SELECT 1 FROM mission_journal WHERE approval_id = ?').get(request.approvalId)) refuse('conflict');
      const e = body(d);
      d.prepare(`INSERT INTO mission_journal (command_id, request_digest, approval_id, run_id, at, kind, subject, from_state, to_state, actor, result, detail)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(commandId, digest, e.approvalId ?? null, e.runId, now(), e.kind, e.subject,
        e.from ?? null, e.to ?? null, e.actor, JSON.stringify(e.value), e.detail ?? null);
      o.fault?.('commit');
      return { dup: false, value: e.value };
    });
    if (!r.ok) return r;
    return r.value.dup ? { ok: true, value: r.value.value, duplicate: true } : { ok: true, value: r.value.value };
  }

  /** XAIBO-PROD-674 (V1M-T17f3, design review M3): one durable write under the journal's halt and storage rules (act's and the
   *  retention ageing's): a halted store writes nothing; a full disk or storage error halts it; a refusal or constraint refuses only this. */
  function write<T>(body: (d: DatabaseSync) => T): Result<T> {
    if (halted) return { ok: false, code: 'halted' };
    let out: T;
    try {
      db.exec('PRAGMA fullfsync = ON; PRAGMA synchronous = FULL');
      out = writer.transact(body);
    } catch (e) {
      try { restore(); } catch { /* the original failure decides */ }
      const errcode = (e as { errcode?: unknown } | null)?.errcode;
      // code review L6: a refusal whose ROLLBACK failed still halts at once
      if (isDiskFull(e) || (typeof errcode === 'number' && STORAGE.has(errcode & 0xff)) || db.isTransaction || writer.broken) {
        halt('journal-failed');
        return { ok: false, code: 'halted' };
      }
      if (e instanceof Refuse) return { ok: false, code: e.code };
      return { ok: false, code: 'failed' }; // e.g. a constraint: this action is refused, other missions continue
    }
    try { o.fault?.('restore'); restore(); } catch { halt('journal-failed'); } // review L10: the commit stands; stop acting
    return { ok: true, value: out };
  }

  const loadRun = (d: DatabaseSync, runId: string): RunRow => {
    const r = d.prepare('SELECT id, state, schema_version, pause_reason, grant_digest, inputs_digest FROM mission_runs WHERE id = ?').get(runId) as RunRow | undefined;
    if (!r) return refuse('not-found');
    if (r.schema_version > MISSION_SCHEMA) return refuse('unavailable');
    return r;
  };
  const loadTask = (d: DatabaseSync, runId: string, taskId: string) =>
    (d.prepare('SELECT state FROM mission_tasks WHERE run_id = ? AND task_id = ?').get(runId, taskId) as { state: TaskState } | undefined)?.state ?? refuse('not-found');
  const LIVE = "SELECT count(*) AS n FROM mission_attempts WHERE run_id = ? AND state IN ('intent', 'launched')";
  const liveAttempts = (d: DatabaseSync, runId: string, taskId?: string) =>
    ((taskId === undefined ? d.prepare(LIVE).get(runId) : d.prepare(`${LIVE} AND task_id = ?`).get(runId, taskId)) as { n: number }).n;
  /** Edge check plus the dispatch gate (review H2, M7). */
  const allow = (kind: Kind, run: RunRow, from: string, to: string, actor: Actor) => {
    if (!permitted(kind, from, to, actor)) refuse('invalid');
    if (!DISPATCH.has(`${kind}:${from}>${to}`)) return;
    if (latched.has(run.id)) refuse('stopped');
    if (kind !== 'run' && run.state !== 'running') refuse('not-running');
  };
  const setRun = (d: DatabaseSync, id: string, to: RunState, reason: string | null) =>
    d.prepare('UPDATE mission_runs SET state = ?, pause_reason = ?, updated_at = ? WHERE id = ?').run(to, to === 'paused' ? reason : null, now(), id);
  const setTask = (d: DatabaseSync, runId: string, taskId: string, to: TaskState) =>
    d.prepare('UPDATE mission_tasks SET state = ?, updated_at = ? WHERE run_id = ? AND task_id = ?').run(to, now(), runId, taskId);
  /** Review M4 / XAIBO-PROD-680 (GM-1 code review 7, security review 2): an active integration ends 'interrupted', guarded on its state
   *  in the same transaction; dependents built on it park unless its run ended (that run's tasks are final). */
  const interrupt = (id: string, key: string, park: boolean) => act(key, { kind: 'integration-end', integrationId: id, to: 'failed', reason: 'interrupted' }, (d) => {
    const i = d.prepare('SELECT run_id, state FROM mission_integrations WHERE id = ?').get(id) as { run_id: string; state: string } | undefined ?? refuse('not-found');
    if (!d.prepare("UPDATE mission_integrations SET state = 'failed', reason = 'interrupted', updated_at = ? WHERE id = ? AND state IN ('building', 'checked', 'reviewed')").run(now(), id).changes) refuse('invalid');
    if (park) parkBuiltOn(d, i.run_id, id, key); // code review M-7
    return { value: 'failed', runId: i.run_id, kind: 'integration', subject: id, from: i.state, to: 'failed', actor: 'service', detail: '{"reason":"interrupted"}' };
  });
  const releaseClaims = (d: DatabaseSync, runId: string, taskId: string) =>
    Number(d.prepare('UPDATE mission_claims SET released_at = ? WHERE run_id = ? AND task_id = ? AND released_at IS NULL').run(now(), runId, taskId).changes);
  const approvalOk = (a: unknown): a is Approval => !!a && typeof a === 'object' && str((a as Approval).approvalId) && typeof (a as Approval).grantDigest === 'string' && HEX64.test((a as Approval).grantDigest)
    && ((a as Approval).inputsDigest === undefined || (typeof (a as Approval).inputsDigest === 'string' && HEX64.test((a as Approval).inputsDigest!)));

  /** Review H4: valid check and review evidence, all of the task's latest attempt, which has ended. */
  const bodyOf = (s: string | null): Record<string, unknown> | null => { try { const v = s ? JSON.parse(s) as unknown : null; return v && typeof v === 'object' ? v as Record<string, unknown> : null; } catch { return null; } };
  const verifiable = (d: DatabaseSync, runId: string, taskId: string, evidence: unknown) => {
    if (!Array.isArray(evidence) || !evidence.every(str)) return false;
    const latest = d.prepare('SELECT id, state FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(runId, taskId) as { id: string; state: AttemptState } | undefined;
    if (latest?.state !== 'ended') return false;
    const kinds = new Set<string>();
    const snaps = new Set<string>();
    for (const id of evidence) {
      const e = d.prepare('SELECT attempt_id, kind, validity, body FROM mission_evidence WHERE id = ?').get(id) as { attempt_id: string; kind: string; validity: string; body: string | null } | undefined;
      if (!e || e.attempt_id !== latest.id || e.validity !== 'valid') return false;
      kinds.add(e.kind);
      // V1M-T08 review H4: check and review must be on one snapshot, and a review's check must still be valid
      const b = bodyOf(e.body);
      if ((e.kind === 'check' || e.kind === 'review') && typeof b?.snapshotDigest !== 'string') return false; // code review H-1: always bound
      if (b && typeof b.snapshotDigest === 'string') snaps.add(b.snapshotDigest);
      if (e.kind === 'review') {
        const c = typeof b?.checkEvidenceId === 'string' ? d.prepare("SELECT validity FROM mission_evidence WHERE id = ? AND kind = 'check'").get(b.checkEvidenceId) as { validity: string } | undefined : undefined;
        if (c?.validity !== 'valid') return false;
      }
    }
    if (snaps.size > 1) return false;
    return kinds.has('check') && kinds.has('review');
  };

  /** V1M-T10 (review H2, M6, M7): the run's spend over every launch that launched (attempts with a pid, reviews with launched_at).
   *  Known subtotals only, never zero for unknown; an unrecorded ended launch is a gap; running launches are counted, not priced
   *  (T11 reserves each running launch's budget cap). Tokens per component, null when any launch's component is unknown. */
  /** One usage row (shared by recordUsage, endAttempt, endReview and reconcileLaunches). */
  const insertUsage = (d: DatabaseSync, launchId: string, runId: string, kind: 'attempt' | 'review', exit: { code: number | null; signal: string | null }, u: LaunchUsage) => {
    if (d.prepare('SELECT 1 FROM mission_usage WHERE launch_id = ?').get(launchId)) refuse('conflict');
    d.prepare(`INSERT INTO mission_usage (launch_id, run_id, launch_kind, tokens, token_coverage, amount_usd, basis, coverage, gaps, messages, price_revision_id, exit_code, exit_signal, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(launchId, runId, kind, JSON.stringify(TOKEN_KEYS.map((k) => u.tokens[k])), u.tokenCoverage, u.amountUsd,
      u.basis, u.coverage, JSON.stringify(u.gaps), u.messages, u.priceRevisionId ?? null, exit.code, exit.signal, now());
  };
  /** An extra journal row inside the current transaction (park reasons, restart facts), keyed under the command id. */
  const journalRow = (d: DatabaseSync, key: string, e: { runId: string; kind: string; subject: string; from?: string | null; to?: string | null; detail?: string }) =>
    d.prepare(`INSERT INTO mission_journal (command_id, request_digest, approval_id, run_id, at, kind, subject, from_state, to_state, actor, result, detail)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'service', 'null', ?)`).run(key, sha(key), e.runId, now(), e.kind, e.subject, e.from ?? null, e.to ?? null, e.detail ?? null);
  /** V1M-T11 review N6/M5(c): a stopped or reconciled launch parks its task with the reason, in the same transaction. */
  const parkTask = (d: DatabaseSync, run: RunRow, taskId: string, reason: string, key: string) => {
    const t = loadTask(d, run.id, taskId);
    // V1M-T13 review H1: verified work parks only for an escalation-class reason (never a launch stop or a restart)
    const verifiedOk = t === 'verified' && (VERIFIED_PARK.has(reason) || reason.startsWith('question-'));
    if (!['pending', 'ready', 'claimed', 'running', 'awaiting-evidence'].includes(t) && !verifiedOk) return;
    setTask(d, run.id, taskId, 'parked');
    if (!liveAttempts(d, run.id, taskId)) releaseClaims(d, run.id, taskId);
    journalRow(d, key, { runId: run.id, kind: 'task', subject: taskId, from: t, to: 'parked', detail: JSON.stringify({ reason }) });
  };
  /** V1M-T13: one write-once escalation row; the task (when not terminal) parks with the kind as reason; returns launched attempts to stop. */
  const escalate = (d: DatabaseSync, runId: string, taskId: string | null, kind: string, category: string | null, detail: unknown, key: string): { id: string; stop: string[] } => {
    const id = newId();
    let det = JSON.stringify(detail ?? {});
    // code review H-1: a long path list is cut to fit (with the count left out) rather than rolling the escalation back
    const paths = (detail as { paths?: unknown } | null)?.paths;
    if (det.length > 4096 && Array.isArray(paths)) {
      const kept = [...paths];
      while (det.length > 4096 && kept.length) { kept.pop(); det = JSON.stringify({ ...(detail as object), paths: kept, truncated: paths.length - kept.length }); }
    }
    if (det.length > 4096) refuse('invalid');
    d.prepare('INSERT INTO mission_escalations (id, run_id, task_id, kind, category, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, runId, taskId, kind, category, det, now());
    if (!taskId) return { id, stop: [] };
    const run = loadRun(d, runId);
    parkTask(d, run, taskId, kind === 'question' ? 'question-' + (category ?? 'unknown') : kind === 'finding' ? 'escalate' : kind, key + ':park');
    // code review M2: a pending launch (intent) is stopped too, and a parked task's intent can no longer launch (transitionAttempt)
    const stop = (d.prepare("SELECT id FROM mission_attempts WHERE run_id = ? AND task_id = ? AND state IN ('intent', 'launched')").all(runId, taskId) as { id: string }[]).map((r) => r.id);
    return { id, stop };
  };
  /** V1M-T15a review H3: a check of other bytes than the measured resolution's makes the tier large for good. */
  const driftLatch = (d: DatabaseSync, runId: string, taskId: string, snapshot: unknown) => {
    const res = d.prepare('SELECT snapshot_digest FROM mission_resolutions WHERE run_id = ? AND task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(runId, taskId) as { snapshot_digest: string } | undefined;
    if (res && snapshot !== res.snapshot_digest) latch(d, runId, taskId, 'resolution-drift');
  };
  const latch = (d: DatabaseSync, runId: string, taskId: string, reason: string) => {
    if (!d.prepare('SELECT 1 FROM mission_tier_latch WHERE run_id = ? AND task_id = ?').get(runId, taskId)) d.prepare('INSERT INTO mission_tier_latch (run_id, task_id, reason, created_at) VALUES (?, ?, ?, ?)').run(runId, taskId, reason.slice(0, 256), now());
  };

  /** V1M-T15a (design D, review M5): the stored grant's review limits and reviewer identity, read here (grant.ts imports this module);
   *  the bytes are re-hashed; anything missing or malformed is null and the caller refuses. */
  const grantOf = (d: DatabaseSync, run: RunRow): { rounds: number; retries: number; reviewers: string[]; reviewerContract: string; actions: string[]; inputsDigest: unknown } | null => {
    if (!run.grant_digest) return null;
    const r = d.prepare("SELECT content FROM mission_snapshots WHERE digest = ? AND kind = 'policy'").get(run.grant_digest) as { content: Uint8Array } | undefined; // XAIBO-PROD-673 review 3
    if (!r || sha(r.content) !== run.grant_digest) return null;
    try {
      const g = JSON.parse(new TextDecoder().decode(r.content)) as { runId?: unknown; inputsDigest?: unknown; limits?: { rounds?: unknown; retries?: unknown }; principals?: { reviewer?: unknown }; contracts?: { reviewer?: unknown }; actions?: unknown };
      const rounds = g.limits?.rounds, retries = g.limits?.retries, reviewers = g.principals?.reviewer, contract = g.contracts?.reviewer;
      if (g.runId !== run.id || !Number.isSafeInteger(rounds) || (rounds as number) < 1 || !Number.isSafeInteger(retries) || (retries as number) < 0
        || !Array.isArray(reviewers) || !reviewers.every((x) => typeof x === 'string') || typeof contract !== 'string' || !HEX64.test(contract)) return null;
      return { rounds: rounds as number, retries: retries as number, reviewers: reviewers as string[], reviewerContract: contract, actions: Array.isArray(g.actions) ? g.actions.filter((x): x is string => typeof x === 'string') : [], inputsDigest: g.inputsDigest };
    } catch { return null; }
  };
  /** XAIBO-PROD-663: the retry conditions endAttempt checks (store record, grant, n, one per task). */
  const retryAllowed = (d: DatabaseSync, run: RunRow, taskId: string, attemptId: string): boolean => {
    if (loadTask(d, run.id, taskId) !== 'running') return false;
    const g = grantOf(d, run);
    const n = (d.prepare('SELECT n FROM mission_attempts WHERE id = ?').get(attemptId) as { n: number } | undefined)?.n;
    if (!g || !g.actions.includes('retry') || n === undefined || n > g.retries) return false;
    const rows = (d.prepare("SELECT command_id AS id, detail FROM mission_journal WHERE run_id = ? AND kind = 'finding' AND subject = ?").all(run.id, taskId) as { id: string; detail: string | null }[])
      .filter((r) => { try { return (JSON.parse(r.detail ?? '{}') as { action?: unknown }).action === 'retry'; } catch { return false; } });
    // code review L4: several findings of this attempt may all have recorded 'retry'; it still gets its one retry, but never when an
    // earlier attempt already had one
    const mine = (id: string) => id.startsWith('finding:' + attemptId + ':') && /:R[234]$/.test(id);
    return rows.some((r) => mine(r.id)) && rows.every((r) => mine(r.id));
  };
  /** A session any attempt or review (task or candidate) already used. */
  const sessionUsed = (d: DatabaseSync, s: string) => !!(d.prepare('SELECT 1 FROM mission_attempts WHERE session = ?').get(s) || d.prepare('SELECT 1 FROM mission_reviews WHERE session = ?').get(s)
    || d.prepare('SELECT 1 FROM mission_candidate_reviews WHERE session = ?').get(s));
  /** V1M-T15a review L11: retries spent (a review could not be had): the task parks for the owner instead of waiting with its claims. */
  const parkReviewFailed = (runId: string, taskId: string, key: string) => act('review-failed:' + key, { kind: 'review-failed', runId, taskId, key }, (d) => {
    const run = loadRun(d, runId);
    if (loadTask(d, run.id, taskId) === 'awaiting-evidence') parkTask(d, run, taskId, 'review-failed', 'review-failed:' + key + ':park');
    return { value: 'parked', runId: run.id, kind: 'task', subject: taskId, actor: 'service', detail: JSON.stringify({ reason: 'review-failed' }) };
  });
  /** V1M-T15a: one candidate review row (identity, binding, state). */
  type CandRow = { run_id: string; integration_id: string; candidate_head: string; snapshot_digest: string; check_id: string; diff_sha: string; principal: string; session: string; agent: string; state: string; launched_at: number | null };
  const chainAuthors = (d: DatabaseSync, runId: string, integrationId: string) => d.prepare(`SELECT a.principal, a.session, a.agent FROM mission_integration_steps s JOIN mission_attempts a ON a.run_id = ? AND a.task_id = s.task_id
    WHERE s.integration_id = ?`).all(runId, integrationId) as { principal: string; session: string | null; agent: string | null }[];
  /** V1M-T12 code review M-1: integration writes need a running, unlatched run, like every other launch path. */
  const integrationRun = (d: DatabaseSync, runId: string) => { const run = loadRun(d, runId); if (latched.has(run.id)) refuse('stopped'); if (run.state !== 'running') refuse('not-running'); return run; };
  /** Review H3 / code review M-7: work started on one of an ended chain's commits parks for the owner. */
  const parkBuiltOn = (d: DatabaseSync, runId: string, integrationId: string, key: string) => {
    const run = loadRun(d, runId);
    const built = d.prepare(`SELECT DISTINCT w.task_id AS t FROM mission_worktrees w JOIN mission_integration_steps s ON s.integration_id = ? AND s.commit_id = w.base
      WHERE w.run_id = ?`).all(integrationId, runId) as { t: string }[];
    for (const { t } of built) parkTask(d, run, t, 'base-invalidated', key + ':park:' + t);
  };
  /** Ended launches whose spend or tokens are not fully known (grace candidates), plus restart intents, minus acknowledged ones. */
  const coverageLaunches = (runId: string): string[] => read(() => {
    const ids = (db.prepare(`SELECT a.id FROM mission_attempts a LEFT JOIN mission_usage u ON u.launch_id = a.id WHERE a.run_id = ? AND a.pid IS NOT NULL AND a.state IN ('ended', 'abandoned')
        AND (u.launch_id IS NULL OR u.coverage != 'full' OR u.token_coverage != 'full')
      UNION ALL SELECT r.id FROM mission_review_launches r LEFT JOIN mission_usage u ON u.launch_id = r.id WHERE r.run_id = ? AND r.launched_at IS NOT NULL AND r.state IN ('ended', 'abandoned')
        AND (u.launch_id IS NULL OR u.coverage != 'full' OR u.token_coverage != 'full')
      UNION ALL SELECT subject FROM mission_journal WHERE run_id = ? AND kind = 'restart-intent'`).all(runId, runId, runId) as { id: string }[]).map((r) => r.id);
    const acked = new Set((db.prepare("SELECT detail FROM mission_journal WHERE run_id = ? AND kind = 'resume'").all(runId) as { detail: string | null }[])
      .flatMap((r) => { const a = bodyOf(r.detail)?.acknowledged; return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : []; }));
    return [...new Set(ids)].filter((id) => !acked.has(id)); // XAIBO-PROD-675 (code review 2): one gap counts once
  }, []);

  const runSpend = (runId: string) => {
    return read(() => {
      const launches = db.prepare(`SELECT id, state FROM mission_attempts WHERE run_id = ? AND pid IS NOT NULL
        UNION ALL SELECT id, state FROM mission_review_launches WHERE run_id = ? AND launched_at IS NOT NULL`).all(runId, runId) as { id: string; state: string }[];
      const rows = new Map((db.prepare('SELECT launch_id, tokens, token_coverage, amount_usd, coverage, gaps FROM mission_usage WHERE run_id = ?').all(runId) as
        { launch_id: string; tokens: string; token_coverage: string; amount_usd: number | null; coverage: string; gaps: string }[]).map((r) => [r.launch_id, r]));
      const tokens: Tokens = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
      const gaps = new Set<string>();
      let amount = 0, known = false, recorded = 0, running = 0, unpriced = 0, tokenGap = false, tokensKnown = 0;
      for (const l of launches) {
        const u = rows.get(l.id);
        if (!u) {
          unpriced++; // code review M-2: every launch with unknown spend, so T11 can reserve its cap
          if (l.state === 'launched') { running++; gaps.add('launch-running'); } else gaps.add('launch-unrecorded');
          for (const k of TOKEN_KEYS) tokens[k] = null;
          tokenGap = true;
          continue;
        }
        recorded++;
        if (u.amount_usd !== null) { amount += u.amount_usd; known = true; } else unpriced++;
        if (u.coverage !== 'full') for (const g of JSON.parse(u.gaps) as string[]) gaps.add(g);
        const t = JSON.parse(u.tokens) as (number | null)[];
        TOKEN_KEYS.forEach((k, i) => { tokens[k] = tokens[k] === null || t[i] === null ? null : tokens[k]! + t[i]!; tokensKnown += t[i] ?? 0; });
        if (u.token_coverage !== 'full') tokenGap = true;
      }
      // V1M-T11 review M5(e): an intent abandoned at restart may have spawned; its spend is unknown, never zero
      const restartIntents = (db.prepare("SELECT count(*) AS n FROM mission_journal WHERE run_id = ? AND kind = 'restart-intent'").get(runId) as { n: number }).n;
      if (restartIntents) { gaps.add('restart-intent'); unpriced += restartIntents; tokenGap = true; }
      return {
        amountUsd: known ? amount : null, tokensKnown, coverage: (!known ? 'unavailable' : gaps.size ? 'partial' : 'full') as 'full' | 'partial' | 'unavailable',
        gaps: [...gaps].sort(), tokens, tokenCoverage: (!launches.length ? 'unavailable' : tokenGap ? 'partial' : 'full') as 'full' | 'partial' | 'unavailable',
        launches: launches.length, recorded, running, unpriced,
      };
    }, { amountUsd: null, coverage: 'unavailable' as const, gaps: ['halted'], tokens: { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null } as Tokens, tokenCoverage: 'unavailable' as const, launches: 0, recorded: 0, running: 0, unpriced: 0, tokensKnown: 0 });
  };

  /** V1M-T10: each task's facts, kept separate; only journal evidence sets checked or reviewed (never success text, exit 0 or a
   *  result). blocked reads the reason of the task's latest park (review H1); publication facts belong to T12. */
  const taskFacts = (runId: string) => {
    return read(() => (db.prepare('SELECT task_id, state FROM mission_tasks WHERE run_id = ? ORDER BY task_id').all(runId) as { task_id: string; state: TaskState }[]).map((t) => {
      const a = db.prepare('SELECT id, state FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(runId, t.task_id) as { id: string; state: string } | undefined;
      const ev = a ? db.prepare('SELECT kind, validity FROM mission_evidence WHERE attempt_id = ?').all(a.id) as { kind: string; validity: string }[] : [];
      const checked = ev.some((e) => e.kind === 'check' && e.validity === 'valid');
      const park = t.state === 'parked' ? db.prepare("SELECT detail FROM mission_journal WHERE run_id = ? AND kind = 'task' AND subject = ? AND to_state = 'parked' ORDER BY seq DESC LIMIT 1").get(runId, t.task_id) as { detail: string | null } | undefined : undefined;
      const reason = bodyOf(park?.detail ?? null)?.reason;
      return {
        taskId: t.task_id, state: t.state, endedUnverified: a?.state === 'ended' && !checked, checked,
        reviewed: ev.some((e) => e.kind === 'review' && e.validity === 'valid'), invalidated: ev.some((e) => e.validity !== 'valid'),
        blocked: t.state === 'parked' ? (typeof reason === 'string' ? reason : 'unknown') : null, published: 'unavailable' as const,
      };
    }), []);
  };

  /** V1M-T10 (review H1, L8, M10; EC-125, M19): complete only when every task is verified with currently valid evidence; merge
   *  eligible only when, in addition, every task's approval is cross-family (unknown = same), nothing is blocked and the run never
   *  had an escalation (escalations block automatic merge permanently for the run). */
  const runCompletion = (runId: string) => {
    const facts = taskFacts(runId);
    const spend = runSpend(runId);
    return read(() => {
      let complete = facts.length > 0, cross = facts.length > 0;
      for (const f of facts) {
        const a = db.prepare('SELECT id FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(runId, f.taskId) as { id: string } | undefined;
        const pick = (kind: string) => a ? db.prepare("SELECT id, body FROM mission_evidence WHERE attempt_id = ? AND kind = ? AND validity = 'valid' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(a.id, kind) as { id: string; body: string | null } | undefined : undefined;
        const review = pick('review'); // code review L-7: the check the approval is bound to, not merely the latest one
        const checkId = bodyOf(review?.body ?? null)?.checkEvidenceId;
        if (f.state !== 'verified' || !review || typeof checkId !== 'string' || !verifiable(db, runId, f.taskId, [checkId, review.id])) complete = false;
        if (bodyOf(review?.body ?? null)?.sameFamily !== false) cross = false;
      }
      const latchedTier = !!db.prepare('SELECT 1 FROM mission_tier_latch WHERE run_id = ?').get(runId); // V1M-T13 review M1
      const escalated = !!db.prepare('SELECT 1 FROM mission_escalations WHERE run_id = ?').get(runId) // V1M-T13: monotonic
        || !!db.prepare("SELECT 1 FROM mission_reviews WHERE run_id = ? AND verdict = 'escalate'").get(runId)
        || !!db.prepare("SELECT 1 FROM mission_candidate_reviews WHERE run_id = ? AND verdict = 'escalate'").get(runId)
        || (db.prepare("SELECT detail FROM mission_journal WHERE run_id = ? AND kind = 'task' AND to_state = 'parked'").all(runId) as { detail: string | null }[])
          .some((r) => { const x = bodyOf(r.detail)?.reason; return x === 'escalate' || x === 'rounds'; });
      const blocking = facts.filter((f) => f.blocked !== null).map((f) => ({ taskId: f.taskId, reason: f.blocked! }));
      return { complete: complete && !blocking.length, mergeEligible: complete && cross && !blocking.length && !escalated && !latchedTier, escalated, blocking, spend };
    }, { complete: false, mergeEligible: false, escalated: false, blocking: [] as { taskId: string; reason: string }[], spend });
  };

  return {
    get halted() { return halted; },
    halt,

    /** V1M-T02: inputsDigest names an existing artifact snapshot and is written in the same transaction. */
    createRun(c: { commandId: string; repoKey: string; root: string; taskIds: string[]; inputsDigest?: string }): Result<{ missionId: string; runId: string }> {
      if (!text(c.repoKey) || !text(c.root) || !ids(c.taskIds) || (c.inputsDigest !== undefined && !(typeof c.inputsDigest === 'string' && HEX64.test(c.inputsDigest)))) return INVALID;
      return act(c.commandId, { kind: 'createRun', repoKey: c.repoKey, root: c.root, taskIds: c.taskIds, inputsDigest: c.inputsDigest ?? null }, (d) => {
        if (c.inputsDigest !== undefined && !d.prepare("SELECT 1 FROM mission_snapshots WHERE digest = ? AND kind = 'artifact'").get(c.inputsDigest)) refuse('invalid');
        const missionId = newId();
        const runId = newId();
        const t = now();
        d.prepare('INSERT INTO missions (id, schema_version, repo_key, root, created_at) VALUES (?, ?, ?, ?, ?)').run(missionId, MISSION_SCHEMA, c.repoKey, c.root, t);
        d.prepare("INSERT INTO mission_runs (id, mission_id, schema_version, state, inputs_digest, created_at, updated_at) VALUES (?, ?, ?, 'draft', ?, ?, ?)").run(runId, missionId, MISSION_SCHEMA, c.inputsDigest ?? null, t, t);
        const task = d.prepare("INSERT INTO mission_tasks (run_id, task_id, state, updated_at) VALUES (?, ?, 'pending', ?)");
        for (const id of c.taskIds) task.run(runId, id, t);
        return { value: { missionId, runId }, runId, kind: 'run', subject: runId, from: null, to: 'draft', actor: 'service' };
      });
    },

    transitionRun(c: { commandId: string; runId: string; to: RunState; actor: Sys; reason?: string }): Result<RunState> {
      if (!isSys(c.actor) || !RUN_STATES.includes(c.to) || (c.reason !== undefined && !text(c.reason, MAX_REASON))) return INVALID;
      return act(c.commandId, { kind: 'run', runId: c.runId, to: c.to, actor: c.actor, reason: c.reason ?? null }, (d) => {
        const run = loadRun(d, c.runId);
        allow('run', run, run.state, c.to, c.actor);
        if (c.to === 'completed' && (d.prepare("SELECT count(*) AS n FROM mission_tasks WHERE run_id = ? AND state != 'verified'").get(run.id) as { n: number }).n) refuse('evidence');
        // XAIBO-PROD-655 (V1M-T15j review H1): and the run's latest integration is prepared with steps covering every task
        if (c.to === 'completed') {
          const last = d.prepare('SELECT id, state FROM mission_integrations WHERE run_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(run.id) as { id: string; state: string } | undefined;
          const missing = last ? (d.prepare('SELECT count(*) AS n FROM mission_tasks t WHERE t.run_id = ? AND NOT EXISTS (SELECT 1 FROM mission_integration_steps s WHERE s.integration_id = ? AND s.task_id = t.task_id)').get(run.id, last.id) as { n: number }).n : 1;
          if (last?.state !== 'prepared' || missing) refuse('evidence');
        }
        setRun(d, run.id, c.to, c.reason ?? null);
        // V1M-T06 review M8: a run that ended holds no claims
        if (c.to === 'stopped' || c.to === 'completed' || (c.to === 'failed' && !liveAttempts(d, run.id))) d.prepare('UPDATE mission_claims SET released_at = ? WHERE run_id = ? AND released_at IS NULL').run(now(), run.id);
        return { value: c.to, runId: run.id, kind: 'run', subject: run.id, from: run.state, to: c.to, actor: c.actor, ...(c.reason ? { detail: JSON.stringify({ reason: c.reason }) } : {}) };
      });
    },

    /** Review H1: the only widening path for a run. draft -> approved binds the grant digest once; later owner edges must
     *  present it; resume is refused while any attempt of the run is unreconciled (review M6). */
    ownerTransitionRun(c: { commandId: string; runId: string; to: RunState; approval: Approval }): Result<RunState> {
      if (!RUN_STATES.includes(c.to) || !approvalOk(c.approval)) return INVALID;
      const { approvalId, grantDigest, inputsDigest } = c.approval;
      return act(c.commandId, { kind: 'ownerRun', runId: c.runId, to: c.to, approvalId, grantDigest, inputsDigest: inputsDigest ?? null }, (d) => {
        const run = loadRun(d, c.runId);
        allow('run', run, run.state, c.to, 'owner');
        if (latched.has(run.id)) refuse('stopped');
        // V1M-T02 (security review H1): no grant without immutable inputs, and only for the inputs the owner reviewed
        if (run.state === 'draft' && (run.inputs_digest === null || inputsDigest === undefined)) refuse('invalid');
        if (run.state === 'draft' && run.inputs_digest !== inputsDigest) refuse('conflict');
        if (run.state === 'draft') {
          // XAIBO-PROD-673 (D-M-14 item 5): the grant is stored, re-hashes, parses, and names this run and the reviewed inputs
          if (grantOf(d, { ...run, grant_digest: grantDigest })?.inputsDigest !== inputsDigest) refuse('invalid');
          d.prepare('UPDATE mission_runs SET grant_digest = ? WHERE id = ?').run(grantDigest, run.id);
        } else if (run.grant_digest !== grantDigest) refuse('conflict');
        if (c.to === 'running' && liveAttempts(d, run.id)) refuse('busy');
        setRun(d, run.id, c.to, null);
        return { value: c.to, runId: run.id, kind: 'run', subject: run.id, from: run.state, to: c.to, actor: 'owner', approvalId };
      });
    },

    transitionTask(c: { commandId: string; runId: string; taskId: string; to: TaskState; actor: Sys; evidence?: string[]; reason?: string }): Result<TaskState> {
      // code review H2: only claim() makes a task claimed; L9: at most 64 typed evidence ids
      if (!isSys(c.actor) || !TASK_STATES.includes(c.to) || c.to === 'claimed' || !str(c.taskId)
        || (c.evidence !== undefined && !(Array.isArray(c.evidence) && c.evidence.length <= MAX_EVIDENCE && c.evidence.every(str)))
        || (c.reason !== undefined && (c.to !== 'parked' || !REASON.test(c.reason)))) return INVALID;
      return act(c.commandId, { kind: 'task', runId: c.runId, taskId: c.taskId, to: c.to, actor: c.actor, evidence: c.evidence ?? null, reason: c.reason ?? null }, (d) => {
        const run = loadRun(d, c.runId);
        const from = loadTask(d, run.id, c.taskId);
        allow('task', run, from, c.to, c.actor);
        if (c.to === 'verified' && !verifiable(d, run.id, c.taskId, c.evidence)) refuse('evidence');
        if (from === 'awaiting-evidence' && c.to === 'ready') refuse('invalid'); // V1M-T08 code review H-2: only decideRound counts a round
        if (from === 'verified' && c.to === 'parked') refuse('invalid'); // V1M-T13 code review M1: only an escalation parks verified work
        // V1M-T06 review H2: every exit from claimed releases its claims in this transaction; parking or failing later work releases
        // them once no attempt is live
        if (from === 'claimed' && (c.to === 'ready' || c.to === 'parked' || c.to === 'failed')) { if (liveAttempts(d, run.id, c.taskId)) refuse('busy'); releaseClaims(d, run.id, c.taskId); }
        else if ((c.to === 'parked' || c.to === 'failed') && !liveAttempts(d, run.id, c.taskId)) releaseClaims(d, run.id, c.taskId);
        setTask(d, run.id, c.taskId, c.to);
        return { value: c.to, runId: run.id, kind: 'task', subject: c.taskId, from, to: c.to, actor: c.actor, ...(c.evidence || c.to === 'parked' ? { detail: JSON.stringify({ ...(c.evidence ? { evidence: c.evidence } : {}), ...(c.to === 'parked' ? { reason: c.reason ?? 'service' } : {}) }) } : {}) };
      });
    },

    ownerTransitionTask(c: { commandId: string; runId: string; taskId: string; to: TaskState; approval: Approval }): Result<TaskState> {
      if (!TASK_STATES.includes(c.to) || !str(c.taskId) || !approvalOk(c.approval)) return INVALID;
      const { approvalId, grantDigest } = c.approval;
      return act(c.commandId, { kind: 'ownerTask', runId: c.runId, taskId: c.taskId, to: c.to, approvalId, grantDigest }, (d) => {
        const run = loadRun(d, c.runId);
        const from = loadTask(d, run.id, c.taskId);
        allow('task', run, from, c.to, 'owner');
        if (run.grant_digest === null || run.grant_digest !== grantDigest) refuse('conflict');
        // V1M-T06 code review M-1: never unpark a task whose attempt still runs; leftover claims go before it can be claimed again
        if (from === 'parked' && c.to === 'ready') {
          if (liveAttempts(d, run.id, c.taskId)) refuse('busy');
          // V1M-T13 review L6: a blocked dependent stays parked while what it depends on is parked for a conflict
          const blocks = (d.prepare("SELECT detail FROM mission_escalations WHERE run_id = ? AND kind = 'blocked-dependency'").all(run.id) as { detail: string }[])
            .map((r) => bodyOf(r.detail)).filter((b) => b?.taskId === c.taskId).map((b) => String(b!.dependsOn));
          if (blocks.some((dep) => loadTask(d, run.id, dep) === 'parked')) refuse('blocked');
          releaseClaims(d, run.id, c.taskId);
        }
        setTask(d, run.id, c.taskId, c.to);
        return { value: c.to, runId: run.id, kind: 'task', subject: c.taskId, from, to: c.to, actor: 'owner', approvalId, ...(c.to === 'parked' ? { detail: JSON.stringify({ reason: 'owner' }) } : {}) };
      });
    },

    /** ready -> claimed with every canonical key, all or nothing; one active owner per (repository, key) across missions. */
    /** V1M-T06 (XAIBO-PROD-637, review M3/M9/L2/L5): a key conflicts with any active claim of the repository by ancestry, in this
     *  transaction; "//target/" keys are reserved for integration; repoKey (when given) must be the run's; workers bounds the
     *  run's claimed and running tasks. */
    claim(c: { commandId: string; runId: string; taskId: string; paths: string[]; repoKey?: string; workers?: number }): Result<number> {
      if (!str(c.taskId) || !Array.isArray(c.paths) || c.paths.length === 0 || c.paths.length > MAX_ITEMS
        || !c.paths.every((p) => text(p) && !p.startsWith('/')) || new Set(c.paths).size !== c.paths.length
        || (c.repoKey !== undefined && !text(c.repoKey)) || (c.workers !== undefined && !(Number.isSafeInteger(c.workers) && c.workers >= 1))) return INVALID;
      return act(c.commandId, { kind: 'claim', runId: c.runId, taskId: c.taskId, paths: c.paths, repoKey: c.repoKey ?? null, workers: c.workers ?? null }, (d) => {
        const run = loadRun(d, c.runId);
        const from = loadTask(d, run.id, c.taskId);
        allow('task', run, from, 'claimed', 'service');
        // code review M3: the run's own repository, never a caller-supplied key
        const { repo_key: repoKey } = d.prepare('SELECT m.repo_key FROM missions m JOIN mission_runs r ON r.mission_id = m.id WHERE r.id = ?').get(run.id) as { repo_key: string };
        if (c.repoKey !== undefined && c.repoKey !== repoKey) refuse('invalid'); // code review L-2: a wiring error, not a conflict
        const active = d.prepare('SELECT path FROM mission_claims WHERE repo_key = ? AND released_at IS NULL').all(repoKey) as { path: string }[];
        if (c.paths.some((p) => active.some((a) => claimConflict(p, a.path)))) refuse('conflict');
        if (c.workers !== undefined && (d.prepare("SELECT count(*) AS n FROM mission_tasks WHERE run_id = ? AND state IN ('claimed', 'running')").get(run.id) as { n: number }).n >= c.workers) refuse('busy');
        const add = d.prepare('INSERT INTO mission_claims (repo_key, path, run_id, task_id, claimed_at) VALUES (?, ?, ?, ?, ?)');
        for (const p of c.paths) add.run(repoKey, p, run.id, c.taskId, now());
        setTask(d, run.id, c.taskId, 'claimed');
        return { value: c.paths.length, runId: run.id, kind: 'claim', subject: c.taskId, from, to: 'claimed', actor: 'service' };
      });
    },

    /** Review L12: never while the task has an intent or launched attempt. */
    release(c: { commandId: string; runId: string; taskId: string }): Result<number> {
      if (!str(c.taskId)) return INVALID;
      return act(c.commandId, { kind: 'release', runId: c.runId, taskId: c.taskId }, (d) => {
        const run = loadRun(d, c.runId);
        loadTask(d, run.id, c.taskId);
        if (liveAttempts(d, run.id, c.taskId)) refuse('busy');
        return { value: releaseClaims(d, run.id, c.taskId), runId: run.id, kind: 'release', subject: c.taskId, actor: 'service' };
      });
    },

    /** The launch intent: committed before any execution may start; the attempt id exists only after COMMIT. */
    /** V1M-T06 review H1/H4: needs the task's active claims; scope (the exact write allowlist) is stored write-once. */
    recordIntent(c: { commandId: string; runId: string; taskId: string; principal: string; worktree: string; contractDigest: string; scope?: string; agent?: string }): Result<{ attemptId: string; n: number }> {
      if (!str(c.taskId) || !text(c.principal, 128) || !text(c.worktree) || !HEX64.test(c.contractDigest) || (c.scope !== undefined && !text(c.scope, 65536)) || (c.agent !== undefined && !AGENT.test(c.agent))) return INVALID;
      return act(c.commandId, { kind: 'intent', runId: c.runId, taskId: c.taskId, principal: c.principal, worktree: c.worktree, contractDigest: c.contractDigest, scope: c.scope ?? null, agent: c.agent ?? null }, (d) => {
        const run = loadRun(d, c.runId);
        if (loadTask(d, run.id, c.taskId) !== 'claimed') refuse('invalid');
        if (!d.prepare('SELECT 1 FROM mission_claims WHERE run_id = ? AND task_id = ? AND released_at IS NULL').get(run.id, c.taskId)) refuse('invalid');
        if (latched.has(run.id)) refuse('stopped');
        if (run.state !== 'running') refuse('not-running');
        if (liveAttempts(d, run.id, c.taskId)) refuse('busy');
        const n = (d.prepare('SELECT coalesce(max(n), 0) + 1 AS n FROM mission_attempts WHERE run_id = ? AND task_id = ?').get(run.id, c.taskId) as { n: number }).n;
        const attemptId = newId();
        const t = now();
        d.prepare(`INSERT INTO mission_attempts (id, run_id, task_id, n, state, principal, worktree, contract_digest, scope, agent, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'intent', ?, ?, ?, ?, ?, ?, ?)`).run(attemptId, run.id, c.taskId, n, c.principal, c.worktree, c.contractDigest, c.scope ?? null, c.agent ?? null, t, t);
        return { value: { attemptId, n }, runId: run.id, kind: 'attempt', subject: attemptId, from: null, to: 'intent', actor: 'service' };
      });
    },

    transitionAttempt(c: { commandId: string; attemptId: string; to: AttemptState; actor: Sys; pid?: number; pidStart?: number; native?: string; session?: string }): Result<AttemptState> {
      const pos = (x: unknown) => Number.isSafeInteger(x) && (x as number) > 0;
      if (!isSys(c.actor) || !ATTEMPT_STATES.includes(c.to) || !str(c.attemptId) || (c.native !== undefined && !text(c.native, 64))
        || (c.to === 'launched' && !(pos(c.pid) && pos(c.pidStart))) || (c.session !== undefined && (c.to !== 'launched' || !text(c.session, 64)))) return INVALID;
      return act(c.commandId, { kind: 'attempt', attemptId: c.attemptId, to: c.to, actor: c.actor, pid: c.pid ?? null, pidStart: c.pidStart ?? null, native: c.native ?? null, session: c.session ?? null }, (d) => {
        const a = d.prepare('SELECT run_id, task_id, state, binding_digest FROM mission_attempts WHERE id = ?').get(c.attemptId) as { run_id: string; task_id: string; state: AttemptState; binding_digest: string | null } | undefined ?? refuse('not-found');
        const run = loadRun(d, a.run_id);
        allow('attempt', run, a.state, c.to, c.actor);
        if (c.to === 'launched' && !(typeof a.binding_digest === 'string' && HEX64.test(a.binding_digest))) refuse('binding'); // XAIBO-PROD-648 (T15b code review 5): never launched unbound
        if (c.to === 'launched' && loadTask(d, a.run_id, a.task_id) === 'parked') refuse('invalid'); // V1M-T13 code review M2
        // V1M-T10 review L7: an attempt session is unique and never a reviewer session
        if (c.session !== undefined && sessionUsed(d, c.session)) refuse('conflict'); // V1M-T15a code review 6: candidate reviewer sessions too
        if (c.to === 'launched') d.prepare('UPDATE mission_attempts SET state = ?, pid = ?, pid_start = ?, session = ?, updated_at = ? WHERE id = ?').run(c.to, c.pid!, c.pidStart!, c.session ?? null, now(), c.attemptId); // V1M-T08 code review M-1: the launch binds the session, write-once
        else d.prepare('UPDATE mission_attempts SET state = ?, native = coalesce(?, native), updated_at = ? WHERE id = ?').run(c.to, c.native ?? null, now(), c.attemptId);
        // V1M-T06 code review M-1: a parked or failed task's claims go with its last live attempt
        if ((c.to === 'ended' || c.to === 'abandoned') && !liveAttempts(d, a.run_id, a.task_id)) {
          const ts = loadTask(d, a.run_id, a.task_id);
          if (ts === 'parked' || ts === 'failed') releaseClaims(d, a.run_id, a.task_id);
          // re-review M-a: a run that ended with this attempt live releases everything once its last attempt is gone
          if (['stopped', 'completed', 'failed'].includes(run.state) && !liveAttempts(d, a.run_id)) d.prepare('UPDATE mission_claims SET released_at = ? WHERE run_id = ? AND released_at IS NULL').run(now(), a.run_id);
        }
        return { value: c.to, runId: run.id, kind: 'attempt', subject: c.attemptId, from: a.state, to: c.to, actor: c.actor };
      });
    },

    recordEvidence(c: { commandId: string; attemptId: string; kind: EvidenceKind; digest: string; body?: string }): Result<string> {
      if (!str(c.attemptId) || !EVIDENCE_KINDS.includes(c.kind) || !HEX64.test(c.digest) || (c.body !== undefined && !(text(c.body, MAX_BODY) && Buffer.byteLength(c.body) <= MAX_BODY))) return INVALID; // GM-4 a2: bytes
      return act(c.commandId, { kind: 'evidence', attemptId: c.attemptId, evidenceKind: c.kind, digest: c.digest, body: c.body ?? null }, (d) => {
        const a = d.prepare('SELECT run_id, state FROM mission_attempts WHERE id = ?').get(c.attemptId) as { run_id: string; state: AttemptState } | undefined ?? refuse('not-found');
        if (c.kind === 'check' && a.state !== 'ended') refuse('invalid'); // V1M-T09 review H1: checks only verify an attempt that has ended
        if (c.kind === 'review') refuse('invalid'); // V1M-T08 code review H-1: review evidence only from completeReview
        const run = loadRun(d, a.run_id);
        const id = newId();
        d.prepare("INSERT INTO mission_evidence (id, run_id, attempt_id, kind, validity, digest, body, created_at) VALUES (?, ?, ?, ?, 'valid', ?, ?, ?)")
          .run(id, run.id, c.attemptId, c.kind, c.digest, c.body ?? null, now());
        if (c.kind === 'check') driftLatch(d, run.id, (d.prepare('SELECT task_id FROM mission_attempts WHERE id = ?').get(c.attemptId) as { task_id: string }).task_id, bodyOf(c.body ?? null)?.snapshotDigest);
        return { value: id, runId: run.id, kind: 'evidence', subject: id, to: 'valid', actor: 'service' };
      });
    },

    /** V1M-T08 (XAIBO-PROD-640, review H3/M3): a review launch is journaled behind the dispatch gate; the author's principal and session
     *  come from the attempt row (principal, native session set at launch); the reviewer may share neither; one per (attempt, snapshot). */
    recordReviewIntent(c: { commandId: string; runId: string; taskId: string; attemptId: string; principal: string; session: string; contractDigest: string; snapshotDigest: string; promptSha: string; diffSha: string; retries?: number; agent?: string; bindingDigest?: string }): Result<string> {
      if (c.bindingDigest !== undefined && (typeof c.bindingDigest !== 'string' || !HEX64.test(c.bindingDigest))) return INVALID;
      if (!str(c.taskId) || !str(c.attemptId) || !text(c.principal, 128) || !text(c.session, 64) || ![c.contractDigest, c.snapshotDigest, c.promptSha, c.diffSha].every((x) => HEX64.test(x)) || (c.agent !== undefined && !AGENT.test(c.agent))) return INVALID;
      const res = act(c.commandId, { kind: 'review-intent', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        if (latched.has(run.id)) refuse('stopped');
        if (run.state !== 'running') refuse('not-running');
        if (loadTask(d, run.id, c.taskId) !== 'awaiting-evidence') refuse('invalid');
        const a = d.prepare('SELECT id, principal, session, state FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(run.id, c.taskId) as { id: string; principal: string; session: string | null; state: string } | undefined;
        if (!a || a.id !== c.attemptId || a.state !== 'ended' || !a.session) refuse('invalid');
        // V1M-T15a review M5: the reviewer runs as a principal and under the contract the grant names; its agent is the contract's
        const g = grantOf(d, run) ?? refuse('authority');
        if (!g.reviewers.includes(c.principal) || c.contractDigest !== g.reviewerContract) refuse('authority');
        if (c.agent !== undefined && c.agent !== REVIEWER_AGENT) refuse('invalid');
        if (sessionUsed(d, c.session)) refuse('conflict');
        // code review low: the reviewer is none of the run's authors, by principal or session
        if (d.prepare('SELECT 1 FROM mission_attempts WHERE run_id = ? AND (principal = ? OR session = ?)').get(run.id, c.principal, c.session)) refuse('conflict');
        if (d.prepare('SELECT 1 FROM mission_attempts WHERE session = ?').get(c.session)) refuse('conflict'); // V1M-T10 code review L-2: in any run
        // code review M-3: a review may be abandoned and relaunched at most 'retries' times per attempt (no shopping for an approval)
        const retries = Math.min(c.retries ?? g.retries, g.retries); // V1M-T15a design D: never above the grant
        if (!Number.isSafeInteger(retries) || retries < 0) refuse('invalid'); // re-review: NaN would disable the ceiling
        if ((d.prepare("SELECT count(*) AS n FROM mission_reviews WHERE attempt_id = ? AND state = 'abandoned'").get(c.attemptId) as { n: number }).n > retries) refuse('busy');
        const id = newId(), t = now();
        d.prepare(`INSERT INTO mission_reviews (id, run_id, task_id, attempt_id, principal, session, contract_digest, snapshot_digest, prompt_sha, diff_sha, state, agent, binding_digest, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'intent', ?, ?, ?, ?)`).run(id, run.id, c.taskId, c.attemptId, c.principal, c.session, c.contractDigest, c.snapshotDigest, c.promptSha, c.diffSha, REVIEWER_AGENT, c.bindingDigest ?? null, t, t);
        return { value: id, runId: run.id, kind: 'review', subject: id, from: null, to: 'intent', actor: 'service' };
      });
      if (!res.ok && res.code === 'busy') parkReviewFailed(c.runId, c.taskId, c.attemptId);
      return res;
    },

    /** V1M-T15a (D-M-08 blocker, review M5/L11): a candidate review is journaled before it launches, bound to the checked candidate (head,
     *  snapshot, check) and the reviewed diff; the reviewer is a grant principal under the grant's reviewer contract, none of the chain's
     *  authors, with a session never used before; abandon and relaunch are bounded by the grant's retries. */
    recordCandidateReviewIntent(c: { commandId: string; runId: string; integrationId: string; candidateHead: string; snapshotDigest: string; checkId: string; principal: string; session: string; contractDigest: string; promptSha: string; diffSha: string; retries?: number; bindingDigest?: string }): Result<string> {
      if (c.bindingDigest !== undefined && (typeof c.bindingDigest !== 'string' || !HEX64.test(c.bindingDigest))) return INVALID;
      if (!str(c.integrationId) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(c.candidateHead) || !str(c.checkId) || !text(c.principal, 128) || !text(c.session, 64) || ![c.snapshotDigest, c.contractDigest, c.promptSha, c.diffSha].every((x) => HEX64.test(x))
        || (c.retries !== undefined && (!Number.isSafeInteger(c.retries) || c.retries < 0))) return INVALID;
      return act(c.commandId, { kind: 'candidate-review-intent', ...c, commandId: undefined }, (d) => {
        const i = d.prepare('SELECT run_id, state, chain_head, snapshot_digest, check_body FROM mission_integrations WHERE id = ?').get(c.integrationId) as { run_id: string; state: string; chain_head: string; snapshot_digest: string | null; check_body: string | null } | undefined ?? refuse('not-found');
        if (i.run_id !== c.runId) refuse('evidence'); // code review 4: charged only to the integration's own run
        const run = integrationRun(d, i.run_id);
        if (i.state !== 'checked' || i.chain_head !== c.candidateHead || i.snapshot_digest !== c.snapshotDigest || bodyOf(i.check_body)?.checkId !== c.checkId) refuse('evidence');
        const g = grantOf(d, run) ?? refuse('authority');
        if (!g.reviewers.includes(c.principal) || c.contractDigest !== g.reviewerContract) refuse('authority');
        if (chainAuthors(d, run.id, c.integrationId).some((a) => a.principal === c.principal || a.session === c.session) || sessionUsed(d, c.session)) refuse('conflict');
        const tried = (d.prepare("SELECT count(*) AS n FROM mission_candidate_reviews WHERE integration_id = ? AND candidate_head = ? AND snapshot_digest = ? AND state = 'abandoned'").get(c.integrationId, c.candidateHead, c.snapshotDigest) as { n: number }).n;
        if (tried > Math.min(c.retries ?? g.retries, g.retries)) refuse('busy');
        const id = newId(), t = now();
        d.prepare(`INSERT INTO mission_candidate_reviews (id, run_id, integration_id, candidate_head, snapshot_digest, check_id, diff_sha, prompt_sha, contract_digest, principal, session, agent, state, binding_digest, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'intent', ?, ?, ?)`).run(id, run.id, c.integrationId, c.candidateHead, c.snapshotDigest, c.checkId, c.diffSha, c.promptSha, c.contractDigest, c.principal, c.session, REVIEWER_AGENT, c.bindingDigest ?? null, t, t);
        return { value: id, runId: run.id, kind: 'review', subject: id, from: null, to: 'intent', actor: 'service', detail: '{"candidate":true}' };
      });
    },

    transitionCandidateReview(c: { commandId: string; reviewId: string; to: 'launched' | 'abandoned' }): Result<string> {
      if (!str(c.reviewId) || (c.to !== 'launched' && c.to !== 'abandoned')) return INVALID;
      return act(c.commandId, { kind: 'candidate-review', reviewId: c.reviewId, to: c.to }, (d) => {
        const r = d.prepare('SELECT run_id, state FROM mission_candidate_reviews WHERE id = ?').get(c.reviewId) as { run_id: string; state: string } | undefined ?? refuse('not-found');
        if (!((r.state === 'intent' && (c.to === 'launched' || c.to === 'abandoned')) || (r.state === 'launched' && c.to === 'abandoned'))) refuse('invalid');
        if (c.to === 'launched') { const run = loadRun(d, r.run_id); if (latched.has(run.id)) refuse('stopped'); if (run.state !== 'running') refuse('not-running'); }
        d.prepare("UPDATE mission_candidate_reviews SET state = ?, launched_at = CASE WHEN ? = 'launched' THEN ? ELSE launched_at END, updated_at = ? WHERE id = ?").run(c.to, c.to, now(), now(), c.reviewId);
        return { value: c.to, runId: r.run_id, kind: 'review', subject: c.reviewId, from: r.state, to: c.to, actor: 'supervisor' };
      });
    },

    /** V1M-T15a: the family of a task review against its author, as the store computes it (the approval body must agree). */
    reviewFamily: (reviewId: string): boolean | null => read(() => {
      const r = db.prepare('SELECT r.agent AS reviewer, a.agent AS author FROM mission_reviews r JOIN mission_attempts a ON a.id = r.attempt_id WHERE r.id = ?').get(reviewId) as { reviewer: string | null; author: string | null } | undefined;
      return r ? sameFamily(r.author, r.reviewer) : null;
    }, null),

    transitionReview(c: { commandId: string; reviewId: string; to: 'launched' | 'abandoned' }): Result<string> {
      if (!str(c.reviewId) || (c.to !== 'launched' && c.to !== 'abandoned')) return INVALID;
      return act(c.commandId, { kind: 'review', reviewId: c.reviewId, to: c.to }, (d) => {
        const r = d.prepare('SELECT run_id, state FROM mission_reviews WHERE id = ?').get(c.reviewId) as { run_id: string; state: string } | undefined ?? refuse('not-found');
        const ok = (r.state === 'intent' && (c.to === 'launched' || c.to === 'abandoned')) || (r.state === 'launched' && c.to === 'abandoned');
        if (!ok) refuse('invalid');
        if (c.to === 'launched') { const run = loadRun(d, r.run_id); if (latched.has(run.id)) refuse('stopped'); if (run.state !== 'running') refuse('not-running'); } // code review M-2
        // V1M-T10 review H2: launched_at marks a review that really launched (it counts in run spend), write-once
        d.prepare("UPDATE mission_reviews SET state = ?, launched_at = CASE WHEN ? = 'launched' THEN ? ELSE launched_at END, updated_at = ? WHERE id = ?").run(c.to, c.to, now(), now(), c.reviewId);
        return { value: c.to, runId: r.run_id, kind: 'review', subject: c.reviewId, from: r.state, to: c.to, actor: 'supervisor' };
      });
    },

    /** The verdict. Only an approval on the snapshot of a still-valid check of the same attempt becomes review evidence (review H4);
     *  changes and escalate stay on the review row (L4). */
    completeReview(c: { commandId: string; reviewId: string; verdict: 'approve' | 'changes' | 'escalate'; findingsDigest: string; body?: string }): Result<{ evidenceId?: string }> {
      if (!str(c.reviewId) || !['approve', 'changes', 'escalate'].includes(c.verdict) || !HEX64.test(c.findingsDigest) || (c.body !== undefined && !(text(c.body, MAX_BODY) && Buffer.byteLength(c.body) <= MAX_BODY))
        || (c.verdict === 'approve') !== (c.body !== undefined)) return INVALID;
      return act(c.commandId, { kind: 'review-verdict', reviewId: c.reviewId, verdict: c.verdict, findingsDigest: c.findingsDigest, body: c.body ?? null }, (d) => {
        const r = d.prepare('SELECT run_id, attempt_id, snapshot_digest, state, agent FROM mission_reviews WHERE id = ?').get(c.reviewId) as { run_id: string; attempt_id: string; snapshot_digest: string; state: string; agent: string | null } | undefined ?? refuse('not-found');
        if (r.state !== 'launched' && !(r.state === 'intent' && c.verdict === 'escalate')) refuse('invalid'); // code review M-2: only a launched review has a verdict
        let evidenceId: string | undefined;
        if (c.verdict === 'approve') {
          const b = bodyOf(c.body!);
          // code review M-4: the body names its review, carries q39 false and binds the reviewed snapshot and check
          if (!b || b.reviewId !== c.reviewId || b.verdict !== 'approve' || b.q39 !== false || b.snapshotDigest !== r.snapshot_digest || typeof b.checkEvidenceId !== 'string') refuse('evidence');
          // V1M-T10 review M10: the store recomputes the family from the recorded agents; the body must agree
          const author = (d.prepare('SELECT agent FROM mission_attempts WHERE id = ?').get(r.attempt_id) as { agent: string | null } | undefined)?.agent ?? null;
          if (b!.sameFamily !== sameFamily(author, r.agent)) refuse('evidence');
          const chk = d.prepare("SELECT attempt_id, validity, body FROM mission_evidence WHERE id = ? AND kind = 'check'").get(b!.checkEvidenceId as string) as { attempt_id: string; validity: string; body: string | null } | undefined;
          if (!chk || chk.attempt_id !== r.attempt_id || chk.validity !== 'valid' || bodyOf(chk.body)?.snapshotDigest !== r.snapshot_digest) refuse('evidence');
          evidenceId = newId();
          d.prepare("INSERT INTO mission_evidence (id, run_id, attempt_id, kind, validity, digest, body, created_at) VALUES (?, ?, ?, 'review', 'valid', ?, ?, ?)")
            .run(evidenceId, r.run_id, r.attempt_id, sha(c.body!), c.body!, now());
        }
        d.prepare("UPDATE mission_reviews SET state = 'ended', verdict = ?, findings_digest = ?, updated_at = ? WHERE id = ?").run(c.verdict, c.findingsDigest, now(), c.reviewId);
        return { value: evidenceId ? { evidenceId } : {}, runId: r.run_id, kind: 'review', subject: c.reviewId, from: r.state, to: 'ended', actor: 'service', detail: c.verdict };
      });
    },

    /** Review M3: one transaction decides the round: rounds count reviewed attempts, attempts stay <= rounds * (1 + retries); revise
     *  returns the task to the scheduler (claims released), anything else parks it. */
    decideRound(c: { commandId: string; runId: string; taskId: string; attemptId: string; rounds: number; retries: number }): Result<'revise' | 'escalate' | 'stopped'> {
      if (!str(c.taskId) || !str(c.attemptId) || !Number.isSafeInteger(c.rounds) || c.rounds < 1 || !Number.isSafeInteger(c.retries) || c.retries < 0) return INVALID;
      return act(c.commandId, { kind: 'round', runId: c.runId, taskId: c.taskId, attemptId: c.attemptId, rounds: c.rounds, retries: c.retries }, (d) => {
        const run = loadRun(d, c.runId);
        if (loadTask(d, run.id, c.taskId) !== 'awaiting-evidence') refuse('invalid');
        const latest = d.prepare('SELECT id FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(run.id, c.taskId) as { id: string } | undefined;
        if (latest?.id !== c.attemptId) refuse('conflict');
        // V1M-T15a (D-M-09 item 2): rounds and retries never above the stored grant
        const g = grantOf(d, run) ?? refuse('authority');
        const rounds = Math.min(c.rounds, g.rounds), retries = Math.min(c.retries, g.retries);
        const v = (d.prepare("SELECT verdict FROM mission_reviews WHERE attempt_id = ? AND state = 'ended' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(c.attemptId) as { verdict: string } | undefined)?.verdict;
        if (v !== 'changes' && v !== 'escalate') refuse('invalid');
        const reviewed = (d.prepare("SELECT count(*) AS n FROM mission_reviews WHERE run_id = ? AND task_id = ? AND state = 'ended' AND verdict = 'changes'").get(run.id, c.taskId) as { n: number }).n;
        const attempts = (d.prepare('SELECT count(*) AS n FROM mission_attempts WHERE run_id = ? AND task_id = ?').get(run.id, c.taskId) as { n: number }).n;
        // V1M-T10 review L9 / carried T08: a Stop parks with reason 'stopped' (never an escalation); a paused run decides after resume
        const stopped = latched.has(run.id);
        if (!stopped && run.state !== 'running') refuse('not-running');
        const exhausted = !(reviewed < rounds && attempts < rounds * (1 + retries));
        const revise = !stopped && v === 'changes' && !exhausted;
        const to: TaskState = revise ? 'ready' : 'parked';
        allow('task', run, 'awaiting-evidence', to, 'service');
        if (!liveAttempts(d, run.id, c.taskId)) releaseClaims(d, run.id, c.taskId);
        setTask(d, run.id, c.taskId, to);
        // V1M-T10 review H1: every park records its reason; escalate and rounds block automatic merge for the rest of the run, and a
        // Stop never hides either (code review info)
        const reason = revise ? undefined : v === 'escalate' ? 'escalate' : exhausted ? 'rounds' : 'stopped';
        const value = revise ? 'revise' as const : reason === 'stopped' ? 'stopped' as const : 'escalate' as const;
        return { value, runId: run.id, kind: 'task', subject: c.taskId, from: 'awaiting-evidence', to, actor: 'service', ...(reason ? { detail: JSON.stringify({ reason }) } : {}) };
      });
    },

    /** Review H4: a verified task whose evidence is invalidated returns to awaiting-evidence in the same transaction. */
    invalidateEvidence(c: { commandId: string; evidenceId: string; reason: string }): Result<'invalidated'> {
      if (!str(c.evidenceId) || !text(c.reason, MAX_REASON)) return INVALID;
      return act(c.commandId, { kind: 'invalidate', evidenceId: c.evidenceId, reason: c.reason }, (d) => {
        const e = d.prepare('SELECT run_id, attempt_id, validity FROM mission_evidence WHERE id = ?').get(c.evidenceId) as { run_id: string; attempt_id: string; validity: string } | undefined ?? refuse('not-found');
        const run = loadRun(d, e.run_id);
        if (e.validity === 'valid') d.prepare("UPDATE mission_evidence SET validity = 'invalidated', invalidated_at = ? WHERE id = ?").run(now(), c.evidenceId);
        const { task_id: taskId } = d.prepare('SELECT task_id FROM mission_attempts WHERE id = ?').get(e.attempt_id) as { task_id: string };
        const reopened = loadTask(d, run.id, taskId) === 'verified';
        if (reopened) setTask(d, run.id, taskId, 'awaiting-evidence');
        return { value: 'invalidated' as const, runId: run.id, kind: 'evidence', subject: c.evidenceId, from: e.validity, to: 'invalidated', actor: 'service',
          detail: JSON.stringify({ reason: c.reason, ...(reopened ? { reopened: taskId } : {}) }) };
      });
    },

    recordCheckpoint(c: { commandId: string; runId: string; digest: string; outcome: 'written' | 'failed' }): Result<number> {
      if (!HEX64.test(c.digest) || (c.outcome !== 'written' && c.outcome !== 'failed')) return INVALID;
      return act(c.commandId, { kind: 'checkpoint', runId: c.runId, digest: c.digest, outcome: c.outcome }, (d) => {
        const run = loadRun(d, c.runId);
        const seq = (d.prepare('SELECT coalesce(max(seq), 0) + 1 AS n FROM mission_checkpoints WHERE run_id = ?').get(run.id) as { n: number }).n;
        d.prepare('INSERT INTO mission_checkpoints (run_id, seq, digest, outcome, at) VALUES (?, ?, ?, ?, ?)').run(run.id, seq, c.digest, c.outcome, now());
        return { value: seq, runId: run.id, kind: 'checkpoint', subject: String(seq), to: c.outcome, actor: 'service' };
      });
    },

    /** Content-addressed and immutable; the digest is always computed here (review M9). */
    putSnapshot(c: { commandId: string; kind: 'artifact' | 'policy'; content: Uint8Array }): Result<string> {
      if ((c.kind !== 'artifact' && c.kind !== 'policy') || !(c.content instanceof Uint8Array) || c.content.length > MAX_SNAPSHOT_BYTES) return INVALID;
      const digest = sha(c.content);
      return act(c.commandId, { kind: 'snapshot', snapshotKind: c.kind, digest }, (d) => {
        if (!d.prepare('SELECT 1 FROM mission_snapshots WHERE digest = ?').get(digest)) {
          d.prepare('INSERT INTO mission_snapshots (digest, kind, content, created_at) VALUES (?, ?, ?, ?)').run(digest, c.kind, c.content, now());
        }
        return { value: digest, runId: null, kind: 'snapshot', subject: digest, actor: 'service' };
      });
    },

    /** Re-hashed on every read: a mismatch is unavailable, never trusted. */
    getSnapshot(digest: string): Uint8Array | 'unavailable' {
      if (!HEX64.test(digest)) return 'unavailable';
      const r = read(() => db.prepare('SELECT content FROM mission_snapshots WHERE digest = ?').get(digest) as { content: Uint8Array } | undefined, undefined);
      return r && sha(r.content) === digest ? new Uint8Array(r.content) : 'unavailable';
    },

    /** V1M-T04 (XAIBO-PROD-635): the worktree manifest row, journaled before git runs. Dispatch direction: the run is running and
     *  not stop-latched, and the task is claimed. A path or branch key still held by a live row fails the insert (refused, no halt). */
    recordWorktree(c: { commandId: string; runId: string; taskId: string; repoKey: string; root: string; path: string; pathKey: string; branch: string; branchKey: string; base: string }): Result<string> {
      if (!str(c.taskId) || ![c.repoKey, c.root, c.path, c.pathKey, c.branch, c.branchKey].every((s) => text(s)) || !WT_BASE.test(c.base)) return INVALID;
      const { commandId, ...req } = c;
      return act(commandId, { kind: 'worktree', ...req }, (d) => {
        const run = loadRun(d, c.runId);
        if (latched.has(run.id)) refuse('stopped');
        if (run.state !== 'running') refuse('not-running');
        if (loadTask(d, run.id, c.taskId) !== 'claimed') refuse('invalid');
        const id = newId();
        const t = now();
        d.prepare(`INSERT INTO mission_worktrees (id, run_id, task_id, repo_key, root, path, path_key, branch, branch_key, base, state, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).run(id, run.id, c.taskId, c.repoKey, c.root, c.path, c.pathKey, c.branch, c.branchKey, c.base, t, t);
        return { value: id, runId: run.id, kind: 'worktree', subject: id, from: null, to: 'pending', actor: 'service' };
      });
    },

    /** Service-observed worktree outcomes (creation, reconcile, removal result); removing is entered only through ownerRemoveWorktree. */
    transitionWorktree(c: { commandId: string; worktreeId: string; to: WorktreeState; head?: string; reason?: string }): Result<WorktreeState> {
      if (!str(c.worktreeId) || !WT_STATES.includes(c.to) || (c.head !== undefined && !WT_BASE.test(c.head)) || (c.reason !== undefined && !text(c.reason, 64))) return INVALID;
      return act(c.commandId, { kind: 'worktreeState', worktreeId: c.worktreeId, to: c.to, head: c.head ?? null, reason: c.reason ?? null }, (d) => {
        const w = d.prepare('SELECT run_id, state FROM mission_worktrees WHERE id = ?').get(c.worktreeId) as { run_id: string; state: WorktreeState } | undefined ?? refuse('not-found');
        const run = loadRun(d, w.run_id);
        if (!WT_EDGES.has(`${w.state}>${c.to}`)) refuse('invalid');
        d.prepare('UPDATE mission_worktrees SET state = ?, head = coalesce(?, head), reason = ?, updated_at = ? WHERE id = ?').run(c.to, c.head ?? null, c.reason ?? null, now(), c.worktreeId);
        return { value: c.to, runId: run.id, kind: 'worktree', subject: c.worktreeId, from: w.state, to: c.to, actor: 'service', ...(c.reason ? { detail: JSON.stringify({ reason: c.reason }) } : {}) };
      });
    },

    /** Removal is an individually owner-confirmed action: a single-use approval bound to the run's grant digest. */
    ownerRemoveWorktree(c: { commandId: string; worktreeId: string; approval: Approval }): Result<'removing'> {
      if (!str(c.worktreeId) || !approvalOk(c.approval)) return INVALID;
      const { approvalId, grantDigest } = c.approval;
      return act(c.commandId, { kind: 'ownerWorktree', worktreeId: c.worktreeId, approvalId, grantDigest }, (d) => {
        const w = d.prepare('SELECT run_id, state FROM mission_worktrees WHERE id = ?').get(c.worktreeId) as { run_id: string; state: WorktreeState } | undefined ?? refuse('not-found');
        const run = loadRun(d, w.run_id);
        if (run.grant_digest === null || run.grant_digest !== grantDigest) refuse('conflict');
        if (w.state !== 'created' && w.state !== 'partial') refuse('invalid');
        d.prepare("UPDATE mission_worktrees SET state = 'removing', updated_at = ? WHERE id = ?").run(now(), c.worktreeId);
        return { value: 'removing' as const, runId: run.id, kind: 'worktree', subject: c.worktreeId, from: w.state, to: 'removing', actor: 'owner', approvalId };
      });
    },

    /** V1M-T06: the task's active claim keys, every claim row it ever had (a command-id counter, review H1), an attempt's scope,
     *  and the run's intent/launched attempts for restart reconciliation. */
    activeClaims(runId: string, taskId: string): string[] {
      return read(() => (db.prepare('SELECT path FROM mission_claims WHERE run_id = ? AND task_id = ? AND released_at IS NULL ORDER BY id').all(runId, taskId) as { path: string }[]).map((r) => r.path), []);
    },
    /** Re-review L-a: changes with every journaled change of the task, so a reused prefix never repeats a command id. */
    taskSeq(runId: string, taskId: string): number {
      return read(() => (db.prepare('SELECT count(*) AS n FROM mission_journal WHERE run_id = ? AND subject = ?').get(runId, taskId) as { n: number }).n, -1);
    },
    claimCount(runId: string, taskId: string): number {
      return read(() => (db.prepare('SELECT count(*) AS n FROM mission_claims WHERE run_id = ? AND task_id = ?').get(runId, taskId) as { n: number }).n, -1);
    },
    attemptScope(attemptId: string): string | null {
      return read(() => (db.prepare('SELECT scope FROM mission_attempts WHERE id = ?').get(attemptId) as { scope: string | null } | undefined)?.scope ?? null, null);
    },
    /** XAIBO-PROD-652 (V1M-T15g review M5): a task's newest attempt, for the dispatch sweep. */
    latestAttempt(runId: string, taskId: string): { id: string; state: AttemptState } | null {
      return read(() => (db.prepare('SELECT id, state FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(runId, taskId) as { id: string; state: AttemptState } | undefined) ?? null, null);
    },
    openAttempts(runId: string): { id: string; taskId: string; state: AttemptState }[] {
      return read(() => db.prepare("SELECT id, task_id AS taskId, state FROM mission_attempts WHERE run_id = ? AND state IN ('intent', 'launched') ORDER BY created_at, rowid").all(runId) as { id: string; taskId: string; state: AttemptState }[], []);
    },
    /** V1M-T04 code review L8: lets a caller refuse before any external call. */
    isLatched(runId: string): boolean { return latched.has(runId); },
    worktrees(runId: string): WorktreeRow[] {
      return read(() => db.prepare(`${WT_SELECT} WHERE run_id = ? ORDER BY created_at, rowid`).all(runId) as unknown as WorktreeRow[], []);
    },
    worktree(id: string): WorktreeRow | null {
      return read(() => (db.prepare(`${WT_SELECT} WHERE id = ?`).get(id) as unknown as WorktreeRow | undefined) ?? null, null);
    },
    /** Rows a restart must reconcile (never failed or removed ones). */
    openWorktrees(): WorktreeRow[] {
      return read(() => db.prepare(`${WT_SELECT} WHERE state IN ('pending', 'partial', 'created', 'removing') ORDER BY created_at, rowid`).all() as unknown as WorktreeRow[], []);
    },

    /** Never throws or waits on a halted store (M20): the latch is set first, then the transition is journaled if possible.
     *  The caller signals main before calling (T05). */
    requestStop(runId: string, by: Actor): { stop: true; journaled: boolean } {
      latched.add(runId);
      if (halted) return { stop: true, journaled: false };
      try {
        const actor: Sys = by === 'supervisor' ? 'supervisor' : 'service';
        const r = act(newId(), { kind: 'stop', runId, by }, (d) => {
          const run = loadRun(d, runId);
          const to: RunState | null = run.state === 'draft' || run.state === 'approved' ? 'stopped' : run.state === 'running' || run.state === 'paused' ? 'stopping' : null;
          if (to) { allow('run', run, run.state, to, actor); setRun(d, run.id, to, null); }
          return { value: to ?? run.state, runId: run.id, kind: 'run', subject: run.id, from: run.state, to: to ?? run.state, actor, detail: JSON.stringify({ requestedBy: by }) };
        });
        return { stop: true, journaled: r.ok };
      } catch {
        return { stop: true, journaled: false };
      }
    },

    /** Restart (review M6): running and approved runs pause; nothing resumes without the owner. Attempts wait for T05/T11. */
    reconcileOnStart(): number {
      if (halted) return 0;
      // V1M-T11 (carried T10): the Stop latch lived only in memory; a stopping run is latched again before anything else
      for (const r of db.prepare("SELECT id FROM mission_runs WHERE state = 'stopping'").all() as { id: string }[]) latched.add(r.id);
      const runs = db.prepare("SELECT id FROM mission_runs WHERE state IN ('running', 'approved') AND schema_version <= ?").all(MISSION_SCHEMA) as { id: string }[];
      let paused = 0;
      for (const { id } of runs) {
        const r = act(newId(), { kind: 'restart', runId: id }, (d) => {
          const run = loadRun(d, id);
          allow('run', run, run.state, 'paused', 'service');
          setRun(d, id, 'paused', 'restart');
          return { value: 'paused' as const, runId: id, kind: 'run', subject: id, from: run.state, to: 'paused', actor: 'service', detail: '{"reason":"restart"}' };
        });
        if (r.ok) paused++;
      }
      return paused;
    },

    /** A halted store never reads a run as running (review L11). */
    run(runId: string): { state: RunState; pauseReason: string | null; grantDigest: string | null; inputsDigest: string | null } | 'unavailable' | null {
      const r = read(() => db.prepare('SELECT state, schema_version, pause_reason, grant_digest, inputs_digest FROM mission_runs WHERE id = ?').get(runId) as RunRow | undefined | 'unavailable', 'unavailable');
      if (r === 'unavailable' || !r) return r ?? null;
      if (r.schema_version > MISSION_SCHEMA) return 'unavailable';
      if (halted && r.state === 'running') return { state: 'paused', pauseReason: 'unavailable', grantDigest: r.grant_digest, inputsDigest: r.inputs_digest };
      return { state: r.state, pauseReason: r.pause_reason, grantDigest: r.grant_digest, inputsDigest: r.inputs_digest };
    },
    task(runId: string, taskId: string) {
      return read(() => (db.prepare('SELECT state, publication FROM mission_tasks WHERE run_id = ? AND task_id = ?').get(runId, taskId) as { state: TaskState; publication: string } | undefined) ?? null, null);
    },
    attempt(attemptId: string) {
      // V1M-T15b review M4: the binding, worktree and persisted scope a launch must match
      return read(() => (db.prepare('SELECT state, n, task_id AS taskId, run_id AS runId, principal, contract_digest AS contractDigest, binding_digest AS bindingDigest, worktree, scope, pid, pid_start AS pidStart FROM mission_attempts WHERE id = ?').get(attemptId) as
        { state: AttemptState; n: number; taskId: string; runId: string; principal: string; contractDigest: string; bindingDigest: string | null; worktree: string; scope: string | null } | undefined) ?? null, null);
    },
    /** V1M-T15b (D-M-12, review H1): the per-launch binding digest main computed with bindLaunch, written once while the attempt is an intent. */
    bindAttempt(c: { commandId: string; attemptId: string; bindingDigest: string }): Result<string> {
      if (!str(c.attemptId) || typeof c.bindingDigest !== 'string' || !HEX64.test(c.bindingDigest)) return INVALID;
      return act(c.commandId, { kind: 'bind', attemptId: c.attemptId, bindingDigest: c.bindingDigest }, (d) => {
        const a = d.prepare('SELECT run_id, state, binding_digest FROM mission_attempts WHERE id = ?').get(c.attemptId) as { run_id: string; state: string; binding_digest: string | null } | undefined ?? refuse('not-found');
        if (a.state !== 'intent' || a.binding_digest !== null) refuse('invalid');
        const run = loadRun(d, a.run_id);
        if (latched.has(run.id)) refuse('stopped');
        d.prepare('UPDATE mission_attempts SET binding_digest = ?, updated_at = ? WHERE id = ?').run(c.bindingDigest, now(), c.attemptId);
        return { value: c.attemptId, runId: run.id, kind: 'attempt', subject: c.attemptId, actor: 'supervisor', detail: '{"bound":true}' };
      });
    },
    /** Missing evidence is unavailable, never a pass. */
    evidenceValidity(attemptId: string, kind: EvidenceKind): 'valid' | 'invalidated' | 'unavailable' {
      // V1M-T14 review H2: an expired run's evidence reads unavailable, whatever its row says
      if (read(() => !!db.prepare('SELECT 1 FROM mission_runs r JOIN mission_attempts a ON a.run_id = r.id WHERE a.id = ? AND r.expired_at IS NOT NULL').get(attemptId), true)) return 'unavailable';
      const rows = read(() => db.prepare('SELECT validity FROM mission_evidence WHERE attempt_id = ? AND kind = ?').all(attemptId, kind) as { validity: string }[], []);
      return rows.some((r) => r.validity === 'valid') ? 'valid' : rows.length ? 'invalidated' : 'unavailable';
    },
    /** XAIBO-PROD-653 (V1M-T15h): the newest valid evidence id of a kind for an attempt (an expired run's evidence reads none). */
    validEvidence(attemptId: string, kind: EvidenceKind): string | null {
      if (read(() => !!db.prepare('SELECT 1 FROM mission_runs r JOIN mission_attempts a ON a.run_id = r.id WHERE a.id = ? AND r.expired_at IS NOT NULL').get(attemptId), true)) return null;
      return read(() => (db.prepare("SELECT id FROM mission_evidence WHERE attempt_id = ? AND kind = ? AND validity = 'valid' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(attemptId, kind) as { id: string } | undefined)?.id ?? null, null);
    },
    /** XAIBO-PROD-648 (V1M-T15c review 9): newest first by insertion, keyset on rowid; slug is the last segment of the mission root. */
    runList: (cursor: number | null, limit: number): { rowid: number; runId: string; state: RunState; root: string }[] => read(() => db.prepare(`SELECT r.rowid AS rowid, r.id AS runId, r.state AS state, m.root AS root FROM mission_runs r JOIN missions m ON m.id = r.mission_id
      WHERE r.rowid < ? ORDER BY r.rowid DESC LIMIT ?`).all(cursor ?? Number.MAX_SAFE_INTEGER, limit) as { rowid: number; runId: string; state: RunState; root: string }[], []),
    /** XAIBO-PROD-648 (V1M-T15c code review 2): counts for the views, without reading or parsing every row. */
    escalationCount: (runId: string): number => read(() => (db.prepare('SELECT count(*) AS n FROM mission_escalations WHERE run_id = ?').get(runId) as { n: number }).n, 0),
    packageCount: (runId: string): number => read(() => (db.prepare("SELECT count(*) AS n FROM mission_packages WHERE run_id = ? AND kind = 'unresolved'").get(runId) as { n: number }).n, 0),
    runCount: (): number | null => read(() => (db.prepare('SELECT count(*) AS n FROM mission_runs').get() as { n: number }).n, null),
    /** XAIBO-PROD-648: one bounded audit page after a sequence number; no detail (it can hold untrusted text). */
    journalPage: (runId: string, after: number | null, limit: number) => read(() => db.prepare('SELECT seq, at, kind, subject, from_state, to_state, actor FROM mission_journal WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?').all(runId, after ?? -1, limit) as
      { seq: number; at: number; kind: string; subject: string; from_state: string | null; to_state: string | null; actor: string }[], []),
    journal(runId: string) {
      return read(() => db.prepare('SELECT seq, at, command_id, kind, subject, from_state, to_state, actor, detail FROM mission_journal WHERE run_id = ? ORDER BY seq').all(runId) as
        { seq: number; at: number; command_id: string; kind: string; subject: string; from_state: string | null; to_state: string | null; actor: Actor; detail: string | null }[], []);
    },
    /** XAIBO-PROD-661 (V1M-T17a1, review M1/M4/M6): runs with journal rows after the watermark, oldest first; the reporter's own rows
     *  (checkpoint, artifact) never make a run due. A primary-key range, so a scan reads only what was written since the last one. */
    reportTouched: (after: number) => read(() => {
      const runs = db.prepare("SELECT run_id AS runId FROM mission_journal WHERE seq > ? AND run_id IS NOT NULL AND kind NOT IN ('checkpoint', 'artifact') GROUP BY run_id ORDER BY min(seq)").all(after) as { runId: string }[];
      const top = (db.prepare('SELECT max(seq) AS s FROM mission_journal').get() as { s: number | null }).s ?? after;
      return { seq: Math.max(top, after), runs: runs.map((r) => r.runId) };
    }, { seq: after, runs: [] as string[] }),
    /** Review H1/H2/M3: what the report scan decides a run on; busy = live attempts or review launches (as resumeRun). */
    reportEligibility: (runId: string) => read(() => {
      const r = db.prepare('SELECT state, pause_reason AS pauseReason, schema_version AS v, inputs_digest AS inputs, expired_at AS expired FROM mission_runs WHERE id = ?').get(runId) as { state: string; pauseReason: string | null; v: number; inputs: string | null; expired: number | null } | undefined;
      if (!r) return null;
      const busy = liveAttempts(db, runId) > 0 || !!db.prepare("SELECT 1 FROM mission_review_launches WHERE run_id = ? AND state IN ('intent', 'launched')").get(runId);
      // code review H1, security L4: stale = a fact newer than the last checkpoint, or the last report write did not land
      const seqOf = (sql: string) => (db.prepare(sql).get(runId) as { s: number | null }).s ?? 0;
      const facts = seqOf("SELECT max(seq) AS s FROM mission_journal WHERE run_id = ? AND kind NOT IN ('checkpoint', 'artifact')");
      const ckpt = seqOf("SELECT max(seq) AS s FROM mission_journal WHERE run_id = ? AND kind = 'checkpoint'");
      const last = (db.prepare("SELECT to_state AS o FROM mission_journal WHERE run_id = ? AND kind = 'artifact' AND subject = 'report.md' ORDER BY seq DESC LIMIT 1").get(runId) as { o: string | null } | undefined)?.o ?? null;
      return { state: r.state, pauseReason: r.pauseReason, expired: r.expired !== null, inputs: r.inputs !== null, schemaOk: r.v <= MISSION_SCHEMA, busy, stale: facts > ckpt || last === 'failed' || last === 'intent', lastWrite: last };
    }, null),
    /** XAIBO-PROD-664 (re-review L1): launched author attempts that ended or were abandoned, however they ended (restart included). */
    endedLaunches: (runId: string): number => read(() => (db.prepare("SELECT count(*) AS n FROM mission_attempts WHERE run_id = ? AND pid IS NOT NULL AND state IN ('ended', 'abandoned')").get(runId) as { n: number }).n, 0),
    latestCheckpoint: (runId: string): string | null => read(() => (db.prepare('SELECT digest FROM mission_checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(runId) as { digest: string } | undefined)?.digest ?? null, null),

    /** V1M-T10 (review H2, M1, M9, L5): one write-once usage row per launch that really launched, recorded after it exited (the
     *  observed exit is required); run and kind come from the launch row; usage after a Stop is still recorded. */
    recordUsage(c: { commandId: string; kind: 'attempt' | 'review'; launchId: string; exit: { code: number | null; signal: string | null }; usage: LaunchUsage }): Result<string> {
      if ((c.kind !== 'attempt' && c.kind !== 'review') || !str(c.launchId) || !exitOk(c.exit) || !usageOk(c.usage) || !exitFits(c.exit, c.usage)) return INVALID;
      return act(c.commandId, { kind: 'usage', launchKind: c.kind, launchId: c.launchId, exit: c.exit, usage: c.usage }, (d) => {
        const row = (c.kind === 'attempt'
          ? d.prepare('SELECT run_id, state, pid AS marker FROM mission_attempts WHERE id = ?').get(c.launchId)
          : d.prepare('SELECT run_id, state, launched_at AS marker FROM mission_review_launches WHERE id = ?').get(c.launchId)) as { run_id: string; state: string; marker: number | null } | undefined ?? refuse('not-found');
        if (row.marker === null || (c.kind === 'attempt' ? row.state !== 'ended' : row.state !== 'ended' && row.state !== 'abandoned')) refuse('invalid');
        insertUsage(d, c.launchId, row.run_id, c.kind, c.exit, c.usage);
        return { value: c.launchId, runId: row.run_id, kind: 'usage', subject: c.launchId, actor: 'supervisor' };
      });
    },

    /** V1M-T11: Stop wins over everything: the in-memory latch or a run already stopping or stopped. */
    /** Run ids in the given states (Quit and restart walk them). */
    runIds: (states: RunState[]): string[] => read(() => (db.prepare(`SELECT id FROM mission_runs WHERE state IN (${states.map(() => '?').join(', ')}) ORDER BY created_at`).all(...states.filter((s) => RUN_STATES.includes(s))) as { id: string }[]).map((r) => r.id), []),
    stopped: (runId: string): boolean => latched.has(runId) || read(() => { const r = db.prepare('SELECT state FROM mission_runs WHERE id = ?').get(runId) as { state: string } | undefined; return r?.state === 'stopping' || r?.state === 'stopped'; }, true),
    /** Review L5: the latest journal time of the run (a wall clock behind it refuses). */
    lastJournalAt: (runId: string): number | null => read(() => (db.prepare('SELECT max(at) AS t FROM mission_journal WHERE run_id = ?').get(runId) as { t: number | null }).t, null),
    /** Wall time runs from the first approved -> running; a resume never resets it. */
    runStartedAt: (runId: string): number | null => read(() => (db.prepare("SELECT min(at) AS t FROM mission_journal WHERE run_id = ? AND kind = 'run' AND to_state = 'running'").get(runId) as { t: number | null }).t, null),
    coverageLaunches: (runId: string): string[] => coverageLaunches(runId),
    /** Review H4: the grace of one launch starts once, journaled (a restart cannot reset it); write false only reads (resume mode).
     *  A failed journal write fails closed (the grace counts as long expired). */
    graceStart(runId: string, launchId: string, write: boolean): number | null {
      const seen = read(() => (db.prepare("SELECT min(at) AS t FROM mission_journal WHERE run_id = ? AND kind = 'grace' AND subject = ?").get(runId, launchId) as { t: number | null }).t, null);
      if (seen !== null || !write) return seen;
      const r = act('grace:' + runId + ':' + launchId, { kind: 'grace', runId, launchId }, () => ({ value: now(), runId, kind: 'grace', subject: launchId, actor: 'service' }));
      return r.ok ? r.value : 0;
    },

    /** V1M-T11 review H4/N5/N6: an attempt's end and its usage in one transaction (no transient unrecorded launch); a stopped launch or
     *  a run that is no longer running parks the task with the reason. The caller's command id is end:attempt:<id>. */
    endAttempt(c: { commandId: string; attemptId: string; exit: { code: number | null; signal: string | null }; usage: LaunchUsage; stopReason?: string; questions?: { category: string; length: number }[]; limits?: { turns: number; overshoot: number; observationDelayMs: number | null } }): Result<string> {
      if (!str(c.attemptId) || !exitOk(c.exit) || !usageOk(c.usage) || !exitFits(c.exit, c.usage) || (c.stopReason !== undefined && !REASON.test(c.stopReason)) || !questionsOk(c.questions) || !limitsOk(c.limits)) return INVALID;
      return act(c.commandId, { kind: 'end', launchKind: 'attempt', attemptId: c.attemptId, exit: c.exit, usage: c.usage, stopReason: c.stopReason ?? null, ...(c.questions?.length ? { questions: c.questions } : {}), ...(c.limits ? { limits: { turns: c.limits.turns, overshoot: c.limits.overshoot, observationDelayMs: c.limits.observationDelayMs } } : {}) }, (d) => { // re-review nit: the digest covers only the checked fields
        const a = d.prepare('SELECT run_id, task_id, state, pid FROM mission_attempts WHERE id = ?').get(c.attemptId) as { run_id: string; task_id: string; state: string; pid: number | null } | undefined ?? refuse('not-found');
        if (a.state !== 'launched' || a.pid === null) refuse('invalid');
        const run = loadRun(d, a.run_id);
        allow('attempt', run, 'launched', 'ended', 'supervisor');
        d.prepare("UPDATE mission_attempts SET state = 'ended', updated_at = ? WHERE id = ?").run(now(), c.attemptId);
        insertUsage(d, c.attemptId, run.id, 'attempt', c.exit, c.usage);
        // V1M-T15a review M6: questions from the author's result park the task in this same transaction (category and length only)
        for (const [n, q] of (c.questions ?? []).entries()) escalate(d, run.id, a.task_id, 'question', MANDATORY_QUESTIONS.includes(q.category) ? q.category : 'runtime', { category: q.category, length: q.length }, c.commandId + ':q' + n);
        const halted = run.state !== 'running' || latched.has(run.id);
        // XAIBO-PROD-663 (V1M-T17a3, review M3-M5/L8): a finding retry returns a still-running task to ready only with the store's own
        // retry decision for this attempt, the grant's retry action, n within the retries and no earlier finding retry for the task; it
        // never refuses (anything else parks, as authority when the run is not running or stop-latched)
        const retry = c.stopReason === 'finding-retry' && !halted && retryAllowed(d, run, a.task_id, c.attemptId);
        const reason = retry ? undefined : c.stopReason === 'finding-retry' && halted ? 'authority' : c.stopReason ?? (halted ? 'authority' : undefined);
        if (retry) {
          setTask(d, run.id, a.task_id, 'ready');
          releaseClaims(d, run.id, a.task_id);
          journalRow(d, c.commandId + ':retry', { runId: run.id, kind: 'task', subject: a.task_id, from: 'running', to: 'ready', detail: JSON.stringify({ reason: 'finding-retry' }) });
        }
        if (reason) parkTask(d, run, a.task_id, reason, c.commandId + ':park');
        // code review L9: as transitionAttempt: a parked or failed task, or a run that ended, releases claims once nothing is live
        if (!liveAttempts(d, run.id, a.task_id) && ['parked', 'failed'].includes(loadTask(d, run.id, a.task_id))) releaseClaims(d, run.id, a.task_id);
        if (['stopped', 'completed', 'failed'].includes(run.state) && !liveAttempts(d, run.id)) d.prepare('UPDATE mission_claims SET released_at = ? WHERE run_id = ? AND released_at IS NULL').run(now(), run.id);
        // XAIBO-PROD-664: the per-attempt limit facts (turns, overshoot, observation delay) travel with the end for the report (M20)
        const det = { ...(reason ? { reason } : {}), ...(c.limits ? { limits: { turns: c.limits.turns, overshoot: c.limits.overshoot, observationDelayMs: c.limits.observationDelayMs } } : {}) };
        return { value: c.attemptId, runId: run.id, kind: 'attempt', subject: c.attemptId, from: 'launched', to: 'ended', actor: 'supervisor', ...(Object.keys(det).length ? { detail: JSON.stringify(det) } : {}) };
      });
    },

    /** A review launch's end: a review without a verdict yet is abandoned (a verdict needs completeReview); usage either way. */
    endReview(c: { commandId: string; reviewId: string; exit: { code: number | null; signal: string | null }; usage: LaunchUsage }): Result<string> {
      if (!str(c.reviewId) || !exitOk(c.exit) || !usageOk(c.usage) || !exitFits(c.exit, c.usage)) return INVALID;
      return act(c.commandId, { kind: 'end', launchKind: 'review', reviewId: c.reviewId, exit: c.exit, usage: c.usage }, (d) => {
        // V1M-T15a: a task review or a candidate review (the view lists both)
        const r = d.prepare('SELECT run_id, state, launched_at, kind FROM mission_review_launches WHERE id = ?').get(c.reviewId) as { run_id: string; state: string; launched_at: number | null; kind: string } | undefined ?? refuse('not-found');
        if (r.launched_at === null || r.state === 'intent') refuse('invalid');
        const table = r.kind === 'candidate' ? 'mission_candidate_reviews' : 'mission_reviews';
        if (r.state === 'launched') d.prepare(`UPDATE ${table} SET state = 'abandoned', updated_at = ? WHERE id = ?`).run(now(), c.reviewId);
        insertUsage(d, c.reviewId, r.run_id, 'review', c.exit, c.usage);
        return { value: c.reviewId, runId: r.run_id, kind: 'review', subject: c.reviewId, from: r.state, to: r.state === 'launched' ? 'abandoned' : r.state, actor: 'supervisor' };
      });
    },

    /** V1M-T11 review H5/N2: from any run state: pause if still running, drop every queued intent that is not in flight (attempts and
     *  reviews), journal the reason. Stopping leases is main's part and never waits for this. */
    loseAuthorityJournal(c: { commandId: string; runId: string; reason: string; inflight: string[] }): Result<{ paused: boolean; dropped: string[] }> {
      if (!REASON.test(c.reason) || !Array.isArray(c.inflight) || c.inflight.length > MAX_ITEMS || !c.inflight.every(str)) return INVALID;
      return act(c.commandId, { kind: 'lose', runId: c.runId, reason: c.reason, inflight: c.inflight }, (d) => {
        const run = loadRun(d, c.runId);
        let paused = false;
        if (run.state === 'running') { allow('run', run, 'running', 'paused', 'service'); setRun(d, run.id, 'paused', c.reason); paused = true; }
        const keep = new Set(c.inflight);
        const pick = (table: string) => (d.prepare(`SELECT id FROM ${table} WHERE run_id = ? AND state = 'intent' ORDER BY created_at, rowid`).all(run.id) as { id: string }[]).map((r) => r.id).filter((id) => !keep.has(id));
        const attempts = pick('mission_attempts'), reviews = pick('mission_reviews'), candidates = pick('mission_candidate_reviews');
        for (const id of attempts) d.prepare("UPDATE mission_attempts SET state = 'abandoned', updated_at = ? WHERE id = ?").run(now(), id);
        for (const id of reviews) d.prepare("UPDATE mission_reviews SET state = 'abandoned', updated_at = ? WHERE id = ?").run(now(), id);
        for (const id of candidates) d.prepare("UPDATE mission_candidate_reviews SET state = 'abandoned', updated_at = ? WHERE id = ?").run(now(), id);
        return { value: { paused, dropped: [...attempts, ...reviews, ...candidates] }, runId: run.id, kind: 'authority', subject: run.id, from: run.state, to: paused ? 'paused' : run.state, actor: 'service', detail: JSON.stringify({ reason: c.reason }) };
      });
    },

    /** V1M-T11 code review R1: a spawn whose launch the store refused: its intent is abandoned and its possible spend becomes a
     *  restart-intent fact (unknown, never zero), in one transaction. */
    unrecordedSpawn(c: { commandId: string; attemptId: string }): Result<string> {
      if (!str(c.attemptId)) return INVALID;
      return act(c.commandId, { kind: 'unrecorded', attemptId: c.attemptId }, (d) => {
        const a = d.prepare('SELECT run_id, task_id, state, pid FROM mission_attempts WHERE id = ?').get(c.attemptId) as { run_id: string; task_id: string; state: string; pid: number | null } | undefined ?? refuse('not-found');
        if (a.pid !== null || (a.state !== 'intent' && a.state !== 'abandoned')) refuse('invalid');
        if (a.state === 'intent') d.prepare("UPDATE mission_attempts SET state = 'abandoned', updated_at = ? WHERE id = ?").run(now(), c.attemptId);
        if (!d.prepare("SELECT 1 FROM mission_journal WHERE kind = 'restart-intent' AND subject = ?").get(c.attemptId)) journalRow(d, c.commandId + ':fact', { runId: a.run_id, kind: 'restart-intent', subject: c.attemptId });
        return { value: c.attemptId, runId: a.run_id, kind: 'attempt', subject: c.attemptId, from: a.state, to: 'abandoned', actor: 'supervisor', detail: '{"reason":"unrecorded"}' };
      });
    },

    /** V1M-T15a code review 2: a review that spawned without a recorded launch: its intent is abandoned and its possible spend becomes a
     *  restart-intent fact (unknown, never zero), in one transaction (task or candidate review). */
    unrecordedReviewSpawn(c: { commandId: string; reviewId: string }): Result<string> {
      if (!str(c.reviewId)) return INVALID;
      return act(c.commandId, { kind: 'unrecorded-review', reviewId: c.reviewId }, (d) => {
        const r = d.prepare('SELECT run_id, state, launched_at, kind FROM mission_review_launches WHERE id = ?').get(c.reviewId) as { run_id: string; state: string; launched_at: number | null; kind: string } | undefined ?? refuse('not-found');
        if (r.launched_at !== null || (r.state !== 'intent' && r.state !== 'abandoned')) refuse('invalid');
        if (r.state === 'intent') d.prepare(`UPDATE ${r.kind === 'candidate' ? 'mission_candidate_reviews' : 'mission_reviews'} SET state = 'abandoned', updated_at = ? WHERE id = ?`).run(now(), c.reviewId);
        if (!d.prepare("SELECT 1 FROM mission_journal WHERE kind = 'restart-intent' AND subject = ?").get(c.reviewId)) journalRow(d, c.commandId + ':fact', { runId: r.run_id, kind: 'restart-intent', subject: c.reviewId });
        return { value: c.reviewId, runId: r.run_id, kind: 'review', subject: c.reviewId, from: r.state, to: 'abandoned', actor: 'supervisor', detail: '{"reason":"unrecorded"}' };
      });
    },
    /** V1M-T15a code review 3: the mission root of a run, from its mission row. */
    runRoot: (runId: string): string | null => read(() => (db.prepare('SELECT m.root FROM mission_runs r JOIN missions m ON m.id = r.mission_id WHERE r.id = ?').get(runId) as { root: string } | undefined)?.root ?? null, null),

    /** V1M-T11 review M2: the M20 facts of an authority loss, for the report (bounded). */
    recordAuthorityLost(c: { commandId: string; runId: string; reason: string; decidedAt: number; detectedAt: number; results: { leaseId: string; runId: string; stopped: boolean; survivors: string[]; elapsedMs?: number; code?: string }[] }): Result<string> {
      if (!REASON.test(c.reason) || !Number.isFinite(c.decidedAt) || !Number.isFinite(c.detectedAt) || !Array.isArray(c.results) || c.results.length > MAX_ITEMS) return INVALID;
      const results = c.results.map((r) => ({ leaseId: String(r.leaseId).slice(0, 64), stopped: r.stopped === true, survivors: Array.isArray(r.survivors) ? r.survivors.length : 0, elapsedMs: Number.isFinite(r.elapsedMs) ? Math.round(r.elapsedMs!) : null, code: typeof r.code === 'string' ? r.code.slice(0, 32) : null }));
      // XAIBO-PROD-664 (V1M-T17b1): totals are kept whole, so a truncated record still counts every stop, unconfirmed stop and survivor
      const times = results.map((r) => r.elapsedMs).filter((x): x is number => x !== null);
      const totals = { stops: results.length, unconfirmed: results.filter((r) => !r.stopped || r.code !== null).length, survivors: results.reduce((n, r) => n + r.survivors, 0), slowestMs: times.length ? Math.max(...times) : null }; // review L3
      let detail = JSON.stringify({ reason: c.reason, decidedAt: c.decidedAt, detectedAt: c.detectedAt, results, totals });
      while (detail.length > 4000 && results.length) { results.pop(); detail = JSON.stringify({ reason: c.reason, decidedAt: c.decidedAt, detectedAt: c.detectedAt, results, totals, truncated: true }); }
      return act(c.commandId, { kind: 'authority-lost', runId: c.runId, detail }, (d) => {
        const run = loadRun(d, c.runId);
        return { value: run.id, runId: run.id, kind: 'authority-lost', subject: run.id, actor: 'supervisor', detail };
      });
    },

    /** V1M-T11 review H1/N1/M5: called by main only after its supervisor confirmed (or failed to confirm) every lease. A confirmed run:
     *  intents abandoned (a restart-intent fact when its principal had an active lease), launched attempts ended with a restart usage
     *  row, launched reviews abandoned with one, their tasks parked 'restart', a stopping run stopped. Anything else with launches or
     *  intents stays as it is, paused as unknown ownership. Nothing resumes. */
    reconcileLaunches(c: { commandId: string; confirmedRuns: string[]; leasesUnavailable: boolean; activePrincipals: string[]; spawned?: string[] }): Result<{ reconciled: string[]; unknown: string[]; facts: string[] }> {
      if (!Array.isArray(c.confirmedRuns) || !c.confirmedRuns.every(str) || !Array.isArray(c.activePrincipals) || !c.activePrincipals.every((p) => text(p, 128)) || typeof c.leasesUnavailable !== 'boolean'
        || (c.spawned !== undefined && !(Array.isArray(c.spawned) && c.spawned.length <= MAX_ITEMS && c.spawned.every(str)))) return INVALID;
      return act(c.commandId, { kind: 'reconcile', confirmedRuns: c.confirmedRuns, leasesUnavailable: c.leasesUnavailable, activePrincipals: c.activePrincipals, spawned: c.spawned ?? [] }, (d) => {
        const reconciled: string[] = [], unknown: string[] = [];
        // code review L5: a run of a newer schema is never touched (and never blocks the others)
        const runs = d.prepare("SELECT id FROM mission_runs WHERE state IN ('approved', 'running', 'paused', 'stopping') AND schema_version <= ?").all(MISSION_SCHEMA) as { id: string }[];
        const spawned = new Set(c.spawned ?? []);
        const confirmed = new Set(c.leasesUnavailable ? [] : c.confirmedRuns);
        const active = new Set(c.activePrincipals);
        const RESTART = { code: null, signal: null };
        for (const { id } of runs) {
          const run = loadRun(d, id);
          const intents = d.prepare("SELECT id, task_id, principal FROM mission_attempts WHERE run_id = ? AND state = 'intent'").all(id) as { id: string; task_id: string; principal: string }[];
          const live = d.prepare("SELECT id, task_id FROM mission_attempts WHERE run_id = ? AND state = 'launched'").all(id) as { id: string; task_id: string }[];
          const rIntents = d.prepare("SELECT id, kind, principal FROM mission_review_launches WHERE run_id = ? AND state = 'intent'").all(id) as { id: string; kind: string; principal: string }[];
          const rLive = d.prepare("SELECT id, kind FROM mission_review_launches WHERE run_id = ? AND state = 'launched'").all(id) as { id: string; kind: string }[];
          const rTable = (k: string) => (k === 'candidate' ? 'mission_candidate_reviews' : 'mission_reviews');
          const open = intents.length + live.length + rIntents.length + rLive.length > 0;
          if (!confirmed.has(id)) {
            if (open || c.leasesUnavailable) {
              // XAIBO-PROD-661 (V1M-T17a1 code review M3): every run state or pause-reason change journals a row with its run id
              if (run.state === 'running' || run.state === 'approved') { setRun(d, id, 'paused', 'unknown-ownership'); journalRow(d, c.commandId + ':paused:' + id, { runId: id, kind: 'run', subject: id, from: run.state, to: 'paused', detail: JSON.stringify({ reason: 'unknown-ownership' }) }); }
              else if (run.state === 'paused' && run.pause_reason !== 'unknown-ownership') { d.prepare("UPDATE mission_runs SET pause_reason = 'unknown-ownership', updated_at = ? WHERE id = ?").run(now(), id); journalRow(d, c.commandId + ':pause-reason:' + id, { runId: id, kind: 'pause-reason', subject: id, detail: JSON.stringify({ reason: 'unknown-ownership' }) }); }
              unknown.push(id);
            }
            continue;
          }
          const key = (what: string, x: string) => c.commandId + ':' + what + ':' + x;
          for (const a of intents) {
            d.prepare("UPDATE mission_attempts SET state = 'abandoned', updated_at = ? WHERE id = ?").run(now(), a.id);
            // code review H2: a spawn main saw (its end is pending) or a principal with an active lease may have spent; unknown, never zero
            if (active.has(a.principal) || spawned.has(a.id)) journalRow(d, key('restart-intent', a.id), { runId: id, kind: 'restart-intent', subject: a.id });
            parkTask(d, run, a.task_id, 'restart', key('park', a.id));
          }
          for (const a of live) {
            d.prepare("UPDATE mission_attempts SET state = 'ended', updated_at = ? WHERE id = ?").run(now(), a.id);
            insertUsage(d, a.id, id, 'attempt', RESTART, RESTART_USAGE);
            parkTask(d, run, a.task_id, 'restart', key('park', a.id));
          }
          // code review R1: spawns main reported whose intent was already abandoned (pid never recorded) are unknown spend too
          for (const s of d.prepare("SELECT id FROM mission_attempts WHERE run_id = ? AND state = 'abandoned' AND pid IS NULL").all(id) as { id: string }[]) {
            if (spawned.has(s.id) && !d.prepare("SELECT 1 FROM mission_journal WHERE kind = 'restart-intent' AND subject = ?").get(s.id)) journalRow(d, key('restart-intent', s.id), { runId: id, kind: 'restart-intent', subject: s.id });
          }
          // re-review: reported review spawns whose intent was already abandoned (never launched) are unknown spend too
          for (const s of d.prepare("SELECT id FROM mission_review_launches WHERE run_id = ? AND state = 'abandoned' AND launched_at IS NULL").all(id) as { id: string }[]) {
            if (spawned.has(s.id) && !d.prepare("SELECT 1 FROM mission_journal WHERE kind = 'restart-intent' AND subject = ?").get(s.id)) journalRow(d, key('restart-intent', s.id), { runId: id, kind: 'restart-intent', subject: s.id });
          }
          for (const r of rIntents) {
            d.prepare(`UPDATE ${rTable(r.kind)} SET state = 'abandoned', updated_at = ? WHERE id = ?`).run(now(), r.id);
            // code review 2: a review intent whose principal held a lease, or whose spawn main reported, may have spent
            if ((active.has(r.principal) || spawned.has(r.id)) && !d.prepare("SELECT 1 FROM mission_journal WHERE kind = 'restart-intent' AND subject = ?").get(r.id)) journalRow(d, key('restart-intent', r.id), { runId: id, kind: 'restart-intent', subject: r.id });
          }
          for (const r of rLive) {
            d.prepare(`UPDATE ${rTable(r.kind)} SET state = 'abandoned', updated_at = ? WHERE id = ?`).run(now(), r.id);
            insertUsage(d, r.id, id, 'review', RESTART, RESTART_USAGE);
          }
          if (run.state === 'stopping') {
            setRun(d, id, 'stopped', null);
            journalRow(d, key('stopped', id), { runId: id, kind: 'run', subject: id, from: 'stopping', to: 'stopped' }); // code review M3
            d.prepare('UPDATE mission_claims SET released_at = ? WHERE run_id = ? AND released_at IS NULL').run(now(), id);
          } else if (run.state === 'paused' && run.pause_reason === 'unknown-ownership') {
            d.prepare("UPDATE mission_runs SET pause_reason = 'restart', updated_at = ? WHERE id = ?").run(now(), id);
            journalRow(d, key('pause-reason', id), { runId: id, kind: 'pause-reason', subject: id, detail: JSON.stringify({ reason: 'restart' }) }); // code review M3
          }
          reconciled.push(id);
        }
        // V1M-T15a (D-M-07 triple fault): the reported spawns whose restart fact now exists; main drops only those pending ends
        // code review 5: also ids already accounted for (a recorded launch has its usage) or unknown to the store (nothing to account)
        const facts = [...spawned].filter((s) => d.prepare("SELECT 1 FROM mission_journal WHERE kind = 'restart-intent' AND subject = ?").get(s)
          || d.prepare('SELECT 1 FROM mission_attempts WHERE id = ? AND pid IS NOT NULL').get(s) || d.prepare('SELECT 1 FROM mission_review_launches WHERE id = ? AND launched_at IS NOT NULL').get(s)
          || (!d.prepare('SELECT 1 FROM mission_attempts WHERE id = ?').get(s) && !d.prepare('SELECT 1 FROM mission_review_launches WHERE id = ?').get(s)));
        return { value: { reconciled, unknown, facts }, runId: null, kind: 'reconcile', subject: 'launches', actor: 'service', detail: JSON.stringify({ reconciled: reconciled.length, unknown: unknown.length }) };
      });
    },

    /** V1M-T11 review N4/M6: resume is one transaction tied to the single-use approval: the run is paused (not as unknown ownership),
     *  unlatched, its grant is the approved one, no attempt is live, and check() (authorize in resume mode, which never writes) passes;
     *  then paused -> running and the current coverage gaps are acknowledged (grace clocks stop; unknown spend stays reserved). */
    resumeRun(c: { commandId: string; runId: string; approval: Approval; check: () => { ok: boolean } }): Result<string[]> {
      if (!approvalOk(c.approval) || typeof c.check !== 'function') return INVALID;
      const { approvalId, grantDigest } = c.approval;
      return act(c.commandId, { kind: 'resume', runId: c.runId, approvalId, grantDigest }, (d) => {
        const run = loadRun(d, c.runId);
        if (run.state !== 'paused') refuse('invalid');
        if (run.pause_reason === 'unknown-ownership') refuse('unknown-ownership');
        if (latched.has(run.id)) refuse('stopped');
        if (run.grant_digest === null || run.grant_digest !== grantDigest) refuse('conflict');
        if (liveAttempts(d, run.id) || d.prepare("SELECT 1 FROM mission_review_launches WHERE run_id = ? AND state IN ('intent', 'launched')").get(run.id)) refuse('busy');
        if (!c.check().ok) refuse('authority');
        allow('run', run, 'paused', 'running', 'owner');
        setRun(d, run.id, 'running', null);
        const acknowledged = coverageLaunches(run.id).slice(0, CEILINGS.resumeAcknowledged.max);
        return { value: acknowledged, runId: run.id, kind: 'resume', subject: run.id, from: 'paused', to: 'running', actor: 'owner', approvalId, detail: JSON.stringify({ acknowledged }) };
      });
    },

    /** V1M-T12: the latest valid check of a task's latest attempt (the bytes integration may take), or null. */
    taskCheck(runId: string, taskId: string): { attemptId: string; checkId: string; snapshotDigest: string; principal: string; session: string | null; agent: string | null } | null {
      return read(() => {
        const a = db.prepare('SELECT id, principal, session, agent FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(runId, taskId) as { id: string; principal: string; session: string | null; agent: string | null } | undefined;
        if (!a) return null;
        const e = db.prepare("SELECT id, body FROM mission_evidence WHERE attempt_id = ? AND kind = 'check' AND validity = 'valid' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(a.id) as { id: string; body: string | null } | undefined;
        const d = bodyOf(e?.body ?? null)?.snapshotDigest;
        return e && typeof d === 'string' ? { attemptId: a.id, checkId: e.id, snapshotDigest: d, principal: a.principal, session: a.session, agent: a.agent } : null;
      }, null);
    },

    /** V1M-T12 code review M-3: what integration takes for a task comes only from the store: the latest attempt's write-once scope
     *  (base, worktree id, write paths) and that worktree's manifest row (path, base), which must agree with each other. */
    integrationSource(runId: string, taskId: string): { attemptId: string; path: string; base: string; writePaths: string[] } | null {
      return read(() => {
        const a = db.prepare('SELECT id, worktree, scope FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(runId, taskId) as { id: string; worktree: string; scope: string | null } | undefined;
        const s = bodyOf(a?.scope ?? null);
        if (!a || !s || typeof s.worktreeId !== 'string' || typeof s.base !== 'string' || !Array.isArray(s.writePaths) || !s.writePaths.every((p) => typeof p === 'string')) return null;
        const w = db.prepare('SELECT path, base FROM mission_worktrees WHERE id = ? AND run_id = ? AND task_id = ?').get(s.worktreeId, runId, taskId) as { path: string; base: string } | undefined;
        // XAIBO-PROD-655 (V1M-T15j): the scheduler records the worktree id on the attempt (commitIntent); older rows hold the path
        if (!w || (w.path !== a.worktree && s.worktreeId !== a.worktree) || w.base !== s.base) return null;
        return { attemptId: a.id, path: w.path, base: w.base, writePaths: s.writePaths as string[] };
      }, null);
    },

    /** V1M-T12 (wrong repo, review L7): the run's mission repository is the one integration works in. */
    integrationRepoMatches: (runId: string, repoKey: string): boolean => read(() => (db.prepare('SELECT m.repo_key AS k FROM mission_runs r JOIN missions m ON m.id = r.mission_id WHERE r.id = ?').get(runId) as { k: string } | undefined)?.k === repoKey, false),

    /** V1M-T12 review M4/M1: one active integration per repository; the run is running and unlatched; the repository is the run's. */
    beginIntegration(c: { commandId: string; runId: string; repoKey: string; target: string; targetHead: string; ref: string }): Result<string> {
      if (!text(c.repoKey, 512) || !text(c.target, 200) || !text(c.ref, 256) || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(c.targetHead)) return INVALID;
      // XAIBO-PROD-680 (Gate M GM-1, design review 2): an active integration of a run that ended (stopped, completed, failed) frees its
      // repository; that run's tasks are final, so nothing is parked (restart reconciliation handles runs that may resume)
      if (!halted) for (const { id } of read(() => db.prepare("SELECT i.id FROM mission_integrations i JOIN mission_runs r ON r.id = i.run_id WHERE i.repo_key = ? AND i.state IN ('building', 'checked', 'reviewed') AND r.state IN ('stopped', 'completed', 'failed')").all(c.repoKey) as { id: string }[], [])) {
        interrupt(id, 'release-integration:' + id, false);
      }
      return act(c.commandId, { kind: 'integration-begin', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        if (latched.has(run.id)) refuse('stopped');
        if (run.state !== 'running') refuse('not-running');
        const repo = (d.prepare('SELECT m.repo_key AS k FROM mission_runs r JOIN missions m ON m.id = r.mission_id WHERE r.id = ?').get(run.id) as { k: string } | undefined)?.k;
        if (repo !== c.repoKey) refuse('conflict');
        if (d.prepare("SELECT 1 FROM mission_integrations WHERE repo_key = ? AND state IN ('building', 'checked', 'reviewed')").get(c.repoKey)) refuse('busy');
        const id = newId(), t = now();
        d.prepare(`INSERT INTO mission_integrations (id, run_id, repo_key, target, target_head, ref, state, chain_head, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'building', ?, ?, ?)`).run(id, run.id, c.repoKey, c.target, c.targetHead, c.ref, c.targetHead, t, t);
        return { value: id, runId: run.id, kind: 'integration', subject: id, from: null, to: 'building', actor: 'service' };
      });
    },

    /** V1M-T12 review H1/H4/M5/M6: one task onto the chain, only while building, on the expected parent, verified with the checked bytes,
     *  every dependency already integrated. */
    integrateTask(c: { commandId: string; integrationId: string; taskId: string; parent: string; commit: string; snapshotDigest: string; deps: string[] }): Result<string> {
      const oid = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
      if (!str(c.integrationId) || !str(c.taskId) || !oid.test(c.parent) || !oid.test(c.commit) || !HEX64.test(c.snapshotDigest) || !Array.isArray(c.deps) || !c.deps.every(str)) return INVALID;
      return act(c.commandId, { kind: 'integration-step', ...c, commandId: undefined }, (d) => {
        const i = d.prepare('SELECT run_id, state, chain_head FROM mission_integrations WHERE id = ?').get(c.integrationId) as { run_id: string; state: string; chain_head: string } | undefined ?? refuse('not-found');
        integrationRun(d, i.run_id);
        if (i.state !== 'building') refuse('invalid');
        if (i.chain_head !== c.parent) refuse('conflict');
        if (loadTask(d, i.run_id, c.taskId) !== 'verified') refuse('evidence');
        // code review M-2: the store itself binds the step to the task's latest valid check snapshot
        const a = d.prepare('SELECT id FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(i.run_id, c.taskId) as { id: string } | undefined;
        const e = a ? d.prepare("SELECT body FROM mission_evidence WHERE attempt_id = ? AND kind = 'check' AND validity = 'valid' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(a.id) as { body: string | null } | undefined : undefined;
        if (bodyOf(e?.body ?? null)?.snapshotDigest !== c.snapshotDigest) refuse('evidence');
        const steps = new Set((d.prepare('SELECT task_id FROM mission_integration_steps WHERE integration_id = ?').all(c.integrationId) as { task_id: string }[]).map((s) => s.task_id));
        if (steps.has(c.taskId) || !c.deps.every((x) => steps.has(x))) refuse('invalid');
        const n = steps.size + 1;
        d.prepare('INSERT INTO mission_integration_steps (integration_id, seq, task_id, commit_id, parent, snapshot_digest) VALUES (?, ?, ?, ?, ?, ?)').run(c.integrationId, n, c.taskId, c.commit, c.parent, c.snapshotDigest);
        d.prepare('UPDATE mission_integrations SET chain_head = ?, updated_at = ? WHERE id = ?').run(c.commit, now(), c.integrationId);
        return { value: c.commit, runId: i.run_id, kind: 'integration', subject: c.integrationId, from: 'building', to: 'building', actor: 'service', detail: JSON.stringify({ taskId: c.taskId, seq: n }) };
      });
    },

    /** The candidate check, bound to the chain head, the snapshot and the pinned target (review H4); a failure invalidates. */
    recordCandidateCheck(c: { commandId: string; integrationId: string; candidateHead: string; targetHead: string; snapshotDigest: string; ok: boolean; body: string }): Result<string> {
      if (!str(c.integrationId) || !HEX64.test(c.snapshotDigest) || typeof c.ok !== 'boolean' || !text(c.body, 4000)) return INVALID;
      return act(c.commandId, { kind: 'integration-check', ...c, commandId: undefined }, (d) => {
        const i = d.prepare('SELECT run_id, state, chain_head, target_head FROM mission_integrations WHERE id = ?').get(c.integrationId) as { run_id: string; state: string; chain_head: string; target_head: string } | undefined ?? refuse('not-found');
        integrationRun(d, i.run_id);
        if (i.state !== 'building' || i.chain_head !== c.candidateHead || i.target_head !== c.targetHead) refuse('invalid');
        if (!d.prepare('SELECT 1 FROM mission_integration_steps WHERE integration_id = ?').get(c.integrationId)) refuse('invalid');
        const checkId = newId();
        const to = c.ok ? 'checked' : 'invalidated';
        const checkBody = JSON.stringify({ checkId, ok: c.ok, body: c.body });
        if (!c.ok) { // V1M-T13 review H3: a failed candidate check latches large every step task that is under a conflict resolution
          for (const s of d.prepare("SELECT DISTINCT s.task_id AS t FROM mission_integration_steps s JOIN mission_escalations e ON e.run_id = ? AND e.kind = 'conflict' AND e.task_id = s.task_id WHERE s.integration_id = ?").all(i.run_id, c.integrationId) as { t: string }[]) latch(d, i.run_id, s.t, 'failed-resolution-check');
        }
        if (checkBody.length > 4096) refuse('invalid'); // code review L-6: never a truncated, unparsable body
        // V1M-T15a review H3: a step under a resolution must carry exactly the measured bytes
        for (const s of d.prepare('SELECT task_id, snapshot_digest FROM mission_integration_steps WHERE integration_id = ?').all(c.integrationId) as { task_id: string; snapshot_digest: string }[]) driftLatch(d, i.run_id, s.task_id, s.snapshot_digest);
        d.prepare('UPDATE mission_integrations SET state = ?, snapshot_digest = ?, check_body = ?, reason = ?, updated_at = ? WHERE id = ?')
          .run(to, c.snapshotDigest, checkBody, c.ok ? null : 'check-failed', now(), c.integrationId);
        return { value: checkId, runId: i.run_id, kind: 'integration', subject: c.integrationId, from: 'building', to, actor: 'service' };
      });
    },

    /** Review H4/M7: bound to the candidate head, snapshot and check; the reviewer is none of the chain's authors (principal or session);
     *  same family when the reviewer matches ANY author family (unknown = same). Approval -> reviewed; anything else invalidates. */
    recordCandidateReview(c: { commandId: string; reviewId: string; integrationId: string; candidateHead: string; snapshotDigest: string; checkId: string; diffSha: string; verdict: 'approve' | 'changes' | 'escalate'; findingsDigest: string }): Result<{ sameFamily: boolean }> {
      if (!str(c.reviewId) || !str(c.integrationId) || !['approve', 'changes', 'escalate'].includes(c.verdict) || !HEX64.test(c.findingsDigest) || !HEX64.test(c.diffSha)) return INVALID;
      return act(c.commandId, { kind: 'integration-review', ...c, commandId: undefined }, (d) => {
        // V1M-T15a (D-M-08 blocker): only a launched review row, bound to this candidate and diff, gives a verdict; identity comes from it
        const rv = d.prepare('SELECT run_id, integration_id, candidate_head, snapshot_digest, check_id, diff_sha, principal, session, agent, state, launched_at FROM mission_candidate_reviews WHERE id = ?').get(c.reviewId) as CandRow | undefined ?? refuse('not-found');
        if (rv.state !== 'launched' || rv.launched_at === null) refuse('invalid');
        if (rv.integration_id !== c.integrationId || rv.candidate_head !== c.candidateHead || rv.snapshot_digest !== c.snapshotDigest || rv.check_id !== c.checkId || rv.diff_sha !== c.diffSha) refuse('evidence');
        const i = d.prepare('SELECT run_id, state, chain_head, snapshot_digest, check_body FROM mission_integrations WHERE id = ?').get(c.integrationId) as { run_id: string; state: string; chain_head: string; snapshot_digest: string | null; check_body: string | null } | undefined ?? refuse('not-found');
        integrationRun(d, i.run_id);
        if (i.run_id !== rv.run_id || i.state !== 'checked' || i.chain_head !== c.candidateHead || i.snapshot_digest !== c.snapshotDigest || bodyOf(i.check_body)?.checkId !== c.checkId) refuse('evidence');
        const authors = chainAuthors(d, i.run_id, c.integrationId);
        if (authors.some((a) => a.principal === rv.principal || a.session === rv.session)) refuse('conflict');
        const same = authors.length === 0 || authors.some((a) => sameFamily(a.agent, rv.agent));
        const to = c.verdict === 'approve' ? 'reviewed' : 'invalidated';
        if (c.verdict === 'escalate') escalate(d, i.run_id, null, 'escalate', 'candidate-review', { integrationId: c.integrationId }, c.commandId); // V1M-T13 review M4
        d.prepare('UPDATE mission_integrations SET state = ?, review_body = ?, reason = ?, updated_at = ? WHERE id = ?')
          .run(to, JSON.stringify({ verdict: c.verdict, sameFamily: same, agent: rv.agent, findingsDigest: c.findingsDigest }), to === 'invalidated' ? 'adverse-review' : null, now(), c.integrationId);
        d.prepare("UPDATE mission_candidate_reviews SET state = 'ended', verdict = ?, findings_digest = ?, updated_at = ? WHERE id = ?").run(c.verdict, c.findingsDigest, now(), c.reviewId);
        return { value: { sameFamily: same }, runId: i.run_id, kind: 'integration', subject: c.integrationId, from: 'checked', to, actor: 'service' };
      });
    },

    /** PR prepared locally (review L3/L6): reviewed with approval, the pinned target still current; only integrated tasks become 'prepared'. */
    prepareIntegration(c: { commandId: string; integrationId: string; prDigest: string; targetHead: string }): Result<string> {
      if (!str(c.integrationId) || !HEX64.test(c.prDigest)) return INVALID;
      return act(c.commandId, { kind: 'integration-prepare', ...c, commandId: undefined }, (d) => {
        const i = d.prepare('SELECT run_id, state, target_head, review_body FROM mission_integrations WHERE id = ?').get(c.integrationId) as { run_id: string; state: string; target_head: string; review_body: string | null } | undefined ?? refuse('not-found');
        integrationRun(d, i.run_id);
        if (i.state !== 'reviewed' || bodyOf(i.review_body)?.verdict !== 'approve') refuse('evidence');
        if (i.target_head !== c.targetHead) refuse('conflict');
        d.prepare("UPDATE mission_integrations SET state = 'prepared', pr_digest = ?, updated_at = ? WHERE id = ?").run(c.prDigest, now(), c.integrationId);
        d.prepare("UPDATE mission_tasks SET publication = 'prepared', updated_at = ? WHERE run_id = ? AND task_id IN (SELECT task_id FROM mission_integration_steps WHERE integration_id = ?)").run(now(), i.run_id, c.integrationId);
        return { value: c.prDigest, runId: i.run_id, kind: 'integration', subject: c.integrationId, from: 'reviewed', to: 'prepared', actor: 'service' };
      });
    },

    /** An active integration ends as invalidated (target moved, stale evidence, adverse review) or failed (interrupted, git failure). */
    endIntegration(c: { commandId: string; integrationId: string; to: 'invalidated' | 'failed'; reason: string }): Result<string> {
      if (!str(c.integrationId) || (c.to !== 'invalidated' && c.to !== 'failed') || !REASON.test(c.reason)) return INVALID;
      return act(c.commandId, { kind: 'integration-end', ...c, commandId: undefined }, (d) => {
        const i = d.prepare('SELECT run_id, state FROM mission_integrations WHERE id = ?').get(c.integrationId) as { run_id: string; state: string } | undefined ?? refuse('not-found');
        if (!['building', 'checked', 'reviewed'].includes(i.state)) refuse('invalid');
        d.prepare('UPDATE mission_integrations SET state = ?, reason = ?, updated_at = ? WHERE id = ?').run(c.to, c.reason, now(), c.integrationId);
        parkBuiltOn(d, i.run_id, c.integrationId, c.commandId); // review H3
        return { value: c.to, runId: i.run_id, kind: 'integration', subject: c.integrationId, from: i.state, to: c.to, actor: 'service', detail: JSON.stringify({ reason: c.reason }) };
      });
    },

    integration(id: string) {
      return read(() => (db.prepare('SELECT id, run_id AS runId, repo_key AS repoKey, target, target_head AS targetHead, ref, state, chain_head AS chainHead, snapshot_digest AS snapshotDigest, check_body AS checkBody, review_body AS reviewBody, pr_digest AS prDigest, reason FROM mission_integrations WHERE id = ?').get(id) as
        { id: string; runId: string; repoKey: string; target: string; targetHead: string; ref: string; state: string; chainHead: string; snapshotDigest: string | null; checkBody: string | null; reviewBody: string | null; prDigest: string | null; reason: string | null } | undefined) ?? null, null);
    },
    /** Begin order (XAIBO-PROD-676 code review 3: rowid, never the clock; rows are never deleted). */
    integrationsOf: (runId: string): { id: string; state: string; reason: string | null; prDigest: string | null; ref: string }[] => read(() => (db.prepare('SELECT id, state, reason, pr_digest AS prDigest, ref FROM mission_integrations WHERE run_id = ? ORDER BY rowid').all(runId) as { id: string; state: string; reason: string | null; prDigest: string | null; ref: string }[]), []),
    integrationSteps: (id: string): { taskId: string; commit: string; parent: string; snapshotDigest: string }[] => read(() => (db.prepare('SELECT task_id AS taskId, commit_id AS "commit", parent, snapshot_digest AS snapshotDigest FROM mission_integration_steps WHERE integration_id = ? ORDER BY seq').all(id) as { taskId: string; commit: string; parent: string; snapshotDigest: string }[]), []),
    /** Every commit this run's integrations journaled at a ref (review M4: only those may be found at the integration ref). */
    journaledHeads: (runId: string, ref: string): string[] => read(() => (db.prepare('SELECT s.commit_id AS c FROM mission_integration_steps s JOIN mission_integrations i ON i.id = s.integration_id WHERE i.run_id = ? AND i.ref = ? ORDER BY i.created_at, s.seq').all(runId, ref) as { c: string }[]).map((r) => r.c), []),
    /** Review H3: only the run's single active integration answers, and only when every dependency is integrated in it. */
    integratedBase(runId: string, deps: string[]): string | null {
      return read(() => {
        const i = db.prepare("SELECT id, chain_head FROM mission_integrations WHERE run_id = ? AND state IN ('building', 'checked', 'reviewed')").get(runId) as { id: string; chain_head: string } | undefined;
        if (!i) return null;
        const have = new Set((db.prepare('SELECT task_id FROM mission_integration_steps WHERE integration_id = ?').all(i.id) as { task_id: string }[]).map((r) => r.task_id));
        return deps.length && deps.every((x) => have.has(x)) ? i.chain_head : null;
      }, null);
    },
    /** Review M4: at restart an active integration of a run that is not running is failed ('interrupted'); its branch and objects stay. */
    reconcileIntegrations(): number {
      if (halted) return 0;
      const rows = db.prepare("SELECT i.id FROM mission_integrations i JOIN mission_runs r ON r.id = i.run_id WHERE i.state IN ('building', 'checked', 'reviewed') AND r.state != 'running'").all() as { id: string }[];
      let n = 0;
      for (const { id } of rows) {
        const r = interrupt(id, 'reconcile-integration:' + id, true);
        if (r.ok) n++;
      }
      return n;
    },

    /** V1M-T13: a write-once escalation (monotonic); the task parks; returns the launched attempts the caller must stop (review M5). */
    recordEscalation(c: { commandId: string; runId: string; taskId?: string; kind: typeof ESC_KINDS[number]; category?: string; detail: unknown }): Result<{ id: string; stop: string[] }> {
      // code review low: conflicts and blocked dependents go through recordConflict (it parks the dependents)
      if (!(ESC_KINDS as readonly string[]).includes(c.kind) || c.kind === 'conflict' || c.kind === 'blocked-dependency' || (c.taskId !== undefined && !str(c.taskId)) || (c.category !== undefined && !/^[A-Za-z0-9-]{1,32}$/.test(c.category))) return INVALID;
      return act(c.commandId, { kind: 'escalation', runId: c.runId, taskId: c.taskId ?? null, escKind: c.kind, category: c.category ?? null, detail: c.detail ?? null }, (d) => {
        const run = loadRun(d, c.runId);
        if (c.taskId) loadTask(d, run.id, c.taskId);
        const r = escalate(d, run.id, c.taskId ?? null, c.kind, c.category ?? null, c.detail, c.commandId);
        if (c.kind === 'large-resolution' && c.taskId) latch(d, run.id, c.taskId, 'large-resolution');
        return { value: r, runId: run.id, kind: 'escalation', subject: c.taskId ?? run.id, actor: 'service', detail: JSON.stringify({ kind: c.kind, category: c.category ?? null }) };
      });
    },
    escalations: (runId: string): { id: string; taskId: string | null; kind: string; category: string | null; detail: unknown }[] => read(() => (db.prepare('SELECT id, task_id, kind, category, detail FROM mission_escalations WHERE run_id = ? ORDER BY created_at, rowid').all(runId) as
      { id: string; task_id: string | null; kind: string; category: string | null; detail: string }[]).map((r) => ({ id: r.id, taskId: r.task_id, kind: r.kind, category: r.category, detail: bodyOf(r.detail) })), []),
    tierLatched: (runId: string, taskId: string): boolean => read(() => !!db.prepare('SELECT 1 FROM mission_tier_latch WHERE run_id = ? AND task_id = ?').get(runId, taskId), true),

    /** Review H2/M7: an owner-supplied resolution of a recorded conflict. The tier is the service's measurement, raised by the store: an
     *  existing latch on the task or on any task of the conflict keeps it large, and large is latched in the same transaction; the task's
     *  latest attempt evidence is invalidated (a resolution is new content). */
    recordResolution(c: { commandId: string; runId: string; taskId: string; conflictId: string; tier: 'small' | 'large'; reasons: string[]; measured: string }): Result<{ tier: 'small' | 'large' }> {
      if (!str(c.taskId) || !str(c.conflictId) || !HEX64.test(c.measured) || (c.tier !== 'small' && c.tier !== 'large') || !Array.isArray(c.reasons) || c.reasons.length > 16 || !c.reasons.every((x) => typeof x === 'string' && x.length <= 64)) return INVALID;
      return act(c.commandId, { kind: 'resolution', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        const conflict = d.prepare("SELECT task_id, detail FROM mission_escalations WHERE id = ? AND run_id = ? AND kind = 'conflict'").get(c.conflictId, run.id) as { task_id: string | null; detail: string } | undefined ?? refuse('not-found');
        if (conflict.task_id !== c.taskId) refuse('invalid');
        const body = bodyOf(conflict.detail), against = body?.against;
        const contributing = [c.taskId, ...(Array.isArray(against) ? against.filter((x): x is string => typeof x === 'string') : [])];
        const already = contributing.some((t) => d.prepare('SELECT 1 FROM mission_tier_latch WHERE run_id = ? AND task_id = ?').get(run.id, t));
        // XAIBO-PROD-687: a cut contributing list (againstTotal) only raises the tier
        const cutList = Array.isArray(against) && Number(body?.againstTotal) > against.length;
        const tier = c.tier === 'large' || already || cutList ? 'large' : 'small';
        const reasons = cutList ? [...c.reasons, 'contributing-cut'] : c.reasons; // review L3: the latch and the escalation say why
        if (tier === 'large') { latch(d, run.id, c.taskId, 'large-resolution: ' + (already ? 'latched' : reasons.join(','))); escalate(d, run.id, null, 'large-resolution', null, { taskId: c.taskId, reasons }, c.commandId); }
        const a = d.prepare('SELECT id FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(run.id, c.taskId) as { id: string } | undefined;
        if (a) { // as invalidateEvidence: the time is kept, and a verified task reopens
          d.prepare("UPDATE mission_evidence SET validity = 'invalidated', invalidated_at = ? WHERE attempt_id = ? AND validity = 'valid'").run(now(), a.id);
          if (loadTask(d, run.id, c.taskId) === 'verified') setTask(d, run.id, c.taskId, 'awaiting-evidence');
        }
        // V1M-T15a review H3: the measured snapshot, write-once; a later check of other bytes latches large (driftLatch)
        d.prepare('INSERT INTO mission_resolutions (id, run_id, task_id, conflict_id, snapshot_digest, tier, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(newId(), run.id, c.taskId, c.conflictId, c.measured, tier, now());
        return { value: { tier }, runId: run.id, kind: 'resolution', subject: c.taskId, actor: 'service', detail: JSON.stringify({ tier }) };
      });
    },
    /** Review H3: a failed resolution check makes the tier large for good. */
    resolutionCheckFailed(c: { commandId: string; runId: string; taskId: string }): Result<string> {
      if (!str(c.taskId)) return INVALID;
      return act(c.commandId, { kind: 'resolution-failed', runId: c.runId, taskId: c.taskId }, (d) => {
        const run = loadRun(d, c.runId);
        latch(d, run.id, c.taskId, 'failed-resolution-check');
        escalate(d, run.id, null, 'large-resolution', 'failed-check', { taskId: c.taskId }, c.commandId);
        return { value: c.taskId, runId: run.id, kind: 'resolution', subject: c.taskId, actor: 'service' };
      });
    },
    /** Review H4/M5/M9: a question from agent output always parks, whatever its label; only its length is kept. */
    recordQuestion(c: { commandId: string; runId: string; taskId: string; category: string; text: string }): Result<{ id: string; stop: string[] }> {
      if (!str(c.taskId) || !/^[a-z-]{1,32}$/.test(c.category) || !text(c.text, 1024)) return INVALID;
      return act(c.commandId, { kind: 'question', runId: c.runId, taskId: c.taskId, category: c.category, length: c.text.length }, (d) => {
        const run = loadRun(d, c.runId);
        const cat = MANDATORY_QUESTIONS.includes(c.category) ? c.category : 'runtime';
        const r = escalate(d, run.id, c.taskId, 'question', cat, { category: c.category, length: c.text.length }, c.commandId);
        return { value: r, runId: run.id, kind: 'question', subject: c.taskId, actor: 'service', detail: JSON.stringify({ category: cat }) };
      });
    },
    /** A safe in-scope default the owner approved in the inputs (the service checks the approved decision; review H4). */
    recordDefault(c: { commandId: string; runId: string; taskId: string; questionId: string; choice: string }): Result<string> {
      if (!str(c.taskId) || !str(c.questionId) || !text(c.choice, 1024) || PATTERNS.some(([, re]) => re.test(c.choice))) return INVALID; // V1M-T14 review H3
      return act(c.commandId, { kind: 'default', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        loadTask(d, run.id, c.taskId);
        const id = newId();
        d.prepare('INSERT INTO mission_defaults (id, run_id, task_id, question_id, choice, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, run.id, c.taskId, c.questionId, c.choice, now());
        return { value: id, runId: run.id, kind: 'default', subject: c.taskId, actor: 'service' };
      });
    },
    defaults: (runId: string): { taskId: string; questionId: string; choice: string }[] => read(() => (db.prepare('SELECT task_id AS taskId, question_id AS questionId, choice FROM mission_defaults WHERE run_id = ? ORDER BY created_at, rowid').all(runId) as { taskId: string; questionId: string; choice: string }[]), []),
    /** Q38 / review M8, L4, L7: an R1-R5 finding on the task's own recorded session; only 'escalate' writes an escalation; 'pause' parks. */
    recordFinding(c: { commandId: string; runId: string; taskId: string; rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R5'; session: string }): Result<{ action: 'pause' | 'retry' | 'escalate'; count: number }> {
      if (!str(c.taskId) || !['R1', 'R2', 'R3', 'R4', 'R5'].includes(c.rule) || !text(c.session, 64)) return INVALID;
      return act(c.commandId, { kind: 'finding', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        const a = d.prepare('SELECT session FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(run.id, c.taskId) as { session: string | null } | undefined;
        if (!a || a.session !== c.session) refuse('invalid');
        const prev = d.prepare('SELECT count, action FROM mission_findings WHERE run_id = ? AND task_id = ? AND rule = ?').get(run.id, c.taskId, c.rule) as { count: number; action: string } | undefined;
        const count = Math.min(1000, (prev?.count ?? 0) + 1);
        const action = prev?.action === 'escalate' ? 'escalate' : findingAction(c.rule, count);
        if (prev) d.prepare('UPDATE mission_findings SET count = ?, action = ?, last_at = ? WHERE run_id = ? AND task_id = ? AND rule = ?').run(count, action, now(), run.id, c.taskId, c.rule);
        else d.prepare('INSERT INTO mission_findings (run_id, task_id, rule, action, count, last_at) VALUES (?, ?, ?, ?, ?, ?)').run(run.id, c.taskId, c.rule, action, count, now());
        if (action === 'escalate' && prev?.action !== 'escalate') escalate(d, run.id, c.taskId, 'finding', c.rule, { count }, c.commandId);
        if (action === 'pause') parkTask(d, run, c.taskId, 'finding-pause', c.commandId + ':park');
        return { value: { action, count }, runId: run.id, kind: 'finding', subject: c.taskId, actor: 'service', detail: JSON.stringify({ rule: c.rule, action }) };
      });
    },
    /** Review M2: an unresolved local package, recorded (never 'prepared'). */
    recordPackage(c: { commandId: string; runId: string; taskId: string; snapshotDigest: string; prDigest: string }): Result<string> {
      if (!str(c.taskId) || !HEX64.test(c.snapshotDigest) || !HEX64.test(c.prDigest)) return INVALID;
      return act(c.commandId, { kind: 'package', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        const id = newId();
        d.prepare("INSERT INTO mission_packages (id, run_id, task_id, kind, snapshot_digest, pr_digest, created_at) VALUES (?, ?, ?, 'unresolved', ?, ?, ?)").run(id, run.id, c.taskId, c.snapshotDigest, c.prDigest, now());
        return { value: id, runId: run.id, kind: 'package', subject: c.taskId, actor: 'service' };
      });
    },
    /** Review H1/L6: a conflict parks the task and every (transitive) dependent, in one transaction; deps come from the approved doc. */
    recordConflict(c: { commandId: string; runId: string; taskId: string; integrationId: string; paths: string[]; pathsTotal?: number; against: string[]; dependents: string[] }): Result<{ id: string; stop: string[] }> {
      if (![c.taskId, c.integrationId, ...c.against, ...c.dependents].every(str) || !Array.isArray(c.paths) || c.paths.length > CEILINGS.conflictPaths.max || !c.paths.every((p) => typeof p === 'string')
        || (c.pathsTotal !== undefined && !(Number.isSafeInteger(c.pathsTotal) && c.pathsTotal >= c.paths.length))) return INVALID; // XAIBO-PROD-666: paths past the bound are counted
      return act(c.commandId, { kind: 'conflict', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        // V1M-T15a review H3: the chain head the conflict was found against, from the store (the measured resolution's base)
        const chainHead = (d.prepare('SELECT chain_head FROM mission_integrations WHERE id = ? AND run_id = ?').get(c.integrationId, run.id) as { chain_head: string } | undefined)?.chain_head ?? null;
        // XAIBO-PROD-687 (D-M-53): a long path or a long contributing list is cut and said; dependents are never cut (each parks)
        const max = CEILINGS.conflictPathChars.max, cut = CEILINGS.conflictAgainst.max;
        const cutAt = (p: string) => { const s = p.slice(0, max - 1), h = s.charCodeAt(s.length - 1); return h >= 0xD800 && h <= 0xDBFF ? s.slice(0, -1) : s; }; // review L4: never split a surrogate pair
        const paths = c.paths.map((p) => (p.length <= max ? p : cutAt(p) + '…'));
        const r = escalate(d, run.id, c.taskId, 'conflict', null, { integrationId: c.integrationId, chainHead, paths, ...(c.pathsTotal !== undefined && c.pathsTotal > c.paths.length ? { pathsTotal: c.pathsTotal } : {}),
          against: c.against.slice(0, cut), ...(c.against.length > cut ? { againstTotal: c.against.length } : {}) }, c.commandId);
        const stop = [...r.stop];
        for (const t of c.dependents) {
          escalate(d, run.id, null, 'blocked-dependency', null, { taskId: t, dependsOn: c.taskId }, c.commandId + ':dep:' + t);
          parkTask(d, run, t, 'blocked-dependency', c.commandId + ':dep:' + t);
          // code review M7: parked dependents stop spending too
          stop.push(...(d.prepare("SELECT id FROM mission_attempts WHERE run_id = ? AND task_id = ? AND state IN ('intent', 'launched')").all(run.id, t) as { id: string }[]).map((x) => x.id));
        }
        return { value: { id: r.id, stop }, runId: run.id, kind: 'escalation', subject: c.taskId, actor: 'service', detail: JSON.stringify({ kind: 'conflict' }) };
      });
    },

    /** V1M-T15a (D-M-10): the run's unresolved local packages, for the report. */
    packages: (runId: string): { taskId: string; snapshotDigest: string; prDigest: string }[] => read(() => (db.prepare("SELECT task_id AS taskId, snapshot_digest AS snapshotDigest, pr_digest AS prDigest FROM mission_packages WHERE run_id = ? AND kind = 'unresolved' ORDER BY created_at, rowid").all(runId) as { taskId: string; snapshotDigest: string; prDigest: string }[]), []),
    /** V1M-T14 review H1: persisted ownership of report.md / decisions.md (intent before the write, then its outcome). */
    recordArtifactWrite(c: { commandId: string; runId: string; artifact: 'report.md' | 'decisions.md'; digest: string; outcome: 'intent' | 'written' | 'failed' | 'edited' | 'removed' }): Result<number> {
      if ((c.artifact !== 'report.md' && c.artifact !== 'decisions.md') || !HEX64.test(c.digest) || !['intent', 'written', 'failed', 'edited', 'removed'].includes(c.outcome)) return INVALID;
      return act(c.commandId, { kind: 'artifact-write', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        const seq = (d.prepare('SELECT coalesce(max(seq), 0) + 1 AS n FROM mission_artifact_writes WHERE run_id = ? AND artifact = ?').get(run.id, c.artifact) as { n: number }).n;
        d.prepare('INSERT INTO mission_artifact_writes (run_id, artifact, seq, digest, outcome, at) VALUES (?, ?, ?, ?, ?, ?)').run(run.id, c.artifact, seq, c.digest, c.outcome, now());
        return { value: seq, runId: run.id, kind: 'artifact', subject: c.artifact, to: c.outcome, actor: 'service' };
      });
    },
    /** The digests this run wrote or intended for an artifact (newest last) and the latest record. */
    artifactWrites: (runId: string, artifact: string): { seq: number; digest: string; outcome: string }[] => read(() => (db.prepare('SELECT seq, digest, outcome FROM mission_artifact_writes WHERE run_id = ? AND artifact = ? ORDER BY seq').all(runId, artifact) as { seq: number; digest: string; outcome: string }[]), []),
    /** Q41: the journal time of the run's terminal transition (completed, failed, stopped). */
    runEndedAt: (runId: string): number | null => read(() => (db.prepare("SELECT max(at) AS t FROM mission_journal WHERE run_id = ? AND kind = 'run' AND to_state IN ('completed', 'failed', 'stopped')").get(runId) as { t: number | null }).t, null),
    expiredAt: (runId: string): number | null => read(() => (db.prepare('SELECT expired_at AS t FROM mission_runs WHERE id = ?').get(runId) as { t: number | null } | undefined)?.t ?? null, null),
    /** XAIBO-PROD-674 (V1M-T17f3, design and review M3/L6): one retention pass's ageing. Every ended, unexpired run with an end row
     *  ages by the wall time since the previous pass, at most a day (its first pass: since its end, at most a day); a clock behind adds
     *  nothing, so a clock set ahead adds at most a day per pass. A run with no end row never ages. Evidence can so be kept longer than
     *  45 days while the app is off (the safe direction for a purge that cannot be undone). */
    ageEndedRuns(at: number): Result<{ aged: number }> {
      if (!Number.isSafeInteger(at)) return INVALID;
      return write((d) => {
        const prior = Number((d.prepare('SELECT value FROM kv WHERE key = ?').get(RETENTION_PASS_KEY) as { value: string } | undefined)?.value ?? NaN);
        const step = Number.isSafeInteger(prior) ? Math.min(Math.max(at - prior, 0), DAY_MS) : 0;
        const ended = "(SELECT max(at) FROM mission_journal j WHERE j.run_id = mission_runs.id AND j.kind = 'run' AND j.to_state IN ('completed', 'failed', 'stopped'))";
        const aged = d.prepare(`UPDATE mission_runs SET retention_aged_ms = CASE WHEN retention_aged_ms IS NULL THEN min(max(? - ${ended}, 0), ?) ELSE retention_aged_ms + ? END
          WHERE state IN ('completed', 'failed', 'stopped') AND expired_at IS NULL AND ${ended} IS NOT NULL AND (retention_aged_ms IS NULL OR ? > 0)`).run(at, DAY_MS, step, step).changes;
        d.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(RETENTION_PASS_KEY, String(at));
        return { aged: Number(aged) };
      });
    },
    /** Review H2/M6: the run expires once; its evidence bodies and integration check/review bodies are purged in the same transaction. */
    expireRun(c: { commandId: string; runId: string }): Result<{ purged: number }> {
      return act(c.commandId, { kind: 'expire', runId: c.runId }, (d) => {
        const run = loadRun(d, c.runId);
        if (!['completed', 'failed', 'stopped'].includes(run.state)) refuse('invalid');
        // XAIBO-PROD-674 (V1M-T17f3): 45 days of retention age first (migration 040's trigger is the backstop)
        if (((d.prepare('SELECT retention_aged_ms AS a FROM mission_runs WHERE id = ?').get(run.id) as { a: number | null }).a ?? -1) < RETENTION_MS) refuse('invalid');
        const t = now();
        d.prepare('UPDATE mission_runs SET expired_at = ? WHERE id = ? AND expired_at IS NULL').run(t, run.id);
        const purged = d.prepare("UPDATE mission_evidence SET body = NULL, validity = 'invalidated', invalidated_at = coalesce(invalidated_at, ?) WHERE run_id = ? AND (body IS NOT NULL OR validity = 'valid')").run(t, run.id).changes;
        d.prepare('UPDATE mission_integrations SET check_body = NULL, review_body = NULL WHERE run_id = ? AND (check_body IS NOT NULL OR review_body IS NOT NULL)').run(run.id);
        return { value: { purged: Number(purged) }, runId: run.id, kind: 'retention', subject: run.id, actor: 'service', detail: JSON.stringify({ expired: true }) };
      });
    },

    runSpend: (runId: string) => runSpend(runId),
    taskFacts: (runId: string) => taskFacts(runId),
    runCompletion: (runId: string) => runCompletion(runId),
  };
}

export type MissionStore = ReturnType<typeof createMissionStore>;

// V1M-T04 (XAIBO-PROD-635): the worktree manifest. failed = git verifiably wrote nothing (keys freed); partial keeps them.
export const WT_STATES = ['pending', 'created', 'failed', 'partial', 'removing', 'removed'] as const;
export type WorktreeState = typeof WT_STATES[number];
export const WT_EDGES = new Set(['pending>created', 'pending>failed', 'pending>partial', 'partial>created', 'created>partial', // code review N10: no partial>failed
  'removing>removed', 'removing>created', 'removing>partial']);
const WT_BASE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const WT_SELECT = 'SELECT id, run_id, task_id, repo_key, root, path, branch, base, state, head, reason FROM mission_worktrees';
export interface WorktreeRow { id: string; run_id: string; task_id: string; repo_key: string; root: string; path: string; branch: string; base: string; state: WorktreeState; head: string | null; reason: string | null }
