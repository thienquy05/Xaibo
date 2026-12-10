// XAIBO-PROD-578 (P6-T10 unit 4b; design §6.5.2, .handoff/p6-t10-design.md section 3 "Test receipt", review R1/R8): the
// integration panel model. Test receipt: no new endpoint and nothing runs; the panel reads its detail every TEST_POLL_MS for
// up to TEST_TIMEOUT_MS and succeeds only on a receipt received after the test started (the service's observation time at
// the click) and after the current install boundary, so an old or replayed delivery, or one from before a reinstall, never
// counts. Texts for the reconcile entries and the status-only tee and notify lines. Rendering lives in IntegrationPanel.tsx.
// ponytail: bounded polling while the panel shows; push delivery only if measured latency warrants it.
import { INTEGRATION_PAGE_MAX, type IntegrationDetail, type IntegrationKey, type IntegrationPageResult, type IntegrationRow, type McpControlEntry, type RemovalItem } from '../../shared/ipc.ts';
import { formatTime } from '../model.ts';

export const TEST_POLL_MS = 2_000, TEST_TIMEOUT_MS = 60_000;
type Receipt = NonNullable<IntegrationRow['receipt']>;
export type ReceiptTest = { phase: 'idle' } | { phase: 'waiting'; startedAt: number; until: number } | { phase: 'received'; receipt: Receipt } | { phase: 'timeout' };

/** `observedAt`: the service's time of the detail read at the click (the test boundary). */
export const startTest = (observedAt: number): ReceiptTest => ({ phase: 'waiting', startedAt: observedAt, until: observedAt + TEST_TIMEOUT_MS });
export function pollTest(t: ReceiptTest, d: IntegrationDetail, observedAt: number): ReceiptTest {
  if (t.phase !== 'waiting') return t;
  const r = d.row.receipt;
  if (r && r.receivedAt > t.startedAt && (d.boundary === null || r.receivedAt > d.boundary)) return { phase: 'received', receipt: r };
  return observedAt >= t.until ? { phase: 'timeout' } : t;
}
/** Offered only where a lifecycle integration is installed. */
export const testable = (d: IntegrationDetail) => d.boundary !== null;
export function testText(t: ReceiptTest): string | null {
  switch (t.phase) {
    case 'waiting': return 'Waiting for test receipt…';
    case 'timeout': return 'No receipt observed. Check trust and profile, then retry.';
    case 'received': return `Receipt observed: ${t.receipt.event} ${t.receipt.source}, ${formatTime(t.receipt.receivedAt)}`;
    default: return null;
  }
}

export const ROUTE: Record<RemovalItem['route'], string> = {
  'claude-plugin': 'Claude plugin hooks', 'claude-settings-fallback': 'Claude settings hooks', 'claude-retention': 'Transcript retention',
  'claude-tee': 'Status-line tee', 'codex-hooks': 'Codex hooks', 'agy-hooks': 'Antigravity hooks',
  'report-setup': 'Report setup', // XAIBO-PROD-589; ponytail: the panel offers no report Connect yet (P6-T08/T12), only lists entries
  'codex-mcp': 'Xaibo MCP', // V1C-T09a
  'agy-mcp': 'Xaibo MCP', // V1C-J-C1
  'claude-mcp-plugin': 'Xaibo MCP', // V1C-J-E1
  'claude-otel': 'Claude telemetry', 'codex-otel': 'Codex telemetry', // XAIBO-PROD-730: listed in removal items; the rows are T04c (§6.16.4)
  'codex-notify': 'Codex notify', // XAIBO-PROD-736: listed in removal items; the row is T06c
};
const STATE: Record<RemovalItem['state'], string> = {
  connected: 'intact', 'disconnected-externally': 'removed outside Xaibo', drifted: 'changed outside Xaibo', 'pending-recovery': 'needs recovery', unreadable: 'unreadable',
};
type Entry = IntegrationDetail['entries'][number];
export const entryText = (e: Entry) => `${ROUTE[e.route]}: ${STATE[e.state]}${e.state === 'unreadable' && e.reason ? ` (${e.reason})` : ''}`;

/** Status only (review R1: no write control before its preview, units 5-6). */
export function teeText(d: IntegrationDetail): string | null {
  if (d.row.key.agent !== 'claude') return null;
  const tee = d.entries.find((e) => e.route === 'claude-tee');
  return `Optional status-line tee: ${!tee ? 'off' : tee.state === 'connected' ? 'on' : STATE[tee.state]}`;
}

/** Back to map: the originating row while loaded; null = the Agents heading. ponytail: no next/previous-row fallback (rows are
 *  not removed from the panel until unit 5's actions). */
export const restoreTarget = (keys: readonly string[], origin: string) => (keys.includes(origin) ? origin : null);

/** XAIBO-PROD-598: the Agents list rows from its first pages; a refusal throws. ponytail: at most 4 pages of
 *  INTEGRATION_PAGE_MAX rows (a handful of agents); page further if needed. */
export async function allRows(fetch: (cursor: IntegrationKey | null, limit: number) => Promise<IntegrationPageResult>): Promise<IntegrationRow[]> {
  const out: IntegrationRow[] = [];
  let cursor: IntegrationKey | null = null;
  for (let i = 0; i < 4; i++) {
    const r = await fetch(cursor, INTEGRATION_PAGE_MAX);
    if (r.status !== 'ready') throw new Error(r.code);
    out.push(...r.value.rows);
    cursor = r.value.next;
    if (!cursor) break;
  }
  return out;
}
/** Gate 6 D1-3 (XAIBO-PROD-610, design §6.5.2): Return to Dashboard focuses the button that opened the panel once the usage
 *  blocks have drawn it (their data loads after the area switch), else the fallback (the view heading) after `tries` waits. */
export async function focusInvoker(find: () => { focus(): void } | null, fallback: () => { focus(): void } | null, wait: () => Promise<void>, tries = 30): Promise<'invoker' | 'heading' | null> {
  for (let i = 0; i < tries; i++) {
    const el = find();
    if (el) { el.focus(); return 'invoker'; }
    await wait();
  }
  const h = fallback();
  h?.focus();
  return h ? 'heading' : null;
}
/** XAIBO-PROD-598 (E2E finding): a folder approval can list an imported agent's first profile (its profile-less key is then
 *  gone) and a folder revoke can remove it again; the panel moves to the agent's first listed row. */
export const agentRow = (rows: readonly IntegrationRow[], agent: string): IntegrationKey | null => rows.find((r) => r.key.agent === agent)?.key ?? null;

// XAIBO-PROD-732 (V1B-T04c; design §6.16.4, .handoff/v1b-t04-design.md "T04c plan" r1 #8): the Optional sources rows for the profile's
// agent. Claude and Codex telemetry from the detail's telemetry view; Gemini and agy reason rows with no action. Off or an existing
// exporter with a supported layout: Preview; an entry in any state: Preview removal; policy, unverified, unknown or unsupported: none.
// XAIBO-PROD-735 (V1B-T05c, design §6.16.4): Configured · waiting for first data until the current registration's receipt, then Activity
// received; Details add the activity range, Session correlation (logs only) and Content incomplete. Generic producer profiles get a
// Generic Telemetry row (operator registration, never an action). The Codex notify row (XAIBO-PROD-739) follows telemetryRows.
interface TelemetryRow {
  source: string; state: string; coverage: string; details: string;
  /** target: the notify row's action (XAIBO-PROD-739), the Xaibo MCP row's (V1C-T09b); telemetry rows have none. */
  /** V1C-T09c: edit opens the Xaibo MCP grant editor; review opens main's interrupt confirmation for request `req`. */
  action: { kind: 'preview' | 'removal' | 'edit' | 'review'; label: string; existing: boolean; target?: 'notify' | 'mcp'; req?: string } | null;
  /** V1C-T09b: the grant revision a Revoke would remove (Xaibo MCP with a grant). */
  revoke?: number;
  /** V1C-T09c: Preview removal sits in the row's Details (the trailing action is Edit or Review). */
  removal?: true;
}
const TEL_NAME: Record<string, string> = { claude: 'Claude', codex: 'Codex' };
const ENTRY_TEXT: Record<NonNullable<NonNullable<IntegrationDetail['telemetry']>['entry']>['state'], string> = {
  configured: 'Configured · waiting for first data', 'port-changed': 'Port changed — review configuration',
  'access-removed': 'Access removed; configuration needs review', unknown: 'Unknown',
};
const OFFER_TEXT: Record<string, string> = { policy: 'Set by managed policy', unverified: 'Not verified for this version', unknown: 'Unknown', connected: 'Unknown' };
const CONTENT = 'Content incomplete — telemetry does not complete conversation history';
const MISSING = 'Session correlation unavailable — reliable identity missing';
const DROPPED = 'Content incomplete — some records were dropped by Xaibo\'s limits';
/** Generic producers never correlate (O3); Claude/Codex from stored log records only, no fact without one (diff review M1). */
const facts = (t: NonNullable<IntegrationDetail['telemetry']>, generic: boolean) => {
  const x = t.data ?? null;
  const corr = generic || x?.correlation === 'missing' ? [MISSING] : x?.correlation === 'native' ? ['Session correlation: native session id'] : [];
  // XAIBO-PROD-741 (GB-1 a2): records Xaibo's limits dropped (caps, the day budget) are said, never silently lost
  return [x ? `Activity received: ${formatTime(x.firstAt)}–${formatTime(x.lastAt)}` : 'No activity received yet', ...corr, CONTENT, ...((x?.dropped ?? 0) > 0 ? [DROPPED] : [])];
};
const receiverText = (rx: NonNullable<IntegrationDetail['telemetry']>['receiver']) =>
  `Local receiver: ${rx.state === 'listening' ? 'Listening' : rx.state === 'off' ? 'Off' : 'Unavailable'}${rx.port !== null ? ` · Port: ${rx.port}` : ''}`;
export function telemetryRows(d: IntegrationDetail): TelemetryRow[] {
  const a = d.row.key.agent;
  if (a === 'gemini') return [{ source: 'Gemini Telemetry', state: 'Unavailable', coverage: 'Gemini qualification deferred', details: '', action: null }];
  if (a === 'agy') return [{ source: 'agy Telemetry', state: 'Unavailable', coverage: 'No verified telemetry contract', details: '', action: null }];
  const t = d.telemetry, name = TEL_NAME[a];
  if (!t || d.row.key.profileId === null) return [];
  if (!name) { // a generic producer profile: set up by operator registration (docs/integrations/otlp-generic-v1.md)
    const g = (state: string, more: string[]): TelemetryRow => ({ source: 'Generic Telemetry', state, coverage: 'Content incomplete', details: [receiverText(t.receiver), 'Contract: generic OTLP v1', ...more].join(' · '), action: null });
    if (t.entry) return [g(t.data ? 'Activity received' : ENTRY_TEXT.configured, facts(t, true))];
    return [t.offer.state === 'unknown' ? g('Unknown', []) : g('Off', ['Set up: operator registration'])]; // diff review M2: unknown is not Off
  }
  const coverage = a === 'codex' ? 'IDE unavailable' : 'Local usage and timing';
  let details = receiverText(t.receiver);
  const row = (state: string, action: TelemetryRow['action'] = null, cov = coverage): TelemetryRow => ({ source: `${name} Telemetry`, state, coverage: cov, details, action });
  if (t.entry) {
    if (t.entry.state === 'port-changed') details += ' · To update: Preview removal, then Preview again';
    const on = t.entry.state === 'configured';
    if (on) details = [details, ...facts(t, false)].join(' · ');
    return [row(on && t.data ? 'Activity received' : ENTRY_TEXT[t.entry.state], { kind: 'removal', label: `Preview removal of ${name} telemetry`, existing: false })];
  }
  const o = t.offer;
  if (o.state === 'absent') return [row('Off', { kind: 'preview', label: `Preview ${name} telemetry`, existing: false })];
  if (o.state === 'existing') return [o.layout === 'supported' ? row('Off', { kind: 'preview', label: `Preview ${name} telemetry`, existing: true }) : row('Off', null, 'Cannot safely edit this configuration')];
  return [row(OFFER_TEXT[o.state] ?? 'Unknown')];
}

/** V1C-T09b (XAIBO-PROD-763; design §6.17.1, plan V1C-T09 record G section 3): the Xaibo MCP row, one per profile row with a view. On only
 *  with a verified registration and a non-empty valid grant; every other recorded state is Needs attention with one reason and Preview
 *  removal; an unverified agent or profile class is unavailable with its reason in Details. No id or path reaches the row. */
const MCP_ATTENTION: Record<string, string> = { pending: 'Setup interrupted', drift: 'Configuration changed — review', unknown: "Couldn't read configuration" };
const MCP_UNAVAILABLE = 'Not verified: Gemini CLI'; // V1C-J-R: agy 1.5.6 (XAIBO-PROD-769) and Claude 2.1.340 on disposable profiles (XAIBO-PROD-774) are verified
const MCP_COVER: Record<string, string> = { claude: 'Not verified for this Claude', agy: 'Not verified for this profile' };
const MCP_AGENT: Record<string, string> = { claude: 'Claude: MCP registration is not verified for this Claude installation', gemini: 'Gemini CLI: MCP registration not verified', agy: 'agy: MCP registration is verified for the default agy profile only' };
/** V1C-J-R (record L r2.1 Q-L2, J-Q Q-P1): the verified fact only; Xaibo never writes agy's or Claude's permission rules. Claude (XAIBO-PROD-775,
 *  D-C-12 condition 2): removal runs Claude's own plugin commands, which leave residue Xaibo does not delete. */
const MCP_RESIDUE: Record<string, string> = { claude: "Removal uses Claude's plugin commands, which may leave empty plugin entries, the plugin cache and backups" };
const MCP_NOTE: Record<string, string> = { agy: "agy's own permission check also applies: headless runs deny Xaibo tools unless you allow them in agy",
  claude: `Claude's own permission check also applies: headless runs deny Xaibo tools unless you allow them in Claude · ${MCP_RESIDUE['claude']}` };
export function mcpRows(d: IntegrationDetail, requests: readonly McpControlEntry[] = []): TelemetryRow[] {
  const v = d.mcp;
  if (!v || d.row.key.profileId === null) return [];
  const row = (state: string, coverage: string, action: TelemetryRow['action'] = null, details = '', revoke?: number, removable = false): TelemetryRow =>
    ({ source: 'Xaibo MCP', state, coverage, details, action, ...(revoke === undefined ? {} : { revoke }), ...(removable ? { removal: true as const } : {}) });
  const edit = { kind: 'edit' as const, label: 'Edit Xaibo MCP access', existing: false, target: 'mcp' as const };
  const removal = { kind: 'removal' as const, label: 'Preview removal of Xaibo MCP', existing: false, target: 'mcp' as const };
  const o = v.offer.state;
  // V1C-J-R Claude (XAIBO-PROD-775; Q-M3, design §6.17): a real Claude profile while MCP_PLUGIN_REAL is false (P6-T12 item 2 (a) negative)
  if (o === 'pending-qualification') return [row('Unavailable', 'Not verified for real profiles', null, "Claude registration unavailable — Claude's plugin commands read this profile's sign-in credentials")];
  if (o === 'not-verified') return [row('Unavailable', MCP_COVER[d.row.key.agent] ?? MCP_UNAVAILABLE, null, MCP_AGENT[d.row.key.agent] ?? 'MCP registration not verified for this agent')];
  if (v.entry) {
    const e = v.entry, g = v.grant;
    const live = g !== null && typeof g === 'object' ? g.revision : undefined; // code review T09b 1: a readable grant stays revocable in every state
    const residue = MCP_RESIDUE[d.row.key.agent] ?? ''; // V1C-J-R Claude Codex review 1 (D-C-12 condition 2): every recorded-entry state
    if (e.state !== 'configured') return [row('Needs attention', MCP_ATTENTION[e.state]!, removal, residue, live)];
    if (g === 'missing') return [row('Needs attention', 'Access removed; configuration needs review', removal, residue)];
    if (g === 'unknown' || g === null) return [row('Needs attention', "Couldn't read grants", removal, residue)];
    if (!g.sessions && g.usage === 0) return [row('Needs attention', 'Access not set', edit, residue, g.revision, true)];
    const scope = [g.sessions ? `${g.sessions.projects} ${g.sessions.projects === 1 ? 'project' : 'projects'}` : null, g.usage ? `${g.usage} usage ${g.usage === 1 ? 'scope' : 'scopes'}` : null].filter(Boolean).join(' · ');
    // V1C-T09c (D-C-05 Q4): open interrupt requests from this registration (the requester's row); Review opens the oldest, request id only
    const open = requests.filter((r) => (r.state === 'pending' || r.state === 'confirming') && r.from.agent === d.row.key.agent && r.from.profile === d.row.key.profileId);
    // security review T09c 3: a pending request first (one being confirmed answers busy); otherwise list (arrival) order
    const next = open.find((r) => r.state === 'pending') ?? open[0];
    if (next) return [row('Interrupt requested', `${open.length} ${open.length === 1 ? 'request' : 'requests'} waiting for review`, { kind: 'review', label: 'Review interrupt request', existing: false, target: 'mcp', req: next.req }, `Reads: ${scope} · Until revoked${residue ? ` · ${residue}` : ''}`, g.revision, true)];
    const note = MCP_NOTE[d.row.key.agent];
    return [row(g.control ? 'On · Interrupts on' : 'On', 'Read selected history.', edit, `Reads: ${scope} · Until revoked${note ? ` · ${note}` : ''}`, g.revision, true)];
  }
  if (o === 'unverified') return [row('Unavailable', 'Not verified for this version')];
  if (o === 'conflict') return [row('Needs attention', 'A Xaibo MCP entry without its record')];
  if (o === 'layout') return [row('Needs attention', 'Cannot safely edit this configuration')];
  if (o !== 'absent') return [row('Needs attention', "Couldn't read configuration")];
  if (!v.estimates) return [row('Needs attention', 'Token overhead unavailable — tool definitions unavailable')];
  return [row('Off', 'Read selected history.', { kind: 'preview', label: 'Preview Xaibo MCP', existing: false, target: 'mcp' }, MCP_NOTE[d.row.key.agent] ?? '')];
}

/** XAIBO-PROD-739 (V1B-T06c2; design §6.16.4; T06c2 design review 6): a Codex profile's notify row in Optional sources. With an entry:
 *  configured (Activity received after a notify) and Preview removal, whatever the offer (a Codex upgrade makes it unverified); Off offers
 *  Preview; a pending entry, a conflict, an unverified version and an unknown state say why, with no action. */
export function notifyRows(d: IntegrationDetail): TelemetryRow[] {
  const n = d.notify;
  if (d.row.key.agent !== 'codex' || d.row.key.profileId === null || !n) return [];
  const row = (state: string, coverage: string, action: TelemetryRow['action'] = null): TelemetryRow => ({ source: 'Codex notify', state, coverage, details: '', action });
  const preview = (existing: boolean) => ({ kind: 'preview' as const, label: 'Preview Codex notify', existing, target: 'notify' as const });
  if (n.entry) {
    return [row(n.data ? 'Activity received' : 'Configured · waiting for first data', n.entry.original ? 'Existing notifier preserved' : 'Optional activity capture',
      { kind: 'removal', label: 'Preview removal of Codex notify', existing: false, target: 'notify' })];
  }
  const o = n.offer;
  if (o.state === 'absent') return [row('Off', 'Optional activity capture', preview(false))];
  if (o.state === 'existing') return [o.layout === 'supported' ? row('Off', 'Existing notifier preserved', preview(true)) : row('Off', 'Cannot safely edit this configuration')];
  if (o.state === 'connected') return [row('Needs review', 'An earlier change needs recovery')];
  if (o.state === 'conflict') return [row('Needs review', 'A Xaibo notify value without its record')];
  return [row(o.state === 'unverified' ? 'Not verified for this version' : 'Unknown', 'Optional activity capture')];
}
