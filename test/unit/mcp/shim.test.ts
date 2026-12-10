// V1C-T03 (XAIBO-PROD-751; plan v1-C setup record B "shim"; security review 2026-12-08 #1/#2): the xaibo-mcp shim runs only an
// owned, non-symlinked, non-writable sibling xaibo-mcp-server, with XAIBO_DATA_DIR from its own physical location (an inherited
// value never wins) and NODE_OPTIONS/NODE_PATH removed; any failed check prints one fixed line, nothing on stdout, exit 1.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const SHIM = path.join(import.meta.dirname, '..', '..', '..', 'src', 'forwarder', 'xaibo-mcp');
const FAIL = 'xaibo-mcp: helper check failed\n';

function layout() {
  const data = mkdtempSync(path.join(tmpdir(), 'xaibo-mcp-shim-'));
  chmodSync(data, 0o700);
  const bin = path.join(data, 'integrations', 'bin');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  chmodSync(path.dirname(bin), 0o700);
  copyFileSync(SHIM, path.join(bin, 'xaibo-mcp'));
  chmodSync(path.join(bin, 'xaibo-mcp'), 0o755);
  const server = path.join(bin, 'xaibo-mcp-server');
  writeFileSync(server, '#!/bin/sh\nprintf \'%s|%s|%s|%s\' "$XAIBO_DATA_DIR" "${NODE_OPTIONS-unset}" "${NODE_PATH-unset}" "$*"\n', { mode: 0o755 });
  return { data, bin, server, shim: path.join(bin, 'xaibo-mcp') };
}
const env = { PATH: '/usr/bin:/bin', XAIBO_DATA_DIR: '/hostile/data', NODE_OPTIONS: '--require /hostile.js', NODE_PATH: '/hostile' };
const run = (file: string, args: string[] = [], cwd?: string) => spawnSync(file, args, { env, cwd, encoding: 'utf8' });

test('runs the sibling server with the data dir from its own location; hostile env does not reach it', () => {
  const l = layout();
  const r = run(l.shim, ['a', 'b']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `${realpathSync(l.data)}|unset|unset|a b`);
  assert.equal(r.stderr, '');
});

test('a relative $0 is refused', () => {
  const l = layout();
  const r = run('/bin/sh', ['xaibo-mcp'], l.bin);
  assert.deepEqual([r.status, r.stdout, r.stderr], [1, '', FAIL]);
});

const broken: [string, (l: ReturnType<typeof layout>) => void][] = [
  ['missing server', (l) => rmSync(l.server)],
  ['symlinked server', (l) => { const real = `${l.server}.real`; copyFileSync(l.server, real); rmSync(l.server); symlinkSync(real, l.server); }],
  ['non-executable server', (l) => chmodSync(l.server, 0o644)],
  ['group-writable server', (l) => chmodSync(l.server, 0o775)],
  ['group-writable bin', (l) => chmodSync(l.bin, 0o770)],
  ['group-writable integrations', (l) => chmodSync(path.dirname(l.bin), 0o770)],
  ['world-writable data dir', (l) => chmodSync(l.data, 0o707)],
];
for (const [name, breakIt] of broken) {
  test(`${name}: refused with one fixed line, nothing on stdout, exit 1`, () => {
    const l = layout();
    breakIt(l);
    const r = run(l.shim);
    assert.deepEqual([r.status, r.stdout, r.stderr], [1, '', FAIL]);
  });
}
