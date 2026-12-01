// XAIBO-PROD-635 (V1M-T04; plan v1-M, design .handoff/v1m-t04-design.md and its security review): the worktree engine with real git
// in temp repositories. Creation only from a valid template under a running run and a claimed task; the manifest is durable before
// git runs; repository hooks (file and config) never run; filters, includes and fsmonitor are refused; ignored files are never copied;
// foreign paths and refs are never overwritten; partial creation and restart reconcile honestly; removal is owner-approved, refuses
// dirty, foreign or gitlinked worktrees, never forces and keeps the branch. EC-111 engine cases. Synthetic repositories only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore, type MissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { createWorktreeEngine, parseTemplate, resolveGit } from '../../src/service/worktrees/engine.ts';
import { tempDir } from '../helpers/tmp.ts';
import { approveWithGrant } from '../helpers/mission-grant.ts';

const GIT = resolveGit();
const skip = GIT === null ? 'no usable git on this machine' : false;
let seq = 0;
const cmd = () => `wt-${++seq}`;
const GRANTS = new Map<string, string>(); // XAIBO-PROD-673: each run's real stored grant digest
const gd = (runId: string) => GRANTS.get(runId)!;
const code = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);

async function setup(o: { git?: string | null } = {}) {
  const dir = realpathSync(tempDir('xw-'));
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const g = (cwd: string, ...args: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd, env, encoding: 'utf8' }).trim();
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  g(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  writeFileSync(join(repo, '.gitignore'), 'secret.env\n');
  g(repo, 'add', 'a.txt', '.gitignore');
  g(repo, 'commit', '-qm', 'init');
  writeFileSync(join(repo, 'secret.env'), 'ignored canary\n');
  const base = g(repo, 'rev-parse', 'HEAD');
  const root = join(dir, 'wts');
  mkdirSync(root, { mode: 0o700 });
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const denied = [join(dir, 'agent-store'), data];
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly });
  const engine = createWorktreeEngine({ store: m, dataDir: data, denied, ...(o.git !== undefined ? { git: o.git } : {}) });
  const template = { repoKey: (resolveRepository(repo) as { key: string }).key, repoTop: repo, base, branchPrefix: 'mission/m1', root, create: true as const };
  return { dir, repo, base, root, data, denied, m, engine, template, g };
}
function runningRun(m: MissionStore, state: 'running' | 'approved' = 'running', taskIds = ['T1', 'T2']) {
  const inputsDigest = (m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode(`inputs ${seq}`) }) as { value: string }).value;
  const { runId } = (m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/missions/m1', taskIds, inputsDigest }) as { value: { runId: string } }).value;
  GRANTS.set(runId, approveWithGrant(m, { runId, inputsDigest, cmd }).grantDigest);
  if (state === 'running') m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' });
  for (const t of taskIds) if (state === 'running') { m.transitionTask({ commandId: cmd(), runId, taskId: t, to: 'ready', actor: 'service' }); m.claim({ commandId: cmd(), runId, taskId: t, paths: [`src/${t}.ts`] }); }
  return runId;
}
const rows = (m: MissionStore, runId: string) => m.worktrees(runId);

test('no usable git: creation unavailable with a reason; nothing recorded', { skip }, async () => {
  const s = await setup({ git: null });
  assert.deepEqual(await s.engine.available(), { ok: false, code: 'no-git' });
  const runId = runningRun(s.m);
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'no-git');
  assert.deepEqual(rows(s.m, runId), []);
});

test('creates the worktree and branch at the pinned base, locked with its manifest id, journaled pending then created', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  const r = await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template });
  assert.equal(code(r), 'ok', JSON.stringify(r));
  const { path, branch, head, id } = r as { path: string; branch: string; head: string; id: string };
  assert.equal(branch, 'mission/m1/T1');
  assert.equal(path, join(s.root, `${runId.slice(0, 8)}-T1`));
  assert.equal(head, s.base);
  assert.equal(readFileSync(join(path, 'a.txt'), 'utf8'), 'a\n');
  assert.equal(existsSync(join(path, 'secret.env')), false, 'ignored files are never copied');
  assert.equal(s.g(s.repo, 'rev-parse', branch), s.base);
  const admin = readFileSync(join(path, '.git'), 'utf8').trim().replace(/^gitdir: /, '');
  assert.equal(readFileSync(join(admin, 'locked'), 'utf8').trim(), `xaibo-mission:${id}`);
  const [row] = rows(s.m, runId);
  assert.deepEqual([row!.state, row!.path, row!.branch, row!.base], ['created', path, branch, s.base]);
  const kinds = s.m.journal(runId).filter((j) => j.kind === 'worktree').map((j) => j.to_state);
  assert.deepEqual(kinds, ['pending', 'created']);
});

test('repository hooks never run: neither a hooks-dir script nor config-defined hooks', { skip }, async () => {
  const s = await setup();
  const canary = join(s.dir, 'hook-ran');
  writeFileSync(join(s.repo, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\ntouch ${canary}\n`, { mode: 0o755 });
  const runId = runningRun(s.m);
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'ok');
  assert.equal(existsSync(canary), false, 'hooks-dir hook');
  for (const event of ['post-checkout', 'reference-transaction']) {
    const t = await setup();
    t.g(t.repo, 'config', 'hook.x.event', event);
    t.g(t.repo, 'config', 'hook.x.command', `touch ${canary}`);
    const rid = runningRun(t.m);
    assert.equal(code(await t.engine.create({ commandId: cmd(), runId: rid, taskId: 'T1', template: t.template })), 'hook', event);
    assert.equal(existsSync(canary), false);
    assert.deepEqual(rows(t.m, rid), [], 'refused before the manifest');
  }
});

test('checkout filters, includes and fsmonitor are refused before anything is written', { skip }, async () => {
  for (const [k, v, want] of [['filter.x.smudge', 'cat', 'filter'], ['include.path', 'extra.cfg', 'include'], ['core.fsmonitor', 'true', 'fsmonitor']] as const) {
    const s = await setup();
    s.g(s.repo, 'config', k, v);
    const runId = runningRun(s.m);
    assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), want, k);
    assert.deepEqual(rows(s.m, runId), []);
    assert.equal(s.g(s.repo, 'branch', '--list', 'mission/*'), '');
  }
});

test('template refusals: creation permission, base, prefix, root symlink, permissions, inside the repo, denied roots', { skip }, async () => {
  const s = await setup();
  const t = s.template;
  const p = (o: Record<string, unknown>, denied: string[] | null = s.denied) => code(parseTemplate({ ...t, ...o }, { denied }));
  assert.equal(p({}), 'ok');
  assert.equal(p({ create: 'yes' }), 'invalid');
  assert.equal(p({ base: 'main' }), 'invalid');
  assert.equal(p({ branchPrefix: 'feature/x' }), 'invalid');
  assert.equal(p({}, null), 'denied');
  assert.equal(p({}, []), 'denied');
  const link = join(s.dir, 'wts-link');
  symlinkSync(s.root, link);
  assert.equal(p({ root: link }), 'root');
  assert.equal(p({ root: join(link, 'x') }), 'root');
  const open = join(s.dir, 'open');
  mkdirSync(open);
  chmodSync(open, 0o777);
  assert.equal(p({ root: open }), 'root');
  const inRepo = join(s.repo, 'wts');
  mkdirSync(inRepo, { mode: 0o700 });
  assert.equal(p({ root: inRepo }), 'root');
  assert.equal(p({ root: s.data }), 'denied');
  assert.equal(p({ root: 'relative/wts' }), 'invalid');
});

test('identity, run state and stop latch are checked before git runs', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: { ...s.template, repoKey: s.template.repoKey + 'x' } })), 'identity');
  const approved = runningRun(s.m, 'approved');
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId: approved, taskId: 'T1', template: s.template })), 'not-running');
  s.m.requestStop(runId, 'service');
  assert.ok(['stopped', 'not-running'].includes(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template }))!));
  assert.equal(s.g(s.repo, 'branch', '--list', 'mission/*'), '');
});

test('foreign paths, case aliases and existing branches are never overwritten', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  const name = `${runId.slice(0, 8)}-T1`;
  mkdirSync(join(s.root, name.toUpperCase()));
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'path-exists');
  s.g(s.repo, 'branch', 'mission/m1/T2');
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T2', template: s.template })), 'branch-exists');
  assert.equal(s.g(s.repo, 'rev-parse', 'mission/m1/T2'), s.base);
});

test('a failure after git wrote something is partial: the foreign path stays, the branch is kept, a retry never overwrites', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  const target = join(s.root, `${runId.slice(0, 8)}-T1`);
  const engine = createWorktreeEngine({ store: s.m, dataDir: s.data, denied: s.denied, beforeGit: () => writeFileSync(target, 'foreign') });
  assert.equal(code(await engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'git-failed');
  assert.equal(readFileSync(target, 'utf8'), 'foreign');
  assert.deepEqual(rows(s.m, runId).map((r) => [r.state, r.reason]), [['partial', 'path']], 'git created the branch before failing');
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'path-exists');
  execFileSync('/bin/rm', [target]);
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'branch-exists', 'the partial branch is never reused or overwritten');
});

test('a failure where git wrote nothing is failed and frees the keys for a retry', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  const heads = join(s.repo, '.git', 'refs', 'heads');
  const engine = createWorktreeEngine({ store: s.m, dataDir: s.data, denied: s.denied, beforeGit: () => chmodSync(heads, 0o500) });
  assert.equal(code(await engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'git-failed');
  chmodSync(heads, 0o755);
  assert.deepEqual(rows(s.m, runId).map((r) => r.state), ['failed']);
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'ok', 'failed frees the keys');
});

test('code review M1: a replayed command id never runs git again (create after failed; remove after a failed removal re-locks)', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  const heads = join(s.repo, '.git', 'refs', 'heads');
  const failing = createWorktreeEngine({ store: s.m, dataDir: s.data, denied: s.denied, beforeGit: () => chmodSync(heads, 0o500) });
  const id1 = cmd();
  assert.equal(code(await failing.create({ commandId: id1, runId, taskId: 'T1', template: s.template })), 'git-failed');
  chmodSync(heads, 0o755);
  assert.equal(code(await s.engine.create({ commandId: id1, runId, taskId: 'T1', template: s.template })), 'duplicate');
  assert.equal(s.g(s.repo, 'branch', '--list', 'mission/*'), '');
  const r = await s.engine.create({ commandId: cmd(), runId, taskId: 'T2', template: s.template }) as { id: string; path: string };
  const admin = readFileSync(join(r.path, '.git'), 'utf8').trim().replace(/^gitdir: /, '');
  chmodSync(admin, 0o500);
  const rid = cmd();
  const ap = { approvalId: cmd(), grantDigest: gd(runId) };
  assert.equal(code(await s.engine.remove({ commandId: rid, worktreeId: r.id, approval: ap })), 'git-failed');
  chmodSync(admin, 0o755);
  assert.equal(s.m.worktree(r.id)!.state, 'created', 'verified after the failure, not assumed');
  assert.equal(readFileSync(join(admin, 'locked'), 'utf8').trim(), `xaibo-mission:${r.id}`, 're-locked after the failed removal');
  assert.equal(code(await s.engine.remove({ commandId: rid, worktreeId: r.id, approval: ap })), 'duplicate', 'an identical replay');
  assert.equal(code(await s.engine.remove({ commandId: rid, worktreeId: r.id, approval: { approvalId: cmd(), grantDigest: gd(runId) } })), 'conflict', 'the same id with another request');
  assert.ok(existsSync(r.path));
});

test('code review M2-M4: reconcile keeps committed work created, marks a vanished one partial and re-locks an interrupted removal', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m, 'running', ['T1', 'T2', 'T3']);
  const a = await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template }) as { id: string; path: string };
  const b = await s.engine.create({ commandId: cmd(), runId, taskId: 'T2', template: s.template }) as { id: string; path: string; branch: string };
  const c = await s.engine.create({ commandId: cmd(), runId, taskId: 'T3', template: s.template }) as { id: string; path: string };
  s.g(a.path, 'commit', '--allow-empty', '-qm', 'agent work');
  const adminB = readFileSync(join(b.path, '.git'), 'utf8').trim().replace(/^gitdir: /, '');
  execFileSync('/bin/rm', ['-rf', b.path, adminB]);
  s.g(s.repo, 'branch', '-D', b.branch);
  assert.equal(s.m.ownerRemoveWorktree({ commandId: cmd(), worktreeId: c.id, approval: { approvalId: cmd(), grantDigest: gd(runId) } }).ok, true);
  s.g(s.repo, 'worktree', 'unlock', c.path);
  await s.engine.reconcile();
  const st = Object.fromEntries(rows(s.m, runId).map((r) => [r.task_id, r.state]));
  assert.deepEqual(st, { T1: 'created', T2: 'partial', T3: 'created' });
  const adminC = readFileSync(join(c.path, '.git'), 'utf8').trim().replace(/^gitdir: /, '');
  assert.equal(readFileSync(join(adminC, 'locked'), 'utf8').trim(), `xaibo-mission:${c.id}`);
  execFileSync('/bin/mv', [a.path, join(s.dir, 'away')]);
  await s.engine.reconcile();
  assert.equal(s.m.worktree(a.id)!.state, 'partial');
  execFileSync('/bin/mv', [join(s.dir, 'away'), a.path]);
  await s.engine.reconcile();
  assert.equal(s.m.worktree(a.id)!.state, 'created', 're-review L1: a once-created worktree with commits comes back');
});

test('restart reconcile: complete -> created, directory only -> partial, a vanished created worktree -> partial; nothing removed', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m, 'running', ['T1', 'T2', 'T3']);
  const ok = await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template }) as { id: string; path: string };
  const crashing = createWorktreeEngine({ store: s.m, dataDir: s.data, denied: s.denied, afterGit: () => { throw new Error('crash after git'); } });
  await assert.rejects(crashing.create({ commandId: cmd(), runId, taskId: 'T3', template: s.template }));
  assert.equal(rows(s.m, runId).find((r) => r.task_id === 'T3')!.state, 'pending');
  const pending = s.m.recordWorktree({ commandId: cmd(), runId, taskId: 'T2', repoKey: s.template.repoKey, root: s.root, path: join(s.root, 'only-dir'),
    pathKey: join(s.root, 'only-dir').toLowerCase(), branch: 'mission/m1/T2', branchKey: 'mission/m1/t2', base: s.base });
  assert.equal(pending.ok, true);
  mkdirSync(join(s.root, 'only-dir'));
  execFileSync('/bin/mv', [ok.path, join(s.dir, 'moved-away')]);
  await s.engine.reconcile();
  const states = Object.fromEntries(rows(s.m, runId).map((r) => [r.task_id, r.state]));
  assert.deepEqual(states, { T1: 'partial', T2: 'partial', T3: 'created' });
  assert.ok(existsSync(join(s.root, 'only-dir')));
});

test('removal: owner approval, refuses dirty, foreign, gitlinked or filter-rigged worktrees, never forces, keeps the branch', { skip }, async () => {
  const s = await setup();
  const runId = runningRun(s.m);
  const r = await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template }) as { id: string; path: string };
  const approve = () => ({ approvalId: cmd(), grantDigest: gd(runId) });
  assert.equal(code(await s.engine.remove({ commandId: cmd(), worktreeId: r.id, approval: { approvalId: cmd(), grantDigest: 'd'.repeat(64) } })), 'conflict');
  writeFileSync(join(r.path, 'untracked.txt'), 'x');
  assert.equal(code(await s.engine.remove({ commandId: cmd(), worktreeId: r.id, approval: approve() })), 'dirty');
  assert.ok(existsSync(r.path));
  execFileSync('/bin/rm', [join(r.path, 'untracked.txt')]);
  s.g(s.repo, 'config', 'filter.y.clean', 'cat');
  assert.equal(code(await s.engine.remove({ commandId: cmd(), worktreeId: r.id, approval: approve() })), 'filter', 'agent-written config after creation');
  s.g(s.repo, 'config', '--unset', 'filter.y.clean');
  s.g(r.path, 'update-index', '--add', '--cacheinfo', `160000,${s.base},sub`);
  assert.equal(code(await s.engine.remove({ commandId: cmd(), worktreeId: r.id, approval: approve() })), 'gitlink');
  s.g(r.path, 'update-index', '--force-remove', 'sub');
  const admin = readFileSync(join(r.path, '.git'), 'utf8').trim().replace(/^gitdir: /, '');
  writeFileSync(join(admin, 'locked'), 'someone-else\n');
  assert.equal(code(await s.engine.remove({ commandId: cmd(), worktreeId: r.id, approval: approve() })), 'not-ours');
  writeFileSync(join(admin, 'locked'), `xaibo-mission:${r.id}\n`);
  assert.equal(code(await s.engine.remove({ commandId: cmd(), worktreeId: r.id, approval: approve() })), 'ok');
  assert.equal(existsSync(r.path), false);
  assert.equal(s.g(s.repo, 'rev-parse', 'mission/m1/T1'), s.base, 'the branch is kept');
  assert.deepEqual(rows(s.m, runId).map((x) => x.state), ['removed']);
});


test('EC-111: credential helpers and ssh/askpass commands in the repository config are refused before anything is written; the command never runs', { skip }, async () => {
  for (const k of ['credential.helper', 'credential.https://example.invalid.helper', 'core.sshCommand', 'core.askPass']) {
    const s = await setup();
    const marker = join(s.dir, 'command-ran');
    s.g(s.repo, 'config', k, (k.startsWith('credential.') ? '!' : '') + 'touch ' + marker);
    const runId = runningRun(s.m);
    assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'config', k);
    assert.equal(existsSync(marker), false, k);
    assert.deepEqual(rows(s.m, runId), [], k + ': refused before the manifest');
    assert.equal(s.g(s.repo, 'branch', '--list', 'mission/*'), '', k);
  }
});

test('EC-111: remote, transport, pager, editor, driver and hooksPath config that names a command never runs it during creation', { skip }, async () => {
  const s = await setup();
  const marker = join(s.dir, 'command-ran');
  const hooks = join(s.dir, 'repo-hooks');
  mkdirSync(hooks);
  writeFileSync(join(hooks, 'post-checkout'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  for (const [k, v] of [['remote.origin.url', `ext::sh -c touch% ${marker}`], ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
    [`url.ext::sh -c touch% ${marker}.insteadOf`, 'https://example.invalid/'], ['protocol.ext.allow', 'always'], ['uploadpack.packObjectsHook', `touch ${marker}`],
    ['core.alternateRefsCommand', `touch ${marker}`], ['core.pager', `touch ${marker}`], ['core.editor', `touch ${marker}`], ['diff.external', `touch ${marker}`],
    ['gpg.program', `touch ${marker}`], ['merge.x.driver', `touch ${marker}`], ['alias.worktree', `!touch ${marker}`], ['core.hooksPath', hooks]]) s.g(s.repo, 'config', k, v);
  const runId = runningRun(s.m);
  assert.equal(code(await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template })), 'ok');
  assert.equal(existsSync(marker), false, 'no configured command ran');
});

test('EC-111: a setup script in the repository is checked out but never run', { skip }, async () => {
  const s = await setup();
  const marker = join(s.dir, 'setup-ran');
  const sh = `#!/bin/sh\ntouch ${marker}\n`;
  mkdirSync(join(s.repo, '.xaibo'));
  mkdirSync(join(s.repo, 'script'));
  mkdirSync(join(s.repo, '.husky'));
  mkdirSync(join(s.repo, '.devcontainer'));
  writeFileSync(join(s.repo, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { postinstall: `touch ${marker}`, prepare: `touch ${marker}`, postcheckout: `touch ${marker}` } }));
  writeFileSync(join(s.repo, '.devcontainer', 'devcontainer.json'), JSON.stringify({ postCreateCommand: `touch ${marker}` }));
  for (const f of ['.xaibo/setup', 'script/setup', 'script/bootstrap', '.husky/post-checkout', 'setup.sh']) writeFileSync(join(s.repo, f), sh, { mode: 0o755 });
  s.g(s.repo, 'add', '.');
  s.g(s.repo, 'commit', '-qm', 'setup scripts');
  const template = { ...s.template, base: s.g(s.repo, 'rev-parse', 'HEAD') };
  const runId = runningRun(s.m);
  const r = await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template });
  assert.equal(code(r), 'ok', JSON.stringify(r));
  const { path } = r as { path: string };
  assert.ok(existsSync(join(path, '.xaibo', 'setup')) && existsSync(join(path, 'package.json')), 'the scripts are checked out as files');
  assert.equal(existsSync(marker), false, 'no setup script ran');
});

test('EC-111: a successful creation writes nothing outside the worktree root, the git metadata of its branch and worktree, and the engine private dirs', { skip }, async () => {
  const s = await setup();
  const walk = (d: string, out: string[] = []) => { for (const n of readdirSync(d)) { const p = join(d, n); out.push(p); if (lstatSync(p).isDirectory()) walk(p, out); } return out; };
  const before = walk(s.dir);
  // GM-6 k2: path names alone miss an overwrite; every file that existed before keeps its bytes unless it is in an allowed area
  const digest = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
  const bytes = new Map(before.filter((p) => lstatSync(p).isFile()).map((p) => [p, digest(p)]));
  const runId = runningRun(s.m);
  const r = await s.engine.create({ commandId: cmd(), runId, taskId: 'T1', template: s.template });
  assert.equal(code(r), 'ok');
  const { path } = r as { path: string };
  const after = walk(s.dir);
  assert.deepEqual(before.filter((p) => !after.includes(p)), [], 'nothing removed');
  const name = relative(s.root, path);
  const allowed = [(p: string) => p === path || p.startsWith(path + '/'), (p: string) => p.startsWith(join(s.repo, '.git', 'worktrees')),
    (p: string) => [join(s.repo, '.git', 'refs', 'heads', 'mission'), join(s.repo, '.git', 'logs', 'refs', 'heads', 'mission')].some((d) => p === d || p.startsWith(d + '/')),
    (p: string) => [join(s.data, 'missions'), join(s.data, 'missions', 'git-home'), join(s.data, 'missions', 'no-hooks')].includes(p)];
  const added = after.filter((p) => !before.includes(p));
  assert.deepEqual(added.filter((p) => !allowed.some((f) => f(p))).map((p) => relative(s.dir, p)), [], 'nothing written outside');
  assert.deepEqual([...bytes].filter(([p, h]) => !allowed.some((f) => f(p)) && !p.startsWith(join(s.data, 'xaibo.db')) && digest(p) !== h).map(([p]) => relative(s.dir, p)), [], 'GM-6 k2: no existing file outside was overwritten (owner files, .git/config, HEAD, index)');
  assert.deepEqual(readdirSync(s.root), [name], 'only the new worktree in the root');
  assert.ok(added.filter((p) => p.startsWith(join(s.repo, '.git', 'worktrees') + '/')).every((p) => p.startsWith(join(s.repo, '.git', 'worktrees', name))), 'only its own admin dir');
  assert.deepEqual(readdirSync(join(s.data, 'missions', 'git-home')), [], 'the isolated git home stays empty');
  assert.deepEqual(readdirSync(join(s.data, 'missions', 'no-hooks')), []);
  assert.deepEqual(readdirSync(join(s.dir, 'home')), [], 'the user home is untouched');
});
