// XAIBO-PROD-688 (V1A-T03a; S2 finding, D-A-02; review L3): node-pty's prebuilt spawn-helper ships mode 0644; the postinstall fix sets
// 0755 and the packaging check fails on anything but a regular file with mode exactly 0755.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkHelpers, checkLinux, fixHelpers } from '../../scripts/pty-helper.ts';
import { tempDir } from '../helpers/tmp.ts';

function tree() {
  const root = tempDir('xaibo-ptyhelper-');
  for (const arch of ['darwin-arm64', 'darwin-x64', 'win32-x64']) {
    mkdirSync(join(root, 'prebuilds', arch), { recursive: true });
    writeFileSync(join(root, 'prebuilds', arch, arch.startsWith('win') ? 'winpty-agent.exe' : 'spawn-helper'), 'bin');
    if (!arch.startsWith('win')) chmodSync(join(root, 'prebuilds', arch, 'spawn-helper'), 0o644);
  }
  return root;
}

test('fix sets 0755 on every darwin spawn-helper and touches nothing else', () => {
  const root = tree();
  assert.deepEqual(fixHelpers(root).sort(), ['darwin-arm64', 'darwin-x64']);
  for (const a of ['darwin-arm64', 'darwin-x64']) assert.equal(statSync(join(root, 'prebuilds', a, 'spawn-helper')).mode & 0o777, 0o755);
});

test('check fails on 0644, on a missing helper and on a symlink; passes on 0755 regular files', () => {
  const root = tree();
  assert.equal(checkHelpers(root).ok, false);
  fixHelpers(root);
  assert.equal(checkHelpers(root).ok, true);
  const link = tree();
  fixHelpers(link);
  const p = join(link, 'prebuilds', 'darwin-x64', 'spawn-helper');
  const target = join(link, 'real');
  writeFileSync(target, 'bin'); chmodSync(target, 0o755);
  rmSync(p); symlinkSync(target, p); // replace the helper with a symlink
  assert.equal(checkHelpers(link).ok, false);
  assert.equal(checkHelpers(tempDir('xaibo-ptyhelper-empty-')).ok, false);
});

test('XAIBO-PROD-792: the Linux check needs build/Release/pty.node as a regular file nobody else can write', () => {
  const root = tempDir('xaibo-ptyhelper-linux-');
  assert.equal(checkLinux(root).ok, false);
  mkdirSync(join(root, 'build', 'Release'), { recursive: true });
  const p = join(root, 'build', 'Release', 'pty.node');
  writeFileSync(p, 'bin'); chmodSync(p, 0o644);
  assert.equal(checkLinux(root).ok, true);
  chmodSync(p, 0o664);
  assert.equal(checkLinux(root).ok, false);
  chmodSync(p, 0o644);
  rmSync(p); writeFileSync(join(root, 'real'), 'bin'); symlinkSync(join(root, 'real'), p);
  assert.equal(checkLinux(root).ok, false);
});
