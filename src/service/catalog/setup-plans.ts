// XAIBO-PROD-556 (P6-T02; EC-73, EC-90, FR-33, D-9, D-19): the Connect plan's retention offers, as pure builders over the
// FR-32 engine. Claude: a default-selected, deselectable raise of cleanupPeriodDays to max(effective, 45) on the
// claude-retention route (plan() guards it: only that value, never over a higher or unreadable one); managed policy wins
// and is shown; one retention entry per settings.json. Disconnect is the engine's revert (the prior value back or the key
// removed only while Xaibo's value is unchanged, else a conflict). Gemini: no offer until S11 runtime-verifies retention.
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { readFile, RETENTION_DAYS, type ManifestEntry, type Op } from '../config/transaction.ts';
import { codexOtelLayout } from '../config/toml-otel.ts';
import { codexNotifyLayout, isWrapperArgv } from '../config/toml-notify.ts';
import { codexMcpLayout } from '../config/toml-mcp.ts';
import { claudeCleanup } from '../history/native-availability.ts';
import { real } from '../config/bounds.ts';
import { isObj } from '../../shared/ipc.ts';
import { inRange } from './capabilities.ts';
import type { Detection } from './detect.ts';
import { loadImports, type RootPolicy } from './import.ts';
import type { Catalog, ReportSetup } from './validate.ts';

export { RETENTION_DAYS };
export type RetentionOffer =
  | { offered: true; from: number; to: number; layer: 'user' | 'default'; ops: Op[] }
  /** policy: managed policy sets it (days null = not readable); enough: 45 or more; unknown: a file or value Xaibo cannot
   *  read; connected: Xaibo's retention entry is already recorded; unverified: the agent's retention is not verified. */
  | { offered: false; reason: 'policy' | 'enough' | 'unknown' | 'connected' | 'unverified'; days: number | null };

/** `managedDir` is required so a caller never reads this machine's managed policy by default (design review M3); the
 *  service passes CLAUDE_MANAGED_DIR. `entries` is the FR-32 manifest. */
export function claudeRetentionOffer(configDir: string, managedDir: string, entries: ManifestEntry[]): RetentionOffer {
  const c = claudeCleanup(configDir, managedDir);
  if (!c) return { offered: false, reason: 'unknown', days: null };
  if (c.layer === 'managed') return { offered: false, reason: 'policy', days: c.days };
  if (c.days === null) return { offered: false, reason: 'unknown', days: null };
  let file: string | null = null;
  // realpath native, as resolveTarget (code review LOW-1: a profile path in other letter case on a case-insensitive volume)
  try { file = path.join(realpathSync.native(configDir), 'settings.json'); } catch { /* no profile folder: nothing recorded for it */ }
  if (entries.some((e) => e.route === 'claude-retention' && e.target === file)) return { offered: false, reason: 'connected', days: c.days };
  if (c.days >= RETENTION_DAYS) return { offered: false, reason: 'enough', days: c.days };
  return { offered: true, from: c.days, to: RETENTION_DAYS, layer: c.layer, ops: [{ op: 'set', pointer: '/cleanupPeriodDays', value: RETENTION_DAYS }] };
}

/** Default-selected: the offer's ops unless the owner deselects it; nothing when not offered. */
export const retentionOps = (offer: RetentionOffer, selected = true): Op[] => (offer.offered && selected ? offer.ops : []);

/** XAIBO-PROD-560 (P6-T03 part 2b; D-2, owner D-P6-07): Claude's Connect route from the catalog and the detected version: the
 *  plugin where a range qualifies it, else the settings fallback where one qualifies that; null (unverified) for an undetected
 *  Claude, no or a prerelease version, or a version in no range. No chooser, no override; never a fallback after a failure. */
/** XAIBO-PROD-599 (D-P6-21 decision A): `plugin` false (a real profile) never offers the plugin route; the fallback where it qualifies. */
export function claudeConnectRoute(catalog: Catalog, d: Detection | undefined, plugin = true): 'claude-plugin' | 'claude-settings-fallback' | null {
  if (d?.state !== 'detected') return null;
  // part 2c review H1: a manually chosen executable never gets the plugin route, which runs it; the fallback runs nothing
  const ok = (catalog.agents.find((a) => a.id === 'claude')?.connectRoutes ?? [])
    .filter((r) => inRange(d.version, r.versions) && !((d.manual || !plugin) && r.route === 'claude-plugin')).map((r) => r.route);
  return ok.includes('claude-plugin') ? 'claude-plugin' : ok.includes('claude-settings-fallback') ? 'claude-settings-fallback' : null;
}

/** XAIBO-PROD-589 (P6-T09a slice B, D-P6-18): a report-v1 agent's declared setup, the approved root it may write under (null:
 *  none approved) and whether the owner authorized it (granted). */
export interface SetupAccess { setup: ReportSetup; root: string | null; granted: boolean }

/** The declared ops with Xaibo's values in place of the placeholders; literals stay as they are (never a string, review M1). */
export function reportOps(rs: ReportSetup, v: { helper: string; profileKey: string; agent: string }): Op[] {
  return rs.ops.map((o) => ({
    op: 'set', pointer: o.pointer,
    value: 'literal' in o.value ? o.value.literal : o.value.xaibo === 'report-helper' ? v.helper : o.value.xaibo === 'profile-key' ? v.profileKey : v.agent,
  }));
}

/** Read fresh from the private import store on every call (never a cached merged catalog): an imported entry gets its approved
 *  setup root and its setup grant (import.ts); a bundled entry with a reportSetup is authorized by the shipped catalog, under its
 *  default root (none ships today). null: the agent declares no setup. ponytail: a bundled entry's env-override and manual roots
 *  are not offered; add them when a bundled report agent ships. */
export function setupAccess(dataDir: string, bundled: Catalog, agent: string, o: RootPolicy): SetupAccess | null {
  const l = loadImports(dataDir, bundled, o);
  const roots = l.imported.get(agent);
  if (roots) {
    const rs = l.catalog.agents.find((a) => a.id === agent)?.reportSetup;
    return rs ? { setup: rs, root: roots[rs.root] ?? null, granted: l.setup.has(agent) } : null;
  }
  const b = bundled.agents.find((a) => a.id === agent), rs = b?.reportSetup;
  const r = rs && b.profileRoots.find((x) => x.id === rs.root);
  return rs && r ? { setup: rs, root: real(path.resolve(o.home, r.relative)), granted: true } : null;
}

// --- OTel exporter setup (XAIBO-PROD-730, V1B-T04a; EC-30, S8 §2.4-2.6, D-B-08; design .handoff/v1b-t04-design.md r1) ---------

/** S8-verified producer versions only (D-B-08: a version change re-runs S8). ponytail: a constant; move to the catalog when a
 *  second version qualifies. */
const OTEL_VERIFIED: Readonly<Record<'claude' | 'codex', readonly string[]>> = { claude: ['2.1.337'], codex: ['0.160.0'] };
/** Stands for the token in every preview and diff; the real token exists only from apply on. */
export const TOKEN_PLACEHOLDER = '<xaibo token>';
/** unverified: not an S8-verified version; connected: Xaibo's entry is recorded; policy: managed settings set telemetry; unknown: a
 *  settings file Xaibo cannot read; absent: nothing configured; existing: the owner's telemetry config (Keep is the default; replace
 *  only where the layout is supported); contentOn: a content switch is on in it (received content is kept per P1, disclosed). */
export type OtelOffer = { state: 'unverified' | 'connected' | 'policy' | 'unknown' | 'absent' } | { state: 'existing'; layout: 'supported' | 'unsupported'; contentOn: boolean };

const TELEMETRY_KEY = (k: string) => k === 'CLAUDE_CODE_ENABLE_TELEMETRY' || k.startsWith('OTEL_');
const TRUE = (v: unknown) => v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true') || v === true;
/** Claude user settings as read by readFile: null absent, 'bad' unreadable or not an object. */
function jsonSettings(file: string): Record<string, unknown> | null | 'bad' {
  try {
    const cur = readFile(file);
    if (!cur) return null;
    const v: unknown = JSON.parse(cur.bytes.toString('utf8'));
    return isObj(v) ? v : 'bad';
  } catch { return 'bad'; }
}
/** The owner's telemetry in a Claude settings object: none, or existing with whether Xaibo can replace it (design r1 #2: never
 *  when a headers helper, a traces exporter or any signal-specific key would win over the generic keys or receive the token). */
export function claudeExisting(s: Record<string, unknown>): 'none' | { layout: 'supported' | 'unsupported'; contentOn: boolean } {
  const env = isObj(s['env']) ? s['env'] : {};
  const helper = Object.hasOwn(s, 'otelHeadersHelper');
  if (!helper && !Object.keys(env).some(TELEMETRY_KEY)) return 'none';
  const traces = Object.hasOwn(env, 'OTEL_TRACES_EXPORTER') && env['OTEL_TRACES_EXPORTER'] !== 'none';
  const signal = Object.keys(env).some((k) => /^OTEL_EXPORTER_OTLP_(LOGS|METRICS|TRACES)_/.test(k));
  return { layout: helper || traces || signal ? 'unsupported' : 'supported', contentOn: TRUE(env['OTEL_LOG_USER_PROMPTS']) || TRUE(env['OTEL_LOG_TOOL_DETAILS']) };
}
const realFile = (dir: string, name: string) => { try { return path.join(realpathSync.native(dir), name); } catch { return null; } };

export function claudeOtelOffer(configDir: string, managedDir: string, version: string | null, entries: ManifestEntry[]): OtelOffer {
  if (!version || !OTEL_VERIFIED.claude.includes(version)) return { state: 'unverified' };
  const file = realFile(configDir, 'settings.json');
  if (entries.some((e) => e.route === 'claude-otel' && e.target === file)) return { state: 'connected' };
  let dropIns: string[] = [];
  try { dropIns = readdirSync(path.join(managedDir, 'managed-settings.d')).filter((n) => n.endsWith('.json')).sort(); } catch (e) {
    if (!['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return { state: 'unknown' };
  }
  const managed = [path.join(managedDir, 'managed-settings.json'), ...dropIns.map((n) => path.join(managedDir, 'managed-settings.d', n))].map(jsonSettings);
  if (managed.includes('bad')) return { state: 'unknown' };
  if (managed.some((m) => m && m !== 'bad' && claudeExisting(m) !== 'none')) return { state: 'policy' }; // managed env wins
  const user = file ? jsonSettings(file) : null;
  if (user === 'bad') return { state: 'unknown' };
  const x = user ? claudeExisting(user) : 'none';
  return x === 'none' ? { state: 'absent' } : { state: 'existing', ...x };
}

export function codexOtelOffer(codexHome: string, version: string | null, entries: ManifestEntry[]): OtelOffer {
  if (!version || !OTEL_VERIFIED.codex.includes(version)) return { state: 'unverified' };
  const file = realFile(codexHome, 'config.toml');
  if (entries.some((e) => e.route === 'codex-otel' && e.target === file)) return { state: 'connected' };
  let text: string | null = null, layout: ReturnType<typeof codexOtelLayout>, otel: unknown;
  try {
    const cur = file ? readFile(file) : null;
    text = cur ? cur.bytes.toString('utf8') : null;
    layout = text === null ? 'absent' : codexOtelLayout(text);
    otel = text === null ? undefined : (parseToml(text) as Record<string, unknown>)['otel'];
  } catch { return { state: 'unknown' }; }
  if (layout === 'absent') return { state: 'absent' };
  const o = typeof otel === 'object' && otel !== null ? otel as Record<string, unknown> : {};
  return { state: 'existing', layout: layout === 'table' ? 'supported' : 'unsupported', contentOn: o['log_user_prompt'] === true || o['log_agent_responses'] === true };
}

/** XAIBO-PROD-736 (V1B-T06a; EC-29; design .handoff/v1b-t06-design.md r1 #6): the Codex versions the notify wrapper is offered for.
 *  O-T06-1 resolved (D-B-13): the contract was verified live on 0.160.0 exec (one appended JSON argument, agent-turn-complete, thread-id
 *  = the rollout id); chaining appends every trailing argument verbatim regardless. A new version is unverified until checked again. */
const NOTIFY_VERIFIED: readonly string[] = ['0.160.0'];
export type NotifyOffer = { state: 'unverified' | 'connected' | 'conflict' | 'unknown' | 'absent' } | { state: 'existing'; layout: 'supported' | 'unsupported' };
/** From entries first: an applied or pending codex-notify entry is connected; a wrapper argv in config.toml without one needs review
 *  (conflict), never connected (design review r1 #9). */
export function codexNotifyOffer(codexHome: string, version: string | null, entries: ManifestEntry[]): NotifyOffer {
  if (!version || !NOTIFY_VERIFIED.includes(version)) return { state: 'unverified' };
  const file = realFile(codexHome, 'config.toml');
  if (entries.some((e) => e.route === 'codex-notify' && e.target === file)) return { state: 'connected' };
  let layout: ReturnType<typeof codexNotifyLayout>, notify: unknown;
  try {
    const cur = file ? readFile(file) : null;
    const text = cur ? cur.bytes.toString('utf8') : null;
    layout = text === null ? 'absent' : codexNotifyLayout(text);
    notify = text === null ? undefined : (parseToml(text) as Record<string, unknown>)['notify'];
  } catch { return { state: 'unknown' }; }
  if (layout === 'absent') return { state: 'absent' };
  if (isWrapperArgv(notify)) return { state: 'conflict' };
  return { state: 'existing', layout };
}

// --- Xaibo MCP registration (V1C-T09a, XAIBO-PROD-762; plan V1C-T09 record G r4) --------------------------------------------------

/** Q1 (D-C-05): a Codex version is offered only after the owner's disposable-profile Codex check qualifies it. 0.160.0 passed the SG block
 *  on 2026-12-09 (V1C-T09e, D-C-09; spikes/v1c-mcp-q/evidence/v1c-mcp-q.json, part q, pass by H2). An unlisted version is never verified. */
/** V1C-J-C2 (record L r2.1): agy is offered only for a version its own production qualification (J-Q) lists. 1.5.6 passed on 2026-12-09
 *  (XAIBO-PROD-769; spikes/v1c-mcp-q/evidence/v1c-mcp-q-jq-agy.json, pass). An unlisted version is never verified. */
/** V1C-J-Q Claude (record M r2.1 section 5; XAIBO-PROD-774): 2.1.340 passed J-Q on the disposable claude-a on 2026-12-09
 *  (spikes/v1c-mcp-q/evidence/v1c-mcp-q-jq-claude.json, pass). Disposable profiles only (Q-M3): P6-T12 item 2 (a) was negative, so
 *  MCP_PLUGIN_REAL stays false and real profiles are refused before this list is read. An unlisted version is never verified.
 *  2.1.341 passed J-Q on claude-a on 2026-12-09 (XAIBO-PROD-776; evidence cd153e4, same file, pass); (a) negative again. */
export const MCP_VERIFIED: Readonly<Record<'codex' | 'agy' | 'claude', readonly string[]>> = { codex: ['0.160.0'], agy: ['1.5.6'], claude: ['2.1.340', '2.1.341'] };
/** V1C-J-E2 (record M r2.1 section 2, [M5]): the MCP plugin route stays refused on real profiles until P6-T12 item 2 (a) passes; flipping it
 *  is its own owner-approved run. Independent of the hooks plugin's D-P6-21 A state. 2026-12-09 (evidence 9953d17; 2.1.341: cd153e4): (a) negative for 2.1.340 and 2.1.341
 *  (the plugin verbs run /usr/bin/security, contact securityd and read the profile's .credentials.json). */
export const MCP_PLUGIN_REAL = false;
/** connected: Xaibo's entry is recorded; conflict: an mcp_servers.xaibo without it (never overwritten); layout: a file the block cannot
 *  be appended to safely; unknown: unreadable; pending-qualification: a real Claude profile while MCP_PLUGIN_REAL is false (V1C-J-R Claude);
 *  not-verified: Gemini CLI, an agy manual origin, an unqualified Claude executable. */
export type McpOffer = { state: 'unverified' | 'connected' | 'conflict' | 'layout' | 'unknown' | 'absent' | 'pending-qualification' | 'not-verified' };
/** R5: an otel or notify block added to this file when it had no final newline (two EOLs before it) cannot have its separator removed
 *  while a later block follows, so the MCP block is refused there. */
export const twoEolBlock = (entries: ManifestEntry[], file: string | null) =>
  entries.some((e) => e.target === file && (e.route === 'codex-otel' || e.route === 'codex-notify') && (e.text?.prefix === '\n\n' || e.text?.prefix === '\r\n\r\n'));
export function codexMcpOffer(codexHome: string, version: string | null, entries: ManifestEntry[], verified: readonly string[] = MCP_VERIFIED.codex): McpOffer {
  // code review S4: a recorded registration stays connected whatever the version, so Revoke and Preview removal stay reachable
  const file = realFile(codexHome, 'config.toml');
  if (entries.some((e) => e.route === 'codex-mcp' && e.target === file)) return { state: 'connected' };
  if (!version || !verified.includes(version)) return { state: 'unverified' };
  let layout: ReturnType<typeof codexMcpLayout>;
  try {
    const cur = file ? readFile(file) : null;
    if (!cur) return { state: 'absent' };
    layout = codexMcpLayout(cur.bytes.toString('utf8'));
  } catch { return { state: 'unknown' }; }
  if (layout === 'conflict') return { state: 'conflict' };
  return { state: layout === 'unsupported' || twoEolBlock(entries, file) ? 'layout' : 'absent' };
}

/** V1C-J-C2 (record L r2.1; security review 2): agy's offer for its one file <home>/.gemini/config/mcp_config.json. A recorded entry stays
 *  connected whatever the version (Revoke and removal reachable); an exact listed version only; never absent while unverified; a missing
 *  config folder, a non-object document or mcpServers is layout; an existing xaibo server is conflict; 0 bytes (agy's own empty file) is absent. */
export function agyMcpOffer(file: string, version: string | null, entries: ManifestEntry[], verified: readonly string[] = MCP_VERIFIED.agy): McpOffer {
  if (entries.some((e) => e.route === 'agy-mcp' && e.target === file)) return { state: 'connected' };
  if (!version || !verified.includes(version)) return { state: 'unverified' };
  let text: string | null;
  try {
    if (!lstatSync(path.dirname(file)).isDirectory()) return { state: 'layout' };
    const cur = readFile(file);
    text = cur ? cur.bytes.toString('utf8') : null;
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { state: 'layout' } : { state: 'unknown' }; }
  if (text === null || text === '') return { state: 'absent' };
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return { state: 'layout' }; }
  const servers = isObj(doc) ? doc['mcpServers'] : null;
  if (!isObj(doc) || (servers !== undefined && !isObj(servers))) return { state: 'layout' };
  return isObj(servers) && Object.hasOwn(servers, 'xaibo') ? { state: 'conflict' } : { state: 'absent' };
}

/** V1C-J-E2 (scope section 2): Claude's offer for the profile's settings.json. A recorded claude-mcp-plugin entry stays connected whatever the
 *  version (Revoke and removal reachable); a real profile while MCP_PLUGIN_REAL is false is refused before this (connect.ts mcpBase); a manual, out-of-range or
 *  undetected executable is not-verified; an unlisted version unverified. Foreign or leftover traces refuse at preview (previewMcpPlugin). */
export function claudeMcpOffer(file: string, catalog: Catalog | null, d: Detection | undefined, entries: ManifestEntry[], verified: readonly string[] = MCP_VERIFIED.claude): McpOffer {
  if (entries.some((e) => e.route === 'claude-mcp-plugin' && e.target === file)) return { state: 'connected' };
  if (!catalog || claudeConnectRoute(catalog, d, true) !== 'claude-plugin') return { state: 'not-verified' };
  return d?.state === 'detected' && d.version && verified.includes(d.version) ? { state: 'absent' } : { state: 'unverified' };
}

/** The S8 Claude env keys (user settings.json, D-B-08): logs and metrics over OTLP/HTTP JSON to the loopback receiver; no traces
 *  key (unverified), no content switch (never set by Xaibo). */
export function claudeOtelOps(port: number, token: string): Op[] {
  const env: Record<string, string> = {
    CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp', OTEL_METRICS_EXPORTER: 'otlp', OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`, OTEL_EXPORTER_OTLP_HEADERS: `x-xaibo-token=${token}`,
  };
  return Object.entries(env).map(([k, v]) => ({ op: 'set', pointer: `/env/${k}`, value: v }));
}
