// XAIBO-PROD-648 (V1M-T15c; design .handoff/v1m-t15c-design.md v2 D and review 4/9): bounded read projections for the Missions UI.
// Built from bounded store reads only (no full journal scan): every list has a hard page cap, totals come from the service, an unknown
// run or a halted store is unavailable (never an empty answer), the audit carries no journal detail, and artifact text comes only from
// the approved snapshot in slices that never split a surrogate pair. Strings are data for text nodes; nothing here is HTML or a URL.
import { approvedInputs } from './artifacts.ts';
import { storedGrant } from './grant.ts';
import { leftoverBranches } from './report.ts';
import type { MissionStore } from './journal.ts';

export const PAGE = 50;
export const SLICE = 16 * 1024;
const ID = /^[\x21-\x7e]{1,128}$/;
const WORD = /^[a-z][a-z-]{0,39}$/;
const NO = { ok: false as const, code: 'unavailable' };
const BAD = { ok: false as const, code: 'invalid' };
const clamp = (n: unknown) => (Number.isSafeInteger(n) ? Math.min(Math.max(n as number, 1), PAGE) : PAGE);
const word = (s: string | null) => (s === null ? null : WORD.test(s) ? s : 'other');
/** XAIBO-PROD-649 (V1M-T15d review 4): the one slicer for approved and reviewed texts: SLICE characters, never splitting a surrogate pair. */
export function sliceText(text: string, offset: unknown): { ok: true; text: string; offset: number; next: number | null; total: number } | { ok: false; code: string } {
  if (!Number.isSafeInteger(offset) || (offset as number) < 0) return BAD;
  const at = offset as number;
  const lowAt = (i: number) => { const u = text.charCodeAt(i); return u >= 0xdc00 && u <= 0xdfff; };
  if (at > text.length || (at > 0 && at < text.length && lowAt(at))) return BAD;
  let end = Math.min(at + SLICE, text.length);
  if (end < text.length && lowAt(end)) end--;
  return { ok: true, text: text.slice(at, end), offset: at, next: end < text.length ? end : null, total: text.length };
}
type Need = { kind: 'answer-question' | 'resolve-escalation' | 'review-pr' | 'restore-coverage'; taskId: string | null };

export function createViews(o: { store: MissionStore }) {
  const s = o.store;
  const live = (runId: unknown) => { if (s.halted || typeof runId !== 'string' || !ID.test(runId)) return null; const r = s.run(runId); return r && r !== 'unavailable' ? r : null; };
  const slugOf = (root: string | null) => (root ? root.split('/').filter(Boolean).at(-1) ?? null : null);
  type Facts = ReturnType<MissionStore['taskFacts']>;
  type Integrations = ReturnType<MissionStore['integrationsOf']>;
  // code review 2: task facts and integrations are read once per run and passed down
  const needs = (facts: Facts, ints: Integrations, pauseReason: string | null): Need[] => [
    ...facts.filter((t) => t.state === 'parked').map((t): Need => ({ kind: t.blocked?.startsWith('question') ? 'answer-question' : 'resolve-escalation', taskId: t.taskId })),
    ...ints.filter((i) => i.state === 'prepared').map((): Need => ({ kind: 'review-pr', taskId: null })),
    ...(pauseReason === 'coverage' ? [{ kind: 'restore-coverage' as const, taskId: null }] : []),
  ];
  // XAIBO-PROD-680 (Gate M GM-1 c2): retention purged an expired run's candidate evidence, so its prepared integration is not PR ready
  // GM-1 code and security review: only the run's latest integration can be PR ready (an older prepared one was superseded, e.g. its branch moved)
  const integrations = (runId: string) => {
    const all = s.integrationsOf(runId), last = all.at(-1), expired = s.expiredAt(runId) !== null;
    return all.filter((i) => i.state !== 'prepared' || (i === last && !expired));
  };
  // XAIBO-PROD-678 (code review 3): a list row reads its stored grant once, for spend and for endsAt
  const spend = (runId: string, g = storedGrant(s, runId)) => {
    const sp = s.runSpend(runId);
    return { usd: sp.amountUsd, coverage: sp.coverage, tokenCoverage: sp.tokenCoverage, tokens: sp.tokensKnown, unpriced: sp.unpriced, limitUsd: g?.grant.limits.costUsd ?? null, limitTokens: g?.grant.limits.tokens ?? null };
  };
  /** XAIBO-PROD-678 (V1M-T17f6, design §6.14.3): when authority ends, as authorize enforces it: the grant expiry, or start + wall time if
   *  earlier; null unless the run may hold authority and its grant is stored. */
  const endsAt = (runId: string, state: string, g: ReturnType<typeof storedGrant>): number | null => {
    if (!g) return null;
    if (state === 'approved') return g.grant.expiresAt; // not started: the wall time has not begun
    if (state !== 'running' && state !== 'paused') return null;
    const started = s.runStartedAt(runId);
    // code review 1: an unreadable start shows nothing rather than the longer grant expiry (authorize fails closed on it)
    return started === null ? null : Math.min(g.grant.expiresAt, started + g.grant.limits.wallMinutes * 60_000);
  };
  return {
    list(c: { cursor: number | null; limit: number }) {
      if (s.halted) return NO;
      const total = s.runCount();
      if (total === null) return NO;
      const limit = clamp(c?.limit);
      const rows = s.runList(Number.isSafeInteger(c?.cursor) ? c.cursor : null, limit + 1);
      const page = rows.slice(0, limit);
      return { ok: true as const, total, next: rows.length > limit ? page.at(-1)!.rowid : null, items: page.map((r) => {
        const run = s.run(r.runId);
        const pause = run && run !== 'unavailable' ? run.pauseReason : null;
        const g = storedGrant(s, r.runId), sp = spend(r.runId, g), facts = s.taskFacts(r.runId), ints = integrations(r.runId);
        return { runId: r.runId, slug: slugOf(r.root), state: r.state, needsYou: needs(facts, ints, pause).length, tasks: facts.length,
          prepared: ints.filter((i) => i.state === 'prepared').length, spend: { usd: sp.usd, coverage: sp.coverage, limitUsd: sp.limitUsd }, endsAt: endsAt(r.runId, r.state, g) };
      }) };
    },

    view(runId: string) {
      const run = live(runId);
      if (!run) return NO;
      const facts = s.taskFacts(runId), ints = integrations(runId);
      const all = needs(facts, ints, run.pauseReason);
      return { ok: true as const, slug: slugOf(s.runRoot(runId)), state: run.state, pauseReason: word(run.pauseReason),
        actions: { approve: run.state === 'draft', stop: ['draft', 'approved', 'running', 'paused'].includes(run.state), resume: run.state === 'paused' },
        summary: { prepared: ints.filter((i) => i.state === 'prepared').length, needsYou: all.length,
          blocked: facts.filter((t) => t.state === 'parked' || t.state === 'failed').length, spend: spend(runId) },
        needs: all.slice(0, PAGE), needsTotal: all.length,
        // completeness stays in the report (it re-reads every task's evidence); the view keeps cheap counts
        details: { escalations: s.escalationCount(runId), packages: s.packageCount(runId), branches: leftoverBranches(s, runId).length } };
    },

    tasks(c: { runId: string; cursor: number; limit: number }) {
      if (!live(c?.runId)) return NO;
      const inp = approvedInputs({ store: s, runId: c.runId });
      if (inp === 'unavailable') return NO;
      const cursor = Number.isSafeInteger(c.cursor) && c.cursor >= 0 ? c.cursor : 0;
      const limit = clamp(c.limit);
      const facts = new Map(s.taskFacts(c.runId).map((f) => [f.taskId, f]));
      const total = inp.doc.tasks.length;
      return { ok: true as const, total, next: cursor + limit < total ? cursor + limit : null, items: inp.doc.tasks.slice(cursor, cursor + limit).map((t) => {
        const f = facts.get(t.id);
        const evidence = !f ? 'unavailable' : f.invalidated ? 'invalidated' : f.checked && f.reviewed ? 'current' : f.endedUnverified || f.state === 'failed' ? 'failed' : 'unavailable';
        return { id: t.id, role: t.role, tier: t.tier, state: f?.state ?? 'unavailable', deps: t.deps, evidence }; // XAIBO-PROD-675: the tasks schema caps deps at 64; no further cut
      }) };
    },

    audit(c: { runId: string; after: number | null; limit: number }) {
      if (!live(c?.runId)) return NO;
      const limit = clamp(c.limit);
      const rows = s.journalPage(c.runId, Number.isSafeInteger(c.after) ? c.after : null, limit + 1);
      const page = rows.slice(0, limit);
      return { ok: true as const, next: rows.length > limit ? page.at(-1)!.seq : null, items: page.map((e) => ({ seq: e.seq, at: e.at, kind: word(e.kind), subject: ID.test(e.subject) ? e.subject : 'other',
        from: word(e.from_state), to: word(e.to_state), actor: word(e.actor) })) };
    },

    artifact(c: { runId: string; name: 'prd' | 'plan' | 'tasks'; offset: number }) {
      if (!['prd', 'plan', 'tasks'].includes(c?.name) || !Number.isSafeInteger(c.offset) || c.offset < 0) return BAD;
      if (!live(c.runId)) return NO;
      const inp = approvedInputs({ store: s, runId: c.runId });
      if (inp === 'unavailable') return NO;
      return sliceText(inp[c.name], c.offset);
    },
  };
}
export type Views = ReturnType<typeof createViews>;
