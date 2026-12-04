// XAIBO-PROD-702 (V1A-T09; design .handoff/v1a-t09-t10-design.md Part A and its adopted review fixes H1, M3, M9, L1, L2, L8):
// the interactive worktree service with real git in temp repositories (temp HOME and data dir; skipped without a usable git).
// Unavailable without git, outside a repository, with refused config, checkout filters (nested .gitattributes, info/attributes,
// core.attributesFile, over 32 files) or gitlinks; nothing written. Existing path, alias or branch refused. Repository hooks and
// setup scripts never run; setup scripts are shown from the base commit. Creation journals pending before git and verifies; any
// change after the preview (base, path, branch, benign config, attributes, parent identity) answers changed with nothing written.
// Partial results are kept; restart reconciles and never removes; a replayed command id never reruns git. Destinations refuse
// symlinked or shared parents and anything inside the repository, a worktree, the data dir, an agent store or a mission root.
// Removal refuses dirty, gitlinked, foreign and in-use worktrees (owned launches recorded durably, H1), is stale-checked, never
// forced, keeps the branch. Writes stay inside the previewed categories. Bounds: 200 branches, 8 previews, 100-path pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createWorktreeEngine } from '../../src/service/worktrees/engine.ts';
import { createLaunchWorktreeStore } from '../../src/service/worktrees/launch-store.ts';
import * as interactive from '../../src/service/worktrees/interactive.ts';
import type { ProvisionalRow } from '../../src/shared/ipc.ts';
import { worktreeSessions } from '../../src/service/worktrees/sessions.ts';
import type { Health, Lifecycle } from '../../src/service/status/engine.ts';
import { cwdKey } from '../../src/service/paths.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import type { MissionStore } from '../../src/service/missions/journal.ts';
import { approveWithGrant } from '../helpers/mission-grant.ts';
import { changes, GIT, skip, snapshot, uid, under, world } from '../helpers/worktree-repo.ts';
import { tempDir } from '../helpers/tmp.ts';

type Reply = { status: string; code?: string; reason?: string; worktreeId?: string; cwd?: string };
const refused = (code: string) => ({ status: 'refused', code });
const id = (r: unknown) => (r as { worktreeId: string }).worktreeId;
const branches = (w: Awaited<ReturnType<typeof world>>) => w.g(w.repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n').filter(Boolean).sort();
const CODE = /^[a-z][a-z-]{0,63}$/;

test('no usable git: options unavailable (no-git), preview refused, nothing recorded', { skip }, async () => {
  const w = await world({ git: null });
  assert.deepEqual(await w.svc.options({ cwd: w.repo }), { available: false, reason: 'no-git' });
  assert.deepEqual(await w.preview(), refused('no-git'));
  assert.deepEqual(w.store.open(), []);
});

test('outside a verified repository: unavailable with not-repository', { skip }, async () => {
  const w = await world();
  const plain = join(w.dir, 'plain');
  mkdirSync(plain);
  assert.deepEqual(await w.svc.options({ cwd: plain }), { available: false, reason: 'not-repository' });
  assert.deepEqual(await w.preview({ cwd: plain }), refused('not-repository'));
});

test('options: local branches (at most 200), a free default branch name and a valid sibling folder', { skip }, async () => {
  const w = await world();
  w.gIn(w.repo, Array.from({ length: 205 }, (_, i) => `create refs/heads/b-${String(i).padStart(3, '0')} ${w.base}\n`).join(''), 'update-ref', '--stdin');
  const o = await w.svc.options({ cwd: w.repo }) as { available: true; branches: string[]; defaultBranchName: string; defaultFolder: string };
  assert.equal(o.available, true);
  assert.equal(o.branches.length, 200);
  assert.ok(!branches(w).includes(o.defaultBranchName), 'the default branch name is free');
  assert.match(o.defaultFolder, /^repo-[A-Za-z0-9._-]+$/);
});

test('refused before any write: the path exists, a case alias of an existing folder, the branch exists (folded)', { skip }, async () => {
  const w = await world();
  mkdirSync(join(w.dir, 'repo-feature-x'));
  mkdirSync(join(w.dir, 'Taken'));
  w.g(w.repo, 'branch', 'Feature/Y');
  const before = readdirSync(w.dir).sort();
  assert.deepEqual(await w.preview(), refused('path-exists'));
  assert.deepEqual(await w.preview({ folder: 'taken' }), refused('path-exists'));
  assert.deepEqual(await w.preview({ branch: 'feature/y', folder: 'repo-y' }), refused('branch-exists'));
  assert.deepEqual(readdirSync(w.dir).sort(), before);
  assert.deepEqual(branches(w), ['Feature/Y', 'main']);
  assert.deepEqual(w.store.open(), []);
});

test('preflight classes make it unavailable before anything is written; no configured command runs', { skip }, async () => {
  for (const [entries, code] of [[[['hook.x.event', 'post-checkout'], ['hook.x.command', 'touch MARK']], 'hook'], [[['filter.lfs.clean', 'cat']], 'filter'],
    [[['include.path', '/dev/null']], 'include'], [[['core.fsmonitor', 'true']], 'fsmonitor'], [[['extensions.synthetic', 'x']], 'extension'],
    [[['credential.helper', '!touch MARK']], 'config']] as const) {
    const w = await world();
    const marker = join(w.dir, 'command-ran');
    for (const [k, v] of entries) w.g(w.repo, 'config', k, v.replace('MARK', marker));
    const before = readdirSync(w.dir).sort();
    assert.deepEqual(await w.svc.options({ cwd: w.repo }), { available: false, reason: code }, code);
    assert.deepEqual(await w.preview(), refused(code), code);
    assert.deepEqual(readdirSync(w.dir).sort(), before, code);
    assert.deepEqual(branches(w), ['main'], code);
    assert.deepEqual(w.store.open(), [], code);
    assert.equal(existsSync(marker), false, code);
  }
});

test('Q30/L2: checkout filters in nested .gitattributes, info/attributes, a core.attributesFile or over 32 attribute files: unavailable (filter)', { skip }, async () => {
  const nested = await world();
  nested.commit({ 'sub/deep/.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n' });
  assert.deepEqual(await nested.svc.options({ cwd: nested.repo }), { available: false, reason: 'filter' });
  assert.deepEqual(await nested.preview(), refused('filter'));
  const info = await world();
  writeFileSync(join(info.repo, '.git', 'info', 'attributes'), '*.bin filter=lfs\n');
  assert.deepEqual(await info.svc.options({ cwd: info.repo }), { available: false, reason: 'filter' });
  const file = await world();
  writeFileSync(join(file.dir, 'attrs'), '*.txt text\n');
  file.g(file.repo, 'config', 'core.attributesFile', join(file.dir, 'attrs'));
  assert.deepEqual(await file.svc.options({ cwd: file.repo }), { available: false, reason: 'filter' }, 'preflight does not refuse it, the scan does');
  const many = await world();
  many.commit(Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`d${i}/.gitattributes`, '*.txt text\n'])));
  assert.deepEqual(await many.svc.options({ cwd: many.repo }), { available: false, reason: 'filter' }, 'over the scan bound is never "no filter"');
  const ok = await world();
  ok.commit(Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`d${i}/.gitattributes`, '*.txt text\n'])));
  assert.equal((await ok.svc.options({ cwd: ok.repo }) as { available: boolean }).available, true);
});

test('OQ4: a base with a gitlink (submodule) is unavailable', { skip }, async () => {
  const w = await world();
  w.g(w.repo, 'update-index', '--add', '--cacheinfo', `160000,${w.base},sub`);
  w.g(w.repo, 'commit', '-qm', 'gitlink');
  assert.deepEqual(await w.svc.options({ cwd: w.repo }), { available: false, reason: 'submodules' });
  assert.deepEqual(await w.preview(), refused('submodules'));
});

test('repository hooks never run during preview and creation', { skip }, async () => {
  const w = await world();
  const marker = join(w.dir, 'hook-ran');
  for (const h of ['post-checkout', 'reference-transaction', 'post-index-change', 'pre-commit']) writeFileSync(join(w.repo, '.git', 'hooks', h), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  const { r } = await w.createFrom();
  assert.equal((r as Reply).status, 'created', JSON.stringify(r));
  assert.equal(existsSync(marker), false);
});

test('SEC6: setup scripts are listed from the base commit (fixed list, bounded text), never from the working tree, never run', { skip }, async () => {
  const w = await world();
  const marker = join(w.dir, 'setup-ran');
  const text = `#!/bin/sh\ntouch ${marker}\n`;
  w.commit({ 'script/setup': text, 'scripts/setup.sh': 'x'.repeat(70 * 1024), 'bin/setup': 'echo bin\n', 'script/bootstrap': text });
  writeFileSync(join(w.repo, 'script', 'setup'), 'changed in the working tree\n');
  const p = await w.preview() as { status: string; setup: { path: string; oid: string; text: string | null }[]; previewId: string; digest: string };
  assert.equal(p.status, 'ok');
  assert.deepEqual(p.setup, [
    { path: 'script/setup', oid: w.g(w.repo, 'rev-parse', 'HEAD:script/setup'), text },
    { path: 'scripts/setup.sh', oid: w.g(w.repo, 'rev-parse', 'HEAD:scripts/setup.sh'), text: null },
    { path: 'bin/setup', oid: w.g(w.repo, 'rev-parse', 'HEAD:bin/setup'), text: 'echo bin\n' },
  ], 'over 64 KiB is unavailable, never guessed; script/bootstrap is not on the list');
  assert.equal((await w.svc.create({ commandId: uid(), previewId: p.previewId, digest: p.digest }) as Reply).status, 'created');
  assert.equal(existsSync(marker), false, 'no setup script ran');
});

test('create: the row is journaled pending before git, then created; locked xaibo-launch:<id>; branch at the base, no upstream', { skip }, async () => {
  let seen: string[] = [];
  let store: Awaited<ReturnType<typeof world>>['store'] | null = null;
  const w = await world({ seams: { beforeGit: () => { seen = store!.open().map((r) => r.state); } } });
  store = w.store;
  const { r } = await w.createFrom();
  const wt = realpathSync(join(w.dir, 'repo-feature-x'));
  assert.deepEqual(r, { status: 'created', worktreeId: id(r), cwd: wt });
  assert.deepEqual(seen, ['pending'], 'journal before mutation');
  const admin = readFileSync(join(wt, '.git'), 'utf8').trim().replace(/^gitdir: /, '');
  assert.equal(readFileSync(join(admin, 'locked'), 'utf8').trim(), `xaibo-launch:${id(r)}`);
  assert.equal(w.g(w.repo, 'rev-parse', 'feature/x'), w.base);
  assert.ok(!w.g(w.repo, 'config', '--list', '--local').split('\n').some((l) => l.startsWith('branch.')), '--no-track: no upstream');
  assert.equal(readFileSync(join(wt, 'a.txt'), 'utf8'), 'a\n');
  assert.equal(existsSync(join(wt, 'secret.env')), false, 'nothing copied unless selected');
  const row = w.store.get(id(r))!;
  assert.deepEqual([row.state, row.path, row.branch, row.base], ['created', wt, 'feature/x', w.base]);
  assert.deepEqual((await w.svc.list()).map((x) => [x.id, x.path, x.branch, x.state]), [[id(r), wt, 'feature/x', 'created']]);
});

test('TOCTOU: base moved, path or branch created, benign config or attributes changed, or parent replaced after the preview: changed, nothing written', { skip }, async () => {
  const mutations: [string, (w: Awaited<ReturnType<typeof world>>) => void][] = [
    ['base moved', (w) => { w.commit({ 'b.txt': 'b\n' }); }],
    ['path created', (w) => { mkdirSync(join(w.dir, 'repo-feature-x')); }],
    ['branch created', (w) => { w.g(w.repo, 'branch', 'feature/x'); }],
    ['benign config (M3)', (w) => { w.g(w.repo, 'config', 'core.symlinks', 'false'); }],
    ['info/attributes (M3)', (w) => { writeFileSync(join(w.repo, '.git', 'info', 'attributes'), '*.txt text\n'); }],
    ['parent replaced (M3)', (w) => { renameSync(join(w.dir, 'parent'), join(w.dir, 'parent-old')); mkdirSync(join(w.dir, 'parent'), { mode: 0o700 }); }],
  ];
  for (const [name, mutate] of mutations) {
    const w = await world();
    mkdirSync(join(w.dir, 'parent'), { mode: 0o700 });
    const parent = name.startsWith('parent') ? join(w.dir, 'parent') : null;
    const p = await w.preview({ base: 'main', parent }) as { status: string; previewId: string; digest: string };
    assert.equal(p.status, 'ok', name);
    mutate(w);
    assert.deepEqual(await w.svc.create({ commandId: uid(), previewId: p.previewId, digest: p.digest }), { status: 'changed' }, name);
    const dest = join(parent ?? w.dir, 'repo-feature-x');
    if (name === 'path created') assert.deepEqual(readdirSync(dest), [], name);
    else assert.equal(existsSync(dest), false, name);
    if (name !== 'branch created') assert.deepEqual(branches(w), ['main'], name);
    assert.deepEqual(w.store.open(), [], name);
    assert.deepEqual(await w.svc.create({ commandId: uid(), previewId: p.previewId, digest: p.digest }), refused('expired'), name + ': single use');
  }
  const w = await world();
  const p = await w.preview() as { previewId: string };
  assert.deepEqual(await w.svc.create({ commandId: uid(), previewId: p.previewId, digest: 'f'.repeat(64) }), { status: 'changed' }, 'an echoed digest that differs');
});

test('a failure after git wrote is a kept partial result with a code reason', { skip }, async () => {
  let repo = '';
  const w = await world({ seams: { afterGit: () => { for (const n of readdirSync(join(repo, '.git', 'worktrees'))) rmSync(join(repo, '.git', 'worktrees', n, 'locked'), { force: true }); } } });
  repo = w.repo;
  const { r } = await w.createFrom();
  assert.deepEqual(r, { status: 'partial', worktreeId: id(r), reason: 'lock' });
  assert.ok(existsSync(join(w.dir, 'repo-feature-x', 'a.txt')), 'kept, never removed');
  const row = w.store.get(id(r))!;
  assert.deepEqual([row.state, row.reason], ['partial', 'lock']);
});

test('a crash after git: restart reconcile reports the real state and removes nothing', { skip }, async () => {
  const w = await world({ seams: { afterGit: () => { throw new Error('crash after git'); } } });
  const p = await w.preview() as { previewId: string; digest: string };
  await assert.rejects(w.svc.create({ commandId: uid(), previewId: p.previewId, digest: p.digest }));
  assert.deepEqual(w.store.open().map((r) => r.state), ['pending']);
  const restarted = w.make({ seams: {} });
  await restarted.reconcile();
  assert.deepEqual(w.store.open().map((r) => r.state), ['created']);
  assert.ok(existsSync(join(w.dir, 'repo-feature-x', 'a.txt')));
});

test('a replayed command id never runs git again', { skip }, async () => {
  let runs = 0;
  const w = await world({ seams: { beforeGit: () => { runs++; } } });
  const c = uid();
  const p1 = await w.preview() as { previewId: string; digest: string };
  assert.equal((await w.svc.create({ commandId: c, previewId: p1.previewId, digest: p1.digest }) as Reply).status, 'created');
  const p2 = await w.preview({ branch: 'feature/y', folder: 'repo-feature-y' }) as { previewId: string; digest: string };
  const again = await w.svc.create({ commandId: c, previewId: p2.previewId, digest: p2.digest }) as Reply;
  assert.equal(again.status, 'refused');
  assert.equal(runs, 1);
  assert.ok(!branches(w).includes('feature/y'));
  assert.equal(existsSync(join(w.dir, 'repo-feature-y')), false);
});

test('destination and input rules: symlinked, shared or non-directory parents; inside the repository, its git dir, a worktree, the data dir or an agent store; invalid names and bases', { skip }, async () => {
  const w = await world();
  mkdirSync(join(w.dir, 'real'), { mode: 0o700 });
  symlinkSync(join(w.dir, 'real'), join(w.dir, 'link'));
  mkdirSync(join(w.dir, 'shared'), { mode: 0o700 });
  chmodSync(join(w.dir, 'shared'), 0o775);
  writeFileSync(join(w.dir, 'a-file'), 'x');
  mkdirSync(join(w.repo, 'sub'));
  w.g(w.repo, 'worktree', 'add', '-q', '-b', 'other', join(w.dir, 'other-wt'));
  for (const [parent, code] of [[join(w.dir, 'link'), 'parent'], [join(w.dir, 'link', 'nested'), 'parent'], [join(w.dir, 'shared'), 'parent'], [join(w.dir, 'a-file'), 'parent'],
    ['relative/dir', 'parent'], [w.repo, 'inside'], [join(w.repo, 'sub'), 'inside'], [join(w.repo, '.git'), 'inside'], [join(w.dir, 'other-wt'), 'inside'],
    [w.data, 'inside'], [w.agentStore, 'inside']] as const) assert.deepEqual(await w.preview({ parent }), refused(code), parent);
  for (const over of [{ folder: '../x' }, { folder: '.hidden' }, { folder: 'a/b' }, { branch: 'a..b' }, { branch: 'x.lock' }, { base: 'HEAD~1' }, { base: 'origin/main' }, { base: 'no-such-branch' }])
    assert.deepEqual(await w.preview(over), refused('invalid'), JSON.stringify(over));
  const none = await world({ denied: null });
  assert.deepEqual(await none.preview(), refused('denied'), 'L8: no denylist fails closed');
  assert.deepEqual(w.store.open(), []);
});

test('removal refuses dirty, untracked, gitlinked or foreign worktrees; discloses what it deletes; never forces; keeps the branch', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  const wt = (r as Reply).cwd!;
  const rp = (x = id(r)) => w.svc.removalPreview({ removalId: uid(), worktreeId: x });
  writeFileSync(join(wt, 'untracked.txt'), 'x');
  assert.deepEqual(await rp(), refused('dirty'));
  rmSync(join(wt, 'untracked.txt'));
  writeFileSync(join(wt, 'a.txt'), 'edited\n');
  assert.deepEqual(await rp(), refused('dirty'));
  writeFileSync(join(wt, 'a.txt'), 'a\n');
  w.g(wt, 'update-index', '--add', '--cacheinfo', `160000,${w.base},sub`);
  assert.deepEqual(await rp(), refused('gitlink'));
  w.g(wt, 'update-index', '--force-remove', 'sub');
  const admin = readFileSync(join(wt, '.git'), 'utf8').trim().replace(/^gitdir: /, '');
  writeFileSync(join(admin, 'locked'), 'someone-else\n');
  assert.deepEqual(await rp(), refused('not-ours'));
  writeFileSync(join(admin, 'locked'), `xaibo-launch:${id(r)}\n`);
  const ok = await rp() as { status: string; removalId: string; digest: string; directory: string; checkoutFiles: number; deletions: string[]; links: unknown[]; branch: string };
  assert.deepEqual([ok.status, ok.directory, ok.checkoutFiles, ok.deletions, ok.links, ok.branch], ['ok', wt, 2, [], [], 'feature/x']);
  assert.deepEqual(await w.svc.remove({ commandId: uid(), removalId: ok.removalId, digest: ok.digest }), { status: 'removed' });
  assert.equal(existsSync(wt), false);
  assert.equal(w.g(w.repo, 'rev-parse', 'feature/x'), w.base, 'Branch retained');
  assert.equal(w.store.get(id(r))!.state, 'removed');
  assert.deepEqual(await rp(), refused('invalid'), 'only created or partial worktrees');
});

test('H1: removal refuses while an owned launch uses it: unbound, provisional row removed, after a restart, hook-only or uncertain; an ended one allows it', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  const wt = (r as Reply).cwd!;
  mkdirSync(join(wt, 'deep'));
  const rp = (svc = w.svc) => svc.removalPreview({ removalId: uid(), worktreeId: id(r) });
  assert.deepEqual(await w.svc.recordLaunch({ commandId: uid(), cwd: join(wt, 'deep'), key: 'k1', nativeId: '00000000-0000-4000-8000-0000000000a1' }), { ok: true, worktreeId: id(r) });
  assert.deepEqual(await w.svc.recordLaunch({ commandId: uid(), cwd: w.repo, key: 'k0', nativeId: null }), { ok: true, worktreeId: null }, 'a launch outside every worktree');
  assert.deepEqual(await rp(), refused('in-use'), 'unbound: Terminal may already run');
  // removing the provisional row in the renderer changes nothing here: the durable launch record stays
  assert.deepEqual(await rp(w.make()), refused('in-use'), 'service restart before binding');
  w.launches.set('k1', 'live');
  assert.deepEqual(await rp(), refused('in-use'), 'live');
  w.launches.set('k1', 'uncertain'); // GA-6 R-S1: only uncertain is its own refusal, never in-use
  assert.deepEqual(await rp(), refused('uncertain-session'), 'uncertain');
  w.launches.set('k1', 'ended');
  assert.equal((await rp() as Reply).status, 'ok');
  w.inUse.add(join(wt, 'deep'));
  assert.deepEqual(await rp(), refused('in-use'), 'a stored live or uncertain session inside the path');
  w.inUse.clear();
  const ok = await rp() as { removalId: string; digest: string };
  await w.svc.recordLaunch({ commandId: uid(), cwd: wt, key: 'k2', nativeId: null });
  w.launches.set('k2', 'live');
  assert.deepEqual(await w.svc.remove({ commandId: uid(), removalId: ok.removalId, digest: ok.digest }), refused('in-use'), 'checked again at removal');
  assert.ok(existsSync(wt));
});

test('M9: a removal preview is stale when an ignored file appears before the confirmation', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  const wt = (r as Reply).cwd!;
  const ok = await w.svc.removalPreview({ removalId: uid(), worktreeId: id(r) }) as { removalId: string; digest: string };
  writeFileSync(join(wt, 'secret.env'), 'written after the preview\n');
  assert.deepEqual(await w.svc.remove({ commandId: uid(), removalId: ok.removalId, digest: ok.digest }), { status: 'changed' });
  assert.equal(readFileSync(join(wt, 'secret.env'), 'utf8'), 'written after the preview\n');
});

test('the preview lists every write category; preview writes nothing; creation writes nothing outside them', { skip }, async () => {
  const w = await world();
  const before = snapshot(w.dir);
  const p = await w.preview() as { status: string; writes: { category: string; count?: number }[]; previewId: string; digest: string };
  assert.deepEqual(p.writes.map((x) => x.category), ['checkout', 'git-file', 'branch', 'metadata', 'manifest', 'copies']);
  assert.equal(p.writes[0]!.count, 2);
  assert.deepEqual(changes(before, w.dir, [under(w.data)]), { added: [], removed: [], rewritten: [] }, 'a preview writes nothing outside app data');
  assert.equal((await w.svc.create({ commandId: uid(), previewId: p.previewId, digest: p.digest }) as Reply).status, 'created');
  const wt = join(w.dir, 'repo-feature-x');
  const git = join(w.repo, '.git');
  const allowed = [under(w.data), under(wt), under(join(git, 'worktrees')), under(join(git, 'refs', 'heads', 'feature')), under(join(git, 'logs', 'refs', 'heads', 'feature')),
    (x: string) => [join(git, 'logs'), join(git, 'logs', 'refs'), join(git, 'logs', 'refs', 'heads')].includes(x)];
  assert.deepEqual(changes(before, w.dir, allowed), { added: [], removed: [], rewritten: [] }, 'nothing written outside the previewed categories (index, HEAD, config untouched)');
  assert.deepEqual(readdirSync(w.home), [], 'the home stays empty');
});

test('bounds: 8 previews held (the oldest evicted), single use; checkout pages of 100 paths', { skip }, async () => {
  const w = await world();
  const held: { previewId: string; digest: string }[] = [];
  for (let i = 0; i < 9; i++) held.push(await w.preview({ branch: `b${i}`, folder: `repo-b${i}` }) as { previewId: string; digest: string });
  assert.deepEqual(await w.svc.create({ commandId: uid(), previewId: held[0]!.previewId, digest: held[0]!.digest }), refused('expired'));
  assert.equal((await w.svc.create({ commandId: uid(), previewId: held[8]!.previewId, digest: held[8]!.digest }) as Reply).status, 'created');
  const many = await world();
  many.commit(Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`f/${String(i).padStart(3, '0')}.txt`, 'x\n'])));
  const p = await many.preview() as { previewId: string; writes: { category: string; count?: number }[] };
  assert.equal(p.writes[0]!.count, 252);
  const first = await many.svc.page({ previewId: p.previewId, list: 'checkout', cursor: 0 }) as { items: string[]; next: number | null; total: number };
  assert.deepEqual([first.items.length, first.next, first.total], [100, 100, 252]);
  const last = await many.svc.page({ previewId: p.previewId, list: 'checkout', cursor: 200 }) as { items: string[]; next: number | null };
  assert.deepEqual([last.items.length, last.next], [52, null]);
});

let seq = 0;
const cmd = () => `wtl-${++seq}`;
function runningRun(m: MissionStore, taskIds = ['T1', 'T2']) {
  const inputsDigest = (m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode(`inputs ${seq}`) }) as { value: string }).value;
  const { runId } = (m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/missions/m1', taskIds, inputsDigest }) as { value: { runId: string } }).value;
  approveWithGrant(m, { runId, inputsDigest, cmd });
  m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' });
  for (const t of taskIds) { m.transitionTask({ commandId: cmd(), runId, taskId: t, to: 'ready', actor: 'service' }); m.claim({ commandId: cmd(), runId, taskId: t, paths: [`src/${t}.ts`] }); }
  return runId;
}

test('L1: mission branches and mission template roots are refused; creations are serialized with the mission engine', { skip }, async () => {
  const ev: string[] = [];
  const w = await world({ seams: { beforeGit: () => { ev.push('i<'); }, afterGit: () => { ev.push('i>'); } } });
  const root = join(w.dir, 'wts');
  mkdirSync(root, { mode: 0o700 });
  const engine = createWorktreeEngine({ store: w.missions, dataDir: w.data, denied: w.denied, beforeGit: () => { ev.push('m<'); }, afterGit: () => { ev.push('m>'); } });
  const repoKey = (resolveRepository(w.repo) as { key: string }).key;
  const template = { repoKey, repoTop: w.repo, base: w.base, branchPrefix: 'mission/m1', root, create: true as const };
  const runId = runningRun(w.missions);
  assert.equal((await engine.create({ commandId: cmd(), runId, taskId: 'T1', template })).ok, true);
  ev.length = 0;
  assert.deepEqual(await w.preview({ parent: root }), refused('inside'), 'inside an active mission template root');
  assert.deepEqual(await w.preview({ branch: 'mission/m1/T9', folder: 'repo-m' }), refused('invalid'));
  const p = await w.preview() as { previewId: string; digest: string };
  const [m, i] = await Promise.all([engine.create({ commandId: cmd(), runId, taskId: 'T2', template }), w.svc.create({ commandId: uid(), previewId: p.previewId, digest: p.digest })]);
  assert.equal(m.ok, true);
  assert.equal((i as Reply).status, 'created');
  assert.ok(['m<m>i<i>', 'i<i>m<m>'].includes(ev.join('')), 'one creation at a time across both engines: ' + ev.join(''));
});

test('review M-2: in use is checked again once the removal is committed (state removing); a launch into a pending or removing worktree is refused', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  const wt = (r as Reply).cwd!, wid = id(r);
  // a session appears inside the worktree after Xaibo's status run: visible only once the row is removing
  const svc = w.make({ sessions: { cwdInUse: () => w.store.get(wid)?.state === 'removing', launchState: () => 'ended' } });
  const rp = await svc.removalPreview({ removalId: uid(), worktreeId: wid }) as { status: string; removalId: string; digest: string };
  assert.equal(rp.status, 'ok', JSON.stringify(rp));
  assert.deepEqual(await svc.remove({ commandId: uid(), removalId: rp.removalId, digest: rp.digest }), refused('in-use'));
  assert.ok(existsSync(join(wt, 'a.txt')), 'not removed');
  assert.equal(w.store.get(wid)!.state, 'created', 'back to created');
  assert.equal(w.store.ownerRemove({ worktreeId: wid, removalId: uid() }).ok, true);
  const l = await w.svc.recordLaunch({ commandId: uid(), cwd: wt, key: 'k-removing', nativeId: null }) as { status?: string };
  assert.equal(l.status, 'refused', 'no launch into a removing worktree: ' + JSON.stringify(l));
  assert.deepEqual(w.store.launches(wid), []);
  let w2: Awaited<ReturnType<typeof world>> | null = null;
  let pending: Promise<unknown> | null = null;
  w2 = await world({ seams: { beforeGit: () => { pending = w2!.svc.recordLaunch({ commandId: uid(), cwd: join(w2!.dir, 'repo-feature-x'), key: 'k-pending', nativeId: null }); } } });
  await w2.createFrom();
  assert.equal(((await (pending as Promise<unknown> | null)) as { status?: string } | null)?.status, 'refused', 'no launch into a pending worktree');
});

test('review L-4: a held preview keeps no checkout list; a page lists it again through git', { skip }, async () => {
  const tools = realpathSync(tempDir('xwi-git-'));
  const log = join(tools, 'calls'), wrapper = join(tools, 'git');
  writeFileSync(wrapper, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${GIT}' "$@"\n`, { mode: 0o755 });
  const w = await world({ git: wrapper });
  const p = await w.preview() as { status: string; previewId: string };
  assert.equal(p.status, 'ok', JSON.stringify(p));
  const before = readFileSync(log, 'utf8').split('\n').length;
  const page = await w.svc.page({ previewId: p.previewId, list: 'checkout', cursor: 0 }) as { items: string[]; total: number };
  assert.deepEqual([[...page.items].sort(), page.total], [['.gitignore', 'a.txt'], 2]);
  assert.ok(readFileSync(log, 'utf8').split('\n').slice(before - 1).some((l) => l.includes('ls-tree')), 'the page re-lists the base tree');
});

test('review L-6: a store that cannot be read refuses to record a launch (no acknowledgement), never "outside every worktree"', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  w.db.close();
  const l = await w.svc.recordLaunch({ commandId: uid(), cwd: (r as Reply).cwd!, key: 'k-unreadable', nativeId: null }) as { status?: string };
  assert.equal(l.status, 'refused', JSON.stringify(l));
});

// ---- v1-A gate round 1, GA-3 (.handoff/gateA-r1-triage.md) ----

test('GA-3 d4: a launch main refused before any spawn is settled: its durable record stops blocking removal; another launch still blocks', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  const wt = (r as Reply).cwd!;
  const [k1, k2] = [uid(), uid()];
  for (const key of [k1, k2]) assert.deepEqual(await w.svc.recordLaunch({ commandId: uid(), cwd: wt, key, nativeId: null }), { ok: true, worktreeId: id(r) });
  const rp = () => w.svc.removalPreview({ removalId: uid(), worktreeId: id(r) });
  assert.deepEqual(await rp(), refused('in-use'));
  const svc = w.svc as unknown as { forgetLaunch(c: { key: string }): Promise<unknown> }; // main proved no spawn (removeProvisional spawned: false)
  await svc.forgetLaunch({ key: k1 });
  assert.deepEqual(await rp(), refused('in-use'), 'k2 has no such proof and still blocks');
  await svc.forgetLaunch({ key: k2 });
  assert.equal((await rp() as Reply).status, 'ok');
});

test('GA-3 i2: the write audit reports a file replaced by a symlink or a directory', () => {
  const dir = realpathSync(tempDir('xwi-audit-'));
  for (const n of ['f', 'g']) writeFileSync(join(dir, n), n + '\n');
  const before = snapshot(dir);
  rmSync(join(dir, 'f')); symlinkSync('g', join(dir, 'f'));
  rmSync(join(dir, 'g')); mkdirSync(join(dir, 'g'));
  const c = changes(before, dir, []);
  const seen = [...c.added, ...c.removed, ...c.rewritten];
  for (const n of ['f', 'g']) assert.ok(seen.includes(join(dir, n)), n + ': ' + JSON.stringify(c));
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md, Service) ----

test('GA-6 R-S1: a launch whose session is only uncertain refuses removal as uncertain-session, never in-use; live and starting launches stay in-use', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  assert.deepEqual(await w.svc.recordLaunch({ commandId: uid(), cwd: (r as Reply).cwd!, key: 'k1', nativeId: null }), { ok: true, worktreeId: id(r) });
  const rp = () => w.svc.removalPreview({ removalId: uid(), worktreeId: id(r) });
  w.launches.set('k1', 'uncertain');
  assert.deepEqual(await rp(), refused('uncertain-session'), 'not proven owned or live: honest code, not "in use by an owned launch"');
  for (const s of ['live', 'unbound'] as const) { w.launches.set('k1', s); assert.deepEqual(await rp(), refused('in-use'), s); }
  w.launches.set('k1', 'ended');
  assert.equal((await rp() as Reply).status, 'ok');
});

// index.ts runs as the service process (no import in a test), so its worktree sessions wiring (cwdInUse, launchState over the
// store, the status engine and the provisional rows) lives in src/service/worktrees/sessions.ts as worktreeSessions.
test('GA-6 R-S1: through the service wiring, an idle stored session and a pre-allocated launch never stored refuse removal as uncertain-session; live is in-use; ended allows it', { skip }, async () => {
  const w = await world();
  const { r } = await w.createFrom();
  const wt = (r as Reply).cwd!;
  w.db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES ('p1', 'claude', '/tmp/xaibo-fixture/root', 'default')").run();
  const SID_A = '00000000-0000-4000-8000-0000000006a1', SID_B = '00000000-0000-4000-8000-0000000006b1';
  w.db.prepare("INSERT INTO sessions (agent, profile_id, native_session_id, cwd, cwd_key) VALUES ('claude', 'p1', ?, ?, ?)").run(SID_A, wt, cwdKey(wt));
  const statuses = new Map<string, { lifecycle: Lifecycle; health: Health }>([[SID_A, { lifecycle: 'idle', health: 'connected' }]]);
  const rows: { key: string; state: string }[] = [];
  const sessions = worktreeSessions({ db: () => w.db, status: (_agent: string, sid: string, _profile: string) => statuses.get(sid) ?? null, provisional: { list: () => rows } });
  const svc = w.make({ sessions });
  const rp = () => svc.removalPreview({ removalId: uid(), worktreeId: id(r) });
  assert.deepEqual(await rp(), refused('uncertain-session'), 'an idle stored session inside the worktree is uncertain, not an owned launch');
  statuses.set(SID_A, { lifecycle: 'busy', health: 'connected' });
  assert.deepEqual(await rp(), refused('in-use'), 'a live stored session');
  statuses.set(SID_A, { lifecycle: 'ended', health: 'connected' });
  assert.equal((await rp() as Reply).status, 'ok');
  rows.push({ key: 'k-pre', state: 'starting' });
  assert.deepEqual(await svc.recordLaunch({ commandId: uid(), cwd: wt, key: 'k-pre', nativeId: SID_B }), { ok: true, worktreeId: id(r) });
  assert.deepEqual(await rp(), refused('in-use'), 'still starting: its provisional row is listed');
  rows.length = 0; // a restart: the provisional row is gone and the pre-allocated session was never stored
  assert.deepEqual(await rp(), refused('uncertain-session'));
});

test('GA-6 R-S4: a read-only store below schema 041 (no launch worktree tables) has no worktrees: a launch is acknowledged, never refused', { skip }, async () => {
  const w = await world();
  w.db.exec('DROP TABLE launch_worktree_launches; DROP TABLE launch_worktree_copies; DROP TABLE launch_worktrees;');
  const svc = w.make({ store: createLaunchWorktreeStore({ db: w.db, writer: w.writer, readOnly: true }) });
  assert.deepEqual(await svc.recordLaunch({ commandId: uid(), cwd: w.repo, key: 'k-old-schema', nativeId: null }), { ok: true, worktreeId: null });
  assert.deepEqual(await svc.list(), []);
});

test('GA-6 R-S5: startup reconcile is serialized with creation: a pending row is never judged while its git runs', { skip }, async () => {
  let reconcileNow: () => Promise<number> = async () => 0;
  let rec: Promise<number> | null = null;
  const w = await world({ seams: { beforeGit: () => { rec = reconcileNow(); } } }); // reconcile starts after the pending row, before git
  reconcileNow = () => w.svc.reconcile();
  const { r } = await w.createFrom();
  assert.equal((r as Reply).status, 'created', JSON.stringify(r));
  assert.ok(rec, 'the seam ran');
  assert.equal(await rec, 0, 'reconcile ran once the creation finished: nothing to change');
  assert.equal(w.store.get(id(r))?.state, 'created');
});

// ---- XAIBO-PROD-718 DL-A9 (design .handoff/v1a-cl-a-design.md, findings A, security review fix 5): main's provisional row is
// acknowledged at once unless it is starting; a starting launch is acknowledged only once record() answers ok. A refusal, a
// rejection or a synchronous throw from record() posts no ack (main refuses the launch), and ackProvisional never rejects. ----

type Recorded = { ok: true; worktreeId: string | null } | { status: 'refused'; code: string };
type AckProvisional = (row: ProvisionalRow, record: () => Promise<Recorded>, ack: () => void) => unknown;
const ackProvisional = (): AckProvisional => {
  const f = (interactive as Record<string, unknown>).ackProvisional;
  assert.equal(typeof f, 'function', 'ackProvisional is exported from worktrees/interactive.ts');
  return f as AckProvisional;
};
const row = (over: Partial<ProvisionalRow> = {}): ProvisionalRow =>
  ({ key: uid(), agent: 'claude', profileId: 'p1', cwd: '/tmp/xaibo-fixture/work', nativeId: null, startedAt: 1, state: 'starting', reason: null, ...over });
const settled = () => new Promise((r) => setImmediate(r));
/** Runs ackProvisional; returns how often it acked and how often record ran (its returned value never rejects). */
async function acked(r: ProvisionalRow, record: () => Promise<Recorded>) {
  const run = ackProvisional();
  let acks = 0, records = 0;
  await assert.doesNotReject(async () => { await run(r, () => { records++; return record(); }, () => { acks++; }); });
  await settled();
  return { acks, records };
}

test('DL-A9: a row that is not starting (failed) is acknowledged at once; record never runs', async () => {
  assert.deepEqual(await acked(row({ state: 'failed', reason: 'spawn-failed' }), async () => ({ ok: true, worktreeId: null })), { acks: 1, records: 0 });
});

test('DL-A9: a starting row is acknowledged once, after record answers ok', async () => {
  assert.deepEqual(await acked(row(), async () => ({ ok: true, worktreeId: null })), { acks: 1, records: 1 });
});

test('DL-A9: a starting row whose record is refused is never acknowledged', async () => {
  assert.deepEqual(await acked(row(), async () => ({ status: 'refused', code: 'worktree' })), { acks: 0, records: 1 });
});

test('DL-A9: a record that rejects posts no ack, and ackProvisional does not reject', async () => {
  assert.deepEqual(await acked(row(), () => Promise.reject(new Error('service unavailable'))), { acks: 0, records: 1 });
});

test('DL-A9: a record that throws synchronously posts no ack and throws nothing', async () => {
  assert.deepEqual(await acked(row(), () => { throw new Error('interactiveOf failed'); }), { acks: 0, records: 1 });
});

test('DL-A9: a starting launch into a created worktree is recorded durably, then acknowledged', { skip, timeout: 60_000 }, async () => {
  const run = ackProvisional();
  const w = await world();
  const { r } = await w.createFrom();
  const wt = (r as Reply).cwd!;
  const p = row({ cwd: wt, nativeId: '00000000-0000-4000-8000-0000000000b1' });
  let acks = 0;
  await run(p, () => w.svc.recordLaunch({ commandId: p.key, cwd: p.cwd, key: p.key, nativeId: p.nativeId }), () => { acks++; });
  await settled();
  assert.equal(acks, 1);
  assert.deepEqual(w.store.launches(id(r)).map((l) => [l.key, l.nativeId]), [[p.key, p.nativeId]], 'the store holds the launch');
});

test('DL-A9: a starting launch into a pending worktree is refused by record and never acknowledged', { skip, timeout: 60_000 }, async () => {
  const run = ackProvisional();
  let acks = 0;
  let pending: unknown = null;
  let w2: Awaited<ReturnType<typeof world>> | null = null;
  w2 = await world({ seams: { beforeGit: () => {
    const p = row({ cwd: join(w2!.dir, 'repo-feature-x') });
    pending = run(p, () => w2!.svc.recordLaunch({ commandId: p.key, cwd: p.cwd, key: p.key, nativeId: p.nativeId }), () => { acks++; });
  } } });
  const { r } = await w2.createFrom();
  assert.equal((r as Reply).status, 'created', JSON.stringify(r));
  assert.ok(pending !== null, 'the seam ran');
  await pending;
  await settled();
  assert.equal(acks, 0, 'no ack while the worktree is pending');
  assert.deepEqual(w2.store.launches(id(r)), []);
});
