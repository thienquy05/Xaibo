// XAIBO-PROD-635 (V1M-T04; plan v1-M, design .handoff/v1m-t04-design.md and its security review): worktree template, names and
// the isolated git invocation. Branch/name validation; the environment inherits nothing; the argument prefix disables hooks, fsmonitor,
// submodules, transports and credentials; preflight refuses every config class that runs a command. Synthetic values only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { branchName, gitArgsPrefix, gitEnv, preflightProblem, worktreeName } from '../../src/service/worktrees/engine.ts';

const cfg = (...entries: [scope: string, key: string, value: string][]) => entries.map(([s, k, v]) => `${s}\0${k}\n${v}\0`).join('');

test('branch names: mission prefix plus a task id; refs git or a case-insensitive disk could misread are refused', () => {
  assert.equal(branchName('mission/m1', 'T1'), 'mission/m1/T1');
  assert.equal(branchName('mission/m1', 'task-2.a'), 'mission/m1/task-2.a');
  for (const id of ['T1.lock', 'a..b', 'T1.', '', 'a b', 'x/y', 'a@{1}', 'T~1', 'T^1', 'T:1', 'T?1', 'T*1', 'T[1']) assert.equal(branchName('mission/m1', id), null, id);
  for (const prefix of ['main', 'mission/', 'mission/M1', 'mission/m1/x', 'refs/heads/mission/m1', '../mission/m1']) assert.equal(branchName(prefix, 'T1'), null, prefix);
});

test('worktree names: the first 8 of the run id and the task id', () => {
  assert.equal(worktreeName('00000000-0000-4000-8000-000000000001', 'T1'), '00000000-T1');
  assert.equal(worktreeName('00000000-0000-4000-8000-000000000001', 'T1.lock'), null);
});

test('git environment inherits nothing: no system/global config, empty home, no prompts, no transports, no lazy fetch', () => {
  const env = gitEnv('/data');
  assert.deepEqual(Object.keys(env).sort(), ['GIT_ALLOW_PROTOCOL', 'GIT_ASKPASS', 'GIT_ATTR_NOSYSTEM', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_NAME', 'GIT_COMMITTER_EMAIL',
    'GIT_COMMITTER_NAME', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM', 'GIT_NO_LAZY_FETCH',
    'GIT_NO_REPLACE_OBJECTS', 'GIT_OPTIONAL_LOCKS', 'GIT_PROTOCOL_FROM_USER', 'GIT_TERMINAL_PROMPT', 'HOME', 'LC_ALL', 'PATH', 'SSH_ASKPASS'].sort());
  assert.equal(env.HOME, '/data/missions/git-home');
  assert.deepEqual([env.GIT_CONFIG_NOSYSTEM, env.GIT_CONFIG_GLOBAL, env.GIT_ALLOW_PROTOCOL, env.GIT_TERMINAL_PROMPT, env.GIT_NO_LAZY_FETCH], ['1', '/dev/null', '', '0', '1']);
  assert.equal(env.PATH, '/usr/bin:/bin');
  // XAIBO-PROD-793 (V1D-T05a, found by the traced Linux E2E): with no configured identity git guesses one and resolves the host name for its
  // email domain (DNS: 6 attempts for a worktree add, measured); a fixed identity stops that and keeps user and host names out of reflogs
  assert.deepEqual([env.GIT_AUTHOR_NAME, env.GIT_AUTHOR_EMAIL, env.GIT_COMMITTER_NAME, env.GIT_COMMITTER_EMAIL], ['Xaibo', 'xaibo@example.invalid', 'Xaibo', 'xaibo@example.invalid']);
});

test('argument prefix: hooks to an empty Xaibo dir, fsmonitor, submodules, protocols, credentials, gc and maintenance off', () => {
  const a = gitArgsPrefix('/repo', '/data');
  assert.deepEqual(a.slice(0, 2), ['-C', '/repo']);
  for (const c of ['core.hooksPath=/data/missions/no-hooks', 'core.fsmonitor=false', 'submodule.recurse=false', 'protocol.allow=never', 'credential.helper=',
    'gc.auto=0', 'maintenance.auto=false', 'core.sshCommand=/usr/bin/false', 'worktree.useRelativePaths=false', 'core.excludesFile=/dev/null']) {
    const i = a.indexOf(c);
    assert.ok(i > 0 && a[i - 1] === '-c', c);
  }
});

test('preflight refuses config that runs commands; our own command-scope values are ignored', () => {
  const ok = cfg(['local', 'core.bare', 'false'], ['local', 'remote.origin.url', 'https://example.invalid/r.git'], ['command', 'core.hookspath', '/data/missions/no-hooks'],
    ['command', 'credential.helper', ''], ['local', 'extensions.worktreeconfig', 'true'], ['local', 'core.fsmonitor', 'false']);
  assert.equal(preflightProblem(ok), null);
  const cases: [[string, string, string], string][] = [
    [['local', 'hook.x.command', 'touch x'], 'hook'], [['local', 'hook.x.event', 'post-checkout'], 'hook'], [['local', 'filter.lfs.smudge', 'git-lfs smudge'], 'filter'],
    [['local', 'filter.x.process', 'p'], 'filter'], [['local', 'include.path', '../x'], 'include'], [['local', 'includeif.gitdir:/x/.path', 'y'], 'include'],
    [['local', 'core.fsmonitor', 'true'], 'fsmonitor'], [['worktree', 'core.fsmonitor', '/bin/x'], 'fsmonitor'], [['local', 'core.worktree', '/x'], 'config'],
    [['local', 'core.sshcommand', 'ssh'], 'config'], [['local', 'credential.helper', 'store'], 'config'], [['local', 'credential.https://x.helper', 'y'], 'config'],
    [['local', 'core.askpass', 'x'], 'config'], [['local', 'submodule.recurse', 'true'], 'config'], [['local', 'extensions.refstorage', 'reftable'], 'extension'],
    [['local', 'extensions.partialclone', 'origin'], 'extension']];
  for (const [e, want] of cases) assert.equal(preflightProblem(cfg(e)), want, e.join(' '));
  assert.equal(preflightProblem('garbage-without-nul'), 'config', 'unparseable output is refused');
});
