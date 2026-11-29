// XAIBO-PROD-652 (V1M-T15g; design .handoff/v1m-t15g-design.md v2, security review H1/H2/H3/L13): per-lease worktree ACEs. Every entry is
// recorded before the first chmod; folders and files get separate author read entries, claimed files and their folders the write entries,
// every folder the owner's inherited entry, the root only a search entry; a link anywhere refuses before any chmod; revoke removes exactly
// the recorded entries and trusts only the read-back. /bin/chmod and /bin/ls are faked; the tree is a real temp folder (synthetic).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createAces } from '../../src/main/missions/aces.ts';
import { tempDir } from '../helpers/tmp.ts';

const U = 'xaibo-author-1', O = 'owner1';
const ROOT_SEARCH = 'user:' + U + ' allow search';
const AUTHOR_DIR = 'user:' + U + ' allow list,search,readattr,readextattr,readsecurity';
const AUTHOR_FILE = 'user:' + U + ' allow read,readattr,readextattr,readsecurity';
const PARENT_WRITE = 'user:' + U + ' allow add_file,delete_child';
const FILE_WRITE = 'user:' + U + ' allow write,append,writeattr,writeextattr';
const OWNER_DIR = 'user:' + O + ' allow read,write,append,delete,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,list,search,add_file,add_subdirectory,delete_child,file_inherit,directory_inherit';

function world(o: { failChmod?: boolean; readback?: string; authorOn?: string } = {}) {
  const dir = tempDir('xac-');
  const data = join(dir, 'data');
  const root = join(dir, 'mroot');
  const wt = join(root, 'wt-1');
  mkdirSync(join(wt, 'src', 'sub'), { recursive: true });
  mkdirSync(data);
  writeFileSync(join(wt, '.git'), 'gitdir: /elsewhere\n');
  writeFileSync(join(wt, 'src', 'a.ts'), 'a\n');
  writeFileSync(join(wt, 'src', 'sub', 'b.ts'), 'b\n');
  const calls: { file: string; args: string[]; recorded: boolean }[] = [];
  const record = join(data, 'missions', 'aces.json');
  const run = async (file: string, args: readonly string[]) => {
    calls.push({ file, args: [...args], recorded: existsSync(record) });
    if (file === '/bin/ls' && o.authorOn && args.includes(o.authorOn)) return { code: 0, stdout: Buffer.from(o.authorOn + '\n 0: user:' + U + ' allow read\n') };
    if (file === '/bin/ls') return o.readback === 'null' ? null : { code: 0, stdout: Buffer.from(o.readback ?? '-rw-r--r--+ 1 owner1 staff 2 a.ts\n 0: user:owner1 allow read\n') };
    return { code: o.failChmod ? 1 : 0, stdout: Buffer.alloc(0) };
  };
  const aces = createAces({ dataDir: data, run, owner: O, ownerUid: process.getuid!(), missionRoot: root });
  return { aces, calls, wt, root, record };
}
const added = (calls: { file: string; args: string[] }[], entry: string) => calls.filter((c) => c.file === '/bin/chmod' && c.args[1] === '+a' && c.args[2] === entry).flatMap((c) => c.args.slice(4));

test('grant: recorded before the first chmod; root search only; author read on every folder and file; write only on claimed files and their folders; the owner inherits on every folder; missing parents are made by the owner', async () => {
  const w = world();
  const r = await w.aces.grant({ worktree: w.wt, root: w.root, user: U, writePaths: ['src/a.ts', 'src/new/c.ts'] });
  assert.deepEqual(r, { ok: true });
  assert.ok(w.calls.length > 0 && w.calls.every((c) => c.recorded), 'H1: the record exists before any chmod');
  for (const c of w.calls.filter((x) => x.file === '/bin/chmod')) { assert.equal(c.args[0], '-h'); assert.equal(c.args[3], '--'); }
  assert.deepEqual(added(w.calls, ROOT_SEARCH), [w.root]);
  const dirs = [w.wt, join(w.wt, 'src'), join(w.wt, 'src', 'new'), join(w.wt, 'src', 'sub')].sort();
  assert.deepEqual(added(w.calls, AUTHOR_DIR).sort(), dirs);
  assert.deepEqual(added(w.calls, OWNER_DIR).sort(), dirs);
  assert.deepEqual(added(w.calls, AUTHOR_FILE).sort(), [join(w.wt, '.git'), join(w.wt, 'src', 'a.ts'), join(w.wt, 'src', 'sub', 'b.ts')].sort());
  assert.deepEqual(added(w.calls, PARENT_WRITE).sort(), [join(w.wt, 'src'), join(w.wt, 'src', 'new')].sort());
  assert.deepEqual(added(w.calls, FILE_WRITE), [join(w.wt, 'src', 'a.ts')]);
  assert.ok(existsSync(join(w.wt, 'src', 'new')));
  const { statSync } = await import('node:fs');
  assert.equal(statSync(w.wt).mode & 0o777, 0o700, 'security review L3: the worktree folder is 0700, so the root search entry exposes no other worktree');
  assert.equal(w.aces.pending(), true);
  const rec = JSON.parse(readFileSync(w.record, 'utf8')) as { user: string };
  assert.equal(rec.user, U);
});

test('grant refuses before any chmod: a link in the worktree, a write path outside it, or entries still recorded from an earlier lease', async () => {
  const a = world();
  symlinkSync('/etc', join(a.wt, 'src', 'link'));
  assert.equal((await a.aces.grant({ worktree: a.wt, root: a.root, user: U, writePaths: ['src/a.ts'] }) as { code?: string }).code, 'worktree-link');
  assert.equal(a.calls.length, 0);
  assert.equal(a.aces.pending(), false);
  const b = world();
  assert.equal((await b.aces.grant({ worktree: b.wt, root: b.root, user: U, writePaths: ['../x.ts'] }) as { code?: string }).code, 'paths');
  assert.equal(b.calls.length, 0);
  const c = world();
  assert.deepEqual(await c.aces.grant({ worktree: c.wt, root: c.root, user: U, writePaths: ['src/a.ts'] }), { ok: true });
  assert.equal((await c.aces.grant({ worktree: c.wt, root: c.root, user: U, writePaths: ['src/a.ts'] }) as { code?: string }).code, 'acl-unrevoked');
});

test('a chmod failure during grant fails closed and keeps the record, so revoke still removes what was added', async () => {
  const w = world({ failChmod: true });
  assert.equal((await w.aces.grant({ worktree: w.wt, root: w.root, user: U, writePaths: ['src/a.ts'] }) as { code?: string }).code, 'acl');
  assert.equal(w.aces.pending(), true);
});

test('revoke: removes exactly the recorded entries (no -R), then trusts only the read-back of the worktree and the root: clean clears the record, any entry naming the author keeps it', async () => {
  const w = world();
  await w.aces.grant({ worktree: w.wt, root: w.root, user: U, writePaths: ['src/a.ts'] });
  const n = w.calls.length;
  assert.equal(await w.aces.revoke(), true);
  const rest = w.calls.slice(n);
  const removes = rest.filter((c) => c.file === '/bin/chmod');
  assert.ok(removes.length > 0 && removes.every((c) => c.args[0] === '-h' && c.args[1] === '-a' && c.args[3] === '--' && !c.args.includes('-R')));
  assert.deepEqual(removes.map((c) => c.args[2]).sort(), [...new Set([ROOT_SEARCH, AUTHOR_DIR, AUTHOR_FILE, PARENT_WRITE, FILE_WRITE, OWNER_DIR])].sort().filter((e) => e !== OWNER_DIR),
    'the owner entry stays (author-created files inherit it)');
  const ls = rest.filter((c) => c.file === '/bin/ls');
  assert.ok(ls.length > 0 && ls.every((c) => c.args[0] === '-ledq' && c.args[1] === '--' && c.args.length <= 2 + 256), 'code/security review: bounded chunks, names quoted (-q), never -R');
  const seen = ls.flatMap((c) => c.args.slice(2));
  for (const p of [w.root, w.wt, join(w.wt, 'src'), join(w.wt, 'src', 'a.ts')]) assert.ok(seen.includes(p), 'read back: ' + p);
  assert.equal(w.aces.pending(), false);
  assert.equal(existsSync(w.record), false);
  const d = world({ readback: '-rw-r--r--+ 1 owner1 staff 2 a.ts\n 0: user:' + U + ' allow write\n' });
  await d.aces.grant({ worktree: d.wt, root: d.root, user: U, writePaths: ['src/a.ts'] });
  assert.equal(await d.aces.revoke(), false);
  assert.equal(d.aces.pending(), true);
  const nr = world({ readback: 'null' });
  await nr.aces.grant({ worktree: nr.wt, root: nr.root, user: U, writePaths: ['src/a.ts'] });
  assert.equal(await nr.aces.revoke(), false, 'a read-back that cannot run is never clean');
});

test('security review L4/L5: a top-level write path (the gitfile folder) or a hard link in the tree refuses before any chmod', async () => {
  const { linkSync } = await import('node:fs');
  const a = world();
  assert.equal((await a.aces.grant({ worktree: a.wt, root: a.root, user: U, writePaths: ['README.md'] }) as { code?: string }).code, 'paths');
  assert.equal(a.calls.length, 0);
  const b = world();
  linkSync(join(b.wt, 'src', 'a.ts'), join(b.wt, 'src', 'a2.ts'));
  assert.equal((await b.aces.grant({ worktree: b.wt, root: b.root, user: U, writePaths: ['src/a.ts'] }) as { code?: string }).code, 'worktree-link');
  assert.equal(b.calls.length, 0);
});

test('re-review M: a recorded path the author replaced (a link or a file it owns, carrying its own entry) is not read back, so it cannot wedge revoke', async () => {
  const { unlinkSync } = await import('node:fs');
  const target = 'src/a.ts';
  const w2 = world();
  await w2.aces.grant({ worktree: w2.wt, root: w2.root, user: U, writePaths: [target] });
  const r2 = join(w2.wt, target);
  unlinkSync(r2);
  symlinkSync('/etc/hosts', r2);
  const calls2 = w2.calls.length;
  assert.equal(await w2.aces.revoke(), true);
  assert.equal(w2.calls.slice(calls2).filter((c) => c.file === '/bin/ls').some((c) => c.args.includes(r2)), false, 'the replaced path is not read back');
});

test('T15h grantRead: a reviewer on a frozen snapshot gets search on the mission root and snapshots folder and read entries on the snapshot tree only (no write, no inherit); recorded first; revoke after removal reads back the through folders', async () => {
  const { rmSync, chmodSync } = await import('node:fs');
  const w = world();
  const R = 'xaibo-reviewer-1';
  const snaps = join(w.root, 'snapshots');
  const snap = join(snaps, 'b'.repeat(32));
  mkdirSync(join(snap, 'src'), { recursive: true, mode: 0o700 });
  chmodSync(snaps, 0o700);
  writeFileSync(join(snap, 'src', 'a.ts'), 'a\n');
  assert.equal((await w.aces.grantRead({ dir: join(w.root, 'elsewhere', 'b'.repeat(32)), user: R }) as { code?: string }).code, 'invalid');
  assert.equal((await w.aces.grantRead({ dir: snap, user: U }) as { code?: string }).code, 'invalid', 'a reviewer name only');
  assert.deepEqual(await w.aces.grantRead({ dir: snap, user: R }), { ok: true });
  assert.ok(w.calls.every((c) => c.recorded));
  const adds = w.calls.filter((c) => c.file === '/bin/chmod' && c.args[1] === '+a');
  assert.ok(adds.every((c) => !/write|add_file|delete|inherit/.test(c.args[2]!)), 'read-only entries');
  assert.deepEqual(adds.filter((c) => c.args[2] === 'user:' + R + ' allow search').flatMap((c) => c.args.slice(4)).sort(), [w.root, snaps].sort());
  assert.ok(adds.some((c) => c.args.slice(4).includes(join(snap, 'src', 'a.ts'))));
  assert.equal((await w.aces.grantRead({ dir: snap, user: R }) as { code?: string }).code, 'acl-unrevoked');
  rmSync(snap, { recursive: true, force: true });
  const n = w.calls.length;
  assert.equal(await w.aces.revoke(), true);
  const seen = w.calls.slice(n).filter((c) => c.file === '/bin/ls').flatMap((c) => c.args.slice(2));
  assert.ok(seen.includes(w.root) && seen.includes(snaps));
  assert.equal(w.aces.pending(), false);
});
