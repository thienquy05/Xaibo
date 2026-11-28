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
import { familyOf } from './review.ts';
import { MAX_MESSAGES, type LaunchUsage, type Tokens } from './ingestion.ts';
import { ATTEMPT_STATES, DISPATCH, permitted, RUN_STATES, TASK_STATES, type Actor, type AttemptState, type Kind, type RunState, type TaskState } from './state.ts';

export const MISSION_SCHEMA = 1;
export const MAX_SNAPSHOT_BYTES = 1 << 20;
const MAX_TEXT = 1024;
const MAX_REASON = 256;
const MAX_BODY = 8192;
const MAX_ITEMS = 256;
const MAX_EVIDENCE = 64;
const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[\x21-\x7e]{1,128}$/;
const EVIDENCE_KINDS = ['check', 'review', 'snapshot', 'ingest'] as const;
// SQLite primary codes that mean the store itself failed: READONLY, IOERR, CORRUPT, FULL, CANTOPEN, NOTADB (review M8).
const STORAGE = new Set([8, 10, 11, 13, 14, 26]); // + READONLY (code review L7)

export type Refusal = 'halted' | 'invalid' | 'not-found' | 'conflict' | 'unavailable' | 'not-running' | 'stopped' | 'busy' | 'evidence' | 'failed';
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
const INVALID: Result<never> = { ok: false, code: 'invalid' };
const AGENT = /^[a-z0-9-]{1,64}$/;
const REASON = /^[a-z-]{1,32}$/;
const COVERAGE = ['full', 'partial', 'unavailable'];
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
  && ((e as { code: unknown }).code !== null || (e as { signal: unknown }).signal !== null);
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
    if (!str(commandId)) return INVALID;
    const digest = sha(JSON.stringify(request));
    let out: { dup: boolean; value: T };
    try {
      db.exec('PRAGMA fullfsync = ON; PRAGMA synchronous = FULL');
      out = writer.transact((d) => {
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
    return out.dup ? { ok: true, value: out.value, duplicate: true } : { ok: true, value: out.value };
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
  const runSpend = (runId: string) => {
    return read(() => {
      const launches = db.prepare(`SELECT id, state FROM mission_attempts WHERE run_id = ? AND pid IS NOT NULL
        UNION ALL SELECT id, state FROM mission_reviews WHERE run_id = ? AND launched_at IS NOT NULL`).all(runId, runId) as { id: string; state: string }[];
      const rows = new Map((db.prepare('SELECT launch_id, tokens, token_coverage, amount_usd, coverage, gaps FROM mission_usage WHERE run_id = ?').all(runId) as
        { launch_id: string; tokens: string; token_coverage: string; amount_usd: number | null; coverage: string; gaps: string }[]).map((r) => [r.launch_id, r]));
      const tokens: Tokens = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
      const gaps = new Set<string>();
      let amount = 0, known = false, recorded = 0, running = 0, unpriced = 0, tokenGap = false;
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
        TOKEN_KEYS.forEach((k, i) => { tokens[k] = tokens[k] === null || t[i] === null ? null : tokens[k]! + t[i]!; });
        if (u.token_coverage !== 'full') tokenGap = true;
      }
      return {
        amountUsd: known ? amount : null, coverage: (!known ? 'unavailable' : gaps.size ? 'partial' : 'full') as 'full' | 'partial' | 'unavailable',
        gaps: [...gaps].sort(), tokens, tokenCoverage: (!launches.length ? 'unavailable' : tokenGap ? 'partial' : 'full') as 'full' | 'partial' | 'unavailable',
        launches: launches.length, recorded, running, unpriced,
      };
    }, { amountUsd: null, coverage: 'unavailable' as const, gaps: ['halted'], tokens: { uncachedInput: null, cacheRead: null, cacheWrite: null, output: null } as Tokens, tokenCoverage: 'unavailable' as const, launches: 0, recorded: 0, running: 0, unpriced: 0 });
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
      const escalated = !!db.prepare("SELECT 1 FROM mission_reviews WHERE run_id = ? AND verdict = 'escalate'").get(runId)
        || (db.prepare("SELECT detail FROM mission_journal WHERE run_id = ? AND kind = 'task' AND to_state = 'parked'").all(runId) as { detail: string | null }[])
          .some((r) => { const x = bodyOf(r.detail)?.reason; return x === 'escalate' || x === 'rounds'; });
      const blocking = facts.filter((f) => f.blocked !== null).map((f) => ({ taskId: f.taskId, reason: f.blocked! }));
      return { complete: complete && !blocking.length, mergeEligible: complete && cross && !blocking.length && !escalated, escalated, blocking, spend };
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
        if (run.state === 'draft') d.prepare('UPDATE mission_runs SET grant_digest = ? WHERE id = ?').run(grantDigest, run.id);
        else if (run.grant_digest !== grantDigest) refuse('conflict');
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
        if (from === 'parked' && c.to === 'ready') { if (liveAttempts(d, run.id, c.taskId)) refuse('busy'); releaseClaims(d, run.id, c.taskId); }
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
        const a = d.prepare('SELECT run_id, task_id, state FROM mission_attempts WHERE id = ?').get(c.attemptId) as { run_id: string; task_id: string; state: AttemptState } | undefined ?? refuse('not-found');
        const run = loadRun(d, a.run_id);
        allow('attempt', run, a.state, c.to, c.actor);
        // V1M-T10 review L7: an attempt session is unique and never a reviewer session
        if (c.session !== undefined && (d.prepare('SELECT 1 FROM mission_attempts WHERE session = ?').get(c.session) || d.prepare('SELECT 1 FROM mission_reviews WHERE session = ?').get(c.session))) refuse('conflict');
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
      if (!str(c.attemptId) || !EVIDENCE_KINDS.includes(c.kind) || !HEX64.test(c.digest) || (c.body !== undefined && !text(c.body, MAX_BODY))) return INVALID;
      return act(c.commandId, { kind: 'evidence', attemptId: c.attemptId, evidenceKind: c.kind, digest: c.digest, body: c.body ?? null }, (d) => {
        const a = d.prepare('SELECT run_id, state FROM mission_attempts WHERE id = ?').get(c.attemptId) as { run_id: string; state: AttemptState } | undefined ?? refuse('not-found');
        if (c.kind === 'check' && a.state !== 'ended') refuse('invalid'); // V1M-T09 review H1: checks only verify an attempt that has ended
        if (c.kind === 'review') refuse('invalid'); // V1M-T08 code review H-1: review evidence only from completeReview
        const run = loadRun(d, a.run_id);
        const id = newId();
        d.prepare("INSERT INTO mission_evidence (id, run_id, attempt_id, kind, validity, digest, body, created_at) VALUES (?, ?, ?, ?, 'valid', ?, ?, ?)")
          .run(id, run.id, c.attemptId, c.kind, c.digest, c.body ?? null, now());
        return { value: id, runId: run.id, kind: 'evidence', subject: id, to: 'valid', actor: 'service' };
      });
    },

    /** V1M-T08 (XAIBO-PROD-640, review H3/M3): a review launch is journaled behind the dispatch gate; the author's principal and session
     *  come from the attempt row (principal, native session set at launch); the reviewer may share neither; one per (attempt, snapshot). */
    recordReviewIntent(c: { commandId: string; runId: string; taskId: string; attemptId: string; principal: string; session: string; contractDigest: string; snapshotDigest: string; promptSha: string; diffSha: string; retries?: number; agent?: string }): Result<string> {
      if (!str(c.taskId) || !str(c.attemptId) || !text(c.principal, 128) || !text(c.session, 64) || ![c.contractDigest, c.snapshotDigest, c.promptSha, c.diffSha].every((x) => HEX64.test(x)) || (c.agent !== undefined && !AGENT.test(c.agent))) return INVALID;
      return act(c.commandId, { kind: 'review-intent', ...c, commandId: undefined }, (d) => {
        const run = loadRun(d, c.runId);
        if (latched.has(run.id)) refuse('stopped');
        if (run.state !== 'running') refuse('not-running');
        if (loadTask(d, run.id, c.taskId) !== 'awaiting-evidence') refuse('invalid');
        const a = d.prepare('SELECT id, principal, session, state FROM mission_attempts WHERE run_id = ? AND task_id = ? ORDER BY n DESC LIMIT 1').get(run.id, c.taskId) as { id: string; principal: string; session: string | null; state: string } | undefined;
        if (!a || a.id !== c.attemptId || a.state !== 'ended' || !a.session) refuse('invalid');
        // code review low: the reviewer is none of the run's authors, by principal or session
        if (d.prepare('SELECT 1 FROM mission_attempts WHERE run_id = ? AND (principal = ? OR session = ?)').get(run.id, c.principal, c.session)) refuse('conflict');
        if (d.prepare('SELECT 1 FROM mission_attempts WHERE session = ?').get(c.session)) refuse('conflict'); // V1M-T10 code review L-2: in any run
        // code review M-3: a review may be abandoned and relaunched at most 'retries' times per attempt (no shopping for an approval)
        const retries = c.retries ?? 1;
        if (!Number.isSafeInteger(retries) || retries < 0) refuse('invalid'); // re-review: NaN would disable the ceiling
        if ((d.prepare("SELECT count(*) AS n FROM mission_reviews WHERE attempt_id = ? AND state = 'abandoned'").get(c.attemptId) as { n: number }).n > retries) refuse('busy');
        const id = newId(), t = now();
        d.prepare(`INSERT INTO mission_reviews (id, run_id, task_id, attempt_id, principal, session, contract_digest, snapshot_digest, prompt_sha, diff_sha, state, agent, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'intent', ?, ?, ?)`).run(id, run.id, c.taskId, c.attemptId, c.principal, c.session, c.contractDigest, c.snapshotDigest, c.promptSha, c.diffSha, c.agent ?? null, t, t);
        return { value: id, runId: run.id, kind: 'review', subject: id, from: null, to: 'intent', actor: 'service' };
      });
    },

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
      if (!str(c.reviewId) || !['approve', 'changes', 'escalate'].includes(c.verdict) || !HEX64.test(c.findingsDigest) || (c.body !== undefined && !text(c.body, MAX_BODY))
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
        const v = (d.prepare("SELECT verdict FROM mission_reviews WHERE attempt_id = ? AND state = 'ended' ORDER BY created_at DESC, rowid DESC LIMIT 1").get(c.attemptId) as { verdict: string } | undefined)?.verdict;
        if (v !== 'changes' && v !== 'escalate') refuse('invalid');
        const reviewed = (d.prepare("SELECT count(*) AS n FROM mission_reviews WHERE run_id = ? AND task_id = ? AND state = 'ended' AND verdict = 'changes'").get(run.id, c.taskId) as { n: number }).n;
        const attempts = (d.prepare('SELECT count(*) AS n FROM mission_attempts WHERE run_id = ? AND task_id = ?').get(run.id, c.taskId) as { n: number }).n;
        // V1M-T10 review L9 / carried T08: a Stop parks with reason 'stopped' (never an escalation); a paused run decides after resume
        const stopped = latched.has(run.id);
        if (!stopped && run.state !== 'running') refuse('not-running');
        const exhausted = !(reviewed < c.rounds && attempts < c.rounds * (1 + c.retries));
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
      return read(() => (db.prepare('SELECT state, n, task_id AS taskId, pid, pid_start AS pidStart FROM mission_attempts WHERE id = ?').get(attemptId) as { state: AttemptState; n: number; taskId: string } | undefined) ?? null, null);
    },
    /** Missing evidence is unavailable, never a pass. */
    evidenceValidity(attemptId: string, kind: EvidenceKind): 'valid' | 'invalidated' | 'unavailable' {
      const rows = read(() => db.prepare('SELECT validity FROM mission_evidence WHERE attempt_id = ? AND kind = ?').all(attemptId, kind) as { validity: string }[], []);
      return rows.some((r) => r.validity === 'valid') ? 'valid' : rows.length ? 'invalidated' : 'unavailable';
    },
    journal(runId: string) {
      return read(() => db.prepare('SELECT seq, command_id, kind, subject, from_state, to_state, actor, detail FROM mission_journal WHERE run_id = ? ORDER BY seq').all(runId) as
        { seq: number; command_id: string; kind: string; subject: string; from_state: string | null; to_state: string | null; actor: Actor; detail: string | null }[], []);
    },

    /** V1M-T10 (review H2, M1, M9, L5): one write-once usage row per launch that really launched, recorded after it exited (the
     *  observed exit is required); run and kind come from the launch row; usage after a Stop is still recorded. */
    recordUsage(c: { commandId: string; kind: 'attempt' | 'review'; launchId: string; exit: { code: number | null; signal: string | null }; usage: LaunchUsage }): Result<string> {
      if ((c.kind !== 'attempt' && c.kind !== 'review') || !str(c.launchId) || !exitOk(c.exit) || !usageOk(c.usage)) return INVALID;
      return act(c.commandId, { kind: 'usage', launchKind: c.kind, launchId: c.launchId, exit: c.exit, usage: c.usage }, (d) => {
        const row = (c.kind === 'attempt'
          ? d.prepare('SELECT run_id, state, pid AS marker FROM mission_attempts WHERE id = ?').get(c.launchId)
          : d.prepare('SELECT run_id, state, launched_at AS marker FROM mission_reviews WHERE id = ?').get(c.launchId)) as { run_id: string; state: string; marker: number | null } | undefined ?? refuse('not-found');
        if (row.marker === null || (c.kind === 'attempt' ? row.state !== 'ended' : row.state !== 'ended' && row.state !== 'abandoned')) refuse('invalid');
        if (d.prepare('SELECT 1 FROM mission_usage WHERE launch_id = ?').get(c.launchId)) refuse('conflict');
        const u = c.usage;
        d.prepare(`INSERT INTO mission_usage (launch_id, run_id, launch_kind, tokens, token_coverage, amount_usd, basis, coverage, gaps, messages, price_revision_id, exit_code, exit_signal, recorded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.launchId, row.run_id, c.kind, JSON.stringify(TOKEN_KEYS.map((k) => u.tokens[k])), u.tokenCoverage, u.amountUsd,
          u.basis, u.coverage, JSON.stringify(u.gaps), u.messages, u.priceRevisionId ?? null, c.exit.code, c.exit.signal, now());
        return { value: c.launchId, runId: row.run_id, kind: 'usage', subject: c.launchId, actor: 'supervisor' };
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
const WT_EDGES = new Set(['pending>created', 'pending>failed', 'pending>partial', 'partial>created', 'created>partial', // code review N10: no partial>failed
  'removing>removed', 'removing>created', 'removing>partial']);
const WT_BASE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const WT_SELECT = 'SELECT id, run_id, task_id, repo_key, root, path, branch, base, state, head, reason FROM mission_worktrees';
export interface WorktreeRow { id: string; run_id: string; task_id: string; repo_key: string; root: string; path: string; branch: string; base: string; state: WorktreeState; head: string | null; reason: string | null }
