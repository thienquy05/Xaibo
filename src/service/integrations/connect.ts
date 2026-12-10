// XAIBO-PROD-557 (P6-T03 part 1a; FR-30..FR-34, FR-45, EC-48, EC-73; design: Codex, .handoff/p6-t03-design.md; owner D-P6-06):
// Connect, Disconnect and Uninstall over the FR-32 engine routes, for disposable profiles; real profiles only while
// REAL_PROFILE_ENABLED (XAIBO-PROD-599, P6-T12 slice 1, D-P6-21: realBounds).
// previewConnect builds a profile's steps (Claude: settings-fallback hooks, then the retention raise, then the default-off
// tee; Codex: hooks plus guided trust steps, trust never written; agy: hooks; Gemini: not offered until S11) and holds them
// in memory by preview id. applyConnect applies step 1's stored Plan unchanged and rebuilds each later step, applying it
// only if it equals the previewed one (route, target, owned values with what they replace, created keys); otherwise, or when
// a step fails, this Connect is undone newest first and a new preview is shown. Disconnect and Uninstall revert newest
// first, each entry bounds-checked on its own, and stop on a target after a conflict, refusal or error.
// XAIBO-PROD-560 (part 2b; owner D-P6-07): Claude's route comes from the catalog and the detected version (plugin preferred,
// unverified otherwise); the plugin step is previewed (previewPlugin: settings, executable and interpreter identity) and
// installed through `claude plugin` under the operation lock, held across the awaits; retention and tee after it are rebuilt
// and applied only when equal to the preview (D-P6-06). Part 2c (XAIBO-PROD-561): Disconnect, Uninstall and this undo remove a
// plugin entry last on its file (after tee and retention) through the hardened uninstallPlugin.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstatSync, realpathSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isProfileKey } from '../../shared/hook-protocol.ts';
import { APPLY_ITEMS, isObj, REMOVAL_LIMIT, type ApplyKind, type ApplyLabel, type ApplyOffer, type McpView, type RemovalItem, type RemovalSummary, type NotifyView, type TelemetryView } from '../../shared/ipc.ts';
import { agyHooksFile, checkAgyInstall } from '../adapters/agy/setup.ts';
import {
  deployShim, installMcpPlugin, installPlugin, MCP_PLUGIN_REF, PLUGIN_REF, pluginHooks, previewMcpPlugin, previewPlugin, teePlan, uninstallMcpPlugin, uninstallPlugin, type PluginOptions, type PluginPreview,
} from '../adapters/claude/setup.ts';
import { codexHookOps, codexTrustSteps, shimPath } from '../adapters/codex/setup.ts';
import type { Detection, Profile } from '../catalog/detect.ts';
import type { Catalog } from '../catalog/validate.ts';
import { agyMcpOffer, claudeConnectRoute, claudeMcpOffer, claudeOtelOffer, MCP_PLUGIN_REAL, claudeRetentionOffer, codexMcpOffer, codexNotifyOffer, codexOtelOffer, reportOps, retentionOps, type McpOffer, type NotifyOffer, type OtelOffer, type RetentionOffer, type SetupAccess } from '../catalog/setup-plans.ts';
import { genericOtlpAgent, installOtel, otelPlan, type OtelOptions } from './otel.ts';
import { installNotify, notifyPlan, type NotifyOptions } from './notify.ts';
import { installMcp, isMcpAgent, MCP_ROUTE, mcpCommand, mcpPlan, registered, type McpAccess, type McpAgent, type McpOptions } from './mcp.ts';
import { createGrant, dropGrant, GrantError, onGrantWrite, revokeGrant, updateGrant, widens } from '../mcp-grants.ts';
import { readGrants, validRecord, type Grant, type Project } from '../../mcp/grants.ts';
import { mcpEstimate } from '../mcp-estimate.ts';
import type { Check } from '../mcp-scopes.ts';
import { readRegistrations, removeRegistration } from '../receivers/registrations.ts';
import { privateDir, real, REAL_PROFILE_ENABLED, writable } from '../config/bounds.ts';
import { acquireLock, judge, lockState, type Writer } from '../config/lock.ts';
import {
  apply, BACKUP_NAME, ConfigError, dropEntry, MCP_PLUGIN_FILES, MCP_ROUTES, OTEL_ROUTES, plan, privateDirs, readFile, readManifest, retireNotify, revert, within, type Bounds, type DiffLine, type ManifestEntry, type Op, type Plan, type Route,
} from '../config/transaction.ts';
import { owns, reconcile as scan, runsShim, XAIBO_SHIM, type Leftover, type ReconcileReport, type Target } from './reconcile.ts';

export interface ConnectContext {
  dataDir: string;
  /** Real agent roots (bounds.ts deniedRootsFrom); null or empty (login environment unreadable) refuses every call. */
  denied: string[] | null;
  /** Disposable roots a profile must be strictly below (bounds.ts writable). */
  allowed: string[];
  claudeManagedDir: string;
  /** The bundled helpers deployShim copies (xaibo-report sits beside `hook`). XAIBO-PROD-738: notify, the Codex notify shim (optional so
   *  contexts without notify support stay valid; a notify preview refuses helpers-unavailable without it). */
  helpers: { hook: string; forwarder: string; statusline: string; notify?: string; /** V1C-T09a: the xaibo-mcp shim and its SEA */ mcp?: string; mcpServer?: string };
  /** Part 2b: the bundled catalog (connectRoutes; null when it failed to load: Claude unverified), the live detection per agent
   *  and the login PATH the plugin CLI runs with (null: refused). */
  catalog: Catalog | null;
  detection: (agent: string) => Detection | undefined;
  cliPath: string | null;
  /** XAIBO-PROD-589 (P6-T09a slice B, D-P6-18): a report-v1 agent's declared setup and its access, read fresh on every call
   *  (boot: setupAccess over the private import store); null when the agent declares none. Absent: no report agents. */
  setupAccess?: (agent: string) => SetupAccess | null;
  /** Monotonic ms (default performance.now). */
  now?: () => number;
  /** Test only (part 2a review L4): passed to the engine's apply() to inject a failure after a step's rename. The service's
   *  connectContext() never sets it. */
  afterRename?: (file: string) => void;
  /** XAIBO-PROD-599 (code review M1): each agent's own real roots (bounds.ts agentRootsFrom); absent or null: no real profile. */
  realRoots?: Record<string, string[]> | null;
  /** Test only (XAIBO-PROD-599, review L8): overrides REAL_PROFILE_ENABLED. The service's connectContext() never sets it. */
  realProfiles?: boolean;
  /** XAIBO-PROD-731 (V1B-T04b, review r1 #5): the OTLP receiver, read per call (boot creates it after Connect may exist); null or
   *  absent: telemetry is refused receiver-unavailable. */
  otlp?: () => OtlpHandle | null;
  /** V1C-T09a: whether an identity is a current grant candidate (the service passes mcp-scopes isCandidate over its store); absent: none is. */
  mcpCandidate?: (c: Check) => boolean;
  /** V1C-T09a (code review C5): the human label beside an identity in main's confirmation (mcp-scopes labelOf); absent: "unknown". */
  mcpLabel?: (c: Check) => string | null;
  /** Test only (Q1): the Codex versions MCP registration is offered for (default MCP_VERIFIED.codex). The service never sets it. */
  mcpVerified?: readonly string[];
  /** Test only (V1C-J-C2): the agy versions MCP registration is offered for (default MCP_VERIFIED.agy). Never shared with codex. */
  mcpVerifiedAgy?: readonly string[];
  /** Test only (V1C-J-E2): the Claude versions the MCP plugin route is offered for (default MCP_VERIFIED.claude). Never shared. */
  mcpVerifiedClaude?: readonly string[];
  /** Test only (V1C-J-E2, security review S3): overrides MCP_PLUGIN_REAL. The service's connectContext() never sets it. */
  mcpPluginReal?: boolean;
  /** Test only: injected after the MCP config holds the block, before the scope is written. The service never sets it. */
  afterMcpApply?: () => void;
}
interface OtlpHandle { hold(): Promise<{ port: number; release(): void }>; sync(): Promise<void>; receiver(): { port: number } | null }
/** teeOnly (XAIBO-PROD-580, R6): the claude-tee step alone (the separate tee); never set from a renderer selection. */
export interface Selections { retention: boolean; tee: boolean; teeOnly?: boolean }
/** cli (the plugin step only): the detected version, the argv with the plugin folder as `<plugin-dir>` (review H2) and what
 *  the CLI writes, relative to the config dir. */
export interface StepView { route: Route; target: string; diff: DiffLine[]; cli?: { version: string; argv: string[][]; writes: string[] } }
export type Refused = { status: 'refused'; code: string };
/** Part 2: removed = records dropped; left = of those, the ids whose backup could not be removed (an inert leftover). */
export type CleanupPreview = { status: 'preview'; previewId: string; ttlMs: number; items: { entry: string; cleanup: Leftover[] }[] };
export type CleanupResult = { status: 'cleaned'; removed: string[]; left: string[] } | { status: 'needs-preview' }
  | { status: 'partial'; removed: string[]; left: string[]; code: string } | Refused;
/** XAIBO-PROD-576 (P6-T10 unit 3): a removal preview; profileId null = Full Uninstall (every recorded entry). */
export type RemovalPreview = { status: 'preview'; previewId: string; profileId: string | null; ttlMs: number; items: RemovalItem[] };
export type RemovalResult = Outcome | { status: 'needs-preview'; preview: RemovalPreview | Refused } | Refused;
export type Preview = { status: 'preview'; previewId: string; profileId: string; ttlMs: number; steps: StepView[]; retention: RetentionOffer | null; trustSteps: string[] };
export type ConnectResult = { status: 'applied'; entries: string[]; trustSteps: string[] } | { status: 'needs-preview'; preview: Preview | Refused }
  | Refused | (Outcome & { status: 'partial'; code: string });
export interface Outcome {
  status: 'disconnected' | 'partial';
  reverted: { entry: string; route: Route; result: string; summary?: RemovalSummary }[];
  conflicts: { entry: string; route: Route; pointer: string }[];
  /** reason: refused (outside the writable roots), blocked (a newer entry on that file stopped), plugin (part 2), or an error code */
  remaining: { entry: string; route: Route; reason: string }[];
}

const TTL_MS = 5 * 60_000;
const MAX_PREVIEWS = 32;
const fail = (code: ConfigError['code']): never => { throw new ConfigError(code); };
const refused = (code: string): Refused => ({ status: 'refused', code });
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const uid = process.getuid?.();

/** Design review H1: each agent's exact file and routes, used by preview and by Disconnect (never "anything under the root"). */
export function targetOf(p: Profile): Target | null {
  let root: string;
  try { root = realpathSync.native(p.root); } catch { return null; }
  // XAIBO-PROD-731: claude-otel writes the same settings.json; codex-otel writes config.toml beside hooks.json (same folder, same bounds)
  // V1C-J-E2: claude-mcp-plugin is recorded on the same settings.json (owns() by file and route)
  if (p.agent === 'claude') return { dir: root, file: path.join(root, 'settings.json'), routes: ['claude-plugin', 'claude-settings-fallback', 'claude-retention', 'claude-tee', 'claude-otel', 'claude-mcp-plugin'] };
  if (p.agent === 'codex') return { dir: root, file: path.join(root, 'hooks.json'), routes: ['codex-hooks'], config: path.join(root, 'config.toml'), configRoutes: ['codex-otel', 'codex-notify', 'codex-mcp'] };
  // agy's catalog root is <home>/.gemini/antigravity-cli, its hooks file <home>/.gemini/config/hooks.json (default origin only)
  if (p.agent === 'agy' && p.origin === 'default' && path.basename(root) === 'antigravity-cli' && path.basename(path.dirname(root)) === '.gemini') {
    const home = path.dirname(path.dirname(root));
    // V1C-J-C2 (record L r2.1 M1): mcp_config.json beside hooks.json is agy's second exact file, for agy-mcp only
    return { dir: home, file: agyHooksFile(home), routes: ['agy-hooks'], config: path.join(home, '.gemini', 'config', 'mcp_config.json'), configRoutes: ['agy-mcp'] };
  }
  return null; // Gemini (and anything else): not offered until verified (PRD EC-90, D-19, §6)
}

/** The settings-fallback hook groups: the plugin's hooks appended under /hooks/<event>, foreign hooks kept (D-2). */
const fallbackOps = (shim: string, key: string): Op[] =>
  Object.entries(pluginHooks(shim, key).hooks).flatMap(([ev, groups]) => groups.map((value) => ({ op: 'append' as const, pointer: `/hooks/${ev}`, value })));
/** Design review H2: hooks already running a Xaibo shim (even with the manifest lost) are never appended again. */
function noShim(file: string, agent: string) {
  const cur = readFile(file);
  if (!cur) return;
  let doc: unknown;
  try { doc = JSON.parse(cur.bytes.toString('utf8')); } catch { return fail('invalid-json'); }
  if (runsShim(doc, XAIBO_SHIM(agent))) fail('duplicate');
}

type Builder = [Route, () => Plan];
interface Plugin { o: PluginOptions; version: string }
/** owner: the requesting port (part 1b review L5); only that owner applies the preview. plugin: the confirmed plugin step. */
interface Held {
  profile: Profile; sel: Selections; owner: unknown; plugin: { o: PluginOptions; pp: PluginPreview } | null;
  /** XAIBO-PROD-589: the report access the preview was built from, rechecked at apply before any helper is deployed. */
  report: SetupAccess | null;
  steps: { route: Route; build: () => Plan; plan: Plan }[]; trust: string[]; expiresAt: number;
  /** XAIBO-PROD-600: a real-profile preview (realBounds), applied only through main's confirmation; the offer it showed. */
  real: boolean; retention: RetentionOffer | null;
}
const WRITES = ['settings.json', '.claude.json', 'plugins/known_marketplaces.json', 'plugins/installed_plugins.json', 'plugins/cache/'];
const pluginView = (pp: PluginPreview, version: string): StepView => ({
  route: 'claude-plugin', target: pp.target, diff: [{ pointer: `/enabledPlugins/${PLUGIN_REF}`, new: true }],
  cli: { version, argv: [['plugin', 'marketplace', 'add', '<plugin-dir>'], pp.argv[1]!], writes: WRITES },
});
/** V1C-J-E2 (Codex review 3): realpath as the engine's bind() takes it; null when unresolvable. */
const canonical = (f: string) => { try { return realpathSync(f); } catch { return null; } };
/** V1C-J-E2 (Codex review 2): the Claude MCP plugin conflict pointers Xaibo owns (its plugin files, marketplace, enabled key, the document). */
const MCP_OWNED_POINTERS: ReadonlySet<string> = new Set([...MCP_PLUGIN_FILES.map((f) => 'file:' + f), 'marketplace:xaibo-mcp', `/enabledPlugins/${MCP_PLUGIN_REF}`, '/']);
const regularFile = (f: string) => { try { return lstatSync(f).isFile(); } catch { return false; } };
/** XAIBO-PROD-749 (V1B-CL): the loopback port named in an otel entry's owned values; NaN when none (each caller checks its range). */
const portOf = (owned: readonly { value: unknown }[]) => Number(/http:\/\/127\.0\.0\.1:(\d+)/.exec(JSON.stringify(owned.map((o) => o.value)))?.[1] ?? NaN);

export function createConnect(ctx: ConnectContext) {
  const now = ctx.now ?? (() => performance.now());
  // code review M-c: no denylist means the real roots are unknown: refuse every call, never fail open
  const denied = ctx.denied?.length ? ctx.denied : null;
  /** The profile's own dir and the folder of the file written are both private and disposable (code review M-d: agy). */
  const permitted = (t: Target) => !!denied && writable(t.dir, ctx.allowed, denied) && writable(path.dirname(t.file), ctx.allowed, denied);
  // XAIBO-PROD-599 (P6-T12 slice 1, D-P6-21; design review H1-H3, M6): with REAL_PROFILE_ENABLED, a real profile's native
  // target: a default- or env-origin profile (never a renderer-chosen manual folder) whose own root is a known real root
  // (on the denylist), never one holding a home. Bounds: the file's own folder, with every other real root and Xaibo's data
  // dir still denied (a denied root holding the file refuses: overlapping roots), and every folder from the file's up to its
  // own root private to this user (a link refuses). ponytail: folders above the own root are not checked (the home, or an env
  // root's parents); check them if an env root ever sits in a shared folder.
  const realOn = ctx.realProfiles ?? REAL_PROFILE_ENABLED;
  const pluginReal = ctx.mcpPluginReal ?? MCP_PLUGIN_REAL; // V1C-J-E2 [M5]: the Claude MCP plugin route on real profiles
  const homes = [os.homedir(), os.userInfo().homedir].map(real);
  function realBounds(p: Profile, t: Target): Bounds | null {
    if (!realOn || !denied || (p.origin !== 'default' && p.origin !== 'env')) return null;
    const native = targetOf(p);
    if (!native || native.file !== t.file) return null;
    const own = p.agent === 'agy' ? path.dirname(real(p.root)) : native.dir; // agy: <home>/.gemini
    // code review M1: this agent's own root (never another agent's, e.g. CLAUDE_CONFIG_DIR=~/.codex), still on the denylist
    if (!ctx.realRoots?.[p.agent]?.includes(own) || !denied.includes(own) || homes.some((h) => within(h, own))) return null;
    const rest = [...denied.filter((x) => x !== own), real(ctx.dataDir)];
    if (rest.some((x) => within(t.file, x))) return null;
    for (let cur = path.dirname(t.file); ; cur = path.dirname(cur)) {
      if (!within(cur, own) || !privateDir(cur)) return null;
      if (cur === own) break;
    }
    return { root: path.dirname(t.file), denied: rest };
  }
  /** The disposable bounds as before, else a real profile's, else null (refused before any read). */
  const boundsFor = (p: Profile, t: Target): Bounds | null => (permitted(t) ? { root: t.dir, denied: denied! } : realBounds(p, t));
  const refusal = () => refused(realOn ? 'unsafe-profile' : 'real-profile');
  /** XAIBO-PROD-600 (review H1): the profile's target is a real one now (not disposable, real bounds). */
  const nowReal = (p: Profile) => { const t = targetFor(p); return !!t && !permitted(t) && !!realBounds(p, t); };
  /** XAIBO-PROD-600: a recorded entry on a real profile (outside the disposable roots, real bounds for a live profile). */
  const realEntry = (e: ManifestEntry, d: string[], profiles: readonly Profile[]) => !writable(path.dirname(e.target), ctx.allowed, d) && !!entryBounds(e, d, profiles);
  /** H3: a recorded entry's bounds: disposable by its folder, else only as a currently resolved real target of one of
   *  `profiles` (never the manifest alone; never the plugin route on a real root, decision A). */
  const entryBounds = (e: ManifestEntry, d: string[], profiles: readonly Profile[]): Bounds | null => {
    const dir = path.dirname(e.target);
    if (writable(dir, ctx.allowed, d)) return { root: real(dir), denied: d };
    if (e.route === 'claude-plugin') return null;
    if (e.route === 'claude-mcp-plugin' && !pluginReal) return null; // V1C-J-E2 [M5]: never on a real root while MCP_PLUGIN_REAL is false
    for (const p of profiles) {
      const t = targetOf(p);
      const b = t && owns(t, e) ? realBounds(p, t) : null;
      if (b) return b;
    }
    return null;
  };
  /** XAIBO-PROD-589: a native agent's file, else a report agent's declared file under its profile root, only while that root is
   *  the approved one (Disconnect and removal need no grant: reversal is authorized by the manifest, design §3), and never
   *  through a linked folder (code review M2: the manifest records the resolved path, so Disconnect would miss the entry).
   *  ponytail (code review L2): once the root approval lapses, per-profile Disconnect answers unverified and only Full
   *  Uninstall reverts the entry; resolve report targets from the manifest if that ever strands an owner. */
  const targetFor = (p: Profile, access = onceEach()): Target | null => {
    const native = targetOf(p);
    if (native) return native;
    const a = access(p.agent);
    if (!a?.root) return null;
    let root: string;
    try { root = realpathSync.native(p.root); } catch { return null; }
    if (root !== a.root) return null;
    const file = path.join(root, a.setup.file);
    try { if (realpathSync.native(path.dirname(file)) !== path.dirname(file)) return null; } catch { /* no parent folder: plan() refuses it */ }
    return { dir: root, file, routes: ['report-setup'] };
  };
  /** XAIBO-PROD-608 (Gate 6 second review 4): each setupAccess call reads the private import store, so a scan, a preview and
   *  an apply each read it at most once per agent. */
  function onceEach(): (agent: string) => SetupAccess | null {
    const m = new Map<string, SetupAccess | null>();
    return (a) => { if (!m.has(a)) m.set(a, ctx.setupAccess?.(a) ?? null); return m.get(a)!; };
  }
  /** Xaibo's own data dir is never a report-setup target (review: deniedRootsFrom lists agent roots only). */
  const reportDenied = (d: string[]) => [...d, real(ctx.dataDir)];
  const previews = new Map<string, Held>();
  /** XAIBO-PROD-731: the receiver follows every config change; a failed sync waits for the receiver's own retry. */
  const syncOtlp = async () => { try { await ctx.otlp?.()?.sync(); } catch { /* the receiver retries */ } };
  const recorded = (file: string, routes: Route[]) => readManifest(ctx.dataDir).some((e) => e.target === file && routes.includes(e.route));

  /** Selections, profile key and helper paths are captured here, never taken from an apply request (review L1). */
  function builders(p: Profile, t: Target, sel: Selections, report: SetupAccess | null, bounds: Bounds): { plugin: Plugin | null; list: Builder[]; retention: RetentionOffer | null; trust: string[] } {
    const key = isProfileKey(p.id) ? p.id : fail('ops');
    const isReal = !permitted(t); // boundsFor gave the real profile's bounds
    const shim = shimPath(ctx.dataDir);
    if (t.routes[0] === 'report-setup') {
      const a = report ?? fail('unverified'); // code review L1: the access read once by the preview, never a second store read
      const helper = path.join(path.dirname(shim), 'xaibo-report'); // where deployShim puts it
      return { list: [['report-setup', () => {
        // review M2: a file any manifest entry manages, on any route, is refused (agy's hooks file, another agent's config)
        if (readManifest(ctx.dataDir).some((e) => e.target === t.file)) fail('duplicate');
        return plan(t.file, 'report-setup', reportOps(a.setup, { helper, profileKey: key, agent: p.agent }), { root: t.dir, denied: reportDenied(denied!) });
      }]], plugin: null, retention: null, trust: [] }; // Claude's offers (retention, tee) never apply
    }
    // code review M1: and no native route writes a file a report-setup entry manages (the report builder refuses the reverse)
    if (readManifest(ctx.dataDir).some((e) => e.route === 'report-setup' && e.target === t.file)) fail('duplicate');
    if (p.agent === 'codex') {
      return { list: [['codex-hooks', () => {
        if (recorded(t.file, ['codex-hooks'])) fail('duplicate');
        noShim(t.file, 'codex');
        return plan(t.file, 'codex-hooks', codexHookOps(shim, key), bounds);
      }]], plugin: null, retention: null, trust: codexTrustSteps(t.dir, shim, key) };
    }
    if (p.agent === 'agy') {
      return { list: [['agy-hooks', () => { const c = checkAgyInstall({ dataDir: ctx.dataDir, profileKey: key, profileHome: t.dir, bounds }); return plan(c.file, 'agy-hooks', c.ops, bounds); }]],
        plugin: null, retention: null, trust: [] }; // ponytail: no project selected, so a project's .agents/hooks.json is not inspected
    }
    const d = ctx.detection('claude');
    // D-2, D-P6-07: no chooser, never a fallback after a failure; D-P6-21 A: never the plugin route on a real profile
    const route = ctx.catalog ? claudeConnectRoute(ctx.catalog, d, !isReal) : null;
    if (!route || d?.state !== 'detected') return fail('unverified');
    // XAIBO-PROD-580 (R6): the separate tee: its step alone, no hooks or retention
    if (sel.teeOnly) return { plugin: null, list: [['claude-tee', () => teePlan({ dataDir: ctx.dataDir, profileKey: key, configDir: t.dir, bounds })]], retention: null, trust: [] };
    const list: Builder[] = [];
    let plugin: Plugin | null = null;
    if (route === 'claude-plugin') {
      noShim(t.file, 'claude'); // settings hooks already running a Xaibo shim would deliver every event twice (EC-09)
      plugin = { o: { dataDir: ctx.dataDir, profileKey: key, configDir: t.dir, claude: d.path, bounds, path: ctx.cliPath!, expect: d.id }, version: d.version! };
    } else {
      list.push(['claude-settings-fallback', () => {
        if (recorded(t.file, ['claude-plugin', 'claude-settings-fallback'])) fail('duplicate');
        noShim(t.file, 'claude');
        return plan(t.file, 'claude-settings-fallback', fallbackOps(shim, key), bounds);
      }]);
    }
    // ponytail: a partial (conflicted) retention entry keeps the offer at `connected` until Disconnect resolves it (P6-T02)
    const retention = claudeRetentionOffer(t.dir, ctx.claudeManagedDir, readManifest(ctx.dataDir));
    if (sel.retention && retention.offered) {
      list.push(['claude-retention', () => {
        const ops = retentionOps(claudeRetentionOffer(t.dir, ctx.claudeManagedDir, readManifest(ctx.dataDir)));
        return ops.length ? plan(t.file, 'claude-retention', ops, bounds) : fail('retention'); // no longer offered: a mismatch
      }]);
    }
    if (sel.tee) list.push(['claude-tee', () => teePlan({ dataDir: ctx.dataDir, profileKey: key, configDir: t.dir, bounds })]);
    return { plugin, list, retention, trust: [] };
  }

  /** Part 2a review L3: while another writer holds the lock a preview made now would fail at apply: busy, or stale-lock when
   *  its holder is gone (code review L-c: never "try again" forever). */
  function previewConnect(p: Profile, sel: Selections, owner?: unknown): Preview | Refused {
    const state = denied ? lockState(ctx.dataDir) : 'free';
    return state === 'free' ? preview(p, sel, owner) : refused(state);
  }
  function preview(p: Profile, sel: Selections, owner?: unknown): Preview | Refused {
    if (!denied) return refused('bounds-unavailable');
    if (sel.teeOnly && p.agent !== 'claude') return refused('unsupported'); // XAIBO-PROD-580: only Claude has the statusLine tee
    // XAIBO-PROD-589 (design §3): a report agent's root approval and setup grant, before any target is read
    const access = onceEach();
    const report = targetOf(p) ? null : access(p.agent);
    if (report) {
      let root: string | null = null;
      try { root = realpathSync.native(p.root); } catch { /* no profile folder: not the approved root */ }
      if (!report.root || root !== report.root) return refused('root-not-approved');
      if (!report.granted) return refused('setup-not-granted');
    }
    const t = targetFor(p, access);
    if (!t) return refused('unverified');
    const bounds = boundsFor(p, t);
    if (!bounds) return refusal(); // before any offer read (review H3, M4)
    if (p.agent === 'claude' && !ctx.cliPath) return refused('bounds-unavailable'); // no login PATH: like no denylist
    // part 1b review M2: the helpers apply will deploy exist, before the owner confirms (xaibo-report ships beside the hook)
    const helpers = [ctx.helpers.hook, path.join(path.dirname(ctx.helpers.hook), 'xaibo-report'), ctx.helpers.forwarder, ...(sel.tee && p.agent === 'claude' ? [ctx.helpers.statusline] : [])];
    if (!helpers.every(regularFile)) return refused('helpers-unavailable');
    let b, steps, pp: PluginPreview | null = null;
    try {
      b = builders(p, t, sel, report, bounds);
      if (b.plugin) pp = previewPlugin(b.plugin.o); // nothing runs, nothing is written
      steps = b.list.map(([route, build]) => ({ route, build, plan: build() }));
    } catch (e) { if (e instanceof ConfigError) return refused(e.code); throw e; }
    const at = now();
    for (const [id, h] of previews) if (h.expiresAt < at) previews.delete(id);
    // one per profile, the separate tee its own scope (unit 6a review L2: opening it never evicts a held Connect preview)
    const own = [...previews].filter(([, h]) => h.profile.id === p.id && !!h.sel.teeOnly === !!sel.teeOnly).map(([id]) => id);
    if (previews.size - own.length >= MAX_PREVIEWS) return refused('busy'); // checked before the profile's own is dropped
    for (const id of own) previews.delete(id); // one per profile
    const previewId = randomUUID();
    previews.set(previewId, { profile: p, sel, owner, report, plugin: b.plugin && pp ? { o: b.plugin.o, pp } : null, steps, trust: b.trust, expiresAt: at + TTL_MS, real: !permitted(t), retention: b.retention });
    const views: StepView[] = steps.map((s) => ({ route: s.route, target: s.plan.target, diff: s.plan.diff }));
    return {
      status: 'preview', previewId, profileId: p.id, ttlMs: TTL_MS, steps: b.plugin && pp ? [pluginView(pp, b.plugin.version), ...views] : views,
      retention: b.retention, trustSteps: b.trust,
    };
  }

  /** Design review M3: stricter than the redacted diff: route, target, owned values with the full value they replace, created. */
  const same = (a: Plan, b: Plan) => a.route === b.route && a.target === b.target && isDeepStrictEqual(a.owned, b.owned) && isDeepStrictEqual(a.created, b.created);

  /** XAIBO-PROD-612: the lock's writer class: 'external' when the operation may run `claude plugin`, or when that can't be told.
   *  Only from entries fixed before the lock (a removal's preview, rechecked under it); Disconnect and Uninstall read their
   *  manifest only under the lock, so they are always external (review LOW 1). */
  const writerOf = (entries: () => readonly ManifestEntry[]): Writer => { try { return entries().some((e) => e.route === 'claude-plugin' || e.route === 'claude-mcp-plugin') ? 'external' : 'service'; } catch { return 'external'; } }; // V1C-J-E2 [L5]
  /** Part 2a: under the operation lock, taken before the preview is looked up, so `busy` keeps the preview for a retry. */
  async function applyConnect(previewId: string, owner?: unknown): Promise<ConnectResult> {
    if (!denied) return refused('bounds-unavailable');
    // XAIBO-PROD-600 (review H1, M4): a real-class preview (as previewed or now) only through main's confirmation; refused
    // before the lock is taken or the lookup consumes it, so main's confirm can still use it
    const held = previews.get(previewId);
    if (held && held.owner === owner && (held.real || nowReal(held.profile))) return refused('needs-confirmation');
    return locked(held?.plugin ? 'external' : 'service', () => applyLocked(previewId, owner, false));
  }
  /** The operation lock around one whole operation, held until its promise settles (part 2b: the CLI awaits); a held or stale
   *  lock is the refusal, nothing else is touched. */
  async function locked<T>(writer: Writer, fn: () => T | Promise<T>): Promise<T | Refused> {
    let lock;
    try { lock = acquireLock(ctx.dataDir, writer); } catch (e) { return refused(e instanceof ConfigError ? e.code : 'failed'); } // nothing written yet (code review L-b)
    try { return await fn(); } finally { lock.release(); await syncOtlp(); } // XAIBO-PROD-731: after the lock, so the sweep can run
  }
  async function applyLocked(previewId: string, owner: unknown, confirmed: boolean): Promise<ConnectResult> {
    const h = previews.get(previewId);
    previews.delete(previewId); // consumed on first lookup, whatever happens next, a wrong owner included (review L1, 1b L5)
    if (!h || h.owner !== owner) return refused('preview-invalid');
    if (now() > h.expiresAt) return refused('preview-expired');
    if (!denied) return refused('bounds-unavailable');
    const access = onceEach();
    const again = (): ConnectResult => ({ status: 'needs-preview', preview: preview(h.profile, h.sel, h.owner) }); // 1b review M1; we hold the lock
    if (h.report) { // XAIBO-PROD-589: the grant, root and declared setup still as previewed, before any helper is deployed
      const a = access(h.profile.agent);
      if (!a?.granted || a.root !== h.report.root || !isDeepStrictEqual(a.setup, h.report.setup)) return again();
    }
    const t = targetFor(h.profile, access);
    const bounds = t && boundsFor(h.profile, t);
    if (!t || !bounds) return refusal();
    if (!confirmed && !permitted(t)) return refused('needs-confirmation'); // review H1: decided again under the lock
    // checked before any helper is deployed: bytes, file identity and mode, as apply() / installPlugin will (review L2)
    const first = h.plugin ? h.plugin.pp.settings : h.steps[0]!.plan.preHash === null ? null : { hash: h.steps[0]!.plan.preHash, dev: h.steps[0]!.plan.dev, ino: h.steps[0]!.plan.ino, mode: h.steps[0]!.plan.mode };
    const cur = readFile(h.plugin ? h.plugin.pp.target : h.steps[0]!.plan.target);
    if (!isDeepStrictEqual(cur ? { hash: sha256(cur.bytes), dev: cur.dev, ino: cur.ino, mode: cur.mode } : null, first)) return again();
    deployShim(ctx.dataDir, { hook: ctx.helpers.hook, forwarder: ctx.helpers.forwarder, ...(h.steps.some((s) => s.route === 'claude-tee') ? { statusline: ctx.helpers.statusline } : {}) });
    const done: ManifestEntry[] = [];
    const undo = async (code: string | null, extra: ManifestEntry[] = []): Promise<ConnectResult> => {
      const u = await revertAll([...done, ...extra], denied, [h.profile]);
      if (u.status === 'partial') return { ...u, status: 'partial', code: code ?? 'mismatch' };
      return code === null ? again() : refused(code);
    };
    if (h.plugin) {
      let known: Set<string>;
      try { known = new Set(readManifest(ctx.dataDir).map((e) => e.id)); } catch { return await undo('failed'); }
      try { done.push(await installPlugin(h.plugin.o, h.plugin.pp)); } catch (e) {
        let residue: ManifestEntry[];
        try { residue = readManifest(ctx.dataDir).filter((x) => !known.has(x.id)); } catch { return await undo('failed'); } // code review L3
        // a kept pending entry is undone first (M1)
        const code = e instanceof ConfigError ? e.code : 'failed';
        return await undo(code === 'changed' && !residue.length ? null : code, residue); // changed before any write: a fresh preview
      }
      // design §4: offers are rechecked even when none was previewed; a retention raise appearing now is a step-count change
      if (h.sel.retention && !h.steps.some((s) => s.route === 'claude-retention')
        && claudeRetentionOffer(t.dir, ctx.claudeManagedDir, readManifest(ctx.dataDir)).offered) return await undo(null);
    }
    for (const [i, step] of h.steps.entries()) {
      const rebuilt = !!h.plugin || i > 0; // after the CLI rewrite every later step is rebuilt and compared (D-P6-06)
      let next: Plan;
      try { next = rebuilt ? step.build() : step.plan; } catch (e) { return await undo(e instanceof ConfigError ? null : 'failed'); } // code review M-a
      if (rebuilt && !same(next, step.plan)) return await undo(null);
      let known: Set<string>;
      try { known = new Set(readManifest(ctx.dataDir).map((e) => e.id)); } catch { return await undo('failed'); } // review L-5: undone, never left half applied
      try { done.push(apply(next, { dataDir: ctx.dataDir, bounds: next.route === 'report-setup' ? { root: t.dir, denied: reportDenied(denied) } : bounds, ...(ctx.afterRename ? { afterRename: ctx.afterRename } : {}) })); } catch (e) {
        // review M1: a step that threw after recording its entry leaves a pending entry: it is undone first
        const residue = readManifest(ctx.dataDir).filter((x) => !known.has(x.id));
        return await undo(e instanceof ConfigError ? e.code : 'failed', residue);
      }
    }
    return { status: 'applied', entries: done.map((e) => e.id), trustSteps: h.trust };
  }

  /** Newest first (manifest order is creation order, review M2); per entry: writable roots (review H3), then stop rules (L3). */
  async function revertAll(list: ManifestEntry[], d: string[], profiles: readonly Profile[]): Promise<Outcome> {
    const out: Outcome = { status: 'disconnected', reverted: [], conflicts: [], remaining: [] };
    const stopped = new Set<string>();
    for (const e of [...list].reverse()) {
      const at = { entry: e.id, route: e.route }, dir = path.dirname(e.target);
      // XAIBO-PROD-741 (GB-1 b1): access is revoked for every selected telemetry entry, even one a refusal or a newer conflict leaves in place
      if (OTEL_ROUTES.has(e.route) && e.registration) { try { removeRegistration(ctx.dataDir, e.registration); } catch { /* revert or the sweep revokes it */ } }
      // V1C-T09a (record G R1): the same for an MCP entry's grant; revert() then refuses `grant` when that did not persist
      const revoked = MCP_ROUTES.has(e.route) && !!e.registration && dropGrant(ctx.dataDir, e.registration);
      const stop = (reason: string) => { out.remaining.push({ ...at, reason }); stopped.add(e.target); };
      // V1C-J-E2 [M6]: a Claude MCP plugin entry whose revocation did not persist runs no CLI step (revert() refuses the others the same way)
      if (e.route === 'claude-mcp-plugin' && !revoked) { stop('grant'); continue; }
      const b = entryBounds(e, d, profiles);
      if (!b) { stop('refused'); continue; }
      if (stopped.has(e.target)) { out.remaining.push({ ...at, reason: 'blocked' }); continue; }
      if (e.route === 'claude-plugin') { await removePlugin(e, dir, d, out, stop, () => stopped.add(e.target)); continue; }
      if (e.route === 'claude-mcp-plugin') { await removeMcpPlugin(e, dir, b, out, stop, () => stopped.add(e.target)); continue; }
      try {
        const r = revert(e, { dataDir: ctx.dataDir, bounds: b });
        out.reverted.push({ ...at, result: r.result });
        if (r.conflicts.length) { out.conflicts.push(...r.conflicts.map((c) => ({ ...at, pointer: c.pointer }))); stopped.add(e.target); }
      } catch (err) { stop(err instanceof ConfigError ? err.code : 'failed'); }
    }
    if (out.conflicts.length || out.remaining.length) out.status = 'partial';
    return out;
  }

  /** XAIBO-PROD-561 (part 2c): a plugin entry is removed through `claude plugin` (uninstallPlugin proves ownership first), only
   *  with an auto-detected Claude whose version qualifies the plugin route (review H1: never a renderer-chosen executable, never
   *  the one recorded at install); a legacy entry (no profile key or journal) is never inferred. */
  async function removePlugin(e: ManifestEntry, dir: string, d: string[], out: Outcome, stop: (reason: string) => void, block: () => void) {
    const at = { entry: e.id, route: e.route };
    const det = ctx.detection('claude');
    if (!e.profileKey || !e.phase) return stop('legacy');
    if (!ctx.cliPath) return stop('bounds-unavailable');
    if (!ctx.catalog || claudeConnectRoute(ctx.catalog, det) !== 'claude-plugin' || det?.state !== 'detected') return stop('unverified');
    try {
      const r = await uninstallPlugin({ dataDir: ctx.dataDir, profileKey: e.profileKey, configDir: dir, claude: det.path, bounds: { root: real(dir), denied: d }, path: ctx.cliPath, expect: det.id });
      out.conflicts.push(...r.conflicts.map((c) => ({ ...at, pointer: c.pointer })));
      if (r.result === 'unchanged') return stop(r.residue.length && !r.conflicts.length ? 'residue' : 'conflict');
      if (readManifest(ctx.dataDir).some((x) => x.id === e.id)) return stop('partial'); // code review M2: kept, so not reverted
      out.reverted.push({ ...at, result: r.result });
      if (r.conflicts.length) block(); // older entries on that file wait (L3); this one is reverted
    } catch (err) { stop(err instanceof ConfigError ? err.code : 'failed'); }
  }

  /** V1C-J-E2 [M6] (security review S4, S5): the grant is already revoked; removal through `claude plugin` with the auto-detected Claude
   *  only (never a renderer-chosen or the recorded executable), bound by the engine only when a CLI step will run, so a prepare or cleanup
   *  entry, or one with nothing left, needs no Claude. The engine's residue and change labels stay out of the result; b12: the reverted
   *  item carries their counts and the evidence status only. */
  async function removeMcpPlugin(e: ManifestEntry, dir: string, b: Bounds, out: Outcome, stop: (reason: string) => void, block: () => void) {
    const at = { entry: e.id, route: e.route };
    if (!e.profileKey || !e.phase) return stop('legacy');
    const det = ctx.detection('claude');
    const ok = !!ctx.catalog && det?.state === 'detected' && claudeConnectRoute(ctx.catalog, det) === 'claude-plugin';
    try {
      const r = await uninstallMcpPlugin({ dataDir: ctx.dataDir, profileKey: e.profileKey, configDir: dir, claude: ok ? det.path : '', bounds: b, path: ctx.cliPath ?? '',
        ...(ok ? { expect: det.id } : {}) });
      // V1C-J-E2 (Codex review 2): only Xaibo-owned pointers cross IPC; any other (an extra file's name may hold private text) is 'other'
      out.conflicts.push(...r.conflicts.map((c) => ({ ...at, pointer: MCP_OWNED_POINTERS.has(c.pointer) ? c.pointer : 'other' })));
      if (r.result === 'unchanged') return stop(r.residue.length && !r.conflicts.length ? 'residue' : 'conflict');
      if (readManifest(ctx.dataDir).some((x) => x.id === e.id)) return stop('partial');
      const summary: RemovalSummary = { residue: r.residue.length, changes: r.changes.length, kept: r.kept.length, evidence: r.evidence ?? 'missing', ...(r.omitted ? { omitted: r.omitted } : {}) };
      out.reverted.push({ ...at, result: r.result, summary });
      if (r.conflicts.length) block();
    } catch (err) { stop(err instanceof ConfigError ? err.code : 'failed'); }
  }

  /** Test and dev only (code review 7): no IPC route reaches it; a renderer-facing caller must go through previewRemoval and
   *  main's confirmation for a real profile (XAIBO-PROD-600). */
  async function disconnect(p: Profile): Promise<Outcome | Refused> {
    if (!denied) return refused('bounds-unavailable');
    const t = targetFor(p);
    if (!t) return refused('unverified');
    return locked('external', () => revertAll(readManifest(ctx.dataDir).filter((e) => owns(t, e)), denied, [p]));
  }

  /** Every recorded entry, including profiles no longer detected; history and the shim stay (FR-34; orphan shim: P6-T05).
   *  XAIBO-PROD-599 H3: an entry on a real root only for one of `profiles` (the live ones). */
  const uninstall = async (profiles: readonly Profile[]): Promise<Outcome | Refused> => (denied ? locked('external', () => revertAll(readManifest(ctx.dataDir), denied, profiles)) : refused('bounds-unavailable'));

  /** A closed port's previews can never be applied: drop them (part 1b review L5). */
  const dropOwner = (owner: unknown) => {
    for (const [id, h] of previews) if (h.owner === owner) previews.delete(id);
    for (const [id, c] of cleanups) if (c.owner === owner) cleanups.delete(id); // part 2 review C7
    for (const [id, r] of removals) if (r.owner === owner) removals.delete(id); // XAIBO-PROD-576 plan review L5
    for (const [id, l] of lockClears) if (l.owner === owner) lockClears.delete(id); // XAIBO-PROD-613
    for (const [id, t] of telemetry) if (t.owner === owner) telemetry.delete(id); // XAIBO-PROD-731
    for (const [id, n] of notifies) if (n.owner === owner) notifies.delete(id); // XAIBO-PROD-738 (design review 1)
    for (const [id, m] of mcps) if (m.owner === owner) mcps.delete(id); // V1C-T09a
    for (const [id, g] of proposals) if (g.owner === owner) proposals.delete(id);
  };

  /** XAIBO-PROD-562 (P6-T04 part 1, EC-26): the read-only reconcile over the current profiles; the IPC reads (P6-T10) run their
   *  own fresh reconcile, the latest report is kept for tests and cleanup's refresh. Same denylist and writable roots as every write. */
  let latest: ReconcileReport | null = null;
  const allowedTarget = (t: Target, p: Profile) => !!boundsFor(p, t);
  const reconcile = (profiles: readonly Profile[]) => { const a = onceEach(); return (latest = scan({ dataDir: ctx.dataDir, denied, profiles, target: (p) => targetFor(p, a), permitted: allowedTarget })); };
  const reconciled = () => latest;

  // XAIBO-PROD-563 (P6-T04 part 2; slice and review C1-C8 in .handoff/p6-t04-design.md): one preview and one confirmation
  // clean up entries a fresh reconcile reports disconnected-externally: their manifest record, then their backup. Their owned
  // values are already gone, so no agent profile file is written and no CLI runs; the plugin copy and a still-registered
  // marketplace stay manual (P6-T12). Previews as Connect's (TTL, single use, owner-bound, max 32) in their own map (C7).
  const cleanups = new Map<string, { profiles: readonly Profile[]; entries: ManifestEntry[]; owner: unknown; expiresAt: number; scope?: string; real: boolean }>();
  const current = (profiles: readonly Profile[], held: boolean) => { const a = onceEach(); return scan({ dataDir: ctx.dataDir, denied, profiles, target: (p) => targetFor(p, a), permitted: allowedTarget, held }); };

  /** `scope` (XAIBO-PROD-576 plan review M2): the profile the IPC asked for; one held preview per scope, busy checked first. */
  function previewCleanup(profiles: readonly Profile[], ids: readonly string[], owner?: unknown, scope?: string): CleanupPreview | Refused {
    if (!denied) return refused('bounds-unavailable');
    if (!ids.length || new Set(ids).size !== ids.length) return refused('ops'); // C8
    const r = current(profiles, false);
    if (r.status === 'blocked') return refused(r.code);
    const items = ids.map((id) => r.entries.find((e) => e.entry === id && e.state === 'disconnected-externally'));
    let manifest: ManifestEntry[];
    try { manifest = readManifest(ctx.dataDir); } catch { return refused('manifest'); }
    const entries = ids.map((id) => manifest.find((e) => e.id === id));
    if (items.some((x) => !x) || entries.some((e) => !e)) return refused('not-removed'); // never a silent partial selection
    const at = now();
    for (const [id, c] of cleanups) if (c.expiresAt < at) cleanups.delete(id);
    const own = scope === undefined ? [] : [...cleanups].filter(([, c]) => c.scope === scope).map(([id]) => id);
    if (cleanups.size - own.length >= MAX_PREVIEWS) return refused('busy');
    for (const id of own) cleanups.delete(id);
    const previewId = randomUUID();
    cleanups.set(previewId, { profiles, entries: structuredClone(entries as ManifestEntry[]), owner, expiresAt: at + TTL_MS, ...(scope === undefined ? {} : { scope }),
      real: (entries as ManifestEntry[]).some((e) => realEntry(e, denied, profiles)) });
    return { status: 'preview', previewId, ttlMs: TTL_MS, items: items.map((x) => ({ entry: x!.entry, cleanup: x!.cleanup })) };
  }

  /** Under the lock, taken before the lookup (busy keeps the preview). Every recheck and backup check runs before the first
   *  write (C3, C4); a failed record write after that is `partial`. ponytail (C6): `claude plugin` takes no Xaibo lock, so a
   *  reinstall between the last check and the manifest write leaves a plugin Xaibo no longer owns (Disconnect will not remove it). */
  async function applyCleanup(previewId: string, owner?: unknown): Promise<CleanupResult> {
    if (!denied) return refused('bounds-unavailable');
    const held = cleanups.get(previewId); // XAIBO-PROD-600: as applyConnect
    if (held && held.owner === owner && (held.real || held.entries.some((e) => realEntry(e, denied, held.profiles)))) return refused('needs-confirmation');
    return cleanupLocked(previewId, owner, false);
  }
  async function cleanupLocked(previewId: string, owner: unknown, confirmed: boolean): Promise<CleanupResult> {
    if (!denied) return refused('bounds-unavailable');
    return locked('service', (): CleanupResult => { // forgets records only, no CLI
      const h = cleanups.get(previewId);
      cleanups.delete(previewId);
      if (!h || h.owner !== owner) return refused('preview-invalid');
      if (now() > h.expiresAt) return refused('preview-expired');
      // V1C-J-E2 (scope section 4): never forgets a Claude MCP plugin record; its no-CLI cleanup is the removal path
      if (h.entries.some((e) => e.route === 'claude-mcp-plugin')) return refused('route');
      const r = current(h.profiles, true); // C1: our own lock
      if (r.status === 'blocked') return refused(r.code);
      let manifest: ManifestEntry[];
      try { manifest = readManifest(ctx.dataDir); } catch { return refused('manifest'); }
      // C2: the entry exactly as previewed and still removed by a fresh reconcile (which also reads the plugin registries)
      if (!h.entries.every((e) => isDeepStrictEqual(manifest.find((x) => x.id === e.id), e)
        && r.entries.some((x) => x.entry === e.id && x.state === 'disconnected-externally'))) return { status: 'needs-preview' };
      if (!confirmed && h.entries.some((e) => realEntry(e, denied, h.profiles))) return refused('needs-confirmation'); // review H1
      let todo: { id: string; file: string | null }[];
      try {
        const dir = privateDirs(ctx.dataDir).backups; // a linked or foreign backups dir refuses: private-dir
        todo = h.entries.map((e) => {
          if (e.backup === null) return { id: e.id, file: null };
          if (!BACKUP_NAME.test(e.backup)) fail('manifest');
          const file = path.join(dir, e.backup);
          let st;
          try { st = lstatSync(file); } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { id: e.id, file: null }; throw err; }
          if (st.isSymbolicLink()) fail('symlink');
          if (!st.isFile() || (uid !== undefined && st.uid !== uid)) fail('not-regular');
          return { id: e.id, file };
        });
      } catch (err) { return refused(err instanceof ConfigError ? err.code : 'failed'); }
      const removed: string[] = [], left: string[] = [];
      const refresh = () => { try { latest = current(h.profiles, true); } catch { latest = null; } }; // code review 4: never lose removed/left
      // code review 3: backups are a fresh UUID per entry (apply, installPlugin); a hand-edited manifest sharing one with an
      // entry that stays keeps the file. ponytail (review 5): the backups dir is checked once above; a same-user swap of it for
      // a link before the unlink could remove a UUID-named .bak there (unlink never follows the final component).
      const kept = new Set(manifest.filter((x) => !h.entries.some((e) => e.id === x.id)).map((x) => x.backup));
      for (const { id, file } of todo) {
        // XAIBO-PROD-741 (GB-1 b2): running Codex sessions that cached the wrapper keep the original notifier (revert's retirement, best effort)
        const e = h.entries.find((x) => x.id === id)!;
        if (e.route === 'codex-notify') { try { retireNotify(ctx.dataDir, e); } catch { /* disclosed */ } }
        // V1C-T09a (record G R1): an MCP record is forgotten only after its grant's revocation persisted
        if (MCP_ROUTES.has(e.route) && (!e.registration || !dropGrant(ctx.dataDir, e.registration))) { refresh(); return { status: 'partial', removed, left, code: 'grant' }; }
        try { dropEntry(ctx.dataDir, id); } catch (err) {
          refresh();
          return { status: 'partial', removed, left, code: err instanceof ConfigError ? err.code : 'failed' };
        }
        removed.push(id);
        if (file && !kept.has(path.basename(file))) {
          try { unlinkSync(file); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') left.push(id); } // an inert leftover
        }
      }
      refresh();
      return { status: 'cleaned', removed, left };
    });
  }

  // XAIBO-PROD-576 (P6-T10 unit 3; design R1/R4/R5; plan review H1, M1, M2, L1-L5): Disconnect (one profile's exact file and
  // routes) and Full Uninstall (every recorded entry) are previewed read-only and applied by preview id. A preview pins the
  // in-scope manifest entries, each target's identity {sha256, dev, ino, mode} and the items the owner saw (reconcile state
  // and profile mapping). A target outside the writable roots is never read (H1): pinned as refused and shown unreadable,
  // and revertAll leaves it. Apply, under the lock, writes nothing when any of it changed and answers a fresh preview.
  // Previews as Connect's (TTL, single use, owner-bound, max 32), one held per scope (M2).
  type Pin = { hash: string; dev: number; ino: number; mode: number } | null | 'refused' | { error: string };
  // XAIBO-PROD-580 (R6): `route` limits a profile's removal to one route (the separate tee off); its own scope
  const removals = new Map<string, { scope: string | null; profile: Profile | null; target: Target | null; route: Route | null; entries: ManifestEntry[]; pins: [string, Pin][]; items: RemovalItem[]; owner: unknown; expiresAt: number; real: boolean }>();
  const pinOf = (e: ManifestEntry, d: string[], profiles: readonly Profile[]): Pin => {
    const file = e.target;
    if (!entryBounds(e, d, profiles)) return 'refused';
    // diff review M1: a target that cannot be read safely (a link, not ours, too large) is named per target; revertAll stops there
    try { const f = readFile(file); return f ? { hash: sha256(f.bytes), dev: f.dev, ino: f.ino, mode: f.mode } : null; } catch (err) { if (err instanceof ConfigError) return { error: err.code }; throw err; }
  };
  type Scope = { entries: ManifestEntry[]; pins: [string, Pin][]; items: RemovalItem[] } | Refused;
  /** What a removal within target `t` (null: every entry) would touch now; read-only. `held`: the caller holds the lock. */
  function removalScope(profiles: readonly Profile[], t: Target | null, held: boolean, route: Route | null = null): Scope {
    const d = denied!;
    const r = current(profiles, held);
    if (r.status === 'blocked') return refused(r.code); // L3: busy, stale-lock, bounds-unavailable or manifest as they are
    let manifest: ManifestEntry[];
    try { manifest = readManifest(ctx.dataDir); } catch { return refused('manifest'); }
    const entries = t ? manifest.filter((e) => owns(t, e) && (!route || e.route === route)) : manifest;
    if (!entries.length) return refused('not-connected');
    // L4: never stored when it could not cross the wire. ponytail (diff review L4): more than 256 recorded entries refuses Full
    // Uninstall (a few per profile today); page it if that ever happens
    if (entries.length > REMOVAL_LIMIT) return refused('too-large');
    const pins = new Map<string, Pin>();
    try { for (const e of entries) if (!pins.has(e.target)) pins.set(e.target, pinOf(e, d, profiles)); } catch (err) { return refused(err instanceof ConfigError ? err.code : 'failed'); }
    const items = entries.map((e): RemovalItem => {
      const x = r.entries.find((y) => y.entry === e.id);
      const pin = pins.get(e.target);
      if (pin === 'refused') return { entry: e.id, route: e.route, profileId: x?.profileId ?? null, state: 'unreadable', reason: 'refused' };
      if (pin && 'error' in pin) return { entry: e.id, route: e.route, profileId: x?.profileId ?? null, state: 'unreadable', reason: pin.error };
      const state = x?.state ?? 'unreadable';
      return { entry: e.id, route: e.route, profileId: x?.profileId ?? null, state, reason: state === 'unreadable' ? (x?.reason ?? 'unreadable') : null };
    });
    return { entries, pins: [...pins], items };
  }
  function previewRemoval(profiles: readonly Profile[], p: Profile | null, owner?: unknown, held = false, route: Route | null = null): RemovalPreview | Refused {
    if (!denied) return refused('bounds-unavailable');
    if (route && !p) return refused('ops'); // a route limits one profile's removal only
    let t: Target | null = null;
    if (p) {
      t = targetFor(p);
      if (!t) return refused('unverified');
      if (!boundsFor(p, t)) return refusal(); // H1: before any read
    }
    const s = removalScope(profiles, t, held, route);
    if ('status' in s) return s;
    const at = now(), scope = p ? (route ? `${p.id}|${route}` : p.id) : null;
    for (const [id, h] of removals) if (h.expiresAt < at) removals.delete(id);
    const own = [...removals].filter(([, h]) => h.scope === scope).map(([id]) => id);
    if (removals.size - own.length >= MAX_PREVIEWS) return refused('busy'); // M2: checked before the scope's own is dropped
    for (const id of own) removals.delete(id);
    const previewId = randomUUID();
    removals.set(previewId, { scope, profile: p, target: t, route, entries: structuredClone(s.entries), pins: s.pins, items: s.items, owner, expiresAt: at + TTL_MS,
      real: s.entries.some((e) => realEntry(e, denied, profiles)) });
    return { status: 'preview', previewId, profileId: p?.id ?? null, ttlMs: TTL_MS, items: s.items };
  }
  /** `profiles`: the live synced profiles (M1: a profile gone since the preview changes the mapping). */
  async function applyRemoval(previewId: string, owner: unknown, profiles: readonly Profile[]): Promise<RemovalResult> {
    if (!denied) return refused('bounds-unavailable');
    const held = removals.get(previewId); // XAIBO-PROD-600: as applyConnect
    if (held && held.owner === owner && (held.real || held.entries.some((e) => realEntry(e, denied, profiles)))) return refused('needs-confirmation');
    return removalLocked(previewId, owner, profiles, false);
  }
  async function removalLocked(previewId: string, owner: unknown, profiles: readonly Profile[], confirmed: boolean): Promise<RemovalResult> {
    if (!denied) return refused('bounds-unavailable');
    const d = denied;
    return locked(writerOf(() => removals.get(previewId)?.entries ?? []), async (): Promise<RemovalResult> => {
      const h = removals.get(previewId);
      removals.delete(previewId); // consumed on first lookup, a wrong owner included
      if (!h || h.owner !== owner) return refused('preview-invalid');
      if (now() > h.expiresAt) return refused('preview-expired');
      // diff review L2: the live profile (same id, maybe a new root) for the recheck and the fresh preview
      const live = h.profile ? profiles.find((x) => x.id === h.profile!.id) : null;
      const again = (): RemovalResult => ({ status: 'needs-preview', preview: previewRemoval(profiles, live ?? null, owner, true, h.route) });
      if (h.profile) {
        if (!live) return refused('profile-not-found');
        const t = targetFor(live);
        if (!t || !boundsFor(live, t) || !isDeepStrictEqual(t, h.target)) return again(); // L2
      }
      const s = removalScope(profiles, h.target, true, h.route);
      if ('status' in s) return s.code === 'not-connected' ? again() : s;
      // R5, M1, L1: the same entries (deep-equal), target identities and items (state, profile) as previewed
      if (!isDeepStrictEqual(s.entries, h.entries) || !isDeepStrictEqual(s.pins, h.pins) || !isDeepStrictEqual(s.items, h.items)) return again();
      if (!confirmed && s.entries.some((e) => realEntry(e, d, profiles))) return refused('needs-confirmation'); // review H1
      return revertAll(s.entries, d, profiles);
    });
  }

  // XAIBO-PROD-600 (P6-T12 slice 2; D-P6-21; plan and security review .handoff/p6-t12-slice2-plan.md): main's native
  // confirmation of a real-class preview. applyOffer returns the dialog items (labels from a closed set) and a binding: an HMAC
  // under a per-start key over the kind, the preview id, the items and a digest of the held preview (everything apply would
  // use); applyConfirmed re-derives both from the held preview (never from main's text) and applies through the existing
  // locked path with the held owner (review M5: the only caller that may), so every recheck stays (needs-preview never applies).
  // XAIBO-PROD-613 (Phase 7 cleanup item 1, run 2; Codex design, D-P7-03, Claude simplification: no recovery-guard file): the
  // owner-confirmed Clear stale lock. A preview needs fresh evidence (the holder provably gone, a v2 record the service wrote)
  // and binds the canonical data dir, the lock file's identity and mode, a digest of its bytes and the record; it is held here
  // (the renderer sees only its id), single use, and applied only through main's confirmation (kind lock-clear). Immediately
  // before the unlink every bound value and the staleness are checked again; any change is lock-changed, never a retry.
  type LockEvidence = { dir: string; dev: number; ino: number; mode: number; digest: string; rec: unknown };
  const lockClears = new Map<string, LockEvidence & { owner: unknown; expiresAt: number }>();
  const lockPath = () => path.join(ctx.dataDir, 'integrations', 'operation.lock');
  function lockEvidence(): LockEvidence | Refused {
    let dir: string, f;
    try { privateDirs(ctx.dataDir); dir = realpathSync.native(ctx.dataDir); f = readFile(lockPath()); } catch { return refused('lock-unknown'); } // linked, not ours, unreadable
    if (!f) return refused('lock-free');
    let rec: unknown;
    try { rec = JSON.parse(f.bytes.toString('utf8')); } catch { return refused('lock-unknown'); }
    const state = judge(rec);
    if (state !== 'stale-lock') return refused(state);
    const r = rec as Record<string, unknown>;
    if (r['v'] !== 2 || r['writer'] !== 'service') return refused('lock-manual'); // an external CLI may still run: never in-app
    return { dir, dev: f.dev, ino: f.ino, mode: f.mode, digest: sha256(f.bytes), rec };
  }
  function previewLockClear(owner?: unknown): { status: 'preview'; previewId: string; ttlMs: number } | Refused {
    const ev = lockEvidence();
    if ('status' in ev) return ev;
    lockClears.clear(); // one lock, one held preview
    const previewId = randomUUID();
    lockClears.set(previewId, { ...ev, owner, expiresAt: now() + TTL_MS });
    return { status: 'preview', previewId, ttlMs: TTL_MS };
  }
  function clearLock(previewId: string): { status: 'cleared' } | Refused {
    const h = lockClears.get(previewId);
    lockClears.delete(previewId); // single use
    if (!h) return refused('preview-invalid');
    if (now() > h.expiresAt) return refused('preview-expired');
    const ev = lockEvidence();
    if ('status' in ev || ev.dir !== h.dir || ev.dev !== h.dev || ev.ino !== h.ino || ev.mode !== h.mode || ev.digest !== h.digest) return refused('lock-changed');
    // ponytail: the lstat-checked path is then unlinked by name; a replacement in that microsecond window needs the stale file
    // removed by hand first (acquire is O_EXCL), so only a concurrent manual removal could race it
    try { unlinkSync(lockPath()); } catch { return refused('lock-changed'); }
    previews.clear(); removals.clear(); cleanups.clear(); telemetry.clear(); notifies.clear(); mcps.clear(); proposals.clear(); // every held integration preview: made under the old lock state
    return { status: 'cleared' };
  }

  const applyKey = randomBytes(32);
  type Offered = { items: [ApplyLabel, string][]; digest: string; owner: unknown; run: () => Promise<unknown> };
  function offered(kind: ApplyKind, previewId: string, profiles: readonly Profile[]): Offered | Refused {
    if (kind === 'lock-clear') { // XAIBO-PROD-613: touches no agent configuration, so no bounds; reconcile afterwards (read-only)
      const l = lockClears.get(previewId);
      if (!l) return refused('preview-invalid');
      if (now() > l.expiresAt) return refused('preview-expired');
      const bound: LockEvidence = { dir: l.dir, dev: l.dev, ino: l.ino, mode: l.mode, digest: l.digest, rec: l.rec };
      return { items: [['scope', 'Every integration in this Xaibo data folder'], ['file', lockPath()]], digest: JSON.stringify(bound), owner: l.owner,
        // review LOW: the clear already happened; a failing read-only reconcile must not turn it into unknown
        run: async () => { const r = clearLock(previewId); if (r.status === 'cleared') await syncOtlp(); if (r.status === 'cleared' && denied) { try { reconcile(profiles); } catch { /* the panel's next read reconciles */ } } return r; } };
    }
    if (!denied) return refused('bounds-unavailable');
    const d = denied, at = now();
    if (kind === 'connect') {
      const h = previews.get(previewId);
      if (!h) return refused('preview-invalid');
      if (at > h.expiresAt) return refused('preview-expired');
      if (!h.real && !nowReal(h.profile)) return refused('not-real');
      const p = h.profile, items: [ApplyLabel, string][] = [['agent', p.agent], ['profile', p.id], ['folder', p.root]];
      for (const s of h.steps) {
        items.push(['file', s.plan.target], ['change', `${s.route}: ${s.plan.preHash === null ? 'create' : 'modify'}, ${s.plan.owned.length} owned, ${s.plan.created.length} created`]);
        for (const o of s.plan.owned) items.push(['value', `${o.pointer} = ${JSON.stringify(o.value)}`]); // code review 1: what is written, hook commands included
      }
      if (h.retention?.offered && h.steps.some((s) => s.route === 'claude-retention')) items.push(['retention', `${h.retention.from ?? 'not set'} to ${h.retention.to} days`]);
      if (p.agent === 'claude') items.push(['tee', h.steps.some((s) => s.route === 'claude-tee') ? 'on' : 'off']);
      items.push(['helper', shimPath(ctx.dataDir)]);
      // code review 4: the plugin preview too (never built for a real profile today, decision A; bound if that ever changes)
      const digest = JSON.stringify({ p, sel: h.sel, report: h.report, trust: h.trust, retention: h.retention, plugin: h.plugin?.pp ?? null,
        steps: h.steps.map((s) => ({ route: s.route, target: s.plan.target, owned: s.plan.owned, created: s.plan.created, preHash: s.plan.preHash, dev: s.plan.dev, ino: s.plan.ino, mode: s.plan.mode })) });
      return { items, digest, owner: h.owner, run: () => locked(h.plugin ? 'external' : 'service', () => applyLocked(previewId, h.owner, true)) };
    }
    if (kind === 'telemetry') { // XAIBO-PROD-732 (review r1 #3): never a telemetry value in main's dialog but the endpoint
      const h = telemetry.get(previewId);
      if (!h) return refused('preview-invalid');
      if (at > h.expiresAt) return refused('preview-expired');
      if (!h.real && !nowReal(h.profile)) return refused('not-real');
      const p = h.profile, port = portOf(h.plan.owned);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return refused('failed'); // diff review LOW-1: never confirm an endpoint Xaibo can't name
      const items: [ApplyLabel, string][] = [['agent', p.agent], ['profile', p.id], ['folder', p.root], ['file', h.plan.target],
        ['change', `${h.plan.route}: ${h.plan.preHash === null ? 'create' : 'modify'}, ${h.plan.owned.length} owned`], ['value', `http://127.0.0.1:${port}`]];
      if (h.replace) items.push(['change', "Replaces the existing exporter; its destination stops receiving this profile's telemetry."]);
      const digest = JSON.stringify({ p, replace: h.replace, offer: h.offer, route: h.plan.route, target: h.plan.target, owned: h.plan.owned, created: h.plan.created,
        preHash: h.plan.preHash, dev: h.plan.dev, ino: h.plan.ino, mode: h.plan.mode, port });
      return { items, digest, owner: h.owner, run: () => applyTelemetry(previewId, h.owner, true) };
    }
    if (kind === 'notify') { // XAIBO-PROD-739 (V1B-T06c2, design review 9): what is written, never the original notifier's argv
      const h = notifies.get(previewId);
      if (!h) return refused('preview-invalid');
      if (at > h.expiresAt) return refused('preview-expired');
      if (!h.real && !nowReal(h.profile)) return refused('not-real');
      const p = h.profile, value = h.plan.owned[0]?.value;
      if (h.plan.owned.length !== 1 || !Array.isArray(value)) return refused('failed');
      const items: [ApplyLabel, string][] = [['agent', p.agent], ['profile', p.id], ['folder', p.root], ['file', h.plan.target],
        ['change', `${h.plan.route}: ${h.plan.preHash === null ? 'create' : 'modify'}, 1 owned`], ['value', `/notify = ${JSON.stringify(value)}`]];
      if (h.offer.state === 'existing') items.push(['change', 'Wraps the existing notifier; it keeps running even if capture fails.']);
      // the digest binds the whole previewed plan (its kept original included); main never shows it
      const digest = JSON.stringify({ p, offer: h.offer, route: h.plan.route, target: h.plan.target, owned: h.plan.owned, created: h.plan.created,
        preHash: h.plan.preHash, dev: h.plan.dev, ino: h.plan.ino, mode: h.plan.mode });
      return { items, digest, owner: h.owner, run: () => applyNotify(previewId, h.owner, true) };
    }
    if (kind === 'mcp') { // V1C-T09a: the config change and the grant after it, by exact identity; never the credential or the registration id
      const h = mcps.get(previewId);
      if (!h) return refused('preview-invalid');
      if (at > h.expiresAt) return refused('preview-expired');
      const p = h.profile, pl = h.plan;
      // V1C-J-E2 (scope section 3): the Claude plugin step: settings.json, what `claude plugin` writes, the enabled value and Xaibo's plugin folder
      const step: [ApplyLabel, string][] = h.pp ? [['file', h.pp.target],
        ['change', 'claude-mcp-plugin: claude plugin marketplace add + install (Claude writes its own files: settings.json, .claude.json, plugins/, backups/; removal may leave residue)'],
        ['value', `/enabledPlugins/${MCP_PLUGIN_REF} = true`], ['folder', h.pp.argv[0]![3]!]]
        : [['file', pl!.target], ['change', `${pl!.route}: ${pl!.preHash === null ? 'create' : 'modify'}, 1 owned`], ['value', `${pl!.owned[0]?.pointer ?? ''} = ${JSON.stringify(pl!.owned[0]?.value)}`]]; // V1C-J-C2 (code review 1): the route's own pointer
      const items: [ApplyLabel, string][] = [['agent', p.agent], ['profile', p.id], ['folder', p.root], ...step,
        ['grant', 'Credential: stored privately; not displayed'], ['grant', 'Before — no access'],
        ...accessLines(h.access).map((l): [ApplyLabel, string] => ['grant', `After — ${l}`]), ['grant', `After — Control: ${h.access.control ? 'On' : 'Off'}`], ['helper', mcpCommand(ctx.dataDir)]];
      // V1C-J-E2 (security review S8): Claude's binds the whole plugin preview (executable id, interpreter, settings identity, argv)
      const digest = JSON.stringify({ p, offer: h.offer, access: h.access, ...(h.pp ? { pp: h.pp }
        : { route: pl!.route, target: pl!.target, owned: pl!.owned, preHash: pl!.preHash, dev: pl!.dev, ino: pl!.ino, mode: pl!.mode }) });
      return { items, digest, owner: h.owner, run: () => applyMcp(previewId, h.owner, true) };
    }
    if (kind === 'mcp-grant') { // V1C-T09a (record G r4 section 7): what stays, what is added and removed, and Control before and after
      const h = proposals.get(previewId);
      if (!h) return refused('preview-invalid');
      if (at > h.expiresAt) return refused('preview-expired');
      const p = h.profile, before = accessLines(h.before), after = accessLines(h.next);
      const items: [ApplyLabel, string][] = [['agent', p.agent], ['profile', p.id], ['folder', p.root],
        ...after.filter((l) => before.includes(l)).map((l): [ApplyLabel, string] => ['grant', `Keeps — ${l}`]),
        ...after.filter((l) => !before.includes(l)).map((l): [ApplyLabel, string] => ['grant', `Adds — ${l}`]),
        ...before.filter((l) => !after.includes(l)).map((l): [ApplyLabel, string] => ['grant', `Removes — ${l}`]),
        ['grant', `Before — Control: ${h.before.control ? 'On' : 'Off'}`], ['grant', `After — Control: ${h.next.control ? 'On' : 'Off'}`]];
      const { owner: _o, expiresAt: _x, ...bound } = h;
      return { items, digest: JSON.stringify(bound), owner: h.owner, run: () => commitGrant(previewId, h.owner) };
    }
    if (kind === 'removal') {
      const r = removals.get(previewId);
      if (!r) return refused('preview-invalid');
      if (at > r.expiresAt) return refused('preview-expired');
      const real = r.entries.filter((e) => realEntry(e, d, profiles)).length;
      if (!r.real && !real) return refused('not-real');
      const items: [ApplyLabel, string][] = r.profile ? [['agent', r.profile.agent], ['profile', r.profile.id], ['folder', r.profile.root]] : [['scope', 'Full Uninstall: every recorded entry']];
      items.push(['entries', String(r.entries.length)], ['real-entries', String(real)]);
      for (const e of r.entries) items.push(['file', e.target], ['change', `${e.route}: revert`]);
      const digest = JSON.stringify({ scope: r.scope, profile: r.profile, target: r.target, route: r.route, entries: r.entries, pins: r.pins, items: r.items });
      return { items, digest, owner: r.owner, run: () => removalLocked(previewId, r.owner, profiles, true) };
    }
    const c = cleanups.get(previewId);
    if (!c) return refused('preview-invalid');
    if (at > c.expiresAt) return refused('preview-expired');
    if (!c.real && !c.entries.some((e) => realEntry(e, d, c.profiles))) return refused('not-real');
    const scan = current(c.profiles, false);
    if (scan.status === 'blocked') return refused(scan.code === 'bounds-unavailable' || scan.code === 'manifest' ? 'failed' : scan.code); // review LOW 2: lock codes as they are
    const items: [ApplyLabel, string][] = [...(c.scope ? [['profile', c.scope] as [ApplyLabel, string]] : []), ['records', String(c.entries.length)], ['backups', String(c.entries.filter((e) => e.backup).length)]];
    for (const e of c.entries) {
      items.push(['file', e.target], ['change', `${e.route}: forget the record`]);
      const manual = scan.entries.find((x) => x.entry === e.id)?.manual ?? [];
      if (manual.length) items.push(['manual', manual.join(', ')]);
    }
    return { items, digest: JSON.stringify({ scope: c.scope ?? null, entries: c.entries }), owner: c.owner, run: () => cleanupLocked(previewId, c.owner, true) };
  }
  const bindingOf = (kind: ApplyKind, previewId: string, x: Offered) => createHmac('sha256', applyKey).update(JSON.stringify([kind, previewId, x.items, x.digest])).digest('hex');
  function applyOffer(kind: ApplyKind, previewId: string, profiles: readonly Profile[]): { status: 'offer'; offer: ApplyOffer } | Refused {
    const x = offered(kind, previewId, profiles);
    if ('status' in x) return x;
    if (x.items.length > APPLY_ITEMS || x.items.some(([, v]) => v.length > 4096)) return refused('oversize'); // ponytail: a very large Full Uninstall is refused until chunked
    return { status: 'offer', offer: { kind, previewId, items: x.items, binding: bindingOf(kind, previewId, x) } };
  }
  async function applyConfirmed(kind: ApplyKind, previewId: string, binding: string, profiles: readonly Profile[]): Promise<{ status: 'done'; reply: unknown } | Refused> {
    const x = offered(kind, previewId, profiles);
    if ('status' in x) return x;
    const want = Buffer.from(bindingOf(kind, previewId, x)), got = Buffer.from(binding);
    if (got.length !== want.length || !timingSafeEqual(got, want)) return refused('stale'); // the held preview stays for a fresh offer
    return { status: 'done', reply: await x.run() };
  }

  // XAIBO-PROD-731 (V1B-T04b; EC-30, §6.16.4, D-B-10; design .handoff/v1b-t04-design.md "T04b plan" r1): OTel telemetry through
  // Connect. Previews in their own map (review r1 #4; TTL, single use, owner-bound, one per profile, max 32). The offer and the
  // bounds come before any read (r1 #3); a preview holds the receiver for its port and releases it; apply refuses a real-class
  // preview (main's confirmation kind for telemetry is T04c), then under the service lock rechecks the owner, expiry, live bounds and
  // class and the offer (r1 #2), holds the port and installs the previewed plan (a moved port or changed file: a fresh preview, r1 #9);
  // the hold is released only after the lock and the sync (r1 #1). Replies carry the entry id only (carried L5). The telemetry row's
  // removal is the route-scoped previewRemoval; Disconnect and Uninstall include otel entries (owns); revert() revokes.
  type TelHeld = { profile: Profile; replace: boolean; plan: Plan; offer: OtelOffer; owner: unknown; expiresAt: number; real: boolean };
  const telemetry = new Map<string, TelHeld>();
  type TelBase = { t: Target; bounds: Bounds; file: string; offer: OtelOffer };
  function otelBase(p: Profile): TelBase | Refused {
    if (!denied) return refused('bounds-unavailable');
    if (p.agent !== 'claude' && p.agent !== 'codex') return refused('unsupported');
    const t = targetOf(p);
    if (!t) return refused('unverified');
    const bounds = boundsFor(p, t);
    if (!bounds) return refusal(); // before any read
    const file = p.agent === 'claude' ? t.file : t.config!;
    let manifest: ManifestEntry[];
    try { manifest = readManifest(ctx.dataDir); } catch { return refused('manifest'); }
    if (manifest.some((e) => e.route === 'report-setup' && e.target === file)) return refused('duplicate'); // r1 #8
    const d = ctx.detection(p.agent), version = d?.state === 'detected' ? d.version : null;
    const offer = p.agent === 'claude' ? claudeOtelOffer(t.dir, ctx.claudeManagedDir, version, manifest) : codexOtelOffer(t.dir, version, manifest);
    return { t, bounds, file, offer };
  }
  const otelOpts = (p: Profile, b: TelBase, port: number, replace: boolean): OtelOptions => ({
    dataDir: ctx.dataDir, agent: p.agent as 'claude' | 'codex', profileKey: isProfileKey(p.id) ? p.id : fail('ops'), dir: b.t.dir, bounds: b.bounds, port, replace,
    ...(ctx.afterRename ? { afterRename: ctx.afterRename } : {}),
  });
  /** The receiver as the telemetry views show it. */
  const receiverView = () => {
    const rx = ctx.otlp?.() ?? null, live = rx?.receiver() ?? null;
    return !rx ? { state: 'unavailable' as const, port: null } : live ? { state: 'listening' as const, port: live.port } : { state: 'off' as const, port: null };
  };
  /** Read-only: the offer, the receiver and the applied entry (configured, port-changed only while listening, access-removed). */
  function telemetryState(p: Profile) {
    const b = otelBase(p);
    if ('status' in b) return b;
    const receiver = receiverView();
    const route = p.agent === 'claude' ? 'claude-otel' : 'codex-otel';
    let e: ManifestEntry | undefined;
    try { e = readManifest(ctx.dataDir).find((x) => x.route === route && x.target === b.file && x.state === 'applied'); } catch { return refused('manifest'); }
    let entry: { id: string; route: Route; state: 'configured' | 'port-changed' | 'access-removed' | 'unknown'; registration?: string } | null = null;
    if (e) {
      const regs = readRegistrations(ctx.dataDir); // diff review L4: unreadable is unknown, never access-removed
      const access = !!e.registration && !!regs?.some((g) => g.id === e!.registration);
      const port = portOf(e.owned);
      entry = { id: e.id, route, state: regs === null ? 'unknown' : !access ? 'access-removed' : receiver.port !== null && Number.isFinite(port) && port !== receiver.port ? 'port-changed' : 'configured',
        ...(e.registration ? { registration: e.registration } : {}) }; // XAIBO-PROD-735: the receipt's key (diff review L4: one manifest read)
    }
    return { status: 'state' as const, offer: b.offer, receiver, entry };
  }
  async function previewTelemetry(p: Profile, replace: boolean, owner?: unknown, held = false) {
    if (!denied) return refused('bounds-unavailable');
    if (!held) { const state = lockState(ctx.dataDir); if (state !== 'free') return refused(state); }
    const b = otelBase(p);
    if ('status' in b) return b;
    if (replace && b.offer.state !== 'existing') return refused('changed'); // XAIBO-PROD-732 review r1 #4: nothing to replace
    if (b.offer.state === 'existing') {
      if (!replace) return refused('existing'); // EC-30: Keep is the default and records nothing
      if (b.offer.layout === 'unsupported') return refused('layout');
    } else if (b.offer.state !== 'absent') return refused(b.offer.state);
    const rx = ctx.otlp?.() ?? null;
    if (!rx) return refused('receiver-unavailable');
    let hold: { port: number; release(): void };
    try { hold = await rx.hold(); } catch { return refused('receiver-unavailable'); }
    let plan: Plan;
    try { plan = otelPlan(otelOpts(p, b, hold.port, replace)); } catch (e) { return refused(e instanceof ConfigError ? e.code : 'failed'); } finally { hold.release(); }
    const at = now();
    for (const [id, h] of telemetry) if (h.expiresAt < at) telemetry.delete(id);
    const own = [...telemetry].filter(([, h]) => h.profile.id === p.id).map(([id]) => id);
    if (telemetry.size - own.length >= MAX_PREVIEWS) return refused('busy');
    for (const id of own) telemetry.delete(id);
    const previewId = randomUUID();
    telemetry.set(previewId, { profile: p, replace, plan, offer: b.offer, owner, expiresAt: at + TTL_MS, real: !permitted(b.t) });
    const step: StepView = { route: plan.route, target: plan.target, diff: plan.diff };
    return { status: 'preview' as const, previewId, profileId: p.id, ttlMs: TTL_MS, step, offer: b.offer, port: hold.port };
  }
  /** \`confirmed\` (XAIBO-PROD-732, review r1 #2): only main's confirmation (offered('telemetry').run) passes it; it skips both real-class checks. */
  async function applyTelemetry(previewId: string, owner?: unknown, confirmed = false) {
    if (!denied) return refused('bounds-unavailable');
    const pre = telemetry.get(previewId);
    if (!confirmed && pre && pre.owner === owner && (pre.real || nowReal(pre.profile))) return refused('needs-confirmation'); // r1 #3, before the lock
    let hold: { port: number; release(): void } | undefined;
    try {
      return await locked('service', async () => {
        const h = telemetry.get(previewId);
        telemetry.delete(previewId); // consumed on first lookup, a wrong owner included
        if (!h || h.owner !== owner) return refused('preview-invalid');
        if (now() > h.expiresAt) return refused('preview-expired');
        const again = async () => ({ status: 'needs-preview' as const, preview: await previewTelemetry(h.profile, h.replace, owner, true) });
        const b = otelBase(h.profile);
        if ('status' in b) return b;
        if (!confirmed && !permitted(b.t)) return refused('needs-confirmation'); // r1 #3, under the lock with the live target
        if (!isDeepStrictEqual(b.offer, h.offer)) return again(); // r1 #2: version, policy, layout as previewed
        const rx = ctx.otlp?.() ?? null;
        if (!rx) return refused('receiver-unavailable');
        try { hold = await rx.hold(); } catch { return refused('receiver-unavailable'); }
        try { return { status: 'applied' as const, entry: installOtel(otelOpts(h.profile, b, hold.port, h.replace), h.plan).id }; } catch (e) {
          if (e instanceof ConfigError) return e.code === 'changed' ? again() : refused(e.code);
          throw e;
        }
      });
    } finally { hold?.release(); } // r1 #1: after the lock and its sync
  }

  /** XAIBO-PROD-732 (V1B-T04c, review r1 #7): the detail's telemetry view: null for agents other than Claude and Codex; a refusal keeps
   *  the row with an unknown (or unverified) offer. Enums, the entry id and the port only. */
  function telemetryView(p: Profile, receipt?: (registrationId: string) => TelemetryView['data']): TelemetryView | null {
    if (p.agent !== 'claude' && p.agent !== 'codex') return genericTelemetry(p, receipt);
    let s: ReturnType<typeof telemetryState>;
    try { s = telemetryState(p); } catch { s = refused('failed'); }
    if ('code' in s) return { offer: { state: s.code === 'unverified' ? 'unverified' : 'unknown' }, receiver: receiverView(), entry: null };
    const o = s.offer, e = s.entry;
    // XAIBO-PROD-735 (V1B-T05c): the first-data receipt of the applied entry's own registration; never while access is removed or unknown
    const data = e?.registration && receipt && (e.state === 'configured' || e.state === 'port-changed') ? receipt(e.registration) : null;
    return { offer: o.state === 'existing' ? { state: 'existing', layout: o.layout, contentOn: o.contentOn } : { state: o.state }, receiver: s.receiver,
      entry: e ? { id: e.id, state: e.state } : null, data };
  }
  /** XAIBO-PROD-735 (V1B-T05c, D-B-11): a generic producer profile's view from the newest otlp registration of its agent and profile
   *  (dev-cli --channel otlp); no offer or entry action exists (Connect never writes its configuration). agy and Gemini: none. */
  function genericTelemetry(p: Profile, receipt?: (registrationId: string) => TelemetryView['data']): TelemetryView | null {
    if (!genericOtlpAgent(p.agent)) return null;
    const receiver = receiverView();
    const regs = readRegistrations(ctx.dataDir);
    if (regs === null) return { offer: { state: 'unknown' }, receiver, entry: null, data: null };
    const reg = regs.filter((r) => r.channel === 'otlp' && r.agent === p.agent && r.profile_key === p.id).sort((a, b) => b.created_at - a.created_at)[0];
    return { offer: { state: reg ? 'connected' : 'absent' }, receiver, entry: reg ? { id: reg.id, state: 'configured' } : null, data: reg && receipt ? receipt(reg.id) : null };
  }

  // XAIBO-PROD-738 (V1B-T06c1; EC-29, §6.16.4, D-B-12, D-B-13; plan .handoff/v1b-t06c-design.md r1): the Codex notify wrapper through
  // Connect, as the telemetry integration above minus the receiver. Previews in their own map (TTL, single use, owner-bound, one per
  // profile, MAX_PREVIEWS; dropped by dropOwner and clearLock, review 1). Bounds, then the offer, before any read; a report-setup entry
  // on config.toml refuses (review 2). Real-class previews need main's confirmation (T06c2): refused before the lock (owner guard kept,
  // review 7) and under it. Apply, under the service lock: owner, expiry, the offer as previewed, the helpers, then the file as previewed
  // before any helper is deployed (review 3), deployShim with the notify shim (a failed copy is a refusal), installNotify (the engine
  // refuses shim-missing). Replies carry ids, enums and booleans; the original notifier's argv never leaves (the plan diff hashes it).
  // The row's removal is previewRemoval(..., 'codex-notify'); Disconnect and Uninstall include notify entries (owns; newest first, so a
  // conflicted notify entry blocks an older telemetry entry on the same file, the existing rule, review 8).
  type NotifyHeld = { profile: Profile; plan: Plan; offer: NotifyOffer; owner: unknown; expiresAt: number; real: boolean };
  const notifies = new Map<string, NotifyHeld>();
  type NotifyBase = { t: Target; bounds: Bounds; file: string; offer: NotifyOffer };
  function notifyBase(p: Profile): NotifyBase | Refused {
    if (!denied) return refused('bounds-unavailable');
    if (p.agent !== 'codex') return refused('unsupported');
    const t = targetOf(p);
    if (!t?.config) return refused('unverified');
    const bounds = boundsFor(p, t);
    if (!bounds) return refusal(); // before any read
    let manifest: ManifestEntry[];
    try { manifest = readManifest(ctx.dataDir); } catch { return refused('manifest'); }
    if (manifest.some((e) => e.route === 'report-setup' && e.target === t.config)) return refused('duplicate'); // review 2, as otelBase
    const d = ctx.detection(p.agent), version = d?.state === 'detected' ? d.version : null;
    return { t, bounds, file: t.config, offer: codexNotifyOffer(t.dir, version, manifest) };
  }
  const notifyOpts = (p: Profile, b: NotifyBase): NotifyOptions => ({ dataDir: ctx.dataDir, profileKey: isProfileKey(p.id) ? p.id : fail('ops'), dir: b.t.dir,
    bounds: b.bounds, ...(ctx.afterRename ? { afterRename: ctx.afterRename } : {}) });
  /** The notify shim when it and every helper deployShim copies are regular files (review 4: xaibo-report too); else null. */
  const notifyShim = () => { const n = ctx.helpers.notify; return n && [n, ctx.helpers.hook, path.join(path.dirname(ctx.helpers.hook), 'xaibo-report'), ctx.helpers.forwarder].every(regularFile) ? n : null; };
  /** Read-only: the offer and the applied entry (original: an existing notifier is kept), with its time for the receipt. A pending entry
   *  makes the offer connected without an entry here, as telemetry (review 6). */
  function notifyState(p: Profile) {
    const b = notifyBase(p);
    if ('status' in b) return b;
    let e: ManifestEntry | undefined;
    try { e = readManifest(ctx.dataDir).find((x) => x.route === 'codex-notify' && x.target === b.file && x.state === 'applied'); } catch { return refused('manifest'); }
    return { status: 'state' as const, offer: b.offer, entry: e ? { id: e.id, state: 'configured' as const, original: 'old' in e.owned[0]! } : null, at: e ? Date.parse(e.at) : null };
  }
  function previewNotify(p: Profile, owner?: unknown, held = false) {
    if (!denied) return refused('bounds-unavailable');
    if (!held) { const state = lockState(ctx.dataDir); if (state !== 'free') return refused(state); }
    const b = notifyBase(p);
    if ('status' in b) return b;
    if (b.offer.state === 'existing') { if (b.offer.layout === 'unsupported') return refused('layout'); } else if (b.offer.state !== 'absent') return refused(b.offer.state);
    if (!notifyShim()) return refused('helpers-unavailable');
    let plan: Plan;
    try { plan = notifyPlan(notifyOpts(p, b)); } catch (e) { return refused(e instanceof ConfigError ? e.code : 'failed'); }
    const at = now();
    for (const [id, h] of notifies) if (h.expiresAt < at) notifies.delete(id);
    const own = [...notifies].filter(([, h]) => h.profile.id === p.id).map(([id]) => id);
    if (notifies.size - own.length >= MAX_PREVIEWS) return refused('busy');
    for (const id of own) notifies.delete(id);
    const previewId = randomUUID();
    notifies.set(previewId, { profile: p, plan, offer: b.offer, owner, expiresAt: at + TTL_MS, real: !permitted(b.t) });
    const step: StepView = { route: plan.route, target: plan.target, diff: plan.diff };
    return { status: 'preview' as const, previewId, profileId: p.id, ttlMs: TTL_MS, step, offer: b.offer, original: b.offer.state === 'existing' };
  }
  /** `confirmed`: only main's confirmation (T06c2, offered('notify').run) passes it; never taken from the renderer. */
  async function applyNotify(previewId: string, owner?: unknown, confirmed = false) {
    if (!denied) return refused('bounds-unavailable');
    const pre = notifies.get(previewId);
    if (!confirmed && pre && pre.owner === owner && (pre.real || nowReal(pre.profile))) return refused('needs-confirmation'); // before the lock
    return locked('service', () => {
      const h = notifies.get(previewId);
      notifies.delete(previewId); // consumed on first lookup, a wrong owner included
      if (!h || h.owner !== owner) return refused('preview-invalid');
      if (now() > h.expiresAt) return refused('preview-expired');
      const again = () => ({ status: 'needs-preview' as const, preview: previewNotify(h.profile, owner, true) });
      const b = notifyBase(h.profile);
      if ('status' in b) return b;
      if (!confirmed && !permitted(b.t)) return refused('needs-confirmation'); // under the lock with the live target
      if (!isDeepStrictEqual(b.offer, h.offer)) return again();
      const shim = notifyShim();
      if (!shim) return refused('helpers-unavailable');
      const pl = h.plan; // review 3: the file as previewed before any helper is deployed (an unreadable one: a fresh preview, diff review 4)
      let cur: ReturnType<typeof readFile>;
      try { cur = readFile(pl.target); } catch { return again(); }
      if (!isDeepStrictEqual(cur ? { hash: sha256(cur.bytes), dev: cur.dev, ino: cur.ino, mode: cur.mode } : null, pl.preHash === null ? null : { hash: pl.preHash, dev: pl.dev, ino: pl.ino, mode: pl.mode })) return again();
      try { deployShim(ctx.dataDir, { hook: ctx.helpers.hook, forwarder: ctx.helpers.forwarder, notify: shim }); }
      catch (e) { return refused(e instanceof ConfigError ? e.code : 'helpers-unavailable'); } // diff review 3: a foreign bin keeps its code
      try { return { status: 'applied' as const, entry: installNotify(notifyOpts(h.profile, b), pl).id }; } catch (e) {
        if (e instanceof ConfigError) return e.code === 'changed' ? again() : refused(e.code);
        throw e;
      }
    });
  }
  /** The detail's notify view: null for agents other than Codex; a refusal keeps the row with an unknown (or unverified) offer. data: the
   *  newest notify receipt strictly after the entry (the caller's lastReceipt); null: waiting for first data (§6.16.4); a receipt that fails
   *  is null, never a failed detail (T06c2 design review 10). */
  function notifyView(p: Profile, receipt?: (since: number) => NotifyView['data']): NotifyView | null {
    if (p.agent !== 'codex') return null;
    let s: ReturnType<typeof notifyState>;
    try { s = notifyState(p); } catch { s = refused('failed'); }
    if ('code' in s) return { offer: { state: s.code === 'unverified' ? 'unverified' : 'unknown' }, entry: null, data: null };
    let data: NotifyView['data'] = null;
    if (s.entry && s.at !== null && Number.isFinite(s.at) && receipt) { try { data = receipt(s.at); } catch { data = null; } }
    return { offer: s.offer, entry: s.entry, data };
  }


  // V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 sections 2, 3, 6, 7, 11 X4/X5): Xaibo MCP registration for a Codex profile. Bounds,
  // then the offer, before any read (as notify). A preview validates the consented access with the reader's own record check, requires
  // every identity to be a current candidate, and holds the plan (TTL, single use, owner-bound, one per profile, MAX_PREVIEWS). Apply runs
  // only from main's confirmation (offered('mcp'), every profile class: the grant widens data access), under the service lock: owner,
  // expiry, the offer and the file as previewed, the MCP helpers deployed, then installMcp's two phases. Grant edits: a narrowing commits
  // at the expected revision; any widening is held (single use, dropped by any write to that grant) and committed only by main's
  // confirmation (offered('mcp-grant')), after the registration evidence and the revision are rechecked. Replies carry ids, enums and
  // counts; never the credential or the registration id.
  /** plan: codex/agy; pp: Claude's MCP plugin preview (V1C-J-E2), never both. */
  type McpHeld = { profile: Profile; plan: Plan | null; pp: PluginPreview | null; offer: McpOffer; access: McpAccess; owner: unknown; expiresAt: number };
  type GrantHeld = { profile: Profile; entry: string; grant: string; revision: number; before: McpAccess; next: McpAccess; owner: unknown; expiresAt: number };
  const mcps = new Map<string, McpHeld>(), proposals = new Map<string, GrantHeld>();
  const offGrantWrite = onGrantWrite((id) => { for (const [k, h] of proposals) if (h.grant === id) proposals.delete(k); }); // X4: any write drops held proposals
  type McpBase = { t: Target; bounds: Bounds; offer: McpOffer; entry: ManifestEntry | undefined; file: string };
  function mcpBase(p: Profile): McpBase | Refused {
    if (!denied) return refused('bounds-unavailable');
    if (!isMcpAgent(p.agent)) return refused('unsupported');
    const t = targetOf(p), claude = p.agent === 'claude';
    if (!t || (!claude && !t.config)) return refused(p.agent === 'agy' ? 'not-verified' : 'unverified'); // V1C-J-C2: an agy manual origin has no proven file
    // V1C-J-E2 [M5] (security review S3): Claude's file is its settings.json; a profile that is not disposable (real, or neither: fail
    // closed) is refused while MCP_PLUGIN_REAL is false, before any read; recomputed by every view, preview and apply
    if (claude && path.join(t.dir, 'settings.json') !== t.file) return refused('not-verified');
    if (claude && !permitted(t) && !pluginReal) return refused('pending-qualification'); // V1C-J-R Claude (XAIBO-PROD-775): the row's real-profile reason
    const bounds = boundsFor(p, t);
    if (!bounds) return refusal(); // before any read
    const file = claude ? t.file : t.config!;
    let manifest: ManifestEntry[];
    try { manifest = readManifest(ctx.dataDir); } catch { return refused('manifest'); }
    if (manifest.some((e) => e.route === 'report-setup' && e.target === file)) return refused('duplicate');
    const d = ctx.detection(p.agent), version = d?.state === 'detected' ? d.version : null, route = MCP_ROUTE[p.agent];
    // V1C-J-C2 (security review 1, 3): each agent its own verified list and its own route
    const offer = p.agent === 'agy' ? agyMcpOffer(file, version, manifest, ctx.mcpVerifiedAgy) : claude ? claudeMcpOffer(file, ctx.catalog, d, manifest, ctx.mcpVerifiedClaude)
      : codexMcpOffer(t.dir, version, manifest, ctx.mcpVerified);
    return { t, bounds, offer, entry: manifest.find((e) => e.route === route && e.target === file), file };
  }
  const mcpOpts = (p: Profile, b: McpBase): McpOptions => ({ dataDir: ctx.dataDir, profileKey: isProfileKey(p.id) ? p.id : fail('ops'), bounds: b.bounds,
    ...(p.agent === 'agy' ? { agent: 'agy' as const, dir: path.dirname(b.t.config!) } : { dir: b.t.dir }),
    ...(ctx.afterRename ? { afterRename: ctx.afterRename } : {}), ...(ctx.afterMcpApply ? { afterApply: ctx.afterMcpApply } : {}) });
  /** V1C-J-E2 (security review S8): the Claude MCP plugin engine's options from the fresh detection (its executable and identity) and the
   *  login PATH; null when Claude is not detected or there is no PATH. */
  const mcpPluginOpts = (p: Profile, b: McpBase): PluginOptions | null => {
    const d = ctx.detection('claude');
    return d?.state === 'detected' && ctx.cliPath
      ? { dataDir: ctx.dataDir, profileKey: isProfileKey(p.id) ? p.id : fail('ops'), configDir: b.t.dir, claude: d.path, bounds: b.bounds, path: ctx.cliPath, expect: d.id } : null;
  };
  /** X5: the bundled helpers main gave the service, each a regular file (never a path from IPC); else null. */
  const mcpHelpers = () => { const { mcp, mcpServer } = ctx.helpers; return mcp && mcpServer && [mcp, mcpServer, ctx.helpers.hook, ctx.helpers.forwarder].every(regularFile) ? { mcp, mcpServer } : null; };
  const SAMPLE = { id: '00000000-0000-4000-8000-000000000000', client: { agent: 'codex', profile: 'x' }, credential: 'A'.repeat(43), revision: 1, created_at: 0 };
  /** The access as the grant reader would hold it (exact keys, its bounds), or null. */
  function accessOf(x: unknown): McpAccess | null {
    if (!isObj(x) || Object.keys(x).length !== 3 || !('sessions' in x) || !('usage' in x) || !('control' in x)) return null;
    const a = { sessions: x['sessions'], usage: x['usage'], control: x['control'] } as McpAccess;
    return validRecord({ ...SAMPLE, ...a }) && (a.sessions !== null || a.usage.length > 0) ? structuredClone(a) : null;
  }
  /** S3: every identity in `next` that `keep` does not already hold must be a current candidate. */
  function candidatesOk(next: McpAccess, keep: McpAccess | null): boolean {
    const ok = ctx.mcpCandidate ?? (() => false);
    // code review C4: canonical (kind, identity) keys, never JSON key order
    const kp = new Set((keep?.sessions?.profiles ?? []).map(pairId)), kj = new Set((keep?.sessions?.projects ?? []).map(projectId));
    return (next.sessions?.profiles ?? []).every((p) => kp.has(pairId(p)) || ok({ kind: 'profile', agent: p.agent, profile: p.profile }))
      && (next.sessions?.projects ?? []).every((p) => kj.has(projectId(p)) || ok({ kind: 'project', project: p }))
      && next.usage.every((k) => (keep?.usage ?? []).includes(k) || ok({ kind: 'usage', key: k }));
  }
  const projectText = (p: Project) =>
    (p.kind === 'project' ? `manual project ${p.uid}` : p.kind === 'repo' ? `repository ${p.key}` : `folder ${p.path}`);
  /** Complete, distinguishable identities (R4; code reviews C5, S3): each label beside its exact identity (the identity is the binding). */
  const label = (c: Check) => { try { return ctx.mcpLabel?.(c) ?? 'unknown'; } catch { return 'unknown'; } };
  const accessLines = (a: McpAccess): string[] => [
    ...(a.sessions ? [...a.sessions.profiles.map((p) => `profile: ${label({ kind: 'profile', agent: p.agent, profile: p.profile })} (${p.agent} · ${p.profile})`),
      ...a.sessions.projects.map((p) => `project: ${label({ kind: 'project', project: p })} (${projectText(p)})`)] : ['no session access']),
    ...a.usage.map((k) => `usage scope: ${label({ kind: 'usage', key: k })} (${k})`)];
  const pairId = (p: { agent: string; profile: string }) => `${p.agent}\u{0}${p.profile}`;
  const projectId = (p: Project) => `${p.kind}\u{0}${p.kind === 'project' ? p.uid : p.kind === 'repo' ? p.key : p.path}`;
  function lockedSync<T>(fn: () => T): T | Refused {
    let lock;
    try { lock = acquireLock(ctx.dataDir, 'service'); } catch (e) { return refused(e instanceof ConfigError ? e.code : 'failed'); }
    try { return fn(); } finally { lock.release(); }
  }

  /** The row's view: counts and enums only. Codex, agy and Claude (its plugin route; a real Claude profile is pending-qualification while
   *  MCP_PLUGIN_REAL is false); any other agent is not verified. */
  function mcpView(p: Profile): McpView {
    const estimates = mcpEstimate();
    if (!isMcpAgent(p.agent)) return { offer: { state: 'not-verified' }, entry: null, grant: null, estimates };
    let b: McpBase | Refused;
    try { b = mcpBase(p); } catch { b = refused('failed'); }
    if ('code' in b) return { offer: { state: b.code === 'unverified' || b.code === 'not-verified' || b.code === 'pending-qualification' ? b.code : 'unknown' }, entry: null, grant: null, estimates };
    const e = b.entry;
    if (!e) return { offer: b.offer, entry: null, grant: null, estimates };
    const reg = e.state === 'pending' ? null : registered(e, ctx.dataDir), state = reg === null ? 'pending' : reg === 'yes' ? 'configured' : reg;
    const regs = readGrants(ctx.dataDir), g = regs?.find((x) => x.id === e.registration);
    const grant: McpView['grant'] = regs === null ? 'unknown' : !g ? 'missing'
      : { revision: g.revision, sessions: g.sessions ? { profiles: g.sessions.profiles.length, projects: g.sessions.projects.length } : null, usage: g.usage.length, control: g.control };
    return { offer: b.offer, entry: { id: e.id, state }, grant, estimates };
  }
  /** The port's preview: never with the lock check skipped (code review S6). */
  const previewMcp = (p: Profile, proposal: unknown, owner?: unknown) => buildMcp(p, proposal, owner, false);
  function buildMcp(p: Profile, proposal: unknown, owner: unknown, held: boolean) {
    if (!denied) return refused('bounds-unavailable');
    if (!held) { const state = lockState(ctx.dataDir); if (state !== 'free') return refused(state); }
    const b = mcpBase(p);
    if ('status' in b) return b;
    if (b.offer.state !== 'absent') return refused(b.offer.state);
    const access = accessOf(proposal);
    if (!access || !candidatesOk(access, null)) return refused('scope');
    const estimates = mcpEstimate();
    if (!estimates) return refused('estimate-unavailable');
    if (!mcpHelpers()) return refused('helpers-unavailable');
    let plan: Plan | null = null, pp: PluginPreview | null = null;
    try {
      if (p.agent === 'claude') { // V1C-J-E2: nothing runs, nothing is written (foreign or leftover traces refuse here)
        const o = mcpPluginOpts(p, b);
        if (!o) return refused(ctx.cliPath ? 'not-verified' : 'bounds-unavailable');
        pp = previewMcpPlugin(o);
      } else plan = mcpPlan(mcpOpts(p, b));
    } catch (e) { return refused(e instanceof ConfigError ? e.code : 'failed'); }
    const at = now();
    for (const [id, h] of mcps) if (h.expiresAt < at) mcps.delete(id);
    const own = [...mcps].filter(([, h]) => h.profile.id === p.id).map(([id]) => id);
    if (mcps.size - own.length >= MAX_PREVIEWS) return refused('busy');
    for (const id of own) mcps.delete(id);
    const previewId = randomUUID();
    mcps.set(previewId, { profile: p, plan, pp, offer: b.offer, access, owner, expiresAt: at + TTL_MS });
    const step: StepView = plan ? { route: plan.route, target: plan.target, diff: plan.diff }
      : { route: 'claude-mcp-plugin', target: pp!.target, diff: [{ pointer: `/enabledPlugins/${MCP_PLUGIN_REF}`, new: true }] };
    return { status: 'preview' as const, previewId, profileId: p.id, ttlMs: TTL_MS, step, offer: b.offer, estimates };
  }
  /** Only main's confirmation (offered('mcp').run) passes `confirmed`; there is no renderer apply. */
  async function applyMcp(previewId: string, owner: unknown, confirmed: boolean) {
    if (!confirmed) return refused('needs-confirmation');
    if (!denied) return refused('bounds-unavailable');
    // V1C-J-E2 [L5] (security review S2): the lock class from the held preview, peeked (consumed only under the lock): the Claude plugin
    // route runs `claude plugin` for the whole transaction (external); codex, agy and an unknown id: service
    return locked(mcps.get(previewId)?.profile.agent === 'claude' ? 'external' : 'service', async () => {
      const h = mcps.get(previewId);
      mcps.delete(previewId); // consumed on first lookup
      if (!h || h.owner !== owner) return refused('preview-invalid');
      if (now() > h.expiresAt) return refused('preview-expired');
      const again = () => ({ status: 'needs-preview' as const, preview: buildMcp(h.profile, h.access, owner, true) });
      const b = mcpBase(h.profile);
      if ('status' in b) return b;
      if (!isDeepStrictEqual(b.offer, h.offer)) return again();
      // V1C-J-C2 (security review 5, 10): the held plan is still this profile's file and its agent's route
      // V1C-J-E2: Claude's held preview names this profile's settings.json
      if (h.profile.agent === 'claude' ? !h.pp || h.pp.target !== b.file : !h.plan || h.plan.target !== b.file || h.plan.route !== MCP_ROUTE[h.profile.agent as McpAgent]) return again();
      if (!candidatesOk(h.access, null)) return refused('scope');
      const helpers = mcpHelpers();
      if (!helpers) return refused('helpers-unavailable');
      if (h.pp) {
        // V1C-J-E2 (scope section 3; security review S1, S8): the fresh detection is the previewed executable; an empty claude grant, the
        // install through the confirmed preview, then the consented scope. Every failure drops the grant; a revocation that did not persist
        // is refused `grant` (state unknown: Revoke or remove), the entry kept and visible. Replies carry the entry id only (S5).
        const o = mcpPluginOpts(h.profile, b);
        // V1C-J-E2 (Codex review 3): the fresh detection's canonical path too (the engine runs the previewed path; a same-identity hardlink is not it)
        if (!o || canonical(o.claude) !== h.pp.exe.path || !isDeepStrictEqual(o.expect, h.pp.exe.id)) return again();
        try { deployShim(ctx.dataDir, { hook: ctx.helpers.hook, forwarder: ctx.helpers.forwarder, mcp: helpers.mcp, mcpServer: helpers.mcpServer }); }
        catch (e) { return refused(e instanceof ConfigError ? e.code : 'helpers-unavailable'); }
        let id: string, entry: ManifestEntry;
        try { id = createGrant(ctx.dataDir, { client: { agent: 'claude', profile: o.profileKey } }).id; } catch (err) { return refused(grantCode(err)); }
        try { entry = await installMcpPlugin(o, h.pp, id); } catch (e) {
          if (!dropGrant(ctx.dataDir, id)) return refused('grant');
          return e instanceof ConfigError ? (e.code === 'changed' ? again() : refused(e.code)) : refused('failed');
        }
        try { updateGrant(ctx.dataDir, id, 1, h.access); } catch (err) { return dropGrant(ctx.dataDir, id) ? refused(grantCode(err)) : refused('grant'); }
        return { status: 'applied' as const, entry: entry.id };
      }
      const pl = h.plan!;
      let cur: ReturnType<typeof readFile>;
      try { cur = readFile(pl.target); } catch { return again(); }
      if (!isDeepStrictEqual(cur ? { hash: sha256(cur.bytes), dev: cur.dev, ino: cur.ino, mode: cur.mode } : null, pl.preHash === null ? null : { hash: pl.preHash, dev: pl.dev, ino: pl.ino, mode: pl.mode })) return again();
      try { deployShim(ctx.dataDir, { hook: ctx.helpers.hook, forwarder: ctx.helpers.forwarder, mcp: helpers.mcp, mcpServer: helpers.mcpServer }); }
      catch (e) { return refused(e instanceof ConfigError ? e.code : 'helpers-unavailable'); }
      try { return { status: 'applied' as const, entry: installMcp(mcpOpts(h.profile, b), pl, h.access).id }; } catch (e) {
        if (e instanceof ConfigError) return e.code === 'changed' ? again() : refused(e.code);
        return refused('failed'); // the engine and installMcp already reverted or kept a pending entry without access
      }
    });
  }
  /** The applied entry and its current grant for a Codex profile, or a refusal. */
  function mcpCurrent(p: Profile): { e: ManifestEntry; g: Grant } | Refused {
    const b = mcpBase(p);
    if ('status' in b) return b;
    const e = b.entry;
    if (!e || e.state !== 'applied' || !e.registration) return refused('not-connected');
    const regs = readGrants(ctx.dataDir);
    if (!regs) return refused('grant');
    const g = regs.find((x) => x.id === e.registration);
    if (g && (g.client.agent !== p.agent || g.client.profile !== p.id)) return refused('grant'); // V1C-J-C2 (security review 4)
    return g ? { e, g } : refused('revoked');
  }
  /** Code review C1: a GrantError is refused before anything is written; any other throw may follow the rename (the write may have
   *  committed): unknown, so the caller rereads the grant instead of retrying. */
  const grantCode = (err: unknown) => (err instanceof GrantError ? err.code : 'unknown');
  /** Narrowing saves at `expectedRevision`; widening is held for main's confirmation. */
  function proposeGrant(p: Profile, expectedRevision: number, proposal: unknown, owner?: unknown) {
    return lockedSync(() => {
      const c = mcpCurrent(p);
      if ('status' in c) return c;
      const next = accessOf(proposal);
      if (!next) return refused('scope');
      if (c.g.revision !== expectedRevision) return refused('stale');
      if (!candidatesOk(next, c.g)) return refused('scope');
      if (!widens(c.g, next)) {
        try { return { status: 'saved' as const, revision: updateGrant(ctx.dataDir, c.g.id, expectedRevision, next).revision }; } catch (err) { return refused(grantCode(err)); }
      }
      if (registered(c.e, ctx.dataDir) !== 'yes') return refused('changed');
      const at = now();
      for (const [id, h] of proposals) if (h.expiresAt < at || h.profile.id === p.id) proposals.delete(id);
      if (proposals.size >= MAX_PREVIEWS) return refused('busy');
      const proposalId = randomUUID();
      proposals.set(proposalId, { profile: p, entry: c.e.id, grant: c.g.id, revision: c.g.revision, before: { sessions: c.g.sessions, usage: c.g.usage, control: c.g.control }, next, owner, expiresAt: at + TTL_MS });
      return { status: 'confirm' as const, proposalId };
    });
  }
  function commitGrant(proposalId: string, owner: unknown) {
    return locked('service', () => {
      const h = proposals.get(proposalId);
      proposals.delete(proposalId);
      if (!h || h.owner !== owner) return refused('preview-invalid');
      if (now() > h.expiresAt) return refused('preview-expired');
      const c = mcpCurrent(h.profile);
      if ('status' in c) return c;
      if (c.e.id !== h.entry || c.g.id !== h.grant || c.g.revision !== h.revision) return refused('stale');
      if (registered(c.e, ctx.dataDir) !== 'yes') return refused('changed');
      if (!candidatesOk(h.next, c.g)) return refused('scope');
      try { return { status: 'saved' as const, revision: updateGrant(ctx.dataDir, h.grant, h.revision, h.next).revision }; } catch (err) { return refused(grantCode(err)); }
    });
  }
  /** Revoke: the record goes at `expectedRevision`; the config entry stays until Preview removal. */
  function revokeMcp(p: Profile, expectedRevision: number) {
    return lockedSync(() => {
      const c = mcpCurrent(p);
      if ('status' in c) return c;
      try { revokeGrant(ctx.dataDir, c.g.id, expectedRevision); return { status: 'revoked' as const }; } catch (err) { return refused(grantCode(err)); }
    });
  }

  /** V1C-T09c: the profile's current grant for the service's saved-grant pages (index.ts); the record never leaves the service. */
  const mcpGrantOf = (p: Profile): Grant | Refused => { const c = mcpCurrent(p); return 'status' in c ? c : c.g; };
  return { mcpView, previewMcp, proposeGrant, revokeMcp, mcpGrantOf, dispose: offGrantWrite, previewConnect, applyConnect, disconnect, uninstall, dropOwner, reconcile, reconciled, previewCleanup, applyCleanup, previewRemoval, applyRemoval, applyOffer, applyConfirmed, previewLockClear,
    telemetryState, telemetryView, previewTelemetry, applyTelemetry, notifyState, notifyView, previewNotify, applyNotify };
}
