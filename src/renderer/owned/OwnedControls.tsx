// XAIBO-PROD-709 (V1A-T05b; design .handoff/v1a-t05b-design.md with review fixes M3, M4, L2, L6, L7; §6.15.4, DD5; mock D-A-14): the Owned
// controls region of a Codex app-server channel main holds. Named by its heading; identity, Native identity, the EC-68 visibility line,
// warnings and main's notice; prompt with Interrupt and Send prompt (no Enter-to-send, the draft kept on every failure and on loss); End
// through main's sheet; request cards in arrival order with fixed labels (Deny first), every field labelled, scope, the card's own disabled
// reasons as text, choices off for 300 ms after a card first renders (L9 mirror), a card's outcome only from main's list (a reply sets a
// transient line); one polite announcement per new request without its content; focus never moves on arrival. Agent text is plain text.
import { useEffect, useId, useRef, useState } from 'react';
import type { LiveStatus } from '../../shared/ipc.ts';
import { visible } from '../text.ts';
import { seenAt } from './owned-list.ts'; // GA-6 R-R5: first-seen times outlive a remount
import { Icon } from '../status/StatusBadge.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { lastKnownLine } from '../workspace/launch.ts';
import { ACTION_TEXT, APP_SERVER, CHOICE_LABEL, FIELD_LABEL, OUTCOME_TEXT, SCOPE_TEXT, WARNING_TEXT, canPrompt, cardChoices, hhmm, identity, replyNote,
  promptLine, type ChoiceId, type OwnedCard, type OwnedEntry, type OwnedReply } from './owned-model.ts';
import { OWNED_ANSWER_MAX } from '../../shared/ipc.ts';

const ARM_MS = 300;
const ANNOUNCE = { permission: 'Permission requested for Codex', input: 'Input requested for Codex' } as const;
type Call = (request: object) => Promise<OwnedReply | null>;
type Row = { title: string | null; live?: Pick<LiveStatus, 'lifecycle' | 'confidence' | 'health'> | null };
const without = (s: ReadonlySet<string>, k: string) => { const n = new Set(s); n.delete(k); return n; };

/** The card's detail as labelled lines (review M4: every field key with its fixed label); agent text through visible(). */
function detailText(c: OwnedCard): string {
  const lines = (Object.keys(FIELD_LABEL) as (keyof typeof FIELD_LABEL)[]).flatMap((k) => (c.fields[k] === undefined ? [] : [`${FIELD_LABEL[k]}: ${visible(c.fields[k])}`]));
  for (const p of c.paths ?? []) lines.push(`${visible(p.path)} (${visible(p.change)})`);
  if (c.profile) lines.push(`Network: ${visible(c.profile.network)}`, `Read: ${c.profile.read.map(visible).join(', ') || 'none'}`, `Write: ${c.profile.write.map(visible).join(', ') || 'none'}`);
  return lines.join('\n');
}

export function OwnedControls({ entry, row, call, inert }: { entry: OwnedEntry; row: Row | null; call: Call; inert?: boolean }) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [promptNote, setPromptNote] = useState('');
  const [endNote, setEndNote] = useState('');
  const [ending, setEnding] = useState(false);
  const [armed, setArmed] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [made, setMade] = useState<Record<string, ChoiceId>>({});
  const [answers, setAnswers] = useState<Record<string, Record<string, string>>>({});
  const [wipes, setWipes] = useState<Record<string, number>>({}); // code review L1: per card, remounts its uncontrolled secret inputs, so a dropped secret leaves the DOM too
  const wiped = useRef(new Set<string>());
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [announce, setAnnounce] = useState('');
  const known = useRef<Set<string> | null>(null);
  const focusOutcome = useRef<string | null>(null);
  const outcomes = useRef(new Map<string, HTMLElement>());
  const now = Date.now();
  const armAt = useRef(new Map<string, number>()); // the 300 ms arm counts from this mount's first render of a card
  for (const c of entry.requests) {
    if (!seenAt.has(c.card)) seenAt.set(c.card, now); // first seen by this window
    if (!armAt.current.has(c.card)) armAt.current.set(c.card, now);
  }
  useEffect(() => { // review M3 (L9 mirror): a card's choices arm 300 ms after it first rendered
    const timers = entry.requests.filter((c) => !armed.has(c.card))
      .map((c) => setTimeout(() => setArmed((a) => new Set(a).add(c.card)), Math.max(0, ARM_MS - (Date.now() - (armAt.current.get(c.card) ?? 0)))));
    return () => { for (const t of timers) clearTimeout(t); };
  }, [entry.requests, armed]);
  useEffect(() => { // one polite announcement per new request, never its content; cards present at mount are not new
    if (known.current === null) { known.current = new Set(entry.requests.map((c) => c.card)); return; }
    const fresh = entry.requests.filter((c) => !known.current!.has(c.card));
    for (const c of fresh) known.current.add(c.card);
    const p = fresh.find((c) => !c.outcome);
    // ponytail: two requests in one push are announced once; the same words twice in a row may not be re-read by every screen reader
    if (p) setAnnounce(ANNOUNCE[p.kind]);
  }, [entry.requests]);
  useEffect(() => { // after a response focus stays on its outcome (only when focus is still in that card)
    const c = focusOutcome.current ? entry.requests.find((x) => x.card === focusOutcome.current && x.outcome) : undefined;
    if (!c) return;
    focusOutcome.current = null;
    const el = outcomes.current.get(c.card);
    if (el?.closest('article')?.contains(document.activeElement)) el.focus();
  }, [entry.requests]);

  const actionable = entry.state === 'controlled';
  const promptOff = canPrompt(entry, { sending });
  const who = identity(entry, row);
  const send = async () => {
    if (promptOff) return;
    if (!draft.trim()) { setPromptNote('Type a prompt first.'); return; }
    setSending(true);
    const r = await call({ op: 'prompt', handle: entry.handle, text: draft });
    setSending(false);
    setPromptNote(replyNote('prompt', r, Date.now()));
    if (r?.status === 'sent') setDraft((d) => (d === draft ? '' : d)); // kept on every other reply; GA-4 f4: a draft typed meanwhile stays
  };
  const interrupt = async () => { if (actionable && entry.active) setPromptNote(replyNote('interrupt', await call({ op: 'interrupt', handle: entry.handle }), Date.now())); };
  const end = async () => {
    if (ending) return;
    setEnding(true);
    const r = await call({ op: 'end', handle: entry.handle });
    setEnding(false);
    setEndNote(replyNote('end', r, Date.now()));
  };
  const respond = async (c: OwnedCard, choice: ChoiceId) => {
    if (busy.has(c.card)) return;
    setBusy((b) => new Set(b).add(c.card));
    setNotes((n) => ({ ...n, [c.card]: '' }));
    const r = await call(choice === 'answer' ? { op: 'respond', handle: entry.handle, card: c.card, choice, answers: answers[c.card] ?? {} } : { op: 'respond', handle: entry.handle, card: c.card, choice });
    setBusy((b) => without(b, c.card));
    setNotes((n) => ({ ...n, [c.card]: replyNote('respond', r, Date.now()) })); // M3: the outcome itself comes from main's list
    if (r?.status === 'sent' || r?.status === 'unknown') { setMade((m) => ({ ...m, [c.card]: choice })); focusOutcome.current = c.card; }
    forget(c); // review L7: secrets never kept after the reply
  };
  /** Review L7, code review L1: a card's secret answers leave state and (by remount) their inputs. */
  function forget(c: OwnedCard) {
    const secret = new Set((c.questions ?? []).filter((q) => q.secret).map((q) => q.id));
    if (!secret.size) return;
    setAnswers((s) => ({ ...s, [c.card]: Object.fromEntries(Object.entries(s[c.card] ?? {}).filter(([k]) => !secret.has(k))) }));
    setWipes((w) => ({ ...w, [c.card]: (w[c.card] ?? 0) + 1 }));
  }
  useEffect(() => { // code review L1: a card that got an outcome (expired, disconnected, ...) keeps no secret either
    for (const c of entry.requests) if (c.outcome && !wiped.current.has(c.card)) { wiped.current.add(c.card); forget(c); }
  }, [entry.requests]);
  const answer = (card: string, q: string, v: string) => setAnswers((s) => ({ ...s, [card]: { ...s[card], [q]: v } }));
  const pending = entry.requests.filter((c) => !c.outcome);
  const more = pending.length - 1;

  return (
    <section className="x-owned" aria-labelledby={`owned-heading-${id}`} inert={inert}>
      <div className="x-owned-head">
        <h2 id={`owned-heading-${id}`}>Owned controls</h2>
        <span className="x-hint">{visible(who)}</span>
        <details className="x-owned-native"><summary>Native identity</summary><span className="x-hint">{`Thread ${entry.session ?? 'unavailable'} · app-server ${APP_SERVER}`}</span></details>
        <button type="button" className="x-btn x-btn-quiet x-owned-end" aria-label="End agent" title="End agent" aria-disabled={ending || undefined} onClick={() => void end()}><Icon id="stop" />End</button>
      </div>
      {endNote ? <p className="x-hint">{endNote}</p> : null}
      <p className="x-hint x-owned-line"><Icon id="information" />{visible(entry.visibility)}</p>
      {entry.warnings.map((w) => <p key={w} className="x-owned-warn"><Icon id="finding" />{WARNING_TEXT[w]}</p>)}
      {entry.notice ? (
        <div role="alert" className="x-owned-notice"><span>{visible(entry.notice)}</span>{row ? <span>{lastKnownLine(row.live ?? null, null)}</span> : null}</div>
      ) : null}
      <label htmlFor={`owned-prompt-${id}`} className="x-label">Prompt</label>
      <textarea id={`owned-prompt-${id}`} className="x-input x-owned-prompt" value={draft} spellCheck={false} aria-describedby={`owned-prompt-note-${id}`}
        onChange={(e) => setDraft(e.target.value)} />
      <div className="x-owned-row">
        <span id={`owned-prompt-note-${id}`} className="x-hint">
          <span aria-live="polite">{promptLine(promptNote, promptOff, draft)}</span>
        </span>
        <span className="x-owned-acts">
          <button type="button" className="x-btn x-btn-secondary" aria-disabled={!(actionable && entry.active) || undefined} onClick={() => void interrupt()}><Icon id="interrupt" />Interrupt</button>
          <button type="button" className="x-btn x-btn-primary" aria-disabled={!!promptOff || undefined} aria-describedby={`owned-prompt-note-${id}`} onClick={() => void send()}><Icon id="send" />Send prompt</button>
        </span>
      </div>
      {entry.requests.filter((c) => !dismissed.has(c.card)).map((c) => {
        const choices = cardChoices(c, { armed: armed.has(c.card), sending: busy.has(c.card), actionable, answers: answers[c.card] });
        const detail = c.unreadable ? '' : detailText(c);
        const head = `${id}-${c.card}`;
        return (
          <article key={c.card} className={`x-owned-req${c.outcome ? ' x-owned-done' : c.unreadable ? ' x-owned-bad' : ''}`} aria-labelledby={head}>
            <div className="x-owned-row">
              <h3 id={head}>{c.kind === 'input' ? 'Input requested' : 'Permission requested'}</h3>
              {c.outcome ? <IconButton icon="close" label="Dismiss" onClick={() => setDismissed((d) => new Set(d).add(c.card))} /> : null}
            </div>
            <span className="x-hint">{`${visible(who)} · requested ${hhmm(seenAt.get(c.card) ?? now)} by this connection`}</span>
            {c.kind === 'permission' ? <strong>{c.fields.kind ? visible(c.fields.kind) : ACTION_TEXT[c.action as keyof typeof ACTION_TEXT]}</strong> : null}
            {detail ? <pre className="x-owned-detail">{detail}</pre> : null}
            {c.kind === 'permission' ? <span>{SCOPE_TEXT[c.action as keyof typeof SCOPE_TEXT]}</span> : null}
            {c.kind === 'input' && !c.unreadable ? (c.questions ?? []).map((q) => {
              const v = answers[c.card]?.[q.id] ?? '', field = `${head}-${q.id}`, type = q.secret ? 'password' : 'text';
              const text = (label: string) => <><label htmlFor={field}>{label}</label>
                {/* code review L1: a secret is uncontrolled (no value attribute in the DOM); cleared by remount (wipes) */}
                <input key={q.secret ? `s${wipes[c.card] ?? 0}` : 't'} id={field} className="x-input" type={type} maxLength={OWNED_ANSWER_MAX} autoComplete="off" spellCheck={false} disabled={!!c.outcome}
                  {...(q.secret ? {} : { value: q.options.includes(v) ? '' : v })} onChange={(e) => answer(c.card, q.id, e.target.value)} /></>;
              return (
                <div key={q.id} className="x-owned-q">
                  {q.header ? <span className="x-hint">{visible(q.header)}</span> : null}
                  {q.options.length ? (
                    <fieldset className="x-radios"><legend>{visible(q.question)}</legend>
                      {q.options.map((o) => <label key={o} className="x-radio"><input type="radio" name={field} checked={v === o} disabled={!!c.outcome} onChange={() => answer(c.card, q.id, o)} />{visible(o)}</label>)}
                      {q.other ? text('Other') : null}
                    </fieldset>
                  ) : text(visible(q.question))}
                </div>
              );
            }) : null}
            {c.outcome ? (
              <p className="x-owned-outcome" tabIndex={-1} ref={(el) => { if (el) outcomes.current.set(c.card, el); else outcomes.current.delete(c.card); }}>
                <span>{OUTCOME_TEXT[c.outcome]}</span>{made[c.card] ? <span className="x-hint">{CHOICE_LABEL[made[c.card]!]}</span> : null}
              </p>
            ) : c.choices.map((x) => (x.disabled === false ? null : <span key={x.choice} className="x-hint">{`${CHOICE_LABEL[x.choice]} is off: ${visible(x.disabled)}`}</span>))}
            {notes[c.card] ? <span className="x-hint">{notes[c.card]}</span> : null}
            <div className="x-owned-row">
              <span className="x-hint">{c === pending[0] && more > 0 ? `${more} more request${more === 1 ? '' : 's'} after this one` : ''}</span>
              <span className="x-owned-acts">
                {choices.map((x) => (
                  <button key={x.choice} type="button" className={`x-btn ${x.choice === 'decline' ? 'x-btn-danger' : x.choice === 'accept' ? 'x-btn-primary x-owned-allow' : 'x-btn-primary'}`}
                    aria-disabled={x.disabled !== false || undefined} onClick={() => { if (x.disabled === false) void respond(c, x.choice); }}><Icon id={x.choice === 'decline' ? 'deny' : 'check'} />{x.label}</button>
                ))}
              </span>
            </div>
          </article>
        );
      })}
      {entry.hidden ? <p className="x-hint">{`${entry.hidden} further request${entry.hidden === 1 ? '' : 's'} not shown`}</p> : null}
      <p className="x-sr-only" aria-live="polite">{announce}</p>
    </section>
  );
}
