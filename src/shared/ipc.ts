// Versioned IPC messages (P1-T06, §7.1) with hand-written validation: every receiver parses what arrives and drops
// (and counts) anything malformed, of an unknown version or of an unknown type. Parsers return fresh objects holding
// only the known fields. Main <-> service over the parent port; main -> renderer health; renderer <-> service over the
// brokered port (P1-T12).
import { parseReport, type ReportEvent } from './report/schema.ts';
export const IPC_VERSION = 1;

export type ReadOnlyReason = 'migration-failed' | 'insufficient-space' | 'newer-schema';
export const READ_ONLY_BANNER: Record<ReadOnlyReason, string> = {
  'migration-failed': 'Database migration failed: read-only',
  'insufficient-space': 'Not enough disk space to migrate the database: read-only',
  'newer-schema': 'Database is from a newer Xaibo version: read-only',
};

/** main -> service; setPath carries a file the user picked in the native dialog (validated again by the service);
 *  reloadPrices re-reads the private price override (P2-T09; sent by Settings in P6-T11). */
export type ServiceCommand = { v: 1; type: 'quit' | 'wake' | 'port' | 'reloadPrices' } | { v: 1; type: 'setPath'; agent: string; path: string }
  /** P3-T12: the machine is about to sleep; `at` is main's clock at the power event (ms since epoch). */
  | { v: 1; type: 'suspend'; at: number }
  /** XAIBO-PROD-595: a catalog entry file the user picked in the native dialog (read and validated by the service). */
  | { v: 1; type: 'importCatalog'; path: string }
  /** XAIBO-PROD-597 (P6-T08a slice B): main's grant offer request and its confirmation (main only; correlated by id). */
  | { v: 1; type: 'grantOffer'; id: number; request: GrantRequest }
  | { v: 1; type: 'grantConfirm'; id: number; request: GrantRequest; binding: string }
  /** XAIBO-PROD-600 (P6-T12 slice 2): main's offer request and confirmation of a real-class apply (main only; correlated by id). */
  | { v: 1; type: 'applyOffer'; id: number; ask: ApplyAsk }
  | { v: 1; type: 'applyConfirm'; id: number; ask: ApplyAsk; binding: string }
  /** XAIBO-PROD-621 (P7-T04): main's launch flow asks for the launch info (main only; correlated by id). */
  | { v: 1; type: 'launchInfo'; id: number }
  /** XAIBO-PROD-622 (P7-T04, EC-85): main registers a provisional launch row (started, or failed with its reason). */
  | { v: 1; type: 'provisional'; row: ProvisionalRow }
  /** G7-3: main removes a row it registered for a launch that was then refused before Terminal opened. */
  | { v: 1; type: 'removeProvisional'; key: string; /** GA-3 d4: main proved nothing spawned (settles the durable launch record) */ spawned?: false }
  /** XAIBO-PROD-626 (P7-T05): main asks for one stored session's resume target (main only; correlated by id). */
  | { v: 1; type: 'resumeTarget'; id: number; session: number }
  /** XAIBO-PROD-704 (V1A-T11): a terminal report for the session main bound a PTY to (state null: cleared); main only. */
  | { v: 1; type: 'terminalStatus'; agent: string; profile: string; sid: string; gen: number; seq: number; state: TermFacet['state'] | null; kind: TermFacet['kind']; at: number }
  /** XAIBO-PROD-647 (V1M-T15b): one mission port call on the parent channel (main only; never a renderer port); correlated by id. */
  | { v: 1; type: 'mission'; id: number; op: MissionOp; args: unknown[] }
  /** XAIBO-PROD-647: main's admission result (probed in main), used by the service's authority checks. */
  | { v: 1; type: 'missionAdmission'; admission: MissionAdmission }
  /** XAIBO-PROD-701 (V1A-T06, review H1, M5): report-v1 events of one Agent protocol channel main owns, under main's generation
   *  (parent channel only, never a port); at most ACP_EVENTS_MAX events and ACP_COMMAND_MAX serialized characters. */
  | { v: 1; type: 'acp'; agent: string; profile: string; session: string; generation: string; history: boolean; events: ReportEvent[] }
  /** XAIBO-PROD-701: the channel of that generation ended (End: lost false) or was lost (exit, protocol error). */
  | { v: 1; type: 'acpEnd'; generation: string; lost: boolean }
  /** XAIBO V1A-T05 (T04 contract; design .handoff/v1a-t05-design.md "IPC contracts", review M4): normalized evidence of main's Codex
   *  app-server channel for its bound thread under main's generation (ids and states only; parent channel only), and that channel's
   *  control fact (live: bound; false: lost). seq orders one generation's evidence. */
  | { v: 1; type: 'owned'; agent: 'codex'; profile: string; session: string; gen: string; seq: number; ts: number; evs: OwnedEv[] }
  | { v: 1; type: 'control'; agent: 'codex'; profile: string; session: string; gen: string; live: boolean; /** live false only (review L-4): false = released (End), absent or true = lost */ lost?: boolean }
  /** XAIBO-PROD-702 (V1A-T09): one interactive worktree ask from main's worktree flow (parent channel only); ask.id is main's command id. */
  | { v: 1; type: 'worktree'; id: number; ask: { id: string; op: string } & Record<string, unknown> }
  /** V1B-T12a (XAIBO-PROD-720, review r1 #1): the renderer's paint-stage summary of one 5 s window, checked and forwarded by main. */
  | { v: 1; type: 'paintStats'; n: number; sumMs: number; maxMs: number }
  /** V1C-T08a (record F r4 sections 3-4): main's MCP control calls (parent channel only; offer/confirm correlated by id). */
  | { v: 1; type: 'mcpControlOffer'; id: number; req: string }
  | { v: 1; type: 'mcpControlConfirm'; id: number; req: string; gen: string; target: string }
  | { v: 1; type: 'mcpControlDone'; req: string; outcome: McpControlResult };
/** service -> main; notify (P3-T11, EC-59) carries only the agent display name, the approved project label (null until
 *  one exists, FR-10) and the wait state. */
export type NotifyState = 'waiting-for-permission' | 'needs-input';
/** P4-T10c2 (PRD §7.4): content-free service metrics, numbers only. `*Ms` peaks cover the interval since the previous
 *  report; deltaResyncs counts since service start; diskFull is 0 or 1; V1B-T12a: metricsPaused (0/1; XAIBO-PROD-721: 2 = paused, disk full) is the local metrics
 *  store's own paused flag, separate from the SQLite diskFull. */
export const SERVICE_METRICS = ['writerQueueAgeMs', 'parseLagMs', 'walBytes', 'watchHandles', 'statusSessions', 'deltaResyncs', 'diskFull', 'metricsPaused'] as const;
export type ServiceMetrics = Record<(typeof SERVICE_METRICS)[number], number>;
export type ServiceEvent =
  | { v: 1; type: 'ready'; readOnly: ReadOnlyReason | null }
  | { v: 1; type: 'notify'; agent: string; label: string | null; state: NotifyState }
  | { v: 1; type: 'metrics'; metrics: ServiceMetrics }
  /** XAIBO-PROD-597: the reply to main's grantOffer or grantConfirm (never sent to a renderer port). */
  | { v: 1; type: 'grant'; id: number; result: GrantOfferResult | GrantConfirmResult }
  /** XAIBO-PROD-600: the reply to main's applyOffer or applyConfirm (never sent to a renderer port). */
  | { v: 1; type: 'apply'; id: number; result: ApplyOfferResult | ApplyConfirmResult }
  /** XAIBO-PROD-621: the reply to main's launchInfo (never sent to a renderer port). */
  | { v: 1; type: 'launchInfo'; id: number; agents: LaunchAgentInfo[] }
  /** XAIBO-PROD-626: the reply to main's resumeTarget; null when the session is not stored (never sent to a renderer port). */
  | { v: 1; type: 'resumeTarget'; id: number; target: ResumeTarget | null }
  /** G7-3: the service registered (or updated) main's provisional row; main opens Terminal only after this. */
  | { v: 1; type: 'provisionalAck'; key: string }
  /** XAIBO-PROD-699 (V1A-T07): evidence bound provisional rows to sessions (main makes their embedded terminals Controlled here). */
  | { v: 1; type: 'provisionalBound'; bound: { key: string; session: number }[] }
  /** XAIBO-PROD-701 (V1A-T06): the service bound (ok) or refused a new Agent protocol generation (never sent to a renderer port). */
  | { v: 1; type: 'acpAck'; generation: string; ok: boolean }
  /** XAIBO-PROD-647: the reply to one mission call (never sent to a renderer port). */
  | { v: 1; type: 'mission'; id: number; ok: true; value: unknown } | { v: 1; type: 'mission'; id: number; ok: false; code: string }
  /** XAIBO-PROD-702: the reply to one worktree ask (never sent to a renderer port). */
  | { v: 1; type: 'worktree'; id: number; result: unknown }
  /** V1C-T08a (record F r4 section 3): an admitted MCP interrupt request (ids only), its service-side expiry, and the reply to main's
   *  offer or confirm (never sent to a renderer port). */
  | { v: 1; type: 'mcpControl'; req: string; agent: string; profile: string; session: string; gen: string; channel: McpControlChannel; /** V1C-T08c: the requesting registration's client and the stored session title (recorded text; null: none) */ from: AgentPair; title: string | null }
  | { v: 1; type: 'mcpControlGone'; req: string }
  | { v: 1; type: 'mcpControlReply'; id: number; result: { status: 'offer'; offer: McpControlOffer } | { status: 'go' } | { status: 'refused' } };

/** V1C-T08a (record F r4 section 3): main's results for a request, one union: before the commit not-controlled | no-turn | expired |
 *  cancelled | busy; after it requested | expired | failed | unavailable (V1C-T08b: some frames went out, the interrupt did not). The store ignores a result its state does not accept. */
const MCP_CONTROL_RESULTS = ['not-controlled', 'no-turn', 'expired', 'cancelled', 'busy', 'requested', 'failed', 'unavailable'] as const;
export type McpControlResult = (typeof MCP_CONTROL_RESULTS)[number];
const MCP_CHANNELS = ['app-server', 'acp'] as const;
export type McpControlChannel = (typeof MCP_CHANNELS)[number];
/** The authoritative facts main shows in the confirmation (title: the stored title, recorded text). */
export interface McpControlOffer {
  req: string; title: string | null; agent: string; profile: string; session: string; gen: string; channel: McpControlChannel;
  registration: { id: string; agent: string; profile: string; label: string };
}
export const MCP_TITLE_MAX = 8192;
type ControlFacts = { req: string; agent: string; profile: string; session: string; channel: McpControlChannel; title: string | null };
/** The facts a control offer, entry and event all carry; each parser keeps its own exact keys and checks its other fields itself. */
const controlFacts = (x: Msg): x is Msg & ControlFacts => uuid(x.req) && boundedId(x.agent) && boundedId(x.profile) && boundedId(x.session)
  && oneOf(MCP_CHANNELS, x.channel) && (x.title === null || text(x.title, MCP_TITLE_MAX));
function parseMcpControlOffer(o: unknown): McpControlOffer | null {
  if (!exactKeys(o, ['req', 'title', 'agent', 'profile', 'session', 'gen', 'channel', 'registration'])) return null;
  const r = o.registration;
  const ok = controlFacts(o) && boundedId(o.gen) && exactKeys(r, ['id', 'agent', 'profile', 'label']) && uuid(r.id) && boundedId(r.agent) && boundedId(r.profile) && boundedId(r.label);
  if (!ok) return null;
  const g = r as { id: string; agent: string; profile: string; label: string };
  return { req: o.req as string, title: o.title as string | null, agent: o.agent as string, profile: o.profile as string, session: o.session as string, gen: o.gen as string,
    channel: o.channel as McpControlChannel, registration: { id: g.id, agent: g.agent, profile: g.profile, label: g.label } };
}
/** An agent/profile pair (an MCP registration's client, a readable profile). */
export type AgentPair = { agent: string; profile: string };
const pairOf = (x: unknown): AgentPair | null =>
  (exactKeys(x, ['agent', 'profile']) && boundedId(x.agent) && boundedId(x.profile) ? { agent: x.agent, profile: x.profile } : null);
/** V1C-T08c (record F r4 section 5): main's MCP interrupt entries for the renderer (ids and state only) and the renderer's asks. */
export const MCP_CONTROL_STATES = ['pending', 'confirming', 'requested', 'unavailable', 'stopped', 'ended', 'cancelled', 'expired', 'failed'] as const;
export type McpControlState = (typeof MCP_CONTROL_STATES)[number];
/** Settled states: reconciled, so main may drop them (KEPT) and the renderer may dismiss them. */
export const MCP_SETTLED: ReadonlySet<McpControlState> = new Set<McpControlState>(['stopped', 'ended', 'cancelled', 'expired', 'failed']);
export interface McpControlEntry { req: string; agent: string; profile: string; session: string; channel: McpControlChannel; state: McpControlState; from: AgentPair; title: string | null }
export type McpControlAsk = { op: 'list' } | { op: 'review' | 'dismiss'; req: string };
const MCP_ENTRIES_MAX = 128; // main keeps at most 32 pending + 8 settled + one unresolved per controlled session (bounded by the live channel caps)
export function parseMcpControlEntries(x: unknown): McpControlEntry[] | null {
  if (!Array.isArray(x) || x.length > MCP_ENTRIES_MAX) return null;
  const out: McpControlEntry[] = [];
  for (const e of x) {
    const from = isObj(e) ? pairOf(e.from) : null;
    if (!exactKeys(e, ['req', 'agent', 'profile', 'session', 'channel', 'state', 'from', 'title']) || !controlFacts(e) || !oneOf(MCP_CONTROL_STATES, e.state) || !from) return null;
    out.push({ req: e.req, agent: e.agent, profile: e.profile, session: e.session, channel: e.channel, state: e.state, from, title: e.title });
  }
  return out;
}
export function parseMcpControlAsk(x: unknown): McpControlAsk | null {
  if (exactKeys(x, ['op']) && x.op === 'list') return { op: 'list' };
  return exactKeys(x, ['op', 'req']) && (x.op === 'review' || x.op === 'dismiss') && uuid(x.req) ? { op: x.op, req: x.req } : null;
}
function parseMcpControlCommand(m: Msg): ServiceCommand | null {
  if (m.type === 'mcpControlOffer') return exactKeys(m, ['v', 'type', 'id', 'req']) && count(m.id) && uuid(m.req) ? { v: 1, type: 'mcpControlOffer', id: m.id, req: m.req } : null;
  if (m.type === 'mcpControlConfirm') {
    return exactKeys(m, ['v', 'type', 'id', 'req', 'gen', 'target']) && count(m.id) && uuid(m.req) && boundedId(m.gen) && boundedId(m.target)
      ? { v: 1, type: 'mcpControlConfirm', id: m.id, req: m.req, gen: m.gen, target: m.target } : null;
  }
  return exactKeys(m, ['v', 'type', 'req', 'outcome']) && uuid(m.req) && oneOf(MCP_CONTROL_RESULTS, m.outcome) ? { v: 1, type: 'mcpControlDone', req: m.req, outcome: m.outcome } : null;
}
function parseMcpControlEvent(m: Msg): ServiceEvent | null {
  if (m.type === 'mcpControl') {
    const from = pairOf(m.from);
    return exactKeys(m, ['v', 'type', 'req', 'agent', 'profile', 'session', 'gen', 'channel', 'from', 'title']) && controlFacts(m) && boundedId(m.gen) && from
      ? { v: 1, type: 'mcpControl', req: m.req, agent: m.agent, profile: m.profile, session: m.session, gen: m.gen, channel: m.channel, from, title: m.title } : null;
  }
  if (m.type === 'mcpControlGone') return exactKeys(m, ['v', 'type', 'req']) && uuid(m.req) ? { v: 1, type: 'mcpControlGone', req: m.req } : null;
  if (!exactKeys(m, ['v', 'type', 'id', 'result']) || !count(m.id) || !isObj(m.result)) return null;
  const r = m.result;
  if (r.status === 'go' || r.status === 'refused') return exactKeys(r, ['status']) ? { v: 1, type: 'mcpControlReply', id: m.id, result: { status: r.status } } : null;
  const offer = r.status === 'offer' && exactKeys(r, ['status', 'offer']) ? parseMcpControlOffer(r.offer) : null;
  return offer ? { v: 1, type: 'mcpControlReply', id: m.id, result: { status: 'offer', offer } } : null;
}

/** XAIBO-PROD-647 (V1M-T15b; design v2 B, review L9): exactly the mission port operations main may call. The parent channel is the
 *  authentication: only main holds process.parentPort, and no renderer request type exists for these. */
export const MISSION_OPS = ['authorize', 'cheapCheck', 'attempt', 'bindAttempt', 'launched', 'unrecordedSpawn', 'unrecordedReviewSpawn', 'abandonAttempt', 'endAttempt', 'recordFinding',
  'recordReviewIntent', 'transitionReview', 'completeReview', 'decideRound', 'reviewFamily', 'recordCandidateReviewIntent', 'transitionCandidateReview', 'recordCandidateReview',
  'runState', 'endReview', 'loseAuthority', 'recordAuthorityLost', 'reconcileLaunches', 'requestStop', 'resume', 'runningRuns', 'openRuns', 'reconcileWorktrees',
  // XAIBO-PROD-648 (V1M-T15c): approval, resume offer, bounded reads and Settings -> Autonomy; main builds every one from parsed ids
  'approvalOffer', 'approveRun', 'resumeOffer', 'missionList', 'missionView', 'missionTasks', 'missionAudit', 'missionArtifact', 'autonomy', 'setAutonomy',
  // XAIBO-PROD-649 (V1M-T15d): intake/draft operations
  'intakeOpen', 'intakeReview', 'intakeQuestions', 'intakeText', 'intakeAnswer', 'intakeDefault', 'intakeApprove', 'intakeClose',
  // XAIBO-PROD-652 (V1M-T15g): the run loop (main -> service on the parent channel; never in parseMissionAsk)
  'startRun', 'checkPlan', 'nextAttempt', 'taskLaunched', 'verifyInputs', 'recordCheckEvidence', 'checked', 'verifyFailed',
  'reviewInputs', 'readBase', 'reviewed', // XAIBO-PROD-653 (V1M-T15h)
  'integrate', 'candidatePrepare', 'candidateRecord', 'candidateReviewInputs', 'candidateReadBase', 'candidateReviewed', 'integrationPrepare', 'finishRun', // XAIBO-PROD-655 (V1M-T15j)
  // XAIBO-PROD-651 (V1M-T15f): a run's effective checks, for the lines main shows the owner to install
  'missionChecks'] as const;
export type MissionOp = (typeof MISSION_OPS)[number];

/** XAIBO-PROD-648 (V1M-T15c; design v2 F): what the renderer may ask main for. Run ids only: no digest, facts, path, command or verdict
 *  ever comes from the renderer; numbers are bounded safe integers; a settings policy is plain JSON (parsePolicy in the service decides). */
export type MissionAsk = { op: 'list'; cursor: number | null; limit: number } | { op: 'view'; runId: string } | { op: 'tasks'; runId: string; cursor: number; limit: number }
  | { op: 'audit'; runId: string; after: number | null; limit: number } | { op: 'artifact'; runId: string; name: 'prd' | 'plan' | 'tasks'; offset: number }
  // XAIBO-PROD-657 (V1M-T16b): approvalPreview is read only (main's offer summary for the approval sheet; never a grant)
  | { op: 'approve' | 'resume' | 'stop' | 'approvalPreview'; runId: string } | { op: 'autonomy' } | { op: 'setAutonomy'; policy: unknown }
  // XAIBO-PROD-649 (V1M-T15d): a slug only for open (main picks the folder natively); intake ids are the service's uuids; no digest
  | { op: 'intakeOpen'; slug: string } | { op: 'intakeReview' | 'intakeApprove' | 'intakeClose'; intakeId: string } | { op: 'intakeQuestions'; intakeId: string; cursor: number }
  | { op: 'intakeText'; intakeId: string; name: 'prd' | 'plan' | 'tasks'; offset: number } | { op: 'intakeAnswer'; intakeId: string; questionId: string; text: string }
  | { op: 'intakeDefault'; intakeId: string; questionId: string }
  // XAIBO-PROD-650 (V1M-T15e): provisioning status, the owner-confirmed baseline and a recheck; no arguments
  | { op: 'missionSetup' | 'missionSetupBaseline' | 'missionSetupRecheck' | 'missionContainment' }
  // XAIBO-PROD-651 (V1M-T15f): the check lines a run still needs (a run id only; main computes the lines and the install command)
  | { op: 'missionChecks'; runId: string };
export type MissionReply = { status: 'ok'; value: unknown } | { status: 'refused'; code: string } | { status: 'locked'; locks: string[] } | { status: 'cancelled' }
  | { status: 'approved' } | { status: 'resumed' } | { status: 'unknown' } | { status: 'invalid'; problems: { code: string; at?: string }[] };
const RUN_ID = /^[\x21-\x7e]{1,128}$/;
export function parseMissionAsk(x: unknown): MissionAsk | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x) || Object.getPrototypeOf(x) !== Object.prototype) return null;
  const m = x as Record<string, unknown>;
  const keys = (...k: string[]) => Object.keys(m).length === k.length + 1 && k.every((n) => Object.hasOwn(m, n)) && Object.hasOwn(m, 'op');
  const id = typeof m.runId === 'string' && RUN_ID.test(m.runId);
  const n = (v: unknown, min: number, max: number) => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
  switch (m.op) {
    case 'list': return keys('cursor', 'limit') && (m.cursor === null || n(m.cursor, 0, Number.MAX_SAFE_INTEGER)) && n(m.limit, 1, 50) ? { op: 'list', cursor: m.cursor as number | null, limit: m.limit as number } : null;
    case 'view': case 'approve': case 'resume': case 'stop': case 'missionChecks': case 'approvalPreview': return keys('runId') && id ? { op: m.op, runId: m.runId as string } : null;
    case 'tasks': return keys('runId', 'cursor', 'limit') && id && n(m.cursor, 0, 4096) && n(m.limit, 1, 50) ? { op: 'tasks', runId: m.runId as string, cursor: m.cursor as number, limit: m.limit as number } : null;
    case 'audit': return keys('runId', 'after', 'limit') && id && (m.after === null || n(m.after, 0, Number.MAX_SAFE_INTEGER)) && n(m.limit, 1, 50) ? { op: 'audit', runId: m.runId as string, after: m.after as number | null, limit: m.limit as number } : null;
    case 'artifact': return keys('runId', 'name', 'offset') && id && (m.name === 'prd' || m.name === 'plan' || m.name === 'tasks') && n(m.offset, 0, 1 << 20) ? { op: 'artifact', runId: m.runId as string, name: m.name, offset: m.offset as number } : null;
    case 'autonomy': return keys() ? { op: 'autonomy' } : null;
    case 'missionSetup': case 'missionSetupBaseline': case 'missionSetupRecheck': case 'missionContainment': return keys() ? { op: m.op } : null; // XAIBO-PROD-654: the evidence run
    case 'intakeOpen': return keys('slug') && typeof m.slug === 'string' && /^[a-z0-9][a-z0-9-]{0,57}$/.test(m.slug) ? { op: 'intakeOpen', slug: m.slug } : null;
    case 'intakeReview': case 'intakeApprove': case 'intakeClose': return keys('intakeId') && uuid(m.intakeId) ? { op: m.op, intakeId: m.intakeId as string } : null;
    case 'intakeQuestions': return keys('intakeId', 'cursor') && uuid(m.intakeId) && n(m.cursor, 0, 1000) ? { op: 'intakeQuestions', intakeId: m.intakeId as string, cursor: m.cursor as number } : null;
    case 'intakeText': return keys('intakeId', 'name', 'offset') && uuid(m.intakeId) && (m.name === 'prd' || m.name === 'plan' || m.name === 'tasks') && n(m.offset, 0, 1 << 20) ? { op: 'intakeText', intakeId: m.intakeId as string, name: m.name, offset: m.offset as number } : null;
    case 'intakeAnswer': return keys('intakeId', 'questionId', 'text') && uuid(m.intakeId) && typeof m.questionId === 'string' && RUN_ID.test(m.questionId) && typeof m.text === 'string' && m.text.length >= 1 && m.text.length <= 2000
      ? { op: 'intakeAnswer', intakeId: m.intakeId as string, questionId: m.questionId, text: m.text } : null;
    case 'intakeDefault': return keys('intakeId', 'questionId') && uuid(m.intakeId) && typeof m.questionId === 'string' && RUN_ID.test(m.questionId) ? { op: 'intakeDefault', intakeId: m.intakeId as string, questionId: m.questionId } : null;
    case 'setAutonomy': return keys('policy') && typeof m.policy === 'object' && m.policy !== null && missionJson(m.policy, 16 * 1024) ? { op: 'setAutonomy', policy: m.policy } : null;
    default: return null;
  }
}
export interface MissionAdmission { authorSlots: number; reviewerPrincipal: boolean; checkPrincipal: boolean; verified: string[] }
export const MISSION_ARGS_MAX = 64 * 1024;
export const MISSION_VALUE_MAX = 256 * 1024;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
/** Plain JSON only (no prototype keys anywhere, bounded depth), within max serialized characters. */
export function missionJson(x: unknown, max: number): boolean {
  const walk = (v: unknown, depth: number): boolean => {
    if (depth > 32) return false;
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if (Array.isArray(v)) return v.every((e) => walk(e, depth + 1));
    if (typeof v !== 'object' || Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) return false;
    return Object.keys(v).every((k) => !BAD_KEYS.has(k) && walk((v as Record<string, unknown>)[k], depth + 1));
  };
  if (!walk(x, 0)) return false;
  try { return JSON.stringify(x).length <= max; } catch { return false; }
}
const parseAdmission = (x: unknown): MissionAdmission | null => {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const a = x as Record<string, unknown>;
  if (Object.keys(a).sort().join() !== 'authorSlots,checkPrincipal,reviewerPrincipal,verified') return null;
  if (!Number.isSafeInteger(a.authorSlots) || (a.authorSlots as number) < 0 || (a.authorSlots as number) > 8 || typeof a.reviewerPrincipal !== 'boolean' || typeof a.checkPrincipal !== 'boolean') return null;
  if (!Array.isArray(a.verified) || a.verified.length > 8 || !a.verified.every((v) => typeof v === 'string' && AGENT_ID.test(v))) return null;
  return { authorSlots: a.authorSlots as number, reviewerPrincipal: a.reviewerPrincipal, checkPrincipal: a.checkPrincipal, verified: [...a.verified as string[]] };
};
/** XAIBO-PROD-621 (P7-T04, design §6.7): one catalog agent for main's launch flow. executable: as found (absolute), null when
 *  not detected; names: the catalog's executable names; launch: the bundled template or the disabled reason. */
export interface LaunchAgentInfo {
  agent: string; name: string; version: string | null; executable: string | null; names: string[];
  launch: { args: string[]; preallocatedId: boolean } | { disabled: string };
  /** default (XAIBO-PROD-623): the agent's default profile; envKey (XAIBO-PROD-624): for a profile chosen by a login environment
   *  variable, its name (the launch passes it through from Terminal's own environment). Other profiles cannot launch. */
  profiles: { id: string; label: string; default: boolean; envKey: string | null; root?: string | null }[];
  /** XAIBO-PROD-699 (T07 review M4): the login PATH the service detected with; an embedded launch runs with it (Terminal's login
   *  shell gives the external route the same). root: an env-chosen profile's resolved directory (absolute), else null. */
  loginPath?: string | null;
}
const LAUNCH_AGENTS_MAX = 64;
function parseLaunchAgent(x: unknown): LaunchAgentInfo | null {
  if (!isObj(x) || !exactKeys(x, ['agent', 'name', 'version', 'executable', 'names', 'launch', 'profiles', 'loginPath'])) return null;
  const abs = (v: unknown): v is string | null => v === null || (text(v, 4096) && v.startsWith('/') && !v.includes('\0'));
  if (!(x.loginPath === null || (text(x.loginPath, 32 * 1024) && !x.loginPath.includes('\0')))) return null;
  const strs = (v: unknown, max: number, len = 256): v is string[] => Array.isArray(v) && v.length <= max && v.every((s) => text(s, len) && s !== '');
  const l = x.launch;
  const launch = isObj(l) && exactKeys(l, ['args', 'preallocatedId']) && Array.isArray(l.args) && l.args.length <= 8 && l.args.every((s) => text(s, 256)) && typeof l.preallocatedId === 'boolean'
    ? { args: [...(l.args as string[])], preallocatedId: l.preallocatedId }
    : isObj(l) && exactKeys(l, ['disabled']) && text(l.disabled, 256) && l.disabled !== '' ? { disabled: l.disabled } : null;
  const profiles = Array.isArray(x.profiles) && x.profiles.length <= 64 ? x.profiles.map((p) => (isObj(p) && exactKeys(p, ['id', 'label', 'default', 'envKey', 'root']) && text(p.id, 64) && p.id !== '' && text(p.label, 4096) && typeof p.default === 'boolean'
    && (p.envKey === null || (typeof p.envKey === 'string' && ENV_KEY.test(p.envKey))) && abs(p.root) ? { id: p.id, label: p.label, default: p.default, envKey: p.envKey as string | null, root: p.root } : null)) : null;
  const exeOk = x.executable === null || (text(x.executable, 4096) && x.executable.startsWith('/') && !x.executable.includes('\0'));
  return text(x.agent, 32) && AGENT_ID.test(x.agent) && text(x.name, 128) && (x.version === null || text(x.version, 64)) && exeOk && strs(x.names, 8, 128) && launch && profiles && profiles.every((p) => p !== null)
    ? { agent: x.agent, name: x.name, version: x.version as string | null, executable: x.executable as string | null, names: [...x.names], launch, profiles: profiles as LaunchAgentInfo['profiles'], loginPath: x.loginPath as string | null } : null;
}
/** XAIBO-PROD-622 (P7-T04, EC-85; design §6.7): a provisional launch row until evidence binds it. key: main's UUID; cwd: the
 *  launch directory (realpath); nativeId: the pre-allocated session id, null when the agent has none; startedAt: main's clock. */
export interface ProvisionalRow {
  key: string; agent: string; profileId: string; cwd: string; nativeId: string | null; startedAt: number;
  state: 'starting' | 'failed'; reason: string | null;
}
/** XAIBO-PROD-615: what every launched agent gets; anything else only by a granted key name (main builds the script, the
 *  renderer shows the line). */
export const BASE_ENV = ['PATH', 'HOME', 'LANG', 'TERM', 'USER', 'SHELL', 'TMPDIR'] as const;
export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** FR-20: never a headless launch, resume or fork (catalog validation, the resume target and main refuse these tokens). */
export const HEADLESS = /^(?:-p|--print|exec|--headless)$/;
const PROVISIONAL_MAX = 32;
function parseProvisionalRow(x: unknown): ProvisionalRow | null {
  if (!isObj(x) || !exactKeys(x, ['key', 'agent', 'profileId', 'cwd', 'nativeId', 'startedAt', 'state', 'reason'])) return null;
  const ok = uuid(x.key) && text(x.agent, 32) && AGENT_ID.test(x.agent) && text(x.profileId, 64) && x.profileId !== ''
    && text(x.cwd, 4096) && x.cwd.startsWith('/') && !x.cwd.includes('\0') && (x.nativeId === null || (uuid(x.nativeId))) // 622 review: a pre-allocated id is a UUID
    && Number.isFinite(x.startedAt) && (x.startedAt as number) > 0 && (x.state === 'starting' || x.state === 'failed') && (x.reason === null || (text(x.reason, 64) && x.reason !== ''));
  return ok ? { key: x.key as string, agent: x.agent as string, profileId: x.profileId as string, cwd: x.cwd as string, nativeId: x.nativeId as string | null,
    startedAt: x.startedAt as number, state: x.state as ProvisionalRow['state'], reason: x.reason as string | null } : null;
}
// XAIBO-PROD-623 (P7-T04, design §6.7): the renderer's launch asks to main (ipcMain.handle('launch'), our window only) and the
// replies. The renderer never assembles a command: the preview's command text comes from main's launch layer (P7-T02).
/** XAIBO-PROD-699 (V1A-T07, OQ-V1A-4): where a launch runs; the renderer always names one (External terminal is its default). */
/** XAIBO-PROD-708 (D-A-15 Part B): protocol = an Agent protocol channel main holds (acp.ts), offered only where main verified it. */
export type LaunchDestination = 'external' | 'embedded' | 'protocol';
export type LaunchAsk = { op: 'options' } | { op: 'preview'; agent: string; profileId: string; cwd: string; destination: LaunchDestination } | { op: 'launch'; previewId: string }
  /** XAIBO-PROD-626 (P7-T05, P7-T09): Resume, Fork and Open in VS Code for one stored session (ids only). */
  | { op: 'resumeOptions'; session: number } | { op: 'resumePreview'; session: number; mode: 'resume' | 'fork'; confirmed: boolean; destination: TerminalDestination } | { op: 'vscode'; session: number }
  /** XAIBO-PROD-708 (D-A-15 Part B, review B-M1): Agent protocol Load or Resume of a stored session, as a preview launch() takes.
   *  XAIBO-PROD-710 (D-A-16): fork (Codex app-server only); main builds every thread value from the stored target. */
  | { op: 'protocolPreview'; session: number; mode: 'load' | 'resume' | 'fork' };
const DESTINATIONS = ['external', 'embedded', 'protocol'] as const;
/** XAIBO-PROD-708 code review L1: Resume and Fork run in a terminal only (Agent protocol Load/Resume is protocolPreview). */
const TERMINAL_DESTINATIONS = ['external', 'embedded'] as const;
export type TerminalDestination = (typeof TERMINAL_DESTINATIONS)[number];
/** XAIBO-PROD-626: one stored session's resume target (service → main). Templates are whole tokens with {id}; a disabled one
 *  carries its reason; vscode null = the handoff is verified for the detected version, else why not. */
export type LiveTemplate = { args: string[] } | { disabled: string };
export interface ResumeTarget {
  agent: string; profileId: string; nativeId: string; cwd: string | null;
  resume: LiveTemplate; fork: LiveTemplate; vscode: string | null; liveness: 'live' | 'uncertain' | 'not-live';
  /** D-A-15 C-L3: an app-server resume or fork may target it (a Codex cli, exec or xaibo-appserver session; never Desktop, VS Code or a plugin). */
  appserver: boolean;
  /** XAIBO-PROD-708 (D-A-15 Part B): an Agent protocol channel of this Xaibo recorded it (the service's kv mark); never an observed one. */
  acp: boolean;
}
/** Each null = available; a string is the reason it is not. */
/** protocol (XAIBO-PROD-701): Agent protocol Load and Resume, each null when available or the reason it is not (absent: not offered);
 *  fork (XAIBO-PROD-710): Codex app-server Fork. */
export type ProtocolOptions = { load: string | null; resume: string | null; fork?: string | null };
export type ResumeOptionsReply = { status: 'ok'; resume: string | null; fork: string | null; vscode: string | null; liveness: ResumeTarget['liveness']; protocol?: ProtocolOptions } | { status: 'refused'; code: LaunchRefusal };
export type VsCodeReply = { status: 'opened' } | { status: 'failed' } | { status: 'refused'; code: LaunchRefusal };
const LIVENESS = ['live', 'uncertain', 'not-live'] as const;
function parseTemplate(x: unknown): LiveTemplate | null {
  if (isObj(x) && exactKeys(x, ['args']) && Array.isArray(x.args) && x.args.length >= 1 && x.args.length <= 8 && x.args.every((t) => text(t, 256) && t !== '')) return { args: [...(x.args as string[])] };
  return isObj(x) && exactKeys(x, ['disabled']) && text(x.disabled, 256) && x.disabled !== '' ? { disabled: x.disabled } : null;
}
function parseResumeTarget(x: unknown): ResumeTarget | null {
  if (!isObj(x) || !exactKeys(x, ['agent', 'profileId', 'nativeId', 'cwd', 'resume', 'fork', 'vscode', 'liveness', 'appserver', 'acp'])) return null;
  const resume = parseTemplate(x.resume), fork = parseTemplate(x.fork);
  return text(x.agent, 32) && AGENT_ID.test(x.agent) && text(x.profileId, 64) && x.profileId !== '' && text(x.nativeId, 128) && x.nativeId !== '' && !x.nativeId.includes('\0')
    && (x.cwd === null || (text(x.cwd, 4096) && x.cwd.startsWith('/') && !x.cwd.includes('\0'))) && resume && fork && (x.vscode === null || (text(x.vscode, 256) && x.vscode !== ''))
    && oneOf(LIVENESS, x.liveness) && typeof x.appserver === 'boolean' && typeof x.acp === 'boolean'
    ? { agent: x.agent, profileId: x.profileId, nativeId: x.nativeId, cwd: x.cwd as string | null, resume, fork, vscode: x.vscode as string | null, liveness: x.liveness, appserver: x.appserver, acp: x.acp } : null;
}
export function parseResumeOptionsReply(x: unknown): ResumeOptionsReply | null {
  if (!isObj(x)) return null;
  if (x.status === 'refused') return launchRefusal(x);
  const reason = (v: unknown): v is string | null => v === null || (text(v, 256) && v !== '');
  const p = x.protocol, withP = Object.hasOwn(x, 'protocol');
  const withF = isObj(p) && Object.hasOwn(p, 'fork'); // XAIBO-PROD-710: fork is optional, exact keys either way
  if (withP && !(isObj(p) && exactKeys(p, ['load', 'resume', ...(withF ? ['fork'] : [])]) && reason(p.load) && reason(p.resume) && (!withF || reason(p.fork)))) return null;
  return x.status === 'ok' && exactKeys(x, ['status', 'resume', 'fork', 'vscode', 'liveness', ...(withP ? ['protocol'] : [])]) && reason(x.resume) && reason(x.fork) && reason(x.vscode) && oneOf(LIVENESS, x.liveness)
    ? { status: 'ok', resume: x.resume, fork: x.fork, vscode: x.vscode, liveness: x.liveness,
      ...(withP && isObj(p) ? { protocol: { load: p.load as string | null, resume: p.resume as string | null, ...(withF ? { fork: p.fork as string | null } : {}) } } : {}) } : null;
}
export function parseVsCodeReply(x: unknown): VsCodeReply | null {
  if (!isObj(x)) return null;
  if (x.status === 'opened' || x.status === 'failed') return exactKeys(x, ['status']) ? { status: x.status } : null;
  return x.status === 'refused' ? launchRefusal(x) : null;
}
export const LAUNCH_REFUSALS = ['invalid', 'unavailable', 'busy', 'disabled', 'not-detected', 'profile', 'executable', 'interpreter', 'name', 'cwd', 'id',
  'placeholder', 'text', 'env', 'expired', 'changed', 'grant', 'concurrent', 'capacity', 'controlled', 'closed', 'embedded', 'worktree',
  'appserver', 'protocol-capacity', 'no-terminal'] as const; // XAIBO-PROD-709 (T05b review L2): Codex app-server start refusals; XAIBO-PROD-791: no external terminal (Linux)
export type LaunchRefusal = (typeof LAUNCH_REFUSALS)[number];
export interface LaunchOption {
  agent: string; name: string; version: string | null; disabled: string | null; preallocatedId: boolean;
  profiles: { id: string; label: string; disabled: string | null }[];
  /** XAIBO-PROD-701 (V1A-T06): an Agent protocol start, null when available or the reason it is not (absent: not offered). */
  protocol?: string | null;
}
export type LaunchOptionsReply = { status: 'ok'; agents: LaunchOption[] } | { status: 'refused'; code: LaunchRefusal };
export type LaunchPreviewReply = { status: 'ok'; previewId: string; command: string; cwd: string; env: string[] } | { status: 'refused'; code: LaunchRefusal };
export type LaunchReply = { status: 'started'; key: string } | { status: 'failed'; key: string; reason: 'write' | 'open' | 'spawn' } | { status: 'cancelled' } | { status: 'refused'; code: LaunchRefusal };
export function parseLaunchAsk(x: unknown): LaunchAsk | null {
  if (!isObj(x)) return null;
  if (x.op === 'options') return exactKeys(x, ['op']) ? { op: 'options' } : null;
  if (x.op === 'preview') return exactKeys(x, ['op', 'agent', 'profileId', 'cwd', 'destination']) && text(x.agent, 32) && AGENT_ID.test(x.agent) && text(x.profileId, 64) && x.profileId !== '' && absPath(x.cwd)
    && oneOf(DESTINATIONS, x.destination) ? { op: 'preview', agent: x.agent, profileId: x.profileId, cwd: x.cwd, destination: x.destination } : null;
  if (x.op === 'launch') return exactKeys(x, ['op', 'previewId']) && uuid(x.previewId) ? { op: 'launch', previewId: x.previewId } : null;
  const session = count(x.session) && (x.session as number) > 0 ? x.session as number : null;
  if (x.op === 'resumeOptions' || x.op === 'vscode') return exactKeys(x, ['op', 'session']) && session !== null ? { op: x.op, session } : null;
  if (x.op === 'resumePreview') return exactKeys(x, ['op', 'session', 'mode', 'confirmed', 'destination']) && session !== null && (x.mode === 'resume' || x.mode === 'fork') && typeof x.confirmed === 'boolean'
    && oneOf(TERMINAL_DESTINATIONS, x.destination) ? { op: 'resumePreview', session, mode: x.mode, confirmed: x.confirmed, destination: x.destination } : null;
  if (x.op === 'protocolPreview') return exactKeys(x, ['op', 'session', 'mode']) && session !== null && (x.mode === 'load' || x.mode === 'resume' || x.mode === 'fork') ? { op: 'protocolPreview', session, mode: x.mode } : null;
  return null;
}
// XAIBO-PROD-702/703 (V1A-T09/T10; design §6.15.3, §6.15.5): the renderer's worktree asks to main (ipcMain.handle('worktree'), our
// window only). Main mints every command, preview and removal id and keeps the picked parent (review L7): an ask never carries one
// of its own ids, a raw destination parent or a removal summary. Exact keys only.
export const WORKTREE_OPS = ['options', 'pickParent', 'preview', 'page', 'measure', 'create', 'list', 'removalPreview', 'remove'] as const;
export const WORKTREE_POLICIES = ['clone-or-copy', 'clone', 'copy', 'hardlink', 'symlink'] as const;
const WORKTREE_JSON_MAX = 4 << 20;
const HEX64 = /^[0-9a-f]{64}$/;
export type WorktreeAsk = { op: 'options'; cwd: string } | { op: 'pickParent' } | { op: 'list' }
  | { op: 'preview'; cwd: string; base: string; branch: string; folder: string; parentId: string | null }
  | { op: 'page'; previewId: string; list: 'checkout' | 'candidates' | 'setup'; cursor: number }
  | { op: 'measure'; previewId: string; selections: { rel: string; policy: (typeof WORKTREE_POLICIES)[number] }[] }
  | { op: 'create'; previewId: string; digest: string } | { op: 'removalPreview'; worktreeId: string } | { op: 'remove'; removalId: string; digest: string };
export function parseWorktreeAsk(x: unknown): WorktreeAsk | null {
  if (!isObj(x)) return null;
  const name = (v: unknown, max: number): v is string => text(v, max) && v !== '' && !/[\0-\x1f\x7f]/.test(v);
  switch (x.op) {
    case 'options': return exactKeys(x, ['op', 'cwd']) && absPath(x.cwd) ? { op: 'options', cwd: x.cwd } : null;
    case 'pickParent': case 'list': return exactKeys(x, ['op']) ? { op: x.op } : null;
    case 'preview': return exactKeys(x, ['op', 'cwd', 'base', 'branch', 'folder', 'parentId']) && absPath(x.cwd) && name(x.base, 255) && name(x.branch, 100) && name(x.folder, 64)
      && (x.parentId === null || uuid(x.parentId)) ? { op: 'preview', cwd: x.cwd, base: x.base, branch: x.branch, folder: x.folder, parentId: x.parentId as string | null } : null;
    case 'page': return exactKeys(x, ['op', 'previewId', 'list', 'cursor']) && uuid(x.previewId) && oneOf(['checkout', 'candidates', 'setup'] as const, x.list) && count(x.cursor)
      ? { op: 'page', previewId: x.previewId, list: x.list, cursor: x.cursor } : null;
    case 'measure': {
      const s = x.selections;
      const ok = Array.isArray(s) && s.length <= 200 && s.every((e) => isObj(e) && exactKeys(e, ['rel', 'policy']) && name(e.rel, 1024) && oneOf(WORKTREE_POLICIES, e.policy));
      return exactKeys(x, ['op', 'previewId', 'selections']) && uuid(x.previewId) && ok
        ? { op: 'measure', previewId: x.previewId, selections: (s as { rel: string; policy: (typeof WORKTREE_POLICIES)[number] }[]).map((e) => ({ rel: e.rel, policy: e.policy })) } : null;
    }
    case 'create': return exactKeys(x, ['op', 'previewId', 'digest']) && uuid(x.previewId) && typeof x.digest === 'string' && HEX64.test(x.digest) ? { op: 'create', previewId: x.previewId, digest: x.digest } : null;
    case 'removalPreview': return exactKeys(x, ['op', 'worktreeId']) && uuid(x.worktreeId) ? { op: 'removalPreview', worktreeId: x.worktreeId } : null;
    case 'remove': return exactKeys(x, ['op', 'removalId', 'digest']) && uuid(x.removalId) && typeof x.digest === 'string' && HEX64.test(x.digest) ? { op: 'remove', removalId: x.removalId, digest: x.digest } : null;
    default: return null;
  }
}
const launchRefusal = (x: Msg): { status: 'refused'; code: LaunchRefusal } | null => (exactKeys(x, ['status', 'code']) && oneOf(LAUNCH_REFUSALS, x.code) ? { status: 'refused', code: x.code } : null);
export function parseLaunchReply(x: unknown): LaunchReply | null {
  if (!isObj(x)) return null;
  if (x.status === 'started') return exactKeys(x, ['status', 'key']) && uuid(x.key) ? { status: 'started', key: x.key } : null;
  if (x.status === 'failed') return exactKeys(x, ['status', 'key', 'reason']) && uuid(x.key) && (x.reason === 'write' || x.reason === 'open' || x.reason === 'spawn') ? { status: 'failed', key: x.key, reason: x.reason } : null;
  if (x.status === 'cancelled') return exactKeys(x, ['status']) ? { status: 'cancelled' } : null;
  return x.status === 'refused' ? launchRefusal(x) : null;
}
export function parseLaunchPreviewReply(x: unknown): LaunchPreviewReply | null {
  if (!isObj(x)) return null;
  if (x.status === 'refused') return launchRefusal(x);
  return x.status === 'ok' && exactKeys(x, ['status', 'previewId', 'command', 'cwd', 'env']) && uuid(x.previewId) && text(x.command, 64 * 1024)
    && absPath(x.cwd) && Array.isArray(x.env) && x.env.length <= 64 && x.env.every((k) => typeof k === 'string' && ENV_KEY.test(k))
    ? { status: 'ok', previewId: x.previewId, command: x.command, cwd: x.cwd, env: [...(x.env as string[])] } : null;
}
export function parseLaunchOptionsReply(x: unknown): LaunchOptionsReply | null {
  if (!isObj(x)) return null;
  if (x.status === 'refused') return launchRefusal(x);
  if (x.status !== 'ok' || !exactKeys(x, ['status', 'agents']) || !Array.isArray(x.agents) || x.agents.length > LAUNCH_AGENTS_MAX) return null;
  const reason = (v: unknown): v is string | null => v === null || (text(v, 256) && v !== '');
  const agents = x.agents.map((a): LaunchOption | null => {
    const withP = isObj(a) && Object.hasOwn(a, 'protocol');
    if (!isObj(a) || !exactKeys(a, ['agent', 'name', 'version', 'disabled', 'preallocatedId', 'profiles', ...(withP ? ['protocol'] : [])]) || !Array.isArray(a.profiles) || a.profiles.length > 64) return null;
    if (withP && !reason(a.protocol)) return null;
    const profiles = a.profiles.map((p) => (isObj(p) && exactKeys(p, ['id', 'label', 'disabled']) && text(p.id, 64) && p.id !== '' && text(p.label, 4096) && reason(p.disabled) ? { id: p.id, label: p.label, disabled: p.disabled } : null));
    return text(a.agent, 32) && AGENT_ID.test(a.agent) && text(a.name, 128) && (a.version === null || text(a.version, 64)) && reason(a.disabled) && typeof a.preallocatedId === 'boolean' && profiles.every((p) => p !== null)
      ? { agent: a.agent, name: a.name, version: a.version as string | null, disabled: a.disabled, preallocatedId: a.preallocatedId, profiles: profiles as LaunchOption['profiles'], ...(withP ? { protocol: a.protocol as string | null } : {}) } : null;
  });
  return agents.every((a) => a !== null) ? { status: 'ok', agents: agents as LaunchOption[] } : null;
}
export type HealthState = 'starting' | 'running' | 'restarting' | 'stopped';
/** main -> renderer; attempt counts consecutive restarts (0 unless restarting). */
export interface Health { v: 1; type: 'health'; state: HealthState; attempt: number; readOnly: ReadOnlyReason | null }

type Msg = Record<string, unknown>;
const envelope = (x: unknown): Msg | null =>
  typeof x === 'object' && x !== null && !Array.isArray(x) && (x as Msg).v === IPC_VERSION ? (x as Msg) : null;
export const oneOf = <T extends string>(values: readonly T[], x: unknown): x is T => typeof x === 'string' && (values as readonly string[]).includes(x);
const READ_ONLY = ['migration-failed', 'insufficient-space', 'newer-schema'] as const;
const readOnlyOk = (x: unknown): x is ReadOnlyReason | null => x === null || oneOf(READ_ONLY, x);

export const AGENT_ID = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_TEXT = 64 * 1024; // any single transcript-derived string in a list row
const text = (x: unknown, max = MAX_TEXT): x is string => typeof x === 'string' && x.length <= max;
const textOrNull = (x: unknown): x is string | null => x === null || text(x);
const boolOrNull = (x: unknown): x is boolean | null => x === null || typeof x === 'boolean';
export const count = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
/** A plain object (not null, not an array); the one shared guard for untrusted JSON (the SEA mains keep a copy). */
export const isObj = (x: unknown): x is Msg => typeof x === 'object' && x !== null && !Array.isArray(x);
/** A non-empty string of at most 256 characters: the one bounded-id check (ids, profiles, sessions, generations). */
export const boundedId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 256;
const timeOrNull = (x: unknown): x is number | null => x === null || Number.isFinite(x);

export const ACP_EVENTS_MAX = 256;
export const ACP_COMMAND_MAX = 1 << 20;
/** XAIBO-PROD-701 (V1A-T06; design §6.15.4): the renderer's Agent protocol ops (ipcMain.handle('acp'), the current window only). Opaque
 *  handles and tokens and bounded text only: never a method, executable, argument, environment, pid or raw JSON. */
export type AcpOp = { op: 'list' } | { op: 'prompt'; handle: string; text: string } | { op: 'cancel' | 'end'; handle: string }
  | { op: 'respond'; handle: string; token: string; optionId: string };
export const ACP_TEXT_MAX = 64 * 1024;
export function parseAcpOp(x: unknown): AcpOp | null {
  if (!isObj(x) || Object.getPrototypeOf(x) !== Object.prototype) return null;
  if (x.op === 'list') return exactKeys(x, ['op']) ? { op: 'list' } : null;
  if (!uuid(x.handle)) return null;
  const handle = x.handle;
  if (x.op === 'prompt') return exactKeys(x, ['op', 'handle', 'text']) && text(x.text, ACP_TEXT_MAX) ? { op: 'prompt', handle, text: x.text } : null;
  if (x.op === 'cancel' || x.op === 'end') return exactKeys(x, ['op', 'handle']) ? { op: x.op, handle } : null;
  if (x.op !== 'respond' || !exactKeys(x, ['op', 'handle', 'token', 'optionId']) || !uuid(x.token)) return null;
  return typeof x.optionId === 'string' && x.optionId.length > 0 && x.optionId.length <= 128 ? { op: 'respond', handle, token: x.token, optionId: x.optionId } : null;
}

/** XAIBO V1A-T05 (design .handoff/v1a-t05-design.md "IPC contracts"): the renderer's Codex app-server ops (ipcMain.handle('owned'),
 *  our window only). Main-issued handles, launch tokens and cards (uuids), bounded text and a closed choice set only: never a method,
 *  params, executable, environment, pid or cwd. */
export type OwnedOp = { op: 'list' } | { op: 'start'; launchToken: string } | { op: 'prompt'; handle: string; text: string } | { op: 'interrupt' | 'end'; handle: string }
  | { op: 'respond'; handle: string; card: string; choice: 'accept' | 'decline' } | { op: 'respond'; handle: string; card: string; choice: 'answer'; answers: Record<string, string> };
export const OWNED_ANSWER_MAX = 4096;
const ownedText = (x: unknown, max: number): x is string => text(x, max) && !x.includes('\0') && x.isWellFormed();
export function parseOwnedOp(x: unknown): OwnedOp | null {
  if (!isObj(x) || Object.getPrototypeOf(x) !== Object.prototype) return null;
  if (x.op === 'list') return exactKeys(x, ['op']) ? { op: 'list' } : null;
  if (x.op === 'start') return exactKeys(x, ['op', 'launchToken']) && uuid(x.launchToken) ? { op: 'start', launchToken: x.launchToken } : null;
  if (!uuid(x.handle)) return null;
  const handle = x.handle;
  if (x.op === 'prompt') return exactKeys(x, ['op', 'handle', 'text']) && ownedText(x.text, ACP_TEXT_MAX) ? { op: 'prompt', handle, text: x.text } : null;
  if (x.op === 'interrupt' || x.op === 'end') return exactKeys(x, ['op', 'handle']) ? { op: x.op, handle } : null;
  if (x.op !== 'respond' || !uuid(x.card)) return null;
  const card = x.card;
  if (x.choice === 'accept' || x.choice === 'decline') return exactKeys(x, ['op', 'handle', 'card', 'choice']) ? { op: 'respond', handle, card, choice: x.choice } : null;
  if (x.choice !== 'answer' || !exactKeys(x, ['op', 'handle', 'card', 'choice', 'answers']) || !isObj(x.answers) || Object.getPrototypeOf(x.answers) !== Object.prototype) return null;
  const entries = Object.entries(x.answers);
  return entries.length > 0 && entries.length <= 32 && entries.every(([k, v]) => boundedId(k) && ownedText(v, OWNED_ANSWER_MAX))
    ? { op: 'respond', handle, card, choice: 'answer', answers: Object.fromEntries(entries) as Record<string, string> } : null;
}
/** XAIBO V1A-T05: the evidence kinds main's app-server channel sends (adapters/codex/appserver/status.ts), checked again here. */
export type OwnedEv = { k: 'session.start' | 'session.end' | 'turn.end' | 'turn.idle' | 'turn.error' | 'interrupt' } | { k: 'turn.start'; typed: boolean; turn?: string }
  | { k: 'activity'; reopen?: true } | { k: 'request'; kind: 'permission' | 'input'; id: string } | { k: 'resolve'; id: string; outcome: null } | { k: 'channel.open'; gen: string };
function ownedEv(e: unknown, gen: unknown): e is OwnedEv {
  if (!isObj(e)) return false;
  const { turn, reopen } = e;
  switch (e.k) {
    case 'session.start': case 'session.end': case 'turn.end': case 'turn.idle': case 'turn.error': case 'interrupt': return exactKeys(e, ['k']);
    case 'turn.start': return typeof e.typed === 'boolean' && (exactKeys(e, ['k', 'typed']) || (exactKeys(e, ['k', 'typed', 'turn']) && uuid(turn)));
    case 'activity': return exactKeys(e, ['k']) || (exactKeys(e, ['k', 'reopen']) && reopen === true);
    case 'request': return exactKeys(e, ['k', 'kind', 'id']) && (e.kind === 'permission' || e.kind === 'input') && boundedId(e.id);
    case 'resolve': return exactKeys(e, ['k', 'id', 'outcome']) && boundedId(e.id) && e.outcome === null;
    case 'channel.open': return exactKeys(e, ['k', 'gen']) && e.gen === gen; // only its own generation opens
    default: return false; // never a forged owned marker, loss or any other kind
  }
}

/** V1B-T12a (XAIBO-PROD-720): a paint-stage summary: exact keys, finite >= 0, n an integer <= 1e6, maxMs <= sumMs when n > 0. */
export function parsePaintStats(x: unknown): { n: number; sumMs: number; maxMs: number } | null {
  if (!exactKeys(x, ['n', 'sumMs', 'maxMs'])) return null;
  const { n, sumMs, maxMs } = x;
  return Number.isInteger(n) && nonNeg(n) && n <= 1e6 && nonNeg(sumMs) && nonNeg(maxMs) && (n === 0 || maxMs <= sumMs) ? { n, sumMs, maxMs } : null;
}

export function parseServiceCommand(x: unknown): ServiceCommand | null {
  const m = envelope(x);
  if (!m) return null;
  if (oneOf(['quit', 'wake', 'port', 'reloadPrices'] as const, m.type)) return { v: 1, type: m.type };
  if (oneOf(['mcpControlOffer', 'mcpControlConfirm', 'mcpControlDone'] as const, m.type)) return parseMcpControlCommand(m); // V1C-T08a
  if (m.type === 'suspend') return Number.isFinite(m.at) && (m.at as number) > 0 ? { v: 1, type: 'suspend', at: m.at as number } : null;
  if (m.type === 'paintStats') { // V1B-T12a: exact keys, numbers only
    const { v: _v, type: _t, ...rest } = m;
    const p = exactKeys(m, ['v', 'type', 'n', 'sumMs', 'maxMs']) ? parsePaintStats(rest) : null;
    return p ? { v: 1, type: 'paintStats', ...p } : null;
  }
  if (m.type === 'grantOffer') {
    const request = parseGrantRequest(m.request);
    return exactKeys(m, ['v', 'type', 'id', 'request']) && count(m.id) && request ? { v: 1, type: 'grantOffer', id: m.id, request } : null;
  }
  if (m.type === 'grantConfirm') {
    const request = parseGrantRequest(m.request);
    return exactKeys(m, ['v', 'type', 'id', 'request', 'binding']) && count(m.id) && request && typeof m.binding === 'string' && BINDING.test(m.binding)
      ? { v: 1, type: 'grantConfirm', id: m.id, request, binding: m.binding } : null;
  }
  if (m.type === 'applyOffer' || m.type === 'applyConfirm') {
    const ask = parseApplyAsk(m.ask);
    if (!ask || !count(m.id)) return null;
    if (m.type === 'applyOffer') return exactKeys(m, ['v', 'type', 'id', 'ask']) ? { v: 1, type: 'applyOffer', id: m.id, ask } : null;
    return exactKeys(m, ['v', 'type', 'id', 'ask', 'binding']) && typeof m.binding === 'string' && BINDING.test(m.binding) ? { v: 1, type: 'applyConfirm', id: m.id, ask, binding: m.binding } : null;
  }
  if (m.type === 'launchInfo') return exactKeys(m, ['v', 'type', 'id']) && count(m.id) ? { v: 1, type: 'launchInfo', id: m.id } : null;
  if (m.type === 'worktree') { // XAIBO-PROD-702: shape and size only; the service validates each field
    const a = m.ask;
    return exactKeys(m, ['v', 'type', 'id', 'ask']) && count(m.id) && isObj(a) && uuid(a.id) && oneOf(WORKTREE_OPS, a.op) && missionJson(a, WORKTREE_JSON_MAX)
      ? { v: 1, type: 'worktree', id: m.id, ask: a as { id: string; op: string } & Record<string, unknown> } : null;
  }
  if (m.type === 'mission') { // XAIBO-PROD-647: shape and size only; the store validates content
    return exactKeys(m, ['v', 'type', 'id', 'op', 'args']) && count(m.id) && oneOf(MISSION_OPS, m.op) && Array.isArray(m.args) && m.args.length <= 2 && missionJson(m.args, MISSION_ARGS_MAX)
      ? { v: 1, type: 'mission', id: m.id, op: m.op, args: [...m.args as unknown[]] } : null;
  }
  if (m.type === 'missionAdmission') { const admission = parseAdmission(m.admission); return exactKeys(m, ['v', 'type', 'admission']) && admission ? { v: 1, type: 'missionAdmission', admission } : null; }
  if (m.type === 'resumeTarget') return exactKeys(m, ['v', 'type', 'id', 'session']) && count(m.id) && count(m.session) && (m.session as number) > 0 ? { v: 1, type: 'resumeTarget', id: m.id, session: m.session as number } : null;
  if (m.type === 'provisional') { const row = parseProvisionalRow(m.row); return exactKeys(m, ['v', 'type', 'row']) && row ? { v: 1, type: 'provisional', row } : null; }
  if (m.type === 'terminalStatus') { // XAIBO-PROD-704: closed enums, bounded strings, safe integers, exact keys
    const pos = (v: unknown, min: number) => Number.isSafeInteger(v) && (v as number) >= min;
    const ok = exactKeys(m, ['v', 'type', 'agent', 'profile', 'sid', 'gen', 'seq', 'state', 'kind', 'at']) && agentOk(m.agent) && boundedId(m.profile) && boundedId(m.sid)
      && pos(m.gen, 1) && pos(m.seq, 1) && pos(m.at, 0) && (m.state === null || oneOf(TERM_STATES, m.state))
      && (m.kind === null || (m.state === 'blocked' && oneOf(TERM_KINDS, m.kind)));
    return ok ? { v: 1, type: 'terminalStatus', agent: m.agent as string, profile: m.profile as string, sid: m.sid as string, gen: m.gen as number, seq: m.seq as number,
      state: m.state as TermFacet['state'] | null, kind: m.kind as TermFacet['kind'], at: m.at as number } : null;
  }
  if (m.type === 'removeProvisional') {
    if (m.spawned === false) return exactKeys(m, ['v', 'type', 'key', 'spawned']) && uuid(m.key) ? { v: 1, type: 'removeProvisional', key: m.key, spawned: false } : null;
    return exactKeys(m, ['v', 'type', 'key']) && uuid(m.key) ? { v: 1, type: 'removeProvisional', key: m.key } : null;
  }
  if (m.type === 'acp') { // XAIBO-PROD-701 (review M5): bounded before the service reads it; every event parses as report v1
    const ok = exactKeys(m, ['v', 'type', 'agent', 'profile', 'session', 'generation', 'history', 'events']) && agentOk(m.agent) && boundedId(m.profile) && boundedId(m.session)
      && boundedId(m.generation) && typeof m.history === 'boolean' && Array.isArray(m.events) && m.events.length <= ACP_EVENTS_MAX && m.events.every((e) => parseReport(e).ok);
    let size = Infinity;
    try { if (ok) size = JSON.stringify(m).length; } catch { /* not serializable */ }
    return ok && size <= ACP_COMMAND_MAX ? { v: 1, type: 'acp', agent: m.agent as string, profile: m.profile as string, session: m.session as string, generation: m.generation as string,
      history: m.history as boolean, events: [...m.events as ReportEvent[]] } : null;
  }
  if (m.type === 'acpEnd') return exactKeys(m, ['v', 'type', 'generation', 'lost']) && boundedId(m.generation) && typeof m.lost === 'boolean' ? { v: 1, type: 'acpEnd', generation: m.generation, lost: m.lost } : null;
  if (m.type === 'owned' || m.type === 'control') { // XAIBO V1A-T05 (review M4): bounded ids, uuid session and generation
    const base = m.agent === 'codex' && boundedId(m.profile) && uuid(m.session) && uuid(m.gen);
    if (m.type === 'control') {
      const keys = ['v', 'type', 'agent', 'profile', 'session', 'gen', 'live'], flagged = m.live === false && Object.hasOwn(m, 'lost'); // review L-4
      return exactKeys(m, flagged ? [...keys, 'lost'] : keys) && base && typeof m.live === 'boolean' && (!flagged || typeof m.lost === 'boolean')
        ? { v: 1, type: 'control', agent: 'codex', profile: m.profile as string, session: m.session as string, gen: m.gen as string, live: m.live, ...(flagged ? { lost: m.lost as boolean } : {}) } : null;
    }
    const ok = exactKeys(m, ['v', 'type', 'agent', 'profile', 'session', 'gen', 'seq', 'ts', 'evs']) && base && Number.isSafeInteger(m.seq) && (m.seq as number) >= 1
      && Number.isFinite(m.ts) && (m.ts as number) >= 0 && Array.isArray(m.evs) && m.evs.length > 0 && m.evs.length <= ACP_EVENTS_MAX && m.evs.every((e) => ownedEv(e, m.gen));
    return ok ? { v: 1, type: 'owned', agent: 'codex', profile: m.profile as string, session: m.session as string, gen: m.gen as string, seq: m.seq as number, ts: m.ts as number,
      evs: (m.evs as OwnedEv[]).map((e) => ({ ...e })) } : null;
  }
  if (m.type === 'importCatalog') return text(m.path, 4096) && m.path.startsWith('/') && !m.path.includes('\0') ? { v: 1, type: 'importCatalog', path: m.path } : null;
  if (m.type !== 'setPath' || !text(m.agent) || !AGENT_ID.test(m.agent)) return null;
  if (!text(m.path, 4096) || !m.path.startsWith('/') || m.path.includes('\0')) return null;
  return { v: 1, type: 'setPath', agent: m.agent, path: m.path };
}

export function parseServiceEvent(x: unknown): ServiceEvent | null {
  const m = envelope(x);
  if (m && oneOf(['mcpControl', 'mcpControlGone', 'mcpControlReply'] as const, m.type)) return parseMcpControlEvent(m); // V1C-T08a
  if (m?.type === 'notify') {
    if (!text(m.agent, 64) || !m.agent || !(m.label === null || text(m.label, 128))) return null;
    return oneOf(['waiting-for-permission', 'needs-input'] as const, m.state) ? { v: 1, type: 'notify', agent: m.agent, label: m.label, state: m.state } : null;
  }
  if (m?.type === 'grant') {
    const result = parseGrantResult(m.result);
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: 'grant', id: m.id, result } : null;
  }
  if (m?.type === 'apply') {
    const result = parseApplyResult(m.result);
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: 'apply', id: m.id, result } : null;
  }
  if (m?.type === 'provisionalAck') return exactKeys(m, ['v', 'type', 'key']) && uuid(m.key) ? { v: 1, type: 'provisionalAck', key: m.key } : null;
  if (m?.type === 'acpAck') return exactKeys(m, ['v', 'type', 'generation', 'ok']) && boundedId(m.generation) && typeof m.ok === 'boolean' ? { v: 1, type: 'acpAck', generation: m.generation, ok: m.ok } : null;
  if (m?.type === 'provisionalBound') { // XAIBO-PROD-699: bounded like the provisional rows (at most 32)
    const ok = exactKeys(m, ['v', 'type', 'bound']) && Array.isArray(m.bound) && m.bound.length <= 32
      && m.bound.every((b) => isObj(b) && exactKeys(b, ['key', 'session']) && uuid(b.key) && count(b.session) && (b.session as number) > 0);
    return ok ? { v: 1, type: 'provisionalBound', bound: (m.bound as { key: string; session: number }[]).map((b) => ({ key: b.key, session: b.session })) } : null;
  }
  if (m?.type === 'worktree') return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && missionJson(m.result, WORKTREE_JSON_MAX) ? { v: 1, type: 'worktree', id: m.id, result: m.result } : null; // XAIBO-PROD-702
  if (m?.type === 'mission') { // XAIBO-PROD-647
    if (!count(m.id)) return null;
    if (m.ok === true) return exactKeys(m, ['v', 'type', 'id', 'ok', 'value']) && missionJson(m.value, MISSION_VALUE_MAX) ? { v: 1, type: 'mission', id: m.id, ok: true, value: m.value } : null;
    return m.ok === false && exactKeys(m, ['v', 'type', 'id', 'ok', 'code']) && typeof m.code === 'string' && /^[a-z-]{1,32}$/.test(m.code) ? { v: 1, type: 'mission', id: m.id, ok: false, code: m.code } : null;
  }
  if (m?.type === 'resumeTarget') {
    const target = m.target === null ? null : parseResumeTarget(m.target);
    return exactKeys(m, ['v', 'type', 'id', 'target']) && count(m.id) && (m.target === null || target) ? { v: 1, type: 'resumeTarget', id: m.id, target } : null;
  }
  if (m?.type === 'launchInfo') {
    const agents = Array.isArray(m.agents) && m.agents.length <= LAUNCH_AGENTS_MAX ? m.agents.map(parseLaunchAgent) : null;
    return exactKeys(m, ['v', 'type', 'id', 'agents']) && count(m.id) && agents && agents.every((a) => a !== null) ? { v: 1, type: 'launchInfo', id: m.id, agents: agents as LaunchAgentInfo[] } : null;
  }
  if (m?.type === 'metrics') { // every known key, a safe non-negative integer; anything else is dropped (never content)
    const raw = m.metrics;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const metrics = {} as ServiceMetrics;
    for (const k of SERVICE_METRICS) {
      const v = (raw as Msg)[k];
      if (!Number.isSafeInteger(v) || (v as number) < 0) return null;
      metrics[k] = v as number;
    }
    return { v: 1, type: 'metrics', metrics };
  }
  return m && m.type === 'ready' && readOnlyOk(m.readOnly) ? { v: 1, type: 'ready', readOnly: m.readOnly } : null;
}

export function parseHealth(x: unknown): Health | null {
  const m = envelope(x);
  if (!m || m.type !== 'health' || !oneOf(['starting', 'running', 'restarting', 'stopped'] as const, m.state)) return null;
  if (!Number.isSafeInteger(m.attempt) || (m.attempt as number) < 0 || !readOnlyOk(m.readOnly)) return null;
  return { v: 1, type: 'health', state: m.state, attempt: m.attempt as number, readOnly: m.readOnly };
}

// Renderer <-> service over the brokered port (P1-T12). Rows are the session list columns (OQ-P1-04).
export interface Cursor { lastActivity: number | null; id: number }
export interface SessionRow {
  id: number; agent: string; entrypoint: string | null; cwd: string | null; title: string | null;
  /** XAIBO-PROD-509 (EC-66): an untitled session's first-prompt excerpt, in-app only; absent or null = none. */
  excerpt?: string | null;
  /** XAIBO-PROD-519 (P5-T12): absent from older services. */
  native?: NativeState;
  /** Catalog origin badge, null for an unknown kind; interactive null when unknown (P2-T04). */
  origin: string | null; interactive: boolean | null;
  /** "<display name> · <effort>", the raw id, or "Model unavailable" (P2-T08). */
  model: string;
  lastActivity: number | null; drift: boolean; compressed: boolean; quarantined: number;
  /** P3-T10: the status engine's view; null when it has no evidence for the session. */
  live: LiveStatus | null;
  /** Latest context generation's percentage (0–100), null when unavailable. */
  contextPct: number | null;
  /** Session ~$ estimate (Phase 2); null with coverage 'unavailable'. */
  costUsd: number | null; costCoverage: CostCoverage;
  /** P4-T04a: normalized input plus output over message-scope usage; null without usage (never 0); tokensComplete is
   *  false when a counted component is missing (a known subtotal). */
  tokens: number | null; tokensComplete: boolean;
  /** XAIBO-PROD-709 (T05b review M5): the native session id and profile id an owned channel matches by; absent when unknown. */
  nativeId?: string; profileId?: string;
}
export const LIFECYCLES = ['idle', 'busy', 'waiting-for-permission', 'needs-input', 'error', 'ended', 'unknown'] as const;
export const REASONS = ['Finishing…', 'Background work', 'Probably waiting'] as const;
export const OUTCOMES = ['interrupted', 'denied', 'declined', 'cancelled'] as const;
export const RULES = ['R1', 'R2', 'R3', 'R4', 'R5'] as const;
const CONFIDENCES = ['confirmed', 'inferred', 'heuristic'] as const;
export const HEALTHS = ['connected', 'stale', 'detached'] as const;
const COSTS = ['full', 'partial', 'uncertain', 'unavailable'] as const;
export type CostCoverage = typeof COSTS[number];
export interface LiveStatus {
  lifecycle: typeof LIFECYCLES[number]; confidence: typeof CONFIDENCES[number]; health: typeof HEALTHS[number];
  reason: typeof REASONS[number] | null; outcome: typeof OUTCOMES[number] | null; findings: typeof RULES[number][];
  /** P4-T04a: onset of the current wait or error (ms), null otherwise or when unknown. */
  since: number | null;
  /** XAIBO-PROD-704 (V1A-T11): the terminal report facet (service side; the renderer parser drops it until its label ships, review M5). */
  terminal?: TermFacet | null;
}
export const TERM_STATES = ['idle', 'working', 'done', 'blocked', 'error', 'unknown'] as const;
export const TERM_KINDS = ['permission', 'question', 'auth'] as const;
/** A self-emitted OSC 7501 root report from a PTY Xaibo owns: heuristic, unattributable (FR-55); at = main's clock at ingress. */
export interface TermFacet { state: typeof TERM_STATES[number]; kind: typeof TERM_KINDS[number] | null; at: number }
export const GAP_REASONS = ['spool-overflow', 'spool-saturated', 'spool-torn', 'disk-full'] as const;
/** Service coverage banners (P3-T10; EC-12, EC-44, EC-49, EC-25). Agents are catalog ids; the renderer names them. */
export type Banner =
  | { kind: 'hook-gap'; reason: typeof GAP_REASONS[number]; agent: string | null; count: number | null; from: number | null; to: number | null }
  | { kind: 'disk-full' }
  | { kind: 'hooks-blocked'; agent: string; state: 'blocked' | 'unknown' }
  | { kind: 'awaiting-trust'; agent: string; steps: string[] };
export const MAX_BANNERS = 64;
const MAX_STEPS = 16;
export interface Page { rows: SessionRow[]; next: Cursor | null }
/** P4-T04b1: allowlisted credit fields (P3-T15 H2), as stored. */
export interface Credits { hasCredits: boolean | null; unlimited: boolean | null; balance: string | null }
/** P4-T04b1: one usage scope and stream with its newest stored measurement as raw fields (the renderer derives
 *  stale / reset-passed at render time), or a profile row with no values: `passive` (agy: unavailable from passive
 *  sources) or `no-observation` (no scope yet). */
export interface UsageScope {
  scope: number | null; agent: string; profile: string; verified: boolean | null; stream: string | null;
  windowMinutes: number | null; usedPercent: number | null; resetsAt: number | null; plan: string | null; credits: Credits | null;
  asOf: number | null; firstObservedAt: number | null; measuredAt: number | null; unavailable: 'passive' | 'no-observation' | null;
  /** XAIBO-PROD-582 (P6-T10a unit 1): the profile (its id, a profile key), the scope's sign-in generation (null on a row without a
   *  scope) and that generation's boundary (null for generation 0: no invented provenance; never relabeled by a later change). */
  profileId: string; generation: number | null; boundary: { method: SignInMethod; at: number; reason: 'method' | 'declared-account' } | null;
}
/** XAIBO-PROD-582: every profile once (agent, then id; custom agents too), with its label and current sign-in view (null: unreadable). */
/** consumptionLimited (unit 2 review M3): the read was capped or groups dropped, so an empty or short list is not "nothing used". */
export interface UsageProfile { profileId: string; agent: string; label: string; signIn: SignInView | null; consumption: UsageConsumption[]; consumptionLimited: boolean }
/** XAIBO-PROD-583 (P6-T10a unit 2): retained observed consumption of one profile, sign-in generation and Codex account epoch
 *  (scope: that epoch's verified quota scope id, the join key; the epoch itself never leaves the service). Tokens and the
 *  per-request estimate are known subtotals; partial when anything is missing or the read was capped (`limited`). */
export interface UsageConsumption { generation: number; scope: number | null; tokens: number | null; estimatedUsd: number | null; coverage: 'full' | 'partial'; from: number | null; to: number | null; limited: boolean }
export interface HistoryCursor { measuredAt: number; id: number }
export interface UsageRecord {
  id: number; kind: 'sample' | 'transition'; measuredAt: number; usedPercent: number | null; windowMinutes: number | null; resetsAt: number | null; sourceTimeKnown: boolean;
}
export const MAX_SCOPES = 256;
export const MAX_RECORDS = 100;
const MAX_STREAM = 80; // a 64-character limit id plus ':secondary'
export interface AgentStatus { agent: string; name: string; state: 'detected' | 'not-detected'; version: string | null }
// XAIBO-PROD-410 (P4-T05b1): one session's detail, transcript page and text slices (design §5.2, §6.3).
export const COVERAGE_CODES = ['compressed', 'quarantined', 'drift', 'oversized', 'hook-gap'] as const;
export type CoverageCode = (typeof COVERAGE_CODES)[number];
export const CONTEXT_SOURCES = ['transcript', 'statusline', 'compaction', 'rollout'] as const;
export const WINDOW_BASES = ['reported', 'inferred', 'unavailable'] as const;
/** XAIBO-PROD-414 (P4-T06a): the latest reading of the session's newest context generation (context_snapshots). */
export interface ContextReading {
  generation: number; used: number | null; window: number | null; basis: (typeof WINDOW_BASES)[number];
  source: (typeof CONTEXT_SOURCES)[number]; asOf: number | null; observedAt: number;
}
/** XAIBO-PROD-519 (P5-T12; EC-23, EC-24, FR-13): the native transcript's state. available false = the native session's
 *  files are confirmed gone (Xaibo's copy stays); archived = seen under the agent's archive. */
export interface NativeState { available: boolean; archived: boolean }
export const TRANSCRIPT_ONLY = 'Transcript only, not resumable';
/** Design C15: the native-state marker, never overlay state. */
export const nativeBadge = (n: NativeState): 'native deleted' | 'native archived' | null => (!n.available ? 'native deleted' : n.archived ? 'native archived' : null);
/** nativeExpiresAt: when the agent's own cleanup is estimated to delete the native transcript (Claude; an estimate). */
/** limits (XAIBO-PROD-594): surfaces Xaibo has not verified for the agent's detected version (at most 4 lines). */
export interface SessionDetail { row: SessionRow; coverage: CoverageCode[]; context: ContextReading | null; nativeExpiresAt?: number | null; limits?: string[] }

/** XAIBO-PROD-417 (P4-T07a; design §6.3.2): the session's cost breakdown. Groups are the per-request estimates of one
 *  (model, price revision, basis); a component's ~$ comes only from its applied rate over priced requests. */
export const COST_COMPONENTS = ['uncached_input', 'cache_read', 'cache_write', 'cache_write_5m', 'cache_write_1h', 'output'] as const;
export interface CostComponent {
  name: (typeof COST_COMPONENTS)[number]; tokens: number | null; missing: number;
  /** Review M1: requests with tokens of this component the engine did not price (unpriced request or this component a gap). */
  unpriced: number; rate: number | null; rateVaries: boolean; usd: number | null;
}
export interface CostGroup {
  model: string; revision: number | null; basis: 'token_table' | 'owner_fallback'; requests: number; priced: number;
  from: number | null; to: number | null; components: CostComponent[];
}
export interface PriceRevisionInfo { id: number; label: string; pricesAsOf: string | null; source: 'bundled' | 'override'; references: string[] }
export interface CostDetail {
  amountUsd: number | null; basis: 'agent_reported' | 'token_table'; coverage: CostCoverage; reportedUsd: number | null;
  requests: number; priced: number; gaps: string[]; reasons: string[]; groups: CostGroup[]; more: boolean; revisions: PriceRevisionInfo[];
}
export const MAX_COST_GROUPS = 32;
export const MAX_COST_CODES = 16;
export const MAX_REFERENCES = 8;
export const REFERENCE_MAX = 512;
/** 'large' (P4-T09a): a record above the parse cap; its length is UTF-8 bytes and its slice cursor is opaque. */
export const ITEM_KINDS = ['prompt', 'response', 'tool-call', 'tool-result', 'compaction', 'interrupted', 'large'] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
export interface TCursor { seq: number; id: number }
export type TranscriptAt = 'first' | 'latest' | { after: TCursor } | { before: TCursor };
export interface TranscriptItem { event: number; seq: number; ts: number | null; kind: ItemKind; preview: string | null; length: number; reasoning: boolean; callId: string | null }
export const PREVIEW_BYTES = 4096;
export const SLICE_BYTES = 16 * 1024;
export const MAX_ITEMS = 100;
const MAX_CALL_ID = 256;
// XAIBO-PROD-411 (P4-T05b2): forward keyset pages of one session's tool calls, subagents, files touched and model markers.
export const APPROVALS = ['not_requested', 'requested', 'approved', 'denied'] as const;
export const SUB_LIFECYCLES = ['running', 'ended'] as const;
export const TOUCH_KINDS = ['read', 'write_attempted', 'write_confirmed'] as const;
/** approval/durationMs/error null = unknown; argsEvent/resultEvent only when a slice can serve them. */
export interface ToolItem {
  call: number; callId: string | null; tool: string | null; sources: string[]; argsEvent: number | null; resultEvent: number | null;
  ts: number | null; durationMs: number | null; approval: (typeof APPROVALS)[number] | null; error: boolean | null;
}
export interface SubagentItem {
  id: number; nativeId: string; agentType: string | null; model: string; start: number | null; end: number | null; records: number;
  lifecycle: (typeof SUB_LIFECYCLES)[number] | null;
}
export interface FileItem { path: string; kind: (typeof TOUCH_KINDS)[number]; callId: string | null; call: number }
export interface ModelMarker { turn: number; ts: number; model: string }
export interface MCursor { ts: number; id: number }
/** A forward page by row id; cursor is the last row id of the previous page. */
type IdPage<T extends string> = { v: 1; type: T; id: number; session: number; cursor: number | null; limit: number };
export const MAX_FILE_TOUCHES = 2 * MAX_ITEMS; // a page holds up to MAX_ITEMS calls, at most two touches each
const MAX_SOURCES = 8, MAX_SOURCE = 32, MAX_LABEL = 4097; // labels are cut to DISPLAY_MAX plus "…" by the service
// XAIBO-PROD-504 (P5-T01; FR-10, US-5): the history overlay. The renderer names a session only by its row id.
export const NAME_MAX = 200;
export const HISTORY_MODES = ['all', 'archived', 'trash'] as const;
/** XAIBO-PROD-554 (design §6.4 Filters, D-P6-05): the record markers a Session list can be filtered by; cwd filter bound. */
export const HISTORY_STATES = ['pinned', 'kept', 'native-deleted', 'native-archived'] as const;
export const CWD_FILTER_MAX = 4096;
/** XAIBO-PROD-510 (P5-T01c; design §6.5.1): a map group. project null = automatic grouping (moved sessions excluded),
 *  else that Project override; at = a repository (worktree null: all its worktrees) or a cwd folder (repository grouping
 *  absent; cwd null: Cwd unavailable); at null only under a project. Keys are the stored canonical paths. */
export type MapAt = { repo: string; worktree: string | null } | { cwd: string | null };
export interface MapGroup { project: number | null; at: MapAt | null }
export const REPO_REASONS = ['no-git', 'unreadable', 'inconsistent', 'back-pointer', 'not-repository'] as const;
/** reasons: a cwd group's recorded repository-grouping reasons, null = none recorded (a pre-015 row); counts are exact
 *  service aggregates over the whole group, null when unavailable; agents are catalog ids, sorted. */
export interface MapNode {
  group: MapGroup; project: Named | null; reasons: ((typeof REPO_REASONS)[number] | null)[];
  sessions: number | null; live: number | null; agents: string[] | null;
}
export interface HistoryFilter { mode: (typeof HISTORY_MODES)[number]; agent: string | null; project: number | null; folder: number | null; group?: MapGroup;
  /** XAIBO-PROD-554 (each present only when set): the folder and below; activity overlapping [from, to) ms; a record marker;
   *  a model id (Dashboard month detail). */
  cwd?: string; from?: number; to?: number; state?: (typeof HISTORY_STATES)[number]; model?: string }
/** History keyset: pinned first, then last activity descending (unknown last), then id. */
export interface HistoryKey { pinned: boolean; lastActivity: number | null; id: number }
export interface Named { id: number; name: string }
export interface HistoryRow extends SessionRow { project: Named | null; folder: Named | null; pinned: boolean; archivedAt: number | null;
  /** P5-T03: when the session went to Trash, and when Trash auto-empty makes it eligible for purge (30 × 24 h later). */
  trashedAt: number | null; trashPurgeAt: number | null;
  /** XAIBO-PROD-527 (P5-T18 part 1; US-6): Keep, and when retention makes the session eligible (null: Keep, Never, an
   *  unreadable setting, no time, or a Trash row, which has trashPurgeAt). */
  keep: boolean; purgeAt: number | null }
export type OverlayOp =
  | { kind: 'pin'; session: number; on: boolean } | { kind: 'archive'; session: number; on: boolean } | { kind: 'trash'; session: number; on: boolean }
  | { kind: 'keep'; session: number; on: boolean }
  | { kind: 'move'; session: number; project: number | null; folder: number | null }
  | { kind: 'newProject'; name: string } | { kind: 'newFolder'; project: number; name: string } | { kind: 'confirmLabel'; session: number };
export const OVERLAY_ERRORS = ['not-found', 'invalid', 'read-only', 'disk-full', 'store', 'limit'] as const;
/** `id`: the project or folder a create or confirmLabel produced or reused. */
export type OverlayResult = { ok: true; id?: number } | { ok: false; error: (typeof OVERLAY_ERRORS)[number] };
// XAIBO-PROD-527 (P5-T18 part 1; design §6.4, §6.6): search, purge, suppressed sessions, Re-import, retention, storage.
export const QUERY_MAX = 256, SNIPPET_MAX = 200, RETENTION_MAX = 3650;
/** XAIBO-PROD-551 (D-P5-15 item 15): search reads at most this many terms (later ones are not searched or emphasized);
 *  retention defaults to this many days; retention never purges a session in an active lifecycle (EC-22). */
export const QUERY_MAX_TERMS = 16, RETENTION_DEFAULT = 45;
export const isActive = (lifecycle: LiveStatus['lifecycle'] | null): boolean =>
  lifecycle === 'busy' || lifecycle === 'waiting-for-permission' || lifecycle === 'needs-input';
/** event: the rowid of the last match read (Gate 5 round 2 review: exact continuation inside equal-rank ties). */
export interface SearchKey { rank: number; session: number; event: number }
export interface SearchHit { row: HistoryRow; event: number; snippet: string }
export const PURGE_RESULTS = ['purged', 'pending', 'not-found', 'busy', 'read-only', 'disk-full', 'failed'] as const; // pending: Gate 5 second review M1
export const REIMPORT_RESULTS = ['ok', 'none', 'pending', 'native-gone', 'not-found', 'read-only', 'disk-full', 'failed'] as const;
export const SAVE_RESULTS = ['saved', 'invalid', 'read-only', 'disk-full', 'failed'] as const;
export type PurgeResult = (typeof PURGE_RESULTS)[number];
export type ReimportResult = (typeof REIMPORT_RESULTS)[number];
export type SaveRetentionResult = (typeof SAVE_RESULTS)[number];
/** A suppressed (purged) session: key = opaque HMAC handle; profile = its label, 'Unavailable' when the profile is gone. */
export interface SuppressedRow { key: string; agent: string; profile: string; reason: 'manual' | 'retention'; at: number; filesPending: boolean }
export interface SuppressedCursor { at: number; key: string }
export type RetentionSetting = { days: number } | 'never';
export const STORAGE_CATEGORIES = ['content', 'search', 'usage', 'prices', 'other', 'free'] as const;
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];
export interface StorageReport {
  measuredAt: number;
  /** Bytes on disk per part; null = unavailable. */
  files: { database: number | null; wal: number | null; contentChunks: number | null; spool: number | null; backups: number | null; /** V1B-T12a */ metrics: number | null };
  total: number | null;
  /** page_count x page_size and its DBSTAT breakdown (tables with their indexes); null = unavailable. */
  database: { bytes: number; categories: Record<StorageCategory, number> } | null;
}
/** XAIBO-PROD-523 (P5-T17a; design §6.1.1, US-20, FR-52): one month of the usage ledger. observed false = no observations
 *  under the filter (every value null), never a zero; cost usd null = nothing priced (coverage counts say why). */
export const LEDGER_MONTHS = 12;
export const LEDGER_DETAIL = ['full', 'some-expired', 'totals-only'] as const;
export interface LedgerTokens { uncachedInput: number; cacheRead: number; cacheWrite: number; output: number; total: number; gaps: number }
export interface LedgerCost { usd: number | null; full: number; partial: number; none: number; pending: number }
export interface LedgerMonth {
  month: string; monthToDate: boolean; detail: (typeof LEDGER_DETAIL)[number]; observed: boolean;
  sessions: number | null; turns: number | null; tokens: LedgerTokens | null; cost: LedgerCost | null; priceRevisions: number[];
}
/** A quota peak; scope is a response-local ordinal (never an identity), label a current scope's label or null. */
export interface LedgerQuota { month: string; scope: number; label: string | null; agent: string | null; limitId: string; windowMinutes: number | null; verified: boolean; peakPercent: number; observations: number }
/** older/newer: the `end` month of the previous/next page, null at either end. */
export interface LedgerPage { months: LedgerMonth[]; quota: LedgerQuota[]; older: string | null; newer: string | null; agents: string[]; models: string[] }
export interface LedgerFilter { agent: string | null; model: string | null }

/** XAIBO-PROD-722 (V1B-T07a; design §6.16.1, PRD §6.5, US-10): Compare. One row per agent; each metric carries its own value
 *  (wall/active time in seconds, cost in USD), covered/eligible counts on its basis, Observed subtotal and Aggregate coverage
 *  uncertain flags, and a fixed reason when unavailable (null value, never 0). */
export const COMPARE_METRICS = ['sessions', 'turns', 'wallTime', 'activeTime', 'input', 'cacheRead', 'cacheWrite', 'output', 'cost', 'toolCalls',
  'toolErrors', 'failedTurns', 'permissionRequests', 'permissionDenials', 'interventions', 'findings'] as const;
export type CompareMetricId = (typeof COMPARE_METRICS)[number];
const COMPARE_REASONS = ['no-eligible', 'none-covered', 'not-recorded', 'unsupported', 'not-attributable', 'opaque-excluded', 'priced-none'] as const;
export type CompareReason = (typeof COMPARE_REASONS)[number];
const COMPARE_BASES = ['sessions', 'turns', 'requests', 'calls'] as const;
export interface CompareMetric { value: number | null; covered: number | null; eligible: number | null; basis: (typeof COMPARE_BASES)[number]; subtotal: boolean; uncertain: boolean; reason: CompareReason | null }
export interface CompareFilter { agent: string | null; model: string | null; group: MapGroup | null; from: number; to: number }
export interface CompareRow { agent: string; metrics: Record<CompareMetricId, CompareMetric> }
export const COMPARE_ROWS = 16;
const COMPARE_RANGE_MS = 400 * 86_400_000;
/** XAIBO-PROD-724 (V1B-T08a; PRD §5.11 categories, design §6.3.1): the 12 category rows in design order, the fixed reasons a
 *  row is unavailable, and the estimated composition of one session's current context generation. Numbers and enums only. */
export const CATEGORY_IDS = ['messages', 'systemPrompt', 'memoryFiles', 'skills', 'mcpInstructions', 'systemTools', 'mcpTools', 'customAgents',
  'compactionBuffer', 'freeSpace', 'deferredMcpTools', 'deferredSystemTools'] as const;
export type CategoryId = (typeof CATEGORY_IDS)[number];
const CATEGORY_REASONS = ['incompatible-total', 'unknown-generation', 'system-incomplete', 'version-untested', 'memory-incomplete', 'skills-incomplete',
  'instructions-not-observed', 'system-defs-incomplete', 'tool-defs-not-observed', 'agents-incomplete', 'buffer-not-observed', 'buffer-unavailable',
  'deferred-incomplete'] as const;
export type CategoryReason = (typeof CATEGORY_REASONS)[number];
/** tokens: ~est (UTF-8 bytes / 4), null = unavailable with reason; messages carries the residual, or null with no reason when
 *  row 1 shows the Unattributed remainder. */
export interface CategoryRow { id: CategoryId; tokens: number | null; reason: CategoryReason | null }
export interface CategoryRemainder { kind: 'residual' | 'unattributed'; tokens: number; estimated: boolean }
const CATEGORY_STATES = ['ok', 'mismatch', 'no-total'] as const;
export type CategoryState = (typeof CATEGORY_STATES)[number];
/** XAIBO-PROD-726 (V1B-T09a; S-17, FR-35, design §6.16.3): the Tools and skills inspector. Each facet is observed (fixed
 *  source, profile scope, time) or unknown (fixed reason); names are config keys or manifest names shown as data; gaps name
 *  a source that could not be read. Enums and bounded names only, never a config value. */
const INSPECTOR_KINDS = ['skill', 'server'] as const;
export const INSPECTOR_SOURCES = ['user-config', 'skill-manifest'] as const;
export const INSPECTOR_REASONS = ['runtime-unverified', 'no-runtime-status', 'no-invocation-mapping', 'no-inventory', 'no-runtime-inventory', 'gemini-deferred',
  'no-validated-mapping'] as const;
export const INSPECTOR_GAP_SOURCES = ['claude-user-config', 'claude-skills', 'codex-config'] as const;
export const INSPECTOR_GAP_REASONS = ['too-large', 'unreadable', 'location-unverified'] as const;
export const INSPECTOR_ITEMS = 200;
const INSPECTOR_NAME_MAX = 128;
export type InspectorReason = (typeof INSPECTOR_REASONS)[number];
export type InspectorFacet = { state: 'observed'; source: (typeof INSPECTOR_SOURCES)[number]; scope: 'profile'; at: number } | { state: 'unknown'; reason: InspectorReason };
export interface InspectorItem { kind: (typeof INSPECTOR_KINDS)[number]; name: string; configured: InspectorFacet; loaded: InspectorFacet; called: InspectorFacet }
export interface InspectorGap { source: (typeof INSPECTOR_GAP_SOURCES)[number]; reason: (typeof INSPECTOR_GAP_REASONS)[number] }
export interface InspectorPlaceholder { configured: InspectorReason; loaded: InspectorReason; called: InspectorReason }
/** A shown name: 1..128 characters, no control, format (bidi, zero-width, tag), line/paragraph separator or lone surrogate. */
export const inspectorName = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= INSPECTOR_NAME_MAX
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Default_Ignorable_Code_Point}]/u.test(x); // security reviews: invisible look-alikes too
/** P5-T16: cleared; read-only = the store refused writes; failed = the transaction did not commit (nothing changed). */
export const CLEAR_USAGE_RESULTS = ['cleared', 'read-only', 'failed'] as const;
/** XAIBO-PROD-595: a catalog import's outcome, broadcast to the windows: the agent id, or fixed codes and pointers only. */
export type CatalogImportResult = { status: 'imported'; agent: string } | { status: 'rejected'; issues: { code: string; at: string }[] };
/** XAIBO-PROD-590 (P6-T08 slice A, EC-79): a rescan's answer; retryAfterMs (rate-limited only) is at most a minute. */
const RESCAN_CODES = ['starting', 'read-only', 'rate-limited', 'unavailable', 'failed'] as const;
export type RescanResult = { status: 'ready' } | { status: 'refused'; code: (typeof RESCAN_CODES)[number]; retryAfterMs?: number };
export type ClearUsageResult = (typeof CLEAR_USAGE_RESULTS)[number];
/** XAIBO-PROD-558 (P6-T03 part 1b; design review L1/L2): Connect replies, bounded; never an op, a plan or a foreign value
 *  (diff lines carry Xaibo's values and a replaced value's type + 12-hex hash only). An over-bound reply is refused by the
 *  service (too-large), never truncated. */
// XAIBO-PROD-580: a tee-on preview is a Connect preview; XAIBO-PROD-732 (V1B-T04c): telemetry previews and applies answer the Connect shapes
const CONNECT_TYPES = ['connectPreview', 'connectApply', 'teePreview', 'telemetryPreview', 'telemetryApply', 'notifyPreview', 'notifyApply', 'mcpPreview'] as const; // XAIBO-PROD-739: notify too; V1C-T09b: mcpPreview
// XAIBO-PROD-730 (V1B-T04a): the otel routes appear in reconcile, removal and Uninstall items (the UI rows are T04c)
export const CONNECT_ROUTES = ['claude-plugin', 'claude-settings-fallback', 'claude-retention', 'claude-tee', 'codex-hooks', 'agy-hooks', 'report-setup', 'claude-otel', 'codex-otel', 'codex-notify', 'codex-mcp', 'agy-mcp', 'claude-mcp-plugin'] as const; // XAIBO-PROD-736; V1C-T09a; V1C-J-C1; V1C-J-E1
export type ConnectRoute = (typeof CONNECT_ROUTES)[number];
export const CONNECT_LIMITS = { steps: 3, diff: 64, value: 16_384, text: 8_192, trust: 8, entries: 8, list: 256 } as const;
export interface ConnectSelections { retention: boolean; tee: boolean }
export interface ConnectDiffLine { pointer: string; new: unknown; replaced?: { type: string; sha256: string } }
/** cli: the plugin step only (XAIBO-PROD-560, part 2b): version, argv with placeholders, write surfaces relative to the profile. */
export interface ConnectStep { route: ConnectRoute; target: string; diff: ConnectDiffLine[]; cli?: { version: string; argv: string[][]; writes: string[] } }
export type ConnectOffer = { offered: true; from: number; to: number; layer: 'user' | 'default' }
  | { offered: false; reason: 'policy' | 'enough' | 'unknown' | 'connected' | 'unverified'; days: number | null };
export type ConnectPreview = { status: 'preview'; previewId: string; profileId: string; ttlMs: number; steps: ConnectStep[]; retention: ConnectOffer | null; trustSteps: string[] };
export type ConnectRefused = { status: 'refused'; code: string };
/** b12: the Claude MCP plugin removal's engine evidence as numbers and a status only (never a label): residue, changes of unknown cause and
 *  kept files counted, whether the pre-install snapshot backed them, and how many labels the engine cut. */
export interface RemovalSummary { residue: number; changes: number; kept: number; evidence: 'complete' | 'missing' | 'truncated'; omitted?: number }
const removalSummary = (s: unknown): boolean => exactKeys(s, isObj(s) && s.omitted !== undefined ? ['residue', 'changes', 'kept', 'evidence', 'omitted'] : ['residue', 'changes', 'kept', 'evidence'])
  && count(s.residue) && count(s.changes) && count(s.kept) && oneOf(['complete', 'missing', 'truncated'] as const, s.evidence) && (s.omitted === undefined || count(s.omitted));
export interface ConnectOutcome {
  status: 'disconnected' | 'partial';
  reverted: { entry: string; route: ConnectRoute; result: 'restored' | 'removed' | 'structural' | 'unchanged'; summary?: RemovalSummary }[];
  conflicts: { entry: string; route: ConnectRoute; pointer: string }[];
  remaining: { entry: string; route: ConnectRoute; reason: string }[];
  code?: string;
}
export type ConnectReply = ConnectPreview | ConnectRefused | { status: 'applied'; entries: string[]; trustSteps: string[] }
  | { status: 'needs-preview'; preview: ConnectPreview | ConnectRefused } | ConnectOutcome;
/** XAIBO-PROD-576 (P6-T10 unit 3; review R1/R4/R5, plan review H1/L4): Disconnect (a profile) and Full Uninstall (profileId
 *  null) are previewed and applied by preview id; cleanup by profile. Items name an entry, its route, the profile it maps to
 *  and its reconcile state (reason: why it is unreadable, e.g. refused for a target outside the writable roots); no path or
 *  value. At most REMOVAL_LIMIT items, the core's own cap. */
export const RECONCILE_STATES = ['connected', 'disconnected-externally', 'drifted', 'pending-recovery', 'unreadable'] as const;
const LEFTOVERS = ['manifest-entry', 'backup', 'plugin-copy', 'marketplace'] as const;
export const REMOVAL_LIMIT = 256;
export interface RemovalItem { entry: string; route: ConnectRoute; profileId: string | null; state: (typeof RECONCILE_STATES)[number]; reason: string | null }
export type RemovalPreview = { status: 'preview'; previewId: string; profileId: string | null; ttlMs: number; items: RemovalItem[] };
export type RemovalReply = RemovalPreview | ConnectRefused | { status: 'needs-preview'; preview: RemovalPreview | ConnectRefused } | ConnectOutcome;
export type CleanupReply = { status: 'preview'; previewId: string; ttlMs: number; items: { entry: string; cleanup: (typeof LEFTOVERS)[number][] }[] }
  | { status: 'cleaned'; removed: string[]; left: string[] } | { status: 'needs-preview' } | { status: 'partial'; removed: string[]; left: string[]; code: string } | ConnectRefused;
/** XAIBO-PROD-613: the lock-clear preview (an opaque id) and the confirmed clear's own reply. */
export type LockClearPreviewReply = { status: 'preview'; previewId: string; ttlMs: number } | ConnectRefused;
export type LockClearReply = { status: 'cleared' } | ConnectRefused;
export type PortRequest = { v: 1; type: 'listSessions'; id: number; cursor: Cursor | null; limit: number }
  /** P5-T17a: the ledger page of at most `limit` (1..12) observed months ending at `end` (null = the latest). */
  | { v: 1; type: 'monthly'; id: number; filter: LedgerFilter; end: string | null; limit: number }
  /** XAIBO-PROD-722 (V1B-T07a): the Compare rows for one filter (design §6.16.1). */
  | { v: 1; type: 'compare'; id: number; filter: CompareFilter }
  /** XAIBO-PROD-724 (V1B-T08a): the estimated category composition of one session (store id). */
  | { v: 1; type: 'categories'; id: number; session: number }
  /** XAIBO-PROD-726 (V1B-T09a): the Tools and skills inspector of one profile. */
  | { v: 1; type: 'inspector'; id: number; profile: string }
  /** P5-T16: Clear usage history (Settings, after the owner's confirmation). */
  | { v: 1; type: 'clearUsage'; id: number }
  /** XAIBO-PROD-590: rescan agents and profiles without a restart; no argument (the service decides what is scanned). */
  | { v: 1; type: 'agentRescan'; id: number }
  /** XAIBO-PROD-597 (P6-T08a slice B): revoke one grant of an imported agent; ids only (it only removes authority). */
  | { v: 1; type: 'grantRevoke'; id: number; agent: string; target: RevokeTarget }
  /** XAIBO-PROD-527 (P5-T18 part 1): history tools and retention/storage settings. */
  | { v: 1; type: 'search'; id: number; query: string; filter: HistoryFilter; cursor: SearchKey | null; limit: number }
  | { v: 1; type: 'purge'; id: number; session: number }
  /** XAIBO-PROD-531 (P5-T18 part 3b-2): one session's history row (row actions, the open session's Keep and purge date). */
  | { v: 1; type: 'historyRow'; id: number; session: number }
  | { v: 1; type: 'suppressed'; id: number; cursor: SuppressedCursor | null; limit: number }
  | { v: 1; type: 'reimport'; id: number; key: string }
  | { v: 1; type: 'retention'; id: number }
  | { v: 1; type: 'setRetention'; id: number; value: RetentionSetting }
  | { v: 1; type: 'storage'; id: number; refresh: boolean }
  /** XAIBO-PROD-568 (P6-T11): Settings > Local prices: the current table, a Validate that switches nothing, a Reload. */
  | { v: 1; type: 'prices'; id: number; op: PriceOp }
  | SignInRequest
  | { v: 1; type: 'integrationPage'; id: number; cursor: IntegrationKey | null; direction: 'next' | 'previous'; limit: number }
  | { v: 1; type: 'integrationDetail'; id: number; key: IntegrationKey }
  | { v: 1; type: 'history'; id: number; filter: HistoryFilter; cursor: HistoryKey | null; limit: number }
  | { v: 1; type: 'projects'; id: number; cursor: number | null; limit: number }
  | { v: 1; type: 'folders'; id: number; project: number; cursor: number | null; limit: number }
  | { v: 1; type: 'overlay'; id: number; op: OverlayOp }
  /** P5-T01c: a page of map groups under parent (null = roots); cursor is the last group of the previous page. */
  | { v: 1; type: 'mapGroups'; id: number; parent: MapGroup | null; cursor: MapGroup | null; limit: number }
  /** P4-T02: the window is visible (live session deltas wanted) or hidden (paused; the renderer resyncs by cursor). */
  | { v: 1; type: 'live'; on: boolean }
  /** P4-T04a: the live-session set (tracked, non-ended, active within 24 h), capped; deltas keep it current. */
  | { v: 1; type: 'liveSet'; id: number }
  /** P4-T04b1: usage scopes; one scope+stream's observations with measured time in [from, to), by keyset cursor. */
  | { v: 1; type: 'usage'; id: number }
  | { v: 1; type: 'usageHistory'; id: number; scope: number; stream: string; from: number; to: number; cursor: HistoryCursor | null; limit: number }
  | { v: 1; type: 'session'; id: number; session: number }
  | { v: 1; type: 'transcript'; id: number; session: number; at: TranscriptAt; limit: number }
  /** call (XAIBO-PROD-446): a tool step's own call id; the slice is then that call's tool_use or tool_result block. */
  | { v: 1; type: 'slice'; id: number; session: number; event: number; part: 'text' | 'reasoning'; offset: number; call?: string }
  | IdPage<'tools'> | IdPage<'subagents'> | IdPage<'files'>
  | { v: 1; type: 'markers'; id: number; session: number; cursor: MCursor | null; limit: number }
  | { v: 1; type: 'cost'; id: number; session: number }
  /** XAIBO-PROD-558 (P6-T03 part 1b): Connect at the renderer trust boundary: a profile id, selections or a preview id only. */
  | { v: 1; type: 'connectPreview'; id: number; profileId: string; selections: ConnectSelections }
  | { v: 1; type: 'connectApply'; id: number; previewId: string }
  | { v: 1; type: 'removalPreview'; id: number; profileId: string | null }
  | { v: 1; type: 'removalApply'; id: number; previewId: string }
  | { v: 1; type: 'cleanupPreview'; id: number; profileId: string }
  | { v: 1; type: 'cleanupApply'; id: number; previewId: string }
  /** XAIBO-PROD-580 (P6-T10 unit 6a, R6): the separate tee, by profile id: on is a tee-only Connect preview (connectApply), off the
   *  removal preview of the profile's tee entry alone (removalApply). */
  | { v: 1; type: 'teePreview'; id: number; profileId: string }
  | { v: 1; type: 'teeRemovalPreview'; id: number; profileId: string }
  /** XAIBO-PROD-732 (V1B-T04c): OTel telemetry by profile id: a preview (replace: the owner's explicit choice to replace an existing
   *  exporter), its apply by preview id, and the removal preview of the profile's telemetry entry alone (removalApply). */
  | { v: 1; type: 'telemetryPreview'; id: number; profileId: string; replace: boolean }
  | { v: 1; type: 'telemetryApply'; id: number; previewId: string }
  | { v: 1; type: 'telemetryRemovalPreview'; id: number; profileId: string }
  /** XAIBO-PROD-739 (V1B-T06c2): the Codex notify wrapper by profile id: a preview, its apply by preview id (never a confirmed flag: main's
   *  confirmation alone runs a real profile's apply), and the removal preview of the profile's notify entry alone (removalApply). */
  | { v: 1; type: 'notifyPreview'; id: number; profileId: string }
  | { v: 1; type: 'notifyApply'; id: number; previewId: string }
  | { v: 1; type: 'notifyRemovalPreview'; id: number; profileId: string }
  /** V1C-T09b (record G): Xaibo MCP by profile id: an opt-in preview with the proposed access (applied only through main, kind mcp), Revoke
   *  at the revision read, the removal preview of the profile's codex-mcp entry, and grant candidate pages. */
  | { v: 1; type: 'mcpPreview'; id: number; profileId: string; access: McpAccessWire }
  | { v: 1; type: 'mcpRevoke'; id: number; profileId: string; revision: number }
  | { v: 1; type: 'mcpRemovalPreview'; id: number; profileId: string }
  | { v: 1; type: 'mcpCandidates'; id: number; list: McpCandidateList; cursor: string | null; filter: string | null }
  /** V1C-T09c: the saved grant in pages (one revision) and a proposed change at the revision read (narrowing saves; widening answers a
   *  proposal id that only main's confirmation commits, kind mcp-grant). */
  | { v: 1; type: 'mcpGrant'; id: number; profileId: string; cursor: string | null }
  | { v: 1; type: 'mcpPropose'; id: number; profileId: string; revision: number; access: McpAccessWire }
  /** XAIBO-PROD-613: a preview of clearing the stale operation lock (nothing else is sent; main alone confirms kind lock-clear). */
  | { v: 1; type: 'lockClearPreview'; id: number }
  /** XAIBO-PROD-622: Remove provisional row (no reply: the provisional push follows). */
  | { v: 1; type: 'removeProvisional'; key: string };
export type PortMessage =
  | { v: 1; type: (typeof CONNECT_TYPES)[number]; id: number; result: ConnectReply }
  | { v: 1; type: 'removalPreview' | 'removalApply' | 'teeRemovalPreview' | 'telemetryRemovalPreview' | 'notifyRemovalPreview' | 'mcpRemovalPreview'; id: number; result: RemovalReply }
  | { v: 1; type: 'mcpRevoke'; id: number; result: McpRevokeReply }
  | { v: 1; type: 'mcpCandidates'; id: number; result: McpCandidatesReply }
  | { v: 1; type: 'mcpGrant'; id: number; result: McpGrantPageReply }
  | { v: 1; type: 'mcpPropose'; id: number; result: McpProposeReply }
  | { v: 1; type: 'cleanupPreview' | 'cleanupApply'; id: number; result: CleanupReply }
  | { v: 1; type: 'lockClearPreview'; id: number; result: LockClearPreviewReply }
  // P5-T17a: failed = the store could not answer (the renderer offers Retry), never an empty ledger
  | ({ v: 1; type: 'monthly'; id: number; failed?: true } & LedgerPage)
  /** XAIBO-PROD-722: failed = no answer (busy, timeout or the store): rows empty, the renderer offers Retry. */
  | { v: 1; type: 'compare'; id: number; asOf: number; rows: CompareRow[]; failed?: true }
  /** XAIBO-PROD-724: generation/used identify the reading the rows belong to; failed = no answer (rows empty, Retry). */
  | { v: 1; type: 'categories'; id: number; session: number; generation: number | null; used: number | null; state: CategoryState; rows: CategoryRow[]; remainder: CategoryRemainder | null; failed?: true }
  | { v: 1; type: 'inspector'; id: number; profile: string; agent: string | null; readAt: number | null; items: InspectorItem[]; gaps: InspectorGap[]; placeholder: InspectorPlaceholder | null; truncated: boolean; failed?: true }
  | { v: 1; type: 'clearUsage'; id: number; result: ClearUsageResult }
  | { v: 1; type: 'agentRescan'; id: number; result: RescanResult }
  | { v: 1; type: 'grantRevoke'; id: number; result: RevokeResult }
  | { v: 1; type: 'catalogImport'; result: CatalogImportResult }
  /** capped (Gate 5 round 2 B): the bounded scan stopped before the page filled; results may be incomplete, next continues. */
  | { v: 1; type: 'search'; id: number; hits: SearchHit[]; next: SearchKey | null; failed?: true; capped?: true }
  | { v: 1; type: 'purge'; id: number; result: PurgeResult }
  /** row null = no such session (gone: purged); failed (row null) = the store could not answer (keep the record, Retry). */
  | { v: 1; type: 'historyRow'; id: number; row: HistoryRow | null; failed?: true }
  | { v: 1; type: 'suppressed'; id: number; rows: SuppressedRow[]; next: SuppressedCursor | null; failed?: true }
  | { v: 1; type: 'reimport'; id: number; result: ReimportResult }
  /** setting null = the stored value is unreadable (no session retention runs on it). */
  | { v: 1; type: 'retention'; id: number; setting: RetentionSetting | null; lastRunAt: number | null }
  | { v: 1; type: 'setRetention'; id: number; result: SaveRetentionResult }
  | { v: 1; type: 'storage'; id: number; report: StorageReport | null; failed?: true }
  /** view null = the service has no prices (a bundled-list build error); check is set only by validate. */
  | { v: 1; type: 'prices'; id: number; view: PriceView | null; check: PriceCheck | null }
  /** XAIBO-PROD-572: view null for profile-not-found, read-only, unavailable and failed. */
  | { v: 1; type: 'signIn'; id: number; code: SignInReplyCode; view: SignInView | null }
  | { v: 1; type: 'integrationPage'; id: number; result: IntegrationPageResult }
  | { v: 1; type: 'integrationDetail'; id: number; result: IntegrationDetailResult }
  | { v: 1; type: 'history'; id: number; rows: HistoryRow[]; next: HistoryKey | null; failed?: true }
  | { v: 1; type: 'projects'; id: number; projects: Named[]; next: number | null; failed?: true }
  | { v: 1; type: 'folders'; id: number; folders: Named[]; next: number | null; failed?: true }
  | { v: 1; type: 'overlay'; id: number; result: OverlayResult }
  | { v: 1; type: 'mapGroups'; id: number; groups: MapNode[]; next: MapGroup | null; failed?: true }
  | { v: 1; type: 'cost'; id: number; cost: CostDetail | null }
  | { v: 1; type: 'session'; id: number; detail: SessionDetail | null }
  | { v: 1; type: 'transcript'; id: number; items: TranscriptItem[]; prev: TCursor | null; next: TCursor | null }
  | { v: 1; type: 'slice'; id: number; text: string; next: number | null }
  | { v: 1; type: 'tools'; id: number; calls: ToolItem[]; next: number | null }
  | { v: 1; type: 'subagents'; id: number; subagents: SubagentItem[]; next: number | null }
  | { v: 1; type: 'files'; id: number; touches: FileItem[]; next: number | null }
  // XAIBO-PROD-454: failed = the store could not answer (the renderer shows Retry), never an empty page
  | { v: 1; type: 'markers'; id: number; markers: ModelMarker[]; next: MCursor | null; failed?: true }
  | { v: 1; type: 'page'; id: number; rows: SessionRow[]; next: Cursor | null }
  | { v: 1; type: 'liveSet'; id: number; rows: SessionRow[]; more: boolean }
  | { v: 1; type: 'usage'; id: number; scopes: UsageScope[]; profiles: UsageProfile[] }
  | { v: 1; type: 'usageHistory'; id: number; records: UsageRecord[]; next: HistoryCursor | null }
  // coalesced deltas: current rows of changed sessions; delta only with XAIBO_PERF_TRACE=1 (the renderer acks its paint)
  | { v: 1; type: 'sessions'; rows: SessionRow[]; delta?: number }
  // P4-T10c1: too many sessions changed in one window for a delta; reload the list and live set by cursor
  | { v: 1; type: 'resync' }
  | { v: 1; type: 'agents'; agents: AgentStatus[] | null } // null while detection runs
  | { v: 1; type: 'coverage'; banners: Banner[] }
  /** XAIBO-PROD-622: the provisional launch rows (on connect and each change); bound: rows evidence just replaced, once. */
  | { v: 1; type: 'provisional'; rows: ProvisionalRow[]; bound: { key: string; session: number }[] };

function parseCursor(x: unknown): Cursor | null | undefined { // undefined = invalid
  if (x === null) return null;
  return isObj(x) && count(x.id) && timeOrNull(x.lastActivity) ? { lastActivity: x.lastActivity, id: x.id } : undefined;
}

/** XAIBO-PROD-709: a bounded local identifier (1-128 chars, no NUL); absent stays absent. */
const rowId = (v: unknown) => v === undefined || (typeof v === 'string' && v.length > 0 && v.length <= 128 && !v.includes('\0'));
export function parseSessionRow(x: unknown): SessionRow | null {
  if (!isObj(x)) return null;
  const r = x;
  if (!rowId(r.nativeId) || !rowId(r.profileId)) return null; // XAIBO-PROD-709 (T05b review M5)
  if (!count(r.id) || !text(r.agent, 64) || !textOrNull(r.entrypoint) || !textOrNull(r.cwd) || !textOrNull(r.title)) return null;
  if (!(r.origin === null || text(r.origin, 64)) || !boolOrNull(r.interactive) || !text(r.model)) return null;
  if (!timeOrNull(r.lastActivity) || typeof r.drift !== 'boolean' || typeof r.compressed !== 'boolean' || !count(r.quarantined)) return null;
  const live = r.live === null ? null : parseLive(r.live);
  if (live === undefined || !(r.contextPct === null || (Number.isFinite(r.contextPct) && (r.contextPct as number) >= 0 && (r.contextPct as number) <= 100))) return null;
  if (!(r.costUsd === null || (Number.isFinite(r.costUsd) && (r.costUsd as number) >= 0)) || !oneOf(COSTS, r.costCoverage)) return null;
  if (!(r.tokens === null || count(r.tokens)) || typeof r.tokensComplete !== 'boolean') return null;
  if (r.excerpt !== undefined && !textOrNull(r.excerpt)) return null;
  const n = r.native;
  if (n !== undefined && !(isObj(n) && typeof n.available === 'boolean' && typeof n.archived === 'boolean')) return null;
  return { id: r.id, agent: r.agent, entrypoint: r.entrypoint, origin: r.origin, interactive: r.interactive, model: r.model, cwd: r.cwd, title: r.title,
    ...(r.excerpt !== undefined ? { excerpt: r.excerpt } : {}), ...(isObj(n) ? { native: { available: n.available as boolean, archived: n.archived as boolean } } : {}), lastActivity: r.lastActivity, drift: r.drift, compressed: r.compressed, quarantined: r.quarantined,
    live, contextPct: r.contextPct as number | null, costUsd: r.costUsd as number | null, costCoverage: r.costCoverage, tokens: r.tokens as number | null, tokensComplete: r.tokensComplete,
    ...(r.nativeId !== undefined ? { nativeId: r.nativeId as string } : {}), ...(r.profileId !== undefined ? { profileId: r.profileId as string } : {}) };
}

function parseLive(x: unknown): LiveStatus | undefined { // undefined = invalid
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return undefined;
  const l = x as Msg;
  if (!oneOf(LIFECYCLES, l.lifecycle) || !oneOf(CONFIDENCES, l.confidence) || !oneOf(HEALTHS, l.health)) return undefined;
  if (!(l.reason === null || oneOf(REASONS, l.reason)) || !(l.outcome === null || oneOf(OUTCOMES, l.outcome))) return undefined;
  const f = l.findings;
  if (!Array.isArray(f) || !f.every((r) => oneOf(RULES, r)) || new Set(f).size !== f.length || !timeOrNull(l.since)) return undefined;
  return { lifecycle: l.lifecycle, confidence: l.confidence, health: l.health, reason: l.reason, outcome: l.outcome, findings: [...f] as LiveStatus['findings'], since: l.since };
}

const agentOk = (x: unknown): x is string => text(x, 32) && AGENT_ID.test(x);
function parseBanner(x: unknown): Banner | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const b = x as Msg;
  switch (b.kind) {
    case 'hook-gap':
      if (!oneOf(GAP_REASONS, b.reason) || !(b.agent === null || agentOk(b.agent)) || !(b.count === null || count(b.count))) return null;
      return timeOrNull(b.from) && timeOrNull(b.to) ? { kind: 'hook-gap', reason: b.reason, agent: b.agent, count: b.count, from: b.from, to: b.to } : null;
    case 'disk-full': return { kind: 'disk-full' };
    case 'hooks-blocked': return agentOk(b.agent) && oneOf(['blocked', 'unknown'] as const, b.state) ? { kind: 'hooks-blocked', agent: b.agent, state: b.state } : null;
    case 'awaiting-trust': {
      const s = b.steps;
      if (!agentOk(b.agent) || !Array.isArray(s) || s.length > MAX_STEPS || !s.every((t) => text(t, 4096))) return null;
      return { kind: 'awaiting-trust', agent: b.agent, steps: [...s] as string[] };
    }
    default: return null;
  }
}

function parseRows(x: unknown): SessionRow[] | null {
  if (!Array.isArray(x)) return null;
  const rows = x.map(parseSessionRow);
  return rows.every((r) => r !== null) ? (rows as SessionRow[]) : null;
}

function parseAgent(x: unknown): AgentStatus | null {
  if (!isObj(x)) return null;
  const a = x;
  if (!text(a.agent) || !AGENT_ID.test(a.agent) || !text(a.name, 128) || !oneOf(['detected', 'not-detected'] as const, a.state)) return null;
  return a.version === null || text(a.version, 64) ? { agent: a.agent, name: a.name, state: a.state, version: a.version } : null;
}

const finite = (x: unknown): x is number => Number.isFinite(x);
const numOrNull = (x: unknown, ok: (n: number) => boolean) => x === null || (finite(x) && ok(x));
const percentOk = (n: number) => n >= 0 && n <= 10_000; // the service's stored bound (spend above 100 % is kept)
/** A `{ <key>, id }` keyset cursor: null stays null, an invalid one is undefined; a fresh object, never `x` itself. */
const keyset = <K extends string>(key: K, keyOk: (v: unknown) => v is number, idOk: (v: unknown) => v is number) =>
  (x: unknown): ({ [P in K]: number } & { id: number }) | null | undefined => {
    if (x === null) return null;
    return isObj(x) && keyOk(x[key]) && idOk(x.id) ? ({ [key]: x[key], id: x.id } as { [P in K]: number } & { id: number }) : undefined;
  };
const safeInt = (x: unknown): x is number => Number.isSafeInteger(x);
const parseHistoryCursor = keyset('measuredAt', finite, count);
function parseCredits(x: unknown): Credits | null | undefined {
  if (x === null) return null;
  if (!isObj(x) || !boolOrNull(x.hasCredits) || !boolOrNull(x.unlimited) || !(x.balance === null || text(x.balance, 32))) return undefined;
  return { hasCredits: x.hasCredits, unlimited: x.unlimited, balance: x.balance };
}
function parseScope(x: unknown): UsageScope | null {
  if (!isObj(x) || !(x.scope === null || count(x.scope)) || !agentOk(x.agent) || !text(x.profile, 4097) || !boolOrNull(x.verified)) return null;
  if (!(x.stream === null || text(x.stream, MAX_STREAM)) || !(x.plan === null || text(x.plan, 32))) return null;
  if (!numOrNull(x.windowMinutes, (n) => Number.isSafeInteger(n) && n > 0) || !numOrNull(x.usedPercent, percentOk) || !timeOrNull(x.resetsAt)) return null;
  if (!timeOrNull(x.asOf) || !timeOrNull(x.firstObservedAt) || !timeOrNull(x.measuredAt)) return null;
  if (!(x.unavailable === null || oneOf(['passive', 'no-observation'] as const, x.unavailable))) return null;
  const credits = parseCredits(x.credits);
  if (credits === undefined) return null;
  // XAIBO-PROD-582: identity and the scope's own sign-in generation and boundary
  const b = x.boundary;
  const boundary = b === null ? null : exactKeys(b, ['method', 'at', 'reason']) && oneOf(SIGN_IN_METHODS, b.method) && Number.isSafeInteger(b.at) && oneOf(['method', 'declared-account'] as const, b.reason)
    ? { method: b.method, at: b.at as number, reason: b.reason } : undefined;
  if (!profileKey(x.profileId) || !(x.generation === null || (Number.isSafeInteger(x.generation) && (x.generation as number) >= 0 && (x.generation as number) <= 256)) || boundary === undefined) return null;
  return { profileId: x.profileId, generation: x.generation as number | null, boundary, scope: x.scope, agent: x.agent, profile: x.profile, verified: x.verified, stream: x.stream, windowMinutes: x.windowMinutes as number | null,
    usedPercent: x.usedPercent as number | null, resetsAt: x.resetsAt, plan: x.plan, credits, asOf: x.asOf, firstObservedAt: x.firstObservedAt,
    measuredAt: x.measuredAt, unavailable: x.unavailable };
}
export const PROFILE = /^[A-Za-z0-9._-]{1,128}$/; // may reach keys and paths downstream (security review 379 #9)
/** A profile key that is safe as a path segment: PROFILE, never `.` or `..` (hook-protocol.ts re-exports both). */
export const isProfileKey = (k: string): boolean => PROFILE.test(k) && k !== '.' && k !== '..';
const profileKey = (x: unknown): x is string => typeof x === 'string' && isProfileKey(x);
function parseUsageProfile(x: unknown): UsageProfile | null {
  if (!exactKeys(x, ['profileId', 'agent', 'label', 'signIn', 'consumption', 'consumptionLimited']) || typeof x.consumptionLimited !== 'boolean' || !profileKey(x.profileId) || !agentOk(x.agent) || !text(x.label, 4097)) return null;
  const signIn = x.signIn === null ? null : parseSignInView(x.signIn);
  if (signIn === undefined || (signIn && signIn.profileId !== x.profileId)) return null;
  const consumption = all(x.consumption, 64, parseConsumption);
  return consumption ? { profileId: x.profileId, agent: x.agent, label: x.label, signIn, consumption, consumptionLimited: x.consumptionLimited as boolean } : null;
}
function parseConsumption(x: unknown): UsageConsumption | null {
  if (!exactKeys(x, ['generation', 'scope', 'tokens', 'estimatedUsd', 'coverage', 'from', 'to', 'limited'])) return null;
  const t = (v: unknown) => v === null || Number.isSafeInteger(v);
  const ok = Number.isSafeInteger(x.generation) && (x.generation as number) >= 0 && (x.generation as number) <= 256 && (x.scope === null || count(x.scope))
    && (x.tokens === null || count(x.tokens)) && (x.estimatedUsd === null || (finite(x.estimatedUsd) && (x.estimatedUsd as number) >= 0))
    && oneOf(['full', 'partial'] as const, x.coverage) && t(x.from) && t(x.to) && (x.from === null) === (x.to === null)
    && (x.from === null || (x.from as number) <= (x.to as number)) && typeof x.limited === 'boolean';
  return ok ? { generation: x.generation as number, scope: x.scope as number | null, tokens: x.tokens as number | null, estimatedUsd: x.estimatedUsd as number | null,
    coverage: x.coverage as 'full' | 'partial', from: x.from as number | null, to: x.to as number | null, limited: x.limited as boolean } : null;
}
function parseRecord(x: unknown): UsageRecord | null {
  if (!isObj(x) || !count(x.id) || !oneOf(['sample', 'transition'] as const, x.kind) || !finite(x.measuredAt) || typeof x.sourceTimeKnown !== 'boolean') return null;
  if (!numOrNull(x.usedPercent, percentOk) || !numOrNull(x.windowMinutes, (n) => Number.isSafeInteger(n) && n > 0) || !timeOrNull(x.resetsAt)) return null;
  return { id: x.id, kind: x.kind, measuredAt: x.measuredAt, usedPercent: x.usedPercent as number | null, windowMinutes: x.windowMinutes as number | null,
    resetsAt: x.resetsAt, sourceTimeKnown: x.sourceTimeKnown };
}
const all = <T>(xs: unknown, max: number, parse: (x: unknown) => T | null): T[] | null => {
  if (!Array.isArray(xs) || xs.length > max) return null;
  const out = xs.map(parse);
  return out.every((v) => v !== null) ? (out as T[]) : null;
};

const positive = (x: unknown): x is number => count(x) && x > 0;
const limitOk = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 1;
const parseTCursor = keyset('seq', safeInt, positive);
function parseAt(x: unknown): TranscriptAt | null {
  if (x === 'first' || x === 'latest') return x;
  if (!isObj(x) || Object.keys(x).length !== 1) return null;
  const after = Object.hasOwn(x, 'after');
  const c = parseTCursor(after ? x.after : x.before);
  if (!c) return null;
  return after ? { after: c } : Object.hasOwn(x, 'before') ? { before: c } : null;
}
function parseItem(x: unknown): TranscriptItem | null {
  if (!isObj(x) || !positive(x.event) || !Number.isSafeInteger(x.seq) || !timeOrNull(x.ts) || !oneOf(ITEM_KINDS, x.kind)) return null;
  if (!(x.preview === null || text(x.preview, PREVIEW_BYTES)) || !count(x.length) || typeof x.reasoning !== 'boolean') return null;
  if (!callIdOk(x.callId)) return null;
  return { event: x.event, seq: x.seq as number, ts: x.ts, kind: x.kind, preview: x.preview, length: x.length, reasoning: x.reasoning, callId: x.callId };
}
function parseDetail(x: unknown): SessionDetail | null | undefined { // undefined = invalid
  if (x === null) return null;
  if (!isObj(x)) return undefined;
  const row = parseSessionRow(x.row);
  const coverage = all(x.coverage, COVERAGE_CODES.length, (c) => (oneOf(COVERAGE_CODES, c) ? c : null));
  const context = x.context === null ? null : parseContext(x.context);
  const expires = x.nativeExpiresAt;
  // review L3: a time the renderer's Date can show (0 .. 8.64e15 ms)
  if (expires !== undefined && !(expires === null || (typeof expires === 'number' && expires >= 0 && expires <= 8.64e15))) return undefined;
  const limits = x.limits;
  if (limits !== undefined && !(Array.isArray(limits) && limits.length <= 4 && limits.every((l) => typeof l === 'string' && l.length <= 256))) return undefined;
  return row && coverage && context !== undefined ? { row, coverage, context, ...(expires !== undefined ? { nativeExpiresAt: expires } : {}), ...(limits !== undefined ? { limits: [...limits as string[]] } : {}) } : undefined;
}
const CONTEXT_KEYS = ['generation', 'used', 'window', 'basis', 'source', 'asOf', 'observedAt'];
export function parseContext(x: unknown): ContextReading | undefined {
  if (!exactKeys(x, CONTEXT_KEYS)) return undefined;
  if (!count(x.generation) || !(x.used === null || count(x.used)) || !(x.window === null || count(x.window))) return undefined;
  if (!oneOf(WINDOW_BASES, x.basis) || !oneOf(CONTEXT_SOURCES, x.source) || !timeOrNull(x.asOf) || !Number.isFinite(x.observedAt)) return undefined;
  if ((x.window === null) !== (x.basis === 'unavailable')) return undefined; // review M1: no meter for a window called unavailable
  return { generation: x.generation, used: x.used, window: x.window, basis: x.basis, source: x.source, asOf: x.asOf, observedAt: x.observedAt as number };
}

// XAIBO-PROD-417: cost breakdown reply; exact key sets at every level, fixed names, finite non-negative numbers.
export const exactKeys = (x: unknown, keys: string[]): x is Msg => isObj(x) && Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
/** XAIBO-PROD-726: one inspector facet, item, gap or placeholder. */
function parseFacet(x: unknown): InspectorFacet | null {
  if (exactKeys(x, ['state', 'source', 'scope', 'at']) && x.state === 'observed' && oneOf(INSPECTOR_SOURCES, x.source) && x.scope === 'profile' && count(x.at)) {
    return { state: 'observed', source: x.source, scope: 'profile', at: x.at };
  }
  return exactKeys(x, ['state', 'reason']) && x.state === 'unknown' && oneOf(INSPECTOR_REASONS, x.reason) ? { state: 'unknown', reason: x.reason } : null;
}
function parseInspectorItem(x: unknown): InspectorItem | null {
  if (!exactKeys(x, ['kind', 'name', 'configured', 'loaded', 'called']) || !oneOf(INSPECTOR_KINDS, x.kind) || !inspectorName(x.name)) return null;
  const configured = parseFacet(x.configured), loaded = parseFacet(x.loaded), called = parseFacet(x.called);
  return configured && loaded && called ? { kind: x.kind, name: x.name, configured, loaded, called } : null;
}
const parseInspectorGap = (x: unknown): InspectorGap | null =>
  (exactKeys(x, ['source', 'reason']) && oneOf(INSPECTOR_GAP_SOURCES, x.source) && oneOf(INSPECTOR_GAP_REASONS, x.reason) ? { source: x.source, reason: x.reason } : null);
const parsePlaceholder = (x: unknown): InspectorPlaceholder | null =>
  (exactKeys(x, ['configured', 'loaded', 'called']) && oneOf(INSPECTOR_REASONS, x.configured) && oneOf(INSPECTOR_REASONS, x.loaded) && oneOf(INSPECTOR_REASONS, x.called)
    ? { configured: x.configured, loaded: x.loaded, called: x.called } : null);
/** XAIBO-PROD-724: one category row at its fixed position. */
function parseCategoryRow(r: unknown, id: CategoryId): CategoryRow | null {
  if (!exactKeys(r, ['id', 'tokens', 'reason']) || r.id !== id || !(r.tokens === null || count(r.tokens)) || !(r.reason === null || oneOf(CATEGORY_REASONS, r.reason))) return null;
  return { id, tokens: r.tokens, reason: r.reason };
}
const usd = (x: unknown): x is number | null => x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0);
export const COST_CODE = /^[a-z0-9_-]{1,48}$/;
const code = (x: unknown) => (typeof x === 'string' && COST_CODE.test(x) ? x : null);
function parseComponent(x: unknown): CostComponent | null {
  if (!exactKeys(x, ['name', 'tokens', 'missing', 'unpriced', 'rate', 'rateVaries', 'usd']) || !oneOf(COST_COMPONENTS, x.name)) return null;
  if (!(x.tokens === null || count(x.tokens)) || !count(x.missing) || !count(x.unpriced) || !usd(x.rate) || typeof x.rateVaries !== 'boolean' || !usd(x.usd)) return null;
  return { name: x.name, tokens: x.tokens, missing: x.missing, unpriced: x.unpriced, rate: x.rate, rateVaries: x.rateVaries, usd: x.usd };
}
function parseGroup(x: unknown): CostGroup | null {
  if (!exactKeys(x, ['model', 'revision', 'basis', 'requests', 'priced', 'from', 'to', 'components'])) return null;
  if (!text(x.model, MAX_TEXT) || !(x.revision === null || positive(x.revision)) || !(x.basis === 'token_table' || x.basis === 'owner_fallback')) return null;
  const components = all(x.components, COST_COMPONENTS.length, parseComponent);
  if (!components || !count(x.requests) || !count(x.priced) || x.priced > x.requests || !timeOrNull(x.from) || !timeOrNull(x.to)) return null;
  if (new Set(components.map((c) => c.name)).size !== components.length) return null; // review L7
  return { model: x.model, revision: x.revision, basis: x.basis, requests: x.requests, priced: x.priced, from: x.from, to: x.to, components };
}
function parseRevision(x: unknown): PriceRevisionInfo | null {
  if (!exactKeys(x, ['id', 'label', 'pricesAsOf', 'source', 'references']) || !positive(x.id) || !text(x.label, REFERENCE_MAX)) return null;
  if (!(x.pricesAsOf === null || text(x.pricesAsOf, 64)) || !(x.source === 'bundled' || x.source === 'override')) return null;
  const references = all(x.references, MAX_REFERENCES, (r) => (text(r, REFERENCE_MAX) ? r : null));
  return references ? { id: x.id, label: x.label, pricesAsOf: x.pricesAsOf, source: x.source, references } : null;
}
export function parseCost(x: unknown): CostDetail | undefined {
  if (!exactKeys(x, ['amountUsd', 'basis', 'coverage', 'reportedUsd', 'requests', 'priced', 'gaps', 'reasons', 'groups', 'more', 'revisions'])) return undefined;
  if (!usd(x.amountUsd) || !(x.basis === 'agent_reported' || x.basis === 'token_table') || !oneOf(COSTS, x.coverage) || !usd(x.reportedUsd)) return undefined;
  if (!count(x.requests) || !count(x.priced) || x.priced > x.requests || typeof x.more !== 'boolean') return undefined;
  const gaps = all(x.gaps, MAX_COST_CODES, code), reasons = all(x.reasons, MAX_COST_CODES, code);
  const groups = all(x.groups, MAX_COST_GROUPS, parseGroup), revisions = all(x.revisions, MAX_COST_GROUPS, parseRevision);
  if (!gaps || !reasons || !groups || !revisions) return undefined;
  return { amountUsd: x.amountUsd, basis: x.basis, coverage: x.coverage, reportedUsd: x.reportedUsd, requests: x.requests, priced: x.priced,
    gaps, reasons, groups, more: x.more, revisions };
}

const idOrNull = (x: unknown): x is number | null => x === null || positive(x);
const label = (x: unknown): x is string => text(x, MAX_LABEL) && x !== '';
const labelOrNull = (x: unknown): x is string | null => x === null || label(x);
const callIdOk = (x: unknown): x is string | null => x === null || (text(x, MAX_CALL_ID) && x !== '');
const parseMCursor = keyset('ts', safeInt, positive);
function parseTool(x: unknown): ToolItem | null {
  if (!isObj(x) || !positive(x.call) || !callIdOk(x.callId) || !labelOrNull(x.tool) || !idOrNull(x.argsEvent) || !idOrNull(x.resultEvent)) return null;
  const s = x.sources;
  if (!Array.isArray(s) || s.length > MAX_SOURCES || !s.every((v) => text(v, MAX_SOURCE) && v !== '')) return null;
  if (!timeOrNull(x.ts) || !(x.durationMs === null || count(x.durationMs)) || !(x.approval === null || oneOf(APPROVALS, x.approval)) || !boolOrNull(x.error)) return null;
  return { call: x.call, callId: x.callId, tool: x.tool, sources: [...s] as string[], argsEvent: x.argsEvent, resultEvent: x.resultEvent, ts: x.ts,
    durationMs: x.durationMs as number | null, approval: x.approval, error: x.error };
}
function parseSubagent(x: unknown): SubagentItem | null {
  if (!isObj(x) || !positive(x.id) || !label(x.nativeId) || !labelOrNull(x.agentType) || !label(x.model) || !timeOrNull(x.start) || !timeOrNull(x.end)) return null;
  if (!count(x.records) || !(x.lifecycle === null || oneOf(SUB_LIFECYCLES, x.lifecycle))) return null;
  return { id: x.id, nativeId: x.nativeId, agentType: x.agentType, model: x.model, start: x.start, end: x.end, records: x.records, lifecycle: x.lifecycle };
}
function parseTouch(x: unknown): FileItem | null {
  if (!isObj(x) || !text(x.path, 4096) || x.path === '' || !oneOf(TOUCH_KINDS, x.kind) || !callIdOk(x.callId) || !positive(x.call)) return null;
  return { path: x.path, kind: x.kind, callId: x.callId, call: x.call };
}
function parseMarker(x: unknown): ModelMarker | null {
  return isObj(x) && positive(x.turn) && Number.isSafeInteger(x.ts) && label(x.model) ? { turn: x.turn, ts: x.ts as number, model: x.model } : null;
}

const pageLimit = (x: unknown): x is number => limitOk(x) && x <= MAX_ITEMS;
function parseHistoryKey(x: unknown): HistoryKey | null | undefined { // undefined = invalid
  if (x === null) return null;
  return exactKeys(x, ['pinned', 'lastActivity', 'id']) && typeof x.pinned === 'boolean' && timeOrNull(x.lastActivity) && positive(x.id)
    ? { pinned: x.pinned, lastActivity: x.lastActivity, id: x.id } : undefined;
}
const OPTIONAL_FILTER_KEYS = ['group', 'cwd', 'from', 'to', 'state', 'model'] as const;
const msOk = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
function parseFilter(x: unknown): HistoryFilter | null {
  const present = isObj(x) ? OPTIONAL_FILTER_KEYS.filter((k) => Object.hasOwn(x, k)) : [];
  if (!exactKeys(x, ['mode', 'agent', 'project', 'folder', ...present]) || !oneOf(HISTORY_MODES, x.mode)) return null;
  const has = (k: (typeof OPTIONAL_FILTER_KEYS)[number]) => present.includes(k);
  const group = has('group') ? parseMapGroup(x.group) : undefined;
  if (group === null || !((x.agent === null || agentOk(x.agent)) && idOrNull(x.project) && idOrNull(x.folder))) return null;
  // XAIBO-PROD-554: strict shapes; a date range needs both ends in order
  if (has('cwd') && !(text(x.cwd, CWD_FILTER_MAX) && x.cwd !== '')) return null;
  if (has('from') !== has('to') || (has('from') && !(msOk(x.from) && msOk(x.to) && x.from <= x.to))) return null;
  if (has('state') && !oneOf(HISTORY_STATES, x.state)) return null;
  if (has('model') && !(text(x.model, MAX_MODEL) && x.model !== '')) return null;
  return { mode: x.mode, agent: x.agent, project: x.project, folder: x.folder, ...(group ? { group } : {}),
    ...(has('cwd') ? { cwd: x.cwd as string } : {}), ...(has('from') ? { from: x.from as number, to: x.to as number } : {}),
    ...(has('state') ? { state: x.state as HistoryFilter['state'] } : {}), ...(has('model') ? { model: x.model as string } : {}) };
}
const keyText = (x: unknown): x is string => text(x) && x !== '';
/** Exact shapes only; a group with neither project nor place names nothing and is refused. */
function parseMapGroup(x: unknown): MapGroup | null {
  if (!exactKeys(x, ['project', 'at']) || !idOrNull(x.project)) return null;
  const a = x.at;
  let at: MapAt | null;
  if (a === null) at = null;
  else if (exactKeys(a, ['repo', 'worktree']) && keyText(a.repo) && (a.worktree === null || keyText(a.worktree))) at = { repo: a.repo, worktree: a.worktree };
  else if (exactKeys(a, ['cwd']) && (a.cwd === null || keyText(a.cwd))) at = { cwd: a.cwd };
  else return null;
  return x.project === null && at === null ? null : { project: x.project, at };
}
const groupOrNull = (x: unknown): MapGroup | null | undefined => (x === null ? null : parseMapGroup(x) ?? undefined); // undefined = invalid
function parseMapNode(x: unknown): MapNode | null {
  if (!exactKeys(x, ['group', 'project', 'reasons', 'sessions', 'live', 'agents'])) return null;
  const group = parseMapGroup(x.group), project = x.project === null ? null : parseNamed(x.project);
  const reasons = all(x.reasons, REPO_REASONS.length + 1, (r) => (r === null ? { r } : oneOf(REPO_REASONS, r) ? { r } : null));
  const agents = x.agents === null ? null : all(x.agents, 32, (a) => (agentOk(a) ? a : null));
  if (!group || (x.project !== null && !project) || !reasons || (x.agents !== null && !agents)) return null;
  if (!(x.sessions === null || count(x.sessions)) || !(x.live === null || count(x.live))) return null;
  return { group, project, reasons: reasons.map((v) => v.r), sessions: x.sessions, live: x.live, agents };
}
const nameOk = (x: unknown): x is string => text(x, NAME_MAX);
/** Exact shapes only: an extra key (e.g. a smuggled agent or native id) voids the op. */
function parseOp(x: unknown): OverlayOp | null {
  if (!isObj(x)) return null;
  const keys = (...k: string[]) => exactKeys(x, ['kind', ...k]);
  switch (x.kind) {
    case 'pin': case 'archive': case 'trash': case 'keep': return keys('session', 'on') && positive(x.session) && typeof x.on === 'boolean' ? { kind: x.kind, session: x.session, on: x.on } : null;
    case 'move': return keys('session', 'project', 'folder') && positive(x.session) && idOrNull(x.project) && idOrNull(x.folder)
      ? { kind: 'move', session: x.session, project: x.project, folder: x.folder } : null;
    case 'newProject': return keys('name') && nameOk(x.name) ? { kind: 'newProject', name: x.name } : null;
    case 'newFolder': return keys('project', 'name') && positive(x.project) && nameOk(x.name) ? { kind: 'newFolder', project: x.project, name: x.name } : null;
    case 'confirmLabel': return keys('session') && positive(x.session) ? { kind: 'confirmLabel', session: x.session } : null;
    default: return null;
  }
}
const parseNamed = (x: unknown): Named | null => (isObj(x) && positive(x.id) && nameOk(x.name) && x.name !== '' ? { id: x.id, name: x.name } : null);
function parseHistoryRow(x: unknown): HistoryRow | null {
  const row = parseSessionRow(x);
  if (!row || !isObj(x) || typeof x.pinned !== 'boolean' || !timeOrNull(x.archivedAt) || !timeOrNull(x.trashedAt) || !timeOrNull(x.trashPurgeAt)) return null;
  if (typeof x.keep !== 'boolean' || !timeOrNull(x.purgeAt)) return null;
  const project = x.project === null ? null : parseNamed(x.project), folder = x.folder === null ? null : parseNamed(x.folder);
  return (x.project === null || project) && (x.folder === null || folder)
    ? { ...row, project, folder, pinned: x.pinned, archivedAt: x.archivedAt, trashedAt: x.trashedAt, trashPurgeAt: x.trashPurgeAt, keep: x.keep, purgeAt: x.purgeAt } : null;
}
// XAIBO-PROD-527: strict shapes for the history tools (design review L1: finite numbers, safe-integer ids, hex keys)
const KEY = /^[0-9a-f]{64}$/;
const keyOk = (x: unknown): x is string => typeof x === 'string' && KEY.test(x);
const parseSearchKey = (x: unknown): SearchKey | null | undefined => (x === null ? null
  : exactKeys(x, ['rank', 'session', 'event']) && finite(x.rank) && count(x.session) && positive(x.event) ? { rank: x.rank, session: x.session, event: x.event } : undefined);
const parseSuppressedCursor = (x: unknown): SuppressedCursor | null | undefined => (x === null ? null
  : exactKeys(x, ['at', 'key']) && finite(x.at) && keyOk(x.key) ? { at: x.at, key: x.key } : undefined);
export function parseRetentionSetting(x: unknown): RetentionSetting | null {
  if (x === 'never') return 'never';
  return exactKeys(x, ['days']) && Number.isInteger(x.days) && (x.days as number) >= 1 && (x.days as number) <= RETENTION_MAX ? { days: x.days as number } : null;
}
function parseSearchHit(x: unknown): SearchHit | null {
  // review H1: the service caps a snippet in code points (an emoji is two UTF-16 units)
  if (!exactKeys(x, ['row', 'event', 'snippet']) || !positive(x.event) || !text(x.snippet, 2 * SNIPPET_MAX) || [...x.snippet].length > SNIPPET_MAX) return null;
  const row = parseHistoryRow(x.row);
  return row ? { row, event: x.event, snippet: x.snippet } : null;
}
const parseSuppressedRow = (x: unknown): SuppressedRow | null => (exactKeys(x, ['key', 'agent', 'profile', 'reason', 'at', 'filesPending']) && keyOk(x.key)
  && agentOk(x.agent) && text(x.profile, MAX_LABEL) && oneOf(['manual', 'retention'] as const, x.reason) && finite(x.at) && typeof x.filesPending === 'boolean'
  ? { key: x.key, agent: x.agent, profile: x.profile, reason: x.reason, at: x.at, filesPending: x.filesPending } : null);
const bytesOrNull = (x: unknown): x is number | null => x === null || count(x);
function parseStorage(x: unknown): StorageReport | null | undefined {
  if (x === null) return null;
  if (!exactKeys(x, ['measuredAt', 'files', 'total', 'database']) || !finite(x.measuredAt) || !bytesOrNull(x.total)) return undefined;
  const f = x.files;
  if (!exactKeys(f, ['database', 'wal', 'contentChunks', 'spool', 'backups', 'metrics']) || !Object.values(f).every(bytesOrNull)) return undefined;
  const d = x.database;
  if (d !== null && !(exactKeys(d, ['bytes', 'categories']) && count(d.bytes) && exactKeys(d.categories, [...STORAGE_CATEGORIES])
    && Object.values(d.categories).every(count))) return undefined;
  return x as unknown as StorageReport;
}
// P5-T17a: the ledger. A month is YYYY-MM; observed false carries nulls only; observed true carries counts, and tokens and
// cost unless no usage request was seen (review L7: no evidence is unavailable, not 0); total = the sum. The service
// applies the same bounds before it replies (review M2), so agent-supplied values never make the whole reply unreadable.
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthOk = (x: unknown): x is string => typeof x === 'string' && MONTH.test(x);
const monthOrNull = (x: unknown): x is string | null => x === null || monthOk(x);
export const MAX_MODEL = 256, MAX_LEDGER_AGENTS = 64, MAX_LEDGER_MODELS = 256, MAX_REVISIONS = 64, MAX_LEDGER_QUOTA = LEDGER_MONTHS * MAX_SCOPES;
const modelOk = (x: unknown): x is string => text(x, MAX_MODEL);
function parseLedgerFilter(x: unknown): LedgerFilter | null {
  return exactKeys(x, ['agent', 'model']) && (x.agent === null || agentOk(x.agent)) && (x.model === null || modelOk(x.model)) ? { agent: x.agent, model: x.model } : null;
}
function parseCompareFilter(x: unknown): CompareFilter | null {
  if (!exactKeys(x, ['agent', 'model', 'group', 'from', 'to']) || !(x.agent === null || agentOk(x.agent)) || !(x.model === null || modelOk(x.model))) return null;
  const group = groupOrNull(x.group), { from, to } = x;
  // XAIBO-PROD-742 (GB-2 6): the renderer sends local midnights, so 400 local days can be 400 days + 1 h across DST changes
  return group !== undefined && Number.isSafeInteger(from) && Number.isSafeInteger(to) && (from as number) > 0 && (from as number) < (to as number)
    && (to as number) - (from as number) <= COMPARE_RANGE_MS + 3_600_000 ? { agent: x.agent, model: x.model, group, from: from as number, to: to as number } : null;
}
const nonNeg = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
function parseCompareMetric(x: unknown): CompareMetric | null {
  if (!exactKeys(x, ['value', 'covered', 'eligible', 'basis', 'subtotal', 'uncertain', 'reason'])) return null;
  const { value, covered, eligible, basis, subtotal, uncertain, reason } = x;
  return (value === null || nonNeg(value)) && (covered === null || count(covered)) && (eligible === null || count(eligible)) && oneOf(COMPARE_BASES, basis)
    && typeof subtotal === 'boolean' && typeof uncertain === 'boolean' && (reason === null || oneOf(COMPARE_REASONS, reason))
    ? { value, covered, eligible, basis, subtotal, uncertain, reason } : null;
}
function parseCompareRow(x: unknown): CompareRow | null {
  if (!exactKeys(x, ['agent', 'metrics']) || !agentOk(x.agent) || !exactKeys(x.metrics, [...COMPARE_METRICS])) return null;
  const metrics = {} as Record<CompareMetricId, CompareMetric>;
  for (const k of COMPARE_METRICS) { const m = parseCompareMetric((x.metrics as Msg)[k]); if (!m) return null; metrics[k] = m; }
  return { agent: x.agent, metrics };
}
function parseLedgerMonth(x: unknown): LedgerMonth | null {
  if (!exactKeys(x, ['month', 'monthToDate', 'detail', 'observed', 'sessions', 'turns', 'tokens', 'cost', 'priceRevisions'])) return null;
  if (!monthOk(x.month) || typeof x.monthToDate !== 'boolean' || !oneOf(LEDGER_DETAIL, x.detail) || typeof x.observed !== 'boolean') return null;
  const revisions = all(x.priceRevisions, MAX_REVISIONS, (r) => (positive(r) ? r : null));
  if (!revisions) return null;
  const base = { month: x.month, monthToDate: x.monthToDate, detail: x.detail };
  if (!x.observed) return x.sessions === null && x.turns === null && x.tokens === null && x.cost === null && !revisions.length
    ? { ...base, observed: false, sessions: null, turns: null, tokens: null, cost: null, priceRevisions: [] } : null;
  const t = x.tokens, c = x.cost;
  if (!count(x.sessions) || !count(x.turns)) return null;
  let tokens: LedgerTokens | null = null, cost: LedgerCost | null = null;
  if (t !== null) {
    if (!exactKeys(t, ['uncachedInput', 'cacheRead', 'cacheWrite', 'output', 'total', 'gaps']) || ![t.uncachedInput, t.cacheRead, t.cacheWrite, t.output, t.total, t.gaps].every(count)) return null;
    tokens = { uncachedInput: t.uncachedInput as number, cacheRead: t.cacheRead as number, cacheWrite: t.cacheWrite as number, output: t.output as number, total: t.total as number, gaps: t.gaps as number };
    if (tokens.total !== tokens.uncachedInput + tokens.cacheRead + tokens.cacheWrite + tokens.output) return null;
  }
  if (c !== null) {
    if (!exactKeys(c, ['usd', 'full', 'partial', 'none', 'pending']) || !usd(c.usd) || ![c.full, c.partial, c.none, c.pending].every(count)) return null;
    cost = { usd: c.usd, full: c.full as number, partial: c.partial as number, none: c.none as number, pending: c.pending as number };
  }
  return { ...base, observed: true, sessions: x.sessions, turns: x.turns, tokens, cost, priceRevisions: revisions };
}
function parseLedgerQuota(x: unknown): LedgerQuota | null {
  if (!exactKeys(x, ['month', 'scope', 'label', 'agent', 'limitId', 'windowMinutes', 'verified', 'peakPercent', 'observations'])) return null;
  return monthOk(x.month) && positive(x.scope) && (x.label === null || label(x.label)) && (x.agent === null || agentOk(x.agent)) && text(x.limitId, MAX_STREAM) && x.limitId !== ''
    && (x.windowMinutes === null || count(x.windowMinutes)) && typeof x.verified === 'boolean' && finite(x.peakPercent) && percentOk(x.peakPercent) && count(x.observations)
    ? { month: x.month, scope: x.scope, label: x.label, agent: x.agent, limitId: x.limitId, windowMinutes: x.windowMinutes, verified: x.verified, peakPercent: x.peakPercent, observations: x.observations }
    : null;
}

function parseResult(x: unknown): OverlayResult | null {
  if (!isObj(x)) return null;
  if (x.ok === true) return x.id === undefined ? { ok: true } : positive(x.id) ? { ok: true, id: x.id } : null;
  return x.ok === false && oneOf(OVERLAY_ERRORS, x.error) ? { ok: false, error: x.error } : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const uuid = (x: unknown): x is string => typeof x === 'string' && UUID.test(x); // XAIBO-PROD-585: also the renderer's UUID check
const CODE = /^[a-z][a-z-]{0,31}$/;
const connectCode = (x: unknown): x is string => typeof x === 'string' && CODE.test(x);
const bounded = (x: unknown, max: number): x is unknown[] => Array.isArray(x) && x.length <= max;
const depthOk = (v: unknown, d = 0): boolean => d <= 32 && (typeof v !== 'object' || v === null || Object.values(v).every((x) => depthOk(x, d + 1))); // review L-3
const jsonValue = (v: unknown) => { try { const t = JSON.stringify(v); return t !== undefined && t.length <= CONNECT_LIMITS.value && depthOk(v); } catch { return false; } };
const longText = (x: unknown): x is string => text(x, CONNECT_LIMITS.text);
const route = (x: unknown): x is ConnectRoute => oneOf(CONNECT_ROUTES, x);
// part 2b review H2: the plugin step's argv carries placeholders (never an absolute path), its writes are profile-relative
const argText = (x: unknown) => text(x, 256) && !x.startsWith('/');
const relPath = (x: unknown) => text(x, 256) && x.length > 0 && !x.startsWith('/') && !x.split('/').includes('..');
const cliView = (c: unknown) => exactKeys(c, ['version', 'argv', 'writes']) && typeof c.version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(c.version)
  && bounded(c.argv, 4) && c.argv.every((a) => bounded(a, 8) && a.every(argText)) && bounded(c.writes, 8) && c.writes.every(relPath);
const stepKeys = (st: unknown) => {
  const cli = isObj(st) && st.cli !== undefined;
  return exactKeys(st, cli ? ['route', 'target', 'diff', 'cli'] : ['route', 'target', 'diff']) && (!cli || (st.route === 'claude-plugin' && cliView(st.cli)));
};
function connectPreview(x: unknown): ConnectPreview | null {
  if (!exactKeys(x, ['status', 'previewId', 'profileId', 'ttlMs', 'steps', 'retention', 'trustSteps']) || x.status !== 'preview') return null;
  if (!uuid(x.previewId) || !uuid(x.profileId) || !count(x.ttlMs) || !bounded(x.trustSteps, CONNECT_LIMITS.trust) || !x.trustSteps.every(longText)) return null;
  if (!bounded(x.steps, CONNECT_LIMITS.steps) || !x.steps.every((st) => stepKeys(st) && isObj(st) && route(st.route) && longText(st.target)
    && bounded(st.diff, CONNECT_LIMITS.diff) && st.diff.every((d) => exactKeys(d, isObj(d) && d.replaced !== undefined ? ['pointer', 'new', 'replaced'] : ['pointer', 'new'])
      && longText(d.pointer) && jsonValue(d.new) && (d.replaced === undefined || (exactKeys(d.replaced, ['type', 'sha256']) && text(d.replaced.type, 16) && typeof d.replaced.sha256 === 'string' && /^[0-9a-f]{12}$/.test(d.replaced.sha256)))))) return null;
  const o = x.retention;
  const offer = o === null || (exactKeys(o, ['offered', 'from', 'to', 'layer']) && o.offered === true && count(o.from) && count(o.to) && oneOf(['user', 'default'] as const, o.layer))
    || (exactKeys(o, ['offered', 'reason', 'days']) && o.offered === false && oneOf(['policy', 'enough', 'unknown', 'connected', 'unverified'] as const, o.reason) && (o.days === null || count(o.days)));
  return offer ? x as unknown as ConnectPreview : null;
}
/** XAIBO-PROD-558: the one bound check for Connect replies (the service refuses what this refuses: too-large). */
export function parseConnectReply(x: unknown): ConnectReply | null {
  if (!isObj(x)) return null;
  if (x.status === 'refused') return exactKeys(x, ['status', 'code']) && connectCode(x.code) ? { status: 'refused', code: x.code } : null;
  if (x.status === 'preview') return connectPreview(x);
  if (x.status === 'needs-preview') {
    const inner = isObj(x.preview) && x.preview.status === 'refused' ? parseConnectReply(x.preview) : connectPreview(x.preview);
    return exactKeys(x, ['status', 'preview']) && inner ? { status: 'needs-preview', preview: inner as ConnectPreview | ConnectRefused } : null;
  }
  if (x.status === 'applied') {
    return exactKeys(x, ['status', 'entries', 'trustSteps']) && bounded(x.entries, CONNECT_LIMITS.entries) && x.entries.every(uuid)
      && bounded(x.trustSteps, CONNECT_LIMITS.trust) && x.trustSteps.every(longText) ? x as unknown as ConnectReply : null;
  }
  if (x.status !== 'disconnected' && x.status !== 'partial') return null;
  if (!exactKeys(x, x.code === undefined ? ['status', 'reverted', 'conflicts', 'remaining'] : ['status', 'reverted', 'conflicts', 'remaining', 'code'])) return null;
  if (x.code !== undefined && !connectCode(x.code)) return null;
  const L = CONNECT_LIMITS.list;
  const ok = bounded(x.reverted, L) && x.reverted.every((r) => (exactKeys(r, ['entry', 'route', 'result']) || (exactKeys(r, ['entry', 'route', 'result', 'summary']) && removalSummary(r.summary))) && uuid(r.entry) && route(r.route) && oneOf(['restored', 'removed', 'structural', 'unchanged'] as const, r.result))
    && bounded(x.conflicts, L) && x.conflicts.every((c) => exactKeys(c, ['entry', 'route', 'pointer']) && uuid(c.entry) && route(c.route) && longText(c.pointer))
    && bounded(x.remaining, L) && x.remaining.every((r) => exactKeys(r, ['entry', 'route', 'reason']) && uuid(r.entry) && route(r.route) && connectCode(r.reason));
  return ok ? x as unknown as ConnectOutcome : null;
}
const refusal = (x: unknown) => exactKeys(x, ['status', 'code']) && x.status === 'refused' && connectCode(x.code);
function removalPreview(x: unknown): RemovalPreview | null {
  if (!exactKeys(x, ['status', 'previewId', 'profileId', 'ttlMs', 'items']) || x.status !== 'preview' || !uuid(x.previewId) || !(x.profileId === null || uuid(x.profileId)) || !count(x.ttlMs)) return null;
  return bounded(x.items, REMOVAL_LIMIT) && x.items.every((i) => exactKeys(i, ['entry', 'route', 'profileId', 'state', 'reason']) && uuid(i.entry) && route(i.route)
    && (i.profileId === null || uuid(i.profileId)) && oneOf(RECONCILE_STATES, i.state) && (i.reason === null || connectCode(i.reason))) ? x as unknown as RemovalPreview : null;
}
/** XAIBO-PROD-576: a preview request answers a preview or a refusal; an apply answers an outcome, a fresh preview or a refusal. */
export function parseRemovalReply(type: 'removalPreview' | 'removalApply' | 'teeRemovalPreview' | 'telemetryRemovalPreview' | 'notifyRemovalPreview' | 'mcpRemovalPreview', x: unknown): RemovalReply | null {
  if (refusal(x)) return x as ConnectRefused;
  if (type === 'removalPreview') return removalPreview(x);
  if (type === 'teeRemovalPreview' || type === 'telemetryRemovalPreview' || type === 'notifyRemovalPreview' || type === 'mcpRemovalPreview') { const p = removalPreview(x); return p && p.profileId !== null ? p : null; } // always one profile
  if (isObj(x) && x.status === 'needs-preview') {
    return exactKeys(x, ['status', 'preview']) && (refusal(x.preview) || removalPreview(x.preview)) ? x as unknown as RemovalReply : null;
  }
  return isObj(x) && (x.status === 'disconnected' || x.status === 'partial') ? parseConnectReply(x) as ConnectOutcome | null : null;
}
export function parseCleanupReply(type: 'cleanupPreview' | 'cleanupApply', x: unknown): CleanupReply | null {
  if (refusal(x)) return x as ConnectRefused;
  if (!isObj(x)) return null;
  if (type === 'cleanupPreview') {
    return exactKeys(x, ['status', 'previewId', 'ttlMs', 'items']) && x.status === 'preview' && uuid(x.previewId) && count(x.ttlMs) && bounded(x.items, REMOVAL_LIMIT)
      && x.items.every((i) => exactKeys(i, ['entry', 'cleanup']) && uuid(i.entry) && bounded(i.cleanup, LEFTOVERS.length) && i.cleanup.every((c) => oneOf(LEFTOVERS, c))) ? x as unknown as CleanupReply : null;
  }
  if (x.status === 'needs-preview') return exactKeys(x, ['status']) ? { status: 'needs-preview' } : null;
  const ids = (v: unknown) => bounded(v, REMOVAL_LIMIT) && v.every(uuid);
  if (x.status === 'cleaned') return exactKeys(x, ['status', 'removed', 'left']) && ids(x.removed) && ids(x.left) ? x as unknown as CleanupReply : null;
  return x.status === 'partial' && exactKeys(x, ['status', 'removed', 'left', 'code']) && ids(x.removed) && ids(x.left) && connectCode(x.code) ? x as unknown as CleanupReply : null;
}

export function parsePortRequest(x: unknown): PortRequest | null {
  const m = envelope(x);
  // XAIBO-PROD-558: exact keys; a profile id (UUID), literal-boolean selections or a preview id (UUID), nothing else
  if (m?.type === 'connectPreview') {
    const sel = m.selections;
    return exactKeys(m, ['v', 'type', 'id', 'profileId', 'selections']) && count(m.id) && uuid(m.profileId)
      && exactKeys(sel, ['retention', 'tee']) && typeof sel.retention === 'boolean' && typeof sel.tee === 'boolean'
      ? { v: 1, type: 'connectPreview', id: m.id, profileId: m.profileId, selections: { retention: sel.retention, tee: sel.tee } } : null;
  }
  // XAIBO-PROD-576 (review R1): no bare Disconnect or Uninstall; removal and cleanup by profile id (null: every profile) or preview id
  if (m?.type === 'removalPreview') return exactKeys(m, ['v', 'type', 'id', 'profileId']) && count(m.id) && (m.profileId === null || uuid(m.profileId)) ? { v: 1, type: 'removalPreview', id: m.id, profileId: m.profileId } : null;
  // XAIBO-PROD-739: exact keys (no confirmed flag can ride along); one check per request shape (XAIBO-PROD-749, V1B-CL)
  if (m?.type === 'connectApply' || m?.type === 'telemetryApply' || m?.type === 'notifyApply' || m?.type === 'removalApply' || m?.type === 'cleanupApply') {
    return exactKeys(m, ['v', 'type', 'id', 'previewId']) && count(m.id) && uuid(m.previewId) ? { v: 1, type: m.type, id: m.id, previewId: m.previewId } : null;
  }
  // V1C-T09b: Xaibo MCP requests, exact keys; the access is the grant record's shape, re-validated by the service
  if (m?.type === 'mcpPreview') { const access = parseMcpAccess(m.access); return exactKeys(m, ['v', 'type', 'id', 'profileId', 'access']) && count(m.id) && uuid(m.profileId) && access ? { v: 1, type: 'mcpPreview', id: m.id, profileId: m.profileId, access } : null; }
  if (m?.type === 'mcpGrant') return exactKeys(m, ['v', 'type', 'id', 'profileId', 'cursor']) && count(m.id) && uuid(m.profileId) && (m.cursor === null || text(m.cursor, MCP_CURSOR)) ? { v: 1, type: 'mcpGrant', id: m.id, profileId: m.profileId, cursor: m.cursor as string | null } : null;
  if (m?.type === 'mcpPropose') { const access = parseMcpAccess(m.access); return exactKeys(m, ['v', 'type', 'id', 'profileId', 'revision', 'access']) && count(m.id) && uuid(m.profileId) && count(m.revision) && m.revision >= 1 && access ? { v: 1, type: 'mcpPropose', id: m.id, profileId: m.profileId, revision: m.revision, access } : null; }
  if (m?.type === 'mcpRevoke') return exactKeys(m, ['v', 'type', 'id', 'profileId', 'revision']) && count(m.id) && uuid(m.profileId) && count(m.revision) && m.revision >= 1 ? { v: 1, type: 'mcpRevoke', id: m.id, profileId: m.profileId, revision: m.revision } : null;
  if (m?.type === 'mcpCandidates') {
    return exactKeys(m, ['v', 'type', 'id', 'list', 'cursor', 'filter']) && count(m.id) && oneOf(['profiles', 'projects', 'usage'] as const, m.list) && (m.cursor === null || text(m.cursor, MCP_CURSOR))
      && (m.filter === null || text(m.filter, MCP_FILTER)) ? { v: 1, type: 'mcpCandidates', id: m.id, list: m.list, cursor: m.cursor as string | null, filter: m.filter as string | null } : null;
  }
  if (m?.type === 'cleanupPreview' || m?.type === 'teePreview' || m?.type === 'teeRemovalPreview' || m?.type === 'telemetryRemovalPreview' || m?.type === 'notifyPreview' || m?.type === 'notifyRemovalPreview' || m?.type === 'mcpRemovalPreview') {
    return exactKeys(m, ['v', 'type', 'id', 'profileId']) && count(m.id) && uuid(m.profileId) ? { v: 1, type: m.type, id: m.id, profileId: m.profileId } : null;
  }
  if (m?.type === 'lockClearPreview') return exactKeys(m, ['v', 'type', 'id']) && count(m.id) ? { v: 1, type: 'lockClearPreview', id: m.id } : null;
  // XAIBO-PROD-732: exact keys; replace strictly boolean
  if (m?.type === 'telemetryPreview') return exactKeys(m, ['v', 'type', 'id', 'profileId', 'replace']) && count(m.id) && uuid(m.profileId) && typeof m.replace === 'boolean' ? { v: 1, type: 'telemetryPreview', id: m.id, profileId: m.profileId, replace: m.replace } : null;
  if (m?.type === 'history') {
    const filter = parseFilter(m.filter), cursor = parseHistoryKey(m.cursor);
    return count(m.id) && filter && cursor !== undefined && pageLimit(m.limit) ? { v: 1, type: 'history', id: m.id, filter, cursor, limit: m.limit } : null;
  }
  if (m?.type === 'projects') return count(m.id) && idOrNull(m.cursor) && pageLimit(m.limit) ? { v: 1, type: 'projects', id: m.id, cursor: m.cursor, limit: m.limit } : null;
  if (m?.type === 'folders') {
    return count(m.id) && positive(m.project) && idOrNull(m.cursor) && pageLimit(m.limit) ? { v: 1, type: 'folders', id: m.id, project: m.project, cursor: m.cursor, limit: m.limit } : null;
  }
  if (m?.type === 'mapGroups') {
    const parent = groupOrNull(m.parent), cursor = groupOrNull(m.cursor);
    return count(m.id) && parent !== undefined && cursor !== undefined && pageLimit(m.limit) ? { v: 1, type: 'mapGroups', id: m.id, parent, cursor, limit: m.limit } : null;
  }
  if (m?.type === 'overlay') {
    const op = parseOp(m.op);
    return count(m.id) && op ? { v: 1, type: 'overlay', id: m.id, op } : null;
  }
  if (m?.type === 'tools' || m?.type === 'subagents' || m?.type === 'files') {
    if (!count(m.id) || !positive(m.session) || !idOrNull(m.cursor) || !limitOk(m.limit)) return null;
    return { v: 1, type: m.type, id: m.id, session: m.session, cursor: m.cursor, limit: m.limit } as IdPage<typeof m.type> as PortRequest;
  }
  if (m?.type === 'markers') {
    const cursor = parseMCursor(m.cursor);
    return count(m.id) && positive(m.session) && cursor !== undefined && limitOk(m.limit) ? { v: 1, type: 'markers', id: m.id, session: m.session, cursor, limit: m.limit } : null;
  }
  if (m?.type === 'session') return count(m.id) && positive(m.session) ? { v: 1, type: 'session', id: m.id, session: m.session } : null;
  if (m?.type === 'cost') return count(m.id) && positive(m.session) ? { v: 1, type: 'cost', id: m.id, session: m.session } : null;
  if (m?.type === 'transcript') {
    const at = parseAt(m.at);
    return count(m.id) && positive(m.session) && at && limitOk(m.limit) ? { v: 1, type: 'transcript', id: m.id, session: m.session, at, limit: m.limit } : null;
  }
  if (m?.type === 'slice') {
    if (!count(m.id) || !positive(m.session) || !positive(m.event) || !oneOf(['text', 'reasoning'] as const, m.part) || !count(m.offset)) return null;
    if (m.call !== undefined && !(text(m.call, MAX_CALL_ID) && m.call !== '')) return null;
    return { v: 1, type: 'slice', id: m.id, session: m.session, event: m.event, part: m.part, offset: m.offset, ...(m.call !== undefined ? { call: m.call } : {}) };
  }
  if (m?.type === 'live') return typeof m.on === 'boolean' ? { v: 1, type: 'live', on: m.on } : null;
  if (m?.type === 'liveSet') return count(m.id) ? { v: 1, type: 'liveSet', id: m.id } : null;
  if (m?.type === 'usage') return count(m.id) ? { v: 1, type: 'usage', id: m.id } : null;
  if (m?.type === 'usageHistory') {
    const cursor = parseHistoryCursor(m.cursor);
    if (!count(m.id) || !count(m.scope) || !text(m.stream, MAX_STREAM) || !m.stream || !finite(m.from) || !finite(m.to) || m.from > m.to) return null;
    if (cursor === undefined || !limitOk(m.limit)) return null;
    return { v: 1, type: 'usageHistory', id: m.id, scope: m.scope, stream: m.stream, from: m.from, to: m.to, cursor, limit: m.limit };
  }
  if (m?.type === 'clearUsage') return count(m.id) ? { v: 1, type: 'clearUsage', id: m.id } : null;
  if (m?.type === 'agentRescan') return exactKeys(m, ['v', 'type', 'id']) && count(m.id) ? { v: 1, type: 'agentRescan', id: m.id } : null;
  if (m?.type === 'removeProvisional') return exactKeys(m, ['v', 'type', 'key']) && uuid(m.key) ? { v: 1, type: 'removeProvisional', key: m.key } : null;
  if (m?.type === 'grantRevoke') {
    const target = parseRevokeTarget(m.target);
    return exactKeys(m, ['v', 'type', 'id', 'agent', 'target']) && count(m.id) && refId(m.agent) && target ? { v: 1, type: 'grantRevoke', id: m.id, agent: m.agent, target } : null;
  }
  if (m?.type === 'search') { // the query length first (design review L1)
    if (!count(m.id) || typeof m.query !== 'string' || m.query.length < 1 || m.query.length > QUERY_MAX) return null;
    const filter = parseFilter(m.filter), cursor = parseSearchKey(m.cursor);
    return filter && cursor !== undefined && pageLimit(m.limit) ? { v: 1, type: 'search', id: m.id, query: m.query, filter, cursor, limit: m.limit } : null;
  }
  if (m?.type === 'purge') return count(m.id) && positive(m.session) ? { v: 1, type: 'purge', id: m.id, session: m.session } : null;
  if (m?.type === 'historyRow') { // design review L4: exact keys
    return exactKeys(m, ['v', 'type', 'id', 'session']) && count(m.id) && positive(m.session) ? { v: 1, type: 'historyRow', id: m.id, session: m.session } : null;
  }
  if (m?.type === 'suppressed') {
    const cursor = parseSuppressedCursor(m.cursor);
    return count(m.id) && cursor !== undefined && pageLimit(m.limit) ? { v: 1, type: 'suppressed', id: m.id, cursor, limit: m.limit } : null;
  }
  if (m?.type === 'reimport') return count(m.id) && keyOk(m.key) ? { v: 1, type: 'reimport', id: m.id, key: m.key } : null;
  if (m?.type === 'retention') return count(m.id) ? { v: 1, type: 'retention', id: m.id } : null;
  if (m?.type === 'setRetention') {
    const value = parseRetentionSetting(m.value);
    return count(m.id) && value ? { v: 1, type: 'setRetention', id: m.id, value } : null;
  }
  if (m?.type === 'storage') return count(m.id) && typeof m.refresh === 'boolean' ? { v: 1, type: 'storage', id: m.id, refresh: m.refresh } : null;
  if (m?.type === 'prices') return count(m.id) && oneOf(PRICE_OPS, m.op) ? { v: 1, type: 'prices', id: m.id, op: m.op } : null;
  if (m?.type === 'signIn') return parseSignInRequest(m);
  if (m?.type === 'integrationDetail') { // XAIBO-PROD-577: one agent/profile key, nothing else
    const key = parseIntegrationKey(m.key);
    return exactKeys(m, ['v', 'type', 'id', 'key']) && count(m.id) && key ? { v: 1, type: 'integrationDetail', id: m.id, key } : null;
  }
  if (m?.type === 'integrationPage') {
    const cursor = m.cursor === null ? null : parseIntegrationKey(m.cursor);
    return exactKeys(m, ['v', 'type', 'id', 'cursor', 'direction', 'limit']) && count(m.id) && cursor !== undefined && (m.direction === 'next' || m.direction === 'previous')
      && Number.isSafeInteger(m.limit) && (m.limit as number) >= 1 && (m.limit as number) <= INTEGRATION_PAGE_MAX
      ? { v: 1, type: 'integrationPage', id: m.id, cursor, direction: m.direction, limit: m.limit as number } : null;
  }
  if (m?.type === 'categories') return exactKeys(m, ['v', 'type', 'id', 'session']) && count(m.id) && count(m.session) ? { v: 1, type: 'categories', id: m.id, session: m.session } : null;
  if (m?.type === 'inspector') return exactKeys(m, ['v', 'type', 'id', 'profile']) && count(m.id) && uuid(m.profile) ? { v: 1, type: 'inspector', id: m.id, profile: m.profile } : null;
  if (m?.type === 'compare') {
    const filter = parseCompareFilter(m.filter);
    return exactKeys(m, ['v', 'type', 'id', 'filter']) && count(m.id) && filter ? { v: 1, type: 'compare', id: m.id, filter } : null;
  }
  if (m?.type === 'monthly') {
    const filter = parseLedgerFilter(m.filter);
    return count(m.id) && filter && monthOrNull(m.end) && Number.isSafeInteger(m.limit) && (m.limit as number) >= 1 && (m.limit as number) <= LEDGER_MONTHS
      ? { v: 1, type: 'monthly', id: m.id, filter, end: m.end, limit: m.limit as number } : null;
  }
  if (!m || m.type !== 'listSessions' || !count(m.id) || !limitOk(m.limit)) return null;
  const cursor = parseCursor(m.cursor);
  return cursor === undefined ? null : { v: 1, type: 'listSessions', id: m.id, cursor, limit: m.limit };
}

export function parsePortMessage(x: unknown): PortMessage | null {
  const m = envelope(x);
  if (!m) return null;
  if (oneOf(CONNECT_TYPES, m.type)) {
    const result = parseConnectReply(m.result);
    // unit 6a review L1: a preview request answers a preview or a refusal, never an outcome
    if (m.type !== 'connectApply' && m.type !== 'telemetryApply' && m.type !== 'notifyApply' && result && result.status !== 'preview' && result.status !== 'refused') return null;
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: m.type, id: m.id, result } : null;
  }
  if (m.type === 'mcpGrant' || m.type === 'mcpPropose') { // V1C-T09c
    const result = m.type === 'mcpGrant' ? parseMcpGrantPage(m.result) : parseMcpProposeReply(m.result);
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: m.type, id: m.id, result } as PortMessage : null;
  }
  if (m.type === 'mcpRevoke' || m.type === 'mcpCandidates') { // V1C-T09b
    const result = m.type === 'mcpRevoke' ? (refusal(m.result) ? m.result as ConnectRefused : exactKeys(m.result, ['status']) && m.result.status === 'revoked' ? { status: 'revoked' as const } : null) : parseMcpCandidatesReply(m.result);
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: m.type, id: m.id, result } as PortMessage : null;
  }
  if (m.type === 'removalPreview' || m.type === 'removalApply' || m.type === 'teeRemovalPreview' || m.type === 'telemetryRemovalPreview' || m.type === 'notifyRemovalPreview' || m.type === 'mcpRemovalPreview') {
    const result = parseRemovalReply(m.type, m.result);
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: m.type, id: m.id, result } : null;
  }
  if (m.type === 'lockClearPreview') {
    const r = m.result, result = refusal(r) ? r as ConnectRefused : exactKeys(r, ['status', 'previewId', 'ttlMs']) && r.status === 'preview' && uuid(r.previewId) && count(r.ttlMs) ? { status: 'preview' as const, previewId: r.previewId, ttlMs: r.ttlMs } : null;
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: 'lockClearPreview', id: m.id, result } : null;
  }
  if (m.type === 'cleanupPreview' || m.type === 'cleanupApply') {
    const result = parseCleanupReply(m.type, m.result);
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && result ? { v: 1, type: m.type, id: m.id, result } : null;
  }
  // review L1: failed only where it is defined; a failed page carries nothing
  const failedOf = (empty: boolean) => (m.failed === undefined ? {} : m.failed === true && empty ? { failed: true as const } : null);
  if (m.type === 'history') { // Gate 5 G5b2-5: failed = the store could not answer (the renderer keeps its rows, Retry)
    const rows = all(m.rows, MAX_ITEMS, parseHistoryRow), next = parseHistoryKey(m.next), failed = failedOf(rows !== null && rows.length === 0 && next === null);
    return count(m.id) && rows && next !== undefined && failed ? { v: 1, type: 'history', id: m.id, rows, next, ...failed } : null;
  }
  if (m.type === 'projects' || m.type === 'folders') {
    const list = all(m[m.type], MAX_ITEMS, parseNamed);
    if (!count(m.id) || !list || !idOrNull(m.next)) return null;
    const failed = failedOf(list.length === 0 && m.next === null);
    if (!failed) return null;
    return m.type === 'projects' ? { v: 1, type: 'projects', id: m.id, projects: list, next: m.next, ...failed } : { v: 1, type: 'folders', id: m.id, folders: list, next: m.next, ...failed };
  }
  if (m.type === 'mapGroups') {
    const groups = all(m.groups, MAX_ITEMS, parseMapNode), next = groupOrNull(m.next);
    if (m.failed !== undefined && m.failed !== true) return null;
    return count(m.id) && groups && next !== undefined ? { v: 1, type: 'mapGroups', id: m.id, groups, next, ...(m.failed ? { failed: true as const } : {}) } : null;
  }
  if (m.type === 'overlay') {
    const result = parseResult(m.result);
    return count(m.id) && result ? { v: 1, type: 'overlay', id: m.id, result } : null;
  }
  if (m.type === 'session') {
    const detail = parseDetail(m.detail);
    return count(m.id) && detail !== undefined ? { v: 1, type: 'session', id: m.id, detail } : null;
  }
  if (m.type === 'cost') {
    const cost = m.cost === null ? null : parseCost(m.cost);
    return count(m.id) && cost !== undefined ? { v: 1, type: 'cost', id: m.id, cost } : null;
  }
  if (m.type === 'transcript') {
    const items = all(m.items, MAX_ITEMS, parseItem);
    const prev = parseTCursor(m.prev), next = parseTCursor(m.next);
    return count(m.id) && items && prev !== undefined && next !== undefined ? { v: 1, type: 'transcript', id: m.id, items, prev, next } : null;
  }
  if (m.type === 'slice') {
    return count(m.id) && text(m.text, SLICE_BYTES) && (m.next === null || count(m.next)) ? { v: 1, type: 'slice', id: m.id, text: m.text, next: m.next as number | null } : null;
  }
  if (m.type === 'tools') {
    const calls = all(m.calls, MAX_ITEMS, parseTool);
    return count(m.id) && calls && idOrNull(m.next) ? { v: 1, type: 'tools', id: m.id, calls, next: m.next } : null;
  }
  if (m.type === 'subagents') {
    const subagents = all(m.subagents, MAX_ITEMS, parseSubagent);
    return count(m.id) && subagents && idOrNull(m.next) ? { v: 1, type: 'subagents', id: m.id, subagents, next: m.next } : null;
  }
  if (m.type === 'files') {
    const touches = all(m.touches, MAX_FILE_TOUCHES, parseTouch);
    return count(m.id) && touches && idOrNull(m.next) ? { v: 1, type: 'files', id: m.id, touches, next: m.next } : null;
  }
  if (m.type === 'markers') {
    const markers = all(m.markers, MAX_ITEMS, parseMarker);
    const next = parseMCursor(m.next);
    if (m.failed !== undefined && m.failed !== true) return null;
    return count(m.id) && markers && next !== undefined ? { v: 1, type: 'markers', id: m.id, markers, next, ...(m.failed ? { failed: true as const } : {}) } : null;
  }
  if (m.type === 'page') {
    const rows = parseRows(m.rows);
    const next = parseCursor(m.next);
    return count(m.id) && rows && next !== undefined ? { v: 1, type: 'page', id: m.id, rows, next } : null;
  }
  if (m.type === 'clearUsage') return count(m.id) && oneOf(CLEAR_USAGE_RESULTS, m.result) ? { v: 1, type: 'clearUsage', id: m.id, result: m.result } : null;
  if (m.type === 'catalogImport') {
    const r = m.result;
    const ok = isObj(r) && ((r.status === 'imported' && exactKeys(r, ['status', 'agent']) && text(r.agent) && AGENT_ID.test(r.agent))
      || (r.status === 'rejected' && exactKeys(r, ['status', 'issues']) && bounded(r.issues, 32)
        && (r.issues as unknown[]).every((i) => exactKeys(i, ['code', 'at']) && typeof i.code === 'string' && /^[a-z-]{1,32}$/.test(i.code) && text(i.at, 256))));
    return exactKeys(m, ['v', 'type', 'result']) && ok ? { v: 1, type: 'catalogImport', result: r as CatalogImportResult } : null;
  }
  if (m.type === 'grantRevoke') return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && oneOf(REVOKE_RESULTS, m.result) ? { v: 1, type: 'grantRevoke', id: m.id, result: m.result } : null;
  if (m.type === 'agentRescan') {
    const r = m.result, keys = isObj(r) ? Object.keys(r).sort().join() : '';
    const ok = isObj(r) && ((r.status === 'ready' && keys === 'status')
      || (r.status === 'refused' && oneOf(RESCAN_CODES, r.code) && (keys === 'code,status'
        || (r.code === 'rate-limited' && keys === 'code,retryAfterMs,status' && count(r.retryAfterMs) && (r.retryAfterMs as number) <= 60_000))));
    return exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) && ok ? { v: 1, type: 'agentRescan', id: m.id, result: r as RescanResult } : null;
  }
  if (m.type === 'search') {
    const hits = all(m.hits, MAX_ITEMS, parseSearchHit), next = parseSearchKey(m.next), failed = failedOf(hits !== null && hits.length === 0 && next === null);
    const capped = m.capped === undefined ? {} : m.capped === true ? { capped: true as const } : null;
    return count(m.id) && hits && next !== undefined && failed && capped ? { v: 1, type: 'search', id: m.id, hits, next, ...failed, ...capped } : null;
  }
  if (m.type === 'suppressed') {
    const rows = all(m.rows, MAX_ITEMS, parseSuppressedRow), next = parseSuppressedCursor(m.next), failed = failedOf(rows !== null && rows.length === 0 && next === null);
    return count(m.id) && rows && next !== undefined && failed ? { v: 1, type: 'suppressed', id: m.id, rows, next, ...failed } : null;
  }
  if (m.type === 'purge') return count(m.id) && m.failed === undefined && oneOf(PURGE_RESULTS, m.result) ? { v: 1, type: 'purge', id: m.id, result: m.result } : null;
  if (m.type === 'historyRow') { // design review L1: failed only with no row; a malformed row rejects, never reads as gone
    const row = m.row === null ? null : parseHistoryRow(m.row), failed = failedOf(m.row === null);
    const keys = ['v', 'type', 'id', 'row', ...(m.failed === undefined ? [] : ['failed'])];
    return exactKeys(m, keys) && count(m.id) && (m.row === null || row) && failed ? { v: 1, type: 'historyRow', id: m.id, row, ...failed } : null;
  }
  if (m.type === 'reimport') return count(m.id) && m.failed === undefined && oneOf(REIMPORT_RESULTS, m.result) ? { v: 1, type: 'reimport', id: m.id, result: m.result } : null;
  if (m.type === 'setRetention') return count(m.id) && m.failed === undefined && oneOf(SAVE_RESULTS, m.result) ? { v: 1, type: 'setRetention', id: m.id, result: m.result } : null;
  if (m.type === 'retention') {
    const setting = m.setting === null ? null : parseRetentionSetting(m.setting);
    return count(m.id) && m.failed === undefined && (m.setting === null || setting) && timeOrNull(m.lastRunAt) ? { v: 1, type: 'retention', id: m.id, setting, lastRunAt: m.lastRunAt } : null;
  }
  if (m.type === 'integrationDetail') {
    const result = exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) ? parseIntegrationDetail(m.result) : undefined;
    return result ? { v: 1, type: 'integrationDetail', id: m.id as number, result } : null;
  }
  if (m.type === 'integrationPage') {
    const result = exactKeys(m, ['v', 'type', 'id', 'result']) && count(m.id) ? parseIntegrationPage(m.result) : undefined;
    return result ? { v: 1, type: 'integrationPage', id: m.id as number, result } : null;
  }
  if (m.type === 'signIn') {
    if (!exactKeys(m, ['v', 'type', 'id', 'code', 'view']) || !count(m.id) || !oneOf(SIGN_IN_CODES, m.code)) return null;
    const failure = m.code === 'profile-not-found' || m.code === 'read-only' || m.code === 'unavailable' || m.code === 'failed';
    const view = m.view === null ? null : parseSignInView(m.view);
    return view !== undefined && (view === null) === failure ? { v: 1, type: 'signIn', id: m.id, code: m.code, view } : null;
  }
  if (m.type === 'prices') {
    const view = m.view === null ? null : parsePriceView(m.view);
    const check = m.check === null || oneOf(PRICE_CHECKS, m.check) ? m.check : undefined;
    return count(m.id) && exactKeys(m, ['v', 'type', 'id', 'view', 'check']) && view !== undefined && check !== undefined
      ? { v: 1, type: 'prices', id: m.id, view, check } : null;
  }
  if (m.type === 'storage') {
    const report = parseStorage(m.report), failed = failedOf(true); // a failed refresh still carries the last report
    return count(m.id) && report !== undefined && failed ? { v: 1, type: 'storage', id: m.id, report, ...failed } : null;
  }
  if (m.type === 'inspector') { // XAIBO-PROD-726: a failed reply carries no evidence at all
    const failed = m.failed === true;
    const keys = ['v', 'type', 'id', 'profile', 'agent', 'readAt', 'items', 'gaps', 'placeholder', 'truncated'];
    if (!(exactKeys(m, keys) || (failed && exactKeys(m, [...keys, 'failed'])))) return null;
    const items = all(m.items, INSPECTOR_ITEMS, parseInspectorItem), gaps = all(m.gaps, INSPECTOR_GAP_SOURCES.length, parseInspectorGap);
    const placeholder = m.placeholder === null ? null : parsePlaceholder(m.placeholder);
    if (!count(m.id) || !uuid(m.profile) || !items || !gaps || (m.placeholder !== null && !placeholder) || typeof m.truncated !== 'boolean') return null;
    const ok = failed ? m.agent === null && m.readAt === null && !items.length && !gaps.length && placeholder === null && !m.truncated
      : typeof m.agent === 'string' && AGENT_ID.test(m.agent) && count(m.readAt);
    return ok ? { v: 1, type: 'inspector', id: m.id, profile: m.profile, agent: m.agent as string | null, readAt: m.readAt as number | null, items, gaps, placeholder,
      truncated: m.truncated, ...(failed ? { failed: true as const } : {}) } : null;
  }
  if (m.type === 'categories') {
    const failed = m.failed === true, n = failed ? 0 : CATEGORY_IDS.length;
    const rows = Array.isArray(m.rows) && m.rows.length === n ? m.rows.map((r: unknown, i) => parseCategoryRow(r, CATEGORY_IDS[i]!)) : null;
    const rem = m.remainder;
    const remOk = rem === null || (exactKeys(rem, ['kind', 'tokens', 'estimated']) && (rem.kind === 'residual' || rem.kind === 'unattributed') && count(rem.tokens) && typeof rem.estimated === 'boolean');
    const keys = ['v', 'type', 'id', 'session', 'generation', 'used', 'state', 'rows', 'remainder'];
    if (!(exactKeys(m, keys) || (failed && exactKeys(m, [...keys, 'failed']))) || !rows || rows.some((r) => r === null) || !remOk) return null;
    if (!count(m.id) || !count(m.session) || !(m.generation === null || count(m.generation)) || !(m.used === null || count(m.used)) || !oneOf(CATEGORY_STATES, m.state)) return null;
    if (!failed && (m.state === 'ok') !== (rem !== null)) return null; // review: a remainder exists exactly for a valid composition
    return { v: 1, type: 'categories', id: m.id, session: m.session, generation: m.generation, used: m.used, state: m.state, rows: rows as CategoryRow[],
      remainder: rem === null ? null : { kind: rem.kind as CategoryRemainder['kind'], tokens: rem.tokens as number, estimated: rem.estimated as boolean }, ...(failed ? { failed: true as const } : {}) };
  }
  if (m.type === 'compare') {
    const rows = all(m.rows, COMPARE_ROWS, parseCompareRow), failed = m.failed === true; // a failed reply carries no rows
    const keysOk = exactKeys(m, ['v', 'type', 'id', 'asOf', 'rows']) || (failed && rows?.length === 0 && exactKeys(m, ['v', 'type', 'id', 'asOf', 'rows', 'failed']));
    return keysOk && count(m.id) && count(m.asOf) && rows ? { v: 1, type: 'compare', id: m.id, asOf: m.asOf, rows, ...(failed ? { failed: true as const } : {}) } : null;
  }
  if (m.type === 'monthly') {
    const months = all(m.months, LEDGER_MONTHS, parseLedgerMonth), quota = all(m.quota, MAX_LEDGER_QUOTA, parseLedgerQuota);
    // review L10: unique ascending months, quota only for listed months, a failed reply carries nothing
    if (months && months.some((x, i) => i > 0 && x.month <= months[i - 1]!.month)) return null;
    if (months && quota && quota.some((x) => !months.some((y) => y.month === x.month))) return null;
    if (m.failed === true && (months?.length || quota?.length || (m.agents as unknown[] | undefined)?.length || (m.models as unknown[] | undefined)?.length || m.older !== null || m.newer !== null)) return null;
    const agents = all(m.agents, MAX_LEDGER_AGENTS, (a) => (agentOk(a) ? a : null)), models = all(m.models, MAX_LEDGER_MODELS, (x) => (modelOk(x) ? x : null));
    if (m.failed !== undefined && m.failed !== true) return null;
    return count(m.id) && months && quota && agents && models && monthOrNull(m.older) && monthOrNull(m.newer)
      ? { v: 1, type: 'monthly', id: m.id, months, quota, older: m.older, newer: m.newer, agents, models, ...(m.failed ? { failed: true as const } : {}) } : null;
  }
  if (m.type === 'usage') {
    const scopes = all(m.scopes, MAX_SCOPES, parseScope), profiles = all(m.profiles, MAX_SCOPES, parseUsageProfile);
    return count(m.id) && scopes && profiles ? { v: 1, type: 'usage', id: m.id, scopes, profiles } : null;
  }
  if (m.type === 'usageHistory') {
    const records = all(m.records, MAX_RECORDS, parseRecord);
    const next = parseHistoryCursor(m.next);
    return count(m.id) && records && next !== undefined ? { v: 1, type: 'usageHistory', id: m.id, records, next } : null;
  }
  if (m.type === 'liveSet') {
    const rows = parseRows(m.rows);
    return count(m.id) && rows && typeof m.more === 'boolean' ? { v: 1, type: 'liveSet', id: m.id, rows, more: m.more } : null;
  }
  if (m.type === 'sessions') {
    const rows = parseRows(m.rows);
    if (!rows) return null;
    if (m.delta === undefined) return { v: 1, type: 'sessions', rows };
    return Number.isSafeInteger(m.delta) && (m.delta as number) > 0 ? { v: 1, type: 'sessions', rows, delta: m.delta as number } : null;
  }
  if (m.type === 'resync') return { v: 1, type: 'resync' };
  if (m.type === 'coverage') {
    if (!Array.isArray(m.banners) || m.banners.length > MAX_BANNERS) return null;
    const banners = m.banners.map(parseBanner);
    return banners.every((b) => b !== null) ? { v: 1, type: 'coverage', banners: banners as Banner[] } : null;
  }
  if (m.type === 'provisional') {
    const rows = Array.isArray(m.rows) && m.rows.length <= PROVISIONAL_MAX ? m.rows.map(parseProvisionalRow) : null;
    const bound = Array.isArray(m.bound) && m.bound.length <= PROVISIONAL_MAX ? m.bound.map((b) => (isObj(b) && exactKeys(b, ['key', 'session']) && uuid(b.key) && count(b.session) && (b.session as number) > 0 ? { key: b.key, session: b.session as number } : null)) : null;
    return exactKeys(m, ['v', 'type', 'rows', 'bound']) && rows && rows.every((r) => r !== null) && bound && bound.every((b) => b !== null)
      ? { v: 1, type: 'provisional', rows: rows as ProvisionalRow[], bound: bound as { key: string; session: number }[] } : null;
  }
  if (m.type === 'agents') {
    if (m.agents === null) return { v: 1, type: 'agents', agents: null };
    if (!Array.isArray(m.agents)) return null;
    const agents = m.agents.map(parseAgent);
    return agents.every((a) => a !== null) ? { v: 1, type: 'agents', agents: agents as AgentStatus[] } : null;
  }
  return null;
}

export function healthText(h: Health): string {
  switch (h.state) {
    case 'starting': return 'Starting';
    case 'running': return 'Running';
    case 'restarting': return `Restarting (attempt ${h.attempt})`;
    case 'stopped': return 'Stopped';
  }
}

/** A receiver that passes valid messages (plus any extra arguments, e.g. transferred ports) to `handle` and counts
 *  the rest in `.dropped`. */
export function accept<T, A extends unknown[] = []>(parse: (x: unknown) => T | null, handle: (m: T, ...rest: A) => void) {
  const receive = (x: unknown, ...rest: A) => {
    const m = parse(x);
    if (m) handle(m, ...rest);
    else receive.dropped++;
  };
  receive.dropped = 0;
  return receive;
}

// XAIBO-PROD-568 (P6-T11; design §6.6 Local prices, C30; review R5): the price view Settings shows. Bounds equal the price
// schema's (integrations/models.schema.json: revision 1..64, dates YYYY-MM-DD, 32 fallbacks of 1..64 exact model ids, rates
// 0..100000, 8 cache-write classes), so every table the service accepted gets through.
export const PRICE_ERRORS = ['override_unreadable', 'override_not_regular', 'override_too_large', 'override_json', 'override_schema'] as const;
export type PriceError = (typeof PRICE_ERRORS)[number];
const PRICE_CHECKS = ['absent', 'valid', ...PRICE_ERRORS] as const;
/** Validate's answer: no override file, a valid one (not yet in use), or why it would be refused. */
export type PriceCheck = (typeof PRICE_CHECKS)[number];
const PRICE_OPS = ['get', 'validate', 'reload'] as const;
export type PriceOp = (typeof PRICE_OPS)[number];
export interface PriceRatesView { input: number; output: number; cache_read?: number; cache_write?: Record<string, number> }
export interface PriceFallback { models: string[]; agent: string | null; rates: PriceRatesView }
/** error: the override was refused at the last load; the table shown is then the last valid one. */
export interface PriceView { source: 'bundled' | 'override'; revision: string; pricesAsOf: string; error: PriceError | null; fallbacks: PriceFallback[] }
/** Reveal override file (main, SEC1): what Finder was asked to select. */
export type RevealResult = 'file' | 'missing' | 'folder' | 'failed';

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const PRICE_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CACHE_CLASS = /^[0-9]{1,3}[mh]$/;
const rateOk = (x: unknown): x is number => finite(x) && (x as number) >= 0 && (x as number) <= 100_000;

function parseRates(x: unknown): PriceRatesView | undefined {
  if (!isObj(x) || !rateOk(x.input) || !rateOk(x.output) || Object.keys(x).some((k) => !['input', 'output', 'cache_read', 'cache_write'].includes(k))) return undefined;
  if (x.cache_read !== undefined && !rateOk(x.cache_read)) return undefined;
  const cw = x.cache_write;
  if (cw !== undefined && (!isObj(cw) || Object.keys(cw).length > 8 || Object.entries(cw).some(([k, v]) => !CACHE_CLASS.test(k) || !rateOk(v)))) return undefined;
  return { input: x.input, output: x.output, ...(x.cache_read !== undefined ? { cache_read: x.cache_read } : {}),
    ...(cw !== undefined ? { cache_write: { ...(cw as Record<string, number>) } } : {}) };
}

function parsePriceView(x: unknown): PriceView | undefined {
  if (!exactKeys(x, ['source', 'revision', 'pricesAsOf', 'error', 'fallbacks']) || !oneOf(['bundled', 'override'] as const, x.source)) return undefined;
  if (!text(x.revision, 64) || !x.revision || !text(x.pricesAsOf, 10) || !PRICE_DATE.test(x.pricesAsOf)) return undefined;
  if (!(x.error === null || oneOf(PRICE_ERRORS, x.error)) || !Array.isArray(x.fallbacks) || x.fallbacks.length > 32) return undefined;
  const fallbacks: PriceFallback[] = [];
  for (const f of x.fallbacks as unknown[]) {
    if (!exactKeys(f, ['models', 'agent', 'rates']) || !Array.isArray(f.models) || !f.models.length || f.models.length > 64) return undefined;
    if (!f.models.every((m) => typeof m === 'string' && MODEL_ID.test(m)) || !(f.agent === null || agentOk(f.agent))) return undefined;
    const rates = parseRates(f.rates);
    if (!rates) return undefined;
    fallbacks.push({ models: [...(f.models as string[])], agent: f.agent, rates });
  }
  return { source: x.source, revision: x.revision, pricesAsOf: x.pricesAsOf, error: x.error, fallbacks };
}

// XAIBO-PROD-569 (P6-T10 unit 1; design §6.6 Startup): renderer <-> main through the preload, parsed on both sides.
export type StartupRequest = { op: 'read' } | { op: 'save'; enabled: boolean };
/** failed: platform = the OS refused or read back another value (enabled = that value, null when unreadable); invalid = a
 *  malformed request (nothing done). */
export type StartupReply = { status: 'ready'; enabled: boolean } | { status: 'failed'; code: 'platform' | 'invalid'; enabled: boolean | null };
export function parseStartupRequest(x: unknown): StartupRequest | null {
  if (exactKeys(x, ['op']) && x.op === 'read') return { op: 'read' };
  return exactKeys(x, ['op', 'enabled']) && x.op === 'save' && typeof x.enabled === 'boolean' ? { op: 'save', enabled: x.enabled } : null;
}
export function parseStartupReply(x: unknown): StartupReply | null {
  if (exactKeys(x, ['status', 'enabled']) && x.status === 'ready' && typeof x.enabled === 'boolean') return { status: 'ready', enabled: x.enabled };
  return exactKeys(x, ['status', 'code', 'enabled']) && x.status === 'failed' && oneOf(['platform', 'invalid'] as const, x.code)
    && (x.enabled === null || typeof x.enabled === 'boolean') ? { status: 'failed', code: x.code, enabled: x.enabled } : null;
}

// XAIBO-PROD-572 (P6-T01a slice 3; S-38, FR-54; design .handoff/p6-t01a-design.md "Slice 3 wire contract", security
// review 3647): the owner's sign-in declaration. The renderer sends only the profile, the op, a method and the revision it
// saw; the service assigns every time and reads no credential, auth, config or environment.
export const SIGN_IN_METHODS = ['subscription', 'api-key', 'cloud-provider', 'gateway', 'mixed', 'unknown'] as const;
export type SignInMethod = (typeof SIGN_IN_METHODS)[number];
const SIGN_IN_KNOWN = SIGN_IN_METHODS.filter((m) => m !== 'unknown');
const SIGN_IN_SOURCES = ['claude-statusline', 'claude-transcript', 'codex-rollout', 'agy-transcript'] as const;
const SIGN_IN_CODES = ['ok', 'stale', 'profile-not-found', 'limit', 'read-only', 'unavailable', 'failed'] as const;
export type SignInReplyCode = (typeof SIGN_IN_CODES)[number];
export type SignInRequest = { v: 1; type: 'signIn'; id: number; profileId: string } & (
  | { op: 'read' }
  | { op: 'set'; method: SignInMethod; expectedRevision: number }
  | { op: 'clear' | 'account-change'; expectedRevision: number });
export interface SignInView {
  profileId: string; revision: number; method: SignInMethod;
  /** What the method comes from: the owner's declaration, an output signal, or nothing (Unknown). */
  source: 'owner' | (typeof SIGN_IN_SOURCES)[number] | null; at: number | null;
  declaration: { method: SignInMethod; at: number } | null;
  evidence: { method: Exclude<SignInMethod, 'unknown'>; source: (typeof SIGN_IN_SOURCES)[number]; version: string; ruleId: string; observedAt: number; sourceAt: number } | null;
  conflict: boolean; usingDeclaration: boolean; outputStatus: 'unavailable' | 'matched' | 'ambiguous';
  generation: number; boundary: { at: number; reason: 'method' | 'declared-account' } | null;
}

const SIGN_IN_VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[A-Za-z0-9.-]{1,48})?$/;
const SIGN_IN_RULE = /^[a-z]+(?:-[a-z]+)*$/;
const time = (x: unknown): x is number => Number.isSafeInteger(x);
const msOrNull = (x: unknown): x is number | null => x === null || time(x);

function parseSignInRequest(m: Msg): SignInRequest | null {
  if (!count(m.id) || !uuid(m.profileId)) return null;
  const base = { v: 1 as const, type: 'signIn' as const, id: m.id, profileId: m.profileId };
  if (m.op === 'read') return exactKeys(m, ['v', 'type', 'id', 'profileId', 'op']) ? { ...base, op: 'read' } : null;
  if (!count(m.expectedRevision)) return null;
  if (m.op === 'set') {
    return exactKeys(m, ['v', 'type', 'id', 'profileId', 'op', 'method', 'expectedRevision']) && oneOf(SIGN_IN_METHODS, m.method)
      ? { ...base, op: 'set', method: m.method, expectedRevision: m.expectedRevision } : null;
  }
  return (m.op === 'clear' || m.op === 'account-change') && exactKeys(m, ['v', 'type', 'id', 'profileId', 'op', 'expectedRevision'])
    ? { ...base, op: m.op, expectedRevision: m.expectedRevision } : null;
}

/** Review L5: the bounds again on the renderer side (the service writes them; a store row is not trusted). */
function parseSignInView(x: unknown): SignInView | undefined {
  if (!exactKeys(x, ['profileId', 'revision', 'method', 'source', 'at', 'declaration', 'evidence', 'conflict', 'usingDeclaration', 'outputStatus', 'generation', 'boundary'])) return undefined;
  if (!uuid(x.profileId) || !count(x.revision) || !oneOf(SIGN_IN_METHODS, x.method) || !msOrNull(x.at) || !count(x.generation)) return undefined;
  if (!(x.source === null || x.source === 'owner' || oneOf(SIGN_IN_SOURCES, x.source))) return undefined;
  if (typeof x.conflict !== 'boolean' || typeof x.usingDeclaration !== 'boolean' || !oneOf(['unavailable', 'matched', 'ambiguous'] as const, x.outputStatus)) return undefined;
  const d = x.declaration, e = x.evidence, b = x.boundary;
  const declaration = d === null ? null : exactKeys(d, ['method', 'at']) && oneOf(SIGN_IN_METHODS, d.method) && time(d.at) ? { method: d.method, at: d.at } : undefined;
  const evidence = e === null ? null : exactKeys(e, ['method', 'source', 'version', 'ruleId', 'observedAt', 'sourceAt']) && oneOf(SIGN_IN_KNOWN, e.method)
    && oneOf(SIGN_IN_SOURCES, e.source) && text(e.version, 64) && SIGN_IN_VERSION.test(e.version) && text(e.ruleId, 64) && SIGN_IN_RULE.test(e.ruleId)
    && time(e.observedAt) && time(e.sourceAt)
    ? { method: e.method, source: e.source, version: e.version, ruleId: e.ruleId, observedAt: e.observedAt, sourceAt: e.sourceAt } : undefined;
  const boundary = b === null ? null : exactKeys(b, ['at', 'reason']) && time(b.at) && oneOf(['method', 'declared-account'] as const, b.reason) ? { at: b.at, reason: b.reason } : undefined;
  if (declaration === undefined || evidence === undefined || boundary === undefined) return undefined;
  return { profileId: x.profileId, revision: x.revision, method: x.method, source: x.source, at: x.at, declaration, evidence, conflict: x.conflict,
    usingDeclaration: x.usingDeclaration, outputStatus: x.outputStatus, generation: x.generation, boundary };
}

// XAIBO-PROD-574 (P6-T10 unit 2a; FR-06, D-P6-11; design .handoff/p6-t10-design.md sections 1-2, review R2/R3/R7): the
// Agent Map Agents list, one row per agent and profile, read only. Reasons and gaps are fixed codes; no path beyond the
// profile label the usage view already shows; a receipt names only its source, event and time.
export const INTEGRATION_STATES = ['detected', 'setup-required', 'awaiting-trust', 'connected', 'partial-coverage', 'unsupported-version', 'not-detected'] as const;
export const INTEGRATION_FACTS = ['no-executable', 'probe-not-granted', 'probe-grant-stale', 'version-unknown', 'version-unqualified', 'no-profile', 'not-connected',
  'evidence-unavailable', 'drifted', 'disconnected-externally', 'pending-recovery', 'unreadable', 'hooks-blocked', 'no-receipt', 'waiting-for-receipt', 'hook-gap',
  'content-unavailable'] as const;
const CONTENT_MODES = ['native-transcript', 'report-full', 'report-state-only', 'unavailable'] as const;
export const INTEGRATION_REFUSALS = ['starting', 'unavailable', 'stale-cursor', 'too-large', 'failed'] as const;
export const INTEGRATION_PAGE_MAX = 10;
export type IntegrationState = (typeof INTEGRATION_STATES)[number];
export type IntegrationFact = (typeof INTEGRATION_FACTS)[number];
export interface IntegrationKey { agent: string; profileId: string | null }
export interface IntegrationRow {
  key: IntegrationKey; name: string; profileLabel: string | null; version: string | null; state: IntegrationState; reasons: IntegrationFact[];
  lifecycleGaps: (typeof GAP_REASONS)[number][]; receipt: { source: 'hook' | 'report'; event: string; receivedAt: number } | null;
  content: { mode: (typeof CONTENT_MODES)[number]; assurance: 'verified' | 'declared' | 'unavailable'; evidence: string | null; gaps: string[] };
}
export type IntegrationPageResult =
  | { status: 'ready'; observedAt: number; value: { rows: IntegrationRow[]; previous: IntegrationKey | null; next: IntegrationKey | null } }
  | { status: 'refused'; code: (typeof INTEGRATION_REFUSALS)[number] };

const EVENT_NAME = /^[A-Za-z][A-Za-z0-9.]{0,63}$/;
const SHORT_CODE = /^[a-z][a-z0-9-]{0,31}$/;
function parseIntegrationKey(x: unknown): IntegrationKey | undefined {
  return exactKeys(x, ['agent', 'profileId']) && typeof x.agent === 'string' && AGENT_ID.test(x.agent) && (x.profileId === null || uuid(x.profileId))
    ? { agent: x.agent, profileId: x.profileId } : undefined;
}
const codeList = <T extends string>(x: unknown, allowed: readonly T[]): x is T[] => Array.isArray(x) && x.length <= 16 && x.every((c) => oneOf(allowed, c));
function parseIntegrationRow(x: unknown): IntegrationRow | undefined {
  if (!exactKeys(x, ['key', 'name', 'profileLabel', 'version', 'state', 'reasons', 'lifecycleGaps', 'receipt', 'content'])) return undefined;
  const key = parseIntegrationKey(x.key), r = x.receipt, c = x.content;
  if (!key || !text(x.name, 200) || !(x.profileLabel === null || text(x.profileLabel, 512)) || !(x.version === null || text(x.version, 64))) return undefined;
  if (!oneOf(INTEGRATION_STATES, x.state) || !codeList(x.reasons, INTEGRATION_FACTS) || !codeList(x.lifecycleGaps, GAP_REASONS)) return undefined;
  const receipt = r === null ? null : exactKeys(r, ['source', 'event', 'receivedAt']) && (r.source === 'hook' || r.source === 'report') && typeof r.event === 'string'
    && EVENT_NAME.test(r.event) && count(r.receivedAt) ? { source: r.source as 'hook' | 'report', event: r.event, receivedAt: r.receivedAt } : undefined;
  const content = exactKeys(c, ['mode', 'assurance', 'evidence', 'gaps']) && oneOf(CONTENT_MODES, c.mode) && oneOf(['verified', 'declared', 'unavailable'] as const, c.assurance)
    && (c.evidence === null || text(c.evidence, 64)) && Array.isArray(c.gaps) && c.gaps.length <= 16 && c.gaps.every((g) => typeof g === 'string' && SHORT_CODE.test(g))
    ? { mode: c.mode, assurance: c.assurance, evidence: c.evidence, gaps: [...c.gaps] as string[] } : undefined;
  if (receipt === undefined || content === undefined) return undefined;
  return { key, name: x.name, profileLabel: x.profileLabel, version: x.version, state: x.state, reasons: [...x.reasons], lifecycleGaps: [...x.lifecycleGaps], receipt, content };
}
// XAIBO-PROD-577 (P6-T10 unit 4a; design section 2, review R7/R8): the panel's read. The list row, that agent's profiles,
// that profile's reconcile entries (ids and enums), Codex trust steps while awaiting trust, the install boundary.
export const DETAIL_REFUSALS = ['starting', 'unavailable', 'not-found', 'failed'] as const;
export interface IntegrationDetail {
  row: IntegrationRow; profiles: { id: string; label: string }[];
  entries: { entry: string; route: ConnectRoute; state: (typeof RECONCILE_STATES)[number]; reason: string | null }[];
  trustSteps: string[]; boundary: number | null;
  /** XAIBO-PROD-591 (P6-T08 slice B): the agent's compatibility labels for its detected version (at most 16 lines). */
  compatibility: string[];
  /** XAIBO-PROD-597 (P6-T08a slice B): an imported agent's grant state per item (no paths); null for bundled agents. */
  grants: GrantState | 'unavailable' | null;
  /** XAIBO-PROD-732 (V1B-T04c): the profile's OTel telemetry (Claude and Codex profiles; null otherwise): enums, an entry id and the
   *  receiver's port only, never a path or a value. Optional for older fixtures; the service always sends it. */
  telemetry?: TelemetryView | null;
  /** XAIBO-PROD-739 (V1B-T06c2): a Codex profile's notify wrapper (null otherwise). Optional for older fixtures; the service always sends it. */
  notify?: NotifyView | null;
  /** V1C-T09b: the Xaibo MCP row's view (Connect.mcpView) on a profile row; optional for older fixtures. */
  mcp?: McpView | null;
}
const TELEMETRY_OFFERS = ['unverified', 'connected', 'policy', 'unknown', 'absent'] as const;
const TELEMETRY_ENTRY_STATES = ['configured', 'port-changed', 'access-removed', 'unknown'] as const;
export interface TelemetryView {
  offer: { state: (typeof TELEMETRY_OFFERS)[number] } | { state: 'existing'; layout: 'supported' | 'unsupported'; contentOn: boolean };
  receiver: { state: 'off' | 'listening' | 'unavailable'; port: number | null };
  entry: { id: string; state: (typeof TELEMETRY_ENTRY_STATES)[number] } | null;
  /** XAIBO-PROD-735 (V1B-T05c): the current registration's first-data receipt: times and correlation from stored log records ('missing':
   *  one lacked a native session id; 'native': all had one; null: no log record). null: none yet; only with an entry. Omitted by older
   *  fixtures and by the refused row (connect.ts telemetryView: the state cannot be read); every other row carries it. */
  data?: { firstAt: number; lastAt: number; correlation: 'native' | 'missing' | null; dropped?: number } | null;
}
/** XAIBO-PROD-738 (V1B-T06c1): a Codex profile's notify wrapper view (Connect.notifyView): the offer, the applied entry (original: an
 *  existing notifier is kept) and the newest notify receipt after it. Enums, an id, a boolean and a time; never argv or notification text.
 *  Parsed by parseNotify (XAIBO-PROD-739). */
/** V1C-T09b (XAIBO-PROD-763; plan V1C-T09 record G sections 5, 6): what the opt-in sheet proposes (the grant record's access, exact keys);
 *  the service validates it again with the grant reader's own rules and the current candidates. */
export type McpProjectWire = { kind: 'project'; uid: string } | { kind: 'repo'; key: string } | { kind: 'cwd'; path: string };
/** V1C-T09b: the grant candidate lists the opt-in sheet pages. */
export type McpCandidateList = 'profiles' | 'projects' | 'usage';
export interface McpAccessWire { sessions: { profiles: AgentPair[]; projects: McpProjectWire[] } | null; usage: string[]; control: boolean }
export type McpCandidate =
  | { kind: 'profile'; agent: string; profile: string; label: string }
  | { kind: 'project'; uid: string; label: string; why: string } | { kind: 'repo'; key: string; label: string; why: string } | { kind: 'cwd'; path: string; label: string; why: string }
  | { kind: 'usage'; key: string; agent: string; profile: string; label: string; at: number | null };
export type McpCandidatesReply = { status: 'page'; items: McpCandidate[]; next: string | null } | ConnectRefused;
export type McpRevokeReply = { status: 'revoked' } | ConnectRefused;
export type McpSaved = (McpCandidate | { kind: 'usage'; key: string; label: string }) & { available: boolean };
export type McpGrantPageReply = { status: 'page'; revision: number; control: boolean; items: McpSaved[]; next: string | null } | ConnectRefused;
export type McpProposeReply = { status: 'saved'; revision: number } | { status: 'confirm'; proposalId: string } | ConnectRefused;
export const MCP_ID = 1024;
const MCP_LABEL = 2048, MCP_CURSOR = 2048, MCP_FILTER = 128;
const mcpId = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= MCP_ID;
const mcpPair = (x: unknown): x is AgentPair => exactKeys(x, ['agent', 'profile']) && typeof x.agent === 'string' && AGENT_ID.test(x.agent) && typeof x.profile === 'string' && isProfileKey(x.profile);
const mcpProject = (x: unknown): x is McpProjectWire => (exactKeys(x, ['kind', 'uid']) && x.kind === 'project' && typeof x.uid === 'string' && /^[0-9a-f]{32}$/.test(x.uid))
  || (exactKeys(x, ['kind', 'key']) && x.kind === 'repo' && mcpId(x.key)) || (exactKeys(x, ['kind', 'path']) && x.kind === 'cwd' && mcpId(x.path));
function parseMcpAccess(x: unknown): McpAccessWire | null {
  if (!exactKeys(x, ['sessions', 'usage', 'control']) || typeof x.control !== 'boolean' || !bounded(x.usage, 64) || !x.usage.every(mcpId)) return null;
  const s = x.sessions;
  if (s !== null && !(exactKeys(s, ['profiles', 'projects']) && bounded(s.profiles, 64) && s.profiles.length >= 1 && s.profiles.every(mcpPair)
    && bounded(s.projects, 256) && s.projects.length >= 1 && s.projects.every(mcpProject))) return null;
  const ok = s as { profiles: AgentPair[]; projects: McpProjectWire[] } | null;
  return { sessions: ok === null ? null : { profiles: ok.profiles.map((p) => ({ agent: p.agent, profile: p.profile })), projects: ok.projects.map((p) => ({ ...p })) }, usage: [...x.usage as string[]], control: x.control };
}
function parseMcpCandidate(x: unknown): McpCandidate | null {
  const label = (o: Record<string, unknown>) => text(o['label'], MCP_LABEL);
  if (exactKeys(x, ['kind', 'agent', 'profile', 'label']) && x.kind === 'profile' && mcpPair({ agent: x.agent, profile: x.profile }) && label(x)) return { kind: 'profile', agent: x.agent as string, profile: x.profile as string, label: x.label as string };
  if (exactKeys(x, ['kind', 'key', 'agent', 'profile', 'label', 'at']) && x.kind === 'usage' && mcpId(x.key) && typeof x.agent === 'string' && AGENT_ID.test(x.agent) && text(x.profile, 256) && label(x) && (x.at === null || count(x.at)))
    return { kind: 'usage', key: x.key, agent: x.agent, profile: x.profile as string, label: x.label as string, at: x.at as number | null };
  if (!isObj(x) || !text(x['why'], MCP_LABEL) || !label(x)) return null;
  const { why, label: l, ...id } = x as Record<string, unknown>;
  return mcpProject(id) ? { ...id, label: l as string, why: why as string } as McpCandidate : null;
}
/** V1C-T09c: a saved-grant page; each item a candidate shape (a saved usage key may lack its agent) plus availability. */
export function parseMcpGrantPage(r: unknown): McpGrantPageReply | null {
  if (refusal(r)) return r as ConnectRefused;
  if (!exactKeys(r, ['status', 'revision', 'control', 'items', 'next']) || r.status !== 'page' || !count(r.revision) || r.revision < 1 || typeof r.control !== 'boolean'
    || !bounded(r.items, 50) || !(r.next === null || text(r.next, MCP_CURSOR))) return null;
  const items: McpSaved[] = [];
  for (const x of r.items) {
    if (!isObj(x) || typeof x['available'] !== 'boolean') return null;
    const { available, ...rest } = x as Record<string, unknown>;
    const c = exactKeys(rest, ['kind', 'key', 'label']) && rest.kind === 'usage' && mcpId(rest.key) && text(rest.label, MCP_LABEL) ? { kind: 'usage' as const, key: rest.key, label: rest.label as string } : parseMcpCandidate(rest);
    if (!c) return null;
    items.push({ ...c, available: available as boolean });
  }
  return { status: 'page', revision: r.revision, control: r.control, items, next: r.next as string | null };
}
export function parseMcpProposeReply(r: unknown): McpProposeReply | null {
  const saved = parseMcpGrantReply(r);
  if (saved) return saved;
  return exactKeys(r, ['status', 'proposalId']) && r.status === 'confirm' && uuid(r.proposalId) ? { status: 'confirm', proposalId: r.proposalId } : null;
}
export function parseMcpCandidatesReply(r: unknown): McpCandidatesReply | null {
  if (refusal(r)) return r as ConnectRefused;
  if (!exactKeys(r, ['status', 'items', 'next']) || r.status !== 'page' || !bounded(r.items, 50) || !(r.next === null || text(r.next, MCP_CURSOR))) return null;
  const items = r.items.map(parseMcpCandidate);
  return items.every((i): i is McpCandidate => i !== null) ? { status: 'page', items, next: r.next as string | null } : null;
}
const MCP_OFFERS = ['unverified', 'connected', 'conflict', 'layout', 'unknown', 'absent', 'pending-qualification', 'not-verified'] as const;
const MCP_ENTRY_STATES = ['pending', 'configured', 'drift', 'unknown'] as const;
/** V1C-T09b: the detail's Xaibo MCP view (enums, an entry id, counts, the M10 estimates); undefined when malformed. */
export function parseMcpView(v: unknown): McpView | undefined {
  if (!exactKeys(v, ['offer', 'entry', 'grant', 'estimates'])) return undefined;
  const o = v.offer, e = v.entry, g = v.grant, est = v.estimates;
  const offer = exactKeys(o, ['state']) && oneOf(MCP_OFFERS, o.state) ? { state: o.state } : undefined;
  const entry = e === null ? null : exactKeys(e, ['id', 'state']) && uuid(e.id) && oneOf(MCP_ENTRY_STATES, e.state) ? { id: e.id, state: e.state } : undefined;
  const grant = g === null || g === 'missing' || g === 'unknown' ? g : exactKeys(g, ['revision', 'sessions', 'usage', 'control']) && count(g.revision) && g.revision >= 1 && count(g.usage)
    && typeof g.control === 'boolean' && (g.sessions === null || (exactKeys(g.sessions, ['profiles', 'projects']) && count(g.sessions.profiles) && count(g.sessions.projects)))
    ? { revision: g.revision, sessions: g.sessions === null ? null : { profiles: (g.sessions as { profiles: number }).profiles, projects: (g.sessions as { projects: number }).projects }, usage: g.usage, control: g.control } : undefined;
  const estimates = est === null ? null : exactKeys(est, ['read', 'control']) && count(est.read) && count(est.control) ? { read: est.read, control: est.control } : undefined;
  return offer && entry !== undefined && grant !== undefined && estimates !== undefined ? { offer, entry, grant, estimates } : undefined;
}

/** V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 section 3): the Xaibo MCP row's view for one profile. Enums, an entry id, counts and
 *  the M10 estimates; never a credential, a registration id or a path. */
export interface McpView {
  offer: { state: (typeof MCP_OFFERS)[number] };
  entry: { id: string; state: (typeof MCP_ENTRY_STATES)[number] } | null;
  grant: { revision: number; sessions: { profiles: number; projects: number } | null; usage: number; control: boolean } | 'missing' | 'unknown' | null;
  estimates: { read: number; control: number } | null;
}

export interface NotifyView {
  offer: { state: 'unverified' | 'connected' | 'conflict' | 'unknown' | 'absent' } | { state: 'existing'; layout: 'supported' | 'unsupported' };
  entry: { id: string; state: 'configured'; original: boolean } | null;
  data: IntegrationRow['receipt'];
}
function parseTelemetry(t: unknown): TelemetryView | null | undefined {
  if (t === null) return null;
  if (!exactKeys(t, ['offer', 'receiver', 'entry']) && !exactKeys(t, ['offer', 'receiver', 'entry', 'data'])) return undefined;
  const o = t.offer, r = t.receiver, e = t.entry, d = 'data' in t ? t.data : null;
  // XAIBO-PROD-741 (GB-1 a2): dropped (records Xaibo's limits dropped) is optional for older fixtures; the service always sends it
  const data = d === null ? null : (exactKeys(d, ['firstAt', 'lastAt', 'correlation']) || (exactKeys(d, ['firstAt', 'lastAt', 'correlation', 'dropped']) && count(d.dropped)))
    && count(d.firstAt) && count(d.lastAt) && d.firstAt <= d.lastAt && (d.correlation === null || oneOf(['native', 'missing'] as const, d.correlation))
    ? { firstAt: d.firstAt, lastAt: d.lastAt, correlation: d.correlation as 'native' | 'missing' | null, ...('dropped' in d ? { dropped: d.dropped as number } : {}) } : undefined;
  if (data === undefined || (data !== null && e === null)) return undefined; // diff review nit: a receipt only with an entry
  const offer = exactKeys(o, ['state']) && oneOf(TELEMETRY_OFFERS, o.state) ? { state: o.state }
    : exactKeys(o, ['state', 'layout', 'contentOn']) && o.state === 'existing' && oneOf(['supported', 'unsupported'] as const, o.layout) && typeof o.contentOn === 'boolean'
      ? { state: 'existing' as const, layout: o.layout, contentOn: o.contentOn } : undefined;
  const receiver = exactKeys(r, ['state', 'port']) && oneOf(['off', 'listening', 'unavailable'] as const, r.state) && (r.port === null || (count(r.port) && r.port >= 1 && r.port <= 65535))
    ? { state: r.state, port: r.port as number | null } : undefined;
  const entry = e === null ? null : exactKeys(e, ['id', 'state']) && uuid(e.id) && oneOf(TELEMETRY_ENTRY_STATES, e.state) ? { id: e.id, state: e.state } : undefined;
  return offer && receiver && entry !== undefined ? { offer, receiver, entry, data } : undefined;
}
/** XAIBO-PROD-739 (V1B-T06c2, design review 5): strict; a receipt only with an entry and only a notify hook delivery; an entry may sit
 *  beside any offer (a Codex upgrade makes the offer unverified while the entry stays). */
function parseNotify(n: unknown): NotifyView | null | undefined {
  if (n === null) return null;
  if (!exactKeys(n, ['offer', 'entry', 'data'])) return undefined;
  const o = n.offer, e = n.entry, d = n.data;
  const offer: NotifyView['offer'] | undefined = exactKeys(o, ['state']) && oneOf(['unverified', 'connected', 'conflict', 'unknown', 'absent'] as const, o.state) ? { state: o.state }
    : exactKeys(o, ['state', 'layout']) && o.state === 'existing' && oneOf(['supported', 'unsupported'] as const, o.layout) ? { state: 'existing', layout: o.layout } : undefined;
  const entry = e === null ? null : exactKeys(e, ['id', 'state', 'original']) && uuid(e.id) && e.state === 'configured' && typeof e.original === 'boolean'
    ? { id: e.id, state: 'configured' as const, original: e.original } : undefined;
  const data = d === null ? null : exactKeys(d, ['source', 'event', 'receivedAt']) && d.source === 'hook' && d.event === 'notify' && count(d.receivedAt)
    ? { source: 'hook' as const, event: 'notify', receivedAt: d.receivedAt } : undefined;
  if (!offer || entry === undefined || data === undefined || (data !== null && entry === null)) return undefined;
  return { offer, entry, data };
}
export type IntegrationDetailResult = { status: 'ready'; observedAt: number; value: IntegrationDetail } | { status: 'refused'; code: (typeof DETAIL_REFUSALS)[number] };
function parseIntegrationDetail(x: unknown): IntegrationDetailResult | undefined {
  if (exactKeys(x, ['status', 'code']) && x.status === 'refused') return oneOf(DETAIL_REFUSALS, x.code) ? { status: 'refused', code: x.code } : undefined;
  if (!exactKeys(x, ['status', 'observedAt', 'value']) || x.status !== 'ready' || !count(x.observedAt)) return undefined;
  const v = x.value;
  const KEYS = ['row', 'profiles', 'entries', 'trustSteps', 'boundary', 'compatibility', 'grants'];
  // XAIBO-PROD-739 (design review 5): telemetry and notify each optional (older fixtures)
  if (!isObj(v) || !exactKeys(v, [...KEYS, ...(['telemetry', 'notify', 'mcp'] as const).filter((k) => k in v)])) return undefined;
  const row = parseIntegrationRow(v.row), grants = parseGrants(v.grants), telemetry = 'telemetry' in v ? parseTelemetry(v.telemetry) : null;
  const notify = 'notify' in v ? parseNotify(v.notify) : null;
  const mcp = 'mcp' in v ? (v.mcp === null ? null : parseMcpView(v.mcp)) : null; // V1C-T09b
  const ok = row && bounded(v.profiles, REMOVAL_LIMIT) && v.profiles.every((p) => exactKeys(p, ['id', 'label']) && uuid(p.id) && text(p.label, 512))
    && bounded(v.entries, REMOVAL_LIMIT) && v.entries.every((e) => exactKeys(e, ['entry', 'route', 'state', 'reason']) && uuid(e.entry) && route(e.route)
      && oneOf(RECONCILE_STATES, e.state) && (e.reason === null || connectCode(e.reason)))
    && bounded(v.trustSteps, CONNECT_LIMITS.trust) && v.trustSteps.every(longText) && (v.boundary === null || count(v.boundary))
    && bounded(v.compatibility, 16) && v.compatibility.every((l) => text(l, 256)) && grants !== undefined && telemetry !== undefined && notify !== undefined && mcp !== undefined;
  if (!ok) return undefined;
  // code review L3: the fields agree: trust steps only while awaiting trust; a profile-less row has no entries or boundary; the
  // row's own profile is listed
  const pid = row.key.profileId, d = v as unknown as IntegrationDetail;
  // XAIBO-PROD-732 (diff review NIT-1): a telemetry view only on a profile row; XAIBO-PROD-735: generic profiles too, never agy or Gemini
  if (telemetry && (pid === null || row.key.agent === 'agy' || row.key.agent === 'gemini')) return undefined;
  if (notify && (pid === null || row.key.agent !== 'codex')) return undefined; // XAIBO-PROD-739: a Codex profile row only
  if (mcp && pid === null) return undefined; // V1C-T09b: a profile row only
  if ((d.trustSteps.length && row.state !== 'awaiting-trust') || (pid === null && (d.entries.length || d.boundary !== null))
    || (pid !== null && !d.profiles.some((p) => p.id === pid))) return undefined;
  return { status: 'ready', observedAt: x.observedAt, value: { row, profiles: d.profiles.map((p) => ({ ...p })), entries: d.entries.map((e) => ({ ...e })), trustSteps: [...d.trustSteps], boundary: d.boundary, compatibility: [...d.compatibility], grants, telemetry: telemetry ?? null, notify: notify ?? null, mcp: mcp ?? null } };
}
function parseIntegrationPage(x: unknown): IntegrationPageResult | undefined {
  if (exactKeys(x, ['status', 'code']) && x.status === 'refused') return oneOf(INTEGRATION_REFUSALS, x.code) ? { status: 'refused', code: x.code } : undefined;
  if (!exactKeys(x, ['status', 'observedAt', 'value']) || x.status !== 'ready' || !count(x.observedAt)) return undefined;
  const v = x.value;
  if (!exactKeys(v, ['rows', 'previous', 'next']) || !Array.isArray(v.rows) || v.rows.length > INTEGRATION_PAGE_MAX) return undefined;
  const rows = v.rows.map(parseIntegrationRow);
  const previous = v.previous === null ? null : parseIntegrationKey(v.previous), next = v.next === null ? null : parseIntegrationKey(v.next);
  if (rows.some((r) => r === undefined) || previous === undefined || next === undefined) return undefined;
  return { status: 'ready', observedAt: x.observedAt, value: { rows: rows as IntegrationRow[], previous, next } };
}

// XAIBO-PROD-597 (P6-T08a slice B; D-P6-20, SEC5; security review): grant wire types. The renderer asks main with ids only
// (GrantAsk over ipcMain.handle('grant')); main alone sends grantOffer/grantConfirm to the service and gets the bounded offer
// back in a grant ServiceEvent, never on a renderer port; revoke is an ids-only port request. The service types (slice A) live
// here so main can name them.
export type GrantRequest = { action: 'root'; agent: string; root: string } | { action: 'probe'; agent: string; binary: string; file: string } | { action: 'setup'; agent: string };
const OFFER_REFUSALS = ['not-found', 'root-unavailable', 'root-not-approved', 'executable-invalid', 'unavailable'] as const;
const CONFIRM_REFUSALS = ['stale', 'unavailable', 'failed'] as const;
export type GrantRefusal = (typeof OFFER_REFUSALS)[number];
/** What main's native confirmation shows: the entry, the exact folder or file, the probe's argv or the setup's ops; never sent
 *  to the renderer. binding: an HMAC (per-boot key, 5-minute bucket) of everything shown and stored. */
export interface GrantOffer {
  action: GrantRequest['action']; agent: string; name: string; id: string | null; root: string; path: string;
  argv: string[] | null; ops: { pointer: string; value: string }[] | null; binding: string;
}
export type GrantOfferResult = { status: 'offer'; offer: GrantOffer } | { status: 'refused'; code: GrantRefusal };
export type GrantConfirmResult = { status: 'granted' } | { status: 'refused'; code: (typeof CONFIRM_REFUSALS)[number] };
export type RevokeTarget = { kind: 'root' | 'probe'; id: string } | { kind: 'setup' };
const REVOKE_RESULTS = ['revoked', 'unchanged', 'not-found', 'unavailable'] as const;
export type RevokeResult = (typeof REVOKE_RESULTS)[number];
/** Grant state for the integration detail, one state per declared item; no paths, digests or argv. */
export interface GrantState {
  roots: { id: string; state: 'approved' | 'stale' | 'none' | 'unavailable' }[];
  probes: { binary: string; state: 'granted' | 'stale' | 'none' }[];
  setup: { root: string; state: 'granted' | 'stale' | 'none' } | null;
}
export type GrantAsk = { action: 'root'; agent: string; root: string } | { action: 'probe'; agent: string; binary: string } | { action: 'setup'; agent: string };
const GRANT_CODES = ['not-found', 'root-unavailable', 'root-not-approved', 'executable-invalid', 'stale', 'busy', 'unavailable', 'failed', 'invalid', 'oversize', 'unknown'] as const;
/** unknown: the confirm was sent but no reply came in time (the grant may have been written: reread, never retry). */
export type GrantOutcome = { status: 'granted' } | { status: 'cancelled' } | { status: 'refused'; code: (typeof GRANT_CODES)[number] };
const REFUSED_CODES = [...OFFER_REFUSALS, ...CONFIRM_REFUSALS] as const;
const refId = (x: unknown): x is string => typeof x === 'string' && AGENT_ID.test(x);
const absPath = (x: unknown): x is string => text(x, 4096) && x.startsWith('/') && !x.includes('\0');
const BINDING = /^[0-9a-f]{64}$/;

export function parseGrantAsk(x: unknown): GrantAsk | null {
  if (!isObj(x) || !refId(x.agent)) return null;
  if (x.action === 'root') return exactKeys(x, ['action', 'agent', 'root']) && refId(x.root) ? { action: 'root', agent: x.agent, root: x.root } : null;
  if (x.action === 'probe') return exactKeys(x, ['action', 'agent', 'binary']) && refId(x.binary) ? { action: 'probe', agent: x.agent, binary: x.binary } : null;
  return x.action === 'setup' && exactKeys(x, ['action', 'agent']) ? { action: 'setup', agent: x.agent } : null;
}
function parseGrantRequest(x: unknown): GrantRequest | null {
  if (!isObj(x) || x.action !== 'probe') return parseGrantAsk(x) as Exclude<GrantAsk, { action: 'probe' }> | null; // a probe ask carries no file
  return exactKeys(x, ['action', 'agent', 'binary', 'file']) && refId(x.agent) && refId(x.binary) && absPath(x.file) ? { action: 'probe', agent: x.agent, binary: x.binary, file: x.file } : null;
}
export function parseGrantOutcome(x: unknown): GrantOutcome | null {
  if (exactKeys(x, ['status']) && (x.status === 'granted' || x.status === 'cancelled')) return { status: x.status };
  return exactKeys(x, ['status', 'code']) && x.status === 'refused' && oneOf(GRANT_CODES, x.code) ? { status: 'refused', code: x.code } : null;
}
function parseGrantResult(r: unknown): GrantOfferResult | GrantConfirmResult | null {
  if (exactKeys(r, ['status']) && r.status === 'granted') return { status: 'granted' };
  if (exactKeys(r, ['status', 'code']) && r.status === 'refused') return oneOf(REFUSED_CODES, r.code) ? { status: 'refused', code: r.code } as GrantOfferResult | GrantConfirmResult : null;
  if (!exactKeys(r, ['status', 'offer']) || r.status !== 'offer') return null;
  const o = r.offer;
  const ok = exactKeys(o, ['action', 'agent', 'name', 'id', 'root', 'path', 'argv', 'ops', 'binding']) && oneOf(['root', 'probe', 'setup'] as const, o.action) && refId(o.agent)
    && text(o.name, 64) && (o.id === null || refId(o.id)) && absPath(o.root) && absPath(o.path)
    && (o.argv === null || (bounded(o.argv, 5) && o.argv.every((a) => text(a, 4096))))
    && (o.ops === null || (bounded(o.ops, 16) && o.ops.every((p) => exactKeys(p, ['pointer', 'value']) && text(p.pointer, 256) && text(p.value, 256))))
    && typeof o.binding === 'string' && BINDING.test(o.binding);
  if (!ok) return null;
  const v = o as unknown as GrantOffer;
  return { status: 'offer', offer: { ...v, argv: v.argv && [...v.argv], ops: v.ops && v.ops.map((p) => ({ ...p })) } };
}
// XAIBO-PROD-600 (P6-T12 slice 2; D-P6-21; plan and security review .handoff/p6-t12-slice2-plan.md): main's native confirmation
// of a real-class apply. The renderer asks main with a kind and a preview id only (ApplyAsk, invoke 'confirm-apply'); main alone
// sends applyOffer/applyConfirm (the renderer port has neither); the offer's items are labelled from a closed set and carry
// values main quotes; a confirmed apply answers with the request's own reply shape, through its own bound check.
const APPLY_KINDS = ['connect', 'removal', 'cleanup', 'lock-clear', 'telemetry', 'notify', 'mcp', 'mcp-grant'] as const; // V1C-T09a: mcp, mcp-grant // XAIBO-PROD-613: lock-clear; XAIBO-PROD-732: telemetry; XAIBO-PROD-739: notify
export type ApplyKind = (typeof APPLY_KINDS)[number];
export interface ApplyAsk { kind: ApplyKind; previewId: string }
const APPLY_LABELS = ['agent', 'profile', 'folder', 'scope', 'file', 'change', 'value', 'retention', 'tee', 'helper', 'entries', 'real-entries', 'records', 'backups', 'manual', 'grant'] as const; // V1C-T09a: grant
export type ApplyLabel = (typeof APPLY_LABELS)[number];
export const APPLY_ITEMS = 64;
export interface ApplyOffer { kind: ApplyKind; previewId: string; items: [ApplyLabel, string][]; binding: string }
/** unknown: the confirm was sent but no reply came (the apply may have run: reread, never retry). */
const APPLY_REFUSALS = ['not-real', 'preview-invalid', 'preview-expired', 'stale', 'oversize', 'bounds-unavailable', 'unavailable', 'starting', 'read-only', 'busy', 'stale-lock', 'lock-unknown', 'lock-changed', 'lock-free', 'lock-manual', 'failed', 'unknown', 'invalid'] as const;
export type ApplyRefusal = { status: 'refused'; code: (typeof APPLY_REFUSALS)[number] };
/** V1C-T09a: an MCP grant save confirmed by main: the new revision, or a refusal (the editor keeps its edits). */
export type McpGrantReply = { status: 'saved'; revision: number } | ConnectRefused;
export const parseMcpGrantReply = (r: unknown): McpGrantReply | null =>
  (refusal(r) ? r as ConnectRefused : exactKeys(r, ['status', 'revision']) && r.status === 'saved' && count(r.revision) && r.revision >= 1 ? { status: 'saved', revision: r.revision } : null);
export type ApplyReply = ConnectReply | RemovalReply | CleanupReply | LockClearReply | McpGrantReply;
export type ApplyOfferResult = { status: 'offer'; offer: ApplyOffer } | ApplyRefusal;
export type ApplyConfirmResult = { status: 'done'; kind: ApplyKind; reply: ApplyReply } | ApplyRefusal;
export type ApplyOutcome = { status: 'cancelled' } | ApplyConfirmResult;
export const applyRefusal = (code: string): ApplyRefusal => ({ status: 'refused', code: oneOf(APPLY_REFUSALS, code) ? code : 'failed' });

export function parseApplyAsk(x: unknown): ApplyAsk | null {
  return exactKeys(x, ['kind', 'previewId']) && oneOf(APPLY_KINDS, x.kind) && uuid(x.previewId) ? { kind: x.kind, previewId: x.previewId } : null;
}
const applyReply = (kind: ApplyKind, r: unknown): ApplyReply | null =>
  (kind === 'connect' || kind === 'telemetry' || kind === 'notify' || kind === 'mcp' ? parseConnectReply(r) : kind === 'mcp-grant' ? parseMcpGrantReply(r) : kind === 'removal' ? parseRemovalReply('removalApply', r) : kind === 'cleanup' ? parseCleanupReply('cleanupApply', r)
    : refusal(r) ? r as ConnectRefused : exactKeys(r, ['status']) && r.status === 'cleared' ? { status: 'cleared' } : null);
function parseApplyResult(x: unknown): ApplyOfferResult | ApplyConfirmResult | null {
  if (exactKeys(x, ['status', 'code']) && x.status === 'refused') return oneOf(APPLY_REFUSALS, x.code) ? { status: 'refused', code: x.code } : null;
  if (exactKeys(x, ['status', 'kind', 'reply']) && x.status === 'done' && oneOf(APPLY_KINDS, x.kind)) {
    const reply = applyReply(x.kind, x.reply);
    return reply ? { status: 'done', kind: x.kind, reply } : null;
  }
  if (!exactKeys(x, ['status', 'offer']) || x.status !== 'offer') return null;
  const o = x.offer;
  if (!exactKeys(o, ['kind', 'previewId', 'items', 'binding']) || !oneOf(APPLY_KINDS, o.kind) || !uuid(o.previewId) || typeof o.binding !== 'string' || !BINDING.test(o.binding)) return null;
  if (!bounded(o.items, APPLY_ITEMS)) return null;
  const items: [ApplyLabel, string][] = [];
  for (const it of o.items) {
    if (!Array.isArray(it) || it.length !== 2 || !oneOf(APPLY_LABELS, it[0]) || !text(it[1], 4096)) return null;
    items.push([it[0], it[1]]);
  }
  return { status: 'offer', offer: { kind: o.kind, previewId: o.previewId, items, binding: o.binding } };
}

/** XAIBO-PROD-601 (P6-T12 slice 3): the renderer's check of main's confirm-apply result (cancelled, done or refused; never an offer). */
export function parseApplyOutcome(x: unknown): ApplyOutcome | null {
  if (exactKeys(x, ['status']) && x.status === 'cancelled') return { status: 'cancelled' };
  const r = parseApplyResult(x);
  return r && r.status !== 'offer' ? r : null;
}
function parseRevokeTarget(t: unknown): RevokeTarget | null {
  if (exactKeys(t, ['kind', 'id']) && (t.kind === 'root' || t.kind === 'probe') && refId(t.id)) return { kind: t.kind, id: t.id };
  return exactKeys(t, ['kind']) && t.kind === 'setup' ? { kind: 'setup' } : null;
}
function parseGrants(g: unknown): GrantState | 'unavailable' | null | undefined {
  if (g === null || g === 'unavailable') return g;
  if (!exactKeys(g, ['roots', 'probes', 'setup']) || !bounded(g.roots, 4) || !bounded(g.probes, 8)) return undefined;
  const ok = g.roots.every((r) => exactKeys(r, ['id', 'state']) && refId(r.id) && oneOf(['approved', 'stale', 'none', 'unavailable'] as const, r.state))
    && g.probes.every((p) => exactKeys(p, ['binary', 'state']) && refId(p.binary) && oneOf(['granted', 'stale', 'none'] as const, p.state))
    && (g.setup === null || (exactKeys(g.setup, ['root', 'state']) && refId(g.setup.root) && oneOf(['granted', 'stale', 'none'] as const, g.setup.state)));
  if (!ok) return undefined;
  const v = g as unknown as GrantState;
  return { roots: v.roots.map((r) => ({ ...r })), probes: v.probes.map((p) => ({ ...p })), setup: v.setup && { ...v.setup } };
}

// V1B-T12a (XAIBO-PROD-720) local metrics schema; XAIBO-PROD-721 (V1B-T12b review #14): moved here from shared/metrics.ts
// (which re-exports it) so the renderer can re-validate main's Diagnostics replies without node imports.
export const METRIC_KEYS = ['hookN', 'hookSumMs', 'hookMaxMs', 'fileN', 'fileSumMs', 'fileMaxMs', 'paintN', 'paintSumMs', 'paintMaxMs',
  'queueAgeMaxMs', 'backlogMax', 'rssBytes', 'heapUsedBytes', 'cpuUserUs', 'cpuSystemUs', 'accepted', 'committed',
  'err_ENOSPC', 'err_EDQUOT', 'err_EACCES', 'err_EPERM', 'err_ENOENT', 'err_EMFILE', 'err_SQLITE_BUSY', 'err_OTHER'] as const;
export type MetricKey = (typeof METRIC_KEYS)[number];
const MS = 86_400_000, SUM_MS = 1e12, BYTES = 2 ** 40, COUNT = 1e9, CPU_US = 1e12;
/** Upper bound per key: the store clamps to it, the validator rejects above it. */
export const METRIC_CAP: Record<MetricKey, number> = Object.fromEntries(METRIC_KEYS.map((k) => [k,
  k.endsWith('SumMs') ? SUM_MS : k.endsWith('Ms') ? MS : k.endsWith('Bytes') ? BYTES : k.endsWith('Us') ? CPU_US : COUNT])) as Record<MetricKey, number>;
export const METRIC_GAP_REASONS = ['restart', 'disk-full', 'interrupted'] as const;
export type MetricGapReason = (typeof METRIC_GAP_REASONS)[number];
export type MetricSample = { v: 1; t0: number; t1: number; m: Partial<Record<MetricKey, number>>; gap?: { from: number; to: number; reason: MetricGapReason } };

const METRIC_KEY_SET = new Set<string>(METRIC_KEYS);
/** The whole sample, or null on any wrong key, type, value or shape (never a partial sample). */
export function validateSample(x: unknown): MetricSample | null {
  if (!(exactKeys(x, ['v', 't0', 't1', 'm']) || exactKeys(x, ['v', 't0', 't1', 'm', 'gap']))) return null;
  const { t0, t1, m, gap } = x;
  if (x.v !== 1 || !safeInt(t0) || !safeInt(t1) || t0 >= t1 || !isObj(m)) return null;
  const out: MetricSample = { v: 1, t0, t1, m: {} };
  for (const [k, n] of Object.entries(m)) {
    if (!METRIC_KEY_SET.has(k) || typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > METRIC_CAP[k as MetricKey]) return null;
    out.m[k as MetricKey] = n;
  }
  if (gap !== undefined) {
    if (!exactKeys(gap, ['from', 'to', 'reason']) || !safeInt(gap.from) || !safeInt(gap.to) || gap.from >= gap.to || gap.to > t0
      || !oneOf(METRIC_GAP_REASONS, gap.reason)) return null;
    out.gap = { from: gap.from, to: gap.to, reason: gap.reason };
  }
  return out;
}

/** XAIBO-PROD-721 (V1B-T12b; design §6.16.5, §5.2): the Diagnostics query channel renderer -> main. Main fixes the page size. */
export const METRICS_PAGE = 50;
export type MetricsRequest = { op: 'page'; before?: number } | { op: 'export' };
/** paused: the metrics store's reason from the latest service report (0 recording, 1 paused, 2 paused: disk full); null before one. */
export type MetricsPage = { status: 'ok'; now: number; samples: MetricSample[]; more: boolean; skipped: number; bytes: number | null; oldest: number | null; paused: 0 | 1 | 2 | null };
export type MetricsReply = MetricsPage | { status: 'saved' | 'canceled' | 'failed' | 'invalid' };
export function parseMetricsRequest(x: unknown): MetricsRequest | null {
  if (exactKeys(x, ['op']) && (x.op === 'page' || x.op === 'export')) return { op: x.op };
  // review r2 #5, security review L3: at most the last ms of year 9999, so the reader's YYYY-MM-DD day cut-off holds
  return exactKeys(x, ['op', 'before']) && x.op === 'page' && Number.isSafeInteger(x.before) && (x.before as number) > 0 && (x.before as number) <= 253_402_300_799_999
    ? { op: 'page', before: x.before as number } : null;
}
export function parseMetricsReply(x: unknown): MetricsReply | null {
  if (exactKeys(x, ['status'])) return oneOf(['saved', 'canceled', 'failed', 'invalid'] as const, x.status) ? { status: x.status } : null;
  if (!exactKeys(x, ['status', 'now', 'samples', 'more', 'skipped', 'bytes', 'oldest', 'paused']) || x.status !== 'ok') return null;
  const { now, samples, more, skipped, bytes, oldest, paused } = x;
  if (!count(now) || !Array.isArray(samples) || samples.length > METRICS_PAGE || typeof more !== 'boolean' || !count(skipped)
    || !bytesOrNull(bytes) || !(oldest === null || count(oldest)) || !(paused === null || paused === 0 || paused === 1 || paused === 2)) return null;
  const valid = samples.map(validateSample);
  return valid.every((s): s is MetricSample => s !== null) ? { status: 'ok', now, samples: valid, more, skipped, bytes, oldest, paused } : null;
}
