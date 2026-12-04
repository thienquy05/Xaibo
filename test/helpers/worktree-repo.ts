// Synthetic test helper (V1A-T09/T10, design .handoff/v1a-t09-t10-design.md): a temp git repository beside its private parent,
// an isolated HOME and data dir, the launch-worktree store and the interactive service over real git. Nothing reads or writes a
// real agent store or the user's git config (GIT_CONFIG_GLOBAL=/dev/null, an empty HOME). Also the write audit (the engine test's
// walk and byte digests, shared here so both interactive suites use one copy).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { resolveGit } from '../../src/service/worktrees/engine.ts';
import { createInteractiveWorktrees } from '../../src/service/worktrees/interactive.ts';
import { createLaunchWorktreeStore } from '../../src/service/worktrees/launch-store.ts';
import { tempDir } from './tmp.ts';

export const GIT = resolveGit();
export const skip = GIT === null ? 'no usable git on this machine' : false;
let seq = 0;
/** Synthetic main-minted ids (command, preview, removal). */
export const uid = () => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`;

type Options = Parameters<typeof createInteractiveWorktrees>[0];
export type LaunchState = 'unbound' | 'live' | 'uncertain' | 'ended';

/** A repository 'repo' (a.txt, .gitignore, an ignored secret.env) in a fresh private temp dir; the dir is the default parent. */
export async function world(o: { git?: string | null; denied?: string[] | null; gitignore?: string; seams?: Options['seams']; limits?: Options['limits'] } = {}) {
  const dir = realpathSync(tempDir('xwi-'));
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const g = (cwd: string, ...args: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, env, encoding: 'utf8' }).trim();
  const gIn = (cwd: string, input: string, ...args: string[]) => execFileSync(GIT!, args, { cwd, env, encoding: 'utf8', input }).trim();
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  g(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  writeFileSync(join(repo, '.gitignore'), o.gitignore ?? 'secret.env\n');
  g(repo, 'add', 'a.txt', '.gitignore');
  g(repo, 'commit', '-qm', 'init');
  writeFileSync(join(repo, 'secret.env'), 'ignored canary\n');
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const agentStore = join(dir, 'agent-store');
  mkdirSync(agentStore);
  const denied = o.denied === undefined ? [agentStore, data] : o.denied;
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const writer = new Writer(s.db);
  const store = createLaunchWorktreeStore({ db: s.db, writer, readOnly: s.readOnly });
  const missions = createMissionStore({ db: s.db, writer, readOnly: s.readOnly });
  const logs: string[] = [];
  const inUse = new Set<string>();
  const launches = new Map<string, LaunchState>();
  const sessions = { cwdInUse: (p: string) => [...inUse].some((c) => c === p || c.startsWith(p + '/')), launchState: (l: { key: string }) => launches.get(l.key) ?? 'unbound' };
  const make = (over: Partial<Options> = {}) => createInteractiveWorktrees({ store, missions, dataDir: data, denied, sessions,
    log: { log: (event, fields) => { logs.push(JSON.stringify({ event, fields })); } },
    ...(o.git !== undefined ? { git: o.git } : {}), ...(o.seams ? { seams: o.seams } : {}), ...(o.limits ? { limits: o.limits } : {}), ...over });
  const svc = make();
  /** Commits files (relative path -> text) on the current branch; returns the new HEAD. */
  const commit = (files: Record<string, string>, msg = 'change') => {
    for (const [rel, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); }
    g(repo, 'add', '--', ...Object.keys(files));
    g(repo, 'commit', '-qm', msg);
    return g(repo, 'rev-parse', 'HEAD');
  };
  const ask = (over: Record<string, unknown> = {}) => ({ previewId: uid(), cwd: repo, base: 'HEAD', branch: 'feature/x', folder: 'repo-feature-x', parent: null as string | null, ...over });
  const preview = (over: Record<string, unknown> = {}) => svc.preview(ask(over));
  /** preview, then create with its own digest; returns both replies. */
  const createFrom = async (over: Record<string, unknown> = {}, via = svc) => {
    const p = await via.preview(ask(over));
    assert.equal(p.status, 'ok', JSON.stringify(p));
    const { previewId, digest } = p as { previewId: string; digest: string };
    return { p, r: await via.create({ commandId: uid(), previewId, digest }) };
  };
  return { dir, home, repo, data, agentStore, denied, g, gIn, db: s.db, store, missions, writer, logs, inUse, launches, make, svc, commit, ask, preview, createFrom,
    base: g(repo, 'rev-parse', 'HEAD') };
}

/** Every path under dir (no symlink following) and the bytes digest of each regular file. */
export function snapshot(dir: string) {
  const paths: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); paths.push(p); if (lstatSync(p).isDirectory()) walk(p); } };
  walk(dir);
  const bytes = new Map(paths.filter((p) => lstatSync(p).isFile()).map((p) => [p, createHash('sha256').update(readFileSync(p)).digest('hex')]));
  return { paths, bytes };
}
/** Paths added since before, and files outside the allowed areas whose bytes changed or that vanished. */
export function changes(before: ReturnType<typeof snapshot>, dir: string, allowed: ((p: string) => boolean)[]) {
  const after = snapshot(dir);
  const ok = (p: string) => allowed.some((f) => f(p));
  return {
    added: after.paths.filter((p) => !before.paths.includes(p) && !ok(p)),
    removed: before.paths.filter((p) => !after.paths.includes(p) && !ok(p)),
    // GA-3 i2: a file still there but no longer a regular file (a symlink or a directory now) is rewritten too
    rewritten: [...before.bytes].filter(([p, h]) => !ok(p) && after.paths.includes(p) && after.bytes.get(p) !== h).map(([p]) => p),
  };
}
export const under = (root: string) => (p: string) => p === root || p.startsWith(root + '/');
