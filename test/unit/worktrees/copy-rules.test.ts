// XAIBO-PROD-703 (V1A-T10; design .handoff/v1a-t09-t10-design.md Part B and its review fixes): the pure rules of the ignored-file
// copy. A selection is repo-relative: no absolute path, traversal, empty or control components, .git (folded), overlap with another
// selection, tracked collision or case/Unicode alias (NFC and NFD). Clone and hard link need the same volume; the default says it
// will copy instead; link warnings are explicit. A recreated nested symlink stays inside the worktree lexically. The cap is
// 2 GiB / 50,000 entries, walks stop at depth 256 (M8). Every created file loses group/other write and setuid/setgid/sticky (M4).
// Removal accepts a copy only when it is unchanged, ctime included, and a hard link only while its source still holds the data (H2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAP, DEPTH_MAX, copyInto, copyVerdict, linkTargetInside, measure, overCap, policies, safeMode, selectionProblem } from '../../../src/service/worktrees/copy.ts';
import { lstatSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { opendir as opendirNamed } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import { join } from 'node:path';
import { tempDir } from '../../helpers/tmp.ts';

const TRACKED = ['a.txt', '.gitignore', 'src/index.ts', 'Docs/Readme.md', 'caf\u{e9}/x.txt'];

test('selection validation: traversal, absolute, empty or control components and .git (folded) are invalid', () => {
  assert.equal(selectionProblem('secret.env', { tracked: TRACKED, others: [] }), null);
  assert.equal(selectionProblem('cache/build', { tracked: TRACKED, others: [] }), null);
  for (const rel of ['/etc/hosts', '../x', 'a/../b', 'a/./b', '', 'a//b', 'a/', '.', 'a\x00b', 'a\nb'])
    assert.equal(selectionProblem(rel, { tracked: TRACKED, others: [] }), 'invalid', JSON.stringify(rel));
  for (const rel of ['.git', '.GIT/config', 'sub/.git', 'sub/.Git/hooks/x']) assert.equal(selectionProblem(rel, { tracked: TRACKED, others: [] }), 'git-dir', rel);
});

test('selection validation: overlap with another selection (ancestor or descendant), tracked collision, case and Unicode aliases (NFD included)', () => {
  assert.equal(selectionProblem('cache/a', { tracked: TRACKED, others: ['cache'] }), 'overlap');
  assert.equal(selectionProblem('cache', { tracked: TRACKED, others: ['cache/a'] }), 'overlap');
  assert.equal(selectionProblem('cache2', { tracked: TRACKED, others: ['cache'] }), null, 'a shared prefix is not an ancestor');
  assert.equal(selectionProblem('a.txt', { tracked: TRACKED, others: [] }), 'tracked');
  assert.equal(selectionProblem('src/index.ts', { tracked: TRACKED, others: [] }), 'tracked');
  assert.equal(selectionProblem('A.TXT', { tracked: TRACKED, others: [] }), 'alias');
  assert.equal(selectionProblem('docs/readme.md', { tracked: TRACKED, others: [] }), 'alias');
  assert.equal(selectionProblem('cafe\u{301}/x.txt', { tracked: TRACKED, others: [] }), 'alias', 'NFD alias of a tracked NFC path');
  assert.equal(selectionProblem('Secret.env', { tracked: TRACKED, others: ['secret.env'] }), 'alias', 'alias of another selection');
});

test('policy availability by device: clone and hard link need the same volume; the default then copies; link warnings are explicit', () => {
  const same = policies({ sameDevice: true });
  for (const p of ['clone-or-copy', 'clone', 'copy', 'hardlink', 'symlink'] as const) assert.equal(same[p].available, true, p);
  assert.equal(same.hardlink.note, 'Shared contents: edits affect the source');
  assert.equal(same.symlink.note, 'Depends on the source path');
  const other = policies({ sameDevice: false });
  assert.equal(other.clone.available, false);
  assert.equal(other.hardlink.available, false);
  assert.ok(other.clone.note && other.hardlink.note, 'unavailable with a reason');
  assert.deepEqual([other['clone-or-copy'].available, other['clone-or-copy'].note], [true, 'will copy']);
  assert.deepEqual([other.copy.available, other.symlink.available], [true, true]);
});

test('symlink text containment: only relative targets that stay inside the worktree after lexical normalisation (M5 first half)', () => {
  assert.equal(linkTargetInside('cache/ok', 'f1'), true);
  assert.equal(linkTargetInside('cache/ok', '../a.txt'), true);
  assert.equal(linkTargetInside('cache/deep/ok', '../../src/index.ts'), true);
  for (const [rel, target] of [['cache/esc', '../../outside'], ['top', '../x'], ['cache/abs', '/etc/hosts'], ['cache/e', ''], ['cache/n', 'a\x00b'], ['cache/d', 'x/../../../y']] as const)
    assert.equal(linkTargetInside(rel, target), false, JSON.stringify([rel, target]));
});

test('cap arithmetic: 2 GiB and 50,000 entries, inclusive; depth bound 256', () => {
  assert.deepEqual(CAP, { bytes: 2 * 1024 ** 3, entries: 50_000 });
  assert.equal(DEPTH_MAX, 256);
  assert.equal(overCap({ bytes: CAP.bytes, entries: CAP.entries }), false);
  assert.equal(overCap({ bytes: CAP.bytes + 1, entries: 1 }), true);
  assert.equal(overCap({ bytes: 0, entries: CAP.entries + 1 }), true);
  assert.equal(overCap({ bytes: 11, entries: 1 }, { bytes: 10, entries: 5 }), true, 'a test cap');
});

test('M4: created files keep their permission bits minus group/other write and setuid, setgid and sticky', () => {
  assert.equal(safeMode(0o100644), 0o644);
  assert.equal(safeMode(0o100777), 0o755);
  assert.equal(safeMode(0o104777), 0o755);
  assert.equal(safeMode(0o102775), 0o755);
  assert.equal(safeMode(0o41777), 0o755);
  assert.equal(safeMode(0o100600), 0o600);
});

const ROW = { policy: 'copy' as const, dstIno: 10n, dstSize: 15n, dstMtimeNs: 1_000n, dstCtimeNs: 2_000n, srcDev: 1n, srcIno: 20n };
const DST = { ino: 10n, size: 15n, mtimeNs: 1_000n, ctimeNs: 2_000n, nlink: 1n };

test('H2: a copy counts unchanged only when ino, size, mtime and ctime all match (a restored mtime is still a change)', () => {
  assert.equal(copyVerdict(ROW, DST, { dev: 1n, ino: 20n }), 'unchanged');
  assert.equal(copyVerdict(ROW, { ...DST, ctimeNs: 3_000n }, { dev: 1n, ino: 20n }), 'changed', 'same size, mtime restored, ctime moved');
  assert.equal(copyVerdict(ROW, { ...DST, size: 16n }, { dev: 1n, ino: 20n }), 'changed');
  assert.equal(copyVerdict(ROW, { ...DST, ino: 11n }, { dev: 1n, ino: 20n }), 'changed');
  assert.equal(copyVerdict(ROW, DST, null), 'unchanged', 'a copy does not depend on its source');
});

test('H2: a hard link is accepted only while nlink >= 2 and the source path still has the same dev and inode; else it is the only copy', () => {
  const row = { ...ROW, policy: 'hardlink' as const, dstIno: 20n };
  const dst = { ...DST, ino: 20n, nlink: 2n };
  assert.equal(copyVerdict(row, dst, { dev: 1n, ino: 20n }), 'unchanged');
  assert.equal(copyVerdict(row, { ...dst, nlink: 1n }, { dev: 1n, ino: 20n }), 'only-copy', 'source deleted');
  assert.equal(copyVerdict(row, dst, null), 'only-copy', 'source path gone');
  assert.equal(copyVerdict(row, dst, { dev: 1n, ino: 21n }), 'only-copy', 'source path replaced (renamed away)');
  assert.equal(copyVerdict(row, dst, { dev: 2n, ino: 20n }), 'only-copy');
});

test('review M-1: a link target is only a leading run of .. then plain names; no . or empty segment, no .. after a name', () => {
  for (const [rel, target] of [['cache/y', 's/..'], ['cache/a', 'x/../f1'], ['cache/a', './f1'], ['cache/a', 'x/./f1'], ['cache/a', 'x//f1'], ['cache/a', 'f1/'], ['cache/a', '../x/..']] as const)
    assert.equal(linkTargetInside(rel, target), false, JSON.stringify([rel, target]));
  for (const [rel, target] of [['cache/s', '..'], ['cache/ok', 'f1'], ['cache/ok', '../a.txt'], ['cache/deep/ok', '../../src/index.ts']] as const)
    assert.equal(linkTargetInside(rel, target), true, JSON.stringify([rel, target]));
});

test('review L-5: clone is unavailable until a probe on the destination volume succeeded; the default then says it will copy', () => {
  const p = policies({ sameDevice: true, cloneOk: false } as Parameters<typeof policies>[0]);
  assert.equal(p.clone.available, false);
  assert.ok(p.clone.note);
  assert.deepEqual([p['clone-or-copy'].available, p['clone-or-copy'].note], [true, 'will copy']);
  assert.equal(p.hardlink.available, true, 'hard links need only the same volume');
});

// ---- v1-A gate round 1, GA-3 (.handoff/gateA-r1-triage.md) ----

test('GA-3 e1: copyInto never makes a symbolic-link selection whose source is itself a symlink (dst -> src link -> outside)', async () => {
  const root = realpathSync(tempDir('xcopy-e1-'));
  const top = join(root, 'repo'), wt = join(root, 'wt'), outside = join(root, 'outside');
  for (const d of [top, wt, outside]) mkdirSync(d);
  symlinkSync(outside, join(top, 'link'));
  const st = lstatSync(join(top, 'link'), { bigint: true });
  const entries = [{ rel: 'link', kind: 'link' as const, dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, mode: Number(st.mode), sel: 0 }];
  const r = await copyInto({ top, wt, sels: [{ rel: 'link', policy: 'symlink' }], entries, ancestors: new Map(), clone: false, cap: CAP, seams: {}, intend: () => true, settle: () => true });
  assert.notEqual(r.items[0]?.state, 'done', JSON.stringify(r.items));
  assert.throws(() => lstatSync(join(wt, 'link')), 'no link to a source link was made');
});

test('GA-3 e2: measurement reads a directory only up to the visit bound, never the whole listing first (incomplete, entries)', async () => {
  const top = realpathSync(tempDir('xcopy-e2-'));
  mkdirSync(join(top, 'cache'));
  for (let i = 0; i < 300; i++) writeFileSync(join(top, 'cache', `f${i}`), '');
  // review round 1 #6: names each opened directory yields to measure (it iterates opendir; readdir would list everything)
  const read: number[] = [];
  const real = fsp.opendir;
  mock.method(fsp, 'opendir', async (...a: Parameters<typeof real>) => {
    const dir = await real(...a), i = read.push(0) - 1;
    return { async *[Symbol.asyncIterator]() { for await (const x of dir) { read[i]!++; yield x; } } };
  });
  syncBuiltinESMExports();
  let m: Awaited<ReturnType<typeof measure>>;
  try {
    assert.notEqual(opendirNamed, real, 'the spy reaches named imports of node:fs/promises');
    m = await measure(top, [{ rel: 'cache', policy: 'copy' }], { sameDevice: true, visits: 10, deadline: Date.now() + 10_000, cap: CAP });
  } finally { mock.restoreAll(); syncBuiltinESMExports(); }
  assert.deepEqual([m.selections[0]!.state, m.selections[0]!.reason], ['incomplete', 'entries']);
  // one visit (cache itself) leaves room for 9 names; room + 1 = 10 are read so the overflow trips the bound
  assert.deepEqual(read, [10], `names read per opened directory: ${read.join(', ')}`);
});
