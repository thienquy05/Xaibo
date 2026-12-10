// XAIBO-PROD-558 (P6-T03 part 1b; design: Codex §1-2 and the part 1b review in .handoff/p6-t03-design.md): the Connect IPC
// over the part 1a core. Requests carry a profile id, selections or a preview id only (parsePortRequest); a preview belongs
// to the port that asked. Every request gets a reply: read-only and starting refusals first, any throw becomes `failed`.
// Replies pass the shared bound check (parseConnectReply): an over-bound one is refused as too-large, never truncated, and
// the retention offer goes out without its ops.
import os from 'node:os';
import path from 'node:path';
import { applyRefusal, IPC_VERSION, parseMcpGrantReply, parseMcpProposeReply, parseCleanupReply, parseConnectReply, parseRemovalReply, type CleanupReply, type ConnectReply, type PortMessage, type PortRequest, type RemovalReply, type LockClearPreviewReply, type LockClearReply, type ApplyAsk, type ApplyConfirmResult, type ApplyOfferResult } from '../shared/ipc.ts';
import { CLAUDE_MANAGED_DIR } from './adapters/claude/hooks.ts';
import type { LoginEnv } from './catalog/env.ts';
import type { Detection, Profile } from './catalog/detect.ts';
import type { Catalog } from './catalog/validate.ts';
import type { RetentionOffer } from './catalog/setup-plans.ts';
import { agentRootsFrom, deniedRootsFrom, real } from './config/bounds.ts';
import type { ConnectContext, createConnect } from './integrations/connect.ts';
import { isMcpAgent, MCP_ROUTE } from './integrations/mcp.ts';

export type Connect = ReturnType<typeof createConnect>;
export type IntegrationsRequest = Extract<PortRequest, { type: 'connectPreview' | 'connectApply' | 'removalPreview' | 'removalApply' | 'cleanupPreview' | 'cleanupApply' | 'teePreview' | 'teeRemovalPreview' | 'lockClearPreview' | 'telemetryPreview' | 'telemetryApply' | 'telemetryRemovalPreview' | 'notifyPreview' | 'notifyApply' | 'notifyRemovalPreview' | 'mcpPreview' | 'mcpRevoke' | 'mcpRemovalPreview' | 'mcpPropose' }>;
export interface IntegrationsDeps {
  /** The store refused writes (a newer schema may own the manifest): every request is refused. */
  readOnly: boolean;
  /** Read inside the reply guard (review L-1): null until profiles are synced (`starting`); 'unavailable' when startup ended
   *  without a profile sync (review L-2). */
  connect: () => Connect | null | 'unavailable';
  /** The live synced profiles by id (never the DB table, which may keep old roots). */
  profile: (id: string) => Profile | undefined;
  /** XAIBO-PROD-576: every live synced profile (reconcile, Full Uninstall, cleanup). */
  profiles: () => readonly Profile[];
}

const REPO = path.resolve(import.meta.dirname, '..', '..'); // src/service or out/service; never the cwd
/** The service's Connect context. `bin` is main's XAIBO_BIN: the packaged resources/bin, or '' for the repo's helpers. */
export function connectContext(o: { dataDir: string; login: LoginEnv | null; bin: string; catalog: Catalog | null; detection: (agent: string) => Detection | undefined;
  setupAccess?: ConnectContext['setupAccess']; e2e?: boolean; otlp?: ConnectContext['otlp']; mcpCandidate?: ConnectContext['mcpCandidate']; mcpLabel?: ConnectContext['mcpLabel'] }): ConnectContext {
  const helpers = o.bin
    ? { hook: path.join(o.bin, 'xaibo-hook'), forwarder: path.join(o.bin, 'xaibo-forwarder'), statusline: path.join(o.bin, 'xaibo-statusline'), notify: path.join(o.bin, 'xaibo-notify'),
      mcp: path.join(o.bin, 'xaibo-mcp'), mcpServer: path.join(o.bin, 'xaibo-mcp-server') } // V1C-T09a
    : { hook: path.join(REPO, 'src', 'forwarder', 'xaibo-hook'), forwarder: path.join(REPO, '.cache', 'sea', 'xaibo-forwarder'), statusline: path.join(REPO, '.cache', 'sea', 'xaibo-statusline'),
      notify: path.join(REPO, 'src', 'forwarder', 'xaibo-notify'), mcp: path.join(REPO, 'src', 'forwarder', 'xaibo-mcp'), mcpServer: path.join(REPO, '.cache', 'sea', 'xaibo-mcp-server') }; // XAIBO-PROD-738; V1C-T09a
  // the temp dir for the dev CLI and tests, and in the packaged build only for its marked E2E/perf/audit runs (review L6,
  // XAIBO-PROD-611: e2e is the service's XAIBO_E2E=1, which reaches it only when main's trustedEnv kept it); resolved once
  const allowed = [...(!o.bin || o.e2e ? [real(os.tmpdir())] : []), ...(o.bin ? [] : [path.join(REPO, '.cache', 'profiles')])];
  return {
    dataDir: o.dataDir, denied: o.login ? deniedRootsFrom(o.login) : null, realRoots: o.login ? agentRootsFrom(o.login) : null, allowed, claudeManagedDir: CLAUDE_MANAGED_DIR, helpers,
    catalog: o.catalog, detection: o.detection, cliPath: o.login?.PATH ?? null, // part 2b: Claude route selection and the plugin CLI
    ...(o.setupAccess ? { setupAccess: o.setupAccess } : {}), // XAIBO-PROD-589: report agents' setup, read fresh per call
    ...(o.otlp ? { otlp: o.otlp } : {}), // XAIBO-PROD-731: the receiver, read per call
    ...(o.mcpCandidate ? { mcpCandidate: o.mcpCandidate } : {}), ...(o.mcpLabel ? { mcpLabel: o.mcpLabel } : {}), // V1C-T09a: grant candidates and labels over the service's store
  };
}

const refused = (code: string): ConnectReply => ({ status: 'refused', code });
const offer = (o: RetentionOffer | null) => (o === null ? null : o.offered ? { offered: true, from: o.from, to: o.to, layer: o.layer } : { offered: false, reason: o.reason, days: o.days });
/** The wire shape (no ops) through the shared bound check. */
function wire(r: unknown, wrote: boolean): ConnectReply {
  const shape = (x: Record<string, unknown>): Record<string, unknown> =>
    (x['status'] === 'preview' ? { ...x, retention: offer(x['retention'] as RetentionOffer | null) } : x['status'] === 'needs-preview' ? { ...x, preview: shape(x['preview'] as Record<string, unknown>) } : x);
  // review M-1: after apply, disconnect or uninstall something may have changed: never "refused", say partial and re-read
  return parseConnectReply(shape(r as Record<string, unknown>))
    ?? (wrote ? { status: 'partial', reverted: [], conflicts: [], remaining: [], code: 'too-large' } : refused('too-large'));
}

/** Part 2a review M3: a rejection escaping after dispatch may follow a write: partial (re-read), never refused. */
const AFTER_DISPATCH: ConnectReply = { status: 'partial', reverted: [], conflicts: [], remaining: [], code: 'failed' };
/** XAIBO-PROD-576: removal and cleanup replies through their own bound checks; over-bound after a write is partial, before it refused. */
/** XAIBO-PROD-732 (V1B-T04c, review r1 #1): the service's telemetry replies in the Connect shapes (one step, no retention or trust
 *  steps; applied with the entry id only), through the same bound check; over-bound after a write is partial, before it refused. */
function telemetryWire(r: unknown, wrote: boolean): ConnectReply {
  const shape = (x: Record<string, unknown>): Record<string, unknown> => (typeof x !== 'object' || x === null ? x : x['status'] === 'preview' // diff review NIT-2
    ? { status: 'preview', previewId: x['previewId'], profileId: x['profileId'], ttlMs: x['ttlMs'], steps: [x['step']], retention: null, trustSteps: [] }
    : x['status'] === 'applied' ? { status: 'applied', entries: [x['entry']], trustSteps: [] }
      : x['status'] === 'needs-preview' ? { status: 'needs-preview', preview: shape(x['preview'] as Record<string, unknown>) } : x);
  return parseConnectReply(shape(r as Record<string, unknown>))
    ?? (wrote ? { status: 'partial', reverted: [], conflicts: [], remaining: [], code: 'too-large' } : refused('too-large'));
}
function wireOther(type: 'removalPreview' | 'removalApply' | 'teeRemovalPreview' | 'telemetryRemovalPreview' | 'notifyRemovalPreview' | 'mcpRemovalPreview' | 'cleanupPreview' | 'cleanupApply', r: unknown, wrote: boolean): RemovalReply | CleanupReply {
  if (type === 'cleanupPreview' || type === 'cleanupApply') {
    return parseCleanupReply(type, r) ?? (wrote ? { status: 'partial', removed: [], left: [], code: 'too-large' } : refused('too-large') as CleanupReply);
  }
  return parseRemovalReply(type, r) ?? (wrote ? { status: 'partial', reverted: [], conflicts: [], remaining: [], code: 'too-large' } : refused('too-large') as RemovalReply);
}
/** The reply when a rejection escapes after dispatch (it may follow a write): partial in the request's own shape. */
export function afterDispatch(type: IntegrationsRequest['type']): ConnectReply | CleanupReply {
  if (type === 'cleanupApply') return { status: 'partial', removed: [], left: [], code: 'failed' };
  if (type === 'mcpRevoke' || type === 'mcpPropose') return refused('unknown'); // V1C-T09b: the revocation may have been written: reread
  return type === 'connectApply' || type === 'removalApply' || type === 'telemetryApply' || type === 'notifyApply' ? AFTER_DISPATCH : refused('failed'); // diff review L3: a preview writes nothing
}
/** XAIBO-PROD-600 (P6-T12 slice 2): main's applyOffer and applyConfirm (from the parent port only; never a renderer port).
 *  Always a reply; a confirmed apply's result goes through its request's own bound check (wire, wireOther). */
export async function answerApply(d: IntegrationsDeps, cmd: { type: 'applyOffer'; ask: ApplyAsk } | { type: 'applyConfirm'; ask: ApplyAsk; binding: string }): Promise<ApplyOfferResult | ApplyConfirmResult> {
  if (d.readOnly) return applyRefusal('read-only');
  const c = d.connect();
  if (c === null) return applyRefusal('starting');
  if (c === 'unavailable') return applyRefusal('unavailable');
  const { kind, previewId } = cmd.ask;
  if (cmd.type === 'applyOffer') {
    const r = c.applyOffer(kind, previewId, d.profiles());
    return r.status === 'offer' ? r : applyRefusal(r.code);
  }
  let r;
  try { r = await c.applyConfirmed(kind, previewId, cmd.binding, d.profiles()); } catch { return applyRefusal('unknown'); } // may follow a write
  if (r.status !== 'done') return applyRefusal(r.code);
  // V1C-T09a: an MCP opt-in answers in the telemetry shapes (the entry id only); a grant save its revision or a refusal
  const reply = kind === 'connect' ? wire(r.reply, true) : kind === 'telemetry' || kind === 'notify' || kind === 'mcp' ? telemetryWire(r.reply, true)
    : kind === 'mcp-grant' ? parseMcpGrantReply(r.reply) ?? refused('failed') : kind === 'lock-clear' ? r.reply as LockClearReply : wireOther(kind === 'removal' ? 'removalApply' : 'cleanupApply', r.reply, true);
  return { status: 'done', kind, reply };
}
export async function answerIntegrations(d: IntegrationsDeps, req: IntegrationsRequest, owner: object): Promise<PortMessage> {
  const send = (result: ConnectReply | RemovalReply | CleanupReply | LockClearPreviewReply) => ({ v: IPC_VERSION, type: req.type, id: req.id, result }) as PortMessage;
  if (d.readOnly) return send(refused('read-only'));
  let c: Connect, p: Profile | null = null;
  try { // before dispatch nothing is written: a throw is a refusal (review M2: never an unanswered request, never the error text)
    const got = d.connect();
    if (got === null) return send(refused('starting'));
    if (got === 'unavailable') return send(refused('unavailable'));
    c = got;
    if ((req.type === 'connectPreview' || req.type === 'removalPreview' || req.type === 'cleanupPreview' || req.type === 'teePreview' || req.type === 'teeRemovalPreview'
      || req.type === 'telemetryPreview' || req.type === 'telemetryRemovalPreview' || req.type === 'notifyPreview' || req.type === 'notifyRemovalPreview'
      || req.type === 'mcpPreview' || req.type === 'mcpRevoke' || req.type === 'mcpRemovalPreview' || req.type === 'mcpPropose') && req.profileId !== null) {
      p = d.profile(req.profileId) ?? null;
      if (!p) return send(refused('profile-not-found'));
    }
    // XAIBO-PROD-580 (R6): the separate tee, Claude only: on is a tee-only Connect preview, off the removal of its tee entry alone
    if ((req.type === 'teePreview' || req.type === 'teeRemovalPreview') && p!.agent !== 'claude') return send(refused('unsupported'));
    if (req.type === 'teePreview') return send(wire(c.previewConnect(p!, { retention: false, tee: true, teeOnly: true }, owner), false));
    if (req.type === 'teeRemovalPreview') return send(wireOther(req.type, c.previewRemoval(d.profiles(), p, owner, false, 'claude-tee'), false));
    // XAIBO-PROD-732: telemetry for Claude and Codex profiles; the removal route comes from the profile's agent (review r1 #9)
    if ((req.type === 'telemetryPreview' || req.type === 'telemetryRemovalPreview') && p!.agent !== 'claude' && p!.agent !== 'codex') return send(refused('unsupported'));
    if (req.type === 'telemetryPreview') return send(telemetryWire(await c.previewTelemetry(p!, req.replace, owner), false));
    if (req.type === 'telemetryRemovalPreview') return send(wireOther(req.type, c.previewRemoval(d.profiles(), p, owner, false, p!.agent === 'claude' ? 'claude-otel' : 'codex-otel'), false));
    // XAIBO-PROD-739 (V1B-T06c2): Codex notify for Codex profiles, in the telemetry reply shapes; a real profile's apply only through main
    if ((req.type === 'notifyPreview' || req.type === 'notifyRemovalPreview') && p!.agent !== 'codex') return send(refused('unsupported'));
    if (req.type === 'notifyPreview') return send(telemetryWire(c.previewNotify(p!, owner), false));
    if (req.type === 'notifyRemovalPreview') return send(wireOther(req.type, c.previewRemoval(d.profiles(), p, owner, false, 'codex-notify'), false));
    // V1C-T09b (record G): Xaibo MCP; the opt-in preview in the telemetry shapes, applied only through main (kind mcp); Revoke and the removal
    // preview by profile id (the service resolves the registration; the renderer never names it)
    if (req.type === 'mcpPreview') return send(telemetryWire(c.previewMcp(p!, req.access, owner), false));
    // V1C-J-C2 (security review 7): the route from the profile's agent, never from the renderer; any other agent is unsupported
    if (req.type === 'mcpRemovalPreview') return send(p && isMcpAgent(p.agent) ? wireOther(req.type, c.previewRemoval(d.profiles(), p, owner, false, MCP_ROUTE[p.agent]), false) : refused('unsupported'));
    // V1C-T09c: a grant edit at the revision read: saved (narrowing) or a proposal id only main's confirmation commits (kind mcp-grant)
    if (req.type === 'mcpPropose') return send((parseMcpProposeReply(c.proposeGrant(p!, req.revision, req.access, owner)) ?? { status: 'refused', code: 'failed' }) as never);
    if (req.type === 'mcpRevoke') { const r = c.revokeMcp(p!, req.revision); return send((r.status === 'revoked' ? { status: 'revoked' } : { status: 'refused', code: r.code }) as never); }
    if (req.type === 'connectPreview') return send(wire(c.previewConnect(p!, req.selections, owner), false));
    if (req.type === 'lockClearPreview') return send(c.previewLockClear(owner)); // XAIBO-PROD-613: an opaque id, or why not
    // XAIBO-PROD-576 (review R1/R4): read-only previews; Full Uninstall when no profile is named
    if (req.type === 'removalPreview') return send(wireOther(req.type, c.previewRemoval(d.profiles(), p, owner), false));
    if (req.type === 'cleanupPreview') {
      const all = d.profiles(), r = c.reconcile(all);
      if (r.status === 'blocked') return send(refused(r.code));
      const ids = r.entries.filter((e) => e.profileId === p!.id && e.state === 'disconnected-externally').map((e) => e.entry);
      return send(ids.length ? wireOther(req.type, c.previewCleanup(all, ids, owner, p!.id), false) : refused('nothing-to-clean'));
    }
  } catch { return send(refused('failed')); }
  try {
    if (req.type === 'removalApply') return send(wireOther(req.type, await c.applyRemoval(req.previewId, owner, d.profiles()), true));
    if (req.type === 'cleanupApply') return send(wireOther(req.type, await c.applyCleanup(req.previewId, owner), true));
    if (req.type === 'telemetryApply') return send(telemetryWire(await c.applyTelemetry(req.previewId, owner), true));
    if (req.type === 'notifyApply') return send(telemetryWire(await c.applyNotify(req.previewId, owner), true)); // XAIBO-PROD-739: never confirmed here
    return send(wire(await c.applyConnect(req.previewId, owner), true));
  } catch { return send(afterDispatch(req.type)); }
}
