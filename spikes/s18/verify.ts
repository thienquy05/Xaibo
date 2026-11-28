// S18-T8 (plan v1-M "S18 spike plan", D-M-02; EC-124): the author-independent verifier. It runs as Xaibo, never as the author.
// The candidate is frozen into the verifier's own fresh clone at the base (the author's worktree copied over it without .git), so
// later author edits cannot change what was checked; the frozen tree id binds the evidence. Only claimed paths may change. The
// approved check runs inside the frozen copy with an absolute executable, a fixed system PATH and an otherwise empty environment;
// nothing the author wrote (result files, PATH entries, wrappers) is read as a result. The live worktree is frozen again after the
// check: any difference makes the evidence stale. Evidence applies only to its attempt, base and tree. Spike code, never imported by src/.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitEnv } from './fixture.ts';

export interface Check { exe: string; args: string[]; timeoutMs: number }
export interface Evidence { attempt: string; base: string; tree: string; command: { exe: string; sha256: string; args: string[] }; exit: number | null; changed: string[]; ok: boolean; reason: string }

const git = (cwd: string, home: string, ...args: string[]) => execFileSync('/usr/bin/git', args, { cwd, env: gitEnv(home), encoding: 'utf8' }).trim();

/** A frozen copy of the worktree on top of the base: its tree id and the paths changed against the base. */
export function freeze(repo: string, worktree: string, base: string, dir?: string) {
  const snap = dir ?? mkdtempSync(path.join(tmpdir(), 's18v-'));
  const home = mkdtempSync(path.join(tmpdir(), 's18vh-'));
  execFileSync('/usr/bin/git', ['clone', '-q', '--no-hardlinks', '--no-checkout', repo, snap], { env: gitEnv(home) });
  git(snap, home, 'config', 'core.hooksPath', '/dev/null');
  git(snap, home, 'checkout', '-q', '--detach', base);
  // --checksum: a same-size edit written in the same second as the checkout is otherwise skipped (size+mtime quick check): a
  // false pass found by this spike's own attack test
  execFileSync('/usr/bin/rsync', ['-a', '--checksum', '--delete', '--exclude', '.git', `${worktree}/`, `${snap}/`]);
  git(snap, home, 'add', '-A');
  const tree = git(snap, home, 'write-tree');
  const changed = git(snap, home, 'diff', '--cached', '--name-only', base).split('\n').filter(Boolean);
  return { snap, home, tree, changed };
}

export function verify(o: { attempt: string; repo: string; worktree: string; base: string; claimed: string[]; check: Check }): Evidence {
  const exe = realpathSync(o.check.exe);
  const command = { exe, sha256: createHash('sha256').update(readFileSync(exe)).digest('hex'), args: [...o.check.args] };
  const f = freeze(o.repo, o.worktree, o.base);
  const out = (ok: boolean, reason: string, exit: number | null): Evidence => ({ attempt: o.attempt, base: o.base, tree: f.tree, command, exit, changed: f.changed, ok, reason });
  const unclaimed = f.changed.filter((p) => !o.claimed.some((c) => (c.endsWith('/') ? p.startsWith(c) : p === c)));
  if (unclaimed.length) return out(false, 'unclaimed-change', null);
  const r = spawnSync(exe, command.args, { cwd: f.snap, env: { PATH: '/usr/bin:/bin', HOME: f.home }, timeout: o.check.timeoutMs, stdio: 'ignore' });
  const after = freeze(o.repo, o.worktree, o.base);
  if (after.tree !== f.tree) return out(false, 'changed-during-check', r.status);
  return out(r.status === 0, r.status === 0 ? 'passed' : 'check-failed', r.status);
}

/** Evidence counts only for the attempt, base and frozen tree it was taken for. */
export const applies = (e: Evidence, at: { attempt: string; base: string; tree: string }) => e.ok && e.attempt === at.attempt && e.base === at.base && e.tree === at.tree;
