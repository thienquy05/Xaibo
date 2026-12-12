// XAIBO-PROD-790 (V1D-T04a, [L01-F1]; design .handoff/v1d-t04a-design.md, review M1): on Linux resolveGit trusts only the system git
// at a fixed path: a regular file owned by root, not group- or world-writable, under root-owned parents nobody else can write, and
// at least MIN_GIT. A git the user's account could have written is refused. The parent walk needs root to set up: the root case runs
// in the Linux host's root step (scripts/linux/run.sh root-test).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveGit } from '../../../src/service/worktrees/engine.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const fakeGit = (dir: string) => { const f = join(dir, 'git'); writeFileSync(f, '#!/bin/sh\necho "git version 2.99.0"\n', { mode: 0o755 }); return f; };
const root = process.getuid?.() === 0;

test('Linux: a git owned by this (non-root) user is refused; any other platform has none', { skip: root && 'runs as root here: the root case covers it' }, () => {
  const d = mkdtempSync(join(tmpdir(), 'xgit-'));
  dirs.push(d);
  assert.equal(resolveGit({ platform: 'linux', git: fakeGit(d) }), null, 'not root-owned');
  assert.equal(resolveGit({ platform: 'win32' }), null);
});

test('Linux: the system git resolves', { skip: process.platform !== 'linux' && 'Linux system git only' }, () => {
  assert.equal(resolveGit(), '/usr/bin/git');
});

test('Linux, as root: a root-owned git under root-owned parents resolves; a group-writable parent or a too-old git refuses',
  { skip: !(root && process.platform === 'linux') && 'needs root on Linux (scripts/linux/run.sh root-test)' }, () => {
    const d = mkdtempSync('/opt/xbgit-'); // under /opt: /tmp is world-writable (sticky), which the parent walk refuses
    dirs.push(d);
    chmodSync(d, 0o755);
    const git = fakeGit(d);
    assert.equal(resolveGit({ platform: 'linux', git }), git);
    symlinkSync(git, join(d, 'link'));
    assert.equal(resolveGit({ platform: 'linux', git: join(d, 'link') }), null, 'a link (even a root-owned one to a trusted git)');
    chmodSync(d, 0o775);
    assert.equal(resolveGit({ platform: 'linux', git }), null, 'group-writable parent');
    chmodSync(d, 0o755);
    chmodSync(git, 0o775);
    assert.equal(resolveGit({ platform: 'linux', git }), null, 'group-writable git');
    chmodSync(git, 0o755);
    writeFileSync(git, '#!/bin/sh\necho "git version 2.35.9"\n');
    assert.equal(resolveGit({ platform: 'linux', git }), null, 'below MIN_GIT');
    mkdirSync(join(d, 'sub'));
    assert.equal(resolveGit({ platform: 'linux', git: join(d, 'sub') }), null, 'not a regular file');
  });
