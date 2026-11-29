// XAIBO-PROD-656 (V1M-T16a; design §6.14, owner-approved mock 2026-11-29, D-M-23): the Missions renderer model. main already
// parses every ask and bounds every value (src/shared/ipc.ts parseMissionAsk, MISSION_VALUE_MAX); the page checks the shapes again
// so a malformed or oversized reply reads as unavailable, never as empty. Words keep coverage and uncertainty: a refused or unknown
// Stop is never "Stopped", a draft never spent zero, a partial spend is a subtotal. Strings are data for text nodes only.
import { usdText } from '../workspace/cost/present.ts';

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
export interface MissionItem { runId: string; slug: string | null; state: string; needsYou: number; tasks: number; prepared: number; spend: Spend }
export type NeedKind = 'answer-question' | 'resolve-escalation' | 'review-pr' | 'restore-coverage';
export interface Need { kind: NeedKind; taskId: string | null }
export interface MissionView {
  slug: string | null; state: string; pauseReason: string | null; actions: { approve: boolean; stop: boolean; resume: boolean };
  summary: { prepared: number; needsYou: number; blocked: number; spend: Spend & { tokens: number; unpriced: number; limitTokens: number | null } };
  needs: Need[]; needsTotal: number; details: { escalations: number; packages: number };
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
  const spend = spendOf(x.spend);
  return spend ? { runId: x.runId, slug: x.slug as string | null, state: x.state, needsYou: x.needsYou, tasks: x.tasks, prepared: x.prepared, spend } : null;
};
export function parseList(r: unknown): { total: number; next: number | null; items: MissionItem[] } | null {
  const v = value(r);
  const items = page(v, itemOf);
  return v && items && count(v.total) && cursor(v.next) ? { total: v.total, next: v.next as number | null, items } : null;
}

const KINDS: NeedKind[] = ['answer-question', 'resolve-escalation', 'review-pr', 'restore-coverage'];
const needOf = (x: unknown): Need | null => (obj(x) && KINDS.includes(x.kind as NeedKind) && (x.taskId === null || id(x.taskId)) ? { kind: x.kind as NeedKind, taskId: x.taskId as string | null } : null);
export function parseView(r: unknown): MissionView | null {
  const v = value(r);
  if (!v || !(v.slug === null || id(v.slug)) || !word(v.state) || !wordOrNull(v.pauseReason) || !obj(v.actions) || !obj(v.summary) || !obj(v.details) || !count(v.needsTotal)) return null;
  const a = v.actions, s = v.summary, d = v.details;
  const sp = obj(s.spend) ? s.spend : null;
  const base = spendOf(sp);
  const needs = page({ items: v.needs }, needOf);
  if (!base || !sp || !needs || !count(sp.tokens) || !count(sp.unpriced) || !(sp.limitTokens === null || count(sp.limitTokens))
    || !count(s.prepared) || !count(s.needsYou) || !count(s.blocked) || !count(d.escalations) || !count(d.packages)
    || typeof a.approve !== 'boolean' || typeof a.stop !== 'boolean' || typeof a.resume !== 'boolean') return null;
  return { slug: v.slug as string | null, state: v.state, pauseReason: v.pauseReason as string | null, actions: { approve: a.approve, stop: a.stop, resume: a.resume },
    summary: { prepared: s.prepared, needsYou: s.needsYou, blocked: s.blocked, spend: { ...base, tokens: sp.tokens as number, unpriced: sp.unpriced as number, limitTokens: sp.limitTokens as number | null } },
    needs, needsTotal: v.needsTotal, details: { escalations: d.escalations, packages: d.packages } };
}

const EVIDENCE: Evidence[] = ['current', 'failed', 'invalidated', 'unavailable'];
const taskOf = (x: unknown): TaskItem | null => (obj(x) && id(x.id) && word(x.role) && word(x.tier) && word(x.state) && Array.isArray(x.deps) && x.deps.length <= 32 && x.deps.every(id)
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
  if (!v.journaled) return 'Stop requested. Result unavailable.';
  if (!res.length) return 'Stopped. No mission processes were running.';
  const ms = Math.max(...res.map((x) => (count(x.elapsedMs) ? x.elapsedMs : 0)));
  return ms ? `Stopped in ${(ms / 1000).toFixed(1)} s.` : 'Stopped.';
}

export const nameOf = (m: { slug: string | null; runId?: string }) => m.slug ?? 'Unnamed mission';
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
