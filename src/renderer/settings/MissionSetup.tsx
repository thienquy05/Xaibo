// XAIBO-PROD-658 (V1M-T16c; design §6.14.7, D-M-17, D-M-21, .handoff/v1m-t16c-design.md v2): Settings -> Mission setup. The provisioning
// state in words, its problems, the setup and removal commands for the owner to run in Terminal (Xaibo never runs them; read-only, selectable
// blocks: the app refuses the clipboard permission), Recheck, Record baseline (only when the users need one) and Run containment check; both
// writes go through main's native confirmation. After an action the status is read again (design review 8). The commands hold this Mac's
// user name and paths: tests and screenshots never include their text (design review 6).
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatTime } from '../model.ts';
import { visibleBlock } from '../text.ts';

export type SetupState = 'unavailable' | 'needs-setup' | 'needs-baseline' | 'problems' | 'admitted';
export interface Setup { state: SetupState; problems: string[]; commands: { setup: string[]; removal: string[] } | null; containment: 'none' | 'current' | 'stale'; containmentAt: number | null }
type O = Record<string, unknown>;
const obj = (x: unknown): x is O => typeof x === 'object' && x !== null && !Array.isArray(x);
const WORD = /^[a-z][a-z-]{0,39}$/;
const STATE: Record<SetupState, string> = { unavailable: 'Setup status unavailable', 'needs-setup': 'Not set up', 'needs-baseline': 'Users created; record the baseline',
  problems: 'Needs attention', admitted: 'Ready' };
const lines = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 128 && x.every((l) => typeof l === 'string' && l.length <= 4096);
export function parseSetup(r: unknown): Setup | null {
  const v = obj(r) && r.status === 'ok' && obj(r.value) ? r.value : null;
  if (!v || !Object.hasOwn(STATE, v.state as string) || !Array.isArray(v.problems) || v.problems.length > 32 || !v.problems.every((p) => typeof p === 'string' && WORD.test(p))) return null;
  if (!(v.commands === null || (obj(v.commands) && lines(v.commands.setup) && lines(v.commands.removal)))) return null;
  if (!['none', 'current', 'stale'].includes(v.containment as string) || !(v.containmentAt === null || (typeof v.containmentAt === 'number' && Number.isFinite(v.containmentAt)))) return null;
  const c = v.commands as { setup: string[]; removal: string[] } | null;
  return { state: v.state as SetupState, problems: [...v.problems as string[]], commands: c && { setup: [...c.setup], removal: [...c.removal] },
    containment: v.containment as Setup['containment'], containmentAt: v.containmentAt as number | null };
}
export const stateText = (s: SetupState) => STATE[s];
const PROBLEM: Record<string, string> = { 'config-changed': 'The installed mission config differs from the one Xaibo drafted', 'claude-changed': 'The pinned Claude copy changed',
  'baseline-invalid': 'The baseline record is unreadable', unavailable: 'Status unavailable',
  // the setup plan's refusals (setup.ts setupPlan)
  'no-launcher': 'This app has no mission launcher', 'claude-missing': 'Claude Code was not found', 'claude-version': 'Claude Code is not the qualified version',
  'claude-unsupported': 'This Claude Code file is not a native binary', 'check-tools': 'The system check tools could not be verified', 'setup-invalid': 'The setup plan could not be built',
  'linux-unsupported': 'Unavailable on Linux: no check containment' }; // XAIBO-PROD-790 (V1D-T04a, decision D)
/** Words for a known problem; an unknown code stays visible as data. */
export const problemText = (code: string) => (Object.hasOwn(PROBLEM, code) ? PROBLEM[code]! : code);
export const containmentText = (c: Setup['containment'], at: number | null) =>
  (c === 'none' ? 'Not run' : c === 'current' ? `Passed${at === null ? '' : ' on ' + formatTime(at)}` : 'Out of date: run it again');
/** design review 7: only states the owner can act on (a transient 'unavailable' or a failed read shows nothing). */
export const needsNotice = (s: string | null) => s === 'needs-setup' || s === 'needs-baseline' || s === 'problems';
export function baselineText(r: unknown): string {
  if (obj(r) && r.status === 'ok') return 'Baseline recorded.';
  if (obj(r) && r.status === 'cancelled') return 'Cancelled. Nothing was recorded.';
  if (obj(r) && r.status === 'refused' && typeof r.code === 'string' && WORD.test(r.code)) return `Not recorded (${r.code}).`;
  if (obj(r) && r.status === 'locked' && Array.isArray(r.locks)) return `Not recorded: ${r.locks.filter((l) => typeof l === 'string' && WORD.test(l)).slice(0, 8).join(', ')}.`;
  return 'Result unavailable.';
}
export function containmentResultText(r: unknown): string {
  if (obj(r) && r.status === 'cancelled') return 'Cancelled. The previous result is kept.';
  if (obj(r) && r.status === 'refused') return r.code === 'busy' ? 'Another check is running.' : 'Result unavailable.';
  const v = obj(r) && r.status === 'ok' && obj(r.value) ? r.value : null;
  if (v?.ok === true) return 'Containment check passed.';
  if (v?.ok === false) return `Containment check failed (${typeof v.code === 'string' && WORD.test(v.code) ? v.code : 'unknown'}).`;
  return 'Result unavailable.';
}

/** The section's content (server-rendered in tests); MissionSetupSection owns the requests. */
export function SetupView(p: { status: Setup | null | 'failed'; busy: boolean; note: string; onRecheck(): void; onBaseline(): void; onContainment(): void; onRetry?(): void }) {
  const s = p.status;
  return (
    <section className="x-settings-section" aria-labelledby="mission-setup-heading">
      <div>
        <h2 id="mission-setup-heading" tabIndex={-1}>Mission setup</h2>
        <p className="x-hint">The mission users and launcher you install. Xaibo shows the commands; you run them.</p>
      </div>
      <div className="x-settings-controls x-stack x-setup">
        {s === null ? <p>Loading setup status…</p> : s === 'failed' ? <p className="x-row-actions"><span>Setup status unavailable.</span>
          {p.onRetry && <button type="button" className="x-btn x-btn-secondary" onClick={p.onRetry}>Retry</button>}</p> : <>
          <dl className="x-facts x-setup-facts">
            <dt>Status</dt><dd>{stateText(s.state)}</dd>
            <dt>Containment check</dt><dd>{containmentText(s.containment, s.containmentAt)}</dd>
          </dl>
          {s.problems.length > 0 && <ul className="x-setup-problems">{s.problems.map((x) => <li key={x}>{problemText(x)}</li>)}</ul>}
          <p className="x-hint">Mission checks run only after the containment check passes.</p>
          {s.commands ? <>
            <details><summary>Setup commands</summary><pre className="x-mtext" tabIndex={0} aria-label="Setup commands">{visibleBlock(s.commands.setup.join('\n'))}</pre></details>
            <details><summary>Removal commands</summary><pre className="x-mtext" tabIndex={0} aria-label="Removal commands">{visibleBlock(s.commands.removal.join('\n'))}</pre></details>
          </> : <p className="x-hint">Commands unavailable.</p>}
          <div className="x-save-row">
            <button type="button" className="x-btn x-btn-secondary" disabled={p.busy} onClick={p.onRecheck}>Recheck</button>
            {s.state === 'needs-baseline' && <button type="button" className="x-btn x-btn-primary" disabled={p.busy} onClick={p.onBaseline}>Record baseline</button>}
            {!s.problems.includes('linux-unsupported') && <button type="button" className="x-btn x-btn-secondary" disabled={p.busy} onClick={p.onContainment}>Run containment check</button>}{/* XAIBO-PROD-796 (L05c-F4) */}
            <span aria-live="polite">{p.busy ? 'Working…' : p.note}</span>
          </div>
        </>}
      </div>
    </section>
  );
}

export function MissionSetupSection({ call }: { call: (r: unknown) => Promise<unknown> }) {
  const [status, setStatus] = useState<Setup | null | 'failed'>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const live = useRef(true);
  const read = useCallback(() => call({ op: 'missionSetup' }).then((r) => { if (live.current) setStatus(parseSetup(r) ?? 'failed'); }, () => { if (live.current) setStatus('failed'); }), [call]);
  useEffect(() => { live.current = true; void read(); return () => { live.current = false; }; }, [read]);
  const act = (op: string, words: (r: unknown) => string) => {
    if (busy) return;
    setBusy(true); setNote('');
    void call({ op }).then((r) => r, () => null).then(async (r) => {
      if (!live.current) return;
      const cancelled = (r as { status?: unknown } | null)?.status === 'cancelled';
      if (op === 'missionSetupRecheck') { const s = parseSetup(r); if (s) setStatus(s); } else if (!cancelled) await read();
      if (!live.current) return;
      setBusy(false);
      setNote(words(r));
    });
  };
  return <SetupView status={status} busy={busy} note={note} onRetry={() => { setStatus(null); void read(); }}
    onRecheck={() => act('missionSetupRecheck', (r) => (parseSetup(r) ? 'Rechecked.' : 'Recheck result unavailable.'))}
    onBaseline={() => act('missionSetupBaseline', baselineText)} onContainment={() => act('missionContainment', containmentResultText)} />;
}
