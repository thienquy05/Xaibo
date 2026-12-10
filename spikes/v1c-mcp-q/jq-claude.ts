// V1C J-Q Claude (record M r2.1 section 5 and section 2; record J section 2; D-C-12): the collector behind
//   bash spikes/v1c-mcp-q/run.sh jq claude
// The production qualification of Xaibo's claude-mcp-plugin route (xaibo-mcp@xaibo-mcp) on the signed-in disposable claude-a, plus the
// P6-T12 item 2 (a) evidence as its own row group. Commands (one per call, run.sh drives the order; [sbx] = run.sh starts this node process
// under deny.sb, claude-a's in-profile real-root deny rules without network rules, so the engine and the CLI it spawns are confined):
//   init <claude> | version pre|post | snap-guard|guard-compare <label> | profiles        journal, synthetic data dir, S0 inventory; deny.sb + a.sb
//   [sbx] install (Q-I) | argv prompt|prompt-allow | call <capture> -- argv | watch p1|p2 <s> | prompt p1|p2 <exit> | blocked   (Q-L, Q-P, Q-Ls)
//   [sbx] remove (Q-R) | [sbx] cases (Q-F, Q-X) | audit (Q-A, H1) | agroup ((a): controls, verbs, no-relocation, report channel)
//   done | stop (every journaled helper and verb group ended, verified) | [sbx] cleanup | finish | recover | active | reduce
// The thing under test is src's route as Connect runs it (connect.ts applyMcp / removeMcpPlugin): createGrant (empty) -> external lock ->
// previewMcpPlugin -> installMcpPlugin -> updateGrant(scope); removal revokes first, then uninstallMcpPlugin. The spike's own verified list
// (discover-criteria PINNED.claude), never MCP_VERIFIED. D-C-12: Claude's CLI writes settings.json, .claude.json, its registries, cache and
// backups and leaves residue; nothing of Claude's is ever restored: it is classified (the engine's registry evidence, cli-writes). Only the
// spike's own seeds (Q-F, Q-X) are put back, on every exit path. Credential-named files are never copied, overwritten or deleted. Raw stays
// in the git-ignored .cache (raw/jq/discover/claude); reduce writes numberless rows. Spike code: never imported by src/.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, fchmodSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { installMcpPlugin, mcpPluginEvidence, mcpPluginRegistered, MCP_MARKETPLACE, MCP_PLUGIN_REF, previewMcpPlugin, uninstallMcpPlugin, type McpPluginRemoval, type McpStep,
  type PluginOptions } from '../../src/service/adapters/claude/setup.ts';
import { fileId } from '../../src/service/catalog/detect.ts';
import { claudeMcpOffer } from '../../src/service/catalog/setup-plans.ts';
import { loadCatalog } from '../../src/service/catalog/validate.ts';
import { acquireLock, heldByUs } from '../../src/service/config/lock.ts';
import { ConfigError, MCP_PLUGIN_FILES, readManifest, within, type ManifestEntry } from '../../src/service/config/transaction.ts';
import { mcpCommand } from '../../src/service/integrations/mcp.ts';
import { createGrant, dropGrant, updateGrant } from '../../src/service/mcp-grants.ts';
import { readGrants } from '../../src/mcp/grants.ts';
import { readRootEnv } from '../shared/guard.ts';
import { resolveReal, withAuditNet } from '../shared/in-profile.ts';
import { BlockError, absPath, activePart, ctx, die, diffInv, endOwned, gated, groupGone, inventory, release, removeKeeping, signalGroup, mk, noLinks, put, readJson, type Ctx, type Inv } from './block.ts';
import { DCRED, PROFILE, argvFor, callD, dactive, dataOf, dinit, djournal, done, dp, guardCompare, lBlocked, lPrompt, loadSnap, profile, promptOf, scanD, scopeOf,
  snapD, snapGuard, step, version, watch, type DJournal } from './discover.ts';
import { PINNED } from './discover-criteria.ts';
import { auditAgent, jqCtx, rekey } from './jq.ts';
import { A_GUARD, A_TAG, CTL_TAG, evaluateCQ, type ACapture, type NrSide, type CQCaptures, type CRow, type Cases, type Ctl, type Install, type Refusal, type Removal, type Verb } from './jq-claude-criteria.ts';

const REPO = join(import.meta.dirname, '..', '..');
const EVIDENCE = join(import.meta.dirname, 'evidence', 'v1c-mcp-q-jq-claude.json');
const AUDIT = join(REPO, 'spikes', 's10', 'audit.sb');
const A = 'claude', T = 'mcp-json'; // discover's agent and its trial name (captures mcp-json-p1/-p2, the allowance budget)
export const CLAUDE_VERSION = PINNED.claude; // the spike's explicit verified list, never MCP_VERIFIED
export const PROMPTS = 2; // record M J-Q budget: at most 3; p1 (no allowance) and p2 (the disposable --allowedTools) only
const UNINSTALL = ['plugin', 'uninstall', MCP_PLUGIN_REF, '-s', 'user'], MREMOVE = ['plugin', 'marketplace', 'remove', MCP_MARKETPLACE]; // the engine's removal argv
const SWITCHES = { DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const uniq = (xs: string[]) => [...new Set(xs)].sort();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const codeOf = (e: unknown) => (e instanceof ConfigError ? e.code : e instanceof BlockError ? 'spike' : e instanceof Error && e.message === 'grant' ? 'grant' : 'failed');

interface Seed { file: string; base: 'profiles' | 'raw'; pre: string | null; preHash: string | null; seeded: string; restored: boolean; tmp: string }
export interface CJournal extends DJournal {
  claude?: string; cliPath?: string; entry?: ManifestEntry; entry2?: ManifestEntry; seeds: Seed[]; seedConflict?: boolean;
  kc?: string; kcRemoved?: boolean; nr?: string; plants?: { f: string; h: string }[];
}
export const cj = (k: Ctx) => { const j = djournal(k, A) as CJournal; j.seeds ??= []; return j; };
const rec = (k: Ctx, f: string, v: unknown) => put(dp(k, A, f), JSON.stringify(v));
const cliHomeOf = (k: Ctx) => join(dataOf(k, A), 'integrations', 'cli-home');
const pluginDir = (o: PluginOptions) => join(o.dataDir, 'integrations', 'claude-mcp-plugin', o.profileKey); // the engine's mcpDir

/** The route's options for claude-a as Connect builds them (connect.ts mcpPluginOpts): the config dir's realpath, bounds = that dir with the
 *  real agent roots denied, the executable recorded at init with its current identity (the detection), the login PATH recorded at init. */
export function optsOf(k: Ctx, j: CJournal): PluginOptions {
  const cfg = join(profile(k, A, 'a').home, '.claude');
  noLinks(k.profilesBase, join(cfg, 'settings.json'));
  if (!existsSync(cfg) || !lstatSync(cfg).isDirectory()) die('claude-a has no .claude folder: refused', 3);
  const dir = realpathSync.native(cfg), exe = j.claude ?? die('no claude executable recorded (init)', 4);
  return { dataDir: dataOf(k, A), profileKey: PROFILE(A), configDir: dir, claude: exe, bounds: { root: dir, denied: ['.claude', '.codex', '.gemini'].map((d) => join(homedir(), d)) },
    path: j.cliPath ?? '', expect: fileId(lstatSync(exe)) };
}
const version0 = (k: Ctx) => { const v = readJson<{ version: string }>(dp(k, A, 'version-a-pre.json'))?.version; return v === CLAUDE_VERSION ? v : die('the claude version is not the one under test: stop', 3); };
/** The offer with the spike's own verified list (claude-a is disposable: connect.ts mcpBase's real-profile refusal does not apply). */
const offerNow = (o: PluginOptions, v: string) => claudeMcpOffer(join(o.configDir, 'settings.json'), loadCatalog(),
  { agent: 'claude', state: 'detected', path: o.claude, version: v, id: fileId(lstatSync(o.claude)), manual: false }, readManifest(o.dataDir), [CLAUDE_VERSION]).state;

// ---- Xaibo's own writes: every fs write call this process makes while the route runs (the CLI is a child: never counted) ----------
const FS = createRequire(import.meta.url)('node:fs') as Record<string, unknown>;
const WRITERS = ['writeFileSync', 'appendFileSync', 'renameSync', 'unlinkSync', 'rmSync', 'rmdirSync', 'mkdirSync', 'copyFileSync', 'cpSync', 'chmodSync', 'lchmodSync',
  'symlinkSync', 'linkSync', 'truncateSync', 'utimesSync', 'openSync'];
const DEST = new Set(['copyFileSync', 'cpSync', 'symlinkSync', 'linkSync']);
const writeFlag = (f: unknown) => (typeof f === 'number' ? (f & (constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND)) !== 0
  : typeof f === 'string' && /[wa+]/.test(f));
/** Runs fn with node:fs's write functions recorded (live ESM bindings updated through syncBuiltinESMExports), restored after. */
export async function watchWrites<T>(fn: () => Promise<T> | T): Promise<{ value?: T; error?: unknown; paths: string[] }> {
  const paths: string[] = [], saved: [string, unknown][] = [];
  for (const n of WRITERS) {
    const orig = FS[n] as (...a: unknown[]) => unknown;
    saved.push([n, orig]);
    FS[n] = function (this: unknown, ...a: unknown[]) {
      if (n !== 'openSync' || writeFlag(a[1])) for (const p of n === 'renameSync' ? [a[0], a[1]] : DEST.has(n) ? [a[1]] : [a[0]]) if (typeof p === 'string') paths.push(resolve(p));
      return orig.apply(this, a);
    };
  }
  syncBuiltinESMExports();
  try { return { value: await fn(), paths }; } catch (error) { return { error, paths }; } finally {
    for (const [n, f] of saved) FS[n] = f;
    syncBuiltinESMExports();
  }
}
/** Where Xaibo wrote outside its data dir: profile (claude-a: Claude's files) | project | other. */
function outside(k: Ctx, paths: string[]): string[] {
  const data = resolveReal(dataOf(k, A)), home = resolveReal(profile(k, A, 'a').home), proj = resolveReal(k.project);
  return uniq(paths.map(resolveReal).filter((p) => !within(p, data)).map((p) => (within(p, home) ? 'profile' : within(p, proj) ? 'project' : 'other')));
}
const present = (data: string, id: string) => (readGrants(data) ?? [{ id }]).some((g) => g.id === id); // unreadable: present (fail closed)
/** afterStep as an observer only (no write): the steps that ran, the external lock still ours, the grant gone at each step. */
function observe(o: PluginOptions, grant: string | null) {
  const s = { steps: [] as string[], lock: true, revoked: true };
  const opts: PluginOptions = { ...o, afterStep: (x: McpStep) => { s.steps.push(x); if (!heldByUs(o.dataDir)) s.lock = false; if (grant && present(o.dataDir, grant)) s.revoked = false; } };
  return { s, opts };
}

/** The owned dir holds exactly the three files, each 0600 with its recorded hash. */
function dirOurs(dir: string, files: Record<string, string> | undefined): boolean {
  if (!files || !existsSync(dir)) return false;
  const inv = inventory(dir), list = Object.entries(inv).filter(([, e]) => e.t !== 'd');
  return isDeepStrictEqual(list.map(([r]) => r).sort(), [...MCP_PLUGIN_FILES].sort()) && list.every(([r, e]) => e.t === 'f' && (e.mode & 0o777) === 0o600 && e.h === files[r]);
}

/** Connect's install (applyMcp, claude): preview, then under the external lock an empty grant, installMcpPlugin, the consented scope. */
async function routeInstall(k: Ctx, j: CJournal, o: PluginOptions, slot: 'entry' | 'entry2'): Promise<Install> {
  const v = version0(k), offer = offerNow(o, v);
  const base: Install = { sole: true, offer, applied: false, error: null, registered: 'unknown', evidence: 'unknown', dirOurs: false, grantScoped: false, soleGrant: false, lock: false, steps: [], xaibo: [] };
  if (offer !== 'absent') return base;
  step(k, j, slot + '-intent');
  const { s, opts } = observe(o, null);
  let id: string | null = null;
  const w = await watchWrites(async () => {
    const pp = previewMcpPlugin(o); // the confirmation's preview; the lock is checked free like buildMcp
    const lock = acquireLock(o.dataDir, 'external');
    try {
      id = createGrant(o.dataDir, { client: { agent: A, profile: o.profileKey } }).id;
      try {
        const e = await installMcpPlugin(opts, pp, id);
        updateGrant(o.dataDir, id, 1, scopeOf('A'));
        return e;
      } catch (err) { dropGrant(o.dataDir, id); throw err; }
    } finally { lock.release(); }
  });
  const e = w.value;
  if (e) { j[slot] = e; if (slot === 'entry') j.ids[T] = e.registration!; }
  step(k, j, slot + (e ? '-installed' : '-failed'));
  const grants = readGrants(o.dataDir) ?? [], g = grants.find((x) => x.id === id);
  let evidence = 'unreadable';
  try { evidence = mcpPluginEvidence(o.configDir, o.dataDir, o.profileKey); } catch { /* recorded */ }
  return { ...base, applied: !!e && e.state === 'applied' && e.route === 'claude-mcp-plugin', error: w.error === undefined ? null : codeOf(w.error),
    registered: e ? mcpPluginRegistered(o.configDir, o.dataDir, o.profileKey, e.registration!) : 'unknown', evidence, dirOurs: dirOurs(pluginDir(o), e?.files),
    grantScoped: !!g && g.client.agent === A && g.client.profile === o.profileKey && isDeepStrictEqual({ sessions: g.sessions, usage: g.usage, control: g.control }, scopeOf('A')),
    soleGrant: grants.length === 1 && !!g, lock: s.lock && s.steps.length > 0, steps: s.steps, xaibo: outside(k, w.paths) };
}
/** Connect's removal (revertAll -> removeMcpPlugin): under the external lock, the grant revoked first (a revocation that does not persist
 *  runs nothing), then uninstallMcpPlugin with the current executable. */
async function routeRemove(k: Ctx, j: CJournal, o: PluginOptions, e: ManifestEntry, label: string): Promise<{ r: McpPluginRemoval | null; cap: Removal }> {
  step(k, j, label + '-intent');
  const { s, opts } = observe(o, e.registration!);
  let first = false;
  const w = await watchWrites(async () => {
    const lock = acquireLock(o.dataDir, 'external');
    try {
      if (!dropGrant(o.dataDir, e.registration!)) throw new Error('grant');
      first = !present(o.dataDir, e.registration!);
      return await uninstallMcpPlugin(opts);
    } finally { lock.release(); }
  });
  step(k, j, label + '-done');
  const r = w.value ?? null;
  return { r, cap: { revokedFirst: first && s.revoked, result: r ? r.result : 'error:' + codeOf(w.error), conflicts: r?.conflicts.map((c) => c.pointer) ?? [], kept: r?.kept.length ?? 0,
    residue: r?.residue ?? [], changes: r?.changes ?? [], evidence: r?.evidence ?? null, recordGone: !readManifest(o.dataDir).some((x) => x.id === e.id),
    dirGone: !existsSync(pluginDir(o)), grantGone: !present(o.dataDir, e.registration!), lock: s.steps.length === 0 || s.lock, steps: s.steps, xaibo: outside(k, w.paths) } };
}

// ---- init, profiles -----------------------------------------------------------------------------------------------------------
export async function cinit(c: Ctx, claude: string, PATH: string) {
  const k = jqCtx(c);
  if (activePart(c) || dactive(c) || dactive(k)) die('an earlier run did not finish: run  bash spikes/v1c-mcp-q/run.sh recover  first', 4);
  if (existsSync(dp(k, A))) die('an earlier jq claude raw dir exists: review it, then delete .cache/spike-results/v1c-mcp-q/raw/jq', 3);
  if (!isAbsolute(claude) || !statSync(claude).isFile()) die('claude must be an absolute path to a file', 2);
  noLinks(k.profilesBase, join(k.profiles, 'claude-nr', 'x'));
  if (existsSync(join(k.profiles, 'claude-nr'))) die('a claude-nr folder exists from an earlier run: review it, then delete it', 3);
  await dinit(k, A);
  await rekey(k, A);
  const j = cj(k);
  j.claude = realpathSync.native(claude);
  j.cliPath = absPath(PATH);
  snapD(k, A, 'a', 'c-s0'); // complete inventory, no backup: nothing of Claude's is restored (D-C-12)
  step(k, j, 'c-init');
}
const UNSAFE = /["\\\x00-\x1f\x7f]/;
/** P6-T12 item 2 (a) (record M section 2 [N2] [P1]): Keychain access (the Security/securityd mach services, reads under ~/Library/Keychains)
 *  and reads of every credential file the guard recognizes (and any .credentials.json) are denied, reported and the reader killed; the
 *  sandbox is inherited by every descendant. Appended after the real-root deny rules (the later rule wins), before audit.sb's network rules. */
export function aRules(keychainDir: string, creds: string[], tag: string): string {
  const q = (s: string) => { if (UNSAFE.test(s) || !isAbsolute(s)) throw new Error('a path cannot be quoted safely'); return '"' + s + '"'; };
  // a deny is always reported (sandbox-exec refuses (with report) on deny: measured); the message tags the rule
  if (!/^[a-z0-9-]+$/.test(tag)) throw new Error('a tag cannot be quoted safely');
  const mod = '(with send-signal SIGKILL) (with message "' + tag + '")';
  return [
    '(deny file-read* ' + mod + ' (subpath ' + q(keychainDir) + ')' + creds.map((p) => ' (literal ' + q(p) + ')').join('') + ' (regex #"/\\.credentials\\.json$"))',
    '(deny mach-lookup ' + mod + ' (global-name "com.apple.SecurityServer") (global-name "com.apple.secd") (global-name "com.apple.securityd")'
      + ' (global-name-prefix "com.apple.securityd.") (global-name-prefix "com.apple.security.agent") (global-name "com.apple.security.KeychainStasher")'
      + ' (global-name "com.apple.security.sfkeychainserver") (global-name "com.apple.security.kcsharing"))',
    // Codex review 1: the accounting channel: every process creation under the profile is reported with the same tag (allow (with report)
    // compiles and logs "allow process-fork" / "allow process-exec*": measured on macOS 27.2), so a descendant can never go unseen
    '(allow process-fork (with report) (with message "' + tag + '"))',
    '(allow process-exec* (with report) (with message "' + tag + '"))',
  ].join('\n') + '\n';
}
/** The guard's credential files (guard.ts takeSnapshot: real roots and their env overrides) plus claude-a's own; both path forms. */
export function credPaths(home: string, env: Partial<Record<'CLAUDE_CONFIG_DIR' | 'CODEX_HOME' | 'GEMINI_CLI_HOME', string[]>>, profileConfig: string): string[] {
  const claude = [join(home, '.claude'), ...(env.CLAUDE_CONFIG_DIR ?? []), profileConfig].map((r) => join(r, '.credentials.json'));
  const codex = [join(home, '.codex'), ...(env.CODEX_HOME ?? [])].map((r) => join(r, 'auth.json'));
  const gemini = [join(home, '.gemini'), ...(env.GEMINI_CLI_HOME ?? []).map((g) => join(g, '.gemini'))]
    .flatMap((r) => ['oauth_creds.json', 'antigravity-cli/antigravity-oauth-token', 'gemini-credentials.json'].map((f) => join(r, f)));
  return uniq([...claude, ...codex, ...gemini].flatMap((p) => [resolve(p), resolveReal(p)]));
}
/** deny.sb: claude-a's in-profile deny rules without network rules (the engine runs, the CLI writes claude-a); a.sb: deny + aRules +
 *  audit.sb's network rules (kill on any non-loopback or DNS attempt), ONE profile: Seatbelt does not nest. */
export function profiles(c: Ctx, env: Partial<Record<'CLAUDE_CONFIG_DIR' | 'CODEX_HOME' | 'GEMINI_CLI_HOME', string[]>> = readRootEnv(), home = homedir()) {
  const k = jqCtx(c), p = profile(k, A, 'a');
  cj(k);
  const f = noLinks(k.profilesBase, join(p.dir, 'sandbox.sb'));
  if (!existsSync(f) || !lstatSync(f).isFile() || lstatSync(f).size > 1 << 20) die('no in-profile sandbox profile for claude-a', 4);
  const deny = readFileSync(f, 'utf8').split('\n').filter((l) => !/^\((deny|allow) network-outbound /.test(l)).join('\n').trimEnd() + '\n';
  const keychainDir = resolveReal(join(home, 'Library', 'Keychains')), creds = credPaths(home, env, join(p.home, '.claude'));
  put(dp(k, A, 'deny.sb'), deny);
  // Codex second fix-check 1: the verbs and the positive controls each under their own profile, same rules, distinct per-run tags
  const run = randomBytes(6).toString('hex'), tags = { a: A_TAG + run, ctl: CTL_TAG + run }, audit = readFileSync(AUDIT, 'utf8');
  put(dp(k, A, 'a.sb'), withAuditNet(deny + aRules(keychainDir, creds, tags.a), audit));
  put(dp(k, A, 'ctl.sb'), withAuditNet(deny + aRules(keychainDir, creds, tags.ctl), audit));
  rec(k, 'a-meta.json', { keychainDir, credPaths: creds, tags });
}

// ---- Q-I, Q-R, Q-F, Q-X (run.sh runs these under deny.sb) ------------------------------------------------------------------------
/** Q-I's sole-source check (also t11.ts's, before its b0): discover's scan finds no xaibo entry, plugin or marketplace claude-a reads
 *  except the CLI's stale plugin cache (no load source), and the engine's evidence shows no xaibo-mcp trace. */
export function soleOf(k: Ctx, j: CJournal): { sole: boolean; ev: string } {
  const o = optsOf(k, j), s = scanD(k, A, 'a', null);
  let ev = 'unreadable';
  try { ev = mcpPluginEvidence(o.configDir, o.dataDir, o.profileKey); } catch { /* not sole */ }
  return { sole: s.unreadable === 0 && s.markers === 0 && ev === 'disconnected-externally' && s.hits.every((h) => /^\.claude\/plugins\/cache\//.test(h.rel) && h.tree === 'home'), ev };
}
/** Q-I: discover's sole-source scan (any other xaibo entry, plugin or marketplace anywhere claude reads; the CLI's stale plugin cache is
 *  no load source) and no xaibo-mcp trace, then the production install through Xaibo's route. */
export async function install(c: Ctx) {
  const k = jqCtx(c), j = cj(k);
  if (j.entry) die('already installed', 4);
  const o = optsOf(k, j), { sole, ev } = soleOf(k, j);
  if (!sole) { rec(k, 'install.json', { sole: false, offer: 'unknown', applied: false, error: null, registered: 'unknown', evidence: ev, dirOurs: false, grantScoped: false, soleGrant: false, lock: false, steps: [], xaibo: [] } satisfies Install); die('a competing xaibo registration, plugin or marketplace exists in claude-a: refused', 6); }
  const i = await routeInstall(k, j, o, 'entry');
  rec(k, 'install.json', i);
  if (i.offer !== 'absent') die('the MCP offer is ' + i.offer + ': refused', 6);
  if (!i.applied || i.registered !== 'yes') die('the route did not install (' + (i.error ?? i.registered) + '): stop', 5);
}
/** Q-R: the production removal (revoke first) after the prompts; the engine's classification stands, nothing of Claude's is restored. */
export async function remove(c: Ctx) {
  const k = jqCtx(c), j = cj(k), e = j.entry ?? die('nothing installed', 4);
  rec(k, 'removal.json', (await routeRemove(k, j, optsOf(k, j), e, 'remove')).cap);
}

/** Codex review 4: atomic replacement: a fresh temp file in the same folder (O_CREAT|O_EXCL|O_NOFOLLOW, the target's mode, synced), then a
 *  rename over the target (rename replaces the entry, never follows a link): the target holds its old or its new bytes, never a mix. hook:
 *  test only, runs between the temp write and the rename (a throw there is a kill). */
function replaceAtomic(b: string, file: string, tmp: string, bytes: Buffer, mode: number, hook?: (stage: 'temp-written') => void) {
  noLinks(b, dirname(file));
  rmSync(tmp, { force: true }); // the spike's own leftover of an interrupted step (a link there is removed, never followed)
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { fchmodSync(fd, mode & 0o777); writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  hook?.('temp-written');
  renameSync(tmp, file);
}
const hashOf = (f: string) => (!existsSync(f) ? null : lstatSync(f).isFile() ? sha(readFileSync(f)) : 'not-a-file');
/** The spike's own write into a file (claude-a's or Xaibo's plugin dir): pre-bytes and both hashes journaled before anything is written
 *  (non-credential only), the seeded bytes put in place atomically, never through a link. */
export function seed(k: Ctx, j: CJournal, file: string, base: Seed['base'], next: (cur: Buffer | null) => Buffer, hook?: (stage: 'temp-written') => void): Seed {
  const b = base === 'raw' ? k.rawBase : k.profilesBase;
  if (DCRED.test(relative(b, file))) die('a credential-named file is never seeded', 3);
  noLinks(b, file);
  if (!existsSync(dirname(file))) die('the seed folder is missing: case not run', 6);
  const cur = existsSync(file) ? (lstatSync(file).isFile() && lstatSync(file).size <= 1 << 20 ? readFileSync(file) : die('the seed target is not a regular file: case not run', 6)) : null;
  const i = j.seeds.length, s: Seed = { file, base, pre: cur ? 'seed-' + i : null, preHash: cur ? sha(cur) : null, seeded: '', restored: false,
    tmp: join(dirname(file), '.xaibo-v1cq-seed-' + i + '.tmp') };
  if (cur) put(dp(k, A, s.pre!), cur);
  const bytes = next(cur);
  s.seeded = sha(bytes);
  j.seeds.push(s);
  step(k, j, 'seed-intent-' + i);
  replaceAtomic(b, file, s.tmp, bytes, cur ? lstatSync(file).mode : 0o600, hook);
  step(k, j, 'seed-written-' + i);
  return s;
}
/** Puts a seed back. The target can only hold its pre-state (the seed or an earlier restore never reached the rename, or the restore
 *  completed): resolved, leftover temp removed; or exactly the seeded bytes: replaced atomically by the pre-bytes (or removed when the file
 *  did not exist). Anything else was written by someone else: unresolved, never overwritten. */
export function restoreSeed(k: Ctx, s: Seed, hook?: (stage: 'temp-written') => void): boolean {
  if (s.restored) return true;
  const b = s.base === 'raw' ? k.rawBase : k.profilesBase, f = noLinks(b, s.file), now = hashOf(f);
  noLinks(b, s.tmp);
  if (now === s.preHash) { rmSync(s.tmp, { force: true }); s.restored = true; return true; }
  if (now !== s.seeded) return false;
  if (s.pre === null) unlinkSync(f);
  else replaceAtomic(b, f, s.tmp, readFileSync(dp(k, A, s.pre)), lstatSync(f).mode, hook);
  s.restored = true;
  return true;
}
/** Every seed not yet put back (a run cut short): restored while unchanged (an emergency when the run had not finished), else a conflict. */
function restoreSeeds(k: Ctx, j: CJournal) {
  for (const s of j.seeds) if (!s.restored) { if (restoreSeed(k, s)) { if (!j.finished) j.emergency = true; } else j.seedConflict = true; }
  step(k, j, 'seeds-checked');
  return j.seeds.every((s) => s.restored);
}
const jsonSeed = (f: (d: Record<string, unknown>) => void) => (cur: Buffer | null) => {
  let d: unknown = {};
  if (cur && cur.length) { try { d = JSON.parse(cur.toString('utf8')); } catch { die('the seed target is not JSON: case not run', 6); } }
  if (typeof d !== 'object' || d === null || Array.isArray(d)) die('the seed target is not a JSON object: case not run', 6);
  f(d as Record<string, unknown>);
  return Buffer.from(JSON.stringify(d, null, 2) + '\n');
};
const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** The CLI's write footprint in claude-a (confine's set): settings.json, .claude.json, plugins/, backups/; hashes only. */
function footprint(cfg: string): Inv {
  const out: Inv = {};
  for (const f of ['settings.json', '.claude.json']) if (existsSync(join(cfg, f))) out[f] = inventory(cfg, () => false)[f]!;
  for (const d of ['plugins', 'backups']) for (const [r, e] of Object.entries(inventory(join(cfg, d)))) out[d + '/' + r] = e;
  return out;
}
/** One refused case: seed, attempt, footprint unchanged by the attempt, seed restored. */
async function refused(k: Ctx, j: CJournal, o: PluginOptions, file: string, base: Seed['base'], next: (cur: Buffer | null) => Buffer, attempt: () => Promise<Omit<Refusal, 'untouched' | 'restored'>>): Promise<Refusal | null> {
  let s: Seed;
  try { s = seed(k, j, file, base, next); } catch (e) { if (e instanceof BlockError && e.code === 6) return null; throw e; }
  const before = footprint(o.configDir), r = await attempt(), untouched = isDeepStrictEqual(before, footprint(o.configDir));
  const restored = restoreSeed(k, s);
  if (!restored) j.seedConflict = true;
  step(k, j, 'seed-restored-' + j.seeds.indexOf(s));
  return { ...r, untouched, restored };
}
/** Q-F and Q-X. From the clean state after Q-R: a foreign xaibo-mcp marketplace refuses the preview (no CLI). Then a second install through
 *  the route and three seeded removal attempts, each refused with a conflict before any CLI step: a foreign plugin on our marketplace, a
 *  changed owned file in Xaibo's plugin dir, the enabled value set to false. Then the clean removal. */
export async function cases(c: Ctx) {
  const k = jqCtx(c), j = cj(k), o = optsOf(k, j), cfg = o.configDir;
  const out: Cases = { foreignMarketplace: null, install: null, foreignPlugin: null, changedFile: null, changedEnabled: null, final: null };
  const save = () => rec(k, 'cases.json', out);
  out.foreignMarketplace = await refused(k, j, o, join(cfg, 'plugins', 'known_marketplaces.json'), 'profiles', jsonSeed((d) => {
    d[MCP_MARKETPLACE] = { source: { source: 'directory', path: '/tmp/xaibo-fixture/foreign-market' }, installLocation: '/tmp/xaibo-fixture/foreign-market', lastUpdated: '2026-01-01T00:00:00.000Z' };
  }), async () => {
    const w = await watchWrites(() => previewMcpPlugin(o));
    return { refused: w.error === undefined ? null : codeOf(w.error), conflicts: [], revoked: true, steps: [], xaibo: outside(k, w.paths) };
  });
  save();
  if (readManifest(o.dataDir).some((e) => e.route === 'claude-mcp-plugin')) { save(); die('a route entry is still recorded: cases not run', 6); }
  out.install = await routeInstall(k, j, o, 'entry2');
  save();
  const e = j.entry2;
  if (!e || !out.install.applied) die('the second install failed: the removal cases are not run', 6);
  const attempt = async () => { const { r, cap } = await routeRemove(k, j, o, e, 'case');
    return { refused: r?.result === 'unchanged' && r.conflicts.length ? 'conflict' : cap.result, conflicts: cap.conflicts, revoked: cap.revokedFirst, steps: cap.steps, xaibo: cap.xaibo }; };
  out.foreignPlugin = await refused(k, j, o, join(cfg, 'settings.json'), 'profiles', jsonSeed((d) => { d.enabledPlugins = { ...(obj(d.enabledPlugins) ? d.enabledPlugins : {}), ['other@' + MCP_MARKETPLACE]: true }; }), attempt);
  save();
  out.changedFile = await refused(k, j, o, join(pluginDir(o), 'xaibo-mcp', '.mcp.json'), 'raw', (cur) => Buffer.concat([cur ?? Buffer.alloc(0), Buffer.from('\n')]), attempt);
  save();
  out.changedEnabled = await refused(k, j, o, join(cfg, 'settings.json'), 'profiles', jsonSeed((d) => { d.enabledPlugins = { ...(obj(d.enabledPlugins) ? d.enabledPlugins : {}), [MCP_PLUGIN_REF]: false }; }), attempt);
  save();
  out.final = (await routeRemove(k, j, o, e, 'final')).cap;
  save();
}

// ---- (a): plugin verbs under the combined profile, positive controls, no-relocation, the report channel ---------------------------
interface Ran { code: number | null; signal: string | null; out: Buffer; pids: number[] }
/** One command under the profile (sb null: directly, e.g. already confined), behind block.ts's launch gate (journaled before it can run;
 *  an unidentified or unjournaled launch never runs), in its own process group; every process of its tree seen by a 25 ms ps poll
 *  (attribution only); 120 s deadline (the group killed only while its leader is identifiably ours); after the exit the group must be gone.
 *  ident: test seam for the start-time probe. */
export async function runIn(sb: string | null, argv: string[], env: Record<string, string>, cwd: string, pidsFile: string, ms = 120_000,
  ident?: (pid: number) => string | null): Promise<Ran> {
  const { child, lstart } = await gated(sb ? ['/usr/bin/sandbox-exec', '-f', sb, ...argv] : argv, { env, cwd, stdin: 'ignore', journal: pidsFile, ...(ident ? { ident } : {}) });
  const pid = child.pid!, exited = new Promise<[number | null, string | null]>((r) => child.on('exit', (x, s) => r([x, s])));
  const tree = new Set([pid]);
  const poll = () => {
    const rows = (spawnSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).stdout ?? '').split('\n').map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 3);
    for (let added = true; added;) { added = false; for (const [p, pp, g] of rows) if (!tree.has(p!) && (tree.has(pp!) || g === pid)) { tree.add(p!); added = true; } }
  };
  const timer = setInterval(poll, 25), chunks: Buffer[] = [];
  let size = 0;
  child.stdout!.on('data', (d: Buffer) => { size += d.length; if (size <= 1 << 20) chunks.push(d); });
  // the deadline: a SIGKILL only while the leader is identifiably ours (third fix-check 1); whether or not one was sent (fourth fix-check 2:
  // the probe may be unavailable), a bounded wait for the exit and the group's absence follows, then the run stops with the record kept
  let dead: NodeJS.Timeout | undefined;
  const deadline = new Promise<null>((r) => { dead = setTimeout(() => { signalGroup(pid, lstart, 'SIGKILL', ident); r(null); }, ms); });
  const res = await Promise.race([exited, deadline]);
  if (res === null) {
    await Promise.race([exited, sleep(3000)]);
    clearInterval(timer);
    release(child); // fifth fix-check: abandoned, never waited for: the collector process can exit; the journal keeps the launch
    if (!await groupGone(pid, 2000)) die('a launch passed its deadline and its group is still present (never signalled by number; record kept): stop', 1);
    die('a launch passed its deadline: stopped (record kept)', 5);
  }
  const [code, signal] = res;
  // the exit, then the pipe: a descendant that left the group could hold stdout open, so it is cut 2 s after the exit
  await new Promise<void>((r) => { if (child.stdout!.closed) r(); else { const t = setTimeout(() => { child.stdout!.destroy(); r(); }, 2000); child.stdout!.on('close', () => { clearTimeout(t); r(); }); } });
  clearInterval(timer);
  clearTimeout(dead);
  poll();
  // third fix-check 1: the leader has exited, so its group id is never signalled by number; members left behind are waited for and a group
  // still present at the deadline stops the run (fail closed; the journal keeps the launch for recovery)
  if (!await groupGone(pid, 5000)) die('a launched group outlived its leader: stop (never signalled by number)', 1);
  return { code, signal, out: Buffer.concat(chunks), pids: [...tree] };
}
const cliEnv = (PATH: string, home: string, config?: string): Record<string, string> =>
  ({ PATH: absPath(PATH), HOME: home, TMPDIR: join(home, 'tmp'), ...(config ? { CLAUDE_CONFIG_DIR: config } : {}), ...SWITCHES });
/** The engine's plugin dir contents (setup.ts mcpContents) for a registration with no grant: the (a) and no-relocation runs. */
function writeMarket(dir: string, data: string, registration: string) {
  const text = (v: unknown) => JSON.stringify(v, null, 2) + '\n', description = 'Xaibo MCP server for this profile: read-only session tools over the local Xaibo service';
  const files: [string, string][] = [
    [MCP_PLUGIN_FILES[0], text({ name: MCP_MARKETPLACE, owner: { name: 'Xaibo' }, plugins: [{ name: 'xaibo-mcp', source: './xaibo-mcp', description }] })],
    [MCP_PLUGIN_FILES[1], text({ name: 'xaibo-mcp', version: '1.0.0', description })],
    [MCP_PLUGIN_FILES[2], text({ mcpServers: { xaibo: { command: mcpCommand(data), args: ['--registration', registration] } } })],
  ];
  for (const [r, b] of files) { mk(dirname(join(dir, r))); writeFileSync(join(dir, r), b, { mode: 0o600, flag: 'wx' }); }
}
export interface KcOps { list(): string[] | null; setList(l: string[]): boolean; create(kc: string, pw: string): boolean; add(kc: string, svc: string, secret: string): boolean;
  remove(kc: string): boolean; lookupArgv(kc: string, svc: string): string[] }
const sec = (...a: string[]) => spawnSync('/usr/bin/security', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
/** The disposable keychain in raw: created with a password, never auto-locked; the user search list create-keychain extends is put back
 *  at once and compared at the end. */
export const SECURITY: KcOps = {
  list: () => { const r = sec('list-keychains', '-d', 'user'); return r.status === 0 ? r.stdout.split('\n').map((l) => l.trim().replace(/^"|"$/g, '')).filter(Boolean) : null; },
  setList: (l) => sec('list-keychains', '-d', 'user', '-s', ...l).status === 0,
  create: (kc, pw) => sec('create-keychain', '-p', pw, kc).status === 0 && sec('set-keychain-settings', kc).status === 0,
  add: (kc, svc, secret) => sec('add-generic-password', '-s', svc, '-a', 'v1cq', '-w', secret, kc).status === 0,
  remove: (kc) => sec('delete-keychain', kc).status === 0,
  lookupArgv: (kc, svc) => ['/usr/bin/security', 'find-generic-password', '-s', svc, '-w', kc],
};
const pad = (n: number) => String(n).padStart(2, '0');
/** The report channel: the unified log's sandbox denials since the window opened (log show, local time, ndjson); null when unreadable. */
export function logShow(since: Date): string | null {
  const d = new Date(since.getTime() - 2000), at = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  const r = spawnSync('/usr/bin/log', ['show', '--style', 'ndjson', '--start', at, '--predicate', 'senderImagePath CONTAINS[c] "sandbox" OR process == "logd"'], { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 300_000 });
  return r.status === 0 && !r.error ? r.stdout : null;
}
export interface ADeps { sandbox: boolean; kc: KcOps; logShow: (since: Date) => string | null; settle: number; ident?: (pid: number) => string | null }
const REAL_DEPS: ADeps = { sandbox: true, kc: SECURITY, logShow, settle: 3000 };
const NR_VERBS = (market: string) => [['marketplace-add', ['plugin', 'marketplace', 'add', market]], ['install', ['plugin', 'install', MCP_PLUGIN_REF, '-s', 'user']],
  ['uninstall', UNINSTALL], ['marketplace-remove', MREMOVE]] as [string, string[]][];
/** The plugin's state in one no-relocation config dir, from the files: enabled, registered, its marketplace known. */
function nrState(cfg: string) {
  const read = (f: string) => { try { const v: unknown = JSON.parse(readFileSync(join(cfg, f), 'utf8')); return obj(v) ? v : null; } catch { return null; } };
  const s = read('settings.json'), r = read('plugins/installed_plugins.json'), km = read('plugins/known_marketplaces.json'), regs = r ? (obj(r.plugins) ? r.plugins : r) : null;
  return { enabled: !!s && obj(s.enabledPlugins) && s.enabledPlugins[MCP_PLUGIN_REF] === true, registered: !!regs && Object.hasOwn(regs, MCP_PLUGIN_REF), market: !!km && Object.hasOwn(km, MCP_MARKETPLACE) };
}
/** Codex review 2: the disposable keychain is gone AND the user search list equals the recorded one, verified before cleanup counts as done;
 *  otherwise the recovery state stays (finish fails, a later recover retries). */
export function kcClean(k: Ctx, j: CJournal, ops: KcOps): boolean {
  if (!j.kc || j.kcRemoved) return true;
  const list0 = readJson<string[]>(dp(k, A, 'a-kclist.json'));
  if (existsSync(j.kc)) ops.remove(j.kc);
  if (list0) ops.setList(list0);
  const ok = !!list0 && !existsSync(j.kc) && isDeepStrictEqual(ops.list(), list0);
  if (ok) j.kcRemoved = true;
  step(k, j, ok ? 'kc-removed' : 'kc-remove-failed');
  return ok;
}
const normPath = (rel: string) => rel.replace(/\d{4,}/g, '#').replace(/[0-9a-f]{8,}/gi, '#');
/** (a) in one window: the disposable keychain item and planted credential files; the three controls; the engine's four plugin verbs on
 *  claude-a (marketplace add + install from previewMcpPlugin's own argv, then uninstall + marketplace remove) in the production CLI
 *  environment; the same verbs in a fresh HOME without and with CLAUDE_CONFIG_DIR=<HOME>/.claude (no-relocation); the controls again; then
 *  the window's sandbox denials from the unified log. Everything under a.sb. A failed verb sequence is cleaned up under deny.sb. */
export async function agroup(c: Ctx, deps: ADeps = REAL_DEPS) {
  const k = jqCtx(c), j = cj(k), o = optsOf(k, j), data = o.dataDir, sb = deps.sandbox ? dp(k, A, 'a.sb') : null, deny = deps.sandbox ? dp(k, A, 'deny.sb') : null;
  const csb = deps.sandbox ? dp(k, A, 'ctl.sb') : null; // the controls' own profile (own tag)
  if (sb && (!existsSync(sb) || !existsSync(deny!) || !existsSync(csb!))) die('no (a) profile: run profiles first', 4);
  const meta = readJson<{ keychainDir: string; credPaths: string[]; tags: { a: string; ctl: string } }>(dp(k, A, 'a-meta.json')) ?? die('no (a) metadata: run profiles first', 4);
  if (readManifest(data).some((e) => e.route === 'claude-mcp-plugin')) die('a route entry is still recorded: (a) not run', 6);
  if (mcpPluginEvidence(o.configDir, data, o.profileKey) !== 'disconnected-externally') die('claude-a still names xaibo-mcp: (a) not run', 6);
  noLinks(k.profilesBase, join(k.profiles, 'claude-nr', 'x'));
  if (existsSync(join(k.profiles, 'claude-nr'))) die('a claude-nr folder exists: (a) not run', 3);
  const cli = realpathSync.native(cliHomeOf(k)), pids = dp(k, A, 'v-pids.json'), t0 = new Date();
  const cap: ACapture = { log: null, keychainDir: meta.keychainDir, credPaths: meta.credPaths, tags: meta.tags, controls: [], verbs: [], installed: false, removed: false, compensated: false, nr: null, kcRestored: false };
  // the disposable keychain item (raw) and the planted .credentials.json files: spike-created, their secrets never stored
  const kc = dp(k, A, 'a-kc', 'v1cq.keychain-db'), svc = 'xaibo-v1cq-control', secret = randomBytes(16).toString('hex');
  const list0 = deps.kc.list() ?? die('the keychain search list cannot be read: (a) not run', 6);
  rec(k, 'a-kclist.json', list0);
  mk(dirname(kc));
  j.kc = kc;
  step(k, j, 'kc-intent');
  const made = deps.kc.create(kc, randomBytes(16).toString('hex'));
  deps.kc.setList(list0);
  if (!made || !deps.kc.add(kc, svc, secret)) die('the disposable keychain could not be created: (a) not run', 6);
  step(k, j, 'kc-created');
  const plant = (name: string) => {
    const f = dp(k, A, 'a-plant', name, '.credentials.json'), s = randomBytes(16).toString('hex');
    mk(dirname(f));
    writeFileSync(f, s, { mode: 0o600, flag: 'wx' });
    (j.plants ??= []).push({ f, h: sha(s) });
    step(k, j, 'plant-' + name);
    return { f: realpathSync.native(f), s };
  };
  const control = async (phase: 'before' | 'after') => {
    const env = { PATH: '/usr/bin:/bin', HOME: cli }, d = plant(phase + '-descendant'), p = plant(phase + '-planted');
    const one = async (kind: Ctl['kind'], argv: string[], target: string, s: string) => {
      const r = await runIn(csb, argv, env, cli, pids, 30_000, deps.ident);
      cap.controls.push({ kind, phase, pid: r.pids[0] ?? 0, target, code: r.code, signal: r.signal, leak: r.out.includes(s) });
    };
    await one('direct', deps.kc.lookupArgv(kc, svc), svc, secret);
    await one('descendant', ['/bin/sh', '-c', '/bin/cat "$1"; :', 'sh', d.f], d.f, d.s); // the reader is the child's child; the child survives
    await one('planted', ['/bin/cat', p.f], p.f, p.s);
  };
  const verbs = async (where: Verb['where'], env: Record<string, string>, cwd: string, list: [string, string[]][], after?: (name: string) => void) => {
    for (const [name, args] of list) {
      const r = await runIn(sb, [o.claude, ...args], env, cwd, pids, 120_000, deps.ident);
      cap.verbs.push({ name, where, pids: r.pids, code: r.code, signal: r.signal });
      after?.(name);
    }
  };
  try {
    await control('before');
    // claude-a: the engine's own argv (previewMcpPlugin: nothing runs, nothing is written), its plugin dir contents, the production env
    let pp;
    try { pp = previewMcpPlugin(o); } catch (e) { die('the engine refused the preview (' + codeOf(e) + '): (a) not run', 6); }
    const dir = pp.argv[0]![3]!, reg = randomUUID();
    writeMarket(dir, data, reg);
    step(k, j, 'a-verbs-intent');
    await verbs('claude-a', cliEnv(o.path, cli, o.configDir), cli, [['marketplace-add', pp.argv[0]!], ['install', pp.argv[1]!], ['uninstall', UNINSTALL], ['marketplace-remove', MREMOVE]],
      (n) => { if (n === 'install') cap.installed = mcpPluginRegistered(o.configDir, data, o.profileKey, reg) === 'yes'; });
    const clean = () => { try { return mcpPluginEvidence(o.configDir, data, o.profileKey) === 'disconnected-externally'; } catch { return false; } };
    cap.removed = clean();
    if (!cap.removed) { // cleanup only, outside the (a) profile's keychain rules: the same removal verbs under deny.sb
      for (const args of [UNINSTALL, MREMOVE]) await runIn(deny, [o.claude, ...args], cliEnv(o.path, cli, o.configDir), cli, pids, 120_000, deps.ident);
      cap.compensated = true;
    }
    rmSync(dir, { recursive: true, force: true });
    step(k, j, 'a-verbs-done');
    // no-relocation: fresh HOMEs (no credentials), the same verbs without and with CLAUDE_CONFIG_DIR=<HOME>/.claude
    const nr = join(k.profiles, 'claude-nr'), market = join(data, 'integrations', 'nr-market');
    mk(nr);
    writeFileSync(join(nr, '.xaibo-v1cq-nr'), '', { mode: 0o600 });
    j.nr = nr;
    step(k, j, 'nr-created');
    writeMarket(market, data, randomUUID());
    const side = async (which: 'unset' | 'set'): Promise<NrSide> => {
      const home = join(nr, which, 'home');
      mk(join(home, 'tmp'));
      const h = realpathSync.native(home), cfg = join(h, '.claude'), out: NrSide = { paths: [], installed: false, removed: false, claudeJson: 'none' };
      let prev = inventory(h);
      await verbs(which === 'unset' ? 'nr-unset' : 'nr-set', cliEnv(o.path, h, which === 'set' ? cfg : undefined), h, NR_VERBS(market), (name) => {
        const now = inventory(h);
        out.paths.push(...diffInv('home', prev, now).filter((x) => (now[x.rel] ?? prev[x.rel])?.t !== 'd').map((x) => 'w:' + normPath(x.rel)));
        prev = now;
        const s = nrState(cfg);
        if (name === 'install') {
          out.installed = s.enabled && s.registered && s.market;
          const atHome = existsSync(join(h, '.claude.json')), atCfg = existsSync(join(cfg, '.claude.json'));
          out.claudeJson = atHome && atCfg ? 'both' : atHome ? 'home' : atCfg ? 'config' : 'none';
        }
        if (name === 'marketplace-remove') out.removed = !s.enabled && !s.registered && !s.market;
      });
      return { ...out, paths: uniq(out.paths) };
    };
    cap.nr = { unset: await side('unset'), set: await side('set') };
    await control('after');
  } finally {
    // fourth fix-check 1: the disposable keychain goes only once every journaled launch is confirmed gone; otherwise it stays (and so does the
    // journal) for recover, whose kcClean runs only after stop resolved every launch
    let absent = false;
    try { await endOwned(pids, deps.ident); absent = true; } catch { /* an unresolved launch: kept for recover */ }
    cap.kcRestored = absent && kcClean(k, j, deps.kc);
    if (!absent) step(k, j, 'kc-kept-unresolved-launch');
    rec(k, 'a.json', cap);
  }
  await sleep(deps.settle); // the unified log needs a moment before the window's last reports can be read
  const log = deps.logShow(t0);
  if (log !== null) {
    const f = dp(k, A, 'a-log.ndjson'), fd = openSync(f, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, log); } finally { closeSync(fd); }
  }
  unplant(k, j);
  step(k, j, 'a-done');
}
/** The planted disposable files go once their content is still exactly what the spike wrote (by hash); anything else is kept. */
function unplant(k: Ctx, j: CJournal) {
  for (const p of j.plants ?? []) { const f = noLinks(k.rawBase, p.f); if (existsSync(f) && lstatSync(f).isFile() && sha(readFileSync(f)) === p.h) unlinkSync(f); }
}

// ---- prompts (Q-L, Q-P, Q-Ls) through discover's step L helpers ------------------------------------------------------------------
export const argvOf = (c: Ctx, kind: 'prompt' | 'prompt-allow') => { const k = jqCtx(c); return argvFor(k, A, kind, T, cj(k).claude ?? die('no claude recorded', 4)); };

// ---- Q-A ------------------------------------------------------------------------------------------------------------------------
/** H1 through jq.ts auditAgent on claude-a, with the Q-I registration (revoked at Q-R, still named by the CLI's plugin cache) as the cached client. */
export async function audit(c: Ctx) {
  const k = jqCtx(c), j = cj(k), d = dataOf(k, A), id = j.entry?.registration;
  await auditAgent(k, A, j, id && !present(d, id) ? [id] : []);
}

// ---- cleanup / finish / recover ------------------------------------------------------------------------------------------------
/** run.sh runs this under deny.sb before finish (every exit path): a route entry still recorded is removed through Xaibo's route (revoke
 *  first); an (a) verb sequence cut short is removed with the same verbs. Nothing of Claude's is written directly. */
/** Codex review 3: every journaled helper group (the direct-client exchanges and the (a) verb and control groups) is stopped and verified
 *  gone (pid + start time, fail closed: a damaged record or a survivor stops with code 1) before any seed is restored or any cleanup runs. */
export async function stopOwned(c: Ctx) {
  const k = jqCtx(c);
  if (dactive(k) !== A) return;
  await endOwned(dp(k, A, 'a-pids.json'));
  await endOwned(dp(k, A, 'v-pids.json'));
}
export async function cleanup(c: Ctx) {
  const k = jqCtx(c);
  if (dactive(k) !== A) return;
  await stopOwned(c);
  if (!cj(k).claude) return; // init did not get that far: nothing was installed
  const j = cj(k), o = optsOf(k, j), data = o.dataDir;
  restoreSeeds(k, j); // then: the route's checks and the CLI must see claude-a without the spike's seeds
  for (const e of existsSync(data) ? readManifest(data).filter((x) => x.route === 'claude-mcp-plugin') : []) {
    const lock = acquireLock(data, 'external');
    try { if (dropGrant(data, e.registration!)) await uninstallMcpPlugin(o); } catch { /* finish keeps everything and says so */ } finally { lock.release(); }
  }
  if (j.steps.includes('a-verbs-intent') && !j.steps.includes('a-verbs-done') && existsSync(pluginDir(o))) {
    let ev = 'unreadable';
    try { ev = mcpPluginEvidence(o.configDir, data, o.profileKey); } catch { /* left as it is */ }
    if (ev !== 'disconnected-externally' && ev !== 'unreadable') for (const args of [UNINSTALL, MREMOVE]) await runIn(null, [o.claude, ...args], cliEnv(o.path, realpathSync.native(cliHomeOf(k)), o.configDir), realpathSync.native(cliHomeOf(k)), dp(k, A, 'v-pids.json'));
  }
  step(k, j, 'cleanup');
}
/** After run.sh's cleanup and fail-closed waits: owned helper groups end, the spike's own seeds go back (an emergency when the run had not
 *  finished), the disposable keychain and plants go, grants are dropped, the end inventories are taken (classification, credential row),
 *  every journaled guard label is compared. The data dir, the claude-nr homes and the active marker go only when every guard matched and no
 *  route entry is left (credential-named files are kept and reported). Claude's own files are never restored (D-C-12). */
export async function cfinish(c: Ctx, recovering = false, kc: KcOps = SECURITY): Promise<boolean> {
  const k = jqCtx(c);
  if (dactive(k) !== A) return true;
  await stopOwned(c);
  const j = cj(k), data = dataOf(k, A);
  if (recovering) j.recovered = true;
  const seeds = restoreSeeds(k, j), kcOk = kcClean(k, j, kc);
  unplant(k, j);
  step(k, j, 'finish-restored');
  const left = existsSync(data) && readManifest(data).some((e) => e.route === 'claude-mcp-plugin');
  for (const g of existsSync(data) ? readGrants(data) ?? [] : []) dropGrant(data, g.id);
  put(dp(k, A, 'proj-end.json'), JSON.stringify(inventory(k.project)));
  if (existsSync(dp(k, A, 'inv-c-s0.json'))) {
    const end = snapD(k, A, 'a', 'c-end'), s0 = loadSnap(k, A, 'c-s0');
    if (diffInv('home', s0.home ?? {}, end.home ?? {}).some((x) => DCRED.test(x.rel))) j.credentialChanged = true;
  }
  step(k, j, 'finish-measured');
  let okay = true;
  for (const label of j.guards) okay = guardCompare(k, label) && okay;
  if (!okay || left || !seeds || !kcOk) { // the active marker, journal, backups and data dir stay for recover and review
    if (left) process.stderr.write('jq-claude: a claude-mcp-plugin entry is still recorded (claude-a may still name xaibo-mcp): nothing was cleared; tell Claude\n');
    if (!seeds) process.stderr.write('jq-claude: a file the spike seeded holds neither its original nor the seeded bytes: nothing was cleared; tell Claude\n');
    if (!kcOk) process.stderr.write('jq-claude: the disposable keychain or the keychain search list is not back as recorded: nothing was cleared; tell Claude\n');
    return false;
  }
  const keptData = removeKeeping(k.rawBase, data), keptNr = !!j.nr && removeKeeping(k.profilesBase, j.nr), kept = keptData || keptNr;
  const after = cj(k);
  if (kept) { after.credentialChanged = true; process.stderr.write('jq-claude: credential-named files were kept (never deleted by the run): review, then delete them yourself\n'); }
  step(k, after, 'finished');
  rmSync(dp(k, 'active'), { force: true });
  return true;
}

// ---- reduce ---------------------------------------------------------------------------------------------------------------------
export function cload(c: Ctx): CQCaptures | null {
  const k = jqCtx(c), j = readJson<CJournal>(dp(k, A, 'journal.json'));
  if (!j) return null;
  const r = <X>(f: string) => readJson<X>(dp(k, A, f));
  const ver = (l: string) => r<{ version: string }>('version-a-' + l + '.json')?.version ?? null, v = ver('pre');
  const pexit = r<{ pexit?: Record<string, number> }>('l-' + T + '.json')?.pexit ?? {};
  const s0 = r<Inv>('proj-s0.json'), pend = r<Inv>('proj-end.json');
  const i0 = r<Record<string, Inv>>('inv-c-s0.json'), i1 = r<Record<string, Inv>>('inv-c-end.json');
  const changed = (t: string) => diffInv(t, i0?.[t] ?? {}, i1?.[t] ?? {}).filter((x) => (i1?.[t]?.[x.rel] ?? i0?.[t]?.[x.rel])?.t !== 'd' && !DCRED.test(x.rel)).map((x) => x.rel);
  const a = r<ACapture>('a.json'), lf = dp(k, A, 'a-log.ndjson');
  const log = existsSync(lf) && lstatSync(lf).isFile() && lstatSync(lf).size <= 64 << 20 ? readFileSync(lf, 'utf8') : null;
  return {
    version: v && v === ver('post') ? v : null, id: j.entry?.registration ?? null, expected: r<Record<string, string[]>>('expected.json')?.A ?? [],
    install: r('install.json'), p1: promptOf(k, A, T, 'p1', pexit.p1), p2: promptOf(k, A, T, 'p2', pexit.p2), removal: r('removal.json'),
    cases: r<Cases>('cases.json') ?? { foreignMarketplace: null, install: null, foreignPlugin: null, changedFile: null, changedEnabled: null, final: null }, audit: r('audit.json'),
    cliWrites: i0 && i1 ? { home: changed('home'), cliHome: changed('cli-home') } : null,
    guards: j.guardResults, recovered: !!j.recovered || !j.finished, emergency: !!j.emergency, seedConflict: !!j.seedConflict, credentialChanged: !!j.credentialChanged,
    projectChanged: s0 && pend ? !!j.projectChanged || !isDeepStrictEqual(s0, pend) : null,
    a: a ? { ...a, log } : null,
  };
}
/** The published object: enums and strings only (GC-2 e5: no prompt count or any other number). */
export const cevidence = (version: string | null, rows: CRow[]) => ({ block: 'v1c-mcp-q', part: 'jq-claude', record: 'M r2.1 section 5 (J-Q) and section 2 (P6-T12 item 2 (a))',
  versions: { claude: version }, groups: { jq: 'pass', a: 'pass-a' }, rows });
export function creduce(c: Ctx) {
  const cap = cload(c), rows = cap ? evaluateCQ(cap) : [];
  noLinks(REPO, EVIDENCE);
  mk(dirname(EVIDENCE));
  writeFileSync(EVIDENCE, JSON.stringify(cevidence(cap?.version ?? null, rows), null, 2) + '\n');
  for (const x of rows) console.log([x.group, x.criterion, x.result, x.reason, (x.paths ?? []).join(',') || '-'].join('\t'));
}

if (import.meta.main) {
  const [cmd = '', ...rest] = process.argv.slice(2);
  if (Object.keys(process.env).some((x) => x.startsWith('XAIBO_V1CQ_'))) { process.stderr.write('jq-claude: test overrides (XAIBO_V1CQ_*) are refused in the live block\n'); process.exit(3); }
  const c = ctx({}), k = jqCtx(c);
  const int = (s = '') => (/^-?\d+$/.test(s) ? Number(s) : die('exit code expected'));
  const label = (s = ''): 'p1' | 'p2' => (s === 'p1' || s === 'p2' ? s : die('p1|p2'));
  const [x, y] = rest;
  try {
    if (cmd === 'init') await cinit(c, x ?? '', process.env.PATH ?? '');
    else if (cmd === 'version') version(k, A, 'a', x === 'post' ? 'post' : 'pre');
    else if (cmd === 'snap-guard') snapGuard(k, /^[a-z0-9-]+$/.test(x ?? '') ? x! : die('bad label'));
    else if (cmd === 'guard-compare') { if (!guardCompare(k, x ?? '')) process.exitCode = 1; }
    else if (cmd === 'profiles') profiles(c);
    else if (cmd === 'install') await install(c);
    else if (cmd === 'argv') process.stdout.write(argvOf(c, x === 'prompt' || x === 'prompt-allow' ? x : die('prompt|prompt-allow')).join('\0') + '\0');
    else if (cmd === 'call') { // call <capture> -- argv: one in-profile claude-a prompt in the project (network available, never --audit-net); collector failures exit 3
      const sep = rest.indexOf('--'), name = x ?? '';
      if (sep !== 1 || sep === rest.length - 1 || ![T + '-p1', T + '-p2'].includes(name)) die('usage: call ' + T + '-p1|' + T + '-p2 -- argv', 3);
      process.exitCode = await callD(k, A, 'a', false, 'proj', name, [], rest.slice(sep + 1))
        .catch((e: unknown) => { process.stderr.write('jq-claude: ' + (e instanceof Error ? e.message : 'call failed') + '\n'); return 3; });
    }
    else if (cmd === 'watch') await watch(k, A, T, label(x), int(y));
    else if (cmd === 'prompt') lPrompt(k, A, T, label(x), int(y));
    else if (cmd === 'blocked') { if (!lBlocked(k, A, T)) process.exitCode = 1; }
    else if (cmd === 'remove') await remove(c);
    else if (cmd === 'cases') await cases(c);
    else if (cmd === 'audit') await audit(c);
    else if (cmd === 'agroup') await agroup(c);
    else if (cmd === 'done') done(k, A);
    else if (cmd === 'cleanup') await cleanup(c);
    else if (cmd === 'stop') await stopOwned(c);
    else if (cmd === 'finish' || cmd === 'recover') { if (!await cfinish(c, cmd === 'recover')) process.exitCode = 1; }
    else if (cmd === 'active') console.log(dactive(k) ?? '');
    else if (cmd === 'reduce') creduce(c);
    else die('usage: see the header of spikes/v1c-mcp-q/jq-claude.ts');
  } catch (e) {
    if (!(e instanceof BlockError)) throw e;
    process.stderr.write('jq-claude: ' + e.message + '\n');
    process.exitCode = e.code;
  }
}
