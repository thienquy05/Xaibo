// XAIBO-PROD-710 (V1A-T06b; design .handoff/v1a-t06b-design.md with review M1, M2, L3-L6; §6.15.4, DD5): the Owned controls region of an
// Agent protocol (ACP) channel main holds, in OwnedControls' layout and classes. Named by its heading; identity, Native identity (the
// agent's session id), main's authority notice and coverage notes; prompt with Interrupt and Send prompt (no Enter-to-send, the draft
// kept on every failure and on loss); End through main's sheet; permission cards keyed by main's stable card id (a new token is not a
// new card) with title, tool kind, locations and input, choices by kind (Deny first, Allow always outlined with the agent's words as a
// hint), off for 300 ms after a card first renders (review L6 ponytail: renderer only; the window-bound token already limits who can
// answer), an outcome only from main's list; one polite announcement per new request without its content; focus never moves on arrival.
// ponytail: this region duplicates OwnedControls' layout and its arm/announce/outcome-focus logic (710 code review L7); merge both into
// shared hooks when a third source arrives or either one changes again.
import { useEffect, useId, useRef, useState } from 'react';
import type { LiveStatus } from '../../shared/ipc.ts';
import { visible } from '../text.ts';
import { seenAt } from './acp-list.ts'; // GA-6 R-R5: first-seen times outlive a remount
import { Icon } from '../status/StatusBadge.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { lastKnownLine } from '../workspace/launch.ts';
import { hhmm, OUTCOME_TEXT, promptLine } from './owned-model.ts';
import { acpCanPrompt, acpPromptNote, acpRespondNote, AUTHORITY_TEXT, orderedOptions, type AcpChannel, type AcpReply, type AcpRequest } from './acp-model.ts';

const ARM_MS = 300;
const TONE = { danger: 'x-btn-danger', allow: 'x-btn-primary x-owned-allow', outline: 'x-btn-secondary', off: 'x-btn-secondary' } as const;
type Call = (request: object) => Promise<AcpReply | null>;
type Row = { title: string | null; live?: Pick<LiveStatus, 'lifecycle' | 'confidence' | 'health'> | null };
const resultOf = (r: AcpReply | null) => (r?.ok && 'result' in r ? r.result : null);
const without = (s: ReadonlySet<string>, k: string) => { const n = new Set(s); n.delete(k); return n; };

/** The card's detail as labelled lines; agent text through visible(). */
const detailText = (c: AcpRequest) => [`Tool: ${visible(c.toolKind)}`, ...c.locations.map((l) => `Location: ${visible(l)}`), ...(c.input ? [`Input: ${visible(c.input)}`] : [])].join('\n');

export function AcpControls({ channel: ch, row, call, inert }: { channel: AcpChannel; row: Row | null; call: Call; inert?: boolean }) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [promptNote, setPromptNote] = useState('');
  const [endNote, setEndNote] = useState('');
  const [ending, setEnding] = useState(false);
  const [armed, setArmed] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [made, setMade] = useState<Record<string, string>>({});
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [announce, setAnnounce] = useState('');
  const known = useRef<Set<string> | null>(null);
  const focusOutcome = useRef<string | null>(null);
  const outcomes = useRef(new Map<string, HTMLElement>());
  const now = Date.now();
  const armAt = useRef(new Map<string, number>()); // the 300 ms arm counts from this mount's first render of a card
  for (const c of ch.pending) {
    if (!seenAt.has(c.card)) seenAt.set(c.card, now); // first seen by this window
    if (!armAt.current.has(c.card)) armAt.current.set(c.card, now);
  }
  useEffect(() => { // a card's choices arm 300 ms after it first rendered (by card, so a new token never re-arms it)
    const timers = ch.pending.filter((c) => !armed.has(c.card))
      .map((c) => setTimeout(() => setArmed((a) => new Set(a).add(c.card)), Math.max(0, ARM_MS - (Date.now() - (armAt.current.get(c.card) ?? 0)))));
    return () => { for (const t of timers) clearTimeout(t); };
  }, [ch.pending, armed]);
  useEffect(() => { // one polite announcement per new request, never its content; cards present at mount are not new
    if (known.current === null) { known.current = new Set(ch.pending.map((c) => c.card)); return; }
    const fresh = ch.pending.filter((c) => !known.current!.has(c.card));
    for (const c of fresh) known.current.add(c.card);
    // ponytail: the display name is main's title up to its first " · " (title = <display name> · <folder>)
    if (fresh.some((c) => !c.outcome)) setAnnounce(`Permission requested for ${ch.title.split(' · ')[0]}`);
  }, [ch.pending]);
  useEffect(() => { // after a response focus stays on its outcome (only when focus is still in that card)
    const c = focusOutcome.current ? ch.pending.find((x) => x.card === focusOutcome.current && x.outcome) : undefined;
    if (!c) return;
    focusOutcome.current = null;
    const el = outcomes.current.get(c.card);
    if (el?.closest('article')?.contains(document.activeElement)) el.focus();
  }, [ch.pending]);

  const actionable = ch.authority === 'controlled';
  const promptOff = acpCanPrompt(ch, sending);
  const who = [ch.title, ch.profileLabel, row?.title].filter(Boolean).join(' · '); // GA-2 f5: the profile is named
  const notice = AUTHORITY_TEXT[ch.authority];
  const send = async () => {
    if (promptOff) return;
    if (!draft.trim()) { setPromptNote('Type a prompt first.'); return; }
    setSending(true);
    const r = resultOf(await call({ op: 'prompt', handle: ch.handle, text: draft }));
    setSending(false);
    setPromptNote(acpPromptNote(r, Date.now()));
    if (r === 'sent') setDraft((d) => (d === draft ? '' : d)); // kept on every other reply; GA-4 f4: a draft typed meanwhile stays
  };
  const interrupt = async () => { if (actionable && ch.active) setPromptNote(resultOf(await call({ op: 'cancel', handle: ch.handle })) === 'sent' ? 'Interrupt requested' : 'Interrupt not sent'); };
  const end = async () => {
    if (ending) return;
    setEnding(true);
    const r = resultOf(await call({ op: 'end', handle: ch.handle }));
    setEnding(false);
    setEndNote(r === 'failed' ? 'End failed — processes may still be running' : r === 'ended' || r === 'cancelled' ? '' : 'End not sent — try again');
  };
  const respond = async (c: AcpRequest, optionId: string, label: string) => {
    if (busy.has(c.card) || !c.token) return;
    setBusy((b) => new Set(b).add(c.card));
    setNotes((n) => ({ ...n, [c.card]: '' }));
    const r = resultOf(await call({ op: 'respond', handle: ch.handle, token: c.token, optionId }));
    setBusy((b) => without(b, c.card));
    setNotes((n) => ({ ...n, [c.card]: acpRespondNote(r) })); // review M2: the outcome itself comes from main's list
    if (r === 'sent') { setMade((m) => ({ ...m, [c.card]: label })); focusOutcome.current = c.card; }
  };
  const open = ch.pending.filter((c) => !c.outcome);
  const more = open.length - 1;

  return (
    <section className="x-owned" aria-labelledby={`owned-heading-${id}`} inert={inert}>
      <div className="x-owned-head">
        <h2 id={`owned-heading-${id}`}>Owned controls</h2>
        <span className="x-hint">{visible(who)}</span>
        <details className="x-owned-native"><summary>Native identity</summary><span className="x-hint">{`Session ${visible(ch.nativeId ?? 'unavailable')} · Agent protocol`}</span></details>
        <button type="button" className="x-btn x-btn-quiet x-owned-end" aria-label="End agent" title="End agent" aria-disabled={ending || undefined} onClick={() => void end()}><Icon id="stop" />End</button>
      </div>
      {endNote ? <p className="x-hint">{endNote}</p> : null}
      {ch.coverage.map((w) => <p key={w} className="x-owned-warn"><Icon id="finding" />{visible(w)}</p>)}
      {notice ? (
        <div role="alert" className="x-owned-notice"><span>{notice}</span>{row ? <span>{lastKnownLine(row.live ?? null, null)}</span> : null}</div>
      ) : null}
      <label htmlFor={`owned-prompt-${id}`} className="x-label">Prompt</label>
      <textarea id={`owned-prompt-${id}`} className="x-input x-owned-prompt" value={draft} spellCheck={false} aria-describedby={`owned-prompt-note-${id}`}
        onChange={(e) => setDraft(e.target.value)} />
      <div className="x-owned-row">
        <span id={`owned-prompt-note-${id}`} className="x-hint">
          <span aria-live="polite">{promptLine(promptNote, promptOff, draft)}</span>
        </span>
        <span className="x-owned-acts">
          <button type="button" className="x-btn x-btn-secondary" aria-disabled={!(actionable && ch.active) || undefined} onClick={() => void interrupt()}><Icon id="interrupt" />Interrupt</button>
          <button type="button" className="x-btn x-btn-primary" aria-disabled={!!promptOff || undefined} aria-describedby={`owned-prompt-note-${id}`} onClick={() => void send()}><Icon id="send" />Send prompt</button>
        </span>
      </div>
      {ch.pending.filter((c) => !dismissed.has(c.card)).map((c) => {
        const choices = orderedOptions(c, ch.permission);
        const why = c.outcome ? OUTCOME_TEXT[c.outcome] : !actionable ? 'Control unavailable' : busy.has(c.card) ? 'Sending…' : !armed.has(c.card) ? 'Just arrived' : null;
        const head = `${id}-${c.card}`;
        return (
          <article key={c.card} className={`x-owned-req${c.outcome ? ' x-owned-done' : ''}`} aria-labelledby={head}>
            <div className="x-owned-row">
              <h3 id={head}>Permission requested</h3>
              {c.outcome ? <IconButton icon="close" label="Dismiss" onClick={() => setDismissed((d) => new Set(d).add(c.card))} /> : null}
            </div>
            <span className="x-hint">{`${visible(who)} · requested ${hhmm(seenAt.get(c.card) ?? now)} by this connection`}</span>
            <strong>{visible(c.title)}</strong>
            <pre className="x-owned-detail">{detailText(c)}</pre>
            {c.outcome ? (
              <p className="x-owned-outcome" tabIndex={-1} ref={(el) => { if (el) outcomes.current.set(c.card, el); else outcomes.current.delete(c.card); }}>
                <span>{OUTCOME_TEXT[c.outcome]}</span>{made[c.card] ? <span className="x-hint">{made[c.card]}</span> : null}
              </p>
            ) : choices.map((x) => (x.disabled === false ? null : <span key={x.id} className="x-hint">{`${x.label} is off: ${x.disabled}`}</span>))}
            {notes[c.card] ? <span className="x-hint">{notes[c.card]}</span> : null}
            <div className="x-owned-row">
              <span className="x-hint">{c === open[0] && more > 0 ? `${more} more request${more === 1 ? '' : 's'} after this one` : ''}</span>
              <span className="x-owned-acts">
                {choices.map((x, i) => (
                  <span key={x.id}>
                    <button type="button" className={`x-btn ${TONE[x.tone]}`} aria-disabled={(x.disabled !== false || why !== null) || undefined}
                      aria-describedby={x.hint ? `${head}-hint-${i}` : undefined}
                      onClick={() => { if (x.disabled === false && why === null) void respond(c, x.id, x.label); }}><Icon id={x.tone === 'danger' ? 'deny' : 'check'} />{x.label}</button>
                    {x.hint ? <span id={`${head}-hint-${i}`} className="x-hint">{`Agent's words: ${visible(x.hint)}`}</span> : null}
                  </span>
                ))}
              </span>
            </div>
          </article>
        );
      })}
      {ch.hidden ? <p className="x-hint">{`${ch.hidden} further request${ch.hidden === 1 ? '' : 's'} not shown`}</p> : null}
      <p className="x-sr-only" aria-live="polite">{announce}</p>
    </section>
  );
}
