// XAIBO-PROD-635 (V1M-T04; plan v1-M, design .handoff/v1m-t04-design.md and its security review): the S-39 mission worktree engine
// (FR-26 engine subset, D-37, SEC6, EC-111 engine cases). The first git process in src/. Every call runs the resolved git binary
// (never the /usr/bin/git stub) with a fixed argv, no inherited environment, no system or global config, an empty HOME, hooks pointed
// at an empty Xaibo directory and fsmonitor, submodules, transports, credentials, gc and maintenance off. A preflight before EVERY
// call refuses config that runs commands (config hooks, filters, includes, fsmonitor, ssh/askpass/credential helpers, unknown
// extensions). Worktree-scoped calls name the manifest's git dir explicitly. Creation copies no ignored files, runs no setup script,
// journals its manifest row before git runs and verifies the result; reconcile reports partial state and never removes or prunes;
// removal is owner-approved, refuses dirty, foreign or gitlinked worktrees, never forces and keeps the branch.
// ponytail: path checks then git are not race-free against a same-user swap (SEC5); the root must be private to this user, and T05
// must keep agent principals from writing the common config, info/, hooks and config.worktree.
import { accessSync, constants, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { privateDir, rootOnly } from '../fs-private.ts';
import { resolveRepository } from '../history/repository.ts';
import type { Approval, MissionStore, WorktreeRow } from '../missions/journal.ts';
import { fold, inside } from '../missions/tasks.ts';
import { isObj } from '../../shared/ipc.ts';
import { run, runSync, succeeded, type RunResult } from '../spawn.ts';

export interface Template { repoKey: string; repoTop: string; base: string; branchPrefix: string; root: string; create: true }
export type Fail = { ok: false; code: string };
const fail = (code: string): Fail => ({ ok: false, code });
const HEX = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const PREFIX = /^mission\/[a-z0-9][a-z0-9-]{0,63}$/;
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,71}$/; // a 64-character task id plus the V1M-T06 attempt prefix "<n>-" (code review L-4)
const MIN_GIT: [number, number] = [2, 36]; // code review L5: worktree list --porcelain -z
const LOCK = (id: string) => `xaibo-mission:${id}`;
const uid = process.getuid?.();
export const realOr = (p: string) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };

export function branchName(prefix: unknown, taskId: unknown): string | null {
  if (typeof prefix !== 'string' || !PREFIX.test(prefix) || typeof taskId !== 'string' || !TASK.test(taskId)) return null;
  if (taskId.includes('..') || taskId.endsWith('.') || taskId.endsWith('.lock')) return null;
  return `${prefix}/${taskId}`;
}
export function worktreeName(runId: string, taskId: string): string | null {
  const short = typeof runId === 'string' ? runId.slice(0, 8) : '';
  return /^[A-Za-z0-9-]{8}$/.test(short) && branchName('mission/x', taskId) ? `${short}-${taskId}` : null;
}

const missionsDir = (data: string) => path.join(data, 'missions');
export const gitEnv = (data: string): Record<string, string> => ({
  PATH: '/usr/bin:/bin', HOME: path.join(missionsDir(data), 'git-home'), LC_ALL: 'C',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false',
  SSH_ASKPASS: '/usr/bin/false', GIT_ALLOW_PROTOCOL: '', GIT_PROTOCOL_FROM_USER: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0',
  GIT_NO_LAZY_FETCH: '1',
  // XAIBO-PROD-793 (V1D-T05a): with no configured identity git guesses one and resolves the host name for its email domain (DNS; found by the
  // traced Linux E2E); a fixed identity stops that and keeps user and host names out of reflogs. It also overrides a repo's own user.* (reflog
  // only: these runs make no commits); integration.ts sets its own for its commit-tree.
  GIT_AUTHOR_NAME: 'Xaibo', GIT_AUTHOR_EMAIL: 'xaibo@example.invalid', GIT_COMMITTER_NAME: 'Xaibo', GIT_COMMITTER_EMAIL: 'xaibo@example.invalid',
});
export const gitArgsPrefix = (cwd: string, data: string): string[] => ['-C', cwd,
  ...['core.hooksPath=' + path.join(missionsDir(data), 'no-hooks'), 'core.fsmonitor=false', 'submodule.recurse=false', 'protocol.allow=never',
    'credential.helper=', 'gc.auto=0', 'maintenance.auto=false', 'core.sshCommand=/usr/bin/false', 'advice.detachedHead=false',
    'worktree.useRelativePaths=false', 'core.excludesFile=/dev/null'].flatMap((c) => ['-c', c])]; // code review L6, L9

/** `git config --list --show-scope -z` output -> the first refused class, or null. Our own -c values (scope command) are ignored. */
export function preflightProblem(out: string): string | null {
  if (out === '') return null;
  if (!out.includes('\0')) return 'config';
  const parts = out.split('\0');
  if (parts.at(-1) === '') parts.pop();
  if (parts.length % 2) return 'config';
  for (let i = 0; i < parts.length; i += 2) {
    if (parts[i] === 'command') continue;
    const nl = parts[i + 1]!.indexOf('\n');
    const key = (nl < 0 ? parts[i + 1]! : parts[i + 1]!.slice(0, nl)).toLowerCase();
    const value = nl < 0 ? '' : parts[i + 1]!.slice(nl + 1).toLowerCase();
    if (key.startsWith('hook.')) return 'hook';
    if (key.startsWith('filter.')) return 'filter';
    if (key.startsWith('include.') || key.startsWith('includeif.')) return 'include';
    if (key === 'core.fsmonitor' && value !== 'false') return 'fsmonitor';
    if (key === 'core.worktree' || key === 'core.sshcommand' || key === 'core.askpass' || key.startsWith('credential.') || (key === 'submodule.recurse' && value !== 'false')) return 'config';
    if (key.startsWith('extensions.') && key !== 'extensions.worktreeconfig' && key !== 'extensions.objectformat') return 'extension';
  }
  return null;
}

/** The trusted git, at least MIN_GIT; null when unusable. macOS: the real git behind xcode-select (the /usr/bin/git stub can open an
 *  install dialog). XAIBO-PROD-790 (V1D-T04a, [L01-F1]): Linux: the system git at a fixed path, only as a regular file owned by root
 *  and not group- or world-writable, under root-owned directories nobody else can write, with no link on the way. `o` is for tests. */
export function resolveGit(o: { platform?: NodeJS.Platform; git?: string } = {}): string | null {
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  const platform = o.platform ?? process.platform;
  let git: string;
  if (platform === 'darwin') {
    const dir = runSync('/usr/bin/xcode-select', ['-p'], { timeoutMs: 5000, maxBytes: 4096, env })?.toString('utf8').trim();
    if (!dir || !path.isAbsolute(dir)) return null;
    git = path.join(dir, 'usr', 'bin', 'git');
  } else if (platform === 'linux') {
    git = o.git ?? '/usr/bin/git';
    if (!path.isAbsolute(git) || !rootOnly(git)) return null;
  } else return null;
  try { accessSync(git, constants.X_OK); } catch { return null; }
  const m = /git version (\d+)\.(\d+)/.exec(runSync(git, ['--version'], { timeoutMs: 5000, maxBytes: 4096, env })?.toString('utf8') ?? '');
  return m && (+m[1]! > MIN_GIT[0] || (+m[1]! === MIN_GIT[0] && +m[2]! >= MIN_GIT[1])) ? git : null;
}

/** A grant-bound template, revalidated at every use: explicit creation permission, pinned base, mission branch prefix and a private
 *  root outside the repository, its git dir and every denied root, with no symlinked component. */
export function parseTemplate(x: unknown, o: { denied: string[] | null }): { ok: true; template: Template } | Fail {
  if (!o.denied || o.denied.length === 0) return fail('denied');
  if (!isObj(x) || Object.keys(x).length !== 6 || x.create !== true || typeof x.repoKey !== 'string' || !x.repoKey || typeof x.repoTop !== 'string'
    || !path.isAbsolute(x.repoTop) || typeof x.base !== 'string' || !HEX.test(x.base) || typeof x.branchPrefix !== 'string' || !PREFIX.test(x.branchPrefix)
    || typeof x.root !== 'string' || !path.isAbsolute(x.root) || x.root !== path.normalize(x.root) || x.root.includes('\0')) return fail('invalid');
  let cur = path.parse(x.root).root;
  for (const seg of x.root.slice(cur.length).split(path.sep).filter(Boolean)) {
    cur = path.join(cur, seg);
    try { if (lstatSync(cur).isSymbolicLink()) return fail('root'); } catch { return fail('root'); }
  }
  let st;
  try { st = statSync(x.root); } catch { return fail('root'); }
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid) || (st.mode & 0o022) !== 0) return fail('root');
  const root = realOr(x.root);
  const repoTop = realOr(x.repoTop);
  if (inside(root, repoTop) || inside(repoTop, root) || inside(root, x.repoKey) || inside(x.repoKey, root)) return fail('root');
  if (o.denied.map(realOr).some((d) => inside(root, d) || inside(d, root))) return fail('denied');
  return { ok: true, template: { repoKey: x.repoKey, repoTop, base: x.base, branchPrefix: x.branchPrefix, root, create: true } };
}

/** The admin dir under <common>/worktrees whose gitdir file names <wt>/.git; null when none. */
export function findAdmin(common: string, wt: string): string | null {
  const dir = path.join(common, 'worktrees');
  let names: string[];
  try { names = readdirSync(dir); } catch { return null; }
  const want = path.join(wt, '.git');
  for (const n of names) {
    try { if (readFileSync(path.join(dir, n, 'gitdir'), 'utf8').trim() === want) return path.join(dir, n); } catch { /* not a worktree entry */ }
  }
  return null;
}
export const readTrim = (p: string) => { try { return readFileSync(p, 'utf8').trim(); } catch { return null; } };

/** XAIBO-PROD-702 (V1A-T09 review L1): one worktree creation at a time in this process, mission and interactive engines alike. */
let creating: Promise<unknown> = Promise.resolve();
export function serialCreation<T>(fn: () => Promise<T>): Promise<T> {
  const next = creating.then(fn, fn);
  creating = next.catch(() => {});
  return next;
}

/** XAIBO-PROD-702 (V1A-T09 review M1): the hardened runner shared by the mission and interactive engines, without templates.
 *  lock(id) is the owner's lock reason (xaibo-mission:<id> or xaibo-launch:<id>); verify checks it. */
export function gitRunner(o: { dataDir: string; git: string; lock: (id: string) => string }) {
  const { git } = o;
  const env = gitEnv(o.dataDir);
  const setup = () => {
    try { for (const d of [missionsDir(o.dataDir), path.join(missionsDir(o.dataDir), 'no-hooks'), path.join(missionsDir(o.dataDir), 'git-home')]) privateDir(d); return true; } catch { return false; }
  };
  const g = (cwd: string, args: string[], gitDir: string[] = [], lim: { timeoutMs?: number; maxBytes?: number } = {}) =>
    run(git, [...gitArgsPrefix(cwd, o.dataDir), ...gitDir, ...args], { timeoutMs: lim.timeoutMs ?? 30_000, maxBytes: lim.maxBytes ?? 1 << 20, env });
  /** Before every git call (security review H2), in that call's own context. */
  const preflight = async (cwd: string, gitDir: string[] = []): Promise<string | null> => {
    const r = await g(cwd, ['config', '--list', '--show-scope', '-z'], gitDir);
    return succeeded(r) ? preflightProblem(r.stdout.toString('utf8')) : 'git-failed';
  };
  const safe = async (cwd: string, args: string[], gitDir: string[] = [], lim: { timeoutMs?: number; maxBytes?: number } = {}): Promise<{ refused: string } | { r: RunResult }> => {
    const p = await preflight(cwd, gitDir);
    return p ? { refused: p } : { r: await g(cwd, args, gitDir, lim) };
  };

  /** created when path, metadata, lock (ours), branch and HEAD all verify; failed when git verifiably wrote nothing (no branch, no
   *  metadata, nothing or a non-directory at the path); otherwise partial with the first missing fact. */
  async function verify(common: string, w: { id: string; path: string; branch: string; base: string }, full = true): Promise<{ state: 'created' | 'failed' | 'partial'; reason?: string; head?: string }> {
    const admin = findAdmin(common, w.path);
    let isDir = false;
    try { const st = lstatSync(w.path); isDir = st.isDirectory() && !st.isSymbolicLink(); } catch { /* absent */ }
    const b = await safe(common, ['rev-parse', '--verify', '-q', `refs/heads/${w.branch}^{commit}`]);
    if ('refused' in b) return { state: 'partial', reason: b.refused };
    if (!succeeded(b.r) && b.r.code !== 1) return { state: 'partial', reason: 'git-failed' }; // code review L7: only exit 1 means absent
    const branchHead = succeeded(b.r) ? b.r.stdout.toString('utf8').trim() : null;
    if (!branchHead && !admin && !isDir) return { state: 'failed', reason: 'nothing-written' };
    if (!isDir) return { state: 'partial', reason: 'path' };
    if (!admin) return { state: 'partial', reason: 'metadata' };
    if (readTrim(path.join(w.path, '.git')) !== `gitdir: ${admin}`) return { state: 'partial', reason: 'metadata' };
    if (readTrim(path.join(admin, 'locked')) !== o.lock(w.id)) return { state: 'partial', reason: 'lock' };
    if (!full) return branchHead ? { state: 'created' } : { state: 'partial', reason: 'branch' }; // code review M3: agent commits are normal work
    if (branchHead !== w.base) return { state: 'partial', reason: 'branch' };
    const h = await safe(common, ['rev-parse', 'HEAD'], ['--git-dir', admin]);
    if ('refused' in h) return { state: 'partial', reason: h.refused };
    const head = succeeded(h.r) ? h.r.stdout.toString('utf8').trim() : null;
    return head === w.base ? { state: 'created', head } : { state: 'partial', reason: 'head' };
  }
  type Step = { refused: string } | { r: RunResult };
  type Row = { id: string; repo_key: string; path: string; branch: string; base: string; state: string; head: string | null };
  /** XAIBO-PROD-718 #7: creation's git step, shared by both engines. around runs the add (a caller already holding serialCreation
   *  passes it straight through; the mission engine takes the lock inside around, so its verify stays outside). git failing over a
   *  created-looking result is partial; reason: the add's refusal, else the verify's, for any state but created. */
  async function addVerified(repoTop: string, common: string, w: { id: string; path: string; branch: string; base: string },
    around: (add: () => Promise<Step>) => Promise<Step>, lim: { timeoutMs?: number } = {}) {
    const add = await around(() => safe(repoTop, ['worktree', 'add', '--lock', '--reason', o.lock(w.id), '--no-track', '-b', w.branch, w.path, w.base], [], lim));
    const v = await verify(common, w);
    const okGit = !('refused' in add) && succeeded(add.r);
    const state = okGit ? v.state : v.state === 'created' ? 'partial' : v.state;
    const reason = state === 'created' ? undefined : 'refused' in add ? add.refused : v.reason ?? 'git-failed';
    return { add, v, state, reason };
  }
  /** XAIBO-PROD-718 #7: open rows against the disk at start; never removes or prunes. An interrupted removal is re-locked before it is
   *  verified (code review M4); a row ever created (head recorded) is verified without the base check (re-review L1); a created or
   *  partial row never becomes failed (code review M2). transition: the caller's store write (its own command ids); true counts. */
  async function reconcileRows<W extends Row>(rows: readonly W[], transition: (w: W, t: { to: 'created' | 'partial' | 'failed' | 'removed'; head?: string; reason?: string }) => boolean) {
    let changed = 0;
    for (const w of rows) {
      if (w.state === 'removing') {
        const gone = !findAdmin(w.repo_key, w.path) && (() => { try { lstatSync(w.path); return false; } catch { return true; } })();
        if (!gone) await safe(w.repo_key, ['worktree', 'lock', '--reason', o.lock(w.id), w.path], ['--git-dir', w.repo_key]);
        const to = gone ? 'removed' : (await verify(w.repo_key, w, false)).state === 'created' ? 'created' : 'partial';
        if (transition(w, { to })) changed++;
        continue;
      }
      const v = await verify(w.repo_key, w, w.state === 'pending' || (w.state === 'partial' && w.head === null));
      const to = w.state === 'pending' ? v.state : v.state === 'created' ? 'created' : 'partial';
      if (to === w.state) continue;
      if (transition(w, { to, ...(v.head ? { head: v.head } : {}), ...(to !== 'created' ? { reason: v.reason ?? 'unverified' } : {}) })) changed++;
    }
    return changed;
  }
  /** XAIBO-PROD-718 #7: removal's git step, never --force: unlock, then remove only after a successful unlock (preArgs go before
   *  'worktree'); on any failure re-lock (even after a failed unlock) and restore the verified state (git can delete files before
   *  failing: never an assumed one). null once removed, else the failure code. */
  async function removeLocked(w: { id: string; repo_key: string; path: string; branch: string; base: string }, preArgs: string[],
    restore: (t: { to: 'created' | 'partial'; reason?: string }) => void): Promise<string | null> {
    const common = ['--git-dir', w.repo_key];
    const un = await safe(w.repo_key, ['worktree', 'unlock', w.path], common);
    const rm = !('refused' in un) && succeeded(un.r) ? await safe(w.repo_key, [...preArgs, 'worktree', 'remove', w.path], common) : un;
    if (!('refused' in rm) && succeeded(rm.r)) return null;
    await safe(w.repo_key, ['worktree', 'lock', '--reason', o.lock(w.id), w.path], common);
    const v = await verify(w.repo_key, w, false);
    restore({ to: v.state === 'created' ? 'created' : 'partial', ...(v.state !== 'created' ? { reason: v.reason ?? 'remove-failed' } : {}) });
    return 'refused' in rm ? rm.refused : 'git-failed';
  }
  return { env, setup, g, preflight, safe, verify, addVerified, reconcileRows, removeLocked };
}

/** ponytail (code review N11): beforeGit/afterGit are test seams (a foreign write, a crash between git and the manifest); production
 *  callers never pass them. */
export function createWorktreeEngine(o: { store: MissionStore; dataDir: string; denied: string[] | null; git?: string | null; beforeGit?: () => void; afterGit?: () => void }) {
  const git = o.git === undefined ? resolveGit() : o.git;
  const { env, setup, g, preflight, safe, verify, addVerified, reconcileRows, removeLocked } = gitRunner({ dataDir: o.dataDir, git: git ?? '', lock: LOCK });

  return {
    async available(): Promise<{ ok: true } | Fail> { return git ? { ok: true } : fail('no-git'); },

    /** XAIBO-PROD-648 (V1M-T15c review 2, 6): pins a run's integration target at approval: the existing target branch head is the
     *  template base; nothing at or under the task branch prefix may exist yet (git cannot hold both, and a later add -b would fail).
     *  Same hardened runner and preflight as every other call; Xaibo never creates the target. */
    async pinTarget(c: { repoTop: string; repoKey: string; target: string; prefix: string }): Promise<{ ok: true; base: string } | { ok: false; lock: string }> {
      if (!git) return { ok: false, lock: 'no-git' };
      if (!PREFIX.test(c.prefix) || !branchName(c.prefix, 'x') || !PREFIX.test(c.target)) return { ok: false, lock: 'template' };
      const repo = resolveRepository(c.repoTop);
      if (repo.kind !== 'repository' || repo.key !== c.repoKey) return { ok: false, lock: 'identity' };
      const t = await safe(c.repoTop, ['rev-parse', '--verify', '-q', 'refs/heads/' + c.target + '^{commit}']);
      if ('refused' in t) return { ok: false, lock: t.refused };
      if (!succeeded(t.r)) return { ok: false, lock: t.r.code === 1 ? 'target-missing' : 'git-failed' };
      const base = t.r.stdout.toString('utf8').trim();
      if (!HEX.test(base)) return { ok: false, lock: 'git-failed' };
      const used = await safe(c.repoTop, ['for-each-ref', '--count=1', '--format=%(refname)', 'refs/heads/' + c.prefix]);
      if ('refused' in used) return { ok: false, lock: used.refused };
      if (!succeeded(used.r)) return { ok: false, lock: 'git-failed' };
      return used.r.stdout.toString('utf8').trim() ? { ok: false, lock: 'branch-prefix-in-use' } : { ok: true, base };
    },

    /** V1M-T06 (XAIBO-PROD-637): label names the attempt ("<n>-<task>", review M2); base (default the template's) must be a commit
     *  that descends from the grant-bound template base (review M6). */
    async create(c: { commandId: string; runId: string; taskId: string; template: unknown; label?: string; base?: string }): Promise<{ ok: true; id: string; path: string; branch: string; head: string } | Fail> {
      if (!git) return fail('no-git');
      const t = parseTemplate(c.template, { denied: o.denied });
      if (!t.ok) return t;
      const tp = t.template;
      const repo = resolveRepository(tp.repoTop);
      if (repo.kind !== 'repository' || repo.key !== tp.repoKey || repo.worktree !== tp.repoTop.normalize('NFC')) return fail('identity');
      const name = worktreeName(c.runId, c.label ?? c.taskId);
      const branch = branchName(tp.branchPrefix, c.label ?? c.taskId);
      const want = c.base ?? tp.base;
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(want)) return fail('base');
      if (!name || !branch) return fail('invalid');
      const runState = o.store.run(c.runId);
      if (!runState || runState === 'unavailable') return fail('not-found');
      if (runState.state !== 'running') return fail('not-running'); // checked again inside recordWorktree's transaction
      if (o.store.isLatched(c.runId)) return fail('stopped'); // code review L8: before any git call
      if (o.store.task(c.runId, c.taskId)?.state !== 'claimed') return fail('invalid');
      if (!setup()) return fail('setup');
      const base = await safe(tp.repoTop, ['cat-file', '-e', `${tp.base}^{commit}`]);
      if ('refused' in base) return fail(base.refused);
      if (!succeeded(base.r)) return fail('base');
      if (want !== tp.base) {
        const own = await safe(tp.repoTop, ['cat-file', '-e', `${want}^{commit}`]);
        if ('refused' in own) return fail(own.refused);
        if (!succeeded(own.r)) return fail('base');
        const desc = await safe(tp.repoTop, ['merge-base', '--is-ancestor', tp.base, want]);
        if ('refused' in desc) return fail(desc.refused);
        if (!succeeded(desc.r)) return fail('base');
      }
      const list = await safe(tp.repoTop, ['worktree', 'list', '--porcelain', '-z']);
      if ('refused' in list) return fail(list.refused);
      if (!succeeded(list.r)) return fail('git-failed');
      const others = list.r.stdout.toString('utf8').split('\0').filter((l) => l.startsWith('worktree ')).map((l) => realOr(l.slice(9)));
      if (others.some((w) => inside(tp.root, w))) return fail('root'); // a root inside any existing worktree (review M6)
      const wtPath = path.join(tp.root, name);
      try { lstatSync(wtPath); return fail('path-exists'); } catch { /* absent */ }
      try { if (readdirSync(tp.root).some((n) => fold(n) === fold(name))) return fail('path-exists'); } catch { return fail('root'); }
      const refs = await safe(tp.repoTop, ['for-each-ref', '--format=%(refname)', 'refs/heads/']);
      if ('refused' in refs) return fail(refs.refused);
      if (!succeeded(refs.r)) return fail('git-failed');
      if (refs.r.stdout.toString('utf8').split('\n').some((r) => fold(r) === fold(`refs/heads/${branch}`))) return fail('branch-exists');
      const rec = o.store.recordWorktree({ commandId: c.commandId, runId: c.runId, taskId: c.taskId, repoKey: tp.repoKey, root: tp.root, path: wtPath,
        pathKey: fold(wtPath), branch, branchKey: fold(branch), base: want });
      if (!rec.ok) return fail(rec.code);
      if (rec.duplicate) return fail('duplicate'); // code review M1: a replayed command id never runs git again
      const id = rec.value;
      const { add, v, state, reason } = await addVerified(tp.repoTop, tp.repoKey, { id, path: wtPath, branch, base: want }, (step) => serialCreation(async () => { // V1A-T09 review L1: never beside an interactive creation
        o.beforeGit?.();
        const a = await step();
        o.afterGit?.();
        return a;
      }));
      const moved = o.store.transitionWorktree({ commandId: `${c.commandId}:${state}`, worktreeId: id, to: state, ...(v.head ? { head: v.head } : {}),
        ...(reason !== undefined ? { reason } : {}) });
      if (!moved.ok) return fail(moved.code);
      if (state === 'created') return { ok: true, id, path: wtPath, branch, head: v.head! };
      return fail('refused' in add ? add.refused : 'git-failed');
    },

    /** V1M-T08 code review: a base blob's bytes through the isolated git (cat-file blob, never diff drivers or textconv), bounded. */
    async readBlob(c: { template: unknown; oid: string; maxBytes: number }): Promise<{ ok: true; bytes: Buffer } | Fail> {
      if (!git) return fail('no-git');
      if (typeof c.oid !== 'string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(c.oid) || !Number.isInteger(c.maxBytes) || c.maxBytes < 1) return fail('invalid');
      const t = parseTemplate(c.template, { denied: o.denied });
      if (!t.ok) return t;
      const repo = resolveRepository(t.template.repoTop);
      if (repo.kind !== 'repository' || repo.key !== t.template.repoKey) return fail('identity');
      if (!setup()) return fail('setup');
      const p = await preflight(t.template.repoTop);
      if (p) return fail(p);
      const r = await run(git, [...gitArgsPrefix(t.template.repoTop, o.dataDir), 'cat-file', 'blob', c.oid], { timeoutMs: 30_000, maxBytes: c.maxBytes, env });
      if (r.overflow) return fail('too-large');
      if (!succeeded(r)) return fail('git-failed');
      return { ok: true, bytes: r.stdout };
    },

    /** V1M-T06 code review H-1: one folder's entries at the pinned base (dir '' is the top), so callers can match names folded
     *  the way the disk does; never a pathspec. */
    async listDir(c: { template: unknown; base: string; dir: string }): Promise<{ ok: true; entries: { mode: string; name: string }[] } | Fail> {
      if (!git) return fail('no-git');
      const t = parseTemplate(c.template, { denied: o.denied });
      if (!t.ok) return t;
      const tp = t.template;
      const repo = resolveRepository(tp.repoTop);
      if (repo.kind !== 'repository' || repo.key !== tp.repoKey || repo.worktree !== tp.repoTop.normalize('NFC')) return fail('identity');
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(c.base) || typeof c.dir !== 'string' || c.dir.startsWith('/') || c.dir.endsWith('/') || /[\0\n]/.test(c.dir)) return fail('invalid');
      if (!setup()) return fail('setup');
      const p = await preflight(tp.repoTop);
      if (p) return fail(p);
      const r = await g(tp.repoTop, ['ls-tree', '-z', c.dir ? c.base + ':' + c.dir : c.base + '^{tree}']);
      if (r.overflow) return fail('overflow');
      if (!succeeded(r)) return fail('git-failed');
      const entries: { mode: string; name: string }[] = [];
      for (const rec of r.stdout.toString('utf8').split('\0')) {
        if (!rec) continue;
        const m = /^(\d{6}) (blob|tree|commit) [0-9a-f]{40,64}\t(.+)$/s.exec(rec);
        if (!m || m[3]!.includes('/')) return fail('git-failed');
        entries.push({ mode: m[1]!, name: m[3]! });
      }
      return { ok: true, entries };
    },

    /** V1M-T06 review H3/M4: tree entries of the pinned base for literal paths (recursive for an area), through the same isolated
     *  git. Output over the byte cap is refused, never truncated. */
    /** V1M-T09 review M6: each entry carries its object id; maxBytes (default 1 MiB, at most 64 MiB) bounds the listing. */
    async listFiles(c: { template: unknown; base: string; paths: string[]; recursive: boolean; maxBytes?: number }): Promise<{ ok: true; entries: { mode: string; path: string; oid: string }[] } | Fail> {
      if (!git) return fail('no-git');
      const t = parseTemplate(c.template, { denied: o.denied });
      if (!t.ok) return t;
      const tp = t.template;
      const repo = resolveRepository(tp.repoTop);
      if (repo.kind !== 'repository' || repo.key !== tp.repoKey || repo.worktree !== tp.repoTop.normalize('NFC')) return fail('identity');
      if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(c.base) || !Array.isArray(c.paths) || !c.paths.length || c.paths.some((p) => typeof p !== 'string' || !p || p.startsWith('-'))) return fail('invalid');
      if (!setup()) return fail('setup');
      const p = await preflight(tp.repoTop);
      if (p) return fail(p);
      const r = await run(git, [...gitArgsPrefix(tp.repoTop, o.dataDir), 'ls-tree', '-z', '--full-tree', ...(c.recursive ? ['-r'] : []), c.base, '--', ...c.paths],
        { timeoutMs: 60_000, maxBytes: Number.isInteger(c.maxBytes) ? Math.min(Math.max(c.maxBytes!, 1 << 10), 64 << 20) : 1 << 20, env: { ...env, GIT_LITERAL_PATHSPECS: '1' } });
      if (r.overflow) return fail('overflow');
      if (!succeeded(r)) return fail('git-failed');
      const entries: { mode: string; path: string; oid: string }[] = [];
      for (const rec of r.stdout.toString('utf8').split('\0')) {
        if (!rec) continue;
        const m = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40,64})\t(.+)$/s.exec(rec);
        if (!m) return fail('git-failed');
        entries.push({ mode: m[1]!, path: m[4]!, oid: m[3]! });
      }
      return { ok: true, entries };
    },

    /** XAIBO-PROD-652 (V1M-T15g review L16): a created worktree's live HEAD (path, metadata, lock, branch verified as at reconcile),
     *  never the journaled one: the binding and the verifier compare it with the base. */
    async liveHead(c: { worktreeId: string }): Promise<{ ok: true; head: string } | Fail> {
      if (!git) return fail('no-git');
      const w = typeof c?.worktreeId === 'string' ? o.store.worktree(c.worktreeId) : null;
      if (!w || w.state !== 'created') return fail('not-found');
      if (!setup()) return fail('setup');
      const v = await verify(w.repo_key, w, false);
      const admin = v.state === 'created' ? findAdmin(w.repo_key, w.path) : null;
      if (!admin) return fail(v.reason ?? 'unverified');
      const h = await safe(w.repo_key, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'], ['--git-dir', admin]);
      if ('refused' in h) return fail(h.refused);
      const head = succeeded(h.r) ? h.r.stdout.toString('utf8').trim() : '';
      return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head) ? { ok: true, head } : fail('head');
    },

    /** At start: pending, partial, created and removing rows against the disk; never removes or prunes. */
    async reconcile(): Promise<number> {
      if (!git || !setup()) return 0;
      return reconcileRows(o.store.openWorktrees(), (w, t) => o.store.transitionWorktree({ commandId: `reconcile:${w.id}:${Date.now()}`, worktreeId: w.id, ...t }).ok);
    },

    /** Individually owner-confirmed. Only ours (manifest + lock), preflighted with the manifest's git dir, no gitlinks, clean;
     *  never --force; the branch is kept; a failure after unlock re-locks. Ignored files are deleted by git (T16 discloses it). */
    async remove(c: { commandId: string; worktreeId: string; approval: Approval }): Promise<{ ok: true } | Fail> {
      if (!git) return fail('no-git');
      if (!setup()) return fail('setup');
      const w: WorktreeRow | null = o.store.worktree(c.worktreeId);
      if (!w) return fail('not-found');
      if (w.state !== 'created' && w.state !== 'partial') return fail('invalid');
      const admin = findAdmin(w.repo_key, w.path);
      if (!admin || readTrim(path.join(admin, 'locked')) !== LOCK(w.id) || readTrim(path.join(w.path, '.git')) !== `gitdir: ${admin}`) return fail('not-ours');
      const gd = ['--git-dir', admin, '--work-tree', w.path];
      const ls = await safe(w.path, ['ls-files', '-s', '-z'], gd);
      if ('refused' in ls) return fail(ls.refused);
      if (!succeeded(ls.r)) return fail('git-failed');
      if (ls.r.stdout.toString('utf8').split('\0').some((e) => e.startsWith('160000 '))) return fail('gitlink');
      const st = await safe(w.path, ['status', '--porcelain', '--untracked-files=all', '--ignored=no', '-z'], gd);
      if ('refused' in st) return fail(st.refused);
      if (!succeeded(st.r)) return fail('git-failed');
      if (st.r.stdout.length) return fail('dirty');
      const own = o.store.ownerRemoveWorktree({ commandId: c.commandId, worktreeId: w.id, approval: c.approval });
      if (!own.ok) return fail(own.code);
      if (own.duplicate) return fail('duplicate'); // code review M1: a single-use approval is never replayed
      const bad = await removeLocked(w, [], (t) => { o.store.transitionWorktree({ commandId: `${c.commandId}:restore`, worktreeId: w.id, ...t }); });
      if (bad) return fail(bad);
      const done = o.store.transitionWorktree({ commandId: `${c.commandId}:removed`, worktreeId: w.id, to: 'removed' });
      return done.ok ? { ok: true } : fail(done.code);
    },
  };
}
