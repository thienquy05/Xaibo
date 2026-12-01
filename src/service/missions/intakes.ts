// XAIBO-PROD-649 (V1M-T15d; design .handoff/v1m-t15d-design.md v2 and its security review): intake/draft operations for the
// renderer. The repository path comes only from main's native picker; the owner-written docs are reviewed by the intake (locate +
// readSafe, never the write-path preview); answers and defaults are taken one at a time; approve binds exactly the last cached review
// and makes ONE draft run, then closes the intake. One intake at a time (a new open replaces the old one): a compromised renderer cannot
// pile up drafts without a new native pick. No native consent here on purpose: a draft grants nothing, and T15c's native run consent
// shows every question decision, default, check and policy field and alone grants (keep it the single consent). Every method is
// synchronous: no await between review, putSnapshot and createRun. Denied roots are copied at open; T15c and dispatch re-check.
import { randomUUID } from 'node:crypto';
import { MAX_SLUG } from './approval.ts';
import { createIntake } from './artifacts.ts';
import { CEILINGS } from './ceilings.ts';
import type { MissionStore } from './journal.ts';
import type { Question } from './tasks.ts';
import { sliceText } from './views.ts';

export const QUESTION_PAGE = 25;
export const PAGE_CHARS = 200_000; // code review 1: pages fill by serialized size (one item is at most ~28k), always at least one item
/** review 5 / code review 3: best effort, so an honest mission rarely meets an oversize refusal at the T15c consent, which stays binding. */
export const CONSENT_DECISIONS_MAX = 2000;
const NF = { ok: false as const, code: 'not-found' };
type Intake = ReturnType<typeof createIntake>;
type Decision = { id: string; kind: 'answer' | 'default'; text: string };
interface Cache { repoKey: string; reviewedDigest: string; texts: { prd: string; plan: string; tasks: string }; questions: Question[]; decisions: Map<string, Decision>; locks: { code: string; at?: string }[]; tasks: unknown[] }
interface Open { id: string; intake: Intake; slug: string; cache: Cache }

export function createIntakes(o: { store: MissionStore; denied: () => string[] | null; newId?: () => string }) {
  let cur: Open | null = null;
  const get = (id: unknown) => (cur && cur.id === id ? cur : null);
  /** A fresh review, not yet cached: one read binds the texts, questions, decisions and digest (code review 2). */
  const fresh = (intake: Intake): Cache | { ok: false; code: string } => {
    const r = intake.review();
    if (!r.ok) return { ok: false, code: r.code };
    const locks = [...r.locks, ...(r.decided.reduce((n, x) => n + x.text.length, 0) > CONSENT_DECISIONS_MAX ? [{ code: 'consent-oversize' }] : [])];
    return { repoKey: r.repoKey, reviewedDigest: r.reviewedDigest, texts: r.texts, questions: r.questions, decisions: new Map(r.decided.map((x) => [x.id, { id: x.id, kind: x.kind, text: x.text }])), locks, tasks: r.tasks };
  };
  const failed = (x: Cache | { ok: false; code: string }): x is { ok: false; code: string } => 'ok' in x;
  return {
    open(c: { worktree: string; slug: string }) {
      if (typeof c?.slug !== 'string') return { ok: false as const, code: 'invalid' }; // the intake checks the slug shape
      if (c.slug.length > MAX_SLUG) return { ok: false as const, code: 'slug-too-long' }; // review 9: a draft that could never be approved
      const denied = o.denied();
      if (!denied?.length) return { ok: false as const, code: 'denied-unavailable' };
      const intake = createIntake({ store: o.store, worktree: c.worktree, slug: c.slug, denied: [...denied], profile: 'claude-code' });
      const f = fresh(intake);
      if (failed(f)) return f;
      const next: Open = { id: (o.newId ?? randomUUID)(), intake, slug: c.slug, cache: f };
      cur = next; // review 2: one intake at a time
      return { ok: true as const, intakeId: next.id, slug: next.slug, repoKey: f.repoKey, reviewedDigest: f.reviewedDigest };
    },
    review(id: string) {
      const c = get(id);
      if (!c) return NF;
      const f = fresh(c.intake);
      if (failed(f)) return f;
      c.cache = f;
      return { ok: true as const, reviewedDigest: f.reviewedDigest, locks: f.locks.slice(0, CEILINGS.approvalLocks.max), locksTotal: f.locks.length, tasks: f.tasks,
        questions: f.questions.map((q) => ({ id: q.id, blocking: q.blocking, hasDefault: q.default !== undefined, decided: f.decisions.get(q.id)?.kind ?? null })),
        lengths: { prd: f.texts.prd.length, plan: f.texts.plan.length, tasks: f.texts.tasks.length } };
    },
    questions(c: { intakeId: string; cursor: number }) {
      const x = get(c?.intakeId);
      if (!x) return NF;
      const at = Number.isSafeInteger(c.cursor) && c.cursor >= 0 ? c.cursor : 0;
      const qs = x.cache.questions, ds = x.cache.decisions;
      const items: unknown[] = [];
      let size = 0, i = at;
      for (; i < qs.length && items.length < QUESTION_PAGE; i++) {
        const q = qs[i]!, d = ds.get(q.id);
        // a default decision repeats the default text: sent once (code review 1)
        const item = { id: q.id, text: q.text, blocking: q.blocking, default: q.default ?? null, decided: d?.kind ?? null, decision: d && d.kind === 'answer' ? d.text : null };
        const n = JSON.stringify(item).length + 1;
        if (items.length && size + n > PAGE_CHARS) break;
        items.push(item);
        size += n;
      }
      return { ok: true as const, total: qs.length, next: i < qs.length ? i : null, items };
    },
    text(c: { intakeId: string; name: 'prd' | 'plan' | 'tasks'; offset: number }) {
      const x = get(c?.intakeId);
      if (!x) return NF;
      const s = sliceText(x.cache.texts[c.name], c.offset); // review 4: the cached review, never a re-read
      return s.ok ? { ...s, reviewedDigest: x.cache.reviewedDigest } : s;
    },
    answer(c: { intakeId: string; questionId: string; text: string }) {
      const x = get(c?.intakeId);
      return x ? x.intake.answer(c.questionId, c.text) : NF;
    },
    acceptDefault(c: { intakeId: string; questionId: string }) {
      const x = get(c?.intakeId);
      return x ? x.intake.acceptDefault(c.questionId) : NF;
    },
    /** review 7: binds the last cached review; an edit since then is 'changed' (and the cache is left stale until the owner reviews). */
    approve(id: string) {
      const c = get(id);
      if (!c) return NF;
      const f = fresh(c.intake);
      if (failed(f)) return f;
      if (f.reviewedDigest !== c.cache.reviewedDigest) return { ok: false as const, code: 'changed' };
      if (f.locks.length) return { ok: false as const, code: 'locked', locks: f.locks.slice(0, CEILINGS.approvalLocks.max) };
      const a = c.intake.approve({ reviewedDigest: f.reviewedDigest, commandId: 'intake:' + c.id + ':' + f.reviewedDigest });
      if (!a.ok) return { ok: false as const, code: a.code, ...('locks' in a && a.locks ? { locks: a.locks.slice(0, CEILINGS.approvalLocks.max) } : {}) };
      cur = null; // review 2: one draft per intake
      return { ok: true as const, runId: a.runId };
    },
    close(id: string) {
      if (!get(id)) return NF;
      cur = null;
      return { ok: true as const };
    },
  };
}
export type Intakes = ReturnType<typeof createIntakes>;
