// XAIBO-PROD-657 (V1M-T16b; design §6.14.5, .handoff/v1m-t16b-design.md v2): the approval sheet. A native modal <dialog> over the mission
// page: What, Allowed, Limits and one collapsed Details (Binding, Questions, Data movement, Checks, Remaining limits, Narrowed, Disabled,
// Blockers, Consequences) from main's read-only approval preview. Approve run is the only grant path and it opens main's native consent
// (main recomposes the offer and refuses 'changed' when it differs from this preview); Close, Escape, Enter elsewhere and navigation grant
// nothing. Locked or refused: one reason line beside the disabled action. An unknown outcome keeps Approve disabled until Check run reads
// the run (never a second grant). Repository text is React text with bidi controls made visible.
import { useCallback, useEffect, useRef, useState } from 'react';
import { visible as b } from '../text.ts';
import { Icon } from '../status/StatusBadge.tsx';
import { policyWords } from '../../shared/policy-words.ts';
import { approveOutcome, lockText, parseApproval, stateLabel, type Approval, type ApprovalPreview } from './model.ts';

export type PreviewState = { kind: 'loading' } | { kind: 'failed' } | Approval;
export type Phase = 'idle' | 'submitting' | 'unknown';
const WARNING = 'Thresholds may overshoot; worst-case spend unavailable.';
const CONSEQUENCES = ['Spend is measured after it happens: known spend and its coverage are shown, totals can lag and overshoot the thresholds.',
  'There is no guaranteed maximum loss.', 'Stop cannot undo accepted publication (this version publishes nothing).',
  'Expiry, revocation or a pause refuse new work and interrupt the run’s own processes.'];
const n = (x: number) => x.toLocaleString('en-US', { maximumFractionDigits: 2 });
const plural = (x: number, w: string) => `${n(x)} ${w}${x === 1 ? '' : 's'}`;
const q = (s: string) => JSON.stringify(s); // security review 4: each value quoted, as main's native consent quotes it
const None = () => <p className="x-hint">None</p>;
const Lines = ({ items }: { items: string[] }) => (items.length ? <ul>{items.map((x, i) => <li key={i}>{b(x)}</li>)}</ul> : <None />);

function DetailsBody({ s, locks }: { s: ApprovalPreview | null; locks: string[] }) {
  return (<>
    {locks.length > 0 && <><h3>Blockers</h3><Lines items={locks.map(lockText)} /></>}
    {s && <>
      <h3>Binding</h3>
      <dl className="x-facts">
        <dt>Repository</dt><dd>{b(s.repoKey)}</dd>
        <dt>Mission documents</dt><dd className="x-mono">{s.inputsDigest}</dd>
        <dt>Policy</dt><dd className="x-mono">{s.policyDigest}</dd>
        <dt>Worktrees</dt><dd>{b(`root ${s.worktree.root}, base ${s.worktree.base.slice(0, 12)}, branches ${s.worktree.branchPrefix}/<task>`)}</dd>
        <dt>Claimed paths</dt><dd>{n(s.claims.paths)}</dd>
        <dt>Managed settings</dt><dd>{b(s.managed)}</dd>
        <dt>Accounts</dt><dd>{`${s.principals.author} author, ${s.principals.reviewer} reviewer, ${s.principals.check} check`}</dd>
        <dt>Expires</dt><dd>24 h after approval</dd>
      </dl>
      <h3>Questions</h3>
      <Lines items={s.questions.map((q) => `${q.id}${q.blocking ? ' (blocking)' : ''}: ${q.decision}${q.text === null ? '' : ' · ' + q.text}`)} />
      <h3>Data movement</h3>
      <Lines items={[...s.contracts.map((c) => `${c.role}: ${c.agent}${c.pin ? ' ' + c.pin : ''}, contract ${c.digest}`), 'Xaibo’s own helpers make no network or model calls.']} />
      <h3>Checks</h3>
      <Lines items={[...s.checks.map((c) => `${q(c.executable)} [${c.args.map(q).join(', ')}] in ${q(c.cwd)}, ${c.timeoutSec} s`), ...s.pins.map((p) => `${q(p.name)} → ${q(p.path)} ${p.sha}`),
        ...(s.checks.length ? ['Run by the external verifier, network off.'] : [])]} />
      <h3>Remaining limits</h3>
      <Lines items={s.policy.map((p) => `${p.key}: ${policyWords(p.value)}${p.changed ? ' (changed from the preset)' : ''}`)} /> {/* XAIBO-PROD-686: plain words */}
      {s.narrowed.length > 0 && <><h3>Narrowed</h3><Lines items={s.narrowed} /></>}
      <h3>Disabled</h3><Lines items={s.disabled} />
    </>}
    <h3>Consequences</h3><Lines items={CONSEQUENCES} />
  </>);
}

/** The sheet's content (server-rendered in tests); ApprovalSheet owns the dialog and the requests. */
export function ApprovalContent(p: { name: string; preview: PreviewState; phase: Phase; note: string; onApprove(): void; onClose(): void; onRetry(): void; onCheck(): void }) {
  const pv = p.preview;
  const s = pv.kind === 'ok' ? pv.s : null;
  const reason = pv.kind === 'locked' ? (pv.locks.length ? lockText(pv.locks[0]!) : 'Locked') : pv.kind === 'refused' ? lockText(pv.code) : '';
  return (<>
    <h2 id="approve-heading" tabIndex={-1}>{`Approve run · ${p.name}`}</h2>
    {pv.kind === 'loading' && <p className="x-hint">Loading approval…</p>}
    {pv.kind === 'failed' && <p className="x-row-actions"><span>Approval details unavailable.</span><button type="button" className="x-btn x-btn-secondary" onClick={p.onRetry}>Retry</button></p>}
    {s && <>
      <h3>What</h3><p>{`One run of ${plural(s.tasks, 'task')} in ${b(s.repoKey)}.`}</p>
      <h3>Allowed</h3>
      <ul className="x-allowed">{s.may.map((x, i) => <li key={'m' + i}><strong>May</strong> {b(x)}</li>)}{s.wont.map((x, i) => <li key={'w' + i}><strong>Won’t</strong> {b(x)}</li>)}</ul>
      <h3>Limits</h3>
      <dl className="x-facts">
        <dt>Workers</dt><dd>{plural(s.limits.workers, 'worker')}</dd>
        <dt>Wall time</dt><dd>{`${n(s.limits.wallMinutes)} min`}</dd>
        <dt>Tokens</dt><dd>{plural(s.limits.tokens, 'token')}</dd>
        <dt>Stop threshold</dt><dd>{`~$${n(s.limits.costUsd)} (~$${n(s.limits.launchCapUsd)} per launch)`}</dd>
        <dt>Target</dt><dd>{b(s.limits.target)}</dd>
      </dl>
      <p className="x-hint">{WARNING}</p>
    </>}
    {(s || pv.kind === 'locked') && <details><summary>Details</summary><div className="x-approve-details"><DetailsBody s={s} locks={pv.kind === 'locked' ? pv.locks : []} /></div></details>}
    {/* one polite region, always present (the health line is the renderer's only status role) */}
    <p className="x-row-actions" aria-live="polite"><span>{p.phase === 'submitting' ? 'Waiting for your confirmation…' : p.note}</span>
      {p.phase === 'unknown' && <button type="button" className="x-btn x-btn-secondary" data-check="" onClick={p.onCheck}>Check run</button>}</p>
    <div className="x-dialog-actions">
      {reason && <span id="approve-reason" className="x-hint x-approve-reason">{reason}</span>}
      <button type="button" className="x-btn x-btn-secondary" onClick={p.onClose}>Close</button>
      {/* XAIBO-PROD-696 (design §6.14 DD5): visible Approve on success fill, exact accessible name */}
      <button type="button" className="x-btn x-btn-primary x-btn-success" aria-label="Approve run" disabled={!s || p.phase !== 'idle'} aria-describedby={reason ? 'approve-reason' : undefined} onClick={p.onApprove}><Icon id="check" />Approve</button>
    </div>
  </>);
}

/** The modal sheet. onClose(note, gone) unmounts it (the page shows the note and restores focus; gone: the run left draft, so its
 *  trigger will not survive); onCheck reads the run's state. */
export function ApprovalSheet(p: { call: (r: unknown) => Promise<unknown>; runId: string; name: string; state: string | null; onClose(note: string, gone: boolean): void; onCheck(): Promise<string | null> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [preview, setPreview] = useState<PreviewState>({ kind: 'loading' });
  const [phase, setPhase] = useState<Phase>('idle');
  const [note, setNote] = useState('');
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const seq = useRef(0), done = useRef(false), closedDuring = useRef(false), started = useRef(false);
  const { call, runId, onClose } = p;
  const finish = useCallback((text: string, gone = false) => { if (done.current) return; done.current = true; onClose(text, gone); }, [onClose]);
  // code review 3: focus never stays on a control that was disabled or removed: the given control, the enabled action, Close, the heading
  // DL-25: focus applies after the commit that enables or removes controls; a 'changed' refusal reloads the preview, so focus stays on
  // Close until the owner re-reads (accepted)
  const [focusReq, setFocusReq] = useState<{ sel?: string } | null>(null);
  useEffect(() => {
    if (!focusReq) return;
    const d = ref.current;
    ((focusReq.sel ? d?.querySelector<HTMLElement>(focusReq.sel) : null) ?? d?.querySelector<HTMLElement>('.x-btn-primary:not(:disabled)') ?? d?.querySelector<HTMLElement>('.x-dialog-actions .x-btn-secondary') ?? document.getElementById('approve-heading'))?.focus();
  }, [focusReq]);
  const refocus = (sel?: string) => setFocusReq({ sel });
  const load = useCallback(() => {
    const mine = ++seq.current; // a late reply never replaces a newer one
    setPreview({ kind: 'loading' });
    void call({ op: 'approvalPreview', runId }).then((r) => parseApproval(r) ?? { kind: 'failed' } as const, () => ({ kind: 'failed' }) as const)
      .then((v) => { if (seq.current === mine) setPreview(v); });
  }, [call, runId]);
  useEffect(() => {
    if (started.current) return; // code review 2: StrictMode runs this twice in development; one preview per sheet
    started.current = true;
    const d = ref.current;
    if (d && !d.open) d.showModal();
    document.getElementById('approve-heading')?.focus();
    load();
  }, [load]);
  // design review 11: an unknown outcome reconciles on the page's polled state too (no second read path)
  useEffect(() => { if (phase === 'unknown' && p.state && p.state !== 'draft') finish(`Run state: ${stateLabel(p.state)}.`, true); }, [phase, p.state, finish]);
  const approve = () => {
    if (phaseRef.current !== 'idle' || preview.kind !== 'ok') return;
    setPhase('submitting'); setNote('');
    void call({ op: 'approve', runId }).catch(() => null).then((r) => {
      const o = approveOutcome(r);
      if (closedDuring.current) { finish(o.note, o.state === 'approved'); return; } // design review 5: closed natively mid-submit; the outcome goes to the page
      if (o.state === 'approved') { finish(o.note, true); return; }
      if (o.state === 'unknown') { setPhase('unknown'); setNote(o.note); refocus('[data-check]'); return; }
      setPhase('idle');
      if (o.state === 'locked') setPreview({ kind: 'locked', locks: o.locks });
      else if (o.state === 'refused') { setNote(o.note); if (r && (r as { code?: unknown }).code === 'changed') load(); }
      refocus();
    });
  };
  const check = () => void p.onCheck().then((st) => {
    if (st && st !== 'draft') finish(`Run state: ${stateLabel(st)}.`, true);
    else if (st === 'draft') { setPhase('idle'); setNote('Not approved yet. You can approve again.'); refocus(); } // re-review N2: Check run is gone
    else setNote('Run state unavailable. Try Check run again.');
  });
  const close = () => { if (phaseRef.current !== 'submitting') finish(phaseRef.current === 'unknown' ? note : ''); };
  return (
    <dialog ref={ref} className="x-dialog x-approve" aria-labelledby="approve-heading"
      onCancel={(e) => { e.preventDefault(); close(); }} onClose={() => { if (phaseRef.current === 'submitting') closedDuring.current = true; else close(); }}>
      <ApprovalContent name={p.name} preview={preview} phase={phase} note={note} onApprove={approve} onClose={close} onRetry={load} onCheck={check} />
    </dialog>
  );
}
