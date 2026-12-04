// XAIBO-PROD-702 (V1A-T09; design .handoff/v1a-t09-t10-design.md Part A and its review fixes): the pure rules of the interactive
// worktree launch. Branch and folder names are validated before any git call (traversal, @{, .lock, control characters, the
// mission/ prefix of L1); the default folder is sanitised or absent (L8); the preview digest is canonical (key and selection order
// do not matter) and binds every field the confirmation covers, including the M3 additions; checkout filters are found in nested
// .gitattributes by basename, at most 32 files (Q30, L2); setup scripts are a fixed list (OQ3); the no-git E2E seam is gated (static).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { SETUP_SCRIPTS, attributesFilter, attributesPaths, defaultFolder, gitStubNone, previewDigest, validBranch, validFolder } from '../../../src/service/worktrees/interactive.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..');

test('branch names: the conservative ref grammar, no traversal, @{, .lock components, control characters or the mission/ prefix', () => {
  for (const b of ['feat', 'feature/x', 'v1.2-fix_3', 'a'.repeat(100), 'team/a.b/c']) assert.equal(validBranch(b), true, b);
  for (const b of ['', 'a'.repeat(101), '../x', 'a/../b', 'a..b', 'a//b', 'a@{1}', '@{-1}', '.hidden', 'a/.b', 'x.lock', 'a/b.lock/c', 'a/', 'a.', '-x',
    'a b', 'a\nb', 'a\x00b', 'a\x1bb', 'a\u{202e}b', 'a~1', 'a^', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'é', 'mission/x', 'mission/m1/T1', 42, null, undefined])
    assert.equal(validBranch(b), false, JSON.stringify(b));
});

test('folder names: one plain component of at most 64 characters', () => {
  for (const f of ['repo-feat', 'a.b_c-1', 'a'.repeat(64), 'A1']) assert.equal(validFolder(f), true, f);
  for (const f of ['', 'a'.repeat(65), '.x', '-x', 'a/b', '..', '.', 'a b', 'a\x00', 'a\u{202e}', 'a\nb', 7, null]) assert.equal(validFolder(f), false, JSON.stringify(f));
});

test('L8: the default folder is <repo folder>-<branch slug>, always a valid folder name or absent (the owner must edit it)', () => {
  assert.equal(defaultFolder('repo', 'feature/x'), 'repo-feature-x');
  assert.equal(defaultFolder('proj', 'feat'), 'proj-feat');
  for (const [repo, branch] of [['my repo', 'x'], ['.dot', 'b'], ['r'.repeat(80), 'feature/long'], ['é', 'x'], ['a\u{202e}b', 'x'], ['-lead', 'x']] as const) {
    const f = defaultFolder(repo, branch);
    assert.ok(f === null || validFolder(f), JSON.stringify([repo, branch, f]));
  }
});

const BASE = {
  repoKey: '/tmp/xaibo-fixture/repo/.git', repoTop: '/tmp/xaibo-fixture/repo', baseOid: '1'.repeat(40), destination: '/tmp/xaibo-fixture/repo-feat',
  parent: { dev: 1, ino: 2 }, branch: 'feat', setup: [{ path: 'script/setup', oid: '2'.repeat(40) }], checkoutTotal: 2,
  config: '3'.repeat(64), attributes: 'none', enumerationComplete: true, inventory: '4'.repeat(64),
  selections: [{ rel: 'secret.env', policy: 'copy', bytes: 15, entries: 1 }, { rel: 'cache', policy: 'clone-or-copy', bytes: 10, entries: 3 }],
} as const;

test('canonical digest: independent of key and selection order; every bound field changes it (M3: config, attributes, parent identity, enumeration flag, inventory)', () => {
  const d = previewDigest(BASE);
  assert.match(d, /^[0-9a-f]{64}$/);
  const reordered = Object.fromEntries(Object.entries({ ...BASE, selections: [...BASE.selections].reverse() }).reverse()) as unknown as typeof BASE;
  assert.equal(previewDigest(reordered), d, 'key order and selection order do not matter');
  const changes: Record<string, unknown>[] = [
    { repoKey: '/tmp/xaibo-fixture/other/.git' }, { repoTop: '/tmp/xaibo-fixture/other' }, { baseOid: '5'.repeat(40) }, { destination: '/tmp/xaibo-fixture/repo-feat2' },
    { parent: { dev: 1, ino: 3 } }, { parent: { dev: 9, ino: 2 } }, { branch: 'feat2' }, { setup: [] }, { setup: [{ path: 'script/setup', oid: '6'.repeat(40) }] },
    { checkoutTotal: 3 }, { config: '7'.repeat(64) }, { attributes: 'filter' }, { enumerationComplete: false }, { inventory: '8'.repeat(64) },
    { selections: [BASE.selections[0]] }, { selections: [{ ...BASE.selections[0], policy: 'hardlink' }, BASE.selections[1]] },
    { selections: [{ ...BASE.selections[0], bytes: 16 }, BASE.selections[1]] }, { selections: [{ ...BASE.selections[0], entries: 2 }, BASE.selections[1]] },
  ];
  for (const c of changes) assert.notEqual(previewDigest({ ...BASE, ...c } as unknown as typeof BASE), d, JSON.stringify(c));
});

test('Q30: a filter attribute in a .gitattributes text is detected', () => {
  for (const t of ['*.bin filter=lfs diff=lfs merge=lfs -text\n', '[attr]big filter=lfs\n', 'a\tfilter=z\n', '*.txt text\n*  -text filter=a\n']) assert.equal(attributesFilter(t), true, t);
  for (const t of ['', '*.txt text eol=lf\n', '*.png binary\n', '*.md diff=markdown\n']) assert.equal(attributesFilter(t), false, t);
});

test('L2: .gitattributes files are found by basename at any depth; more than 32 is too many (unavailable, never "no filter")', () => {
  assert.deepEqual(attributesPaths(['a.txt', '.gitattributes', 'sub/deep/.gitattributes', 'x.gitattributes', 'sub/.gitattributes/y', 'b/.gitattributes.bak']),
    ['.gitattributes', 'sub/deep/.gitattributes']);
  const many = Array.from({ length: 33 }, (_, i) => `d${i}/.gitattributes`);
  assert.equal(attributesPaths(many), 'too-many');
  assert.deepEqual(attributesPaths(many.slice(0, 32)), many.slice(0, 32));
});

test('OQ3: the setup scripts are the fixed list, nothing guessed', () => {
  assert.deepEqual([...SETUP_SCRIPTS], ['script/setup', 'scripts/setup.sh', 'bin/setup']);
});

test('the no-git seam XAIBO_GIT_STUB=none holds only under the XAIBO_E2E marker with an explicit data dir, and only interactive.ts reads it (static)', () => {
  assert.equal(gitStubNone({ XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/xaibo-fixture/d', XAIBO_GIT_STUB: 'none' }), true);
  for (const env of [{ XAIBO_DATA_DIR: '/tmp/xaibo-fixture/d', XAIBO_GIT_STUB: 'none' }, { XAIBO_E2E: '1', XAIBO_GIT_STUB: 'none' },
    { XAIBO_E2E: '0', XAIBO_DATA_DIR: '/tmp/xaibo-fixture/d', XAIBO_GIT_STUB: 'none' }, { XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/xaibo-fixture/d', XAIBO_GIT_STUB: 'other' },
    { XAIBO_E2E: '1', XAIBO_DATA_DIR: '/tmp/xaibo-fixture/d' }]) assert.equal(gitStubNone(env), false, JSON.stringify(env));
  const files = (readdirSync(path.join(REPO, 'src'), { recursive: true }) as string[]).filter((f) => /\.(c?ts|tsx)$/.test(f));
  const readers = files.filter((f) => readFileSync(path.join(REPO, 'src', f), 'utf8').includes('XAIBO_GIT_STUB'));
  assert.deepEqual(readers, [path.join('service', 'worktrees', 'interactive.ts')]);
});
