// XAIBO-PROD-791 (V1D-T04b; design .handoff/v1d-t04b-design.md, review L5): detach() starts a program that may outlive Xaibo (a
// terminal window): an absolute file, fixed argv, no shell, no stdio, its own session and an explicit env. false on a spawn error, a
// non-zero exit or a signal before the settle time; true on exit 0 or when still running then. The child is never killed.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { childArgv, detach, livenessArgv, toolsRootOnly, WRAPPER_TOOLS } from '../../src/service/spawn.ts';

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

// XAIBO-PROD-792 (V1D-T04c; L01-F2, design review R1/R5): on Linux every child goes through the descriptor-closing wrapper (Electron's
// descriptors lack close-on-exec there and libuv closes none beyond stdio); the wrapper runs here too, as on Linux.
const FDS = ['-c', 'for f in /dev/fd/*; do echo "${f##*/}"; done'];
const fdOpts = { stdio: ['ignore', 'pipe', 'ignore', 'pipe', 'pipe', 'pipe'] as ('ignore' | 'pipe')[], env: { PATH: '/usr/bin:/bin', KEEP: 'k' }, encoding: 'utf8' as const, timeout: 10_000 };
const above2 = (out: string) => out.trim().split('\n').filter((l) => /^\d+$/.test(l)).map(Number).filter((n) => n > 2);

test('XAIBO-PROD-792: childArgv wraps on Linux only; a file with "=" is refused there', () => {
  assert.deepEqual(childArgv('/bin/sh', ['-i'], 'darwin'), ['/bin/sh', ['-i']]);
  const [f, a] = childArgv('/bin/sh', ['-i'], 'linux')!;
  assert.deepEqual([f, a[0], a[1], ...a.slice(3)], ['/bin/bash', '-p', '-c', 'bash', '/bin/sh', '-i']);
  assert.equal(childArgv('/srv/xb-a=b/tool', [], 'linux'), null); // env would read it as an assignment
});

test('XAIBO-PROD-792: the wrapped program sees no descriptor above 2 and none of the shell\'s variables', () => {
  const control = above2(spawnSync('/bin/sh', FDS, fdOpts).stdout);
  assert.ok([3, 4, 5].every((n) => control.includes(n)), `control: unwrapped, 3-5 are seen (${control})`);
  const [f, a] = childArgv('/bin/sh', FDS, 'linux')!;
  const r = spawnSync(f, a, fdOpts);
  assert.equal(r.status, 0);
  assert.ok(above2(r.stdout).length <= 1, String(above2(r.stdout))); // at most the glob's own directory descriptor
  const [ef, ea] = childArgv('/usr/bin/env', [], 'linux')!;
  assert.deepEqual(spawnSync(ef, ea, fdOpts).stdout.trim().split('\n').sort(), ['KEEP=k', 'PATH=/usr/bin:/bin']);
  const [mf, ma] = childArgv('/srv/xb-none/tool', [], 'linux')!;
  assert.equal(spawnSync(mf, ma, fdOpts).status, 127); // a missing program: a failed exit, never a shell fallback
});

test('XAIBO-PROD-792: the Linux liveness wrapper keeps only the watcher\'s fd 3, and the program sees none above 2', { timeout: 10_000 }, async () => {
  const [f, a] = livenessArgv('/bin/sh', FDS, 'linux')!;
  assert.deepEqual([f, a[0], a[1]], ['/bin/bash', '-p', '-c']);
  // as run(): the watcher holds fd 3 until this end is released at exit (spawnSync would wait for it)
  const c = spawn(f, a, { stdio: fdOpts.stdio, env: fdOpts.env, detached: true });
  c.on('exit', () => { for (const s of c.stdio.slice(3)) s?.destroy(); });
  let out = '';
  c.stdout!.on('data', (d: Buffer) => { out += d.toString(); });
  const [code] = await once(c, 'close');
  assert.equal(code, 0);
  assert.ok(above2(out).length <= 1, String(above2(out)));
  assert.deepEqual(livenessArgv('/bin/sh', ['-c', 'true'], 'darwin')!.slice(0, 1), ['/bin/sh']);
});

test('XAIBO-PROD-792 (implementation review L1/L2): both wrappers start only with a root-only /bin/bash and /usr/bin/env', () => {
  assert.deepEqual(WRAPPER_TOOLS, ['/bin/bash', '/usr/bin/env']);
  assert.equal(toolsRootOnly(), true); // this host's (realpath: /bin is a link on merged-/usr systems)
  const mine = join(base, 'tool');
  writeFileSync(mine, '');
  assert.equal(toolsRootOnly(['/bin/bash', mine]), false); // not root's, under a temp folder
  assert.equal(toolsRootOnly(['/bin/bash', '/srv/xb-none/env']), false); // missing
  const src = readFileSync(join('src', 'service', 'spawn.ts'), 'utf8');
  for (const f of ['childArgv', 'livenessArgv']) assert.match(src.slice(src.indexOf(`export function ${f}(`)).split('\n}\n')[0]!, /toolsRootOnly\(\)/, f);
});
