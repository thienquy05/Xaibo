// XAIBO-PROD-702 (V1A-T09; design .handoff/v1a-t09-t10-design.md Part A and its security review fixes H1, M1-M3, M8, M9, L1-L10):
// the owner's interactive worktree launch, in the service. New worktree is offered for a verified git repository only. Every git call
// goes through the v1-M hardened runner (preflight before each call, no hooks, filters, fsmonitor, transports or global config). The
// preview binds the base to an oid and lists every write; checkout filters in any .gitattributes at the base, info/attributes or a
// core.attributesFile make it unavailable (Q30), as do gitlinks (OQ4). Setup scripts are shown from the base commit, never run
// (SEC6). Destinations are a fresh folder in a private, symlink-free parent outside the repository, its git dir, every worktree,
// the data dir, the agent stores and mission roots. The digest binds config, attributes, parent identity, the candidate flag and
// the copy inventory (M3); creation recomputes it and answers changed on any difference. One creation at a time with the mission
// engine (L1); the pending row is journaled before git; the verified state is kept (never removed or pruned). Removal refuses
// worktrees in use (H1: stored sessions and every recorded launch), dirty, gitlinked, foreign or uncertain ones, is stale-checked,
// never forced and keeps the branch. Logs carry outcome codes and counts only (M9).
// ponytail: path checks then git are not race-free against a same-user swap (SEC5, as the engine); the post-create verify catches
// git writing through a swapped path as partial. Between Xaibo's last status check and git's removal a process outside Xaibo's view
// can still add an ignored file that git then deletes (review L9, a residual). The git lock xaibo-launch:<id> also blocks the
// owner's own git worktree remove until git worktree unlock (review L5). An embedded terminal counts as inside a worktree by its start
// cwd only: a shell started elsewhere that later changes into the worktree is not seen by main's in-use check (security review
// L-2, a residual beside L9); stored sessions and recorded launches still are.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, copyFileSync, lstatSync, openSync, readdirSync, readlinkSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from '../../shared/log.ts';
import { resolveRepository } from '../history/repository.ts';
import type { MissionStore } from '../missions/journal.ts';
import { fold, inside } from '../missions/tasks.ts';
import { succeeded, type RunResult } from '../spawn.ts';
import { CAP, copyInto, copyVerdict, measure, POLICIES, selectionProblem, type CopySeams, type Entry, type Measured } from './copy.ts';
import { findAdmin, gitRunner, preflightProblem, readTrim, resolveGit, serialCreation } from './engine.ts';
import type { LaunchWorktreeRow, LaunchWorktreeStore, Policy } from './launch-store.ts';

export const SETUP_SCRIPTS = ['script/setup', 'scripts/setup.sh', 'bin/setup'] as const;
const LOCK = (id: string) => `xaibo-launch:${id}`;
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const ID = /^[\x21-\x7e]{1,128}$/;
const HEX = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const PREVIEW_MS = 10 * 60_000, PREVIEWS_MAX = 8, PAGE = 100, BRANCHES_MAX = 200, CANDIDATES_MAX = 10_000, BLOB_MAX = 64 << 10, ATTR_FILES_MAX = 32;
// ponytail (review L8): a fixed creation timeout until the App. E #29 evidence (a 50k-file checkout) sizes it
const ADD_MS = 120_000;
const uid = process.getuid?.();
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const realOr = (p: string) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const out = (r: RunResult) => r.stdout.toString('utf8');
const records = (s: string) => { const a = s.split('\0'); a.pop(); return a; }; // only complete NUL-terminated records

/** Branch names Xaibo creates: a conservative ref grammar, never under mission/ (review L1); git check-ref-format runs too. */
export function validBranch(b: unknown): b is string {
  if (typeof b !== 'string' || b.length > 100 || !BRANCH.test(b) || b.includes('..') || b.includes('//') || b.endsWith('/') || b.endsWith('.')) return false;
  if (b.toLowerCase().startsWith('mission/')) return false;
  return b.split('/').every((c) => c !== '' && !c.startsWith('.') && !c.endsWith('.lock'));
}
export const validFolder = (f: unknown): f is string => typeof f === 'string' && FOLDER.test(f);
/** L8: <repo folder>-<branch slug>, or null when that is not a valid folder name (the owner then names one). */
export function defaultFolder(repo: string, branch: string): string | null {
  const f = `${repo}-${branch.replaceAll('/', '-')}`;
  return validFolder(f) ? f : null;
}

export interface DigestInput {
  repoKey: string; repoTop: string; baseOid: string; destination: string; parent: { dev: number; ino: number }; branch: string; setup: readonly { path: string; oid: string }[];
  checkoutTotal: number; config: string; attributes: string; enumerationComplete: boolean; inventory: string;
  selections: readonly { rel: string; policy: string; bytes: number; entries: number }[];
}
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, canonical(x)])) : v;
/** The confirmation's binding: canonical JSON (key order and selection order do not matter), SHA-256. */
export function previewDigest(x: DigestInput): string {
  const selections = x.selections.map((s) => ({ rel: s.rel, policy: s.policy, bytes: s.bytes, entries: s.entries })).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return sha(JSON.stringify(canonical({ ...x, selections })));
}

/** Q30: a .gitattributes text that names a filter driver. */
export const attributesFilter = (text: string) => /(^|[ \t])filter=/m.test(text);
/** L2: .gitattributes files by basename at any depth; more than 32 is too many to scan (unavailable, never "no filter"). */
export function attributesPaths(paths: readonly string[]): string[] | 'too-many' {
  const found = paths.filter((p) => p === '.gitattributes' || p.endsWith('/.gitattributes'));
  return found.length > ATTR_FILES_MAX ? 'too-many' : found;
}
/** E2E only: no usable git, honoured only under the XAIBO_E2E marker with an explicit data dir. */
export const gitStubNone = (env: Record<string, string | undefined>) => env.XAIBO_E2E === '1' && !!env.XAIBO_DATA_DIR && env.XAIBO_GIT_STUB === 'none';

export type LaunchState = 'unbound' | 'live' | 'uncertain' | 'ended';
export interface InteractiveOptions {
  store: LaunchWorktreeStore; missions: Pick<MissionStore, 'openWorktrees'>; dataDir: string;
  /** Data dir + agent stores (bounds.ts); null or empty refuses every preview (L8). */
  denied: string[] | null | (() => string[] | null);
  /** H1: a stored session inside the path, live (true) or only uncertain (GA-6 R-S1); a recorded launch's state (ended only when known ended). */
  sessions: { cwdInUse(path: string): boolean | 'uncertain'; launchState(l: { key: string; nativeId: string | null; at: number }): LaunchState };
  log: Logger; git?: string | null;
  /** ponytail: test seams (a crash or a foreign write around git or a copy, a clone failure); production never passes them. */
  seams?: { beforeGit?: () => void; afterGit?: () => void; /** review L-5: the clone probe's answer */ cloneProbe?: () => boolean } & CopySeams;
  /** Test bounds: candidates listed, the byte cap, entries visited while measuring. */
  limits?: { candidates?: number; bytes?: number; entries?: number };
}
type Refused = { status: 'refused'; code: string; paths?: string[] };
const refused = (code: string, paths?: string[]): Refused => ({ status: 'refused', code, ...(paths ? { paths } : {}) });
interface Ask { cwd: string; base: string; branch: string; folder: string; parent: string | null }
interface Tree { mode: string; type: string; oid: string; path: string }
interface Inspected { repo: { key: string; top: string }; config: string; refs: string[]; oid: string; tree: Tree[]; attributes: string; setup: { path: string; oid: string; text: string | null }[] }
interface PartA extends Inspected { ask: Ask; parent: string; parentId: { dev: number; ino: number }; destination: string }
/** Review L-4: a held preview keeps the checkout's count and hash only; pages and measurements list it again. */
type Slim = Omit<PartA, 'tree'> & { checkoutTotal: number; treeHash: string };
const treeHash = (t: readonly Tree[]) => sha(JSON.stringify(t.map((x) => [x.mode, x.oid, x.path])));
const slim = ({ tree, ...a }: PartA): Slim => ({ ...a, checkoutTotal: tree.length, treeHash: treeHash(tree) });
interface Held { at: number; a: Slim; clone: boolean; cands: { complete: boolean; items: { rel: string; kind: string }[] }; sels: { rel: string; policy: Policy }[];
  m: Awaited<ReturnType<typeof measure>> | null; inventory: string; sameDevice: boolean; digest: string }

function readSmall(file: string): string | 'absent' | null {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || st.size > BLOB_MAX) return null;
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try { const b = Buffer.alloc(st.size); readSync(fd, b, 0, st.size, 0); return b.toString('utf8'); } finally { closeSync(fd); }
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : null; }
}
const taken = (refs: readonly string[], branch: string) => {
  const k = fold(`refs/heads/${branch}`);
  return refs.some((r) => { const f = fold(r); return f === k || f.startsWith(k + '/') || k.startsWith(f + '/'); }); // git cannot hold a/b beside a
};

export function createInteractiveWorktrees(o: InteractiveOptions) {
  const git = o.git !== undefined ? o.git : gitStubNone(process.env) ? null : resolveGit();
  const runner = git ? gitRunner({ dataDir: o.dataDir, git, lock: LOCK }) : null;
  const cap = { bytes: o.limits?.bytes ?? CAP.bytes, entries: CAP.entries };
  const deniedNow = () => (typeof o.denied === 'function' ? o.denied() : o.denied);
  const previews = new Map<string, Held>(), removals = new Map<string, { at: number; worktreeId: string; digest: string }>();
  const note = (event: string, code?: string, fields?: Record<string, number>) => o.log.log(`worktree_${event}${code ? '_' + code.replaceAll('-', '_') : ''}`, fields);
  const keep = <T extends { at: number }>(m: Map<string, T>, id: string, v: T) => {
    const now = Date.now();
    for (const [k, x] of m) if (now - x.at > PREVIEW_MS) m.delete(k);
    while (m.size >= PREVIEWS_MAX) m.delete(m.keys().next().value!);
    m.set(id, v);
  };
  const take = <T extends { at: number }>(m: Map<string, T>, id: unknown, keepIt = false): T | null => {
    if (typeof id !== 'string') return null;
    const v = m.get(id);
    if (!keepIt) m.delete(id);
    return v && Date.now() - v.at <= PREVIEW_MS ? v : null;
  };

  /** The base commit's tree (recursive), bounded; over the cap is refused, never a partial list. */
  async function listTree(top: string, oid: string): Promise<Tree[] | { refused: string }> {
    const ls = await runner!.safe(top, ['ls-tree', '-r', '-z', '--full-tree', oid], [], { timeoutMs: 60_000, maxBytes: 64 << 20 });
    if ('refused' in ls) return ls;
    if (ls.r.overflow) return { refused: 'too-large' };
    if (!succeeded(ls.r)) return { refused: 'git-failed' };
    const tree: Tree[] = [];
    for (const rec of records(out(ls.r))) {
      const m = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40,64})\t(.+)$/s.exec(rec);
      if (!m) return { refused: 'git-failed' };
      tree.push({ mode: m[1]!, type: m[2]!, oid: m[3]!, path: m[4]! });
    }
    return tree;
  }
  /** Review L-4: the held preview's checkout, listed again and checked against its hash. */
  async function relist(a: Slim): Promise<Tree[] | { refused: string }> {
    if (!runner) return { refused: 'no-git' };
    const t = await listTree(a.repo.top, a.oid);
    return 'refused' in t ? t : treeHash(t) === a.treeHash ? t : { refused: 'changed' };
  }
  /** Review L-5: whether the destination volume clones files, probed once per volume with two private files in Xaibo's data
   *  folder. ponytail: a data folder on another volume than the destination counts as no clone (copy); probe in the destination's
   *  parent if that is too strict. */
  const probes = new Map<number, boolean>();
  function cloneProbe(parentDev: number): boolean {
    if (o.seams?.cloneProbe) return o.seams.cloneProbe();
    const known = probes.get(parentDev);
    if (known !== undefined) return known;
    let ok = false;
    const dir = path.join(o.dataDir, 'missions'), a = path.join(dir, `.clone-probe-${randomUUID()}`), b = `${a}-clone`;
    try {
      if (runner?.setup() && lstatSync(dir).dev === parentDev) {
        writeFileSync(a, 'x', { flag: 'wx', mode: 0o600 });
        copyFileSync(a, b, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
        ok = true;
      }
    } catch { /* not cloned */ } finally { for (const f of [a, b]) rmSync(f, { force: true }); }
    probes.set(parentDev, ok);
    return ok;
  }

  /** Repository identity, refused config, base, the base tree, checkout filters, gitlinks and setup scripts. */
  async function inspect(cwd: string, base: string): Promise<Inspected | { refused: string }> {
    if (!runner) return { refused: 'no-git' };
    if (typeof cwd !== 'string') return { refused: 'invalid' };
    const repo = resolveRepository(cwd);
    if (repo.kind !== 'repository') return { refused: 'not-repository' };
    if (!runner.setup()) return { refused: 'setup' };
    const top = repo.worktree, key = repo.key;
    const c = await runner.g(top, ['config', '--list', '--show-scope', '-z']);
    if (!succeeded(c)) return { refused: 'git-failed' };
    const config = out(c);
    const p = preflightProblem(config);
    if (p) return { refused: p };
    const parts = config.split('\0');
    for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i] !== 'command' && parts[i + 1]!.split('\n')[0]!.toLowerCase() === 'core.attributesfile') return { refused: 'filter' }; // L2
    const rf = await runner.safe(top, ['for-each-ref', '--format=%(refname)', 'refs/heads/']);
    if ('refused' in rf) return rf;
    if (!succeeded(rf.r)) return { refused: 'git-failed' };
    const refs = out(rf.r).split('\n').filter(Boolean);
    if (base !== 'HEAD' && (typeof base !== 'string' || !refs.includes(`refs/heads/${base}`))) return { refused: 'invalid' }; // OQ7: HEAD or a listed local branch
    const rp = await runner.safe(top, ['rev-parse', '--verify', '-q', `${base === 'HEAD' ? 'HEAD' : `refs/heads/${base}`}^{commit}`]);
    if ('refused' in rp) return rp;
    const oid = succeeded(rp.r) ? out(rp.r).trim() : '';
    if (!HEX.test(oid)) return { refused: 'base' };
    const present = await runner.safe(top, ['cat-file', '-e', `${oid}^{commit}`]);
    if ('refused' in present) return present;
    if (!succeeded(present.r)) return { refused: 'base' };
    const tree = await listTree(top, oid);
    if ('refused' in tree) return tree;
    if (tree.some((t) => t.type === 'commit')) return { refused: 'submodules' }; // OQ4
    const blob = async (oidOf: string): Promise<string | null> => {
      const r = await runner.safe(top, ['cat-file', 'blob', oidOf], [], { maxBytes: BLOB_MAX });
      if ('refused' in r || !succeeded(r.r)) return null;
      try { return new TextDecoder('utf-8', { fatal: true }).decode(r.r.stdout); } catch { return null; }
    };
    const ap = attributesPaths(tree.map((t) => t.path));
    if (ap === 'too-many') return { refused: 'filter' };
    const files = ap.map((p) => tree.find((t) => t.path === p)!);
    for (const f of files) { const t = await blob(f.oid); if (t === null || attributesFilter(t)) return { refused: 'filter' }; }
    const info = readSmall(path.join(key, 'info', 'attributes'));
    if (info === null || (info !== 'absent' && attributesFilter(info))) return { refused: 'filter' };
    const setup: Inspected['setup'] = [];
    for (const s of SETUP_SCRIPTS) {
      const t = tree.find((x) => x.path === s && x.type === 'blob');
      if (t) setup.push({ path: s, oid: t.oid, text: await blob(t.oid) }); // SEC6: shown from the base commit only, never run
    }
    return { repo: { key, top }, config: sha(config), refs, oid, tree, attributes: sha(JSON.stringify([files.map((f) => [f.path, f.oid]), info])), setup };
  }

  /** Part A of a preview, recomputed from scratch at creation. */
  async function compute(ask: Ask): Promise<PartA | { refused: string }> {
    if (!runner) return { refused: 'no-git' };
    if (!validBranch(ask.branch) || !validFolder(ask.folder) || typeof ask.base !== 'string' || (ask.parent !== null && typeof ask.parent !== 'string')) return { refused: 'invalid' };
    const denied = deniedNow();
    if (!denied || denied.length === 0) return { refused: 'denied' }; // L8: fail closed
    const i = await inspect(ask.cwd, ask.base);
    if ('refused' in i) return i;
    const cr = await runner.safe(i.repo.top, ['check-ref-format', `refs/heads/${ask.branch}`]);
    if ('refused' in cr) return cr;
    if (!succeeded(cr.r)) return { refused: 'invalid' };
    if (taken(i.refs, ask.branch)) return { refused: 'branch-exists' };
    const parent = ask.parent ?? path.dirname(i.repo.top);
    if (!path.isAbsolute(parent) || path.normalize(parent) !== parent || parent.includes('\0') || (parent !== '/' && parent.endsWith('/'))) return { refused: 'parent' };
    let cur = path.parse(parent).root;
    for (const seg of parent.slice(cur.length).split(path.sep).filter(Boolean)) {
      cur = path.join(cur, seg);
      try { if (lstatSync(cur).isSymbolicLink()) return { refused: 'parent' }; } catch { return { refused: 'parent' }; }
    }
    const st = statSync(parent);
    if (!st.isDirectory() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o022) !== 0) return { refused: 'parent' };
    const destination = path.join(parent, ask.folder);
    const wl = await runner.safe(i.repo.top, ['worktree', 'list', '--porcelain', '-z']);
    if ('refused' in wl) return wl;
    if (!succeeded(wl.r)) return { refused: 'git-failed' };
    const worktrees = records(out(wl.r)).filter((l) => l.startsWith('worktree ')).map((l) => realOr(l.slice(9)));
    const roots = [i.repo.key, i.repo.top, ...worktrees, ...denied.map(realOr), ...o.missions.openWorktrees().map((w) => w.root)];
    if (roots.some((r) => inside(destination, r) || inside(r, destination))) return { refused: 'inside' };
    try { lstatSync(destination); return { refused: 'path-exists' }; } catch { /* absent */ }
    try { if (readdirSync(parent).some((n) => fold(n) === fold(ask.folder))) return { refused: 'path-exists' }; } catch { return { refused: 'parent' }; }
    return { ...i, ask, parent, parentId: { dev: st.dev, ino: st.ino }, destination };
  }
  const digestOf = (a: Slim, h: Pick<Held, 'cands' | 'inventory'> & { selections: readonly Measured[] }) => previewDigest({
    repoKey: a.repo.key, repoTop: a.repo.top, baseOid: a.oid, destination: a.destination, parent: a.parentId, branch: a.ask.branch,
    setup: a.setup.map((s) => ({ path: s.path, oid: s.oid })), checkoutTotal: a.checkoutTotal, config: a.config, attributes: a.attributes,
    enumerationComplete: h.cands.complete, inventory: h.inventory, selections: h.selections,
  });
  /** Ignored candidates in the repository top (none selected, Q26); bounded, only complete records, overflow is incomplete. */
  async function candidates(top: string): Promise<Held['cands']> {
    const r = await runner!.safe(top, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'], [], { maxBytes: 1 << 20 });
    if ('refused' in r) return { complete: false, items: [] };
    const recs = records(out(r.r)), max = o.limits?.candidates ?? CANDIDATES_MAX;
    const items = recs.slice(0, max).map((rec) => {
      const rel = rec.endsWith('/') ? rec.slice(0, -1) : rec;
      let kind = 'other';
      try { const s = lstatSync(path.join(top, rel)); kind = s.isDirectory() ? 'dir' : s.isFile() ? 'file' : s.isSymbolicLink() ? 'link' : 'other'; } catch { /* gone */ }
      return { rel, kind };
    });
    return { complete: succeeded(r.r) && recs.length <= max, items };
  }
  const reply = (id: string, h: Held) => ({
    status: 'ok' as const, previewId: id, digest: h.digest, repo: { key: h.a.repo.key, top: h.a.repo.top }, base: { ref: h.a.ask.base, oid: h.a.oid },
    destination: h.a.destination, branch: h.a.ask.branch,
    writes: [{ category: 'checkout', count: h.a.checkoutTotal }, { category: 'git-file', path: path.join(h.a.destination, '.git') }, { category: 'branch', ref: `refs/heads/${h.a.ask.branch}` },
      { category: 'metadata', path: path.join(h.a.repo.key, 'worktrees') }, { category: 'manifest' }, { category: 'copies', count: h.sels.length }],
    setup: h.a.setup, candidates: { complete: h.cands.complete, total: h.cands.items.length, items: h.cands.items.slice(0, PAGE) }, selections: h.m?.selections ?? [],
  });

  const launchRows = () => o.store.openChecked();
  /** Review L-1: null when every untracked path is a done Xaibo copy and nothing tracked changed; else the refusal code. */
  async function untrackedNotOurs(w: LaunchWorktreeRow): Promise<string | null> {
    const admin = findAdmin(w.repo_key, w.path);
    if (!admin || !runner) return 'not-ours';
    const st = await runner.safe(w.path, ['status', '--porcelain', '-z', '--untracked-files=all', '--ignored=no'], ['--git-dir', admin, '--work-tree', w.path], { maxBytes: 64 << 20 });
    if ('refused' in st) return st.refused;
    if (!succeeded(st.r)) return 'git-failed';
    const ours = new Set(o.store.copies(w.id).filter((r) => r.state === 'done').map((r) => r.rel));
    return records(out(st.r)).every((x) => x.startsWith('?? ') && ours.has(x.slice(3))) ? null : 'dirty';
  }
  /** H1, GA-6 R-S1: in-use while something live or starting holds w; uncertain-session while only an uncertain session or launch does. */
  const inUse = (w: LaunchWorktreeRow): 'in-use' | 'uncertain-session' | null => {
    const cwd = o.sessions.cwdInUse(w.path);
    if (cwd === true) return 'in-use';
    const states = o.store.launches(w.id).map((l) => o.sessions.launchState(l));
    if (states.some((s) => s === 'live' || s === 'unbound')) return 'in-use';
    return cwd === 'uncertain' || states.includes('uncertain') ? 'uncertain-session' : null;
  };
  /** What removing w deletes, or why it is refused. untracked: unchanged copies git reports untracked (L4). */
  async function removal(w: LaunchWorktreeRow): Promise<{ refused: string; paths?: string[] } | { digest: string; untracked: number; view: { directory: string; checkoutFiles: number; deletions: string[]; links: { rel: string; target: string }[]; branch: string } }> {
    if (w.state !== 'created' && w.state !== 'partial') return { refused: 'invalid' };
    if (!runner || !runner.setup()) return { refused: 'no-git' };
    const admin = findAdmin(w.repo_key, w.path);
    if (!admin || readTrim(path.join(admin, 'locked')) !== LOCK(w.id) || readTrim(path.join(w.path, '.git')) !== `gitdir: ${admin}`) return { refused: 'not-ours' };
    const busy = inUse(w);
    if (busy) return { refused: busy };
    const rows = o.store.copies(w.id);
    const unsure = rows.filter((r) => r.state === 'uncertain');
    if (unsure.length) return { refused: 'uncertain', paths: unsure.map((r) => r.rel) };
    const gd = ['--git-dir', admin, '--work-tree', w.path];
    const ls = await runner.safe(w.path, ['ls-files', '-s', '-z'], gd, { maxBytes: 64 << 20 });
    if ('refused' in ls) return ls;
    if (!succeeded(ls.r)) return { refused: ls.r.overflow ? 'too-large' : 'git-failed' };
    const staged = records(out(ls.r));
    if (staged.some((e) => e.startsWith('160000 '))) return { refused: 'gitlink' };
    const st = await runner.safe(w.path, ['status', '--porcelain', '-z', '--untracked-files=all', '--ignored=traditional'], gd, { maxBytes: 64 << 20 });
    if ('refused' in st) return st;
    if (!succeeded(st.r)) return { refused: st.r.overflow ? 'too-large' : 'git-failed' }; // an incomplete inventory never removes
    const done = new Map(rows.filter((r) => r.state === 'done').map((r) => [r.rel, r]));
    const dirty: string[] = [], changed: string[] = [], only: string[] = [], foreign: string[] = [], deletions: string[] = [], links: { rel: string; target: string }[] = [];
    let untracked = 0;
    const recs = records(out(st.r));
    for (let i = 0; i < recs.length; i++) {
      const code = recs[i]!.slice(0, 2), rel = recs[i]!.slice(3);
      if (code[0] === 'R' || code[0] === 'C') i++; // the rename source follows
      if (code !== '??' && code !== '!!') { dirty.push(rel); continue; }
      const row = done.get(rel);
      if (!row) { (code === '??' ? dirty : foreign).push(rel); continue; }
      let v: ReturnType<typeof copyVerdict> = 'changed';
      try {
        const d = lstatSync(path.join(w.path, rel), { bigint: true });
        let s: { dev: bigint; ino: bigint } | null = null;
        try { const x = lstatSync(path.join(w.repo_top, rel), { bigint: true }); s = { dev: x.dev, ino: x.ino }; } catch { /* source gone */ }
        v = copyVerdict(row, { ino: d.ino, size: d.size, mtimeNs: d.mtimeNs, ctimeNs: d.ctimeNs, nlink: d.nlink }, s);
        if (v === 'unchanged') { if (row.kind === 'link') links.push({ rel, target: readlinkSync(path.join(w.path, rel)) }); else deletions.push(rel); if (code === '??') untracked++; }
      } catch { /* changed */ }
      if (v === 'changed') changed.push(rel); else if (v === 'only-copy') only.push(rel);
    }
    if (dirty.length) return { refused: 'dirty' };
    if (changed.length) return { refused: 'changed', paths: changed };
    if (only.length) return { refused: 'only-copy', paths: only };
    if (foreign.length) return { refused: 'foreign', paths: foreign };
    const view = { directory: w.path, checkoutFiles: staged.length, deletions, links, branch: w.branch };
    return { digest: sha(JSON.stringify([out(st.r), staged.length, view, rows.map((r) => [r.seq, r.state, String(r.dstIno), String(r.dstCtimeNs)])])), untracked, view };
  }

  return {
    async options(c: { cwd: string }): Promise<{ available: true; branches: string[]; defaultBranchName: string; defaultFolder: string | null; repoFolder: string } | { available: false; reason: string }> {
      const i = await inspect(c.cwd, 'HEAD');
      if ('refused' in i) return { available: false, reason: i.refused };
      let n = 1;
      while (taken(i.refs, `xaibo/wt-${n}`)) n++;
      const name = `xaibo/wt-${n}`;
      return { available: true, branches: i.refs.map((r) => r.slice('refs/heads/'.length)).sort().slice(0, BRANCHES_MAX), defaultBranchName: name, defaultFolder: defaultFolder(path.basename(i.repo.top), name), repoFolder: path.basename(i.repo.top) };
    },

    async preview(c: { previewId: string } & Ask) {
      if (typeof c.previewId !== 'string' || !ID.test(c.previewId)) return refused('invalid');
      const a = await compute({ cwd: c.cwd, base: c.base, branch: c.branch, folder: c.folder, parent: c.parent });
      if ('refused' in a) { note('refused', a.refused); return refused(a.refused); }
      const cands = await candidates(a.repo.top);
      const h: Held = { at: Date.now(), a: slim(a), clone: false, cands, sels: [], m: null, inventory: sha('[]'), sameDevice: false, digest: '' };
      h.digest = digestOf(h.a, { ...h, selections: [] });
      keep(previews, c.previewId, h);
      return reply(c.previewId, h);
    },

    async page(c: { previewId: string; list: string; cursor: number }) {
      const h = take(previews, c.previewId, true);
      if (!h) return refused('expired');
      let tree: Tree[] | null = null;
      if (c.list === 'checkout') { const t = await relist(h.a); if ('refused' in t) return refused(t.refused); tree = t; }
      const all = tree ? tree.map((t) => t.path) : c.list === 'candidates' ? h.cands.items.map((x) => x.rel) : c.list === 'setup' ? h.a.setup.map((s) => s.path) : null;
      if (!all || !Number.isSafeInteger(c.cursor) || c.cursor < 0) return refused('invalid');
      const next = c.cursor + PAGE < all.length ? c.cursor + PAGE : null;
      return { status: 'ok' as const, items: all.slice(c.cursor, c.cursor + PAGE), next, total: all.length };
    },

    /** M2/M8: a new preview (new id, new digest) with the measured selections; an over-cap or incomplete one cannot authorize. */
    async measure(c: { previewId: string; newPreviewId: string; selections: { rel: string; policy: Policy }[] }) {
      const h = take(previews, c.previewId, true);
      if (!h) return refused('expired');
      if (typeof c.newPreviewId !== 'string' || !ID.test(c.newPreviewId) || !Array.isArray(c.selections) || c.selections.length > 200) return refused('invalid');
      const sels = c.selections;
      const tree = await relist(h.a);
      if ('refused' in tree) return refused(tree.refused);
      const tracked = tree.map((t) => t.path), files = new Set(tracked.map(fold));
      for (const [i, s] of sels.entries()) {
        if (!s || typeof s !== 'object' || !(POLICIES as readonly string[]).includes(s.policy)) return refused('invalid');
        const segs = typeof s.rel === 'string' ? s.rel.split('/') : [];
        if (segs.slice(0, -1).some((_, k) => files.has(fold(segs.slice(0, k + 1).join('/'))))) return refused('link-parent'); // a tracked file (a symlink) where a folder must be
        const p = selectionProblem(s.rel, { tracked, others: sels.filter((_, j) => j !== i).map((x) => x.rel) });
        if (p) return refused(p);
        if (!h.cands.items.some((x) => x.rel === s.rel || (x.kind === 'dir' && s.rel.startsWith(x.rel + '/')))) return refused('not-candidate');
        const up = path.posix.dirname(s.rel); // review L-7: its folder must exist in the checkout (an ignored folder does not)
        if (up !== '.' && !tracked.some((t) => t.startsWith(up + '/'))) return refused('parent');
      }
      let sameDevice = false, parentDev = -1;
      try { parentDev = lstatSync(h.a.parent).dev; sameDevice = lstatSync(h.a.repo.top).dev === parentDev; } catch { /* another volume */ }
      const cloneOk = sameDevice && cloneProbe(parentDev);
      const m = await measure(h.a.repo.top, sels, { sameDevice, cloneOk, ...(o.limits?.entries ? { visits: o.limits.entries } : {}), deadline: Date.now() + 10_000, cap });
      const inventory = sha(JSON.stringify(m.entries.map((e: Entry) => [e.rel, e.kind, String(e.dev), String(e.ino), String(e.size), String(e.mtimeNs)])));
      const n: Held = { ...h, at: Date.now(), clone: cloneOk, sels: sels.map((s) => ({ rel: s.rel, policy: s.policy })), m, inventory, sameDevice, digest: '' };
      n.digest = digestOf(h.a, { ...n, selections: m.selections });
      keep(previews, c.newPreviewId, n);
      return { ...reply(c.newPreviewId, n), authorizes: m.authorizes, totals: m.totals };
    },

    async create(c: { commandId: string; previewId: string; digest: string }) {
      const h = take(previews, c.previewId);
      if (!h) return refused('expired');
      if (typeof c.commandId !== 'string' || !ID.test(c.commandId) || typeof c.digest !== 'string') return refused('invalid');
      if (h.sels.length && !h.m?.authorizes) { note('refused', 'measure'); return refused('measure'); }
      const a = await compute(h.a.ask);
      if ('refused' in a || digestOf(slim(a), { ...h, selections: h.m?.selections ?? [] }) !== h.digest || c.digest !== h.digest) { note('changed'); return { status: 'changed' as const }; }
      type Added = { id: string; v: Awaited<ReturnType<NonNullable<typeof runner>['verify']>>; state: string; reason: string | undefined };
      // review L1: one creation at a time with the mission engine; GA-6 R-S5: settled inside, so a reconcile never judges it pending
      const res = await serialCreation(async (): Promise<{ refused: string } | Added> => {
        const rec = o.store.record({ commandId: c.commandId, repoKey: a.repo.key, repoTop: a.repo.top, root: a.parent, path: a.destination, pathKey: fold(a.destination),
          branch: a.ask.branch, branchKey: fold(a.ask.branch), base: a.oid, digest: h.digest });
        if (!rec.ok) return { refused: rec.code };
        if (rec.duplicate) return { refused: 'duplicate' }; // a replayed command id never runs git again
        const id = rec.value;
        o.seams?.beforeGit?.();
        const add = await runner!.safe(a.repo.top, ['worktree', 'add', '--lock', '--reason', LOCK(id), '--no-track', '-b', a.ask.branch, a.destination, a.oid], [], { timeoutMs: ADD_MS });
        o.seams?.afterGit?.();
        const v = await runner!.verify(a.repo.key, { id, path: a.destination, branch: a.ask.branch, base: a.oid });
        const okGit = !('refused' in add) && succeeded(add.r);
        const state = okGit ? v.state : v.state === 'created' ? 'partial' : v.state;
        const reason = state === 'created' ? undefined : 'refused' in add ? add.refused : v.reason ?? 'git-failed';
        o.store.transition({ worktreeId: id, to: state, ...(v.head ? { head: v.head } : {}), ...(reason ? { reason } : {}) });
        return { id, v, state, reason };
      });
      if ('refused' in res) { note('refused', res.refused); return refused(res.refused); }
      const { id, state, reason } = res;
      note(state);
      if (state !== 'created') return { status: state as 'partial' | 'failed', worktreeId: id, reason: reason! };
      const cwd = realOr(a.destination);
      if (!h.sels.length || !h.m) return { status: 'created' as const, worktreeId: id, cwd };
      const copies = await copyInto({ top: a.repo.top, wt: cwd, sels: h.sels, entries: h.m.entries, ancestors: h.m.ancestors, clone: h.clone, cap, seams: o.seams ?? {},
        intend: (rows) => o.store.intend(id, rows).ok, settle: (x) => o.store.settle(id, x).ok });
      note('copied', undefined, { count: copies.items.filter((x) => x.state === 'done').length, skipped: copies.items.filter((x) => x.state !== 'done').length });
      return { status: 'created' as const, worktreeId: id, cwd, copies };
    },

    list: async () => o.store.list().map((w) => ({ id: w.id, path: w.path, branch: w.branch, state: w.state, reason: w.reason, repoTop: w.repo_top })),

    /** H1: a launch into a worktree is recorded before Terminal or the embedded terminal opens; removal refuses until it is known ended. */
    async recordLaunch(c: { commandId: string; cwd: string; key: string; nativeId: string | null }): Promise<{ ok: true; worktreeId: string | null } | Refused> {
      if (typeof c.cwd !== 'string' || typeof c.key !== 'string' || !ID.test(c.key) || (c.nativeId !== null && typeof c.nativeId !== 'string')) return refused('invalid');
      const cwd = realOr(c.cwd);
      const rows = launchRows();
      if (!rows) return refused('unavailable'); // review L-6: unreadable is never "outside every worktree"
      const w = rows.find((x) => inside(cwd, x.path));
      if (!w) return { ok: true, worktreeId: null };
      if (w.state === 'pending' || w.state === 'removing') return refused('worktree'); // review M-2: outcome unknown or being removed
      const r = o.store.recordLaunch(w.id, c.key, c.nativeId);
      return r.ok ? { ok: true, worktreeId: w.id } : refused(r.code);
    },

    /** GA-3 d4: main proved the launch never spawned (removeProvisional spawned: false); its record stops blocking removal. */
    async forgetLaunch(c: { key: string }): Promise<{ ok: true } | Refused> {
      if (typeof c.key !== 'string' || !ID.test(c.key)) return refused('invalid');
      const r = o.store.forgetLaunch(c.key);
      return r.ok ? { ok: true } : refused(r.code);
    },

    async removalPreview(c: { removalId: string; worktreeId: string }) {
      if (typeof c.removalId !== 'string' || !ID.test(c.removalId)) return refused('invalid');
      const w = typeof c.worktreeId === 'string' ? o.store.get(c.worktreeId) : null;
      if (!w) return refused('invalid');
      const r = await removal(w);
      if ('refused' in r) { note('removal_refused', r.refused); return refused(r.refused, r.paths); }
      keep(removals, c.removalId, { at: Date.now(), worktreeId: w.id, digest: r.digest });
      return { status: 'ok' as const, removalId: c.removalId, digest: r.digest, ...r.view };
    },

    /** Individually owner-confirmed (main's sheet). Recomputed: anything new since the preview answers changed; never --force. */
    async remove(c: { commandId: string; removalId: string; digest: string }) {
      const h = take(removals, c.removalId);
      if (!h) return refused('expired');
      const w = o.store.get(h.worktreeId);
      if (!w) return refused('invalid');
      const busy = inUse(w);
      if (busy) { note('removal_refused', busy); return refused(busy); }
      const r = await removal(w);
      if ('refused' in r || r.digest !== h.digest || c.digest !== h.digest) { note('removal_changed'); return { status: 'changed' as const }; }
      const own = o.store.ownerRemove({ worktreeId: w.id, removalId: c.removalId });
      if (!own.ok) return refused(own.code);
      // review M-2, L-1: once removing (no launch can be recorded now), in use and untracked files are checked again just before git
      const late = inUse(w) ?? await untrackedNotOurs(w);
      if (late) {
        o.store.transition({ worktreeId: w.id, to: w.state });
        note('removal_refused', late);
        return refused(late);
      }
      const common = ['--git-dir', w.repo_key];
      const un = await runner!.safe(w.repo_key, ['worktree', 'unlock', w.path], common);
      // L4: unchanged copies git reports untracked are Xaibo's own, checked just above; git would otherwise refuse them
      const rm = !('refused' in un) && succeeded(un.r) ? await runner!.safe(w.repo_key, [...(r.untracked ? ['-c', 'status.showUntrackedFiles=no'] : []), 'worktree', 'remove', w.path], common) : un;
      if ('refused' in rm || !succeeded(rm.r)) {
        await runner!.safe(w.repo_key, ['worktree', 'lock', '--reason', LOCK(w.id), w.path], common);
        const v = await runner!.verify(w.repo_key, w, false); // git can delete files before failing: the verified state, never an assumed one
        o.store.transition({ worktreeId: w.id, to: v.state === 'created' ? 'created' : 'partial', ...(v.state !== 'created' ? { reason: v.reason ?? 'remove-failed' } : {}) });
        note('removal_failed');
        return refused('refused' in rm ? rm.refused : 'git-failed');
      }
      o.store.transition({ worktreeId: w.id, to: 'removed' });
      o.store.prune(w.id);
      note('removed');
      return { status: 'removed' as const };
    },

    /** At start: rows against the disk (never removes or prunes); intended copies become uncertain, absent ones skipped (L5).
     *  GA-6 R-S5: serialized with creation, so a pending row is never judged while its git runs.
     *  ponytail: only the git step is serialized, not the copy phase that follows it: a reconcile during a launch's copy can
     *  mark that copy's intended rows uncertain (or skipped); serialize the copy phase too if reconcile ever runs past start. */
    reconcile: (): Promise<number> => serialCreation(async () => {
      if (!runner || !runner.setup()) return 0;
      let changed = 0;
      for (const w of o.store.open()) {
        if (w.state === 'removing') {
          const gone = !findAdmin(w.repo_key, w.path) && (() => { try { lstatSync(w.path); return false; } catch { return true; } })();
          if (!gone) await runner.safe(w.repo_key, ['worktree', 'lock', '--reason', LOCK(w.id), w.path], ['--git-dir', w.repo_key]);
          const to = gone ? 'removed' : (await runner.verify(w.repo_key, w, false)).state === 'created' ? 'created' : 'partial';
          if (o.store.transition({ worktreeId: w.id, to }).ok) changed++;
          if (to === 'removed') o.store.prune(w.id);
          continue;
        }
        const v = await runner.verify(w.repo_key, w, w.state === 'pending' || (w.state === 'partial' && w.head === null));
        const to = w.state === 'pending' ? v.state : v.state === 'created' ? 'created' : 'partial';
        if (to === w.state) continue;
        if (o.store.transition({ worktreeId: w.id, to, ...(v.head ? { head: v.head } : {}), ...(to !== 'created' ? { reason: v.reason ?? 'unverified' } : {}) }).ok) changed++;
      }
      o.store.uncertainCopies();
      for (const w of o.store.list()) for (const c of o.store.copies(w.id)) {
        if (c.state !== 'uncertain') continue;
        try { lstatSync(path.join(w.path, c.rel)); } catch (e) { const k = (e as NodeJS.ErrnoException).code; if (k === 'ENOENT' || k === 'ENOTDIR') o.store.absent(w.id, c.seq); }
      }
      return changed;
    }),
  };
}
export type InteractiveWorktrees = ReturnType<typeof createInteractiveWorktrees>;

/** One ask routed by main (parsed there; a: main's command id and fields). Each method checks its own fields again. */
export function answerWorktree(w: InteractiveWorktrees, a: { id: string; op: string } & Record<string, unknown>): Promise<unknown> {
  const s = (k: string) => a[k] as string;
  switch (a.op) {
    case 'options': return w.options({ cwd: s('cwd') });
    case 'preview': return w.preview({ previewId: s('previewId'), cwd: s('cwd'), base: s('base'), branch: s('branch'), folder: s('folder'), parent: a.parent as string | null });
    case 'page': return w.page({ previewId: s('previewId'), list: s('list'), cursor: a.cursor as number });
    case 'measure': return w.measure({ previewId: s('previewId'), newPreviewId: s('newPreviewId'), selections: a.selections as { rel: string; policy: Policy }[] });
    case 'create': return w.create({ commandId: a.id, previewId: s('previewId'), digest: s('digest') });
    case 'list': return w.list();
    case 'removalPreview': return w.removalPreview({ removalId: s('removalId'), worktreeId: s('worktreeId') });
    case 'remove': return w.remove({ commandId: a.id, removalId: s('removalId'), digest: s('digest') });
    default: return Promise.resolve(refused('invalid'));
  }
}
