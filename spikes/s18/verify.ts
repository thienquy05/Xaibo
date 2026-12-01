// S18-T8 (plan v1-M "S18 spike plan", D-M-02; EC-124): the author-independent verifier. It runs as Xaibo, never as the author.
// The candidate is frozen into the verifier's own fresh clone at the base (the author's worktree copied over it without .git), so
// later author edits cannot change what was checked; the frozen tree id binds the evidence. Only claimed paths may change. The
// approved check runs inside the frozen copy with an absolute executable, a fixed system PATH and an otherwise empty environment;
// nothing the author wrote (result files, PATH entries, wrappers) is read as a result. The live worktree is frozen again after the
// check: any difference makes the evidence stale. Evidence applies only to its attempt, base and tree. S18-T11 (review H1/H2): the
// check is untrusted mission code: it runs under sandbox-exec with network denied and writes denied outside a scratch folder (so not
// into its frozen copy or verifier state), optionally as the disposable user with every process of that user stopped afterwards, and
// the executed snapshot is re-frozen: any change makes the evidence snapshot-modified. Spike code, never imported by src/.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitEnv } from './fixture.ts';

/** runAs: the OS user the check runs as (needs the owner's sudoers rule); without it, it runs as Xaibo inside the sandbox (tests). */
export interface Check { exe: string; args: string[]; timeoutMs: number; runAs?: string }
export interface Evidence { attempt: string; base: string; tree: string; command: { exe: string; sha256: string; args: string[] }; exit: number | null; changed: string[]; ok: boolean; reason: string }

const git = (cwd: string, home: string, ...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, env: gitEnv(home), encoding: 'utf8' }).trim();

/** A frozen copy of the worktree on top of the base: its tree id and the paths changed against the base. */
export function freeze(repo: string, worktree: string, base: string, root = tmpdir(), tmp: string[] = []) {
  const snap = mkdtempSync(path.join(root, 's18v-'));
  tmp.push(snap); // registered before anything can throw (re-review: no leak on a failed freeze)
  const home = mkdtempSync(path.join(tmpdir(), 's18vh-'));
  tmp.push(home);
  execFileSync('/usr/bin/git', ['clone', '-q', '--no-hardlinks', '--no-checkout', repo, snap], { env: gitEnv(home) });
  git(snap, home, 'config', 'core.hooksPath', '/dev/null');
  git(snap, home, 'checkout', '-q', '--detach', base);
  // --checksum: a same-size edit written in the same second as the checkout is otherwise skipped (size+mtime quick check): a
  // false pass found by this spike's own attack test
  execFileSync('/usr/bin/rsync', ['-a', '--checksum', '--delete', '--exclude', '.git', `${worktree}/`, `${snap}/`]);
  git(snap, home, 'add', '-A', '-f'); // second review 1: ignored files are frozen too (a planted .gitignore cannot hide code the check runs)
  const tree = git(snap, home, 'write-tree');
  const changed = git(snap, home, 'diff', '--cached', '--name-only', base).split('\n').filter(Boolean);
  return { snap, home, tree, changed };
}

const profile = (scratch: string) => `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "${scratch}") (literal "/dev/null"))`;
// launchd's per-user daemons (parent launchd, exact system paths) restart on their own and are not the check's (S18-T4 finding)
const DAEMONS = new Set(['/usr/sbin/distnoted', '/usr/sbin/cfprefsd', '/usr/libexec/secd', '/usr/libexec/trustd', '/usr/libexec/lsd']);
const survivors = (user: string, end: number) => { const r = spawnSync('/bin/ps', ['-U', user, '-o', 'ppid=,comm='], { encoding: 'utf8', timeout: Math.max(1, end - Date.now()) });
  if (r.status !== 0) return -1; // cannot observe: uncertain
  return r.stdout.split('\n').map((l) => l.trim().split(/\s+/)).filter((t) => t.length >= 2 && !(t[0] === '1' && DAEMONS.has(t.slice(1).join(' ')))).length; };
/** Every process of the user, TERM then KILL, then confirmed inside M20's 5 s; false when anything survives or cannot be observed. */
function stopUser(user: string): boolean {
  const end = Date.now() + 5_000;
  for (const sig of ['-TERM', '-KILL']) {
    if (Date.now() >= end) return false;
    spawnSync('/usr/bin/sudo', ['-n', '-u', user, '/bin/kill', sig, '-1'], { cwd: '/', stdio: 'ignore', timeout: Math.max(1, end - Date.now()) });
    for (let i = 0; i < 40 && survivors(user, end) !== 0 && Date.now() < end; i++) spawnSync('/bin/sleep', ['0.05']);
    if (survivors(user, end) === 0 && Date.now() <= end) return true; // a confirmation after the bound is a failure (M20)
  }
  return false;
}

export function verify(o: { attempt: string; repo: string; worktree: string; base: string; claimed: string[]; check: Check }): Evidence {
  const tmp: string[] = []; // second review 5: every temp folder of this verification is removed
  try { return run(o, tmp); } finally { for (const d of tmp) rmSync(d, { recursive: true, force: true }); }
}

function run(o: { attempt: string; repo: string; worktree: string; base: string; claimed: string[]; check: Check }, tmp: string[]): Evidence {
  const exe = realpathSync(o.check.exe);
  const command = { exe, sha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), args: [...o.check.args] };
  const root = o.check.runAs ? '/tmp' : tmpdir(); // the run-as user must reach the snapshot (read-only) and its scratch
  const f = freeze(o.repo, o.worktree, o.base, root, tmp);
  const out = (ok: boolean, reason: string, exit: number | null): Evidence => ({ attempt: o.attempt, base: o.base, tree: f.tree, command, exit, changed: f.changed, ok, reason });
  const unclaimed = f.changed.filter((p) => !o.claimed.some((c) => (c.endsWith('/') ? p.startsWith(c) : p === c)));
  if (unclaimed.length) return out(false, 'unclaimed-change', null);
  const scratch = realpathSync(mkdtempSync(path.join(root, 's18vs-')));
  tmp.push(scratch);
  if (o.check.runAs) { chmodSync(f.snap, 0o755); chmodSync(scratch, 0o777); } // ponytail: world-writable scratch for the run-as user; a per-run owned folder in the product
  const env = { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch };
  const sb = ['/usr/bin/sandbox-exec', '-p', profile(scratch), exe, ...command.args];
  const argv = o.check.runAs ? ['/usr/bin/sudo', '-n', '-u', o.check.runAs, '/usr/bin/env', '-i', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ...sb] : sb;
  // ponytail: without runAs a detached descendant can outlive the check (T3); the mission path always sets runAs
  const r = spawnSync(argv[0]!, argv.slice(1), { cwd: f.snap, env, timeout: o.check.timeoutMs, stdio: 'ignore' });
  if (o.check.runAs && !stopUser(o.check.runAs)) return out(false, 'cleanup-failed', r.status); // review: unconfirmed cleanup never passes
  git(f.snap, f.home, 'add', '-A', '-f');
  if (git(f.snap, f.home, 'write-tree') !== f.tree) return out(false, 'snapshot-modified', r.status);
  const after = freeze(o.repo, o.worktree, o.base, root, tmp);
  if (after.tree !== f.tree) return out(false, 'changed-during-check', r.status);
  return out(r.status === 0, r.status === 0 ? 'passed' : 'check-failed', r.status);
}

/** Evidence counts only for the attempt, base and frozen tree it was taken for. */
export const applies = (e: Evidence, at: { attempt: string; base: string; tree: string }) => e.ok && e.attempt === at.attempt && e.base === at.base && e.tree === at.tree;
