// XAIBO-PROD-703 (V1A-T10; design .handoff/v1a-t09-t10-design.md Part B and its adopted review fixes H2, M2, M4, M5, M8, M9, L4,
// L5, L6): ignored-file copy and link into a new worktree, with real git in temp repositories (temp HOME and data dir; skipped
// without a usable git). Candidates start unchecked; enumeration and measurement are bounded and never follow symlinks; an over-cap
// or incomplete measurement cannot authorize. The copy reads from a no-follow fd, re-checks ancestors and inodes, creates every
// destination exclusively, never writes through a tracked symlink, recreates only nested symlinks that stay inside, falls back from
// clone to copy only under the default, enforces the cap during the copy, journals intent before each batch and copies only what was
// measured. Removal accepts only unchanged Xaibo copies (ctime and hard-link source included); uncertain, changed and foreign files
// refuse it. Logs and reason columns carry codes only. Test seams (beforeEntry, afterOpen, cloneFile, limits) are never production.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { copyInto as copyEntries, DEPTH_MAX, measure as measureSel } from '../../src/service/worktrees/copy.ts';
import { tempDir } from '../helpers/tmp.ts';
import { skip, snapshot, uid, world } from '../helpers/worktree-repo.ts';

type World = Awaited<ReturnType<typeof world>>;
interface Measured { status: string; code?: string; previewId: string; digest: string; authorizes: boolean; totals: { bytes: number; entries: number };
  selections: { rel: string; policy: string; bytes: number; entries: number; state: string; reason: string | null; fallback: string | null }[] }
interface Item { rel: string; state: string; reason?: string; fallback?: string }
interface Created { status: string; code?: string; worktreeId: string; cwd: string; copies: { partial: boolean; items: Item[] } }
type Sel = { rel: string; policy: 'clone-or-copy' | 'clone' | 'copy' | 'hardlink' | 'symlink' };

const WT = (w: World) => join(w.dir, 'repo-feature-x');
async function measure(w: World, selections: Sel[], over: Record<string, unknown> = {}) {
  const p = await w.preview(over) as { status: string; previewId: string };
  assert.equal(p.status, 'ok', JSON.stringify(p));
  return await w.svc.measure({ previewId: p.previewId, newPreviewId: uid(), selections }) as Measured;
}
async function copyInto(w: World, selections: Sel[], over: Record<string, unknown> = {}) {
  const m = await measure(w, selections, over);
  assert.equal(m.status, 'ok', JSON.stringify(m));
  assert.equal(m.authorizes, true, JSON.stringify(m));
  return { m, r: await w.svc.create({ commandId: uid(), previewId: m.previewId, digest: m.digest }) as Created };
}
const item = (r: Created, rel: string) => r.copies.items.find((x) => x.rel === rel);
const notDone = (r: Created, rel: string, reason: string) => { const x = item(r, rel); assert.ok(x && x.state !== 'done' && x.reason === reason, rel + ': ' + JSON.stringify(x)); };
const removal = (w: World, worktreeId: string) => w.svc.removalPreview({ removalId: uid(), worktreeId }) as Promise<{ status: string; code?: string; paths?: string[]; removalId: string; digest: string; deletions: string[]; links: { rel: string; target: string }[] }>;
const withTree = async (gitignore: string, files: Record<string, string>, o: Parameters<typeof world>[0] = {}) => {
  const w = await world({ gitignore, ...o });
  for (const [rel, text] of Object.entries(files)) { mkdirSync(join(w.repo, rel, '..'), { recursive: true }); writeFileSync(join(w.repo, rel), text); }
  return w;
};

test('nothing selected by default: candidates are listed unchecked and nothing is copied without a measured selection', { skip }, async () => {
  const w = await withTree('secret.env\ncache/\n*.log\n', { 'cache/f1': 'f1\n', 'x.log': 'log\n' });
  const p = await w.preview() as { status: string; previewId: string; digest: string; selections: unknown[]; candidates: { complete: boolean; items: { rel: string; kind: string }[] } };
  assert.deepEqual(p.selections, []);
  assert.equal(p.candidates.complete, true);
  assert.deepEqual(p.candidates.items.map((x) => [x.rel, x.kind]).sort(), [['cache', 'dir'], ['secret.env', 'file'], ['x.log', 'file']]);
  const page = await w.svc.page({ previewId: p.previewId, list: 'candidates', cursor: 0 }) as { items: string[] };
  assert.deepEqual([...page.items].sort(), ['cache', 'secret.env', 'x.log']);
  const r = await w.svc.create({ commandId: uid(), previewId: p.previewId, digest: p.digest }) as Created;
  assert.equal(r.status, 'created');
  assert.deepEqual(readdirSync(WT(w)).sort(), ['.git', '.gitignore', 'a.txt']);
});

test('enumeration overflow: the candidate list is marked incomplete; fully measured selections may still proceed', { skip }, async () => {
  const w = await withTree('*.log\nsecret.env\n', { 'a.log': 'a\n', 'b.log': 'b\n' }, { limits: { candidates: 2 } });
  const p = await w.preview() as { candidates: { complete: boolean; items: { rel: string }[] } };
  assert.equal(p.candidates.complete, false, 'Candidate list incomplete (may be partial)');
  assert.ok(p.candidates.items.length <= 2);
  const { r } = await copyInto(w, [{ rel: p.candidates.items[0]!.rel, policy: 'copy' }]);
  assert.equal(r.status, 'created');
  assert.ok(existsSync(join(WT(w), p.candidates.items[0]!.rel)));
});

test('measurement never follows a symlink to a large target', { skip }, async () => {
  const w = await withTree('secret.env\nlink\ncache/\n', { 'cache/f1': 'f1\n' });
  writeFileSync(join(w.dir, 'big.bin'), '');
  truncateSync(join(w.dir, 'big.bin'), 64 << 20);
  mkdirSync(join(w.dir, 'bigdir'));
  for (let i = 0; i < 50; i++) writeFileSync(join(w.dir, 'bigdir', `f${i}`), 'x'.repeat(4096));
  symlinkSync(join(w.dir, 'big.bin'), join(w.repo, 'link'));
  symlinkSync(join(w.dir, 'bigdir'), join(w.repo, 'cache', 'out'));
  const m = await measure(w, [{ rel: 'link', policy: 'copy' }, { rel: 'cache', policy: 'copy' }]);
  const link = m.selections.find((s) => s.rel === 'link')!, cache = m.selections.find((s) => s.rel === 'cache')!;
  assert.deepEqual([link.entries, link.bytes < 4096], [1, true], JSON.stringify(link));
  assert.ok(cache.entries <= 3 && cache.bytes < 8192, JSON.stringify(cache));
  assert.equal(m.authorizes, true);
});

test('an over-cap or incomplete measurement cannot authorize creation; nothing is created', { skip }, async () => {
  const over = await withTree('secret.env\n', {}, { limits: { bytes: 10 } });
  const mo = await measure(over, [{ rel: 'secret.env', policy: 'copy' }]);
  assert.deepEqual([mo.selections[0]!.state, mo.authorizes], ['over-cap', false]);
  assert.equal((await over.svc.create({ commandId: uid(), previewId: mo.previewId, digest: mo.digest }) as Created).status, 'refused');
  assert.equal(existsSync(WT(over)), false);
  const inc = await withTree('cache/\n', Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`cache/f${i}`, 'x\n'])), { limits: { entries: 3 } });
  const mi = await measure(inc, [{ rel: 'cache', policy: 'copy' }]);
  assert.deepEqual([mi.selections[0]!.state, mi.authorizes], ['incomplete', false]);
  assert.equal((await inc.svc.create({ commandId: uid(), previewId: mi.previewId, digest: mi.digest }) as Created).status, 'refused');
  assert.equal(inc.g(inc.repo, 'branch', '--list', 'feature/x'), '');
});

test('M8: a walk deeper than the depth bound is incomplete (depth) and cannot authorize', { skip }, async () => {
  const w = await withTree('cache/\n', {});
  mkdirSync(join(w.repo, 'cache', ...Array.from({ length: DEPTH_MAX + 4 }, () => 'd')), { recursive: true });
  const m = await measure(w, [{ rel: 'cache', policy: 'copy' }]);
  assert.deepEqual([m.selections[0]!.state, m.selections[0]!.reason, m.authorizes], ['incomplete', 'depth', false]);
});

test('a source ancestor swapped to a symlink after measurement: changed, nothing from outside is copied', { skip }, async () => {
  let repo = '', dir = '';
  const w = await withTree('cache/\n', { 'cache/sub/f': 'inside\n' }, { seams: { beforeEntry: (rel: string) => {
    if (rel !== 'cache/sub/f') return;
    renameSync(join(repo, 'cache', 'sub'), join(dir, 'sub-moved'));
    symlinkSync(join(dir, 'outside'), join(repo, 'cache', 'sub'));
  } } });
  repo = w.repo; dir = w.dir;
  mkdirSync(join(w.dir, 'outside'));
  writeFileSync(join(w.dir, 'outside', 'f'), 'outside secret\n');
  const { r } = await copyInto(w, [{ rel: 'cache', policy: 'copy' }]);
  notDone(r, 'cache/sub/f', 'changed');
  assert.equal(r.copies.partial, true);
  for (const [p] of snapshot(WT(w)).bytes) assert.notEqual(readFileSync(p, 'utf8'), 'outside secret\n', p);
});

test('a source replaced after open: the copy holds the opened file or is changed', { skip }, async () => {
  let repo = '';
  const w = await world({ seams: { afterOpen: (rel: string) => { if (rel === 'secret.env') { writeFileSync(join(repo, 'swap.tmp'), 'replacement!!!\n'); renameSync(join(repo, 'swap.tmp'), join(repo, 'secret.env')); } } } });
  repo = w.repo;
  const { r } = await copyInto(w, [{ rel: 'secret.env', policy: 'copy' }]);
  const x = item(r, 'secret.env')!;
  if (x.state === 'done') assert.equal(readFileSync(join(WT(w), 'secret.env'), 'utf8'), 'ignored canary\n');
  else assert.equal(x.reason, 'changed');
});

test('file growth during the copy: the read stops at the measured size + 1; changed; may be partial', { skip }, async () => {
  let repo = '';
  const w = await world({ seams: { afterOpen: (rel: string) => { if (rel === 'secret.env') appendFileSync(join(repo, 'secret.env'), 'grown after measurement\n'); } } });
  repo = w.repo;
  const { r } = await copyInto(w, [{ rel: 'secret.env', policy: 'copy' }]);
  notDone(r, 'secret.env', 'changed');
  assert.equal(r.copies.partial, true);
});

test('M4: an exclusive destination: a pre-created file or symlink is never overwritten or followed, whichever policy', { skip }, async () => {
  for (const policy of ['copy', 'clone-or-copy'] as const) for (const kind of ['file', 'symlink'] as const) {
    let dest = '', target = '';
    const w = await world({ seams: { beforeEntry: (rel: string) => { if (rel !== 'secret.env') return; if (kind === 'file') writeFileSync(dest, 'pre-existing\n'); else symlinkSync(target, dest); } } });
    dest = join(WT(w), 'secret.env');
    target = join(w.dir, 'target');
    writeFileSync(target, 'target untouched\n');
    const { r } = await copyInto(w, [{ rel: 'secret.env', policy }]);
    notDone(r, 'secret.env', 'exists');
    assert.equal(readFileSync(target, 'utf8'), 'target untouched\n', policy + ' ' + kind);
    if (kind === 'file') assert.equal(readFileSync(dest, 'utf8'), 'pre-existing\n');
    else assert.equal(lstatSync(dest).isSymbolicLink(), true);
  }
});

test('a tracked symlink parent in the checkout: link-parent; nothing is written through it', { skip }, async () => {
  const w = await withTree('secret.env\nlib/cache/\n', {});
  w.commit({ 'lib/keep.txt': 'keep\n' });
  const outside = join(w.dir, 'outside');
  mkdirSync(outside);
  const side = join(w.dir, 'side');
  w.g(w.repo, 'worktree', 'add', '-q', '-b', 'other', side);
  rmSync(join(side, 'lib'), { recursive: true });
  symlinkSync(outside, join(side, 'lib'));
  w.g(side, 'add', '-A');
  w.g(side, 'commit', '-qm', 'lib is a symlink');
  w.g(w.repo, 'worktree', 'remove', side);
  mkdirSync(join(w.repo, 'lib', 'cache'));
  writeFileSync(join(w.repo, 'lib', 'cache', 'data.txt'), 'data\n');
  const m = await measure(w, [{ rel: 'lib/cache', policy: 'copy' }], { base: 'other' });
  if (m.status === 'refused') assert.equal(m.code, 'link-parent');
  else {
    const r = await w.svc.create({ commandId: uid(), previewId: m.previewId, digest: m.digest }) as Created;
    notDone(r, 'lib/cache', 'link-parent');
  }
  assert.deepEqual(readdirSync(outside), []);
});

test('hard and symbolic links: the hard link has the validated inode; the symbolic link the exact validated source path', { skip }, async () => {
  const w = await withTree('secret.env\n*.log\n', { 'x.log': 'log\n' });
  const { r } = await copyInto(w, [{ rel: 'secret.env', policy: 'hardlink' }, { rel: 'x.log', policy: 'symlink' }]);
  assert.equal(r.copies.partial, false, JSON.stringify(r.copies));
  const src = lstatSync(join(w.repo, 'secret.env')), dst = lstatSync(join(WT(w), 'secret.env'));
  assert.deepEqual([dst.ino, dst.dev, dst.nlink], [src.ino, src.dev, 2]);
  assert.equal(readlinkSync(join(WT(w), 'x.log')), realpathSync(join(w.repo, 'x.log')));
});

test('M5: nested symlinks are recreated only with relative targets inside the worktree; escaping, absolute or chained through a tracked symlink are skipped', { skip }, async () => {
  const w = await withTree('secret.env\ncache/\n', { 'cache/f1': 'f1\n' });
  const outside = join(w.dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(w.repo, 'sub'));
  w.g(w.repo, 'add', 'sub');
  w.g(w.repo, 'commit', '-qm', 'tracked symlink');
  for (const [name, target] of [['ok', 'f1'], ['up', '../a.txt'], ['esc', '../../outside'], ['abs', outside], ['chain', '../sub/x'], ['s', '..'], ['y', 's/..']]) symlinkSync(target!, join(w.repo, 'cache', name!));
  const { r } = await copyInto(w, [{ rel: 'cache', policy: 'copy' }]);
  assert.equal(readlinkSync(join(WT(w), 'cache', 'ok')), 'f1');
  assert.equal(readlinkSync(join(WT(w), 'cache', 'up')), '../a.txt');
  for (const n of ['esc', 'abs', 'chain']) { assert.throws(() => lstatSync(join(WT(w), 'cache', n)), n); notDone(r, `cache/${n}`, 'link-escapes'); }
  assert.equal(r.copies.partial, true);
  assert.deepEqual(readdirSync(outside), []);
  // security review M-1: y -> s/.. with s -> .. resolves to the worktree's parent; a '..' after a normal segment is never recreated
  assert.throws(() => lstatSync(join(WT(w), 'cache', 'y')), 'y');
  notDone(r, 'cache/y', 'link-escapes');
  const top = realpathSync.native(WT(w));
  for (const n of readdirSync(join(WT(w), 'cache'))) {
    const p = join(WT(w), 'cache', n);
    if (!lstatSync(p).isSymbolicLink()) continue;
    let real: string;
    try { real = realpathSync.native(p); } catch { continue; } // a dangling link resolves nowhere
    assert.ok(real === top || real.startsWith(top + '/'), `${n} resolves outside the worktree (kernel realpath)`);
  }
});

test('clone unavailable (ENOTSUP): the default copies and records the fallback; clone only skips clone-unavailable', { skip }, async () => {
  const enotsup = () => { throw Object.assign(new Error('clone not supported'), { code: 'ENOTSUP' }); };
  const def = await world({ seams: { cloneFile: enotsup, cloneProbe: () => true } }); // review L-5: the probe said the volume clones
  const { r } = await copyInto(def, [{ rel: 'secret.env', policy: 'clone-or-copy' }]);
  assert.deepEqual([item(r, 'secret.env')!.state, item(r, 'secret.env')!.fallback], ['done', 'copy']);
  assert.equal(readFileSync(join(WT(def), 'secret.env'), 'utf8'), 'ignored canary\n');
  const only = await world({ seams: { cloneFile: enotsup, cloneProbe: () => true } });
  const { r: r2 } = await copyInto(only, [{ rel: 'secret.env', policy: 'clone' }]);
  notDone(r2, 'secret.env', 'clone-unavailable');
  assert.equal(existsSync(join(WT(only), 'secret.env')), false);
});

test('the cap holds during the copy: a file grown past its measurement pushes the total over; the rest is skipped (cap)', { skip }, async () => {
  let repo = '';
  const w = await withTree('*.log\n', { 'a.log': 'aaaaaaaaa\n', 'b.log': 'bbbbbbbbb\n' }, { limits: { bytes: 20 }, seams: { afterOpen: (rel: string) => { if (rel === 'a.log') appendFileSync(join(repo, 'a.log'), 'more!'); } } });
  repo = w.repo;
  const { r } = await copyInto(w, [{ rel: 'a.log', policy: 'copy' }, { rel: 'b.log', policy: 'copy' }]);
  notDone(r, 'b.log', 'cap');
  assert.equal(r.copies.partial, true);
});

test('a crash during the copy: restart turns intended rows uncertain, an absent destination re-checks to skipped (L5); uncertain entries refuse removal', { skip }, async () => {
  const w = await withTree('cache/\n', { 'cache/f1': 'f1\n', 'cache/f2': 'f2\n' }, { seams: { beforeEntry: (rel: string) => { if (rel === 'cache/f2') throw new Error('crash during copy'); } } });
  const m = await measure(w, [{ rel: 'cache', policy: 'copy' }]);
  await assert.rejects(w.svc.create({ commandId: uid(), previewId: m.previewId, digest: m.digest }));
  const restarted = w.make({ seams: {} });
  await restarted.reconcile();
  const wid = w.store.open()[0]!.id;
  const rows = Object.fromEntries(w.store.copies(wid).map((c) => [c.rel, c.state]));
  assert.equal(rows['cache/f1'], 'uncertain', JSON.stringify(rows));
  assert.equal(rows['cache/f2'], 'skipped', 'the destination is absent');
  const rp = await removal(w, wid) as { status: string; code?: string; paths?: string[] };
  assert.equal(rp.code, 'uncertain');
  assert.ok(rp.paths?.includes('cache/f1'), JSON.stringify(rp));
});

test('M2: entries added after measurement (a nested file and a nested symlink) are never copied; the result may be partial', { skip }, async () => {
  const w = await withTree('cache/\n', { 'cache/f1': 'f1\n' });
  const m = await measure(w, [{ rel: 'cache', policy: 'copy' }]);
  mkdirSync(join(w.repo, 'cache', 'deep'));
  writeFileSync(join(w.repo, 'cache', 'deep', 'new.txt'), 'unmeasured\n');
  symlinkSync('f1', join(w.repo, 'cache', 'newlink'));
  const r = await w.svc.create({ commandId: uid(), previewId: m.previewId, digest: m.digest }) as Created;
  assert.equal(existsSync(join(WT(w), 'cache', 'deep', 'new.txt')), false);
  assert.throws(() => lstatSync(join(WT(w), 'cache', 'newlink')));
  assert.equal(r.copies.partial, true);
});

test('M4: created files lose group/other write and setuid/setgid/sticky, whichever path ran (clone or copy)', { skip }, async () => {
  for (const policy of ['copy', 'clone-or-copy'] as const) {
    const w = await withTree('*.sh\nsecret.env\n', { 'tool.sh': '#!/bin/sh\n' });
    chmodSync(join(w.repo, 'tool.sh'), 0o6777);
    const { r } = await copyInto(w, [{ rel: 'tool.sh', policy }]);
    assert.equal(item(r, 'tool.sh')!.state, 'done', policy);
    assert.equal(statSync(join(WT(w), 'tool.sh')).mode & 0o7777, 0o755, policy);
  }
});

test('removal refuses an edited copy, a same-size edit with the mtime restored (H2), a foreign ignored file, and a hard link whose source was deleted (H2)', { skip }, async () => {
  const edited = await world();
  const e = (await copyInto(edited, [{ rel: 'secret.env', policy: 'copy' }])).r;
  writeFileSync(join(WT(edited), 'secret.env'), 'edited in the worktree\n');
  assert.deepEqual(await removal(edited, e.worktreeId).then((x) => [x.code, x.paths]), ['changed', ['secret.env']]);

  const restored = await world();
  const t = (await copyInto(restored, [{ rel: 'secret.env', policy: 'copy' }])).r;
  const f = join(WT(restored), 'secret.env');
  const st = statSync(f);
  writeFileSync(f, 'IGNORED CANARY\n');
  utimesSync(f, st.atime, st.mtime);
  assert.equal(statSync(f).size, st.size);
  assert.deepEqual(await removal(restored, t.worktreeId).then((x) => [x.code, x.paths]), ['changed', ['secret.env']], 'ctime gives the edit away');

  const foreign = await withTree('secret.env\n*.log\n', {});
  const fr = (await copyInto(foreign, [{ rel: 'secret.env', policy: 'copy' }])).r;
  writeFileSync(join(WT(foreign), 'build.log'), 'build output\n');
  assert.deepEqual(await removal(foreign, fr.worktreeId).then((x) => [x.code, x.paths]), ['foreign', ['build.log']]);

  const linked = await world();
  const l = (await copyInto(linked, [{ rel: 'secret.env', policy: 'hardlink' }])).r;
  rmSync(join(linked.repo, 'secret.env'));
  assert.deepEqual(await removal(linked, l.worktreeId).then((x) => [x.code, x.paths]), ['only-copy', ['secret.env']]);
  assert.ok(existsSync(join(WT(linked), 'secret.env')));
});

test('removal: unchanged copies count clean, one git reports untracked included (L4); links go, their targets and the branch stay; copy rows pruned (L6)', { skip }, async () => {
  const w = await withTree('secret.env\n*.log\n', { 'x.log': 'log\n', 'h.log': 'h\n' });
  appendFileSync(join(w.repo, '.gitignore'), 'local.env\n');
  writeFileSync(join(w.repo, 'local.env'), 'ignored here, untracked at the base\n');
  const { r } = await copyInto(w, [{ rel: 'secret.env', policy: 'copy' }, { rel: 'x.log', policy: 'symlink' }, { rel: 'h.log', policy: 'hardlink' }, { rel: 'local.env', policy: 'copy' }]);
  assert.equal(r.copies.partial, false, JSON.stringify(r.copies));
  const rp = await removal(w, r.worktreeId);
  assert.equal(rp.status, 'ok', JSON.stringify(rp));
  for (const rel of ['secret.env', 'h.log', 'local.env']) assert.ok(rp.deletions.includes(rel), rel);
  assert.deepEqual(rp.links, [{ rel: 'x.log', target: realpathSync(join(w.repo, 'x.log')) }]);
  assert.deepEqual(await w.svc.remove({ commandId: uid(), removalId: rp.removalId, digest: rp.digest }), { status: 'removed' });
  assert.equal(existsSync(WT(w)), false);
  assert.deepEqual(['secret.env', 'x.log', 'h.log', 'local.env'].map((f) => readFileSync(join(w.repo, f), 'utf8')), ['ignored canary\n', 'log\n', 'h\n', 'ignored here, untracked at the base\n']);
  assert.equal(w.g(w.repo, 'rev-parse', 'feature/x'), w.base);
  assert.deepEqual(w.store.copies(r.worktreeId), [], 'L6: pruned once the worktree is removed');
});

test('M9 privacy canary: after create, copy and remove with distinctive names, logs and reason columns hold codes only', { skip }, async () => {
  const w = await withTree('*.env\n', { 'zq-canary-file.env': 'zq canary content\n' }, { seams: { cloneProbe: () => true } }); // review L-5: clone offered, then a code reason
  const over = { branch: 'zq-canary-branch', folder: 'zq-canary-folder' };
  const { r } = await copyInto(w, [{ rel: 'zq-canary-file.env', policy: 'copy' }, { rel: 'secret.env', policy: 'clone' }], over);
  assert.equal(r.status, 'created', JSON.stringify(r));
  const reasons = w.db.prepare('SELECT reason FROM launch_worktrees UNION ALL SELECT reason FROM launch_worktree_copies').all() as { reason: string | null }[];
  for (const { reason } of reasons) assert.ok(reason === null || /^[a-z][a-z-]{0,63}$/.test(reason), String(reason));
  const rp = await removal(w, r.worktreeId);
  assert.equal(rp.status, 'ok', JSON.stringify(rp));
  await w.svc.remove({ commandId: uid(), removalId: rp.removalId, digest: rp.digest });
  const text = w.logs.join('\n');
  assert.ok(w.logs.length > 0, 'outcomes are logged');
  for (const canary of ['zq-canary', 'zq canary', w.dir]) assert.ok(!text.includes(canary), canary);
  for (const l of w.logs) assert.match((JSON.parse(l) as { event: string }).event, /^worktree_[a-z_]+$/);
});

test('review L-3: a large file copy gives the event loop turns while the file is copied, not only between entries', { skip }, async () => {
  let ticks = 0, stop = false, atOpen = -1, atNext = -1;
  const tick = () => { ticks++; if (!stop) setImmediate(tick); };
  const w = await withTree('*.bin\n*.log\n', { 'small.log': 's\n' }, { seams: {
    afterOpen: (rel: string) => { if (rel === 'big.bin') atOpen = ticks; },
    beforeEntry: (rel: string) => { if (rel === 'small.log') atNext = ticks; },
  } });
  writeFileSync(join(w.repo, 'big.bin'), Buffer.alloc(32 << 20, 1));
  const m = await measure(w, [{ rel: 'big.bin', policy: 'copy' }, { rel: 'small.log', policy: 'copy' }]);
  assert.equal(m.authorizes, true, JSON.stringify(m));
  setImmediate(tick);
  const r = await w.svc.create({ commandId: uid(), previewId: m.previewId, digest: m.digest }) as Created;
  stop = true;
  assert.equal(item(r, 'big.bin')?.state, 'done', JSON.stringify(r.copies));
  assert.ok(atOpen >= 0 && atNext - atOpen >= 4, `event loop turns while copying 32 MiB: ${atNext - atOpen}`);
});

test('review L-5: with the clone probe failing, Clone only is unavailable and the default says it will copy', { skip }, async () => {
  const w = await world({ seams: { cloneProbe: () => false } });
  const only = await measure(w, [{ rel: 'secret.env', policy: 'clone' }]);
  assert.deepEqual([only.selections[0]!.state, only.authorizes], ['unavailable', false], JSON.stringify(only));
  const def = await measure(w, [{ rel: 'secret.env', policy: 'clone-or-copy' }]);
  assert.deepEqual([def.selections[0]!.state, def.selections[0]!.fallback, def.authorizes], ['measured', 'copy', true], JSON.stringify(def));
});

test('review L-7: a selection nested inside an ignored candidate folder is refused at measure (parent), never a failed copy', { skip }, async () => {
  const w = await withTree('build/\n', { 'build/cache/f': 'x\n' });
  const m = await measure(w, [{ rel: 'build/cache', policy: 'copy' }]);
  assert.deepEqual([m.status, m.code], ['refused', 'parent'], JSON.stringify(m));
});

test('review L-1: an untracked file the owner adds after the final removal check is never deleted by git; removal is refused', { skip }, async () => {
  const w = await withTree('secret.env\n', {});
  appendFileSync(join(w.repo, '.gitignore'), 'local.env\n');
  writeFileSync(join(w.repo, 'local.env'), 'ignored here, untracked at the base\n');
  const { r } = await copyInto(w, [{ rel: 'local.env', policy: 'copy' }]);
  assert.equal(r.copies.partial, false, JSON.stringify(r.copies));
  const notes = join(WT(w), 'notes.txt');
  // the owner's file arrives after Xaibo's recomputed status and its removal commit, just before git runs
  const svc = w.make({ store: { ...w.store, ownerRemove: (c: Parameters<World['store']['ownerRemove']>[0]) => { const x = w.store.ownerRemove(c); writeFileSync(notes, 'owner work\n'); return x; } } });
  const rp = await svc.removalPreview({ removalId: uid(), worktreeId: r.worktreeId }) as { status: string; removalId: string; digest: string };
  assert.equal(rp.status, 'ok', JSON.stringify(rp));
  const out = await svc.remove({ commandId: uid(), removalId: rp.removalId, digest: rp.digest }) as { status: string };
  assert.notEqual(out.status, 'removed');
  assert.equal(readFileSync(notes, 'utf8'), 'owner work\n');
  assert.notEqual(w.store.get(r.worktreeId)!.state, 'removed');
});

// ---- v1-A gate round 1, GA-3 (.handoff/gateA-r1-triage.md) ----

test('GA-3 i1: a made destination sub-directory swapped to an outside symlink before its child: nothing is written outside; the child is not done', { skip }, async () => {
  let wt = '', dir = '';
  const w = await withTree('cache/\n', { 'cache/sub/f': 'inside\n' }, { seams: { beforeEntry: (rel: string) => {
    if (rel !== 'cache/sub/f') return;
    renameSync(join(wt, 'cache', 'sub'), join(dir, 'made-moved'));
    symlinkSync(join(dir, 'outside'), join(wt, 'cache', 'sub'));
  } } });
  wt = WT(w); dir = w.dir;
  mkdirSync(join(w.dir, 'outside'));
  const { r } = await copyInto(w, [{ rel: 'cache', policy: 'copy' }]);
  assert.deepEqual(readdirSync(join(w.dir, 'outside')), [], 'written through the swapped directory');
  assert.notEqual(item(r, 'cache/sub/f')?.state, 'done', JSON.stringify(r.copies));
  assert.equal(r.copies.partial, true);
});

test('GA-3 e1: a symbolic-link selection whose source is itself a symlink is refused at measure (source-link)', { skip }, async () => {
  const w = await withTree('link\n', {});
  mkdirSync(join(w.dir, 'outside'));
  symlinkSync(join(w.dir, 'outside'), join(w.repo, 'link'));
  const m = await measure(w, [{ rel: 'link', policy: 'symlink' }]);
  assert.deepEqual([m.selections[0]!.state, m.selections[0]!.reason, m.authorizes], ['refused', 'source-link', false], JSON.stringify(m));
});

test('GA-3 e3: a short write is written out in full or the entry is not done; never a done copy with fewer bytes', { skip }, async () => {
  let calls = 0;
  // the short-write seam: each write call writes at most 3 bytes and reports how many it wrote
  const write = async (out: { write(b: Buffer, o: number, l: number): Promise<{ bytesWritten: number }> }, buf: Buffer, off: number, len: number) => { calls++; return out.write(buf, off, Math.min(len, 3)); };
  const w = await world({ seams: { write } as never });
  const { r } = await copyInto(w, [{ rel: 'secret.env', policy: 'copy' }]);
  assert.ok(calls > 0, 'the copy writes through the short-write seam');
  const x = item(r, 'secret.env')!;
  if (x.state === 'done') assert.equal(readFileSync(join(WT(w), 'secret.env'), 'utf8'), 'ignored canary\n');
  else assert.equal(existsSync(join(WT(w), 'secret.env')), false, JSON.stringify(x));
});

// ---- v1-A gate round 2, GA-6 e2 (.handoff/gateA-r2-triage.md): both walks stream with entry and deadline bounds ----

test('GA-6 e2: the post-copy scan of a directory that grew after measurement is bounded (no whole listing); the result is partial', async () => {
  const dir = realpathSync(tempDir('xwc-scan-')), src = join(dir, 'src'), wt = join(dir, 'wt');
  mkdirSync(join(src, 'cache'), { recursive: true });
  mkdirSync(wt);
  writeFileSync(join(src, 'cache', 'f0'), 'x');
  const sels: Sel[] = [{ rel: 'cache', policy: 'copy' }], cap = { bytes: 1 << 20, entries: 20 };
  const m = await measureSel(src, sels, { sameDevice: true, deadline: Date.now() + 10_000, cap });
  assert.equal(m.authorizes, true, JSON.stringify(m.selections));
  for (let i = 1; i <= 300; i++) writeFileSync(join(src, 'cache', `g${i}`), 'y'); // grew after measurement
  const r = await copyEntries({ top: src, wt, sels, entries: m.entries, ancestors: m.ancestors, clone: false, cap, seams: {}, intend: () => true, settle: () => true });
  const unmeasured = r.items.filter((x) => x.reason === 'unmeasured');
  assert.equal(r.partial, true);
  assert.ok(unmeasured.length > 0 && unmeasured.length <= cap.entries + 1, `${unmeasured.length} unmeasured items listed for a cap of ${cap.entries} entries`);
  assert.deepEqual(readdirSync(join(wt, 'cache')), ['f0'], 'only measured entries are made');
});

test('GA-6 minor 2: the post-copy scan hitting its deadline never re-lists the copied directory (no duplicate rel, no skipped item for it); still partial', async () => {
  const dir = realpathSync(tempDir('xwc-scantime-')), src = join(dir, 'src'), wt = join(dir, 'wt');
  mkdirSync(join(src, 'cache'), { recursive: true });
  mkdirSync(wt);
  writeFileSync(join(src, 'cache', 'f0'), 'x');
  const sels: Sel[] = [{ rel: 'cache', policy: 'copy' }], cap = { bytes: 1 << 20, entries: 20 };
  const m = await measureSel(src, sels, { sameDevice: true, deadline: Date.now() + 10_000, cap });
  assert.equal(m.authorizes, true, JSON.stringify(m.selections));
  writeFileSync(join(src, 'cache', 'g1'), 'y'); // grew after measurement
  const realOpendir = fsp.opendir, realNow = Date.now, t0 = realNow();
  let late = false;
  // copyInto opens a directory only in its post-copy scan: the scan deadline passes as soon as it opens one
  fsp.opendir = (async (...a: Parameters<typeof realOpendir>) => { const d = await realOpendir(...a); late = true; return d; }) as typeof realOpendir;
  syncBuiltinESMExports();
  Date.now = () => (late ? t0 + 60_000 : t0);
  let r: Awaited<ReturnType<typeof copyEntries>>;
  try { r = await copyEntries({ top: src, wt, sels, entries: m.entries, ancestors: m.ancestors, clone: false, cap, seams: {}, intend: () => true, settle: () => true }); }
  finally { Date.now = realNow; fsp.opendir = realOpendir; syncBuiltinESMExports(); }
  assert.ok(late, 'the scan opened the grown directory');
  const rels = r.items.map((x) => x.rel);
  assert.deepEqual(rels.filter((x, i) => rels.indexOf(x) !== i), [], `duplicate rels: ${JSON.stringify(r.items)}`);
  assert.deepEqual(r.items.filter((x) => x.rel === 'cache' && x.state === 'skipped'), [], 'the copied directory is never listed as skipped');
  assert.equal(r.items.find((x) => x.rel === 'cache')?.state, 'done');
  assert.equal(r.partial, true, 'a scan cut short by its deadline still leaves the result partial');
});

// XAIBO-PROD-718 L1 (design .handoff/v1a-cl-a-design.md, security review fix 6): a scan stopped by its time bound, or a source folder
// it cannot read (or that was swapped), says so with one item for the folder (a trailing '/' keeps the rel unique); still partial
async function scanWorld(prefix: string) {
  const dir = realpathSync(tempDir(prefix)), src = join(dir, 'src'), wt = join(dir, 'wt');
  mkdirSync(join(src, 'cache'), { recursive: true });
  mkdirSync(wt);
  writeFileSync(join(src, 'cache', 'f0'), 'x');
  const sels: Sel[] = [{ rel: 'cache', policy: 'copy' }], cap = { bytes: 1 << 20, entries: 20 };
  const m = await measureSel(src, sels, { sameDevice: true, deadline: Date.now() + 10_000, cap });
  assert.equal(m.authorizes, true, JSON.stringify(m.selections));
  const run = (settle: () => boolean = () => true) => copyEntries({ top: src, wt, sels, entries: m.entries, ancestors: m.ancestors, clone: false, cap, seams: {}, intend: () => true, settle });
  return { src, run };
}

test('L1: the post-copy scan hitting its time bound leaves a skipped item for the folder (reason time, rel ending in /); partial', async () => {
  const { src, run } = await scanWorld('xwc-scancut-');
  writeFileSync(join(src, 'cache', 'g1'), 'y'); // grew after measurement
  const realOpendir = fsp.opendir, realNow = Date.now, t0 = realNow();
  let late = false;
  // as GA-6 minor 2: copyInto opens a directory only in its post-copy scan; the scan deadline passes as soon as it opens one
  fsp.opendir = (async (...a: Parameters<typeof realOpendir>) => { const d = await realOpendir(...a); late = true; return d; }) as typeof realOpendir;
  syncBuiltinESMExports();
  Date.now = () => (late ? t0 + 60_000 : t0);
  let r: Awaited<ReturnType<typeof copyEntries>>;
  try { r = await run(); } finally { Date.now = realNow; fsp.opendir = realOpendir; syncBuiltinESMExports(); }
  assert.ok(late, 'the scan opened the grown directory');
  assert.deepEqual(r.items.filter((x) => x.reason === 'time'), [{ rel: 'cache/', state: 'skipped', reason: 'time' }], JSON.stringify(r.items));
  assert.equal(r.partial, true);
});

test('L1: a source folder the scan cannot read, or one swapped after the copy, leaves a skipped unreadable item; partial', async () => {
  { // unreadable: opendir fails (the scan is copyInto's only opendir)
    const { run } = await scanWorld('xwc-scanunread-');
    const realOpendir = fsp.opendir;
    fsp.opendir = (async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); }) as unknown as typeof realOpendir;
    syncBuiltinESMExports();
    let r: Awaited<ReturnType<typeof copyEntries>>;
    try { r = await run(); } finally { fsp.opendir = realOpendir; syncBuiltinESMExports(); }
    assert.equal(r.items.find((x) => x.rel === 'cache')?.state, 'done');
    assert.deepEqual(r.items.filter((x) => x.rel === 'cache/'), [{ rel: 'cache/', state: 'skipped', reason: 'unreadable' }], JSON.stringify(r.items));
    assert.equal(r.partial, true, 'unreadable');
  }
  { // swapped: another directory now stands at the source path (never listed)
    const { src, run } = await scanWorld('xwc-scanswap-');
    let swapped = false;
    const r = await run(() => { if (!swapped) { swapped = true; renameSync(join(src, 'cache'), join(src, 'cache-old')); mkdirSync(join(src, 'cache')); writeFileSync(join(src, 'cache', 'other'), 'z'); } return true; });
    assert.ok(swapped);
    assert.deepEqual(r.items.filter((x) => x.rel.startsWith('cache/') && x.state !== 'done'), [{ rel: 'cache/', state: 'skipped', reason: 'unreadable' }], JSON.stringify(r.items));
    assert.equal(r.partial, true, 'swapped');
  }
});

test('GA-6 e2: the measurement walk checks its deadline while reading a directory, not only between entries', async () => {
  const top = realpathSync(tempDir('xwc-deadline-'));
  mkdirSync(join(top, 'big'));
  for (let i = 0; i < 3000; i++) writeFileSync(join(top, 'big', `n${i}`), '');
  const realOpendir = fsp.opendir, realNow = Date.now, t0 = realNow();
  let late = false, read = 0;
  // the deadline passes as soon as the directory is opened; count the names the walk then still reads
  fsp.opendir = (async (...a: Parameters<typeof realOpendir>) => {
    const d = await realOpendir(...a);
    late = true;
    return { async *[Symbol.asyncIterator]() { for await (const x of d) { read++; yield x; } } };
  }) as unknown as typeof realOpendir;
  syncBuiltinESMExports();
  Date.now = () => (late ? t0 + 60_000 : t0);
  let m: Awaited<ReturnType<typeof measureSel>>;
  try { m = await measureSel(top, [{ rel: 'big', policy: 'copy' }], { sameDevice: true, deadline: t0 + 10_000, cap: { bytes: 1 << 30, entries: 50_000 } }); }
  finally { Date.now = realNow; fsp.opendir = realOpendir; syncBuiltinESMExports(); }
  assert.deepEqual([m.selections[0]!.state, m.selections[0]!.reason], ['incomplete', 'time']);
  assert.equal(m.authorizes, false);
  assert.ok(read < 1500, `${read} of 3000 names read after the deadline passed`);
});
