// XAIBO-PROD-791 (V1D-T04b; design .handoff/v1d-t04b-design.md, review L5): detach() starts a program that may outlive Xaibo (a
// terminal window): an absolute file, fixed argv, no shell, no stdio, its own session and an explicit env. false on a spawn error, a
// non-zero exit or a signal before the settle time; true on exit 0 or when still running then. The child is never killed.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detach } from '../../src/service/spawn.ts';

const base = mkdtempSync(join(tmpdir(), 'xdetach-'));
after(() => rmSync(base, { recursive: true, force: true }));
const env = { PATH: '/usr/bin:/bin' };
const sh = (s: string, settleMs = 300, ...rest: string[]) => detach('/bin/sh', ['-c', s, 'sh', ...rest], { env, settleMs });

test('exit 0 is true; a non-zero exit or a signal before the settle time is false', async () => {
  assert.equal(await sh('exit 0'), true);
  assert.equal(await sh('exit 3'), false);
  assert.equal(await sh('kill -9 $$'), false);
});

test('a program still running at the settle time is true, in its own process group, and keeps running', async () => {
  const pidFile = join(base, 'pid');
  const t0 = performance.now();
  assert.equal(await sh('echo $$ > "$1"; exec sleep 5', 300, pidFile), true);
  assert.ok(performance.now() - t0 < 2_000, 'resolved at the settle time, not at exit');
  const pid = Number(readFileSync(pidFile, 'utf8'));
  try {
    assert.doesNotThrow(() => process.kill(pid, 0), 'still alive');
    assert.doesNotThrow(() => process.kill(-pid, 0), 'a process group with its pid: its own (detached: a group kill of ours never reaches it)');
  } finally { process.kill(pid, 'SIGKILL'); }
});

test('a relative or missing file, or no env, is false without a throw', async () => {
  assert.equal(await detach('sh', ['-c', 'exit 0'], { env, settleMs: 100 }), false);
  assert.equal(await detach('/nonexistent/xaibo-none', [], { env, settleMs: 100 }), false);
  assert.equal(await detach('/bin/sh', ['-c', 'exit 0'], { settleMs: 100 } as unknown as { env: NodeJS.ProcessEnv; settleMs: number }), false);
});

test('arguments with shell metacharacters reach the program byte for byte through the descriptor-closing wrapper', async () => {
  const out = join(base, 'meta'), arg = "$(touch P);`x`* -e 'q' \"d\" \\ $HOME ~ ${#} 13>&-";
  assert.equal(await detach('/bin/sh', ['-c', 'printf %s "$1" > "$2"', 'sh', arg, out], { env, settleMs: 2_000 }), true);
  assert.equal(readFileSync(out, 'utf8'), arg);
  assert.equal(existsSync(join(process.cwd(), 'P')) || existsSync(join(base, 'P')), false, 'nothing was evaluated');
});

test('the child gets exactly the given env, never this process\'s', async () => {
  const out = join(base, 'env');
  assert.equal(await detach('/bin/sh', ['-c', 'env > "$1"', 'sh', out], { env: { PATH: '/usr/bin:/bin', ONLY_THIS: '1' }, settleMs: 2_000 }), true);
  const got = readFileSync(out, 'utf8');
  assert.match(got, /^ONLY_THIS=1$/m);
  assert.doesNotMatch(got, /^HOME=/m);
});
