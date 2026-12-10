// V1C-J-E0 (XAIBO-PROD-771; record M section 2; P6-T12 pre-enable checklist item 2 b): run() with `liveness` stops the child's whole
// process group when the calling process dies mid-call (the Claude plugin CLI must not outlive the service); normal results, argument
// passing and the timeout kill are unchanged. Synthetic commands only (node -e, sleep); pids go through files (no ps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../src/service/spawn.ts';

const SPAWN = join(import.meta.dirname, '..', '..', 'src', 'service', 'spawn.ts');
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; } };
const until = async (f: () => boolean, ms: number) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (f()) return true; return f(); };
const pidIn = (f: string) => (existsSync(f) ? Number(readFileSync(f, 'utf8')) : 0);
/** A child that starts a sleeping grandchild (same group) and records both pids into `file` ("child grandchild"). */
const TREE = "const c = require('node:child_process').spawn('/bin/sleep', ['25'], { stdio: 'ignore' }); require('node:fs').writeFileSync(process.argv[1], process.pid + ' ' + c.pid); setTimeout(() => {}, 25000)";
const pids = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').split(' ').map(Number).filter((n) => n > 0) : []);
// code review J-E0 1: never 0 or a negative pid (process.kill(0) would signal this test runner's own group)
const reap = (ps: number[]) => { for (const p of ps) { if (!Number.isInteger(p) || p <= 1) continue; try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } } };

test('J-E0: a caller killed with SIGKILL mid-call takes the liveness child group with it', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xlive-')), rec = join(dir, 'pids'), parent = join(dir, 'parent.mjs');
  writeFileSync(parent, `import { run } from ${JSON.stringify(SPAWN)};
void run(process.execPath, ['-e', ${JSON.stringify(TREE)}, ${JSON.stringify(rec)}], { timeoutMs: 60_000, maxBytes: 1024, env: { PATH: '/usr/bin:/bin' }, liveness: true });
setInterval(() => {}, 1000);`);
  const p = spawn(process.execPath, [parent], { stdio: 'ignore' });
  try {
    assert.ok(await until(() => pids(rec).length === 2, 10_000), 'the group started');
    p.kill('SIGKILL');
    assert.ok(await until(() => pids(rec).every(gone), 5_000), 'child and grandchild are gone after the caller died');
  } finally { p.kill('SIGKILL'); reap(pids(rec)); rmSync(dir, { recursive: true, force: true }); }
});

test('J-E0: with liveness, results and arguments are unchanged; descendants left at completion are stopped', { timeout: 20_000 }, async () => {
  const args = ['a b', '"q"', '$(echo no)', '*', "it's", '-x'];
  const r = await run(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...args], { timeoutMs: 10_000, maxBytes: 4096, env: { PATH: '/usr/bin:/bin' }, liveness: true });
  assert.deepEqual([r.code, r.signal, r.timedOut, r.overflow, r.error], [0, null, false, false, false]);
  assert.deepEqual(JSON.parse(r.stdout.toString('utf8')), args);
  assert.equal((await run(process.execPath, ['-e', 'process.exit(3)'], { timeoutMs: 10_000, maxBytes: 4096, env: {}, liveness: true })).code, 3);
  const envOut = await run(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env).sort()))'], { timeoutMs: 10_000, maxBytes: 4096, env: { A: '1', PATH: '/usr/bin:/bin' }, liveness: true });
  const plain = await run(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env).sort()))'], { timeoutMs: 10_000, maxBytes: 4096, env: { A: '1', PATH: '/usr/bin:/bin' } });
  assert.deepEqual(JSON.parse(envOut.stdout.toString('utf8')), JSON.parse(plain.stdout.toString('utf8')), 'the same env as without the wrapper: no shell variables');
  const dir = mkdtempSync(join(tmpdir(), 'xlive-')), rec = join(dir, 'pid');
  try { // the program exits at once but leaves a background sleeper in its group
    const bg = "const c = require('node:child_process').spawn('/bin/sleep', ['25'], { stdio: 'ignore' }); require('node:fs').writeFileSync(process.argv[1], String(c.pid)); c.unref()";
    const done = await run(process.execPath, ['-e', bg, rec], { timeoutMs: 10_000, maxBytes: 4096, env: {}, liveness: true });
    assert.equal(done.code, 0);
    assert.ok(pidIn(rec) > 1, 'the sleeper pid was recorded');
    assert.ok(await until(() => gone(pidIn(rec)), 5_000), 'the leftover sleeper is stopped');
  } finally { reap([pidIn(rec)]); rmSync(dir, { recursive: true, force: true }); }
});

test('J-E0: with liveness, fd 3 is closed in the program; a relative file or a missing env is refused', async () => {
  // /bin/test opens nothing itself (node would: its own runtime uses low fds): exit 1 = no fd 3
  assert.equal((await run('/bin/test', ['-e', '/dev/fd/3'], { timeoutMs: 10_000, maxBytes: 64, env: {}, liveness: true })).code, 1);
  assert.equal((await run('node', ['-e', '0'], { timeoutMs: 5_000, maxBytes: 64, env: {}, liveness: true })).error, true);
  assert.equal((await run(process.execPath, ['-e', '0'], { timeoutMs: 5_000, maxBytes: 64, liveness: true })).error, true);
  assert.equal((await run('/bin/test', ['-e', '/dev/fd/3'], { timeoutMs: 5_000, maxBytes: 64 })).code, 1, 'no fd 3 without liveness');
});

test('J-E0: with liveness, the timeout still kills the whole group', { timeout: 20_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xlive-')), rec = join(dir, 'pids');
  try {
    const r = await run(process.execPath, ['-e', TREE, rec], { timeoutMs: 1_500, maxBytes: 1024, env: {}, liveness: true });
    assert.equal(r.timedOut, true);
    assert.ok(pids(rec).length === 2, 'the tree had started');
    assert.ok(await until(() => pids(rec).every(gone), 3_000));
  } finally { reap(pids(rec)); rmSync(dir, { recursive: true, force: true }); }
});

test('J-E0: the Claude plugin CLI is the caller that uses it', () => {
  const src = readFileSync(join(import.meta.dirname, '..', '..', 'src', 'service', 'adapters', 'claude', 'setup.ts'), 'utf8');
  assert.match(src, /return run\(exe, args, \{[^}]*liveness: true/);
});

test("R-b1-2: with liveness, an absolute file path containing '=' is refused (env would read it as an assignment and run the next argument)", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xlive-')), marker = join(dir, 'ran');
  try {
    const odd = join(dir, 'a=b');
    mkdirSync(odd);
    const prog = join(odd, 'prog');
    writeFileSync(prog, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const r = await run(prog, ['/usr/bin/touch', marker], { timeoutMs: 5_000, maxBytes: 64, env: {}, liveness: true });
    assert.equal(r.error, true, JSON.stringify({ code: r.code, error: r.error }));
    assert.equal(existsSync(marker), false, 'nothing ran: the first argument was never executed as the program');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
