// XAIBO-PROD-659 (V1M-T16d; design §6.14.3 New mission, D-M-15, .handoff/v1m-t16d-design.md v2): the New mission intake. The owner writes
// docs/missions/<name>/prd.md, plan.md and tasks.json; main picks the repository natively; the service reviews the documents, keeps the
// one open intake with its decisions and binds the reviewed digest. Questions are answered and defaults accepted one at a time (no bulk).
// Approve inputs creates a draft run, which grants nothing: the run consent stays main's (T15c). No document previews here: the draft's
// Plan/PRD views show the snapshotted bytes that consent binds (design review 1). Repository text renders as text with controls visible.
import { useCallback, useEffect, useRef, useState } from 'react';
import { isObj as obj, uuid } from '../../shared/ipc.ts';
import { visible, visibleBlock } from '../text.ts';
import { lockText } from './model.ts';

export const SLUG = /^[a-z0-9][a-z0-9-]{0,57}$/;
const RUN_ID = /^[\x21-\x7e]{1,128}$/;
const WORD = /^[a-z][a-z-]{0,39}$/;
const str = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max;
const refusal = (r: unknown) => (obj(r) && r.status === 'refused' && typeof r.code === 'string' && WORD.test(r.code) ? r.code : null);
/** XAIBO-PROD-684 (Gate M GM-5 f1): question ids are repository text: 'constructor' or 'toString' never read an inherited value. */
export const own = (rec: Record<string, string>, k: string): string | undefined => (Object.hasOwn(rec, k) ? rec[k] : undefined);
// a refusal main or the transport can give without the service having answered: the outcome is unknown
const AMBIGUOUS = new Set(['failed', 'unavailable', 'timeout', 'restart', 'exit', 'busy']);
/** GM-5 f2: 'ok' only for the service's ok reply; a definite refusal gives its code; a lost, malformed or ambiguous reply is 'unknown'. */
export function saveOutcome(r: unknown): string {
  if (obj(r) && r.status === 'ok' && obj(r.value) && r.value.ok === true) return 'ok';
  const code = refusal(r);
  return code && !AMBIGUOUS.has(code) ? code : 'unknown';
}
/** GM-5 f2: a saved answer clears only the draft text that was sent; text typed while the save was pending stays. */
export function clearSent(d: Record<string, string>, k: string, sent: string): Record<string, string> {
  if (own(d, k) !== sent) return d;
  const { [k]: _x, ...rest } = d;
  return rest;
}

export function parseOpen(r: unknown): { kind: 'ok'; intakeId: string; slug: string } | { kind: 'cancelled' } | { kind: 'refused'; code: string } | null {
  if (obj(r) && r.status === 'cancelled') return { kind: 'cancelled' };
  const code = refusal(r);
  if (code) return { kind: 'refused', code };
  const v = obj(r) && r.status === 'ok' && obj(r.value) && r.value.ok === true ? r.value : null;
  return v && uuid(v.intakeId) && typeof v.slug === 'string' && SLUG.test(v.slug) ? { kind: 'ok', intakeId: v.intakeId, slug: v.slug } : null;
}
export function openText(r: unknown): string {
  const o = parseOpen(r);
  if (!o) return 'Result unavailable.';
  if (o.kind === 'cancelled') return 'No folder chosen.';
  if (o.kind === 'refused') return o.code === 'busy' ? 'A folder picker is already open.' : lockText(o.code) + '.';
  return '';
}

export interface Review { locks: string[]; locksTotal: number; tasks: number; research: number }
export function parseReview(r: unknown): Review | null {
  const v = obj(r) && r.status === 'ok' && obj(r.value) && r.value.ok === true ? r.value : null;
  if (!v || !Array.isArray(v.locks) || v.locks.length > 64 /* CEILINGS.approvalLocks (service) */ || !Number.isSafeInteger(v.locksTotal) || !Array.isArray(v.tasks) || v.tasks.length > 256) return null;
  if (!v.locks.every((l) => obj(l) && typeof l.code === 'string' && WORD.test(l.code) && (l.at === undefined || str(l.at, 200)))) return null;
  if (!v.tasks.every((t) => obj(t) && typeof t.dispatchable === 'boolean')) return null;
  return { locks: (v.locks as { code: string; at?: string }[]).map((l) => l.code + (l.at === undefined ? '' : ':' + l.at)), locksTotal: v.locksTotal as number,
    tasks: v.tasks.length, research: (v.tasks as { dispatchable: boolean }[]).filter((t) => !t.dispatchable).length };
}
export interface Question { id: string; text: string; blocking: boolean; default: string | null; decided: 'answer' | 'default' | null; decision: string | null }
export function parseQuestions(r: unknown): { total: number; next: number | null; items: Question[] } | null {
  const v = obj(r) && r.status === 'ok' && obj(r.value) && r.value.ok === true ? r.value : null;
  if (!v || !Number.isSafeInteger(v.total) || !(v.next === null || Number.isSafeInteger(v.next)) || !Array.isArray(v.items) || v.items.length > 100) return null;
  const ok = v.items.every((q) => obj(q) && str(q.id, 128) && str(q.text, 30_000) && typeof q.blocking === 'boolean' && (q.default === null || str(q.default, 30_000))
    && (q.decided === null || q.decided === 'answer' || q.decided === 'default') && (q.decision === null || str(q.decision, 30_000)));
  return ok ? { total: v.total as number, next: v.next as number | null, items: (v.items as Question[]).map((q) => ({ ...q })) } : null;
}
export type ApproveResult = { kind: 'ok'; runId: string } | { kind: 'changed'; note: string } | { kind: 'locked'; note: string } | { kind: 'closed'; note: string } | { kind: 'refused'; note: string } | { kind: 'unknown'; note: string };
export function approveResult(r: unknown): ApproveResult {
  const v = obj(r) && r.status === 'ok' && obj(r.value) && r.value.ok === true ? r.value : null;
  if (v) return typeof v.runId === 'string' && RUN_ID.test(v.runId) ? { kind: 'ok', runId: v.runId } : { kind: 'unknown', note: 'Outcome unknown; check Missions.' };
  if (obj(r) && r.status === 'locked') return { kind: 'locked', note: 'Resolve the blockers first.' };
  const code = refusal(r);
  if (code === 'changed') return { kind: 'changed', note: 'The documents changed since the last check.' };
  if (code === 'not-found') return { kind: 'closed', note: 'This intake was closed. Start again.' };
  // T16d re-review: a definite refusal (tasks-invalid, too-large, ...) made no draft; only ambiguous ones are unknown
  if (code && !AMBIGUOUS.has(code)) return { kind: 'refused', note: lockText(code) + '.' };
  return { kind: 'unknown', note: 'Outcome unknown; check Missions.' };
}
/** code review 7: an answer's refusal in words about the answer. */
export const answerError = (code: string) => (code === 'control-char' ? 'This answer contains control characters.'
  : code === 'sensitive' ? 'This answer looks like it contains a secret or a private identifier.'
  : code === 'invalid' ? 'Enter an answer (up to 2000 characters).' : lockText(code) + '.');
type Page = { total: number; next: number | null; items: Question[] };
/** code review 3: a reload reads pages until it has at least as many questions as were loaded (focus targets survive). */
export async function loadQuestions(call: (r: unknown) => Promise<unknown>, intakeId: string, want: number): Promise<Page | 'not-found' | null> {
  let out = null as Page | null;
  for (let cursor: number | null = 0; cursor !== null && (!out || out.items.length < want);) {
    const r = await call({ op: 'intakeQuestions', intakeId, cursor }).catch(() => null);
    if (refusal(r) === 'not-found') return 'not-found';
    const p = parseQuestions(r);
    if (!p) return out;
    out = { total: p.total, next: p.next, items: [...(out?.items ?? []), ...p.items] };
    cursor = p.next;
  }
  return out;
}

/** Step 1 (server-rendered in tests). */
export function IntakeStart(p: { slug: string; error: string | null; busy: boolean; note: string; onSlug(s: string): void; onChoose(): void; onBack(): void }) {
  return (
    <section aria-labelledby="intake-heading">
      {/* security note 3: no leaving while main's folder sheet is open (the pick would open an intake nobody sees) */}
      <a className="x-back" href="#missions" aria-disabled={p.busy || undefined} onClick={(e) => { e.preventDefault(); if (!p.busy) p.onBack(); }}>← Missions</a>
      <div className="x-mhead"><h1 id="intake-heading" tabIndex={-1}>New mission</h1></div>
      <div className="x-block x-intake">
        <div className="x-afield">
          <label htmlFor="intake-slug">Mission name</label>
          <input id="intake-slug" className="x-input" value={p.slug} maxLength={58} autoComplete="off" spellCheck={false} aria-invalid={p.error ? true : undefined}
            aria-describedby={p.error ? 'intake-slug-error intake-docs' : 'intake-docs'} onChange={(e) => p.onSlug(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') p.onChoose(); }} />
          {p.error && <span className="x-error" id="intake-slug-error">{p.error}</span>}
        </div>
        <p className="x-hint" id="intake-docs">{`Write docs/missions/${p.slug || '<name>'}/prd.md, plan.md and tasks.json in the repository first.`}</p>
        <div className="x-save-row">
          <button type="button" className="x-btn x-btn-primary" disabled={p.busy} onClick={p.onChoose}>Choose repository…</button>
          <span aria-live="polite">{p.busy ? 'Waiting for the folder…' : p.note}</span>
        </div>
      </div>
    </section>
  );
}

const stateWord = (q: Question) => (q.decided === 'answer' ? 'Answered' : q.decided === 'default' ? 'Default accepted' : 'Open');
/** Step 2 (server-rendered in tests). Ids are by position, never from owner text. */
export function IntakeReview(p: { slug: string; review: Review | null; reviewError?: string | null; questions: { total: number; next: number | null; items: Question[] } | null; drafts: Record<string, string>;
  errors: Record<string, string>; busy: boolean; note: string; onDraft(id: string, text: string): void; onAnswer(q: Question, i: number): void; onDefault(q: Question, i: number): void;
  onApprove(): void; onRecheck(): void; onCancel(): void; onMore(): void }) {
  const r = p.review, qs = p.questions;
  const blocked = !r || !qs || r.locks.length > 0 || r.locksTotal > 0; // security note 4: unseen questions block too
  const reason = p.reviewError ? p.reviewError : r && r.locks.length > 0 ? lockText(r.locks[0]!) : !qs ? 'Questions unavailable' : '';
  return (
    <section aria-labelledby="intake-review-heading">
      <div className="x-mhead"><h1 id="intake-review-heading" tabIndex={-1}>{`New mission · ${p.slug}`}</h1></div>
      {r ? <p className="x-qual">{`${r.tasks} ${r.tasks === 1 ? 'task' : 'tasks'}${r.research ? ` · ${r.research} research ${r.research === 1 ? 'task' : 'tasks'} cannot run in this version` : ''}`}</p>
        : <p className="x-qual">{p.reviewError ? `Documents unavailable: ${p.reviewError}` : 'Checking the documents…'}</p>}
      <div className="x-block"><h2>Questions</h2>
        {!qs ? <p className="x-hint">Questions unavailable.</p> : !qs.items.length ? <p className="x-hint">No questions.</p> : (
          <ul className="x-questions">{qs.items.map((q, i) => { const err = own(p.errors, q.id), draft = own(p.drafts, q.id) ?? ''; return (
            <li key={q.id}>
              <p className="x-qtext">{visibleBlock(q.text)}</p>
              <p className="x-hint" id={`intake-q-${i}-state`} tabIndex={-1}>{`${visible(q.id)} · ${q.blocking ? 'Blocking · ' : ''}${stateWord(q)}`}</p>
              {q.decided === 'answer' && <p className="x-hint x-qtext-hint">{`Answer: ${visibleBlock(q.decision ?? '')}`}</p>}
              {q.default !== null && <p className="x-hint x-qtext-hint">{`Default: ${visibleBlock(q.default)}`}</p>}
              <div className="x-afield">
                <label htmlFor={`intake-q-${i}-answer`}>{`Your answer, question ${visible(q.id)}`}</label>
                <textarea id={`intake-q-${i}-answer`} className="x-input" rows={2} maxLength={2000} value={draft} aria-invalid={err ? true : undefined}
                  aria-describedby={err ? `intake-q-${i}-error` : undefined} onChange={(e) => p.onDraft(q.id, e.target.value)} />
                {err && <span className="x-error" id={`intake-q-${i}-error`}>{err}</span>}
              </div>
              <p className="x-row-actions">
                <button type="button" className="x-btn x-btn-secondary" disabled={p.busy || !draft.trim()} onClick={() => p.onAnswer(q, i)}>Save answer</button>
                {q.default !== null && q.decided !== 'default' && <button type="button" className="x-btn x-btn-secondary" disabled={p.busy} onClick={() => p.onDefault(q, i)}>Accept default</button>}
              </p>
            </li>); })}</ul>)}
        {qs && qs.next !== null && <button type="button" className="x-btn x-btn-quiet" disabled={p.busy} onClick={p.onMore}>Load more questions</button>}
      </div>
      <div className="x-block"><h2>Blockers</h2>
        {!r ? <p className="x-hint">Blockers unavailable.</p> : !r.locks.length && !r.locksTotal ? <p className="x-hint">No blockers.</p> : <>
          <ul className="x-needs">{r.locks.map((l, i) => <li key={i}>{lockText(l)}</li>)}</ul>
          {r.locksTotal > r.locks.length && <p className="x-hint">{`and ${r.locksTotal - r.locks.length} more`}</p>}
        </>}
      </div>
      <div className="x-save-row">
        <button type="button" className="x-btn x-btn-primary" disabled={blocked || p.busy} onClick={p.onApprove}>Approve inputs</button>
        {reason && <span className="x-hint">{reason}</span>}
        <button type="button" className="x-btn x-btn-secondary" disabled={p.busy} onClick={p.onRecheck}>Check documents again</button>
        <button type="button" className="x-btn x-btn-quiet" disabled={p.busy} onClick={p.onCancel}>Cancel</button>
      </div>
      <p className="x-qual" aria-live="polite">{p.busy ? 'Working…' : p.note}</p>
    </section>
  );
}

const focus = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());
/** The flow: one intake at a time; it is closed when the flow is left without approving (design review 2). */
export function Intake({ call, onBack, onOpenRun }: { call: (r: unknown) => Promise<unknown>; onBack(): void; onOpenRun(runId: string): void }) {
  const [slug, setSlug] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [intakeId, setIntakeId] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const unknown = useRef(false); // security review 2: an approve whose outcome is unknown may have created the draft
  const [questions, setQuestions] = useState<{ total: number; next: number | null; items: Question[] } | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const open = useRef<string | null>(null); // the intake to close if the flow is left; cleared when the service already closed it
  const alive = useRef(true); // T16d re-review N3: a pick that finishes after the flow is left is closed, never left open
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (open.current) void call({ op: 'intakeClose', intakeId: open.current }).catch(() => null); }; }, [call]);
  useEffect(() => { focus(intakeId ? 'intake-review-heading' : 'intake-heading'); }, [intakeId]);
  // security review 2 / re-review N1: after an unknown approve, any not-found may mean the draft exists: back to the list, never a restart
  const closed = (text = 'This intake was closed. Start again.') => {
    open.current = null; setIntakeId(null); setReview(null); setReviewError(null); setQuestions(null);
    if (unknown.current) { onBack(); return; }
    setNote(text);
  };
  /** true when the documents were read; a refused read shows its reason (code review 1); a closed intake restarts. */
  const load = useCallback(async (id: string, want: number) => {
    const [rv, qs] = await Promise.all([call({ op: 'intakeReview', intakeId: id }).catch(() => null), loadQuestions(call, id, want)]);
    if (refusal(rv) === 'not-found' || qs === 'not-found') { closed(); return false; }
    const code = refusal(rv), r = code ? null : parseReview(rv);
    setReview(r);
    setReviewError(code ? lockText(code) : r ? null : 'Result unavailable');
    setQuestions(qs);
    return r !== null;
  }, [call]);
  const loaded = () => questions?.items.length ?? 0;
  const gone = 'That question is no longer in tasks.json.';
  const run = async (fn: () => Promise<void>) => { if (busy) return; setBusy(true); setNote(''); try { await fn(); } finally { setBusy(false); } };
  const choose = () => run(async () => {
    if (!SLUG.test(slug)) { setError('Use lowercase letters, digits and hyphens.'); focus('intake-slug'); return; }
    setError(null);
    const r = await call({ op: 'intakeOpen', slug }).catch(() => null);
    const o = parseOpen(r);
    if (!alive.current) { if (o?.kind === 'ok') void call({ op: 'intakeClose', intakeId: o.intakeId }).catch(() => null); return; }
    if (o?.kind === 'ok') { setIntakeId(o.intakeId); open.current = o.intakeId; setDrafts({}); setErrors({}); unknown.current = false; await load(o.intakeId, 0); return; }
    setNote(openText(r));
  });
  if (!intakeId) return <IntakeStart slug={slug} error={error} busy={busy} note={note} onSlug={(s) => { setSlug(s); setError(null); }} onChoose={() => void choose()} onBack={onBack} />;
  const id = intakeId;
  return <IntakeReview slug={slug} review={review} reviewError={reviewError} questions={questions} drafts={drafts} errors={errors} busy={busy} note={note}
    onDraft={(q, t) => setDrafts((d) => ({ ...d, [q]: t }))}
    onAnswer={(q, i) => void run(async () => {
      const sent = own(drafts, q.id) ?? '';
      const out = saveOutcome(await call({ op: 'intakeAnswer', intakeId: id, questionId: q.id, text: sent }).catch(() => null));
      // code review 2: not-found here may be a question renamed in tasks.json; the reload tells a closed intake apart
      if (out === 'not-found') { if (await load(id, loaded())) setErrors((e) => ({ ...e, [q.id]: gone })); return; }
      // GM-5 f2: no confirmed save: the draft stays, the documents are re-read so a save that did land shows as the answer
      if (out === 'unknown') { setErrors((e) => ({ ...e, [q.id]: 'Not confirmed. Check the answer shown, then save again.' })); await load(id, loaded()); focus(`intake-q-${i}-answer`); return; }
      if (out !== 'ok') { setErrors((e) => ({ ...e, [q.id]: answerError(out) })); focus(`intake-q-${i}-answer`); return; } // GM-5 review 4: design §5.1
      setErrors((e) => { const { [q.id]: _x, ...rest } = e; return rest; });
      setDrafts((d) => clearSent(d, q.id, sent));
      if (await load(id, loaded())) setNote('Answer saved.');
    })}
    onDefault={(q, i) => void run(async () => {
      const out = saveOutcome(await call({ op: 'intakeDefault', intakeId: id, questionId: q.id }).catch(() => null));
      if (out === 'not-found') { if (await load(id, loaded())) setNote(gone); return; }
      if (out === 'unknown') { await load(id, loaded()); if (open.current) { setNote('Not confirmed. Check the question, then try again.'); focus(`intake-q-${i}-state`); } return; } // GM-5 f2, review 5
      if (out !== 'ok') { setNote(lockText(out) + '.'); return; }
      if (await load(id, loaded())) { setNote('Default accepted.'); focus(`intake-q-${i}-state`); } // design review 8: the button is gone
    })}
    onRecheck={() => void run(async () => { if (await load(id, loaded())) setNote('Documents checked.'); })}
    onMore={() => void run(async () => {
      if (!questions || questions.next === null) return;
      const r = parseQuestions(await call({ op: 'intakeQuestions', intakeId: id, cursor: questions.next }).catch(() => null));
      if (r) setQuestions({ total: r.total, next: r.next, items: [...questions.items, ...r.items] });
    })}
    onApprove={() => void run(async () => {
      const a = approveResult(await call({ op: 'intakeApprove', intakeId: id }).catch(() => null));
      // code and security reviews: the service closed it on success, so the unmount must not close it again
      if (a.kind === 'ok') { open.current = null; setIntakeId(null); onOpenRun(a.runId); return; }
      // security review 2: after an unknown outcome, not-found may mean the draft exists: never offer a restart that could make a second one
      if (a.kind === 'closed') { closed(a.note); return; }
      if (a.kind === 'unknown') unknown.current = true;
      setNote(a.note);
      if (a.kind === 'changed' || a.kind === 'locked') await load(id, loaded());
    })}
    onCancel={() => void run(async () => { await call({ op: 'intakeClose', intakeId: id }).catch(() => null); open.current = null; setIntakeId(null); onBack(); })} />;
}
