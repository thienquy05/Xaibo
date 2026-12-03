// XAIBO-PROD-624 (P7-T04 slice E; design §6.7, §5.1; mock approved 2026-11-27): the launch dialog. Native showModal, named by
// its heading, initial focus Agent. Order: Agent → Profile → Project → Working directory → capability → Command preview →
// Cancel / Launch in terminal. Disabled agents and profiles stay listed with their reasons. The cwd defaults only from the chosen
// project's evidenced folder and is editable (an edited folder is never replaced). The preview is main's exact command
// (read-only, wrapped, a named region; the working directory and the environment names beside it); Launch acts only on a held
// preview of the current choices, and otherwise says why. Main asks for the launch grant natively; a cancelled grant keeps this
// dialog open with its reason. Escape or Cancel closes it before submission; while a launch runs it stays open.
// Reviews (624): every reopen starts from nothing (layout effect, before paint); a reply for earlier choices is dropped (the
// sequence moves on every change); state changes are announced once through the dialog's polite status line.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LaunchDestination, LaunchOption, LaunchPreviewReply, SessionRow } from '../../shared/ipc.ts';
import { visible } from '../text.ts';
import { Icon } from '../status/StatusBadge.tsx';
import { CANCELLED_TEXT, cwdChoices, envHint, FAILED_TEXT, REFUSAL_TEXT, type LaunchApi } from './launch.ts';
import { WorktreeSection } from './WorktreeSection.tsx';

export interface Prefill { agent: string; profileId: string; cwd: string }
/** key: the provisional row of an accepted launch; null when closed without one. */
/** XAIBO-PROD-709: owned: key is an Owned controls channel handle (Codex app-server; XAIBO-PROD-710: or an ACP channel), not a provisional row. */
export type LaunchDone = { key: string; note: string | null; owned?: true } | null;
const LAUNCHING = 'Launching… Xaibo is checking the agent and opening Terminal.';
const LAUNCHING_EMBEDDED = 'Launching… Xaibo is checking the agent and starting the embedded terminal.';
const LAUNCHING_PROTOCOL = 'Launching… Xaibo is checking the agent and starting Codex app-server.'; // XAIBO-PROD-709
const LAUNCHING_ACP = 'Launching… Xaibo is checking the agent and starting it over the Agent protocol.'; // XAIBO-PROD-710
/** XAIBO-PROD-710 (V1A-T06b): an agent is chosen for a terminal launch or, when main offers it, an Agent protocol launch only. */
const usable = (a: LaunchOption) => a.disabled === null || a.protocol === null;

export function LaunchDialog({ open, api, rows, refresh, onDone }: {
  open: { n: number; prefill: Prefill | null } | null; api: LaunchApi; rows: readonly SessionRow[];
  /** Changes when detection changes (agent states): the options are read again while the dialog is open. */
  refresh: string; onDone: (d: LaunchDone) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), agentRef = useRef<HTMLSelectElement>(null);
  const [agents, setAgents] = useState<LaunchOption[] | null>(null);
  const [agent, setAgent] = useState(''), [profile, setProfile] = useState(''), [project, setProject] = useState(''), [cwd, setCwd] = useState('');
  const [preview, setPreview] = useState<LaunchPreviewReply | null>(null);
  const [note, setNote] = useState(''), [busy, setBusy] = useState(false), [touched, setTouched] = useState(false), [again, setAgain] = useState(0);
  // XAIBO-PROD-699 (design §6.15.3, OQ-V1A-4): External terminal on every open; no persisted preference
  const [dest, setDest] = useState<LaunchDestination>('external');
  const [wtMode, setWtMode] = useState(false); // XAIBO-PROD-702 (§6.15.3): New worktree replaces the launch step until created
  const seq = useRef(0), live = useRef(false), edited = useRef(false), busyRef = useRef(false);
  const optSeq = useRef(0), sel = useRef({ agent: '', profile: '' }); // Gate 7 (c3): only the latest options reply; reconcile the current choice
  const choices = useMemo(() => (open ? cwdChoices(rows, agent || null) : []), [open, rows, agent]);
  const opt = agents?.find((a) => a.agent === agent && usable(a)) ?? null;
  const termOff = opt?.disabled ?? null; // XAIBO-PROD-710: an agent offered only over the Agent protocol (agy)
  // T07 review M2: control needs a session-id binding, so Embedded only for an agent launched with a pre-allocated id
  const embedOff = termOff ?? (opt && !opt.preallocatedId ? 'Embedded needs a session ID Xaibo can match' : null);
  useEffect(() => { if (embedOff && dest === 'embedded') setDest('external'); }, [embedOff]);
  // XAIBO-PROD-709 (V1A-T05b), XAIBO-PROD-710 (V1A-T06b): Agent protocol when main offers it for this agent (protocol null): Codex
  // app-server or an ACP channel, both shown in Owned controls
  const protoOff = opt?.protocol === null ? null : opt?.protocol ?? 'No verified agent protocol support';
  useEffect(() => { if (protoOff && dest === 'protocol') setDest('external'); else if (termOff && !protoOff) setDest('protocol'); }, [protoOff, termOff]);
  const codex = opt?.agent === 'codex';
  sel.current = { agent, profile };

  const pick = (a: LaunchOption | undefined, pre: Prefill | null) => {
    setAgent(a?.agent ?? '');
    const p = a?.profiles.find((x) => x.id === pre?.profileId && x.disabled === null) ?? a?.profiles.find((x) => x.disabled === null);
    setProfile(p?.id ?? '');
    if (edited.current) return;
    const own = cwdChoices(rows, a?.agent ?? null), c = pre?.cwd ?? own[0]?.cwd ?? '';
    setProject(own.some((x) => x.cwd === c) ? c : '');
    setCwd(c);
  };
  useLayoutEffect(() => { // before paint: a reopened dialog never shows (or takes edits on) the previous open's state
    if (!open) return;
    live.current = true; edited.current = false; busyRef.current = false; seq.current++;
    setAgents(null); setAgent(''); setProfile(''); setProject(''); setCwd(''); setPreview(null); setNote(''); setBusy(false); setTouched(false); setDest('external');
    if (!dialog.current?.open) dialog.current?.showModal();
    agentRef.current?.focus();
    const n = ++optSeq.current;
    void api.options().then((r) => {
      if (!live.current || n !== optSeq.current) return;
      if (r.status !== 'ok') { setAgents([]); setNote(REFUSAL_TEXT[r.code]); return; }
      setAgents(r.agents);
      const pre = open.prefill;
      pick(r.agents.find((a) => a.agent === pre?.agent && usable(a)) ?? r.agents.find((a) => a.disabled === null) ?? r.agents.find(usable), pre);
    });
  }, [open?.n]);
  useEffect(() => { // detection finished or changed while open: read the options again, keeping a still-enabled choice
    if (!open || agents === null) return;
    const n = ++optSeq.current;
    void api.options().then((r) => {
      if (!live.current || n !== optSeq.current || r.status !== 'ok') return;
      setAgents(r.agents);
      const { agent, profile } = sel.current;
      const cur = r.agents.find((a) => a.agent === agent && usable(a));
      if (!cur) pick(r.agents.find((a) => a.disabled === null) ?? r.agents.find(usable), open.prefill);
      else if (!cur.profiles.some((p) => p.id === profile && p.disabled === null)) setProfile(cur.profiles.find((p) => p.disabled === null)?.id ?? '');
    });
  }, [refresh]);
  useEffect(() => { // a preview for every complete choice (main validates; the renderer never assembles a command)
    const n = ++seq.current; // a reply for any earlier choice is dropped, even when this one asks for nothing
    setPreview(null);
    if (!open || !opt || !profile || !cwd.startsWith('/')) return;
    const t = setTimeout(() => {
      void api.preview({ agent, profileId: profile, cwd, destination: dest }).then((r) => {
        if (n !== seq.current || !live.current) return;
        setPreview(r);
        if (r.status === 'refused' && r.code !== 'cwd') setNote(REFUSAL_TEXT[r.code]);
      });
    }, 150);
    return () => clearTimeout(t);
  }, [open?.n, opt, profile, cwd, again, dest]);

  const close = (d: LaunchDone) => { live.current = false; seq.current++; dialog.current?.close(); onDone(d); };
  const notReady = () => (!opt ? 'Choose an agent that can be launched.' : !profile ? 'Choose a profile that can be launched.'
    : !cwd.startsWith('/') ? REFUSAL_TEXT.cwd : preview?.status === 'refused' ? REFUSAL_TEXT[preview.code] : 'Wait for the command preview.');
  const launch = async () => {
    if (busyRef.current) return;
    if (preview?.status !== 'ok') { setNote(notReady()); return; }
    busyRef.current = true; setBusy(true); setNote(dest === 'embedded' ? LAUNCHING_EMBEDDED : dest === 'protocol' ? (codex ? LAUNCHING_PROTOCOL : LAUNCHING_ACP) : LAUNCHING);
    const r = await api.launch(preview.previewId);
    busyRef.current = false;
    if (!live.current) return;
    setBusy(false);
    if (r.status === 'started') { close({ key: r.key, note: null, ...(dest === 'protocol' ? { owned: true as const } : {}) }); return; } // XAIBO-PROD-709: key = the channel handle
    if (r.status === 'failed') { close({ key: r.key, note: FAILED_TEXT[r.reason] }); return; }
    setNote(r.status === 'cancelled' ? CANCELLED_TEXT : REFUSAL_TEXT[r.code]);
    setAgain((x) => x + 1); // a preview is used once: ask again for the current choices
  };
  const cwdBad = touched && (!cwd.startsWith('/') || (preview?.status === 'refused' && preview.code === 'cwd'));
  const refusal = preview?.status === 'refused' ? REFUSAL_TEXT[preview.code] : null;
  const capability = !opt ? 'Choose an agent.' : dest === 'protocol' ? (codex ? 'Codex app-server thread: prompts, approvals and input go through Owned controls in Xaibo. Never headless.'
    : 'Agent protocol session: prompts and permission requests go through Owned controls in Xaibo. Never headless.') : opt.preallocatedId
    ? 'Interactive session with a new session ID, so Xaibo can match it when it starts. Never headless.'
    : 'Interactive session. Xaibo matches it by its first start in this folder. Never headless.';
  const anyAgent = agents?.some(usable) ?? false;
  const anyProfile = agents?.find((a) => a.agent === agent)?.profiles.some((p) => p.disabled === null) ?? false;
  return (
    <dialog ref={dialog} className="x-dialog x-launch-dialog" aria-labelledby="launch-title" aria-describedby="launch-desc"
      onCancel={(e) => { e.preventDefault(); if (busyRef.current) setNote(LAUNCHING); else close(null); }}
      onClose={() => { if (!live.current) return; if (busyRef.current) { dialog.current?.showModal(); return; } live.current = false; onDone(null); }}>
      {open ? <>
        <h2 id="launch-title">Launch an agent</h2>
        <p id="launch-desc" className="x-hint">{dest === 'protocol' ? (codex ? 'Starts Codex app-server for Owned controls in Xaibo. Xaibo holds the connection; it is not a sandbox.'
          : 'Starts the agent over the Agent protocol for Owned controls in Xaibo. Xaibo holds the connection; it is not a sandbox.') : dest === 'embedded' ? "Starts the agent's own interactive CLI in an embedded terminal in Xaibo. Input starts once its session is matched."
          : "Starts the agent's own interactive CLI in Terminal. Xaibo observes it; Terminal keeps control."}</p>
        <div className="x-form">
          <div className="x-field">
            <label htmlFor="launch-agent">Agent</label>
            <select ref={agentRef} id="launch-agent" className="x-input" value={agent} onChange={(e) => pick(agents?.find((x) => x.agent === e.target.value), null)}>
              {agents === null ? <option value="">Loading…</option> : !anyAgent ? <option value="">No agent available</option> : null}
              {(agents ?? []).map((a) => (
                <option key={a.agent} value={a.agent} disabled={!usable(a)}>
                  {visible(usable(a) ? `${a.name}${a.version ? ` · ${a.version}` : ''}` : `${a.name}: ${a.disabled}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="x-field">
            <label htmlFor="launch-profile">Profile</label>
            <select id="launch-profile" className="x-input" value={profile} onChange={(e) => setProfile(e.target.value)}>
              {!anyProfile ? <option value="">No profile available</option> : null}
              {(agents?.find((a) => a.agent === agent)?.profiles ?? []).map((p) => <option key={p.id} value={p.id} disabled={p.disabled !== null}>{visible(p.disabled === null ? p.label : `${p.label}: ${p.disabled}`)}</option>)}
            </select>
          </div>
          <div className="x-field">
            <label htmlFor="launch-project">Project</label>
            <select id="launch-project" className="x-input" value={project} onChange={(e) => { setProject(e.target.value); if (e.target.value) { edited.current = true; setCwd(e.target.value); } }}>
              {choices.map((c) => <option key={c.cwd} value={c.cwd}>{visible(c.label)}</option>)}
              <option value="">(none)</option>
            </select>
          </div>
          <div className="x-field">
            <label htmlFor="launch-cwd">Working directory</label>
            <input id="launch-cwd" className="x-input" value={cwd} spellCheck={false} autoComplete="off" aria-invalid={cwdBad || undefined}
              aria-describedby={cwdBad ? 'launch-cwd-hint launch-cwd-error' : 'launch-cwd-hint'}
              onChange={(e) => { edited.current = true; setCwd(e.target.value); setProject(choices.some((c) => c.cwd === e.target.value) ? e.target.value : ''); }}
              onBlur={() => { setTouched(true); if (!cwd.startsWith('/') || (preview?.status === 'refused' && preview.code === 'cwd')) setNote(REFUSAL_TEXT.cwd); }} />
            <span id="launch-cwd-hint" className="x-hint">{project ? 'From the chosen project. Edit it if you need another folder.' : 'Type the folder to start in, or choose a project.'}</span>
            {cwdBad ? <span id="launch-cwd-error" className="x-field-error">{REFUSAL_TEXT.cwd}</span> : null}
          </div>
          <fieldset className="x-radios x-field" disabled={busy}>
            <legend className="x-label">Launch destination</legend>
            <label className="x-radio"><input type="radio" name="launch-dest" checked={dest === 'external'} disabled={!!termOff} aria-describedby={termOff ? 'launch-dest-external' : undefined}
              onChange={() => setDest('external')} />External terminal</label>
            {termOff ? <span id="launch-dest-external" className="x-hint">{visible(termOff)}</span> : null}
            <label className="x-radio"><input type="radio" name="launch-dest" checked={dest === 'embedded'} disabled={!!embedOff} aria-describedby={embedOff ? 'launch-dest-embedded' : undefined}
              onChange={() => setDest('embedded')} />Embedded terminal</label>
            {embedOff ? <span id="launch-dest-embedded" className="x-hint">{visible(embedOff)}</span> : null}
            <label className="x-radio"><input type="radio" name="launch-dest" checked={dest === 'protocol'} disabled={!!protoOff} aria-describedby={protoOff ? 'launch-dest-protocol' : undefined}
              onChange={() => setDest('protocol')} />Agent protocol</label>
            {protoOff ? <span id="launch-dest-protocol" className="x-hint">{visible(protoOff)}</span> : null}
          </fieldset>
          <WorktreeSection open={open.n} cwd={cwd} api={api} busy={busy} onMode={setWtMode} onCreated={(c) => { edited.current = true; setCwd(c); setProject(''); }} />
          <div className="x-field">
            <span className="x-label" id="launch-capability-label">Capability</span>
            <span aria-labelledby="launch-capability-label" role="note">{capability}</span>
          </div>
          <div className="x-field">
            <span className="x-label" id="launch-preview-label">Command preview</span>
            <pre className="x-code x-code-region" role="region" aria-labelledby="launch-preview-label" tabIndex={0}>
              {preview?.status === 'ok' ? visible(preview.command) : refusal ?? 'No command yet.'}
            </pre>
            {preview?.status === 'ok' ? <span className="x-hint">In: {visible(preview.cwd)} · {envHint(preview.env)}</span> : null}
          </div>
        </div>
        <p id="launch-status" aria-live="polite">{note}</p>
        <div className="x-dialog-actions">
          <button type="button" className="x-btn x-btn-secondary" aria-disabled={busy || undefined} onClick={() => { if (busyRef.current) setNote(LAUNCHING); else close(null); }}>Cancel</button>
          {wtMode ? null : <button type="button" className="x-btn x-btn-primary" aria-disabled={busy || preview?.status !== 'ok' || undefined} aria-describedby="launch-status" aria-label={dest === 'embedded' ? 'Launch embedded' : dest === 'protocol' ? 'Launch with agent protocol' : 'Launch in terminal'}
            onClick={() => { void launch(); }}><Icon id="launch" />Launch</button>}{/* XAIBO-PROD-695 (design §6.7 DD5): icon + one word, exact accessible name */}
        </div>
      </> : null}
    </dialog>
  );
}
