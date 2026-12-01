// XAIBO-PROD-639 (V1M-T09; design .handoff/v1m-t09-design.md and its security review): complete content snapshots. One pass per
// file (lstat, open without following links, fstat with the same identity, hash and copy the same bytes); everything except the top
// .git is frozen, ignored files included; links, special files, nested repositories, hard links, foreign owners, aliases and
// non-NFC names are refused; the digest comes from the copy; changes against the base compare (mode, git object id). Synthetic only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, linkSync, mkdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { changes, freeze, gitBlobId, rehash } from '../../src/service/missions/snapshot.ts';
import { tempDir } from '../helpers/tmp.ts';

const me = process.getuid!();
const mk = () => realpathSync(tempDir('snp-')); // removed by the test temp root
function tree() {
  const wt = mk();
  mkdirSync(path.join(wt, 'src'));
  writeFileSync(path.join(wt, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(wt, 'run.sh'), '#!/bin/sh\n'); chmodSync(path.join(wt, 'run.sh'), 0o755);
  writeFileSync(path.join(wt, '.gitignore'), 'secret.txt\n');
  writeFileSync(path.join(wt, 'secret.txt'), 'ignored but frozen\n');
  writeFileSync(path.join(wt, '.git'), 'gitdir: /elsewhere\n');
  mkdirSync(path.join(wt, 'empty'));
  return wt;
}
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };

test('freeze: every entry but the top .git, ignored files included, exec bits kept, empty folders not copied; digest from the copy', () => {
  const wt = tree();
  const s = ok(freeze({ worktree: wt, into: mk(), allowedUids: [me], oidFormat: 'sha1' })).snapshot;
  assert.deepEqual(s.entries.map((e) => [e.path, e.kind]), [['.gitignore', 'file'], ['run.sh', 'exec'], ['secret.txt', 'file'], ['src/a.ts', 'file']]);
  assert.equal(readFileSync(path.join(s.dir, 'src', 'a.ts'), 'utf8'), 'export const a = 1;\n');
  assert.equal(rehash(s.dir, 'sha1'), s.digest);
  assert.equal(s.entries.find((e) => e.path === 'src/a.ts')!.oid, gitBlobId(Buffer.from('export const a = 1;\n'), 'sha1'));
  const again = ok(freeze({ worktree: wt, into: mk(), allowedUids: [me], oidFormat: 'sha1' })).snapshot;
  assert.equal(again.digest, s.digest, 'deterministic');
  assert.notEqual(again.dir, s.dir, 'a random folder name (review L2)');
  assert.match(path.basename(s.dir), /^[0-9a-f]{32}$/, 'code review M-2: the launcher\'s snapshot name format');
});

test('content, never size or time: a same-size edit with the same mtime changes the digest (S18 attack)', () => {
  const wt = tree();
  const f = path.join(wt, 'src', 'a.ts');
  const t = new Date('2026-01-01T00:00:00Z');
  utimesSync(f, t, t);
  const one = ok(freeze({ worktree: wt, into: mk(), allowedUids: [me], oidFormat: 'sha1' })).snapshot.digest;
  writeFileSync(f, 'export const a = 2;\n');
  utimesSync(f, t, t);
  assert.notEqual(ok(freeze({ worktree: wt, into: mk(), allowedUids: [me], oidFormat: 'sha1' })).snapshot.digest, one);
});

test('refusals: link, fifo, nested repository, hard link, foreign owner, non-NFC name, entry and byte ceilings (ceiling snapshotEntries, ceiling snapshotBytes)', () => {
  const cases: [string, (wt: string) => void, string, Record<string, unknown>?][] = [
    ['link', (wt) => symlinkSync('src/a.ts', path.join(wt, 'l.ts')), 'link'],
    ['fifo', (wt) => { spawnSync('/usr/bin/mkfifo', [path.join(wt, 'pipe')]); }, 'special'],
    ['nested', (wt) => { mkdirSync(path.join(wt, 'vendor', '.git'), { recursive: true }); }, 'nested-git'],
    ['hard link', (wt) => linkSync(path.join(wt, 'src', 'a.ts'), path.join(wt, 'b.ts')), 'nlink'],
    ['owner', () => {}, 'owner', { allowedUids: [me + 1] }],
    ['nfd', (wt) => writeFileSync(path.join(wt, 'café.md'), 'x'), 'name'],
    ['entries', () => {}, 'too-large', { limits: { maxEntries: 2, maxBytes: 1 << 20 } }],
    ['bytes', () => {}, 'too-large', { limits: { maxEntries: 100, maxBytes: 10 } }],
  ];
  for (const [name, mut, want, extra] of cases) {
    const wt = tree();
    mut(wt);
    const r = freeze({ worktree: wt, into: mk(), allowedUids: [me], oidFormat: 'sha1', ...(extra ?? {}) });
    assert.deepEqual(r, { ok: false, code: want }, name);
  }
});

test('git blob ids match git for sha1 and sha256 repositories', () => {
  assert.equal(gitBlobId(Buffer.alloc(0), 'sha1'), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391'); // privacy-scan:allow git's well-known empty blob id
  assert.equal(gitBlobId(Buffer.from('hello\n'), 'sha1'), 'ce013625030ba8dba906f756967f9e9ca394464a'); // privacy-scan:allow git's documented id of "hello\n"
  // GM-6 i1: git's own id of "hello\n" in a sha256 repository (sha256 of "blob 6\0hello\n"), not just its shape
  assert.equal(gitBlobId(Buffer.from('hello\n'), 'sha256'), '2cf8d83d9ee29543b34a87727421fdecb7e3f3a183d337639025de576db9ebb4'); // privacy-scan:allow git's id of "hello\n" (sha256)
});

test('changes against the base compare mode and object id: edits, new files, exec-bit flips and deletions; gitlinks and attributes refuse (review M6)', () => {
  const wt = tree();
  const s = ok(freeze({ worktree: wt, into: mk(), allowedUids: [me], oidFormat: 'sha1' })).snapshot;
  const oid = (t: string) => gitBlobId(Buffer.from(t), 'sha1');
  const base = [{ mode: '100644', oid: oid('export const a = 0;\n'), path: 'src/a.ts' }, { mode: '100644', oid: oid('#!/bin/sh\n'), path: 'run.sh' },
    { mode: '100644', oid: oid('secret.txt\n'), path: '.gitignore' }, { mode: '100644', oid: oid('gone\n'), path: 'old.ts' }];
  assert.deepEqual(changes(s, base), { changed: ['run.sh', 'secret.txt', 'src/a.ts'], deleted: ['old.ts'] });
  assert.deepEqual(changes(s, [...base, { mode: '160000', oid: 'f'.repeat(40), path: 'mod' }]), { problem: 'gitlink' });
  assert.deepEqual(changes(s, [...base, { mode: '100644', oid: oid('* text=auto\n'), path: 'sub/.gitattributes' }]), { problem: 'attributes' });
  assert.deepEqual(changes(s, [...base, { mode: '100644', oid: oid('x'), path: 'café.md' }]), { problem: 'name' });
});

test('V1M-T12 review H2: a .gitattributes among the snapshot entries is refused like one in the base tree', async () => {
  const { changes } = await import('../../src/service/missions/snapshot.ts');
  const e = (p: string) => ({ path: p, kind: 'file' as const, size: 1, sha256: '', oid: 'a'.repeat(40) });
  assert.deepEqual(changes({ dir: '/x', digest: 'd', entries: [e('src/a.ts'), e('sub/.gitattributes')] }, []), { problem: 'attributes' });
});

// Gate M round 1 (XAIBO-PROD-683, Codex c3): a huge folder never sits in memory whole before the entry ceiling refuses it
test('GM-4 c3: freeze and rehash read folders incrementally (never a whole listing); a folder over the entry ceiling is too-large', async () => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const wt = tree();
  const orig = fs.readdirSync;
  (fs as unknown as { readdirSync: unknown }).readdirSync = () => { throw new Error('a whole listing was read'); };
  syncBuiltinESMExports();
  try {
    const s = ok(freeze({ worktree: wt, into: mk(), allowedUids: [me], oidFormat: 'sha1' })).snapshot;
    assert.equal(rehash(s.dir, 'sha1'), s.digest);
  } finally { (fs as unknown as { readdirSync: unknown }).readdirSync = orig; syncBuiltinESMExports(); }
  const big = mk();
  for (let i = 0; i < 6; i++) writeFileSync(path.join(big, 'f' + i), 'x');
  assert.deepEqual(freeze({ worktree: big, into: mk(), allowedUids: [me], oidFormat: 'sha1', limits: { maxEntries: 5, maxBytes: 1 << 20 } }), { ok: false, code: 'too-large' });
});
