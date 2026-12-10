// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 sections 1, 2, 11; EC-37): Xaibo MCP registration for one profile over the
// FR-32 engine (Connect wiring in connect.ts; codex, agy and claude routes). mcpPlan builds the codex-mcp plan for <CODEX_HOME>/config.toml, refusing a folder inside
// a repository (X6: the realpath and every ancestor, .git file or directory), a second entry, and a file where an otel or notify block
// sits behind two EOLs (R5). Previews use the registration placeholder. installMcp, under the caller's operation and service locks and
// only from main's confirmation, installs in two phases so the registered command can never read before consent persists: a grant
// with nothing readable, then the config (the entry names the grant), then the consented scope. A failure before the config holds the
// block revokes the grant; one after it reverts the entry (which revokes). registered() is advisory evidence (X3): the authority for
// data access stays the grant record the MCP reader re-reads on every call. sweepMcp revokes Connect-managed grants (every grant of an
// agent with a Connect MCP route: codex, agy, claude) that no codex-mcp entry names.
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { isProfileKey } from '../../shared/hook-protocol.ts';
import { isObj } from '../../shared/ipc.ts';
import { readGrants, type Scope } from '../../mcp/grants.ts';
import { twoEolBlock } from '../catalog/setup-plans.ts';
import { codexMcpEdit, REG_PLACEHOLDER } from '../config/toml-mcp.ts';
import { apply, ConfigError, MCP_ROUTES, plan, planText, readFile, readManifest, resolveTarget, revert, type Bounds, type ManifestEntry, type Plan } from '../config/transaction.ts';
import { createGrant, dropGrant, updateGrant } from '../mcp-grants.ts';
import { mcpPluginRegistered } from '../adapters/claude/setup.ts';

/** The agents whose MCP grants Connect manages (R9); every grant of these agents is Connect-managed (sweepMcp drops one no entry names). */
export const MCP_CONNECT_AGENTS: ReadonlySet<string> = new Set(['codex', 'agy', 'claude']); // V1C-J-E2: claude
/** V1C-J-C2 (security review 3): the one route per agent; the route is always derived from the profile's agent, never from a request. */
export const MCP_ROUTE = { codex: 'codex-mcp', agy: 'agy-mcp', claude: 'claude-mcp-plugin' } as const; // V1C-J-E2: the Claude MCP plugin route
export type McpAgent = keyof typeof MCP_ROUTE;
export const isMcpAgent = (a: string): a is McpAgent => Object.hasOwn(MCP_ROUTE, a);
export interface McpAccess { sessions: Scope | null; usage: string[]; control: boolean }
export interface McpOptions {
  dataDir: string; profileKey: string;
  /** codex: the profile's CODEX_HOME; agy: its <home>/.gemini/config folder; inside `bounds`. */
  dir: string; bounds: Bounds;
  /** V1C-J-C2: the profile's agent (default codex); picks the route and the grant's client agent. */
  agent?: Exclude<McpAgent, 'claude'>; // V1C-J-E2: Claude installs through its plugin route (connect.ts applyMcp), never here
  afterRename?: (file: string) => void;
  /** Test only: runs after the config holds the block, before the scope is written. */
  afterApply?: () => void;
}
const fail = (code: ConfigError['code']): never => { throw new ConfigError(code); };
export const mcpCommand = (dataDir: string) => path.join(dataDir, 'integrations', 'bin', 'xaibo-mcp');

/** X6: the folder's realpath or an ancestor holds .git (a file or a directory); an unreadable entry refuses too (fail closed). */
export function inRepository(dir: string): boolean {
  let cur = realpathSync.native(dir);
  for (;;) {
    try { lstatSync(path.join(cur, '.git')); return true; } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return true;
    }
    const up = path.dirname(cur);
    if (up === cur) return false;
    cur = up;
  }
}

export function mcpPlan(o: McpOptions, registration = REG_PLACEHOLDER): Plan {
  if (!isProfileKey(o.profileKey)) fail('ops');
  if (o.agent === 'agy') { // V1C-J-C2 (record L r2.1): agy's one file, exactly Xaibo's entry (the engine pins the op and the target shape)
    const target = resolveTarget(path.join(o.dir, 'mcp_config.json'), o.bounds);
    if (inRepository(path.dirname(target))) fail('repository');
    if (readManifest(o.dataDir).some((e) => e.target === target && e.route === 'agy-mcp')) fail('duplicate');
    return plan(target, 'agy-mcp', [{ op: 'set', pointer: '/mcpServers/xaibo', value: { command: mcpCommand(o.dataDir), args: ['--registration', registration] } }], o.bounds);
  }
  const target = resolveTarget(path.join(o.dir, 'config.toml'), o.bounds);
  if (inRepository(path.dirname(target))) fail('repository');
  const entries = readManifest(o.dataDir);
  if (entries.some((e) => e.target === target && e.route === 'codex-mcp')) fail('duplicate');
  if (twoEolBlock(entries, target)) fail('layout');
  return planText(target, 'codex-mcp', (text) => codexMcpEdit(text, { command: mcpCommand(o.dataDir), registration }), o.bounds);
}

const file = (p: Plan) => ({ target: p.target, preHash: p.preHash, dev: p.dev, ino: p.ino, mode: p.mode });
const identity = (p: Plan) => ({ route: p.route, owned: p.owned, ...file(p) });

/** `preview`: the exact plan the owner confirmed (EC-48), `access` the consented scope. The caller holds the locks and has deployed the
 *  MCP helpers. The returned entry names the grant; its credential never leaves the grant file. */
export function installMcp(o: McpOptions, preview: Plan, access: McpAccess): ManifestEntry {
  if (!isDeepStrictEqual(identity(mcpPlan(o)), identity(preview))) fail('changed');
  const agent = o.agent ?? 'codex';
  if (preview.route !== MCP_ROUTE[agent]) fail('changed'); // security review 3: the grant's agent is the route's
  const { id } = createGrant(o.dataDir, { client: { agent, profile: o.profileKey } });
  let entry: ManifestEntry;
  try {
    const real = mcpPlan(o, id);
    if (!isDeepStrictEqual(file(real), file(preview))) fail('changed'); // no edit between the two reads
    entry = apply(real, { dataDir: o.dataDir, bounds: o.bounds, registration: id, ...(o.afterRename ? { afterRename: o.afterRename } : {}) });
  } catch (e) {
    dropGrant(o.dataDir, id); // a pending entry left by a crash after the rename keeps no access; the sweep covers a failed write
    throw e;
  }
  try {
    o.afterApply?.();
    if (registered(entry, o.dataDir) !== 'yes') fail('changed');
    updateGrant(o.dataDir, id, 1, access);
  } catch (e) {
    try { revert(entry, { dataDir: o.dataDir, bounds: o.bounds }); } catch { dropGrant(o.dataDir, id); } // revert revokes first
    throw e;
  }
  return entry;
}

/** R2: whether config.toml still registers exactly this entry's command and grant ('unknown': unreadable). Advisory (X3).
 *  V1C-J-E2 (scope section 5, security review S7): claude-mcp-plugin reads the profile's plugin evidence and the cached .mcp.json files
 *  (setup.ts mcpPluginRegistered, confined first); `dataDir` names Xaibo's plugin dir. Callers check the profile is permitted first. */
export function registered(e: ManifestEntry, dataDir: string): 'yes' | 'drift' | 'unknown' {
  if (e.route === 'claude-mcp-plugin') {
    return e.profileKey && isProfileKey(e.profileKey) && e.registration ? mcpPluginRegistered(path.dirname(e.target), dataDir, e.profileKey, e.registration) : 'unknown';
  }
  if (e.route === 'agy-mcp') { // V1C-J-C2 (security review 8): JSON; missing -> drift; 0 bytes or invalid -> unknown
    let j: unknown;
    try {
      const cur = readFile(e.target);
      if (!cur) return 'drift';
      if (!cur.bytes.length) return 'unknown';
      j = JSON.parse(cur.bytes.toString('utf8'));
    } catch { return 'unknown'; }
    const servers = isObj(j) ? j['mcpServers'] : undefined;
    const v = isObj(servers) && Object.hasOwn(servers, 'xaibo') ? servers['xaibo'] : undefined;
    const owned = e.owned[0]?.value as { args?: unknown } | undefined;
    return e.owned.length === 1 && isDeepStrictEqual(v, owned) && isDeepStrictEqual(owned?.args, ['--registration', e.registration]) ? 'yes' : 'drift';
  }
  if (e.route !== 'codex-mcp') return 'unknown';
  let d: unknown;
  try {
    const cur = readFile(e.target);
    if (!cur) return 'drift';
    d = structuredClone(parseToml(cur.bytes.toString('utf8')));
  } catch { return 'unknown'; }
  const v = isObj(d) && isObj(d['mcp_servers']) ? d['mcp_servers']['xaibo'] : undefined;
  const owned = e.owned[0]?.value as { args?: unknown } | undefined;
  return e.owned.length === 1 && isDeepStrictEqual(v, owned) && isDeepStrictEqual(owned?.args, ['--registration', e.registration]) ? 'yes' : 'drift';
}

/** The number of grants revoked, or null when the manifest or the grant file cannot be read (nothing revoked). The caller holds the
 *  operation lock. */
export function sweepMcp(dataDir: string): number | null {
  let keep: Set<string>;
  try { keep = new Set(readManifest(dataDir).flatMap((e) => (MCP_ROUTES.has(e.route) && e.registration ? [e.registration] : []))); } catch { return null; }
  const regs = readGrants(dataDir);
  if (!regs) return null;
  let n = 0;
  for (const g of regs) if (MCP_CONNECT_AGENTS.has(g.client.agent) && !keep.has(g.id) && dropGrant(dataDir, g.id)) n++;
  return n;
}
