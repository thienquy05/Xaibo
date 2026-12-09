// V1C record K r2.1 (J-D discovery, D-C-10): the collector behind  bash spikes/v1c-mcp-q/run.sh discover gemini|agy|claude. Facts only:
// where each agent writes and loads a user-scope MCP server, no product code, no enablement. Commands (one per call, run.sh drives the order):
//   init <agent>                                   journal + active marker before any change; synthetic data dir, store, packaged helpers
//   version <agent> a|b pre|post | snap-guard|guard-compare <label> | control <agent> r|l before|after tcp|dns|quiet <exit> | waitsup <agent> a|b
//   Step R (fresh <agent>-b profile, no credentials, no model call):
//     r-snap <agent> <layout> | r-op <agent> <layout> add|remove <exit> | r-exit <agent> <layout> <exit> | r-restore <agent> <layout>
//   Step L (signed-in <agent>-a profile):
//     l-snap <agent> | l-sole <agent> <trial> | l-grant <agent> <trial> | l-plan <trial> | l-place <trial> | l-probe   (plan/place/probe: Gemini)
//     l-check <agent> <trial> | l-op <agent> <trial> <name> <exit> | l-prompt <agent> <trial> p1|p2 <exit> | l-blocked <agent> <trial> | l-end <agent> <trial>
//     l-allow agy <trial>   (agy's exact-tool allowance is a settings rule, written only after a blocked first stream)
//   market <trial> (Claude C2 plugin dir) | argv <agent> <kind> <trial> [claude] | watch <agent> <trial> p1|p2 <seconds>
//   done <agent> | finish | recover | active | reduce
// Reuses block.ts (record H r5): noLinks confinement from a trusted ancestor, complete bounded inventories, journal before mutation,
// backups of non-credential files only, fail-closed waits, guard labels. Credential-named files are never copied, overwritten or deleted;
// one that changes stops the restore after everything else was put back (the owner is told). Raw stays in the git-ignored .cache (0700/0600);
// reduce writes numberless rows only. Spike code: never imported by src/.
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, copyFileSync, existsSync, fstatSync, lchmodSync, lstatSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants as osc } from 'node:os';
import { dirname, isAbsolute, join, normalize, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { mcpCommand, type McpAccess } from '../../src/service/integrations/mcp.ts';
import { openStore } from '../../src/service/store/db.ts';
import { createGrant, dropGrant, updateGrant } from '../../src/service/mcp-grants.ts';
import { readGrants } from '../../src/mcp/grants.ts';
import { BlockError, LSTART, PROMPT_C, absPath, activePart, ctx, deploy, die, diffInv, guardRun, inventory, keyDiff, mk, noLinks, put, readJson, type Ctx, type Entry, type Inv } from './block.ts';
import { evaluateDiscover, fileShape, isBackup, parseDStream, type Ctl, type DAgent, type DCaptures, type DChange, type DOp, type DTree, type Hit, type LTrial, type Prompt, type RTrial } from './discover-criteria.ts';

const REPO = join(import.meta.dirname, '..', '..');
const EVIDENCE = join(import.meta.dirname, 'evidence', 'v1c-mcp-q-discover.json');
export const AGENTS_D = ['gemini', 'agy', 'claude'] as const;
/** D-C-11 (owner 2026-12-09): Claude's first C2 trial made no call with PROMPT_C; the retry names the exact plugin tool (still no approval flag). */
export const PROMPT_CN = 'Call the MCP tool mcp__plugin_xaibo-mcp_xaibo__sessions once, then reply with the single word OK.';
export const LAYOUTS: Record<DAgent, string[]> = { gemini: ['default', 'unset', 'custom'], agy: ['default'], claude: ['mcp-json', 'plugin-json'] };
export const TRIALS: Record<DAgent, string[]> = { gemini: ['dot-gemini', 'cli-root', 'probe'], agy: ['agy'], claude: ['mcp-json', 'plugin-json'] };
/** Gemini, signed-in default layout (GEMINI_CLI_HOME = HOME): <HOME>/.gemini/settings.json (= <GEMINI_CLI_HOME>/.gemini/settings.json) and
 *  <GEMINI_CLI_HOME>/settings.json; record K [L1]. */
export const GEMINI_CANDS: Record<string, string> = { 'dot-gemini': '.gemini/settings.json', 'cli-root': 'settings.json' };
const PROJECT_FILES = ['.mcp.json', '.gemini/settings.json', '.claude/settings.json', '.claude/settings.local.json'];
export const DCRED = /credential|creds|oauth|auth\.json|token|keychain|\.key$/i; // block's CREDENTIAL plus Gemini's oauth_creds.json
const MARKER = '.xaibo-v1cq-discover'; // in <agent>-b: created by in-profile after this part's init, so fresh
const BIG = { entries: 200_000, bytes: 2 * 1024 ** 3 }; // signed-in homes: complete inventory, larger budget (as codex-a, owner 2026-12-09)
const SMALL = 1 << 20;
export const PROFILE = (a: DAgent) => 'v1cq-' + a;
const IN_PROFILE = join(REPO, 'spikes', 'shared', 'in-profile.sh');
export const CAP_BYTES = 8 << 20; // per capture file (ulimit -f), as the block parts
const REQ_CAP = 16 << 20; // a required configuration source over this cannot be read completely: the step is refused
/** Review #7: configuration sources an agent may read registrations from; each must read and parse completely or the step is refused. */
const CONFIG_NAMES = new Set(['settings.json', 'settings.local.json', '.claude.json', 'mcp_config.json', 'known_marketplaces.json', 'installed_plugins.json', '.mcp.json', 'plugin.json', 'config.json']);
// Review #6: a DIFFERENT synthetic scope per registration, so the exact answer names the registration: A -> its two sessions, B -> its one,
// C is never granted (a returned C ref is a mismatch).
type Scope = 'A' | 'B';
const PKEY = 'v1cd-codex', FIX = '/tmp/xaibo-fixture/v1cd-';
const REPOS = { A: FIX + 'a/.git', B: FIX + 'b/.git', C: FIX + 'c/.git' } as const;
const SCOPE: Record<DAgent, Record<string, Scope>> = { gemini: { 'dot-gemini': 'A', 'cli-root': 'B' }, agy: { agy: 'A' }, claude: { 'mcp-json': 'A', 'plugin-json': 'B' } };
export const scopeOf = (k: Scope): McpAccess => ({ sessions: { profiles: [{ agent: 'codex', profile: PKEY }], projects: [{ kind: 'repo', key: REPOS[k] }] }, usage: [], control: false });
async function seedD(data: string): Promise<Record<keyof typeof REPOS, string[]>> {
  const { db } = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, 'codex', '/tmp/xaibo-fixture/v1cd-profile', 'default')").run(PKEY);
  const ins = db.prepare('INSERT INTO sessions (agent, profile_id, native_session_id, cwd, repo_key, worktree, last_activity) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const id = (n: string, repo: string, t: number) => 's' + Number(ins.run('codex', PKEY, n, dirname(repo), repo, dirname(repo), t).lastInsertRowid);
  const out = { A: [id('v1cd-a1', REPOS.A, 4000), id('v1cd-a2', REPOS.A, 3000)], B: [id('v1cd-b1', REPOS.B, 2000)], C: [id('v1cd-c1', REPOS.C, 1000)] };
  db.close();
  return out;
}
export const expectedOf = (c: Ctx, a: DAgent) => rj<Record<string, string[]>>(c, a, 'expected.json') ?? die('missing expected answers', 4);
type Slot = 'a' | 'b';
type Snap = Partial<Record<DTree, Inv>>;
interface Spec { root: string; base: string; descend: (rel: string) => boolean; cap?: { entries: number; bytes: number } }
const entries = <T>(o: Partial<Record<DTree, T>>) => Object.entries(o) as [DTree, T][];
const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const parse = (b: Buffer): unknown => { try { return JSON.parse(b.toString('utf8')); } catch { return undefined; } };

// ---- paths, profiles, journal ---------------------------------------------------------------------------------------------
export const dp = (c: Ctx, ...parts: string[]) => noLinks(c.rawBase, join(c.raw, 'discover', ...parts));
export const dataOf = (c: Ctx, a: DAgent) => dp(c, a, 'data');
const cliHome = (c: Ctx) => join(dataOf(c, 'claude'), 'integrations', 'cli-home');
const marketDir = (c: Ctx) => join(dataOf(c, 'claude'), 'integrations', 'claude-market');
export function profile(c: Ctx, a: DAgent | 'codex', slot: Slot) { // codex: t11.ts (its own -a profile, same sentinel rule)
  const dir = join(c.profiles, a + '-' + slot);
  noLinks(c.profilesBase, join(dir, '.xaibo-temp-profile'));
  if (!existsSync(join(dir, '.xaibo-temp-profile'))) die('not a disposable profile (no sentinel)', 3);
  return { dir, home: join(dir, 'home') };
}
export interface DJournal {
  agent: DAgent; steps: string[]; guards: string[]; guardResults: Record<string, 'MATCH' | 'DIFF' | null>; ids: Record<string, string>;
  rOpen?: string; rLast?: string; lOpen?: boolean; projectChanged?: boolean; finished?: boolean; recovered?: boolean; emergency?: boolean; credentialChanged?: boolean;
}
const jf = (c: Ctx, a: DAgent) => dp(c, a, 'journal.json');
export const djournal = (c: Ctx, a: DAgent): DJournal => readJson<DJournal>(jf(c, a)) ?? die('no journal for this agent', 4);
const save = (c: Ctx, j: DJournal) => put(jf(c, j.agent), JSON.stringify(j));
export const step = (c: Ctx, j: DJournal, s: string) => { j.steps.push(s); save(c, j); };
export const dactive = (c: Ctx): DAgent | null => {
  const f = dp(c, 'active'), s = existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
  return (AGENTS_D as readonly string[]).includes(s) ? s as DAgent : null;
};
const rj = <T>(c: Ctx, a: DAgent, f: string) => readJson<T>(dp(c, a, f));

export async function dinit(c: Ctx, a: DAgent) {
  if (dactive(c) || activePart(c)) die('an earlier run did not finish: run  bash spikes/v1c-mcp-q/run.sh recover  first', 4);
  if (existsSync(dp(c, a))) die('an earlier discover raw dir exists: review it, then delete .cache/spike-results/v1c-mcp-q/raw/discover/' + a, 3);
  profile(c, a, 'a');
  const b = join(c.profiles, a + '-b');
  noLinks(c.profilesBase, join(b, MARKER));
  if (existsSync(b) && !existsSync(join(b, MARKER))) die('an existing ' + a + '-b profile was not created by this part: step R needs a fresh one (tell Claude)', 3);
  noLinks(c.projectBase, join(c.project, 'x'));
  mk(c.project);
  mk(dp(c, a));
  const j: DJournal = { agent: a, steps: ['init-intent'], guards: [], guardResults: {}, ids: {} };
  save(c, j);
  put(dp(c, 'active'), a);
  const data = dataOf(c, a);
  mk(data);
  put(dp(c, a, 'expected.json'), JSON.stringify(await seedD(data)));
  deploy(c, data);
  if (a === 'claude') mk(join(cliHome(c), 'tmp'));
  put(dp(c, a, 'proj-s0.json'), JSON.stringify(inventory(c.project)));
  step(c, j, 'init');
}

// ---- checked trees, snapshots, restore --------------------------------------------------------------------------------------
/** Step R (slot b): the fresh home in full (+ the custom GEMINI_CLI_HOME root, or Claude's cli-home) and the project. Step L (slot a) [L2]:
 *  the home top level with the agent's config root in full (agy: the whole home), Claude's cli-home, the project and the data dir. */
export function treesOf(c: Ctx, a: DAgent, slot: Slot): Partial<Record<DTree, Spec>> {
  const p = profile(c, a, slot), all = () => true;
  const proj: Spec = { root: c.project, base: c.projectBase, descend: all }, cli: Spec = { root: cliHome(c), base: c.rawBase, descend: all };
  if (slot === 'b') {
    const home: Spec = { root: p.home, base: c.profilesBase, descend: all };
    return a === 'gemini' ? { home, custom: { root: join(p.dir, 'cli-home'), base: c.profilesBase, descend: all }, project: proj } : a === 'agy' ? { home, project: proj } : { home, 'cli-home': cli, project: proj };
  }
  const skip = new Set(['integrations/bin', 'integrations/cli-home', 'integrations/claude-market']); // helpers: hash-checked at deploy; the others: own trees
  const data: Spec = { root: dataOf(c, a), base: c.rawBase, descend: (r) => !skip.has(r) };
  const sub = (d: string) => (r: string) => r === d || r.startsWith(d + '/');
  const home: Spec = { root: p.home, base: c.profilesBase, descend: a === 'agy' ? all : sub(a === 'gemini' ? '.gemini' : '.claude'), cap: BIG };
  return a === 'claude' ? { home, 'cli-home': cli, project: proj, data } : { home, project: proj, data };
}
/** Complete inventory of every checked tree; JSON copies (<= 1 MiB, non-credential) for key diffs; with backup, a copy of every
 *  non-credential regular file. A link or special file anywhere refuses before any backup is taken (block review #2). */
export function snapD(c: Ctx, a: DAgent, slot: Slot, name: string, backup?: string): Snap {
  const ts = treesOf(c, a, slot), out: Snap = {};
  for (const [tree, t] of entries(ts)) { noLinks(t.base, t.root); out[tree] = inventory(t.root, t.descend, t.cap); }
  const links: Partial<Record<DTree, Record<string, string>>> = {};
  for (const [tree, t] of entries(ts)) for (const [rel, e] of Object.entries(out[tree]!)) {
    if (e.t === 'o') die('a symbolic link or special file in a checked tree: refused', 3);
    if (e.t !== 'l') continue;
    const target = readlinkSync(join(t.root, rel));
    if (!containedLink(t.root, rel, target)) die('a symbolic link or special file in a checked tree: refused', 3);
    (links[tree] ??= {})[rel] = target; // raw only: restore recreates a changed or removed contained link from it
  }
  put(dp(c, a, 'links-' + name + '.json'), JSON.stringify(links));
  for (const [tree, t] of entries(ts)) for (const [rel, e] of Object.entries(out[tree]!)) {
    if (e.t !== 'f' || DCRED.test(rel)) continue;
    const src = join(t.root, rel);
    if (rel.endsWith('.json') && e.size <= SMALL) put(dp(c, a, 'snap-' + name, tree, ...rel.split('/')), readFileSync(src));
    if (backup) { const dst = dp(c, a, backup, tree, ...rel.split('/')); mk(dirname(dst)); copyFileSync(src, dst, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL); }
  }
  put(dp(c, a, 'inv-' + name + '.json'), JSON.stringify(out));
  return out;
}
/** Live amendment (agy's own log link): a link in a checked tree is allowed only when its target is relative, resolves lexically inside the
 *  SAME tree root, and every existing component of that resolution (the final target too) is a real entry, never another link; a
 *  credential-named link or target never is. Recorded as a link (target hashed), never followed. */
export function containedLink(root: string, rel: string, target: string): boolean {
  if (!target || isAbsolute(target) || target.includes('\0') || DCRED.test(rel) || DCRED.test(target)) return false;
  // fix-check: '..', '.' and empty components are refused on the raw target, before any normalization ('..' through a link escapes)
  if (target.split('/').some((p) => p === '..' || p === '.' || p === '')) return false;
  const lex = normalize(join(dirname(rel), target));
  if (lex === '.' || lex === '..' || lex.startsWith('../') || isAbsolute(lex)) return false;
  const parts = lex.split('/');
  let cur = root;
  for (const [i, p] of parts.entries()) {
    cur = join(cur, p);
    let st;
    try { st = lstatSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return true; return false; } // dangling inside: allowed
    if (st.isSymbolicLink() || (i < parts.length - 1 && !st.isDirectory())) return false;
  }
  return true;
}
export const loadSnap = (c: Ctx, a: DAgent, name: string): Snap => rj<Snap>(c, a, 'inv-' + name + '.json') ?? die('missing snapshot ' + name, 4);
/** The JSON bytes of an entry in a named snapshot: null when absent there, undefined when present but not copied (too big). */
function bytesOf(c: Ctx, a: DAgent, name: string, snap: Snap, tree: DTree, rel: string): Buffer | null | undefined {
  if (!snap[tree]?.[rel]) return null;
  const f = dp(c, a, 'snap-' + name, tree, ...rel.split('/'));
  return existsSync(f) ? readFileSync(f) : undefined;
}
/** Puts every checked tree of a slot back to S0 from the backups and verifies (record K amendment, review #2). Credential-named entries are
 *  excluded from backup and restore equality: never copied, overwritten or deleted, and neither are their containing directories. Every
 *  added directory is walked in full (bounded) before anything in it is deleted, so a credential in an unwalked part of a tree is found.
 *  A credential-named link or special file, and any other mismatch, stops (5). credential = a credential entry differs from S0. */
export function restoreD(c: Ctx, a: DAgent, slot: Slot, s0name: string, backup: string): { changed: boolean; credential: boolean } {
  const s0 = loadSnap(c, a, s0name), links = rj<Partial<Record<DTree, Record<string, string>>>>(c, a, 'links-' + s0name + '.json') ?? {};
  let changed = false, credential = false;
  for (const [tree, t] of entries(treesOf(c, a, slot))) {
    const before = s0[tree] ?? {}, now = inventory(t.root, t.descend, t.cap), diffs = diffInv(tree, before, now);
    const prot = new Set<string>(); // credential-named directories and every ancestor of a credential entry
    const cred = (rel: string, e: Entry) => {
      if (e.t !== 'f' && e.t !== 'd') die('a credential-named entry is not a regular file: stop and tell Claude', 5);
      if (e.t === 'd') prot.add(rel);
      for (let p = dirname(rel); p !== '.'; p = dirname(p)) prot.add(p);
    };
    for (const [rel, e] of Object.entries(now)) if (DCRED.test(rel)) cred(rel, e);
    const added = new Set(diffs.filter((d) => d.kind === 'added').map((d) => d.rel)), tops = [...added].filter((r) => !added.has(dirname(r)));
    const full = (rel: string) => inventory(noLinks(t.base, join(t.root, rel)), () => true, BIG);
    for (const rel of tops) if (now[rel]!.t === 'd') for (const [x, e] of Object.entries(full(rel))) if (DCRED.test(rel + '/' + x)) cred(rel + '/' + x, e);
    const prune = (rel: string) => {
      if (DCRED.test(rel)) { credential = true; return; }
      const abs = join(t.root, rel);
      noLinks(t.base, dirname(abs)); // the entry itself may be an added link: removed, never followed
      if (prot.has(rel)) { for (const n of readdirSync(abs)) prune(rel + '/' + n); credential = true; return; }
      rmSync(abs, { recursive: true, force: true });
      changed = true;
    };
    for (const rel of tops) prune(rel);
    for (const d of diffs.filter((x) => x.kind !== 'added')) {
      if (DCRED.test(d.rel)) { credential = true; continue; }
      const e = before[d.rel]!, abs = join(t.root, d.rel);
      if (e.t === 'l') { // a contained link: recreated with its recorded target after re-checking containment
        const target = links[tree]?.[d.rel];
        noLinks(t.base, dirname(abs));
        if (target === undefined || !containedLink(t.root, d.rel, target)) die('a recorded link cannot be restored inside its tree: stop and tell Claude', 5);
        if (existsSync(abs) || d.kind === 'modified') { if (lstatSync(abs).isDirectory()) die('a recorded link was replaced by a directory: stop and tell Claude', 5); rmSync(abs, { force: true }); }
        mk(dirname(abs));
        symlinkSync(target, abs);
        lchmodSync(abs, e.mode);
        changed = true;
        continue;
      }
      const f = noLinks(t.base, abs), bk = dp(c, a, backup, tree, ...d.rel.split('/'));
      if (e.t === 'd') { mk(f); chmodSync(f, e.mode); }
      else if (e.t === 'f' && existsSync(bk)) { mk(dirname(f)); copyFileSync(bk, f); chmodSync(f, e.mode); }
      else die('a changed entry cannot be restored (no backup, link or special file): stop and tell Claude', 5);
      changed = true;
    }
    const allowed = (rel: string) => DCRED.test(rel) || prot.has(rel);
    if (diffInv(tree, before, inventory(t.root, t.descend, t.cap)).some((d) => !allowed(d.rel))
      || tops.filter((r) => prot.has(r)).some((r) => Object.keys(full(r)).some((x) => !allowed(r + '/' + x)))) die('restore mismatch: a checked tree differs from its recorded state', 5);
  }
  return { changed, credential };
}
/** D-P: a project change seen before a restore puts it back is still recorded. */
function projectFlag(c: Ctx, a: DAgent, s0name: string, j: DJournal) {
  if (diffInv('project', loadSnap(c, a, s0name).project ?? {}, inventory(c.project)).length) j.projectChanged = true;
}

// ---- registrations found in checked files [L3] ------------------------------------------------------------------------------
const TYPE_KEYS = new Set(['command', 'args', 'type', 'env', 'trust', 'cwd', 'timeout', 'url', 'httpUrl', 'headers', 'includeTools', 'excludeTools', 'description']);
const typeOf = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);
/** Every mcpServers.xaibo entry in the checked JSON files and in the project-level files above the project up to its trusted ancestor
 *  (the repo, never above it); markers: any xaibo-mcp@xaibo key or a "xaibo" marketplace (a competing plugin source). unreadable: required
 *  configuration sources (CONFIG_NAMES, the files step R wrote, the project-level files) that could not be read or parsed completely. */
export function scanD(c: Ctx, a: DAgent, slot: Slot, want: { command: string; args: string[] } | null): { hits: Hit[]; markers: number; unreadable: number } {
  const hits: Hit[] = [];
  let markers = 0, unreadable = 0;
  const rfiles = new Set(LAYOUTS[a].flatMap((l) => (rj<RTrial>(c, a, 'r-' + l + '.json')?.add?.changes ?? []).filter((x) => x.rel.endsWith('.json') && !isBackup(x.rel)).map((x) => x.tree + ':' + x.rel)));
  const visit = (tree: DTree, rel: string, d: unknown) => {
    if (rel.split('/').at(-1) === 'known_marketplaces.json' && obj(d) && 'xaibo' in d) markers++;
    const walk = (v: unknown, p: string) => {
      if (Array.isArray(v)) { v.forEach((x, i) => walk(x, p + '/' + i)); return; }
      if (!obj(v)) return;
      for (const [k, x] of Object.entries(v)) {
        if (k === 'xaibo-mcp@xaibo') markers++;
        if (k === 'mcpServers' && obj(x) && 'xaibo' in x) {
          const e = obj(x.xaibo) ? x.xaibo : {};
          hits.push({ tree, rel, path: p + '/mcpServers/xaibo', command: !!want && e.command === want.command, args: !!want && isDeepStrictEqual(e.args, want.args),
            types: Object.entries(e).map(([key, val]) => (TYPE_KEYS.has(key) ? key : '<dyn>') + ':' + typeOf(val)), env: 'env' in e, trust: 'trust' in e });
        }
        walk(x, p + '/' + k);
      }
    };
    walk(d, '');
  };
  const read = (tree: DTree, rel: string, f: string, size: number, required: boolean) => {
    if (size > (required ? REQ_CAP : SMALL)) { if (required) unreadable++; return; }
    const b = readFileSync(f);
    if (b.length === 0) return; // completely read and holds no entry: agy keeps an empty mcp_config.json until its first add
    const d = parse(b);
    if (d === undefined) { if (required) unreadable++; return; }
    visit(tree, rel, d);
  };
  for (const [tree, t] of entries(treesOf(c, a, slot))) for (const [rel, e] of Object.entries(inventory(t.root, t.descend, t.cap)))
    if (e.t === 'f' && rel.endsWith('.json') && !DCRED.test(rel)) read(tree, rel, join(t.root, rel), e.size, CONFIG_NAMES.has(rel.split('/').at(-1)!) || rfiles.has(tree + ':' + rel));
  for (let d = dirname(c.project); !relative(c.projectBase, d).startsWith('..'); d = dirname(d)) {
    for (const n of PROJECT_FILES) {
      const f = noLinks(c.projectBase, join(d, n));
      if (!existsSync(f)) continue;
      const st = lstatSync(f);
      if (!st.isFile()) { unreadable++; continue; }
      read('project', relative(c.project, f), f, st.size, true);
    }
    if (d === c.projectBase || d === dirname(d)) break;
  }
  return { hits, markers, unreadable };
}
const UNREADABLE = 'a configuration source cannot be completely read and parsed: the step is refused';

// ---- Step R -------------------------------------------------------------------------------------------------------------------
const layoutOk = (a: DAgent, l: string) => (LAYOUTS[a].includes(l) ? l : die('layout: ' + LAYOUTS[a].join('|')));
const want = (c: Ctx, a: DAgent, id: string) => ({ command: mcpCommand(dataOf(c, a)), args: ['--registration', id] });
export function rSnap(c: Ctx, a: DAgent, layout: string) {
  const j = djournal(c, a);
  layoutOk(a, layout);
  if (j.rOpen) die('an earlier step R trial is not restored', 4);
  const p = profile(c, a, 'b'), name = 'r-' + layout + '-s0';
  const s0 = snapD(c, a, 'b', name, 'backup-r-' + layout);
  if (Object.values(s0).some((inv) => Object.keys(inv!).some((rel) => DCRED.test(rel)))) die('step R needs a profile without sign-in state: a credential file is present', 3);
  if (!existsSync(join(p.dir, MARKER))) writeFileSync(join(p.dir, MARKER), '', { mode: 0o600 });
  j.ids['r-' + layout] = randomUUID(); // a well-formed registration id; step R has no grant and no model call
  j.rOpen = layout;
  j.rLast = layout;
  step(c, j, 'r-snap-' + layout);
}
export function rOp(c: Ctx, a: DAgent, layout: string, op: 'add' | 'remove', exit: number) {
  const j = djournal(c, a);
  if (j.rOpen !== layout) die('this step R trial is not open', 4);
  const s0n = 'r-' + layout + '-s0', name = 'r-' + layout + '-' + op, s0 = loadSnap(c, a, s0n), cur = snapD(c, a, 'b', name);
  const all: DChange[] = entries(cur).flatMap(([t, inv]) => diffInv(t, s0[t] ?? {}, inv));
  // directories a write created are implied by its files; for the removal any leftover (an empty directory too) is residue
  const changes = op === 'remove' ? all : all.filter((x) => (cur[x.tree]?.[x.rel] ?? s0[x.tree]?.[x.rel])?.t !== 'd');
  const keys = changes.filter((x) => x.kind !== 'deleted' && x.rel.endsWith('.json') && !isBackup(x.rel)).map((x) => {
    const before = bytesOf(c, a, s0n, s0, x.tree, x.rel), after = bytesOf(c, a, name, cur, x.tree, x.rel);
    return { tree: x.tree, rel: x.rel, diff: before === undefined || after === undefined ? null : keyDiff(before, after) };
  });
  const f = 'r-' + layout + '.json', rec = rj<RTrial>(c, a, f) ?? { trial: 'r-' + layout, add: null, remove: null, hits: [], exits: [] };
  const o: DOp = { exit, changes, keys };
  const s = scanD(c, a, 'b', want(c, a, j.ids['r-' + layout]!));
  if (s.unreadable) die(UNREADABLE, 6);
  if (op === 'add') { rec.add = o; rec.hits = s.hits; }
  else rec.remove = { ...o, equalS0: changes.length === 0, left: s.hits.length };
  put(dp(c, a, f), JSON.stringify(rec));
  step(c, j, 'r-' + op + '-' + layout);
}
export function rExit(c: Ctx, a: DAgent, layout: string, exit: number) {
  const f = 'r-' + layout + '.json', rec = rj<RTrial>(c, a, f) ?? { trial: 'r-' + layout, add: null, remove: null, hits: [], exits: [] };
  rec.exits = [...(rec.exits ?? []), exit];
  put(dp(c, a, f), JSON.stringify(rec));
}
export function rRestore(c: Ctx, a: DAgent, layout: string) {
  const j = djournal(c, a);
  if (j.rOpen !== layout) die('this step R trial is not open', 4);
  projectFlag(c, a, 'r-' + layout + '-s0', j);
  if (restoreD(c, a, 'b', 'r-' + layout + '-s0', 'backup-r-' + layout).credential) j.credentialChanged = true;
  delete j.rOpen;
  step(c, j, 'r-restored-' + layout);
}

// ---- Step L -------------------------------------------------------------------------------------------------------------------
const trialOk = (a: DAgent, t: string) => (TRIALS[a].includes(t) ? t : die('trial: ' + TRIALS[a].join('|')));
type LRec = Omit<LTrial, 'p1' | 'p2'> & { pexit: Record<string, number> };
const lrec = (c: Ctx, a: DAgent, t: string): LRec => rj<LRec>(c, a, 'l-' + t + '.json')
  ?? { trial: t, probe: t === 'probe', sole: null, expected: null, id: null, refs: null, hits: null, list: null, ops: [], pexit: {} };
const lsave = (c: Ctx, a: DAgent, r: LRec) => put(dp(c, a, 'l-' + r.trial + '.json'), JSON.stringify(r));
export function lSnap(c: Ctx, a: DAgent) {
  const j = djournal(c, a);
  if (j.lOpen || j.rOpen) die('a trial is still open', 4);
  snapD(c, a, 'a', 'l-s0', 'backup-l');
  j.lOpen = true;
  step(c, j, 'l-snap');
}
const open = (c: Ctx, a: DAgent) => { const j = djournal(c, a); if (!j.lOpen) die('step L has no recorded state yet (l-snap)', 4); return j; };
/** [L3]: before registering, no xaibo entry, plugin or marketplace anywhere the agent reads; else the step is refused. */
export function lSole(c: Ctx, a: DAgent, trial: string) {
  const j = open(c, a), r = lrec(c, a, trialOk(a, trial)), s = scanD(c, a, 'a', null);
  r.sole = s.hits.length === 0 && s.markers === 0 && s.unreadable === 0;
  lsave(c, a, r);
  if (s.unreadable) die(UNREADABLE, 6);
  if (!r.sole) die('a competing xaibo registration exists (an entry, a plugin or a marketplace): the step is refused', 6);
  step(c, j, 'l-sole-' + trial);
}
function grant(c: Ctx, a: DAgent, j: DJournal, key: string, scope: Scope): string {
  step(c, j, 'grant-intent-' + key);
  const data = dataOf(c, a), id = createGrant(data, { client: { agent: a, profile: PROFILE(a) } }).id;
  updateGrant(data, id, 1, scopeOf(scope));
  j.ids[key] = id;
  step(c, j, 'grant-' + key);
  return id;
}
export function lGrant(c: Ctx, a: DAgent, trial: string): string {
  const scope = SCOPE[a][trialOk(a, trial)] ?? die('no grant scope for this trial', 4), id = grant(c, a, open(c, a), trial, scope), r = lrec(c, a, trial);
  r.refs = expectedOf(c, a)[scope]!;
  lsave(c, a, r);
  return id;
}
/** Gemini: the agent's own command for the candidate step R's default layout wrote; the collector writes the other candidate [L1]. */
export function lPlan(c: Ctx, trial: string): 'agent' | 'place' {
  const files = (rj<RTrial>(c, 'gemini', 'r-default.json')?.add?.changes ?? []).filter((x) => x.kind !== 'deleted' && !isBackup(x.rel));
  return files.length === 1 && files[0]!.tree === 'home' && files[0]!.rel === GEMINI_CANDS[trialOk('gemini', trial)] ? 'agent' : 'place';
}
function place(c: Ctx, j: DJournal, rel: string, id: string) {
  const f = noLinks(c.profilesBase, join(profile(c, 'gemini', 'a').home, rel)), st = existsSync(f) ? lstatSync(f) : null;
  if (st && (!st.isFile() || st.size > REQ_CAP)) die('the candidate file is not a regular file within its size limit: trial not run', 6);
  const cur = st ? readFileSync(f) : null;
  const d = cur ? parse(cur) : {};
  if (!obj(d)) die('the candidate file is not a JSON object: trial not run', 6);
  d.mcpServers = { ...(obj(d.mcpServers) ? d.mcpServers : {}), xaibo: want(c, 'gemini', id) };
  step(c, j, 'place-intent');
  mk(dirname(f));
  writeFileSync(f, JSON.stringify(d, null, 2) + '\n', { mode: st ? st.mode & 0o777 : 0o600 });
}
export function lPlace(c: Ctx, trial: string) {
  const j = open(c, 'gemini'), id = j.ids[trialOk('gemini', trial)] ?? die('no registration for this trial (l-grant)', 4);
  place(c, j, GEMINI_CANDS[trial] ?? die('not a candidate trial'), id);
  step(c, j, 'placed-' + trial);
}
/** Gemini precedence probe [L1]: every candidate of the signed-in layout at once, one grant and a distinct id each (exempt from [L3]). */
export function lProbe(c: Ctx) {
  const j = open(c, 'gemini'), r = lrec(c, 'gemini', 'probe'), ids: Record<string, string> = {}, cands: Record<string, string[]> = {}, exp = expectedOf(c, 'gemini');
  for (const [t, rel] of Object.entries(GEMINI_CANDS)) {
    const scope = SCOPE.gemini[t]!, id = grant(c, 'gemini', j, 'probe-' + t, scope);
    place(c, j, rel, id);
    ids[fileShape('home', rel)] = id;
    cands[fileShape('home', rel)] = exp[scope]!;
  }
  r.ids = ids;
  r.cands = cands;
  lsave(c, 'gemini', r);
  step(c, j, 'probe-placed');
}
/** After registering: every entry found, compared locally with the exact command and registration args; types, env and trust recorded. */
export function lCheck(c: Ctx, a: DAgent, trial: string) {
  const j = open(c, a), r = lrec(c, a, trialOk(a, trial)), id = j.ids[trial] ?? die('no registration for this trial (l-grant)', 4);
  const rfile = (rj<RTrial>(c, a, 'r-default.json')?.add?.changes ?? []).filter((x) => x.kind !== 'deleted' && !isBackup(x.rel));
  r.id = id;
  const s = scanD(c, a, 'a', want(c, a, id));
  if (s.unreadable) die(UNREADABLE, 6);
  r.hits = s.hits;
  r.expected = a === 'gemini' ? { tree: 'home', rel: GEMINI_CANDS[trial]! } : a === 'agy' && rfile.length === 1 ? { tree: rfile[0]!.tree, rel: rfile[0]!.rel } : null;
  lsave(c, a, r);
  step(c, j, 'l-check-' + trial);
}
const bounded = (f: string, cap = 64 << 20) => { if (!existsSync(f) || !lstatSync(f).isFile()) return null; return lstatSync(f).size > cap ? null : readFileSync(f, 'utf8'); };
export function lOp(c: Ctx, a: DAgent, trial: string, name: string, exit: number) {
  const j = djournal(c, a), r = lrec(c, a, trialOk(a, trial));
  r.ops.push(exit);
  if (name === 'list') {
    const out = bounded(dp(c, a, trial + '-list.out'), SMALL) ?? '', id = j.ids[trial] ?? '';
    r.list = { exit, shows: !!id && out.includes(mcpCommand(dataOf(c, a))) && out.includes(id) };
  }
  lsave(c, a, r);
  step(c, j, 'l-op-' + name + '-' + trial);
}
export function lPrompt(c: Ctx, a: DAgent, trial: string, label: 'p1' | 'p2', exit: number) {
  const j = djournal(c, a), r = lrec(c, a, trialOk(a, trial));
  r.pexit[label] = exit;
  lsave(c, a, r);
  step(c, j, 'l-prompt-' + label + '-' + trial);
}
export const promptOf = (c: Ctx, a: DAgent, trial: string, label: 'p1' | 'p2', exit: number | undefined): Prompt | null => {
  const f = dp(c, a, trial + '-' + label + '.out');
  if (!existsSync(f)) return null;
  const w = rj<{ samples: number; ids: string[] }>(c, a, trial + '-' + label + '-launched.json');
  const text = bounded(f);
  return { stream: text, truncated: text === null || existsSync(f + '.truncated'), exit: exit ?? -1, launched: w && w.samples > 0 ? w.ids : null };
};
/** The exact-tool allowance run is offered only when the first stream shows the native confirmation blocked our call, and within
 *  record K's budget (Gemini: one in total; Claude and agy: one per trial; agy amendment, owner 2026-12-09). */
export function lBlocked(c: Ctx, a: DAgent, trial: string): boolean {
  const p1 = promptOf(c, a, trialOk(a, trial), 'p1', 0), s = p1 && parseDStream(a, p1.stream, p1.truncated);
  if (!s || !s.valid || s.state !== 'required' || !s.name) return false;
  return a !== 'gemini' ? !existsSync(dp(c, a, trial + '-p2.out')) : !TRIALS.gemini.some((t) => existsSync(dp(c, a, t + '-p2.out')));
}
const allowName = (c: Ctx, a: DAgent, trial: string) => {
  const p1 = promptOf(c, a, trial, 'p1', 0), s = p1 && parseDStream(a, p1.stream, p1.truncated);
  return s?.valid && s.state === 'required' && s.name ? s.name : die('no blocked call with an exact tool name in the first stream', 6);
};
/** Record K amendment (owner 2026-12-09): agy 1.5.6 has no allowance flag; its headless denial names the rule instead: permissions.allow
 *  "mcp(<server>/<tool>)" in ~/.gemini/antigravity-cli/settings.json. Written into agy-a's checked home (backed up in full at l-snap) only
 *  after a blocked first stream naming exactly xaibo/sessions; l-end restores the file like every other change. Never through a link. */
export const AGY_SETTINGS = '.gemini/antigravity-cli/settings.json';
export function lAllow(c: Ctx, a: DAgent, trial: string) {
  const j = open(c, a);
  if (a !== 'agy') die('l-allow: agy only (Gemini and Claude take an allowance flag)', 2);
  if (!lBlocked(c, a, trialOk(a, trial))) die('no blocked first stream for this trial, or its allowance run is spent', 6);
  const name = allowName(c, a, trial);
  if (name !== 'xaibo/sessions') die('the blocked call is not exactly xaibo/sessions', 6);
  agyAllow(c, a, [name], () => step(c, j, 'l-allow-intent-' + trial));
  step(c, j, 'l-allow-' + trial);
}
/** The settings rule write itself (lAllow; t11.ts's four exact rules): permissions.allow += mcp(<name>) per name in agy-a's checked home,
 *  never through a link; the file must read as a JSON object with an allow list (else UNREADABLE, nothing written); intent runs right
 *  before the write. */
export function agyAllow(c: Ctx, a: DAgent, names: string[], intent: () => void) {
  const f = noLinks(c.profilesBase, join(profile(c, a, 'a').home, ...AGY_SETTINGS.split('/'))), had = existsSync(f);
  if (had && !lstatSync(f).isFile()) die(UNREADABLE, 6);
  const cur = had ? parse(readFileSync(f)) : {};
  if (!obj(cur) || ('permissions' in cur && !obj(cur.permissions))) die(UNREADABLE, 6);
  const perms = obj(cur.permissions) ? cur.permissions : {};
  if ('allow' in perms && !Array.isArray(perms.allow)) die(UNREADABLE, 6);
  const allow = Array.isArray(perms.allow) ? perms.allow : [];
  intent();
  const fd = openSync(f, constants.O_WRONLY | constants.O_NOFOLLOW | (had ? constants.O_TRUNC : constants.O_CREAT | constants.O_EXCL), 0o600);
  try { writeFileSync(fd, JSON.stringify({ ...cur, permissions: { ...perms, allow: [...allow, ...names.map((n) => 'mcp(' + n + ')')] } }, null, 2) + '\n'); } finally { closeSync(fd); }
}
export function lEnd(c: Ctx, a: DAgent, trial: string) {
  const j = open(c, a), data = dataOf(c, a);
  for (const [k, id] of Object.entries(j.ids)) if (k === trial || (trial === 'probe' && k.startsWith('probe-'))) dropGrant(data, id);
  projectFlag(c, a, 'l-s0', j);
  if (restoreD(c, a, 'a', 'l-s0', 'backup-l').credential) j.credentialChanged = true;
  step(c, j, 'l-end-' + trial);
}

// ---- Claude C2 plugin dir [L4] --------------------------------------------------------------------------------------------------
/** marketplace "xaibo", plugin "xaibo-mcp" (xaibo-mcp@xaibo), ONE declaration shape: mcp-json = .mcp.json at the plugin root only;
 *  plugin-json = mcpServers in .claude-plugin/plugin.json only. Rebuilt for every trial (0700 dirs, 0600 files). */
export function buildMarket(c: Ctx, shape: 'mcp-json' | 'plugin-json', id: string): string {
  const dir = marketDir(c), decl = { mcpServers: { xaibo: want(c, 'claude', id) } };
  const desc = 'MCP only: the local Xaibo server for granted session data';
  rmSync(dir, { recursive: true, force: true });
  const files: [string, unknown][] = [
    ['.claude-plugin/marketplace.json', { name: 'xaibo', owner: { name: 'Xaibo' }, plugins: [{ name: 'xaibo-mcp', source: './xaibo-mcp', description: desc }] }],
    ['xaibo-mcp/.claude-plugin/plugin.json', { name: 'xaibo-mcp', version: '1.0.0', description: desc, ...(shape === 'plugin-json' ? decl : {}) }],
    ...(shape === 'mcp-json' ? [['xaibo-mcp/.mcp.json', decl] as [string, unknown]] : []),
  ];
  for (const [rel, body] of files) { mk(dirname(join(dir, rel))); writeFileSync(join(dir, rel), JSON.stringify(body, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); }
  return dir;
}
export function market(c: Ctx, trial: string): string {
  const shape = trial.replace(/^r-/, ''), j = djournal(c, 'claude');
  if (shape !== 'mcp-json' && shape !== 'plugin-json') die('trial: [r-]mcp-json|[r-]plugin-json');
  const dir = buildMarket(c, shape, j.ids[trial] ?? die('no registration id for this trial', 4));
  step(c, j, 'market-' + trial);
  return dir;
}

// ---- one supervised agent call; captures through confined O_NOFOLLOW descriptors (review #1) ---------------------------------------
const capture = (c: Ctx, a: DAgent | 'codex', name: string) => openSync(dp(c, a, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
/** Runs  in-profile.sh --spike v1c-mcp-q [--audit-net] [layout] <agent> <slot> -- argv  under bash (ulimit -f = the capture cap, cwd = the
 *  project or Claude's cli-home, 120 s deadline as before) with stdout/stderr on descriptors the collector opened itself: a fresh confined
 *  path, O_CREAT|O_EXCL|O_NOFOLLOW, so a link a child planted under raw is never followed or truncated. Returns the exit code (128+signal). */
export async function callD(c: Ctx, a: DAgent | 'codex', slot: Slot, audit: boolean, where: 'proj' | 'cli', name: string, layout: string[], argv: string[], launcher = IN_PROFILE, capBytes = CAP_BYTES): Promise<number> {
  if (!/^[a-z0-9-]+$/.test(name)) die('bad capture name', 3);
  if (layout.length && !(layout.length === 2 && layout[0] === '--gemini-layout' && (layout[1] === 'unset' || layout[1] === 'custom'))) die('bad layout', 3);
  const dir = realpathSync.native(where === 'cli' ? cliHome(c) : c.project), out = capture(c, a, name + '.out'), err = capture(c, a, name + '.err');
  try {
    const child = spawn('/bin/bash', ['-c', 'ulimit -f "$1" && cd "$2" || exit 98; shift 2; exec /usr/bin/perl -e "alarm shift; exec @ARGV" 120 "$@"', 'bash',
      String(Math.ceil(capBytes / 1024)), dir, launcher, '--spike', 'v1c-mcp-q', ...(audit ? ['--audit-net'] : []), ...layout, a, slot, '--', ...argv], { stdio: ['ignore', out, err] });
    const code = await new Promise<number>((res, rej) => { child.on('error', rej); child.on('close', (n, sig) => res(n ?? 128 + (sig ? osc.signals[sig] : 0))); });
    if (fstatSync(out).size >= capBytes) closeSync(capture(c, a, name + '.out.truncated'));
    return code;
  } finally { closeSync(out); closeSync(err); }
}

// ---- argv: every agent command (no --settings / --mcp-config, no bypass flag, agy never --dangerously-skip-permissions or --mode) ----
const cwdCheck = (dir: string) => ['/bin/sh', '-c', '[ "$(pwd -P)" = "$1" ] || exit 99; shift; exec "$@"', 'sh', dir];
export function argvFor(c: Ctx, a: DAgent, kind: string, trial: string, claude = '', PATH = ''): string[] {
  const j = djournal(c, a), proj = realpathSync.native(c.project), shim = mcpCommand(dataOf(c, a));
  const id = () => j.ids[trial] ?? die('no registration id for this trial', 4);
  if (a === 'gemini') { // gemini 0.46.0: mcp add defaults to project scope, so -s user always
    const cmds: Record<string, () => string[]> = {
      add: () => ['gemini', 'mcp', 'add', '-s', 'user', 'xaibo', shim, '--registration', id()], list: () => ['gemini', 'mcp', 'list'],
      remove: () => ['gemini', 'mcp', 'remove', '-s', 'user', 'xaibo'], prompt: () => ['gemini', '-p', PROMPT_C, '-o', 'stream-json'],
      'prompt-allow': () => ['gemini', '-p', PROMPT_C, '-o', 'stream-json', '--allowed-tools', allowName(c, a, trial)] };
    return [...cwdCheck(proj), ...(cmds[kind] ?? (() => die('kind: ' + Object.keys(cmds).join('|'))))()];
  }
  if (a === 'agy') { // agy 1.5.6: flags before the name, -- before args starting with -; add = add or update
    const cmds: Record<string, () => string[]> = {
      add: () => ['agy', 'mcp', 'add', 'xaibo', '--', shim, '--registration', id()], list: () => ['agy', 'mcp', 'list'],
      remove: () => ['agy', 'mcp', 'remove', 'xaibo'], prompt: () => ['agy', '--print', PROMPT_C, '--output-format', 'stream-json'],
      // the same argv: the allowance is the settings rule l-allow wrote (no flag, never --dangerously-skip-permissions)
      'prompt-allow': () => (j.steps.includes('l-allow-' + trial) ? ['agy', '--print', PROMPT_C, '--output-format', 'stream-json'] : die('l-allow first', 4)) };
    return [...cwdCheck(proj), ...(cmds[kind] ?? (() => die('kind: ' + Object.keys(cmds).join('|'))))()];
  }
  if (!isAbsolute(claude) || !statSync(claude).isFile()) die('claude must be an absolute path to a file', 2);
  if (kind === 'prompt' || kind === 'prompt-allow') return [...cwdCheck(proj), claude, '-p', PROMPT_CN, '--output-format', 'stream-json', '--verbose', ...(kind === 'prompt-allow' ? ['--allowedTools', allowName(c, a, trial)] : [])];
  const cmds: Record<string, () => string[]> = {
    'market-add': () => ['plugin', 'marketplace', 'add', existsSync(marketDir(c)) ? realpathSync.native(marketDir(c)) : die('build the plugin dir first (market)', 4)], install: () => ['plugin', 'install', 'xaibo-mcp@xaibo', '-s', 'user'],
    uninstall: () => ['plugin', 'uninstall', 'xaibo-mcp@xaibo', '-s', 'user'], 'market-remove': () => ['plugin', 'marketplace', 'remove', 'xaibo'],
    plist: () => ['plugin', 'list'], list: () => ['mcp', 'list'] };
  const args = (cmds[kind] ?? (() => die('kind: prompt|prompt-allow|' + Object.keys(cmds).join('|'))))();
  const cli = realpathSync.native(cliHome(c)), config = join(profile(c, 'claude', trial.startsWith('r-') ? 'b' : 'a').home, '.claude');
  // the production CLI contract of the plugin route (adapters/claude/setup.ts): env -i, HOME = TMPDIR parent = cwd = cli-home
  const env = ['/usr/bin/env', '-i', 'PATH=' + absPath(PATH), 'HOME=' + cli, 'TMPDIR=' + join(cli, 'tmp'), 'CLAUDE_CONFIG_DIR=' + config,
    'DISABLE_AUTOUPDATER=1', 'DISABLE_TELEMETRY=1', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1'];
  return [...cwdCheck(cli), ...env, claude, ...args];
}

// ---- processes: the launched registrations (correlation), fail-closed supervisor wait ---------------------------------------------
/** Registration ids on the deployed shim's or server's command lines in one ps listing. */
export const launchedIds = (ps: string, bin: string) => ps.split('\n').filter((l) => l.includes(bin + '/xaibo-mcp'))
  .flatMap((l) => [...l.matchAll(/--registration ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=\s|$)/g)].map((m) => m[1]!));
/** Samples ps every 100 ms during one prompt (as block.ts lsof); records which registrations the agent launched. SIGTERM ends it. */
export async function watch(c: Ctx, a: DAgent, trial: string, label: 'p1' | 'p2', seconds: number) {
  const bin = join(dataOf(c, a), 'integrations', 'bin'), ids = new Set<string>();
  let samples = 0, stop = false;
  process.on('SIGTERM', () => { stop = true; });
  for (const until = Date.now() + seconds * 1000; !stop && Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const ps = spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    if (ps.status !== 0) continue;
    samples++;
    for (const id of launchedIds(ps.stdout, bin)) ids.add(id);
  }
  put(dp(c, a, trial + '-' + label + '-launched.json'), JSON.stringify({ samples, ids: [...ids] }));
}
/** s8 collect.ts waitsup (r4-1..r6-1) for any agent and slot: the recorded supervisors (pid + start time) are gone, else stop after the
 *  deadline; a damaged record or an unidentifiable live process counts as running (fail closed). */
export async function waitsup(c: Ctx, a: DAgent, slot: Slot, ms = 15_000) {
  const pids = noLinks(c.profilesBase, join(c.profiles, a + '-' + slot, 'pids')), L = LSTART.source.replace(/\$$/, '');
  const alive = (): number => {
    if (!existsSync(pids)) return 0;
    const st = lstatSync(pids);
    if (!st.isFile() || st.size > SMALL) return 1;
    return readFileSync(pids, 'utf8').split('\n').filter(Boolean).filter((l) => {
      const [pid, lstart] = l.split('\t'), n = Number(pid), want = (lstart ?? '').trimEnd();
      if (!Number.isInteger(n) || n <= 1 || !new RegExp(L + '$').test(want)) return true;
      try { process.kill(n, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false; }
      const q = spawnSync('/bin/ps', ['-o', 'lstart=,command=', '-p', String(n)], { encoding: 'utf8' });
      if (q.error) return true;
      const now = (q.stdout ?? '').trim();
      if (now === '') return q.status !== 1;
      if (q.status !== 0) return true;
      const seen = new RegExp(L + '(?=\\s|$)').exec(now)?.[0] ?? null;
      return !seen || seen === want;
    }).length;
  };
  const until = Date.now() + ms;
  while (alive() && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
  if (alive()) die('an owned agent process is still running after cleanup: stop', 1);
}

// ---- shared ---------------------------------------------------------------------------------------------------------------------
export function version(c: Ctx, a: DAgent, slot: Slot, label: 'pre' | 'post'): string {
  const p = profile(c, a, slot), log = bounded(noLinks(c.profilesBase, join(p.dir, 'versions.log')), SMALL) ?? '';
  const last = log.trim().split('\n').at(-1)?.split('\t') ?? [], v = (s: string | undefined) => /\d+\.\d+\.\d+/.exec(s ?? '')?.[0] ?? null;
  const before = v(last[1]), after = v(last[2]);
  if (!before || before !== after) die('the agent version could not be read or changed during the call: stop', 3);
  put(dp(c, a, 'version-' + slot + '-' + label + '.json'), JSON.stringify({ version: before }));
  return before;
}
export function control(c: Ctx, a: DAgent, phase: 'r' | 'l', when: 'before' | 'after', kind: 'tcp' | 'dns' | 'quiet', exit: number) {
  const f = dp(c, a, 'controls-' + phase + '.json'), cur = readJson<Record<string, boolean>>(f) ?? {};
  put(f, JSON.stringify({ ...cur, [kind === 'quiet' ? 'quiet' : when + '-' + kind]: kind === 'quiet' ? exit === 0 : exit === 137 }));
}
export function snapGuard(c: Ctx, label: string) {
  const j = djournal(c, dactive(c) ?? die('no active run', 4));
  j.guards.push(label);
  j.guardResults[label] = null;
  save(c, j);
  if (!guardRun('snapshot', label)) die('guard snapshot failed: stop', 1);
}
export function guardCompare(c: Ctx, label: string): boolean {
  const j = djournal(c, dactive(c) ?? die('no active run', 4));
  if (!j.guards.includes(label)) die('guard label not journaled', 4);
  const okay = guardRun('compare', label);
  j.guardResults[label] = okay ? 'MATCH' : 'DIFF';
  save(c, j);
  return okay;
}
export function done(c: Ctx, a: DAgent) { const j = djournal(c, a); j.finished = true; save(c, j); }

/** Called only after run.sh's cleanup and fail-closed waits, also after done (review #3: final controls and version calls run after the
 *  last trial): every checked tree of both slots is restored to its S0 and verified (an emergency when the run had not finished and that
 *  changed anything), credential changes reported, grants dropped, the project inventoried, every journaled guard label compared; the
 *  data dir and the active marker go only when every guard matched. */
export function dfinish(c: Ctx, recovering = false): boolean {
  const a = dactive(c);
  if (!a) return true;
  const j = djournal(c, a);
  if (recovering) j.recovered = true;
  // fix-check #1: a slot that started (journaled rOpen/rLast, lOpen) must still have its S0; else stop with every recovery state kept
  const final = (slot: Slot, s0: string, backup: string) => {
    if (!existsSync(dp(c, a, 'inv-' + s0 + '.json'))) die('a journaled snapshot is missing: nothing was cleared (active marker, journal and backups kept); tell Claude', 5);
    projectFlag(c, a, s0, j);
    const r = restoreD(c, a, slot, s0, backup);
    if (r.changed && !j.finished) j.emergency = true;
    if (r.credential) j.credentialChanged = true;
  };
  const rName = j.rOpen ?? j.rLast;
  if (rName) final('b', 'r-' + rName + '-s0', 'backup-r-' + rName);
  delete j.rOpen;
  if (j.lOpen) final('a', 'l-s0', 'backup-l');
  save(c, j);
  const data = dataOf(c, a);
  for (const g of existsSync(data) ? readGrants(data) ?? [] : []) dropGrant(data, g.id);
  put(dp(c, a, 'proj-end.json'), JSON.stringify(inventory(c.project)));
  let okay = true;
  for (const label of j.guards) okay = guardCompare(c, label) && okay;
  if (!okay) return false;
  if (removeKeeping(c.rawBase, data)) { // fix-check #2: credential files the restore preserved survive the final cleanup too
    const after = djournal(c, a);
    after.credentialChanged = true;
    save(c, after);
    process.stderr.write('discover: credential-named files were kept in the raw data dir (never deleted by the run): review, then delete them yourself\n');
  }
  rmSync(dp(c, 'active'), { force: true });
  return true;
}

/** Deletes a tree except credential-named entries and their ancestors (bounded walk, links never followed; a credential-named link or
 *  special file stops). True when something was kept. */
export function removeKeeping(base: string, root: string): boolean {
  noLinks(base, root);
  if (!existsSync(root)) return false;
  const inv = inventory(root, () => true, BIG), keep = new Set<string>();
  for (const [rel, e] of Object.entries(inv)) {
    if (!DCRED.test(rel)) continue;
    if (e.t !== 'f' && e.t !== 'd') die('a credential-named entry is not a regular file: stop and tell Claude', 5);
    keep.add(rel);
    for (let p = dirname(rel); p !== '.'; p = dirname(p)) keep.add(p);
  }
  if (keep.size === 0) { rmSync(root, { recursive: true, force: true }); return false; }
  for (const rel of Object.keys(inv).sort().reverse()) if (!keep.has(rel)) rmSync(join(root, rel), { recursive: true, force: true });
  return true;
}

// ---- reduce -------------------------------------------------------------------------------------------------------------------
export function dload(c: Ctx, a: DAgent): DCaptures | null {
  const j = readJson<DJournal>(jf(c, a));
  if (!j) return null;
  const ver = (slot: Slot) => { const x = rj<{ version: string }>(c, a, 'version-' + slot + '-pre.json')?.version, y = rj<{ version: string }>(c, a, 'version-' + slot + '-post.json')?.version; return x && x === y ? x : null; };
  const va = ver('a'), vb = ver('b');
  const ctl = (phase: 'r' | 'l'): Ctl | null => { const x = rj<Record<string, boolean>>(c, a, 'controls-' + phase + '.json');
    return x && { before: { tcp: !!x['before-tcp'], dns: !!x['before-dns'] }, after: { tcp: !!x['after-tcp'], dns: !!x['after-dns'] }, quiet: !!x.quiet }; };
  const s0 = rj<Inv>(c, a, 'proj-s0.json'), end = rj<Inv>(c, a, 'proj-end.json');
  return {
    agent: a, version: va && va === vb ? va : null,
    r: LAYOUTS[a].map((l) => rj<RTrial>(c, a, 'r-' + l + '.json')).filter((x): x is RTrial => !!x),
    l: TRIALS[a].map((t) => rj<LRec>(c, a, 'l-' + t + '.json')).filter((x): x is LRec => !!x).map(({ pexit, ...r }) => ({ ...r,
      p1: promptOf(c, a, r.trial, 'p1', pexit.p1), p2: promptOf(c, a, r.trial, 'p2', pexit.p2) })),
    controls: { r: ctl('r'), l: ctl('l') }, guards: j.guardResults,
    recovered: !!j.recovered || !j.finished, emergency: !!j.emergency, credentialChanged: !!j.credentialChanged,
    projectChanged: s0 && end ? !!j.projectChanged || !isDeepStrictEqual(s0, end) : null,
  };
}
export function dreduce(c: Ctx) {
  const caps = AGENTS_D.map((a) => dload(c, a)).filter((x): x is DCaptures => !!x);
  const rows = caps.flatMap(evaluateDiscover);
  noLinks(REPO, EVIDENCE);
  mk(dirname(EVIDENCE));
  writeFileSync(EVIDENCE, JSON.stringify({ block: 'v1c-mcp-q', part: 'discover', record: 'K r2.1', versions: Object.fromEntries(caps.map((x) => [x.agent, x.version])), rows }, null, 2) + '\n');
  for (const r of rows) console.log([r.agent, r.trial, r.criterion, r.result, r.reason, r.file ?? '-', (r.paths ?? []).join(',') || '-'].join('\t'));
}

if (import.meta.main) {
  const [cmd = '', ...rest] = process.argv.slice(2);
  if (Object.keys(process.env).some((k) => k.startsWith('XAIBO_V1CQ_'))) { process.stderr.write('discover: test overrides (XAIBO_V1CQ_*) are refused in the live block\n'); process.exit(3); }
  const c = ctx({});
  const agent = (s = ''): DAgent => ((AGENTS_D as readonly string[]).includes(s) ? s as DAgent : die('agent: gemini|agy|claude'));
  const slot = (s = ''): Slot => (s === 'a' || s === 'b' ? s : die('slot: a|b'));
  const int = (s = '') => (/^-?\d+$/.test(s) ? Number(s) : die('exit code expected'));
  const word = (s = '') => (/^[a-z0-9-]+$/.test(s) ? s : die('bad name'));
  const label = (s = ''): 'p1' | 'p2' => (s === 'p1' || s === 'p2' ? s : die('p1|p2'));
  const [x, y, z, w] = rest;
  try {
    if (cmd === 'init') await dinit(c, agent(x));
    else if (cmd === 'version') version(c, agent(x), slot(y), z === 'post' ? 'post' : 'pre');
    else if (cmd === 'snap-guard') snapGuard(c, word(x));
    else if (cmd === 'guard-compare') { if (!guardCompare(c, word(x))) process.exitCode = 1; }
    else if (cmd === 'control') control(c, agent(x), y === 'l' ? 'l' : 'r', z === 'after' ? 'after' : 'before', w === 'tcp' || w === 'dns' || w === 'quiet' ? w : die('tcp|dns|quiet'), int(rest[4]));
    else if (cmd === 'waitsup') await waitsup(c, agent(x), slot(y));
    else if (cmd === 'r-snap') rSnap(c, agent(x), word(y));
    else if (cmd === 'r-op') rOp(c, agent(x), layoutOk(agent(x), word(y)), z === 'add' || z === 'remove' ? z : die('add|remove'), int(w));
    else if (cmd === 'r-exit') rExit(c, agent(x), layoutOk(agent(x), word(y)), int(z));
    else if (cmd === 'r-restore') rRestore(c, agent(x), word(y));
    else if (cmd === 'l-snap') lSnap(c, agent(x));
    else if (cmd === 'l-sole') lSole(c, agent(x), word(y));
    else if (cmd === 'l-grant') lGrant(c, agent(x), word(y));
    else if (cmd === 'l-plan') console.log(lPlan(c, word(x)));
    else if (cmd === 'l-place') lPlace(c, word(x));
    else if (cmd === 'l-probe') lProbe(c);
    else if (cmd === 'l-check') lCheck(c, agent(x), word(y));
    else if (cmd === 'l-op') lOp(c, agent(x), word(y), word(z), int(w));
    else if (cmd === 'l-prompt') lPrompt(c, agent(x), word(y), label(z), int(w));
    else if (cmd === 'l-blocked') { if (!lBlocked(c, agent(x), word(y))) process.exitCode = 1; }
    else if (cmd === 'l-end') lEnd(c, agent(x), word(y));
    else if (cmd === 'l-allow') lAllow(c, agent(x), word(y));
    else if (cmd === 'market') market(c, word(x));
    else if (cmd === 'call') { // call <agent> <a|b> <0|1> <proj|cli> <capture> [--gemini-layout unset|custom] -- argv...; collector failures exit 3 (judge: stop)
      const sep = rest.indexOf('--');
      if (sep < 5 || sep === rest.length - 1) die('usage: call <agent> <slot> <0|1> <proj|cli> <capture> [layout] -- argv', 3);
      process.exitCode = await callD(c, agent(x), slot(y), z === '1', w === 'cli' ? 'cli' : w === 'proj' ? 'proj' : die('proj|cli', 3), rest[4] ?? '', rest.slice(5, sep), rest.slice(sep + 1))
        .catch((e: unknown) => { process.stderr.write('discover: ' + (e instanceof Error ? e.message : 'call failed') + '\n'); return 3; });
    }
    else if (cmd === 'argv') process.stdout.write(argvFor(c, agent(x), word(y), word(z), w ?? '', process.env.PATH ?? '').join('\0') + '\0');
    else if (cmd === 'watch') await watch(c, agent(x), word(y), label(z), int(w));
    else if (cmd === 'done') done(c, agent(x));
    else if (cmd === 'finish' || cmd === 'recover') { if (!dfinish(c, cmd === 'recover')) process.exitCode = 1; }
    else if (cmd === 'active') console.log(dactive(c) ?? '');
    else if (cmd === 'reduce') dreduce(c);
    else die('usage: see the header of spikes/v1c-mcp-q/discover.ts');
  } catch (e) {
    if (!(e instanceof BlockError)) throw e;
    process.stderr.write('discover: ' + e.message + '\n');
    process.exitCode = e.code;
  }
}
