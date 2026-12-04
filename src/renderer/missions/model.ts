// XAIBO-PROD-656 (V1M-T16a; design §6.14, owner-approved mock 2026-11-29, D-M-23): the Missions renderer model. main already
// parses every ask and bounds every value (src/shared/ipc.ts parseMissionAsk, MISSION_VALUE_MAX); the page checks the shapes again
// so a malformed or oversized reply reads as unavailable, never as empty. Words keep coverage and uncertainty: a refused or unknown
// Stop is never "Stopped", a draft never spent zero, a partial spend is a subtotal. Strings are data for text nodes only.
import { usdText } from '../workspace/cost/present.ts';
import { visible } from '../text.ts';

export const PAGE = 50;
export const SLICE_MAX = 16 * 1024;
const ID = /^[\x21-\x7e]{1,128}$/;
const WORD = /^[a-z][a-z-]{0,39}$/;
const STATE: Record<string, string> = { draft: 'Awaiting approval', approved: 'Approved', running: 'Running', paused: 'Paused', stopping: 'Stopping',
  stopped: 'Stopped', completed: 'Done', failed: 'Failed' };
export const STATES = Object.keys(STATE);
export const stateLabel = (s: string) => STATE[s] ?? 'Unknown state';
const TASK_STATE: Record<string, string> = { pending: 'Pending', ready: 'Ready', claimed: 'Claimed', running: 'Running', 'awaiting-evidence': 'Awaiting evidence',
  verified: 'Verified', parked: 'Parked', failed: 'Failed', unavailable: 'State unavailable' };
export const taskStateLabel = (s: string) => TASK_STATE[s] ?? 'Unknown state';
// review H1: the service's open runs; a paused run keeps its grant and may still have processes
const LIVE = new Set(['approved', 'running', 'paused', 'stopping']);

export type Coverage = 'full' | 'partial' | 'unavailable';
export interface Spend { usd: number | null; coverage: Coverage; limitUsd: number | null }
export interface MissionItem { runId: string; slug: string | null; state: string; needsYou: number; tasks: number; prepared: number; spend: Spend; endsAt: number | null }
export type NeedKind = 'answer-question' | 'resolve-escalation' | 'review-pr' | 'restore-coverage';
export interface Need { kind: NeedKind; taskId: string | null }
export interface MissionView {
  slug: string | null; state: string; pauseReason: string | null; actions: { approve: boolean; stop: boolean; resume: boolean };
  summary: { prepared: number; needsYou: number; blocked: number; spend: Spend & { tokens: number; tokenCoverage: Coverage; unpriced: number; limitTokens: number | null } };
  needs: Need[]; needsTotal: number; details: { escalations: number; packages: number; branches: number };
}
export type Evidence = 'current' | 'failed' | 'invalidated' | 'unavailable';
export interface TaskItem { id: string; role: string; tier: string; state: string; deps: string[]; evidence: Evidence }
export interface AuditItem { seq: number; at: number; kind: string | null; subject: string; from: string | null; to: string | null; actor: string | null }
export interface Slice { text: string; offset: number; next: number | null; total: number }

type O = Record<string, unknown>;
const obj = (x: unknown): x is O => typeof x === 'object' && x !== null && !Array.isArray(x);
const count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const id = (x: unknown): x is string => typeof x === 'string' && ID.test(x);
const word = (x: unknown): x is string => typeof x === 'string' && WORD.test(x);
const wordOrNull = (x: unknown) => x === null || word(x);
const cursor = (x: unknown) => x === null || count(x);
const money = (x: unknown) => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
const cov = (x: unknown): x is Coverage => x === 'full' || x === 'partial' || x === 'unavailable';
/** The value of an ok reply whose own ok flag is true, else null. */
const value = (r: unknown): O | null => (obj(r) && r.status === 'ok' && obj(r.value) && r.value.ok === true ? r.value : null);
const page = <T>(v: O | null, parse: (x: unknown) => T | null): T[] | null => {
  if (!v || !Array.isArray(v.items) || v.items.length > PAGE) return null;
  const out = v.items.map(parse);
  return out.every((x) => x !== null) ? (out as T[]) : null;
};

const spendOf = (s: unknown): Spend | null => (obj(s) && money(s.usd) && cov(s.coverage) && money(s.limitUsd)
  ? { usd: s.usd as number | null, coverage: s.coverage, limitUsd: s.limitUsd as number | null } : null);
const itemOf = (x: unknown): MissionItem | null => {
  if (!obj(x) || !id(x.runId) || !(x.slug === null || id(x.slug)) || !word(x.state) || !count(x.needsYou) || !count(x.tasks) || !count(x.prepared)) return null;
  if (!(x.endsAt === undefined || x.endsAt === null || count(x.endsAt))) return null; // V1M-T17f6: absent from an older service
  const spend = spendOf(x.spend);
  return spend ? { runId: x.runId, slug: x.slug as string | null, state: x.state, needsYou: x.needsYou, tasks: x.tasks, prepared: x.prepared, spend, endsAt: (x.endsAt ?? null) as number | null } : null;
};
export function parseList(r: unknown): { total: number; next: number | null; items: MissionItem[] } | null {
  const v = value(r);
  const items = page(v, itemOf);
  return v && items && count(v.total) && cursor(v.next) ? { total: v.total, next: v.next as number | null, items } : null;
}

const KINDS: NeedKind[] = ['answer-question', 'resolve-escalation', 'review-pr', 'restore-coverage'];
const needOf = (x: unknown): Need | null => (obj(x) && KINDS.includes(x.kind as NeedKind) && (x.taskId === null || id(x.taskId)) ? { kind: x.kind as NeedKind, taskId: x.taskId as string | null } : null);
/** XAIBO-PROD-684 (Gate M GM-5 f3): one refresh result. A good result is current (seenAt = now); a failed refresh after a good one keeps
 *  that data marked stale with its read time, never silently current; a failed first load fails. */
export type Refreshed<T extends object> = { kind: 'loading' } | { kind: 'failed' } | ({ kind: 'ok'; seenAt?: number; stale?: boolean } & T);
export function refreshed<T extends object>(s: Refreshed<T>, next: T | null, first: boolean, now: number): Refreshed<T> {
  if (next) return { kind: 'ok', ...next, seenAt: now, stale: false } as Refreshed<T>;
  return first || s.kind !== 'ok' ? { kind: 'failed' } : { ...s, stale: true };
}

export function parseView(r: unknown): MissionView | null {
  const v = value(r);
  if (!v || !(v.slug === null || id(v.slug)) || !word(v.state) || !wordOrNull(v.pauseReason) || !obj(v.actions) || !obj(v.summary) || !obj(v.details) || !count(v.needsTotal)) return null;
  const a = v.actions, s = v.summary, d = v.details;
  const sp = obj(s.spend) ? s.spend : null;
  const base = spendOf(sp);
  const needs = page({ items: v.needs }, needOf);
  if (!base || !sp || !needs || !count(sp.tokens) || !count(sp.unpriced) || !(sp.limitTokens === null || count(sp.limitTokens)) || !(sp.tokenCoverage === undefined || cov(sp.tokenCoverage))
    || !count(s.prepared) || !count(s.needsYou) || !count(s.blocked) || !count(d.escalations) || !count(d.packages) || !(d.branches === undefined || count(d.branches))
    || typeof a.approve !== 'boolean' || typeof a.stop !== 'boolean' || typeof a.resume !== 'boolean') return null;
  return { slug: v.slug as string | null, state: v.state, pauseReason: v.pauseReason as string | null, actions: { approve: a.approve, stop: a.stop, resume: a.resume },
    summary: { prepared: s.prepared, needsYou: s.needsYou, blocked: s.blocked, spend: { ...base, tokens: sp.tokens as number,
      // XAIBO-PROD-687: an older service reads as unavailable, so the page says at least, never a false complete total
      tokenCoverage: (sp.tokenCoverage ?? 'unavailable') as Coverage, unpriced: sp.unpriced as number, limitTokens: sp.limitTokens as number | null } },
    needs, needsTotal: v.needsTotal, details: { escalations: d.escalations, packages: d.packages, branches: (d.branches ?? 0) as number } };
}

const EVIDENCE: Evidence[] = ['current', 'failed', 'invalidated', 'unavailable'];
const taskOf = (x: unknown): TaskItem | null => (obj(x) && id(x.id) && word(x.role) && word(x.tier) && word(x.state) && Array.isArray(x.deps) && x.deps.length <= 64 /* the tasks schema's deps cap (service views send them uncut) */ && x.deps.every(id)
  && EVIDENCE.includes(x.evidence as Evidence) ? { id: x.id, role: x.role, tier: x.tier, state: x.state, deps: [...x.deps as string[]], evidence: x.evidence as Evidence } : null);
export function parseTasks(r: unknown): { total: number; next: number | null; items: TaskItem[] } | null {
  const v = value(r);
  const items = page(v, taskOf);
  return v && items && count(v.total) && cursor(v.next) ? { total: v.total, next: v.next as number | null, items } : null;
}
const auditOf = (x: unknown): AuditItem | null => (obj(x) && count(x.seq) && count(x.at) && wordOrNull(x.kind) && id(x.subject) && wordOrNull(x.from) && wordOrNull(x.to) && wordOrNull(x.actor)
  ? { seq: x.seq, at: x.at, kind: x.kind as string | null, subject: x.subject, from: x.from as string | null, to: x.to as string | null, actor: x.actor as string | null } : null);
export function parseAudit(r: unknown): { next: number | null; items: AuditItem[] } | null {
  const v = value(r);
  const items = page(v, auditOf);
  return v && items && cursor(v.next) ? { next: v.next as number | null, items } : null;
}
export function parseSlice(r: unknown): Slice | null {
  const v = value(r);
  return v && typeof v.text === 'string' && v.text.length <= SLICE_MAX && count(v.offset) && cursor(v.next) && count(v.total)
    ? { text: v.text, offset: v.offset, next: v.next as number | null, total: v.total } : null;
}

const limit = (n: number | null) => (n === null ? '' : ` / $${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`);
/** Design §6.14.3: retains coverage words; a draft has not started (never zero spend); a partial amount is a subtotal. */
export function spendText(s: Spend, state: string): string {
  if (s.usd === null) return state === 'draft' ? 'Not started' : `Spend unavailable${limit(s.limitUsd)}`;
  return s.coverage === 'full' ? `${usdText(s.usd)}${limit(s.limitUsd)}` : `${usdText(s.usd)} subtotal${limit(s.limitUsd)} · total unavailable`;
}

/** XAIBO-PROD-696 (design §6.14 DD5): a list row's facts after its state: Needs you when nonzero; PR ready and spend once started
 *  (Not started is said once on the page; a measured zero spend stays in Details; unavailable or partial spend is always said). */
export function rowFacts(m: MissionItem): string[] {
  const out = m.needsYou > 0 ? [`Needs you ${m.needsYou}`] : [];
  if (m.state === 'draft') return out;
  if (m.prepared > 0) out.push(`${m.prepared} PR ready`);
  if (!(m.spend.usd === 0 && m.spend.coverage === 'full')) out.push(spendText(m.spend, m.state));
  return out;
}
/** The page's one summary line: Not started (and the planned task count) before a run; known nonzero progress and spend after. */
export function summaryLine(v: Pick<MissionView, 'state' | 'summary'>, planned: number | null): string {
  if (v.state === 'draft') return `Not started${planned === null ? '' : ` · ${planned} planned ${planned === 1 ? 'task' : 'tasks'}`}`;
  const s = v.summary;
  return [s.prepared > 0 && `${s.prepared} PR ready`, s.needsYou > 0 && `Needs you ${s.needsYou}`, s.blocked > 0 && `${s.blocked} blocked`, spendText(s.spend, v.state)]
    .filter(Boolean).join(' · ');
}
/** No Evidence unavailable boilerplate on a task nothing has attempted yet (pending, ready). */
export const evidenceShown = (t: TaskItem) => !(t.evidence === 'unavailable' && (t.state === 'pending' || t.state === 'ready'));

/** Design §6.14.4: one line and one action each, with the design's action names. */
export function needText(n: Need): { line: string; action: string } {
  const t = n.taskId ?? 'a task';
  switch (n.kind) {
    case 'answer-question': return { line: `Question parked: ${t}`, action: 'Answer question' };
    case 'resolve-escalation': return { line: `Escalated: ${t}`, action: 'Resolve escalation' };
    case 'review-pr': return { line: 'Local PR package ready', action: 'Review PR' };
    case 'restore-coverage': return { line: 'A price is missing: spend total unavailable', action: 'Restore coverage' };
  }
}
export const evidenceText = (e: Evidence) => (e === 'unavailable' ? 'Evidence unavailable' : e[0]!.toUpperCase() + e.slice(1));

/** Design §6.14.5: Stopping, failure and unknown stay explicit; a timeout or refusal is never proof of Stopped. */
export function stopText(r: unknown): string {
  if (obj(r) && r.status === 'refused' && typeof r.code === 'string' && WORD.test(r.code)) return `Stop result unavailable (${r.code}). Try Stop again.`;
  const v = obj(r) && r.status === 'ok' && obj(r.value) ? r.value : null;
  if (!v || typeof v.journaled !== 'boolean' || !Array.isArray(v.results) || v.results.length > 64) return 'Stop result unavailable. Try Stop again.';
  // review L1: one malformed lease makes the whole result unavailable; survivors count whatever stopped says; a code is unconfirmed
  if (!v.results.every((x) => obj(x) && typeof x.stopped === 'boolean' && Array.isArray(x.survivors))) return 'Stop result unavailable. Try Stop again.';
  const res = v.results as O[];
  const left = res.reduce((n, x) => n + (x.survivors as unknown[]).length, 0);
  if (left) return `Stop failed: ${left} ${left === 1 ? 'process' : 'processes'} still running.`;
  const code = res.find((x) => x.stopped !== true)?.code;
  if (res.some((x) => x.stopped !== true)) return typeof code === 'string' && WORD.test(code) ? `Stop unconfirmed (${code}). Try Stop again.` : 'Stop unconfirmed. Try Stop again.';
  // XAIBO-PROD-678 (V1M-T17f6, D-M-32 item 1): neither journaled nor saved as a stop mark, so a main restart would drive the run again
  if (v.durable !== undefined && typeof v.durable !== 'boolean') return 'Stop result unavailable. Try Stop again.'; // code review 6
  if (v.durable === false) return 'Stop unconfirmed: not saved, so a restart of Xaibo would lose it. Try Stop again.';
  if (!v.journaled) return 'Stop requested. Result unavailable.';
  if (!res.length) return 'Stopped. No mission processes were running.';
  const ms = Math.max(...res.map((x) => (count(x.elapsedMs) ? x.elapsedMs : 0)));
  return ms ? `Stopped in ${(ms / 1000).toFixed(1)} s.` : 'Stopped.';
}

export const nameOf = (m: { slug: string | null; runId?: string }) => m.slug ?? 'Unnamed mission';
/** XAIBO-PROD-678 (V1M-T17f6, design §6.14.3): the strip's time left in whole minutes (authority pauses the run at its limit). */
export function leftText(endsAt: number, now: number): string {
  const ms = endsAt - now;
  if (ms <= 0) return 'Time limit reached';
  if (ms < 60_000) return '<1 min left';
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  // design §7 durations: zero leading units omitted, later ones kept; a day unit from 24 h (code review 4)
  return (d ? d + ' d ' + (h % 24) + ' h ' + (m % 60) + ' min' : h ? h + ' h ' + (m % 60) + ' min' : m + ' min') + ' left';
}
/** The run strip: runs that may still hold authority or processes (design §6.14.3). */
export const liveRuns = (items: MissionItem[]) => items.filter((i) => LIVE.has(i.state));
/** Code review M2: a run with a Stop result stays on the strip (its last known state) until the owner dismisses the result. */
export const stripRuns = (items: MissionItem[], notes: Record<string, string>) => items.filter((i) => LIVE.has(i.state) || Object.hasOwn(notes, i.runId));
export const STOPPING = 'Stopping…';
/** Failures, unconfirmed and unknown results are announced once (a fresh alert element); others stay silent. */
export const urgentStop = (t: string) => /^Stop (failed|unconfirmed|result unavailable)/.test(t);
/** ponytail: search and state filter apply to the loaded pages only; a service-side search when inventories outgrow a few pages. */
export const filterItems = (items: MissionItem[], query: string, state: string) => {
  const q = query.trim().toLowerCase();
  return items.filter((i) => (state === 'all' || i.state === state) && (!q || nameOf(i).toLowerCase().includes(q)));
};

// XAIBO-PROD-657 (V1M-T16b; .handoff/v1m-t16b-design.md v2): approval preview, outcomes, run names. Repository text is shown with
// text.ts visible()/visibleBlock() (controls and bidi visible, as everywhere else; code review 1).
type Named = { runId: string; slug: string | null };
/** T16a review L5: the name alone, or with the run id when another run shares it, so every Stop and Dismiss name is unique. */
export const runName = (r: Named, peers: Named[]) => { const n = nameOf(r); return peers.some((p) => p.runId !== r.runId && nameOf(p) === n) ? `${n} (${r.runId})` : n; };
export const stopLabel = (r: Named, peers: Named[]) => `Stop ${runName(r, peers)} run`;
export const isLive = (state: string) => LIVE.has(state);

export interface ApprovalPreview {
  slug: string; repoKey: string; tasks: number; may: string[]; wont: string[];
  limits: { workers: number; wallMinutes: number; tokens: number; costUsd: number; target: string; launchCapUsd: number };
  managed: string; principals: { author: number; reviewer: number; check: number };
  checks: { executable: string; args: string[]; cwd: string; timeoutSec: number }[]; pins: { name: string; path: string; sha: string }[];
  policy: { key: string; value: string; changed: boolean }[]; questions: { id: string; blocking: boolean; decision: string; text: string | null }[];
  contracts: { role: string; digest: string; agent: string; pin: string | null }[]; worktree: { root: string; base: string; branchPrefix: string };
  claims: { paths: number }; inputsDigest: string; policyDigest: string; narrowed: string[]; disabled: string[];
}
export type Approval = { kind: 'ok'; s: ApprovalPreview } | { kind: 'locked'; locks: string[] } | { kind: 'refused'; code: string };
const LOCK = /^[a-z][a-z-]{0,39}(:[\w.[\]-]{1,80})?$/;
const TRANSIENT = new Set(['busy', 'failed', 'unavailable', 'timeout', 'restart', 'exit']);
// security review 1: strings as long as main's dialog budget (DETAIL_MAX) admits; main refuses an oversize summary itself
const str = (x: unknown): x is string => typeof x === 'string' && x.length <= 6000;
const strOrNull = (x: unknown) => x === null || str(x);
const list = (x: unknown, max: number, each: (e: unknown) => boolean): x is unknown[] => Array.isArray(x) && x.length <= max && x.every(each);
const strs = (x: unknown): x is string[] => list(x, 64, str);
const many = (x: unknown): x is string[] => list(x, 256, str);
const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const has = (x: unknown, keys: string[], ok: (v: unknown) => boolean) => obj(x) && keys.every((k) => ok(x[k]));
const summaryOk = (s: O): boolean => str(s.slug) && str(s.repoKey) && count(s.tasks) && strs(s.may) && strs(s.wont)
  && has(s.limits, ['workers', 'wallMinutes', 'tokens'], count) && has(s.limits, ['costUsd', 'launchCapUsd'], num) && has(s.limits, ['target'], str)
  && str(s.managed) && has(s.principals, ['author', 'reviewer', 'check'], count)
  && list(s.checks, 256, (c) => has(c, ['executable', 'cwd'], str) && has(c, ['timeoutSec'], count) && obj(c) && many(c.args))
  && list(s.pins, 256, (p) => has(p, ['name', 'path', 'sha'], str))
  && list(s.policy, 256, (p) => has(p, ['key', 'value'], str) && has(p, ['changed'], (v) => typeof v === 'boolean'))
  && list(s.questions, 256, (q) => has(q, ['id', 'decision'], str) && has(q, ['blocking'], (v) => typeof v === 'boolean') && has(q, ['text'], strOrNull))
  && list(s.contracts, 8, (c) => has(c, ['role', 'digest', 'agent'], str) && has(c, ['pin'], strOrNull))
  && has(s.worktree, ['root', 'base', 'branchPrefix'], str) && has(s.claims, ['paths'], count) && str(s.inputsDigest) && str(s.policyDigest) && many(s.narrowed) && many(s.disabled);
/** main's approvalPreview reply, re-validated; only the fields the sheet shows are kept. Malformed or oversized is unavailable (null). */
export function parseApproval(r: unknown): Approval | null {
  if (!obj(r)) return null;
  if (r.status === 'locked') return Array.isArray(r.locks) && r.locks.length <= 64 ? { kind: 'locked', locks: r.locks.filter((l): l is string => typeof l === 'string' && LOCK.test(l)) } : null;
  // code review 2: a refusal that a retry can clear reads as unavailable (the sheet offers Retry); a lasting one keeps its reason
  if (r.status === 'refused') return word(r.code) && !TRANSIENT.has(r.code) ? { kind: 'refused', code: r.code } : null;
  const s = r.status === 'ok' && obj(r.value) && obj(r.value.summary) ? r.value.summary : null;
  if (!s || !summaryOk(s)) return null;
  const l = s.limits as O, w = s.worktree as O, p = s.principals as O;
  return { kind: 'ok', s: {
    slug: s.slug as string, repoKey: s.repoKey as string, tasks: s.tasks as number, may: [...s.may as string[]], wont: [...s.wont as string[]],
    limits: { workers: l.workers as number, wallMinutes: l.wallMinutes as number, tokens: l.tokens as number, costUsd: l.costUsd as number, target: l.target as string, launchCapUsd: l.launchCapUsd as number },
    managed: s.managed as string, principals: { author: p.author as number, reviewer: p.reviewer as number, check: p.check as number },
    checks: (s.checks as O[]).map((c) => ({ executable: c.executable as string, args: [...c.args as string[]], cwd: c.cwd as string, timeoutSec: c.timeoutSec as number })),
    pins: (s.pins as O[]).map((x) => ({ name: x.name as string, path: x.path as string, sha: x.sha as string })),
    policy: (s.policy as O[]).map((x) => ({ key: x.key as string, value: x.value as string, changed: x.changed as boolean })),
    questions: (s.questions as O[]).map((q) => ({ id: q.id as string, blocking: q.blocking as boolean, decision: q.decision as string, text: q.text as string | null })),
    contracts: (s.contracts as O[]).map((c) => ({ role: c.role as string, digest: c.digest as string, agent: c.agent as string, pin: c.pin as string | null })),
    worktree: { root: w.root as string, base: w.base as string, branchPrefix: w.branchPrefix as string }, claims: { paths: (s.claims as O).paths as number },
    inputsDigest: s.inputsDigest as string, policyDigest: s.policyDigest as string, narrowed: [...s.narrowed as string[]], disabled: [...s.disabled as string[]] } };
}

const LOCK_TEXT: Record<string, string> = {
  unprovisioned: 'Mission setup incomplete', 'check-not-installed': 'A check is not installed', 'target-missing': 'The target branch does not exist',
  'inputs-changed': 'The mission documents changed since intake', 'inputs-unavailable': 'The mission documents cannot be read', 'threshold-too-low': 'The cost threshold is below one launch',
  'slug-too-long': 'The mission name is too long for its branches', template: 'The worktree settings are not valid', identity: 'The repository is not the one reviewed at intake',
  'branch-prefix-in-use': 'Task branches for this mission already exist', 'no-git': 'Git is unavailable', 'git-failed': 'Git could not read the repository', 'grant-invalid': 'The run limits are not valid',
  'network-off': 'Provider access is off in Settings → Autonomy', 'no-author-slot': 'No author account is set up', 'no-reviewer-principal': 'No reviewer account is set up',
  'no-check-principal': 'No check account is set up', 'no-author-agent': 'No author agent is allowed', 'no-reviewer-agent': 'No qualified reviewer agent is allowed',
  'not-configured': 'Settings → Autonomy is not saved yet', widening: 'A mission override widens policy', 'limit-exceeded': 'A mission limit exceeds Settings → Autonomy',
  'not-draft': 'This run is no longer awaiting approval', 'not-paused': 'This run is not paused', oversize: 'The approval details are too long to show', busy: 'Another approval is in progress',
  cooldown: 'Wait a few seconds after Cancel', unavailable: 'The service is unavailable', changed: 'Details changed. Review again.', conflict: 'The run was already approved or changed',
  expired: 'The review expired. Review again.', failed: 'The request failed', invalid: 'The request was not valid',
  // XAIBO-PROD-659 (V1M-T16d, design review 4): intake refusals and blockers, one table for every mission word
  unanswered: 'Answer question', 'unresolved-default': 'Accept or answer the default of question', 'consent-oversize': 'The answers are too long together',
  'not-repository': 'That folder is not a Git repository root', 'native-store': 'That folder is inside an agent data folder', symlink: 'A mission folder is a link',
  'not-directory': 'A mission folder is not a folder', 'tasks-invalid': 'tasks.json is not valid', encoding: 'A mission document is not UTF-8 text',
  'too-large': 'The mission documents are too large', 'denied-unavailable': 'Xaibo is still reading its protected folders; try again in a moment',
  missing: 'A mission document is missing: write prd.md, plan.md and tasks.json first', 'not-regular': 'A mission document is not a regular file',
  unreadable: 'A mission document cannot be read', 'control-char': 'A document contains control characters',
  sensitive: 'A document looks like it contains a secret or a private identifier', 'invalid-root': 'The mission folder path is not valid',
  'no-default': 'That question has no default', 'not-found': 'This intake was closed. Start again',
};
/** Words for a lock or refusal code (optionally ':' and the field); an unknown code stays visible as data. */
export function lockText(l: string): string {
  const i = l.indexOf(':'), code = i < 0 ? l : l.slice(0, i), at = i < 0 ? '' : l.slice(i + 1);
  const words = Object.hasOwn(LOCK_TEXT, code) ? LOCK_TEXT[code]! : null;
  // design review 4: an at part can be an owner-written question id or pattern: shown with controls visible
  return words ? (at ? `${words} (${visible(at)})` : words) : `Locked (${visible(l)})`;
}
const UNKNOWN = 'Approval outcome unknown. Check the run before approving again.';
/** Design §6.14.5: an unknown or malformed submit outcome is never approved; the owner reconciles before a retry (never a second grant). */
export function approveOutcome(r: unknown): { state: 'approved' | 'cancelled' | 'refused' | 'unknown'; note: string } | { state: 'locked'; note: string; locks: string[] } {
  if (obj(r) && r.status === 'approved') return { state: 'approved', note: 'Run approved.' };
  if (obj(r) && r.status === 'cancelled') return { state: 'cancelled', note: '' };
  const a = parseApproval(r);
  if (a?.kind === 'locked') return { state: 'locked', note: a.locks.length ? lockText(a.locks[0]!) : 'Locked', locks: a.locks };
  if (a?.kind === 'refused') return { state: 'refused', note: lockText(a.code) };
  return { state: 'unknown', note: UNKNOWN };
}
export function resumeText(r: unknown): string {
  if (obj(r) && r.status === 'resumed') return 'Resumed.';
  if (obj(r) && r.status === 'cancelled') return '';
  return obj(r) && r.status === 'refused' && word(r.code) ? `Resume refused: ${lockText(r.code)}` : 'Resume result unavailable.';
}
