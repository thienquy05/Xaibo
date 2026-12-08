// V1C-T09b (XAIBO-PROD-763; design §6.17.2, §6.17.5; plan V1C-T09 record G section 6): the Xaibo MCP opt-in sheet. A native modal
// (showModal, named by its question; Escape and Cancel close before any write) in the Permission Grant structure: question, sentence, the
// scope line, the Can / Can't box (follows the selection) and the caution, the project checklist (bounded pages; a filter past 8), the
// Usage history and Allow interrupts switches (native checkboxes with role="switch", off), the overhead line, collapsed Details (readable
// profiles, the configuration preview the service returned, fixed sentences), then Cancel / Allow access. The renderer sends the profile id
// and the proposal only; Allow access applies only through main's native confirmation (kind mcp), which lists the exact file, value and
// grant. Code review T09b: every list reply is bound to its request generation (late or superseded replies are dropped), paging is serial,
// the filter is debounced, the controls are locked while a request runs, and an unknown outcome closes into the panel's region (reread,
// never retried). Security review T09b: selections over the grant's bounds are refused with a reason; a request that never answers times out.
import { useEffect, useRef, useState } from 'react';
import type { ConnectReply, McpCandidate, McpCandidatesReply, McpProjectWire } from '../../shared/ipc.ts';
import { visible } from '../text.ts';
import { accessKey, accessOf, allowReason, capability, CAUTION, DETAILS, MEASURED, overheadText, projectKey, projectOf, scopeLine } from './mcp-optin.ts';

export interface McpOptInApi {
  mcpCandidates(list: 'profiles' | 'projects' | 'usage', cursor: string | null, filter: string | null): Promise<McpCandidatesReply>;
  mcpPreview(profileId: string, access: NonNullable<ReturnType<typeof accessOf>>): Promise<ConnectReply>;
  /** Main's native confirmation (kind mcp); never a direct port apply. */
  mcpApply(previewId: string): Promise<ConnectReply>;
}
type List = 'profiles' | 'projects' | 'usage';
type Page = { items: McpCandidate[]; next: string | null; state: 'loading' | 'ready' | 'error' };
const EMPTY: Page = { items: [], next: null, state: 'loading' };
const WAIT_MS = 15_000;
const within = <T,>(p: Promise<T>): Promise<T> => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('timeout')), WAIT_MS))]);
const OUTCOME: Record<string, string> = { cancelled: 'Nothing was changed.', unknown: 'Outcome unavailable — review current state', unverified: 'Not verified for this version — nothing was changed.',
  repository: 'This profile folder is inside a repository — nothing was changed.', layout: 'Cannot safely edit this configuration — nothing was changed.', conflict: 'A Xaibo MCP entry already exists — review it first.',
  scope: 'A selection is no longer available — review the projects and scopes.', ops: 'The Xaibo data folder path cannot be written into the agent configuration.' };
const outcome = (code: string) => OUTCOME[code] ?? `Couldn't enable Xaibo MCP (${code}). Nothing was changed.`;
type Pair = { agent: string; profile: string };
const pairKey = (p: Pair) => `${p.agent}/${p.profile}`;
type Preview = { key: string; previewId: string; lines: string[] } | { key: string; error: string } | null;

export function McpOptIn({ open, agent, agentName, profileId, profileLabel, estimates, api, onDone }: {
  open: number | null; agent: string; agentName: string; profileId: string; profileLabel: string; estimates: { read: number; control: number } | null; api: McpOptInApi;
  /** sent: an apply reached main (evidence may have changed); note: the outcome for the panel's polite region. */
  onDone: (d: { note: string | null; sent: boolean }) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), first = useRef<HTMLInputElement>(null), usageSwitch = useRef<HTMLInputElement>(null);
  const [pages, setPages] = useState<Record<List, Page>>({ profiles: EMPTY, projects: EMPTY, usage: EMPTY });
  const gen = useRef<Record<List, number>>({ profiles: 0, projects: 0, usage: 0 }), focused = useRef(false);
  const [filter, setFilter] = useState(''), [picked, setPicked] = useState<McpProjectWire[]>([]), [keys, setKeys] = useState<string[]>([]);
  const [readable, setReadable] = useState<Pair[]>([{ agent, profile: profileId }]);
  const [usageOn, setUsageOn] = useState(false), [control, setControl] = useState(false), [busy, setBusy] = useState(false), [said, setSaid] = useState('');
  const [preview, setPreview] = useState<Preview>(null);
  const load = (list: List, cursor: string | null, f: string | null) => {
    const g = ++gen.current[list], more = cursor !== null;
    setPages((ps) => ({ ...ps, [list]: more ? { ...ps[list], state: 'loading' } : EMPTY }));
    within(api.mcpCandidates(list, cursor, f)).then((r) => { if (gen.current[list] === g) setPages((ps) => ({ ...ps, [list]: r.status === 'page' ? { items: more ? [...ps[list].items, ...r.items] : r.items, next: r.next, state: 'ready' } : { ...ps[list], state: 'error' } })); },
      () => { if (gen.current[list] === g) setPages((ps) => ({ ...ps, [list]: { ...ps[list], state: 'error' } })); });
  };
  useEffect(() => {
    if (open === null) return;
    setPicked([]); setKeys([]); setReadable([{ agent, profile: profileId }]); setUsageOn(false); setControl(false); setFilter(''); setSaid(''); setBusy(false); setPreview(null);
    focused.current = false;
    load('projects', null, null); load('profiles', null, null);
    if (!dialog.current?.open) dialog.current?.showModal();
  }, [open]);
  useEffect(() => { // §6.17.5: the first project checkbox, once, when the sheet opens (never on a later filter reply)
    if (focused.current || pages.projects.state === 'loading') return;
    focused.current = true;
    (first.current ?? usageSwitch.current)?.focus();
  }, [pages.projects.state]);
  useEffect(() => { // debounced filter
    if (open === null) return;
    const t = setTimeout(() => load('projects', null, filter || null), 200);
    return () => clearTimeout(t);
  }, [filter]);
  const sel = { agent, profile: profileId, readable, projects: picked, usageOn, usage: keys, control };
  const access = accessOf(sel), key = accessKey(access), why = allowReason(sel);
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => { // the configuration preview for the current selection (debounced); a superseded one is dropped
    if (open === null || !access || busy) return;
    const t = setTimeout(() => {
      within(api.mcpPreview(profileId, access)).then((r) => { if (keyRef.current === key) setPreview(r.status === 'preview' ? { key, previewId: r.previewId, lines: r.steps.flatMap((s) => [s.target, ...s.diff.map((d) => `+ ${d.pointer} = ${JSON.stringify(d.new)}`)]) } : { key, error: outcome(r.status === 'refused' ? r.code : 'failed') }); },
        () => { if (keyRef.current === key) setPreview({ key, error: "Couldn't prepare the preview. Nothing was changed." }); });
    }, 300);
    return () => clearTimeout(t);
  }, [key, open]);
  if (open === null) return null;
  const cap = capability({ sessions: !!access?.sessions, usage: !!access?.usage.length, control: !!access?.control });
  const close = (note: string | null, sent: boolean) => { dialog.current?.close(); onDone({ note, sent }); };
  const toggle = (p: McpProjectWire) => setPicked((xs) => (xs.some((x) => projectKey(x) === projectKey(p)) ? xs.filter((x) => projectKey(x) !== projectKey(p)) : [...xs, p]));
  const allow = async () => {
    if (!access || busy || !estimates) return;
    setBusy(true); setSaid('Applying changes');
    let id = preview && preview.key === key && 'previewId' in preview ? preview.previewId : null;
    try {
      if (!id) {
        const pv = await within(api.mcpPreview(profileId, access));
        if (pv.status !== 'preview') { setBusy(false); setSaid(outcome(pv.status === 'refused' ? pv.code : 'failed')); return; }
        id = pv.previewId;
      }
    } catch { setBusy(false); setSaid("Couldn't prepare the preview. Nothing was changed."); return; }
    let r: ConnectReply;
    try { r = await api.mcpApply(id); } catch { close(outcome('unknown'), true); return; } // main's own deadlines bound this call
    if (r.status === 'applied') { close('Xaibo MCP enabled. Reload the agent to use the updated tools.', true); return; }
    if (r.status === 'refused' && r.code !== 'unknown') { setBusy(false); setPreview(null); setSaid(outcome(r.code)); return; } // nothing written: a fresh preview next
    close(outcome('unknown'), true); // the apply may have run: the panel rereads; never retried here
  };
  const projects = pages.projects, usage = pages.usage, profiles = pages.profiles;
  const shown = projects.items.map((c) => ({ c, p: projectOf(c as never) })).filter((x): x is { c: McpCandidate; p: McpProjectWire } => x.p !== null);
  const twice = new Set(shown.map((x) => x.c.label).filter((l, i, a) => a.indexOf(l) !== i)); // security review T09b 3: same label, show the identity
  const more = (list: List, p: Page, f: string | null) => (p.next !== null ? <button type="button" className="x-btn x-btn-quiet" aria-disabled={p.state === 'loading' || undefined}
    onClick={() => { if (p.state !== 'loading') load(list, p.next, f); }}>More</button> : null);
  const status = (p: Page, none: string, list: List, f: string | null) => (p.state === 'error' ? <p className="x-hint">Couldn't load grants <button type="button" className="x-btn x-btn-quiet" onClick={() => load(list, null, f)}>Retry</button></p>
    : p.state === 'loading' && !p.items.length ? <p className="x-hint">Loading grants</p> : p.state === 'ready' && !p.items.length ? <p className="x-hint">{none}</p> : null);
  return (
    <dialog ref={dialog} className="x-dialog x-mcp-sheet" aria-labelledby="mcp-title" aria-describedby="mcp-sentence mcp-can mcp-caution"
      onCancel={(e) => { e.preventDefault(); if (!busy) close(null, false); }}>
      <h2 id="mcp-title">Let {visible(agentName)} read Xaibo history?</h2>
      <p id="mcp-sentence">Choose what {visible(agentName)} can read.</p>
      <p className="x-hint">{visible(scopeLine(agentName, profileLabel))}{readable.length !== 1 || pairKey(readable[0]!) !== pairKey({ agent, profile: profileId }) ? ` · ${readable.length} readable profiles` : ''}</p>
      <div id="mcp-can" className="x-mcp-capability">
        <div><h3>Can</h3><ul>{cap.can.length ? cap.can.map((l) => <li key={l}>{l}</li>) : <li>Nothing yet: select projects or usage scopes</li>}</ul></div>
        <div><h3>Can't</h3><ul>{cap.cant.map((l) => <li key={l}>{l}</li>)}</ul></div>
      </div>
      <p id="mcp-caution" className="x-mcp-caution">{CAUTION}</p>
      <fieldset className="x-mcp-scope" disabled={busy}>
        <fieldset className="x-mcp-projects">
          <legend>Projects</legend>
          <p className="x-hint">{picked.length} selected</p>
          {shown.length > 8 || projects.next !== null || filter ? <label className="x-field">Filter projects<input type="search" value={filter} maxLength={128} onChange={(e) => setFilter(e.target.value)} /></label> : null}
          {status(projects, 'No projects available', 'projects', filter || null)}
          {shown.map(({ c, p }, i) => (
            <label key={projectKey(p)} className="x-radio"><input ref={i === 0 ? first : undefined} type="checkbox" checked={picked.some((x) => projectKey(x) === projectKey(p))} onChange={() => toggle(p)} />
              {visible(c.label)}{twice.has(c.label) && 'why' in c ? <span className="x-hint"> — {visible(c.why)}</span> : null}
              <details className="x-mcp-why"><summary>Why grouped</summary><span>{visible('why' in c ? c.why : '')}</span></details></label>
          ))}
          {more('projects', projects, filter || null)}
        </fieldset>
        <label className="x-radio x-mcp-switch"><input ref={usageSwitch} type="checkbox" role="switch" checked={usageOn} aria-describedby="mcp-usage-help"
          onChange={(e) => { setUsageOn(e.target.checked); if (e.target.checked && usage.state !== 'ready') load('usage', null, null); }} />Usage history</label>
        <p id="mcp-usage-help" className="x-hint">Selected account scopes, across projects.</p>
        {usageOn ? (
          <fieldset className="x-mcp-usage"><legend>Usage scopes</legend>
            {status(usage, 'No usage scopes available', 'usage', null)}
            {usage.items.map((c) => (c.kind === 'usage' ? (
              <label key={c.key} className="x-radio"><input type="checkbox" checked={keys.includes(c.key)} onChange={() => setKeys((ks) => (ks.includes(c.key) ? ks.filter((k) => k !== c.key) : [...ks, c.key]))} />
                {visible(`${c.agent} · ${c.label} · ${c.key}`)}{c.at !== null ? <span className="x-hint"> · last measured {new Date(c.at).toLocaleString()}</span> : null}</label>) : null))}
            {more('usage', usage, null)}
          </fieldset>
        ) : null}
        <label className="x-radio x-mcp-switch"><input type="checkbox" role="switch" checked={control} aria-describedby="mcp-control-help" onChange={(e) => setControl(e.target.checked)} />Allow interrupts</label>
        <p id="mcp-control-help" className="x-hint">Ask before each interrupt.</p>
        <p className="x-mcp-overhead">{overheadText(estimates, !!access?.control)}</p>
        <details><summary>Details</summary>
          <fieldset className="x-mcp-usage"><legend>Readable profiles</legend>
            {status(profiles, 'No profiles available', 'profiles', null)}
            {profiles.items.map((c) => (c.kind === 'profile' ? (
              <label key={pairKey(c)} className="x-radio"><input type="checkbox" checked={readable.some((r) => pairKey(r) === pairKey(c))}
                onChange={() => setReadable((rs) => (rs.some((r) => pairKey(r) === pairKey(c)) ? rs.filter((r) => pairKey(r) !== pairKey(c)) : [...rs, { agent: c.agent, profile: c.profile }]))} />
                {visible(`${c.agent} · ${c.label}`)}</label>) : null))}
            {more('profiles', profiles, null)}
          </fieldset>
          <h3>Configuration preview</h3>
          {!access ? <p className="x-hint">Select session access or a usage scope to see the preview.</p>
            : !preview || preview.key !== key ? <p className="x-hint">Preparing the preview…</p>
            : 'error' in preview ? <p className="x-hint">{preview.error}</p>
            : <pre className="x-mcp-diff">{preview.lines.map((l) => visible(l)).join('\n')}</pre>}
          <ul>{DETAILS.map((l) => <li key={l}>{l}</li>)}<li>{MEASURED}</li><li>Credential: stored privately; not displayed</li></ul>
        </details>
      </fieldset>
      <p className="x-hint" aria-live="polite">{why && !busy ? why : visible(said)}</p>
      <div className="x-dialog-actions">
        <button type="button" className="x-btn x-btn-secondary" aria-disabled={busy || undefined} onClick={() => { if (!busy) close(null, false); }}>Cancel</button>
        <button type="button" className="x-btn x-btn-primary" aria-disabled={!access || busy || !estimates || undefined} aria-busy={busy || undefined} onClick={() => void allow()}>Allow access</button>
      </div>
    </dialog>
  );
}
