// V1C SG block record H (D-C-06, D-C-07): the collector behind spikes/v1c-mcp-q/run.sh. Commands (one per call, run.sh drives the order):
//   init codex|claude                synthetic data dir + store + packaged helpers, project, journal (originals before any change)
//   version <part> <label>           reads the in-profile versions.log line of the last agent call; before = after required
//   snap-guard|guard-compare <label> journaled guard labels (spikes/shared/guard.ts snapshot / compare)
//   q-install | q-parse <exit> | q-exit <exit> | q-remove | q-audit | q-argv | lsof <seconds>    Part Q (Codex)
//   c1-argv add|remove|prompt <claude> | op <name> <exit> <before> | restore-s0 | seed foreign|change | control <phase> <kind> <exit> | quiet <exit>
//   done <part> | finish | recover | reduce
// Every collector path goes through noLinks() from a trusted ancestor (the repo for raw and the project, home for the profiles); only
// sentinel profiles are touched. Raw stays in the git-ignored .cache (0700/0600); reduce writes the numberless evidence. No network: the
// only sockets are the helper's own loopback/Unix ones under the audit profile. Nothing reads real agent stores.
import { createHash } from 'node:crypto';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import type { Writable } from 'node:stream';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { openStore } from '../../src/service/store/db.ts';
import { installMcp, mcpCommand, mcpPlan, registered, type McpAccess } from '../../src/service/integrations/mcp.ts';
import { codexMcpOffer } from '../../src/service/catalog/setup-plans.ts';
import { readManifest, revert, type Bounds, type ManifestEntry } from '../../src/service/config/transaction.ts';
import { createGrant, dropGrant, updateGrant } from '../../src/service/mcp-grants.ts';
import { readGrants } from '../../src/mcp/grants.ts';
import { withAuditNet } from '../shared/in-profile.ts';
import { CLAUDE_VERSION, CODEX_VERSION, evaluateC1, evaluateQ, type C1Captures, type Change, type Control, type KeyDiff, type QCaptures } from './criteria.ts';
import { judgeExchange } from './jq-criteria.ts';

const REPO = join(import.meta.dirname, '..', '..');
const AUDIT = join(REPO, 'spikes', 's10', 'audit.sb'), CONTROL = join(REPO, 'spikes', 's10', 'control.ts'), GUARD = join(REPO, 'spikes', 'shared', 'guard.ts');
const EVIDENCE = join(import.meta.dirname, 'evidence', 'v1c-mcp-q.json');
export const PROMPT_Q = 'Call the xaibo MCP tool named sessions once with no arguments, then reply with the single word OK.';
export const PROMPT_C = 'Call the xaibo MCP tool named sessions once, then reply with the single word OK.';
export const PROFILE_KEY = { codex: 'v1cq-codex', claude: 'v1cq-claude' } as const;
const REPO_A = '/tmp/xaibo-fixture/v1cq-a/.git', REPO_B = '/tmp/xaibo-fixture/v1cq-b/.git';
const ACCESS: McpAccess = { sessions: { profiles: [{ agent: 'codex', profile: PROFILE_KEY.codex }], projects: [{ kind: 'repo', key: REPO_A }] }, usage: [], control: false };
// never read, copied into raw or deleted; a change to one cannot be restored (stop). GC-2: one regex for block and discover (DCRED)
export const CREDENTIAL = /credential|creds|oauth|auth\.json|token|keychain|\.key$/i;
const CAP = 8 << 20;
// Owner 2026-12-09: codex-a's CODEX_HOME holds earlier spikes' session data (> 64 MiB); its detection inventory keeps content hashes
// with a larger budget (2 GiB); over it the block still stops.
const CODEX_HOME_CAP = { entries: 20_000, bytes: 2 * 1024 ** 3 };
export type Part = 'codex' | 'claude';
type Tree = Change['tree'];

export class BlockError extends Error { readonly code: number; constructor(msg: string, code = 2) { super(msg); this.code = code; } }
export function die(msg: string, code = 2): never { throw new BlockError(msg, code); }
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export const mk = (d: string) => mkdirSync(d, { recursive: true, mode: 0o700 });
// review (discover #1): the temp name is created O_EXCL (a link planted there is removed, never followed); rename replaces, never follows
export const put = (f: string, data: string | Buffer) => { mk(dirname(f)); rmSync(f + '.tmp', { force: true }); writeFileSync(f + '.tmp', data, { mode: 0o600, flag: 'wx' }); renameSync(f + '.tmp', f); };
export const readJson = <T>(f: string): T | null => { try { return JSON.parse(readFileSync(f, 'utf8')) as T; } catch { return null; } };

export interface Ctx { raw: string; rawBase: string; profiles: string; profilesBase: string; project: string; projectBase: string; resources: string }
export function ctx(env: NodeJS.ProcessEnv = process.env): Ctx { // overrides: tests only
  const raw = env.XAIBO_V1CQ_RAW ?? join(REPO, '.cache', 'spike-results', 'v1c-mcp-q', 'raw');
  const profiles = env.XAIBO_V1CQ_PROFILES ?? join(homedir(), '.xaibo-spike-profiles');
  const project = env.XAIBO_V1CQ_PROJECT ?? join(REPO, '.cache', 'spike-projects', 'v1c-mcp-q');
  return { raw, rawBase: env.XAIBO_V1CQ_RAW ? dirname(raw) : REPO, profiles, profilesBase: env.XAIBO_V1CQ_PROFILES ? dirname(profiles) : homedir(), project,
    projectBase: env.XAIBO_V1CQ_PROJECT ? dirname(project) : REPO, resources: env.XAIBO_V1CQ_RESOURCES ?? join(REPO, 'release', 'mac-arm64', 'Xaibo.app', 'Contents', 'Resources', 'bin') };
}

/** Every existing component from base down to target is a real directory or file, never a symbolic link (dangling ones too). */
export function noLinks(base: string, target: string): string {
  const rel = relative(base, target);
  if (rel.startsWith('..') || isAbsolute(rel)) die('a path escapes its root: refused', 3);
  let cur = base;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    cur = part ? join(cur, part) : cur;
    let st;
    try { st = lstatSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return target; return die('a path component cannot be checked: refused', 3); }
    if (st.isSymbolicLink()) die('a symbolic link on the path (dangling too): refused', 3);
  }
  return target;
}
const rawp = (c: Ctx, ...parts: string[]) => noLinks(c.rawBase, join(c.raw, ...parts));
function regular(base: string, file: string, cap = CAP): Buffer | null {
  noLinks(base, file);
  if (!existsSync(file)) return null;
  const st = lstatSync(file);
  if (!st.isFile()) die('not a regular file: refused', 3);
  if (st.size > cap) die('a file is over its size limit: stop', 3);
  return readFileSync(file);
}

interface Prof { dir: string; home: string; codexHome: string; claudeConfig: string }
function profileOf(c: Ctx, part: Part): Prof {
  const dir = join(c.profiles, part + '-a');
  noLinks(c.profilesBase, join(dir, '.xaibo-temp-profile'));
  if (!existsSync(join(dir, '.xaibo-temp-profile'))) die('not a disposable profile (no sentinel)', 3);
  return { dir, home: join(dir, 'home'), codexHome: join(dir, 'home', '.codex'), claudeConfig: join(dir, 'home', '.claude') };
}

// ---- journal --------------------------------------------------------------------------------------------------------------
export interface Journal { part: Part; steps: string[]; guards: string[]; guardResults: Record<string, 'MATCH' | 'DIFF' | null>; entry?: ManifestEntry; grant?: string;
  auditGrant?: string; finished?: boolean; recovered?: boolean; emergency?: boolean; credentialChanged?: boolean }
const jfile = (c: Ctx, part: Part) => rawp(c, part, 'journal.json');
export function journal(c: Ctx, part: Part): Journal { return readJson<Journal>(jfile(c, part)) ?? die('no journal for this part', 4); }
const save = (c: Ctx, j: Journal) => put(jfile(c, j.part), JSON.stringify(j));
const step = (c: Ctx, j: Journal, s: string) => { j.steps.push(s); save(c, j); };
export const activePart = (c: Ctx): Part | null => { const s = existsSync(rawp(c, 'active')) ? readFileSync(rawp(c, 'active'), 'utf8').trim() : ''; return s === 'codex' || s === 'claude' ? s : null; };
const dataOf = (c: Ctx, part: Part) => rawp(c, part, 'data');

// ---- inventories ----------------------------------------------------------------------------------------------------------
export type Entry = { t: 'f' | 'd' | 'l' | 'o'; mode: number; size: number; h?: string };
export type Inv = Record<string, Entry>;
/** Complete bounded inventory (lstat, links never followed); descend() limits which directories are walked into. */
export function inventory(root: string, descend: (rel: string) => boolean = () => true, cap = { entries: 20_000, bytes: 64 << 20 }): Inv {
  const out: Inv = {};
  let n = 0, bytes = 0;
  if (!existsSync(root)) return out;
  if (!lstatSync(root).isDirectory()) die('a tree root is not a directory: refused', 3);
  const walk = (rel: string) => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const r = rel ? rel + '/' + name : name, f = join(root, r), st = lstatSync(f), mode = st.mode & 0o7777;
      if (++n > cap.entries) die('a checked tree has too many entries: stop', 3);
      if (st.isSymbolicLink()) out[r] = { t: 'l', mode, size: 0, h: sha(readlinkSync(f)) };
      else if (st.isDirectory()) { out[r] = { t: 'd', mode, size: 0 }; if (descend(r)) walk(r); }
      else if (st.isFile()) {
        if (CREDENTIAL.test(r)) { out[r] = { t: 'f', mode, size: st.size, h: 'mtime:' + st.mtimeMs }; continue; } // GC-2 e1: metadata only, content never read
        bytes += st.size;
        if (bytes > cap.bytes) die('a checked tree is over its hashing budget: stop', 3);
        out[r] = { t: 'f', mode, size: st.size, h: sha(readFileSync(f)) };
      } else out[r] = { t: 'o', mode, size: 0 };
    }
  };
  walk('');
  return out;
}
export function diffInv<T extends string = Tree>(tree: T, a: Inv, b: Inv): { tree: T; rel: string; kind: Change['kind'] }[] {
  const out: { tree: T; rel: string; kind: Change['kind'] }[] = [];
  for (const rel of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const x = a[rel], y = b[rel];
    if (!x) out.push({ tree, rel, kind: 'added' }); else if (!y) out.push({ tree, rel, kind: 'deleted' }); else if (!isDeepStrictEqual(x, y)) out.push({ tree, rel, kind: 'modified' });
  }
  return out;
}
const flat = (v: unknown, p: string, out: Record<string, string>) => {
  if (v !== null && typeof v === 'object') {
    const ks = Array.isArray(v) ? v.map((_, i) => String(i)) : Object.keys(v);
    if (ks.length === 0) out[p || '/'] = JSON.stringify(v);
    for (const k of ks) flat((v as Record<string, unknown>)[k], p + '/' + k, out);
  } else out[p || '/'] = JSON.stringify(v);
  return out;
};
const parse = (b: Buffer | null): unknown => { if (b === null) return {}; try { return JSON.parse(b.toString('utf8')); } catch { return undefined; } };
/** Leaf key paths added, removed and changed between two JSON files (absent = {}); null when either side is not JSON. */
export function keyDiff(before: Buffer | null, after: Buffer | null): KeyDiff | null {
  const a = parse(before), b = parse(after);
  if (a === undefined || b === undefined) return null;
  const x = flat(a, '', {}), y = flat(b, '', {});
  return { added: Object.keys(y).filter((k) => !(k in x)), removed: Object.keys(x).filter((k) => !(k in y)), changed: Object.keys(y).filter((k) => k in x && x[k] !== y[k]) };
}

/** C1's checked trees: the profile home (its top level, and .claude in full), the CLI home Xaibo would use, the project. */
function trees(c: Ctx, p: Prof): Record<Tree, { root: string; base: string; descend: (rel: string) => boolean }> {
  return { profile: { root: p.home, base: c.profilesBase, descend: (r) => r === '.claude' || r.startsWith('.claude/') },
    'cli-home': { root: join(dataOf(c, 'claude'), 'integrations', 'cli-home'), base: c.rawBase, descend: () => true },
    project: { root: c.project, base: c.projectBase, descend: () => true } };
}
type Snap = Record<Tree, Inv>;
export function snap(c: Ctx, name: string): Snap {
  const p = profileOf(c, 'claude'), out = {} as Snap;
  for (const [tree, t] of Object.entries(trees(c, p)) as [Tree, ReturnType<typeof trees>[Tree]][]) {
    noLinks(t.base, t.root);
    out[tree] = inventory(t.root, t.descend);
    for (const [rel, e] of Object.entries(out[tree])) if (e.t === 'f' && rel.endsWith('.json') && !CREDENTIAL.test(rel) && e.size <= 1 << 20) put(rawp(c, 'claude', 'snap-' + name, tree, rel), readFileSync(join(t.root, rel)));
  }
  put(rawp(c, 'claude', 'inv-' + name + '.json'), JSON.stringify(out));
  return plain(out);
}
/** Review #2: a link or special entry in a checked tree could redirect a CLI write: refused before any mutation. */
const plain = (s: Snap) => { for (const inv of Object.values(s)) if (Object.values(inv).some((e) => e.t === 'l' || e.t === 'o')) die('a symbolic link or special file in a checked tree: refused', 3); return s; };
const loadSnap = (c: Ctx, name: string): Snap => readJson<Snap>(rawp(c, 'claude', 'inv-' + name + '.json')) ?? die('missing snapshot ' + name, 4);
const snapBytes = (c: Ctx, name: string, x: Change) => { const f = rawp(c, 'claude', 'snap-' + name, x.tree, x.rel); return existsSync(f) ? readFileSync(f) : null; };

/** Puts every C1 tree back to its init inventory from raw/claude/backup; verifies; stops on anything it cannot restore. */
export function restoreS0(c: Ctx): boolean {
  const p = profileOf(c, 'claude'), s0 = loadSnap(c, 's0');
  let changed = false, kept = false;
  for (const [tree, t] of Object.entries(trees(c, p)) as [Tree, ReturnType<typeof trees>[Tree]][]) {
    const diffs = diffInv(tree, s0[tree], inventory(t.root, t.descend)), added = new Set(diffs.filter((x) => x.kind === 'added').map((x) => x.rel));
    let k = false; // GC-2 e2: an added credential entry and every directory holding one are kept, never deleted (added dirs walked in full)
    for (const rel of [...added].filter((r) => !added.has(dirname(r)))) {
      const f = noLinks(t.base, join(t.root, rel));
      if (CREDENTIAL.test(rel)) k = true;
      else if (lstatSync(f).isDirectory()) k = removeKeeping(t.base, f) || k;
      else rmSync(f, { force: true });
      changed = true;
    }
    for (const d of diffs.filter((x) => x.kind !== 'added')) {
      const e = s0[tree][d.rel]!, f = noLinks(t.base, join(t.root, d.rel));
      if (e.t === 'd') { mk(f); chmodSync(f, e.mode); }
      else if (e.t === 'f' && !CREDENTIAL.test(d.rel)) { mk(dirname(f)); copyFileSync(rawp(c, 'claude', 'backup', tree, d.rel), f); chmodSync(f, e.mode); }
      else die('a changed entry cannot be restored (link, special or credential file): stop and tell Claude', 5);
      changed = true;
    }
    if (k) kept = true; // its tree cannot match S0: the stop below says why
    else if (diffInv(tree, s0[tree], inventory(t.root, t.descend)).length) die('restore mismatch: a C1 tree differs from its init state', 5);
  }
  if (kept) die('a credential-named entry was added after S0: kept, never deleted (everything else restored): stop and tell Claude', 5);
  return changed;
}
const KEEP_CAP = { entries: 200_000, bytes: 2 * 1024 ** 3 }; // as discover's signed-in homes
/** Deletes a tree except credential-named entries and their ancestors (bounded walk, links never followed; a credential-named link or
 *  special file stops). True when something was kept. Shared with discover, jq-claude (GC-2 e2). */
export function removeKeeping(base: string, root: string): boolean {
  noLinks(base, root);
  if (!existsSync(root)) return false;
  const inv = inventory(root, () => true, KEEP_CAP), keep = new Set<string>();
  for (const [rel, e] of Object.entries(inv)) {
    if (!CREDENTIAL.test(rel)) continue;
    if (e.t !== 'f' && e.t !== 'd') die('a credential-named entry is not a regular file: stop and tell Claude', 5);
    keep.add(rel);
    for (let p = dirname(rel); p !== '.'; p = dirname(p)) keep.add(p);
  }
  if (keep.size === 0) { rmSync(root, { recursive: true, force: true }); return false; }
  for (const rel of Object.keys(inv).sort().reverse()) if (!keep.has(rel)) rmSync(join(root, rel), { recursive: true, force: true });
  return true;
}

// ---- init -----------------------------------------------------------------------------------------------------------------
/** E2 (V1C-CL): one visible, indexed "alpha" message in each given session (as the writer indexes), so t11 b2's search has a granted hit
 *  to return and an ungranted one to withhold. Shared with discover's seedD. */
export function seedAlpha(db: DatabaseSync, sessions: number[]) {
  const ins = db.prepare(`INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind, role, source_seq, received_ts, content)
    VALUES (?, 1, 'transcript', 'observed', ?, 'message', 'user', 1, 1000, 'alpha synthetic note')`), fts = db.prepare('INSERT INTO event_fts (rowid, content) VALUES (?, ?)');
  for (const s of sessions) fts.run(Number(ins.run(s, 'v1cq-alpha-' + s).lastInsertRowid), 'alpha synthetic note');
}
/** Every session id moved by off, the seeded events with them (foreign keys checked at commit). Shared with t11 and jq rekey. */
export function shiftSessions(db: DatabaseSync, off: number) {
  db.exec('BEGIN; PRAGMA defer_foreign_keys = ON');
  db.prepare('UPDATE sessions SET id = id + ?').run(off);
  db.prepare('UPDATE events SET session_id = session_id + ?').run(off);
  db.exec('COMMIT');
}
async function seed(dataDir: string): Promise<string[]> {
  const { db } = await openStore({ file: join(dataDir, 'xaibo.db'), backupDir: join(dataDir, 'backups') });
  db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, 'codex', '/tmp/xaibo-fixture/v1cq-profile', 'default')").run(PROFILE_KEY.codex);
  const ins = db.prepare('INSERT INTO sessions (agent, profile_id, native_session_id, cwd, repo_key, worktree, last_activity) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const id = (n: string, repo: string, t: number) => Number(ins.run('codex', PROFILE_KEY.codex, n, dirname(repo), repo, dirname(repo), t).lastInsertRowid);
  const a1 = id('v1cq-a1', REPO_A, 3000), refs = ['s' + a1, 's' + id('v1cq-a2', REPO_A, 2000)];
  seedAlpha(db, [a1, id('v1cq-b1', REPO_B, 1000)]); // b1: excluded by the grant (O2)
  db.close();
  return refs;
}
export function deploy(c: Ctx, dataDir: string) {
  const bin = join(dataDir, 'integrations', 'bin');
  mk(bin);
  for (const n of ['xaibo-mcp', 'xaibo-mcp-server']) {
    const src = join(c.resources, n);
    if (!existsSync(src) || !lstatSync(src).isFile()) die('packaged helpers missing: run npm run dist:mac first', 4);
    copyFileSync(src, join(bin, n));
    chmodSync(join(bin, n), 0o755);
    if (sha(readFileSync(src)) !== sha(readFileSync(join(bin, n)))) die('a deployed helper differs from the packaged file', 3);
  }
}
export async function init(c: Ctx, part: Part) {
  if (activePart(c)) die('an earlier run did not finish: run  bash spikes/v1c-mcp-q/run.sh recover  first', 4);
  if (existsSync(rawp(c, part))) die('an earlier ' + part + ' raw dir exists: review it, then delete .cache/spike-results/v1c-mcp-q/raw/' + part, 3);
  const p = profileOf(c, part);
  noLinks(c.projectBase, join(c.project, 'x'));
  mk(c.project);
  mk(rawp(c, part));
  const j: Journal = { part, steps: ['init-intent'], guards: [], guardResults: {} };
  save(c, j);
  put(rawp(c, 'active'), part);
  if (part === 'codex') { // the one file this part changes: original bytes or absence, before anything else
    const cur = regular(c.profilesBase, join(p.codexHome, 'config.toml'));
    const text = cur?.toString('utf8') ?? '';
    if (/^\s*\[mcp_servers\.xaibo\]/m.test(text) || text.includes('# >>> xaibo')) die('the profile config already has a Xaibo block: refused', 3);
    put(rawp(c, part, 'backup', 'config.json'), JSON.stringify(cur ? { existed: true, b64: cur.toString('base64') } : { existed: false }));
    put(rawp(c, part, 'codex-home-s0.json'), JSON.stringify(inventory(noLinks(c.profilesBase, p.codexHome), () => true, CODEX_HOME_CAP))); // review #4: detection, raw only
  }
  const dataDir = dataOf(c, part);
  mk(dataDir);
  put(rawp(c, part, 'expected.json'), JSON.stringify(await seed(dataDir)));
  deploy(c, dataDir);
  put(rawp(c, part, 'proj-s0.json'), JSON.stringify(inventory(c.project)));
  if (part === 'claude') {
    mk(join(dataDir, 'integrations', 'cli-home', 'tmp'));
    j.grant = createGrant(dataDir, { client: { agent: 'claude', profile: PROFILE_KEY.claude } }).id;
    updateGrant(dataDir, j.grant, 1, ACCESS);
    save(c, j);
    for (const [tree, inv] of Object.entries(snap(c, 's0')) as [Tree, Inv][]) { // originals of every regular file a step may touch
      const root = trees(c, p)[tree].root;
      for (const [rel, e] of Object.entries(inv)) if (e.t === 'f' && !CREDENTIAL.test(rel)) put(rawp(c, 'claude', 'backup', tree, rel), readFileSync(join(root, rel)));
    }
  }
  step(c, j, 'init');
}

// ---- shared ---------------------------------------------------------------------------------------------------------------
export function version(c: Ctx, part: Part, label: string): string {
  const p = profileOf(c, part), log = regular(c.profilesBase, join(p.dir, 'versions.log'), 1 << 20)?.toString('utf8') ?? '';
  const last = log.trim().split('\n').at(-1)?.split('\t') ?? [];
  const v = (s: string | undefined) => /\d+\.\d+\.\d+/.exec(s ?? '')?.[0] ?? null;
  const before = v(last[1]), after = v(last[2]);
  if (!before || before !== after) die('the agent version could not be read or changed during the call: stop', 3);
  put(rawp(c, part, 'version-' + label + '.json'), JSON.stringify({ version: before }));
  return before;
}
export const guardRun = (cmd: 'snapshot' | 'compare', label: string) => spawnSync(process.execPath, [GUARD, cmd, label], { stdio: ['ignore', 'inherit', 'inherit'] }).status === 0;
export function snapGuard(c: Ctx, label: string) {
  const part = activePart(c) ?? die('no active run', 4), j = journal(c, part);
  j.guards.push(label);
  j.guardResults[label] = null;
  save(c, j);
  if (!guardRun('snapshot', label)) die('guard snapshot failed: stop', 1);
}
export function guardCompare(c: Ctx, label: string): boolean {
  const part = activePart(c) ?? die('no active run', 4), j = journal(c, part);
  if (!j.guards.includes(label)) die('guard label not journaled', 4);
  const okay = guardRun('compare', label);
  j.guardResults[label] = okay ? 'MATCH' : 'DIFF';
  save(c, j);
  return okay;
}

// ---- Part Q ---------------------------------------------------------------------------------------------------------------
const boundsOf = (p: Prof): Bounds => ({ root: realpathSync.native(p.dir), denied: [join(homedir(), '.codex'), join(homedir(), '.claude')] });
const optsOf = (c: Ctx, p: Prof) => ({ dataDir: dataOf(c, 'codex'), profileKey: PROFILE_KEY.codex, dir: realpathSync.native(p.codexHome), bounds: boundsOf(p) });
export function qInstall(c: Ctx) {
  const j = journal(c, 'codex'), p = profileOf(c, 'codex'), o = optsOf(c, p);
  const v = readJson<{ version: string }>(rawp(c, 'codex', 'version-pre.json'))?.version;
  if (v !== CODEX_VERSION) die('the Codex version is not the one under test: stop', 3);
  const offer = codexMcpOffer(p.codexHome, v, readManifest(o.dataDir), [CODEX_VERSION]); // the spike's explicit list, never MCP_VERIFIED
  if (offer.state !== 'absent') die('the MCP offer is ' + offer.state + ': refused', 3);
  step(c, j, 'install-intent');
  j.entry = installMcp(o, mcpPlan(o), ACCESS);
  step(c, j, 'installed');
  if (registered(j.entry, o.dataDir) !== 'yes') die('the entry is not registered after install: stop', 5);
}
const configNow = (c: Ctx, p: Prof) => regular(c.profilesBase, join(p.codexHome, 'config.toml'));
const configOriginal = (c: Ctx) => { const b = readJson<{ existed: boolean; b64?: string }>(rawp(c, 'codex', 'backup', 'config.json')) ?? die('missing config backup', 4); return b.existed ? Buffer.from(b.b64!, 'base64') : null; };
const sameBytes = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));
/** Searches `codex mcp get xaibo --json` output for the exact command and args of the entry (its shape is unverified). */
export function qParse(c: Ctx, exit: number) {
  const j = journal(c, 'codex'), out = regular(c.rawBase, rawp(c, 'codex', 'parse.out'), 1 << 20)?.toString('utf8') ?? '';
  const want = { command: mcpCommand(dataOf(c, 'codex')), args: ['--registration', j.entry?.registration] };
  let d: unknown;
  try { d = JSON.parse(out); } catch { d = null; }
  const seen = (x: unknown): boolean => typeof x === 'object' && x !== null && ((x as Record<string, unknown>).command === want.command && isDeepStrictEqual((x as Record<string, unknown>).args, want.args) || Object.values(x).some(seen));
  put(rawp(c, 'codex', 'parse.json'), JSON.stringify({ exit, match: seen(d) }));
}
/** GC-2 e3: start P's exit, recorded by run.sh before it is judged; only 0 lets the stream count. */
export const qExit = (c: Ctx, exit: number) => put(rawp(c, 'codex', 'p-exit.json'), JSON.stringify({ exit }));
export function qRemove(c: Ctx) {
  const j = journal(c, 'codex'), p = profileOf(c, 'codex');
  if (!j.entry) die('nothing installed', 4);
  step(c, j, 'remove-intent');
  revert(j.entry, { dataDir: dataOf(c, 'codex'), bounds: boundsOf(p) }); // revokes the grant first (T09a)
  const regs = readGrants(dataOf(c, 'codex'));
  put(rawp(c, 'codex', 'removal.json'), JSON.stringify({ bytesEqual: sameBytes(configNow(c, p), configOriginal(c)), grantGone: !!regs && !regs.some((g) => g.id === j.entry!.registration) }));
  step(c, j, 'removed');
}
export function qArgv(c: Ctx): string[] {
  const proj = realpathSync.native(c.project);
  return ['/bin/sh', '-c', '[ "$(pwd -P)" = "$1" ] || exit 99; shift; exec "$@"', 'sh', proj, 'codex', 'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '-C', proj, PROMPT_Q];
}
/** Review #3: start A's helpers run in their own process group, behind the launch gate (journal: raw/codex/a-pids.json). */
// ps lstart, e.g. 'Tue Dec  9 02:25:47 2026': whole field, real names and ranges (as s8 waitsup r6-1)
export const LSTART = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( [1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d \d{4}$/;
export const lstartOf = (pid: number): string | null => { const q = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }); return !q.error && q.status === 0 ? q.stdout.trim() : null; };

// ---- launch handshake (J-Q claude, Codex second fix-check 2 and 3) ------------------------------------------------------------------
/** The gate: a detached shell waits on fd 3 (a pipe whose write end only the collector holds) and execs the command only after reading
 *  "go"; EOF (the collector died or refused) exits 70 and the command never runs. fd 3 is closed in the command. As src/service/spawn.ts's
 *  liveness wrapper, copied, not imported (different semantics). */
export const GATE = 'IFS= read -r go <&3 && [ "$go" = go ] && exec "$@" 3<&-; exit 70';
/** One launch in a journal: the intent (command) before the spawn; then the gate's pid (= its process group, detached) and start time.
 *  lstart null: never identified, so never told to go. Legacy records ({pid, lstart}) read the same way. */
export interface Launch { cmd?: string[]; pid?: number; pgid?: number; lstart?: string | null }
const errno = (f: () => void) => { try { f(); return null; } catch (e) { return (e as NodeJS.ErrnoException).code ?? 'error'; } };
/** The whole process group is gone (kill -0 -pgid answers ESRCH), polled until ms; any other answer counts as present (fail closed). */
export async function groupGone(pgid: number, ms = 5000): Promise<boolean> {
  for (const until = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 50))) {
    if (errno(() => process.kill(-pgid, 0)) === 'ESRCH') return true;
    if (Date.now() >= until) return false;
  }
}
/** Codex fifth fix-check: lets go of a child the collector abandons (its journal record stays): every stdio stream destroyed, listeners
 *  removed, the handle unref'd, so nothing keeps this process alive and run.sh reaches recovery. */
export function release(child: ChildProcess) {
  for (const s of child.stdio) s?.destroy();
  child.removeAllListeners();
  child.unref();
}
/** Starts cmd behind the gate: the intent is journaled, the gate spawned (detached), its pid, group and start time journaled, and only then
 *  "go" is written. When the identity or the journal write fails the gate is closed without "go" (the command never runs), its exit awaited
 *  and its group verified gone; the run stops (5), the record stays for recovery. ident: test seam for the start-time probe. */
export async function gated(cmd: string[], o: { env: Record<string, string>; cwd: string; stdin: 'pipe' | 'ignore'; journal: string; ident?: (pid: number) => string | null }): Promise<{ child: ChildProcess; lstart: string }> {
  const recs = readJson<Launch[]>(o.journal) ?? [], i = recs.length;
  recs.push({ cmd });
  put(o.journal, JSON.stringify(recs)); // before the spawn: an intent without a pid is a launch that never got "go"
  const child = spawn('/bin/sh', ['-c', GATE, 'sh', ...cmd], { env: o.env, cwd: o.cwd, detached: true, stdio: [o.stdin, 'pipe', 'ignore', 'pipe'] });
  child.on('error', () => { /* no pid: nothing ran */ });
  const pid = child.pid, gate = child.stdio[3] as Writable | null;
  if (!pid || !gate) { gate?.destroy(); return die('a launch could not be started (nothing ran)', 5); }
  gate.on('error', () => { /* the gate exited */ });
  const exited = new Promise((r) => child.once('exit', r));
  let ok = false;
  try {
    const l = (o.ident ?? lstartOf)(pid);
    recs[i] = { cmd, pid, pgid: pid, lstart: l && LSTART.test(l) ? l : null };
    put(o.journal, JSON.stringify(recs));
    ok = !!recs[i]!.lstart;
  } catch { /* refused below */ }
  if (!ok) {
    gate.end(); // EOF without "go": the shell exits 70 without exec'ing
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    release(child); // a gate that did not exit is never waited for beyond the bound
    if (!await groupGone(pid)) die('a launch that never ran still has a live process group: stop', 1);
    return die('a launch could not be identified or journaled: it never ran', 5);
  }
  gate.end('go\n');
  return { child, lstart: recs[i]!.lstart! };
}
/** J-Q (jq.ts, jq-claude.ts): the journal the next exchanges record their launches in (endOwned ends them). */
let ownedFile: string | null = null;
export const ownTo = (f: string) => { ownedFile = f; };
/** Ends start A's recorded process groups that still run (same pid AND start time), fail closed when one cannot be identified or ended. */
export async function endA(c: Ctx) { await endOwned(rawp(c, 'codex', 'a-pids.json')); }
/** Every launch in a journal: an intent without a pid never got "go" (the command cannot have started); an identified one is ended by pid +
 *  start time (endRecords); for every launch with a pid the whole group must then be gone (polled, fail closed, record kept). */
export async function endOwned(f: string, ident: (pid: number) => string | null = lstartOf) {
  const recs = existsSync(f) ? readJson<Launch[]>(f) ?? die('a launch journal is unreadable: stop', 5) : [];
  if (!Array.isArray(recs)) die('a launch journal is damaged: stop', 5);
  for (const r of recs) {
    if (typeof r !== 'object' || r === null) die('a start A record is damaged: stop', 5);
    if (r.pid === undefined) continue;
    if (!Number.isInteger(r.pid) || r.pid <= 1 || (r.pgid !== undefined && r.pgid !== r.pid)) die('a start A record is damaged: stop', 5);
    if (typeof r.lstart === 'string') await endRecords([{ pid: r.pid, lstart: r.lstart }], ident);
    else if (r.lstart !== null) die('a start A record is damaged: stop', 5);
    if (!await groupGone(r.pid)) die('a launched process group is still present: stop', 1);
  }
}
/** Codex third fix-check 1: a process group is signalled ONLY while its leader is alive with the journaled start time (a live leader keeps
 *  its pgid from being reused), rechecked immediately before each signal; false (nothing sent) when the leader is gone, reused or cannot be
 *  identified: a group is never signalled by number alone. */
export function signalGroup(pid: number, lstart: string, sig: NodeJS.Signals, ident: (pid: number) => string | null = lstartOf): boolean {
  if (!LSTART.test(lstart) || ident(pid) !== lstart) return false;
  try { process.kill(-pid, sig); return true; } catch { return false; }
}
/** endOwned's identified launches: SIGTERM, then SIGKILL, each sent only through signalGroup (the leader alive with its start time); then
 *  the whole group must be gone (polled 5 s; zombies answering EPERM count as present). A leader gone, reused or unidentifiable is never
 *  signalled: the group is only waited for, and a group still present at the deadline stops (1) with the record kept. */
export async function endRecords(recs: { pid: number; lstart: string }[], ident: (pid: number) => string | null = lstartOf) {
  for (const { pid, lstart } of recs) {
    if (!Number.isInteger(pid) || pid <= 1 || typeof lstart !== 'string' || !LSTART.test(lstart)) die('a start A record is damaged: stop', 5);
    for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
      if (await groupGone(pid, 0) || !signalGroup(pid, lstart, sig, ident)) break;
      await groupGone(pid, 5000);
    }
    if (!await groupGone(pid, 5000)) die('a start A group is still present and its leader is not identifiably ours (never signalled by number): stop', 1);
  }
}
/** tail (J-Q fix-check): stdout bytes after the last newline, never parsed into a frame; part Q ignores it, jq judges it. */
export interface Exchange { frames: unknown[]; code: number | null; signal: string | null; tail: string }
/** mid (J-Q offline revoke): when the frame with id `after` arrives, run() and then write `input` (the client stays initialized). */
export async function exchange(sb: string, shim: string, id: string, cwd: string, home: string, input: string, closeAfter: number | null,
  mid?: { after: number; run: () => void; input: string }): Promise<Exchange> {
  // Codex second fix-check 3: the helper runs only after its launch is journaled (the gate); a failed identity stops before it ever runs
  const { child } = await gated(['/usr/bin/sandbox-exec', '-f', sb, shim, '--registration', id], { cwd, env: { PATH: '/usr/bin:/bin', HOME: home, TMPDIR: join(home, '..', 'tmp') },
    stdin: 'pipe', journal: ownedFile ?? die('start A could not record its helper process', 5) });
  return new Promise((resolve) => {
    const frames: unknown[] = [];
    let buf = '';
    // the deadline: SIGTERM through the child's handle (a no-op once it has been reaped, never a number); a helper still there 5 s later is
    // abandoned (fifth fix-check: released, its record kept, the exchange judged malformed since it has no exit) so the collector can exit
    let abandon: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      abandon = setTimeout(() => { release(child); resolve({ frames, code: null, signal: null, tail: buf }); }, 5000);
    }, 30_000);
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let f: unknown = null;
        try { f = JSON.parse(buf.slice(0, i)); } catch { /* recorded as null */ }
        frames.push(f);
        if (mid && (f as { id?: unknown } | null)?.id === mid.after) { mid.run(); child.stdin!.write(mid.input); }
        if (closeAfter !== null && (f as { id?: unknown } | null)?.id === closeAfter) child.stdin!.end();
      }
    });
    child.stdin!.on('error', () => { /* the helper may close first */ });
    child.on('close', (code, signal) => { clearTimeout(timer); clearTimeout(abandon); resolve({ frames, code, signal, tail: buf }); });
    child.stdin!.write(input);
    if (closeAfter === null) child.stdin!.end();
  });
}
export const UP = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'v1cq', version: '1' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sessions', arguments: {} } }].map((m) => JSON.stringify(m)).join('\n') + '\n';
export const controls = (sb: string): Control => {
  const k = (kind: string) => spawnSync('/usr/bin/sandbox-exec', ['-f', sb, process.execPath, CONTROL, kind], { stdio: 'ignore', timeout: 20_000 }).signal === 'SIGKILL';
  return { tcp: k('tcp'), dns: k('dns') };
};
/** H3-b: start A without an agent. The deployed shim, same args, under ONE combined profile (in-profile's real-root deny rules for
 *  codex-a + audit.sb's network rules); TCP/DNS controls before and after; quiet baseline = the malformed exchange (exit 1, not killed). */
export async function qAudit(c: Ctx) {
  const j = journal(c, 'codex'), p = profileOf(c, 'codex'), dataDir = dataOf(c, 'codex');
  const deny = regular(c.profilesBase, join(p.dir, 'sandbox.sb'), 1 << 20) ?? die('no in-profile sandbox profile for codex-a', 4);
  const sb = rawp(c, 'codex', 'audit-combined.sb');
  put(sb, withAuditNet(deny.toString('utf8'), readFileSync(AUDIT, 'utf8')));
  const id = createGrant(dataDir, { client: { agent: 'codex', profile: PROFILE_KEY.codex } }).id;
  j.auditGrant = id;
  step(c, j, 'audit-grant');
  updateGrant(dataDir, id, 1, ACCESS);
  const shim = mcpCommand(dataDir), cwd = realpathSync.native(c.project);
  ownedFile = rawp(c, 'codex', 'a-pids.json');
  const before = controls(sb);
  const quiet = await exchange(sb, shim, id, cwd, p.home, 'this is { not json\n', null);
  const up = await exchange(sb, shim, id, cwd, p.home, UP, 3);
  const after = controls(sb);
  dropGrant(dataDir, id);
  step(c, j, 'audit-done');
  put(rawp(c, 'codex', 'audit.json'), JSON.stringify({ before, after, quiet: quiet.code === 1 && quiet.signal === null, ...qAuditOf(up) }));
}
/** GC-2 e4: the complete exchange is judged before it is reduced (jq-criteria's judgeExchange: exactly one result for each id 1..3, no
 *  duplicate, extra or malformed frame, no stdout tail); list and refs only from a valid one. */
export const qAuditOf = (up: Exchange) => { const x = judgeExchange(up, []); return { exchangeValid: x.valid, list: x.list, refs: x.refs, exit: x.exit }; };
const LOOP = /^(127\.\d+\.\d+\.\d+|\[::1\]|::1|localhost)$/;
/** One lsof -i listing (header line first): any socket name with a non-loopback endpoint. Shared with t11.ts's sampler. */
export const lsofNonLoopback = (out: string) => out.split('\n').slice(1).some((line) => {
  const name = line.trim().split(/\s+/).slice(8).join(' ');
  return !!name && [...name.matchAll(/([^\s>-]+):(\d+|\*)/g)].some((m) => !LOOP.test(m[1]!));
});
/** C-Q4s (supplementary): samples the deployed server's sockets every 100 ms during start P; records only "non-loopback seen". */
export async function lsof(c: Ctx, seconds: number) {
  const server = join(dataOf(c, 'codex'), 'integrations', 'bin', 'xaibo-mcp-server');
  let samples = 0, nonLoopback = false, stop = false;
  process.on('SIGTERM', () => { stop = true; });
  for (const until = Date.now() + seconds * 1000; !stop && Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const pids = (spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout ?? '').split('\n').map((l) => l.trim())
      .filter((l) => l.slice(l.indexOf(' ') + 1).startsWith(server)).map((l) => l.split(' ')[0]!);
    if (!pids.length) continue;
    samples++;
    if (lsofNonLoopback(spawnSync('/usr/sbin/lsof', ['-a', '-n', '-P', '-i', '-p', pids.join(',')], { encoding: 'utf8' }).stdout ?? '')) nonLoopback = true;
  }
  put(rawp(c, 'codex', 'lsof.json'), JSON.stringify({ samples, nonLoopback }));
}

// ---- Part C1 --------------------------------------------------------------------------------------------------------------
export const absPath = (PATH: string) => PATH.split(':').filter((x) => isAbsolute(x)).join(':');
/** The production CLI contract of the plugin route (adapters/claude/setup.ts cli()): env -i, HOME = TMPDIR parent = cwd = cli-home. */
export function c1Argv(c: Ctx, kind: 'add' | 'remove' | 'prompt', claude: string, PATH: string): string[] {
  const j = journal(c, 'claude'), p = profileOf(c, 'claude'), cli = realpathSync.native(join(dataOf(c, 'claude'), 'integrations', 'cli-home'));
  if (!isAbsolute(claude) || !statSync(claude).isFile()) die('claude must be an absolute path to a file', 2);
  const cwdCheck = (dir: string) => ['/bin/sh', '-c', '[ "$(pwd -P)" = "$1" ] || exit 99; shift; exec "$@"', 'sh', dir];
  if (kind === 'prompt') return [...cwdCheck(realpathSync.native(c.project)), claude, '-p', PROMPT_C, '--output-format', 'stream-json', '--verbose', '--allowedTools', 'mcp__xaibo__sessions'];
  const env = ['/usr/bin/env', '-i', 'PATH=' + absPath(PATH), 'HOME=' + cli, 'TMPDIR=' + join(cli, 'tmp'), 'CLAUDE_CONFIG_DIR=' + p.claudeConfig,
    'DISABLE_AUTOUPDATER=1', 'DISABLE_TELEMETRY=1', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1'];
  const args = kind === 'add' ? ['mcp', 'add', '--scope', 'user', 'xaibo', '--', mcpCommand(dataOf(c, 'claude')), '--registration', j.grant ?? die('no grant', 4)] : ['mcp', 'remove', '--scope', 'user', 'xaibo'];
  return [...cwdCheck(cli), ...env, claude, ...args];
}
const isBackupName = (rel: string) => /backup|\.bak$/i.test(rel.split('/').at(-1) ?? '');
export function op(c: Ctx, name: string, exit: number, before: string) {
  const j = journal(c, 'claude'), prev = loadSnap(c, before), cur = snap(c, name);
  const changes = (Object.keys(cur) as Tree[]).flatMap((t) => diffInv(t, prev[t] ?? {}, cur[t]));
  const json = changes.filter((x) => x.kind !== 'deleted' && x.rel.endsWith('.json') && !isBackupName(x.rel));
  const rec: Record<string, unknown> = { exit, changes, keys: json.length === 1 ? keyDiff(snapBytes(c, before, json[0]!), snapBytes(c, name, json[0]!)) : null };
  if (name === 'remove') {
    const s0 = loadSnap(c, 's0'), vs = (Object.keys(cur) as Tree[]).flatMap((t) => diffInv(t, s0[t], cur[t]));
    const js = vs.filter((x) => x.rel.endsWith('.json'));
    rec.equalS0 = vs.length === 0;
    rec.sameParse = vs.length > 0 && vs.every((x) => x.rel.endsWith('.json')) && js.every((x) => { const a = parse(snapBytes(c, 's0', x)), b = parse(x.kind === 'deleted' ? null : snapBytes(c, name, x)); return a !== undefined && isDeepStrictEqual(a, b); });
    rec.keys = js.length === 1 ? keyDiff(snapBytes(c, 's0', js[0]!), js[0]!.kind === 'deleted' ? null : snapBytes(c, name, js[0]!)) : null;
  }
  put(rawp(c, 'claude', 'op-' + name + '.json'), JSON.stringify(rec));
  step(c, j, 'op-' + name);
}
/** Case precondition (each from S0 restored): a synthetic foreign entry, or one changed value of our own entry, in the file add wrote. */
export function seedCase(c: Ctx, kind: 'foreign' | 'change') {
  const j = journal(c, 'claude'), p = profileOf(c, 'claude');
  const from = readJson<{ changes: Change[] }>(rawp(c, 'claude', 'op-' + (kind === 'foreign' ? 'add' : 'add2') + '.json'));
  const files = (from?.changes ?? []).filter((x) => x.tree === 'profile' && x.kind !== 'deleted' && x.rel.endsWith('.json') && !isBackupName(x.rel));
  if (files.length !== 1) die('no single file to seed: case not run', 6);
  const f = noLinks(c.profilesBase, join(p.home, files[0]!.rel)), d = parse(regular(c.profilesBase, f));
  if (typeof d !== 'object' || d === null || Array.isArray(d)) die('the target is not a JSON object: case not run', 6);
  const doc = d as Record<string, Record<string, Record<string, unknown>>>;
  if (kind === 'foreign') doc.mcpServers = { ...(doc.mcpServers ?? {}), xaibo: { type: 'stdio', command: '/usr/bin/true', args: [], env: {} } };
  else {
    const e = doc.mcpServers?.xaibo ?? die('our entry is missing: case not run', 6);
    e.args = [...(Array.isArray(e.args) ? e.args : []), '--changed'];
  }
  writeFileSync(f, JSON.stringify(doc, null, 2) + '\n', { mode: lstatSync(f).mode & 0o777 });
  snap(c, kind === 'foreign' ? 'f0' : 'x0');
  step(c, j, 'seed-' + kind);
}
export function control(c: Ctx, phase: 'before' | 'after', kind: 'tcp' | 'dns' | 'quiet', exit: number) {
  const f = rawp(c, 'claude', 'controls.json'), cur = readJson<Record<string, unknown>>(f) ?? {};
  put(f, JSON.stringify({ ...cur, [kind === 'quiet' ? 'quiet' : phase + '-' + kind]: kind === 'quiet' ? exit === 0 : exit === 137 }));
}

// ---- finish / recover / reduce --------------------------------------------------------------------------------------------
/** Called only after run.sh's cleanup and fail-closed wait. Measures the production removal first when it was not, then restores
 *  anything still differing (emergency: the run gives no pass), drops every grant, compares every journaled guard label, and clears
 *  the active marker only when everything matched its recorded original. */
export async function finish(c: Ctx, recovering = false): Promise<boolean> {
  const part = activePart(c);
  if (!part) return true;
  if (part === 'codex') await endA(c); // review #3: before any write
  const j = journal(c, part);
  if (recovering) j.recovered = true;
  const dataDir = dataOf(c, part);
  if (!j.finished) {
    if (part === 'codex' && existsSync(rawp(c, 'codex', 'backup', 'config.json'))) { // no backup: refused before any change
      if (j.entry && !j.steps.includes('removed')) { try { if (registered(j.entry, dataDir) === 'yes') qRemove(c); } catch { /* emergency below */ } }
      const p = profileOf(c, 'codex'), orig = configOriginal(c);
      if (!sameBytes(configNow(c, p), orig)) {
        j.emergency = true;
        const f = noLinks(c.profilesBase, join(p.codexHome, 'config.toml'));
        if (orig) writeFileSync(f, orig, { mode: 0o600 }); else rmSync(f, { force: true });
        if (!sameBytes(configNow(c, p), orig)) die('restore mismatch: config.toml differs from its original', 5);
      }
    } else if (part === 'claude' && existsSync(rawp(c, 'claude', 'inv-s0.json')) && restoreS0(c)) j.emergency = true;
    save(c, j);
  }
  for (const g of existsSync(dataDir) ? readGrants(dataDir) ?? [] : []) dropGrant(dataDir, g.id);
  if (existsSync(rawp(c, part, 'proj-s0.json'))) put(rawp(c, part, 'proj-end.json'), JSON.stringify(inventory(c.project)));
  let cred: boolean | undefined; // E1 (V1C-CL): a credential-named entry differs between S0 and end (metadata and mtime markers, GC-2 e1)
  if (part === 'codex' && existsSync(rawp(c, part, 'codex-home-s0.json'))) {
    const end = inventory(noLinks(c.profilesBase, profileOf(c, 'codex').codexHome), () => true, CODEX_HOME_CAP), s0 = readJson<Inv>(rawp(c, part, 'codex-home-s0.json'));
    put(rawp(c, part, 'codex-home-end.json'), JSON.stringify(end));
    if (s0) cred = diffInv('codex-home', s0, end).some((x) => CREDENTIAL.test(x.rel));
  }
  let okay = true;
  for (const label of j.guards) okay = guardCompare(c, label) && okay;
  const after = journal(c, part);
  after.recovered = j.recovered;
  if (cred !== undefined) after.credentialChanged = cred;
  save(c, after);
  if (!okay) return false; // review #6: the data dir and the active marker stay for recover and review
  if (removeKeeping(c.rawBase, dataDir)) { // GC-2 e2; E1 (V1C-CL): a kept credential file is a credential change too
    after.credentialChanged = true;
    save(c, after);
    process.stderr.write('block: credential-named files were kept in the raw data dir (never deleted by the run): review, then delete them yourself\n');
  }
  rmSync(rawp(c, 'active'), { force: true });
  return true;
}
export function done(c: Ctx, part: Part) { const j = journal(c, part); j.finished = true; save(c, j); }

const bounded = (c: Ctx, f: string) => { const p = rawp(c, ...f.split('/')); if (!existsSync(p)) return { text: null, truncated: false }; const st = lstatSync(p);
  return !st.isFile() ? { text: null, truncated: false } : st.size > 64 << 20 ? { text: null, truncated: true } : { text: readFileSync(p, 'utf8'), truncated: existsSync(p + '.truncated') }; };
export function load(c: Ctx): { q: QCaptures | null; c1: C1Captures | null } {
  const j = (part: Part) => readJson<Journal>(rawp(c, part, 'journal.json'));
  const rj = <T>(part: Part, f: string) => readJson<T>(rawp(c, part, f));
  const ver = (part: Part) => { const a = rj<{ version: string }>(part, 'version-pre.json')?.version, b = rj<{ version: string }>(part, 'version-post.json')?.version; return a && a === b ? a : null; };
  const qj = j('codex'), cj = j('claude');
  const q: QCaptures | null = qj && {
    version: ver('codex'), parse: rj('codex', 'parse.json'), pexit: rj<{ exit: number }>('codex', 'p-exit.json')?.exit ?? null, stream: bounded(c, 'codex/p.jsonl').text, truncated: bounded(c, 'codex/p.jsonl').truncated,
    expected: rj<string[]>('codex', 'expected.json') ?? [], removal: rj('codex', 'removal.json'), lsof: rj('codex', 'lsof.json'), audit: rj('codex', 'audit.json'),
    guards: qj.guardResults, recovered: !!qj.recovered || !qj.finished, emergency: !!qj.emergency,
    projectChanged: !isDeepStrictEqual(rj('codex', 'proj-s0.json'), rj('codex', 'proj-end.json')) };
  const opf = (n: string) => rj<NonNullable<C1Captures['add']>>('claude', 'op-' + n + '.json');
  const ct = rj<Record<string, boolean>>('claude', 'controls.json');
  const c1: C1Captures | null = cj && {
    version: ver('claude'), add: opf('add'), remove: opf('remove') as C1Captures['remove'], foreign: opf('foreign'), changed: opf('changed'),
    others: ['add2', 'optadd', 'optremove'].map(opf).filter((x): x is NonNullable<typeof x> => !!x),
    controls: ct && { before: { tcp: !!ct['before-tcp'], dns: !!ct['before-dns'] }, after: { tcp: !!ct['after-tcp'], dns: !!ct['after-dns'] }, quiet: !!ct.quiet },
    optional: cj.steps.includes('optional') ? (({ text, truncated }) => ({ stream: text, truncated }))(bounded(c, 'claude/a.out')) : null, expected: rj<string[]>('claude', 'expected.json') ?? [],
    guards: cj.guardResults, recovered: !!cj.recovered || !cj.finished, emergency: !!cj.emergency };
  return { q, c1 };
}
export function reduce(c: Ctx) {
  const { q, c1 } = load(c);
  const rows = [...(q ? evaluateQ(q) : []), ...(c1 ? evaluateC1(c1) : [])];
  noLinks(REPO, EVIDENCE);
  mk(dirname(EVIDENCE));
  writeFileSync(EVIDENCE, JSON.stringify({ block: 'v1c-mcp-q', record: 'H r5', versions: { codex: q?.version ?? null, claude: c1?.version ?? null }, rows }, null, 2) + '\n');
  for (const r of rows) console.log([r.part, r.criterion, r.result, r.reason, r.file ?? '-', (r.paths ?? []).join(',') || '-'].join('\t'));
}

if (import.meta.main) {
  const [cmd = '', a = '', b = '', d = ''] = process.argv.slice(2);
  if (Object.keys(process.env).some((k) => k.startsWith('XAIBO_V1CQ_'))) { process.stderr.write('block: test overrides (XAIBO_V1CQ_*) are refused in the live block\n'); process.exit(3); } // review #1
  const c = ctx({});
  const part = (s: string): Part => (s === 'codex' || s === 'claude' ? s : die('part: codex or claude'));
  const int = (s: string) => (/^-?\d+$/.test(s) ? Number(s) : die('exit code expected'));
  const nul = (xs: string[]) => process.stdout.write(xs.join('\0') + '\0');
  try {
    if (cmd === 'init') await init(c, part(a));
    else if (cmd === 'version') version(c, part(a), b === 'post' ? 'post' : 'pre');
    else if (cmd === 'snap-guard') snapGuard(c, a);
    else if (cmd === 'guard-compare') { if (!guardCompare(c, a)) process.exitCode = 1; }
    else if (cmd === 'q-install') qInstall(c);
    else if (cmd === 'q-parse') qParse(c, int(a));
    else if (cmd === 'q-exit') qExit(c, int(a));
    else if (cmd === 'q-remove') qRemove(c);
    else if (cmd === 'q-audit') await qAudit(c);
    else if (cmd === 'q-argv') nul(qArgv(c));
    else if (cmd === 'lsof') await lsof(c, int(a));
    else if (cmd === 'c1-argv') nul(c1Argv(c, a === 'add' || a === 'remove' || a === 'prompt' ? a : die('add|remove|prompt'), b, process.env.PATH ?? ''));
    else if (cmd === 'op') op(c, /^[a-z0-9]+$/.test(a) ? a : die('bad op name'), int(b), /^[a-z0-9]+$/.test(d) ? d : die('bad snapshot name'));
    else if (cmd === 'restore-s0') restoreS0(c);
    else if (cmd === 'seed') seedCase(c, a === 'foreign' || a === 'change' ? a : die('foreign|change'));
    else if (cmd === 'control') control(c, a === 'after' ? 'after' : 'before', b === 'tcp' || b === 'dns' || b === 'quiet' ? b : die('tcp|dns|quiet'), int(d));
    else if (cmd === 'step') step(c, journal(c, activePart(c) ?? die('no active run', 4)), /^[a-z0-9-]+$/.test(a) ? a : die('bad step'));
    else if (cmd === 'done') done(c, part(a));
    else if (cmd === 'finish' || cmd === 'recover') { if (!await finish(c, cmd === 'recover')) process.exitCode = 1; }
    else if (cmd === 'active') console.log(activePart(c) ?? '');
    else if (cmd === 'reduce') reduce(c);
    else die('usage: see the header of spikes/v1c-mcp-q/block.ts');
  } catch (e) {
    if (!(e instanceof BlockError)) throw e;
    process.stderr.write('block: ' + e.message + '\n');
    process.exitCode = e.code;
  }
}
