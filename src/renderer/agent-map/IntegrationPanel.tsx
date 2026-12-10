// XAIBO-PROD-578 (P6-T10 unit 4b; design §6.5.2, .handoff/p6-t10-design.md section 3, review R1/R8): the selected
// integration panel in Agent Map's detail pane, over unit 4a's integrationDetail. Heading, Back to map, a native Profile
// select scoped to the agent (a change discards the old profile's test), facts, the profile's configuration in words, Codex
// trust steps while awaiting trust, Test receipt (reads only; integration-panel.ts) and the status-only tee and notify lines.
// XAIBO-PROD-579 (unit 5): Connection actions (Connect, Disconnect, Full Uninstall, Clean up; only where they apply and the
// service is live), each through the diff dialog (IntegrationDiffDialog.tsx); after an apply the evidence is read again before
// another action and the Agents list refreshes. Tee stays status only until unit 6. Every service string goes through visible().
// XAIBO-PROD-727 (V1B-T09b, design §6.16.3): the Tools and skills disclosure after the facts, before Configuration (ToolsAndSkills.tsx).
import { useEffect, useRef, useState } from 'react';
import { uuid, type DETAIL_REFUSALS, type IntegrationDetail, type IntegrationDetailResult, type IntegrationKey } from '../../shared/ipc.ts';
import { formatTime } from '../model.ts';
import { Icon } from '../status/StatusBadge.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { visible } from '../text.ts';
import { contentText, reasonsText, receiptText, STATE, stateText } from './integrations-state.ts';
import { panelActions, teeHint, teeToggle, type DialogAction, type PanelAction } from './integration-dialog.ts';
import { IntegrationDiffDialog, type Done, type WriteApi } from './IntegrationDiffDialog.tsx';
import { SignInFieldset, type SignInApi } from '../usage/SignInFieldset.tsx';
import { GrantsFieldset, type GrantApi } from './GrantsFieldset.tsx';
import type { PageFetch } from './AgentsList.tsx';
import { ToolsAndSkills, type InspectorFetch } from './ToolsAndSkills.tsx';
import { agentRow, allRows, entryText, mcpRows, notifyRows, pollTest, startTest, teeText, telemetryRows, testable, testText, TEST_POLL_MS, TEST_TIMEOUT_MS, type ReceiptTest } from './integration-panel.ts';
import { McpOptIn, type McpEdit, type McpOptInApi } from './McpOptIn.tsx';
import type { McpGrantPageReply, McpRevokeReply, McpSaved } from '../../shared/ipc.ts';
import { askMcp, useMcpRequests } from '../overview/mcp-list.ts';

/** V1C-T09b: the Xaibo MCP sheet's calls and Revoke (main.tsx's map API); absent: the row shows no actions. */
export type McpPanelApi = McpOptInApi & { mcpRevoke(profileId: string, revision: number): Promise<McpRevokeReply>; mcpGrant(profileId: string, cursor: string | null): Promise<McpGrantPageReply> };

export type DetailFetch = (key: IntegrationKey) => Promise<IntegrationDetailResult>;
const REFUSED: Record<(typeof DETAIL_REFUSALS)[number], string> = {
  starting: 'Agents are still being detected', unavailable: 'Agent evidence is unavailable', 'not-found': 'This agent or profile is no longer listed', failed: "Couldn't load this integration",
};
const ACTION: Record<PanelAction, string> = { connect: 'Connect', disconnect: 'Disconnect', uninstall: 'Full Uninstall', cleanup: 'Clean up' };

export function IntegrationPanel({ fetchDetail, fetchPage, write, signIn, grants, inspector, target, lastKnown, onBack, onReturn, onProfile, onChanged }: {
  fetchDetail: DetailFetch; fetchPage: PageFetch; write: WriteApi & Partial<McpPanelApi>; signIn: SignInApi; grants: GrantApi; inspector: InspectorFetch; target: IntegrationKey; lastKnown: string | null; onBack: () => void;
  /** XAIBO-PROD-610 (design §6.5.2): set only on a panel opened from the Dashboard. */
  onReturn?: (() => void) | undefined; onProfile: (profileId: string | null) => void;
  /** An apply was sent: evidence elsewhere (the Agents list) may have changed. */
  onChanged: () => void;
}) {
  const [res, setRes] = useState<IntegrationDetailResult | 'loading' | 'error'>('loading');
  const [test, setTest] = useState<ReceiptTest>({ phase: 'idle' });
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const keyStr = `${target.agent}|${target.profileId ?? ''}`;
  const targetRef = useRef(target);
  targetRef.current = target;
  /** The latest read wins; an older reply (another profile, an earlier poll) is dropped. Code review M3: a poll that fails or is
   *  refused keeps what is shown (and the test result in view); only a first read or a Retry shows the failure. */
  const load = (poll = false): Promise<IntegrationDetailResult | null> => {
    const t = ++seq.current;
    return fetchDetail(targetRef.current).then((r) => { if (seq.current !== t) return null; if (!poll || r.status === 'ready') setRes(r); return r; }, () => { if (seq.current === t && !poll) setRes('error'); return null; });
  };
  const polling = useRef(false); // code review L1: a slow read is never superseded by the next tick
  useEffect(() => { setRes('loading'); setTest({ phase: 'idle' }); setNote(null); void load(); }, [keyStr]); // a profile change discards the old test and note (code review L2)
  useEffect(() => { heading.current?.focus(); }, []); // opened: the panel heading (design §6.5.2); a profile change keeps focus on the select
  useEffect(() => { // Test receipt: read every 2 s; a backstop timeout when reads fail (the service is gone)
    if (test.phase !== 'waiting') return;
    const poll = setInterval(() => {
      if (polling.current) return;
      polling.current = true;
      void load(true).then((r) => { if (r?.status === 'ready') setTest((t) => pollTest(t, r.value, r.observedAt)); }).finally(() => { polling.current = false; });
    }, TEST_POLL_MS);
    const stop = setTimeout(() => setTest((t) => (t.phase === 'waiting' ? { phase: 'timeout' } : t)), TEST_TIMEOUT_MS + TEST_POLL_MS);
    return () => { clearInterval(poll); clearTimeout(stop); };
  }, [test.phase, keyStr]);
  const start = () => { if (test.phase !== 'waiting') void load().then((r) => { if (r?.status === 'ready') setTest(startTest(r.observedAt)); }); };
  const wasLost = useRef(lastKnown !== null);
  useEffect(() => { // code review M3: the service is back: its evidence again
    if (wasLost.current && lastKnown === null) void load();
    wasLost.current = lastKnown !== null;
  }, [lastKnown]);

  const ready = typeof res === 'object' && res.status === 'ready' ? res : null, d = ready?.value ?? null;
  // the agent's profiles as last read: the select stays while another profile loads, so it keeps focus
  const profilesRef = useRef<{ id: string; label: string }[]>([]);
  if (d) profilesRef.current = d.profiles;
  const profiles = profilesRef.current;
  const nameRef = useRef(target.agent); // the heading keeps the agent's name while another key loads
  if (d) nameRef.current = d.row.name;
  // XAIBO-PROD-598: an imported agent's grants as last read: the fieldset stays (with its outcome and focus) while the panel
  // reloads or moves to the agent's first row after a folder approval listed a profile or a revoke removed it (E2E finding)
  const grantsRef = useRef<IntegrationDetail['grants']>(null);
  if (d) grantsRef.current = d.grants;
  const alive = useRef(true); // code review L3: a reread that settles after this panel closed never moves another panel
  useEffect(() => () => { alive.current = false; }, []);
  const grantsChanged = async () => {
    onChanged();
    const r = await load();
    if (!alive.current || r?.status !== 'refused' || r.code !== 'not-found') return;
    const k = agentRow(await allRows(fetchPage).catch(() => []), targetRef.current.agent);
    if (alive.current && k && k.profileId !== targetRef.current.profileId) onProfile(k.profileId);
  };
  // XAIBO-PROD-579: the dialog keeps the detail it opened with while a reload runs; actions wait for that reload
  const detailRef = useRef<IntegrationDetail | null>(null);
  if (d) detailRef.current = d;
  const [dialogReq, setDialogReq] = useState<{ action: DialogAction; n: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [sheet, setSheet] = useState<number | null>(null); // V1C-T09b: the Xaibo MCP opt-in sheet's open count
  const trigger = useRef<HTMLElement | null>(null);
  const pid = d?.row.key.profileId ?? null;
  const act = (action: DialogAction, el: HTMLElement) => {
    if (refreshing || !pid) return;
    trigger.current = el;
    setNote(null);
    setDialogReq((r) => ({ action, n: (r?.n ?? 0) + 1 }));
  };
  const done = ({ note: said, focus, sent }: Done) => {
    if (said !== null) setNote(said);
    if (focus === 'heading' || (focus === 'trigger' && !trigger.current?.isConnected)) heading.current?.focus();
    else if (focus === 'trigger') trigger.current?.focus();
    if (!sent) return;
    setRefreshing(true); // the outcome is established by fresh evidence before another action (design §5.1)
    void load().then(() => setRefreshing(false));
    onChanged();
  };
  const actions = d && lastKnown === null ? panelActions(d) : [];
  // XAIBO-PROD-581 (unit 6b): the separate tee toggle mirrors the evidence, so a cancelled dialog leaves it as it was
  const toggle = d && lastKnown === null ? teeToggle(d) : null;
  const why = d ? reasonsText(d.row) : null, tee = d ? teeText(d) : null, said = testText(test);
  const requests = useMcpRequests(); // V1C-T09c: open interrupt requests from this registration (D-C-05 Q4)
  const mcpRow = d ? mcpRows(d, requests)[0] ?? null : null; // V1C-T09b: the Xaibo MCP row, with its own Details (Revoke)
  const mcpApi: McpPanelApi | null = write.mcpCandidates && write.mcpPreview && write.mcpApply && write.mcpRevoke && write.mcpGrant && write.mcpPropose && write.mcpGrantApply ? write as McpPanelApi : null;
  /** V1C-T09c (record G S4): every page of the saved grant at one revision (a revision change restarts, at most three reads); null when unreadable. */
  // code review T09c 5: bounded by the grant's identity count (64 + 256 + 64 = 384 items, at least one per page) and cursor progress
  const loadGrant = async (profile: string): Promise<McpEdit | null> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const items: McpSaved[] = [];
      let cursor: string | null = null, rev: number | null = null, control = false, restart = false;
      for (let n = 0; n < 385; n++) {
        const r: McpGrantPageReply = await mcpApi!.mcpGrant(profile, cursor);
        if (r.status !== 'page') return null;
        if (rev !== null && r.revision !== rev) { restart = true; break; }
        if (!r.items.length && r.next !== null) return null; // no progress
        if (r.next !== null && r.next === cursor) return null;
        rev = r.revision; control = r.control; items.push(...r.items); cursor = r.next;
        if (cursor === null || items.length > 384) break;
      }
      if (!restart && rev !== null && cursor === null) return { profileId: profile, revision: rev, control, items };
    }
    return null;
  };
  const [edit, setEdit] = useState<McpEdit | null>(null);
  const editGen = useRef(0); // code reviews T09c 1: a load for a profile no longer shown (or superseded) is dropped
  const pidRef = useRef(pid);
  pidRef.current = pid;
  const openEditor = async (el: HTMLElement) => {
    if (!mcpApi || !pid || refreshing) return;
    const g = ++editGen.current, asked = pid;
    trigger.current = el;
    setNote('Loading grants');
    const e = await loadGrant(asked).catch(() => null);
    if (g !== editGen.current || pidRef.current !== asked) return;
    if (!e) { setNote("Couldn't load grants. Try Edit again."); return; }
    setNote(null); setEdit(e); setSheet((n) => (n ?? 0) + 1);
  };
  // code review T09c 6: the reviewed request's outcome is said here; focus goes to the panel heading (the row may change)
  const REVIEWED = new Map([['busy', 'Review unavailable — another dialog is open'], ['requested', 'Interrupt requested.'], ['cancelled', 'Interrupt not sent.'], ['expired', 'Request expired — nothing interrupted'],
    ['failed', 'Interrupt failed.'], ['unknown', 'Interrupt outcome unavailable'], ['unavailable', 'Interrupt outcome unavailable'],
    ['pending', 'Nothing was sent.'], ['confirming', 'Review in progress'], ['stopped', 'Turn stopped.'], ['ended', 'The turn had already ended — nothing interrupted']]);
  const review = async (req: string) => {
    const s = (await askMcp('review', req).catch(() => null))?.status;
    setNote((s && REVIEWED.get(s)) ?? 'Review unavailable');
    heading.current?.focus();
  };
  const sources = d ? [...telemetryRows(d), ...notifyRows(d), ...(mcpRow ? [mcpRow] : [])] : [], sourceDetails = sources.find((r) => r.details && r !== mcpRow)?.details ?? null;
  const revoke = async (revision: number, el: HTMLElement) => {
    if (!mcpApi || !pid || refreshing) return;
    trigger.current = el;
    let r: McpRevokeReply;
    try { r = await mcpApi.mcpRevoke(pid, revision); } catch { r = { status: 'refused', code: 'unknown' }; }
    // code review T09b 5: the refresh removes or replaces the Revoke button: focus the heading (design §5.4 fallback)
    done({ note: r.status === 'revoked' ? 'Access revoked. Already returned content cannot be recalled.' : r.code === 'stale' || r.code === 'revoked' ? 'Grant changed — review current scope' : r.code === 'unknown' ? 'Outcome unavailable — review current state' : `Couldn't revoke access (${r.code}).`, focus: 'heading', sent: true });
  }; // XAIBO-PROD-732; XAIBO-PROD-739: the Codex notify row beside telemetry
  return (
    <section className="x-pane x-map-detail x-integration" aria-labelledby="integration-heading">
      <div className="x-pane-head">
        <h2 id="integration-heading" ref={heading} tabIndex={-1}>Integration: {visible(nameRef.current)}</h2>
        <IconButton icon="back" label="Back to map" onClick={onBack} />{/* XAIBO-PROD-695 (design §6.5 DD5) */}
        {onReturn ? <IconButton icon="dashboard" label="Return to Dashboard" onClick={onReturn} /> : null}{/* review L1: its destination, not a second back arrow */}
      </div>
      <div className="x-map-detail-body">
        {profiles.length > 1 ? (
          <label className="x-field">Profile
            <select value={target.profileId ?? ''} onChange={(e) => onProfile(e.target.value)}>
              {profiles.map((p) => <option key={p.id} value={p.id}>{visible(p.label)}</option>)}
            </select>
          </label>
        ) : d ? <p className="x-agent-sub">Profile: {d.row.profileLabel === null ? 'No profile' : visible(d.row.profileLabel)}</p> : null}
        {grantsRef.current !== null ? <GrantsFieldset agent={target.agent} grants={grantsRef.current} live={lastKnown === null} api={grants} onChanged={grantsChanged} /> : null}
        {res === 'loading' ? <p className="x-hint">Loading integration…</p>
          : !d || !ready ? <p className="x-hint">{res === 'error' || typeof res !== 'object' || res.status !== 'refused' ? REFUSED.failed : REFUSED[res.code]}. <button type="button" className="x-btn x-btn-quiet" onClick={() => void load()}>Retry</button></p>
          : (
            <>
              <dl className="x-map-dl">
                <div><dt>Version</dt><dd>{d.row.version === null ? 'Unavailable' : visible(d.row.version)}</dd></div>
                <div><dt>State</dt><dd><span className="x-agent-state" data-tone={STATE[d.row.state].tone}><Icon id={STATE[d.row.state].icon} />{stateText(d.row, lastKnown !== null)}</span></dd></div>
                {why ? <div><dt>Why</dt><dd>{why}</dd></div> : null}
                <div><dt>Lifecycle receipt</dt><dd>{visible(receiptText(d.row).replace(/^Lifecycle receipt: /, ''))}</dd></div>
                <div><dt>Content coverage</dt><dd>{visible(contentText(d.row.content).replace(/^Content coverage: /, ''))}</dd></div>
                <div><dt>Evidence checked</dt><dd>{formatTime(ready.observedAt)}</dd></div>
              </dl>
              {uuid(pid) ? <ToolsAndSkills key={pid} profile={pid} fetch={inspector} /> : null}
              {d.entries.length ? <><h3>Configuration</h3><ul className="x-integration-list">{d.entries.map((e) => <li key={e.entry}>{entryText(e)}</li>)}</ul></> : null}
              {actions.length ? <div className="x-receipt-test"><h3>Connection</h3><div className="x-integration-actions">{actions.map((k) => (
                <button key={k} type="button" className={`x-btn ${k === 'connect' || k === 'cleanup' ? 'x-btn-secondary' : 'x-btn-danger'}`} /* XAIBO-PROD-695: Add agent is the one primary */ aria-disabled={refreshing || undefined}
                  onClick={(e) => { if (pid) act(k === 'uninstall' ? { kind: 'uninstall' } : { kind: k, profileId: pid }, e.currentTarget); }}>{ACTION[k]}</button>
              ))}</div><p className="x-hint" aria-live="polite">{visible(note ?? '')}</p></div> : null}
              {d.trustSteps.length ? <><h3>Hooks installed, awaiting trust</h3><ol className="x-integration-list">{d.trustSteps.map((s, i) => <li key={i}>{visible(s)}</li>)}</ol></> : null}
              {testable(d) ? (
                <div className="x-receipt-test">
                  <button type="button" className="x-btn x-btn-secondary" aria-disabled={test.phase === 'waiting' || undefined} onClick={start}>Test receipt</button>
                  <p className="x-hint" aria-live="polite">{visible(said ?? '')}</p>
                </div>
              ) : null}
              {toggle && pid ? (
                <div className="x-receipt-test">
                  <label className="x-radio"><input type="checkbox" checked={toggle === 'on'} aria-describedby="tee-state" aria-disabled={refreshing || undefined}
                    onChange={(e) => act({ kind: 'tee', profileId: pid, enabled: toggle === 'off' }, e.currentTarget)} />Optional status-line tee</label>
                  <p id="tee-state" className="x-hint">{teeHint(d)}</p>
                </div>
              ) : tee ? <p className="x-hint">{tee}</p> : null}
              {sources.length ? ( /* XAIBO-PROD-732 (design §6.16.4): Optional sources; Connect never enables them */
                <div className="x-receipt-test">
                  <h3>Optional sources</h3>
                  <table className="x-table x-sources-table">
                    <thead><tr><th scope="col">Source</th><th scope="col">State</th><th scope="col">Coverage / action</th></tr></thead>
                    <tbody>{sources.map((r) => (
                      <tr key={r.source}><th scope="row">{r.source}</th><td>{r.state}</td><td>{r.coverage}{r.action && pid && lastKnown === null ? <>{' · '}
                        <button type="button" className="x-btn x-btn-secondary" aria-label={r.action.label} aria-disabled={refreshing || undefined}
                          onClick={(e) => {
                            const x = r.action!;
                            if (pid && x.target === 'mcp') {
                              if (x.kind === 'preview') { if (mcpApi && !refreshing) { trigger.current = e.currentTarget; setNote(null); setEdit(null); setSheet((n) => (n ?? 0) + 1); } }
                              else if (x.kind === 'edit') void openEditor(e.currentTarget);
                              else if (x.kind === 'review' && x.req) void review(x.req);
                              else act({ kind: 'mcp', profileId: pid, enabled: false, agent: d.row.key.agent }, e.currentTarget);
                            }
                            else if (pid && x.target === 'notify') act({ kind: 'notify', profileId: pid, enabled: x.kind === 'preview', original: x.kind === 'preview' ? x.existing : d.notify?.entry?.original === true }, e.currentTarget);
                            else if (pid && (d.row.key.agent === 'claude' || d.row.key.agent === 'codex')) act({ kind: 'telemetry', profileId: pid, agent: d.row.key.agent, enabled: x.kind === 'preview', existing: x.existing }, e.currentTarget);
                          }}>
                          {r.action.kind === 'preview' ? 'Preview' : r.action.kind === 'edit' ? 'Edit' : r.action.kind === 'review' ? 'Review' : 'Preview removal'}</button></> : null}</td></tr>
                    ))}</tbody>
                  </table>
                  {sourceDetails ? <details><summary>Details</summary><p className="x-hint">{sourceDetails}</p></details> : null}
                  {mcpRow && (mcpRow.details || mcpRow.revoke !== undefined) ? ( /* V1C-T09b (design §6.17.1, §6.17.3): Xaibo MCP Details: scope, Revoke */
                    <details><summary>Xaibo MCP details</summary>{mcpRow.details ? <p className="x-hint">{mcpRow.details}</p> : null}
                      {mcpRow.revoke !== undefined && mcpApi && lastKnown === null ? <button type="button" className="x-btn x-btn-danger" aria-disabled={refreshing || undefined}
                        onClick={(e) => void revoke(mcpRow.revoke!, e.currentTarget)}>Revoke</button> : null}
                      {mcpRow.removal && pid && lastKnown === null ? <button type="button" className="x-btn x-btn-secondary" aria-disabled={refreshing || undefined}
                        onClick={(e) => act({ kind: 'mcp', profileId: pid, enabled: false, agent: d.row.key.agent }, e.currentTarget)}>Preview removal</button> : null}</details>
                  ) : null}                </div>
              ) : null}
              {uuid(pid) ? <SignInFieldset profileId={pid} api={signIn} live={lastKnown === null} />
                : pid ? <p className="x-hint">Sign-in declarations are not available for this profile.</p> : null}
            </>
          )}
      </div>
      {detailRef.current ? <IntegrationDiffDialog open={dialogReq} detail={detailRef.current} api={write} lastKnown={lastKnown} onDone={done} /> : null}
      {mcpApi && detailRef.current && pid ? <McpOptIn open={sheet} edit={edit} reload={pid ? () => loadGrant(pid) : undefined} agent={detailRef.current.row.key.agent} agentName={detailRef.current.row.name} profileId={pid}
        profileLabel={detailRef.current.row.profileLabel ?? 'No profile'} estimates={detailRef.current.mcp?.estimates ?? null} api={mcpApi}
        onDone={({ note: said2, sent }) => { setSheet(null); done({ note: said2, focus: 'trigger', sent }); }} /> : null}
    </section>
  );
}
