// XAIBO-PROD-688 (V1A-T03a; EC-69 main part; S2): the PTY host with the real node-pty and /bin/sh as the synthetic program. node-pty
// spawning and /bin/ps are denied inside the macOS command sandbox and node-pty has no Linux prebuild, so these skip there with the
// reason; they run unsandboxed on macOS (evidence recorded in the progress ledger).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import pty from 'node-pty';
import { createPtyHost, nodePtySpawn, psSnapshot, queuedBytes } from '../../src/main/pty/host.ts';
import { ptyEnv } from '../../src/main/pty/env.ts';
import { tempDir } from '../helpers/tmp.ts';

function available(): string | false {
  if (process.platform !== 'darwin') return 'node-pty 1.1.0 ships no Linux prebuild';
  try { const p = pty.spawn('/usr/bin/true', [], { cols: 20, rows: 5, env: { PATH: '/usr/bin:/bin' } }); p.kill(); } catch { return 'PTY spawn denied here (command sandbox)'; }
  try { execFileSync('/bin/ps', ['-p', String(process.pid)], { stdio: 'ignore' }); } catch { return '/bin/ps denied here (command sandbox)'; }
  return false;
}
const skip = available();
const home = skip ? '' : tempDir('xaibo-pty-home-');
const env = () => { const r = ptyEnv({ trusted: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, LANG: 'en_US.UTF-8', SECRET_CANARY: 'canary-0', PS1: '$ ' }, envKeys: ['PS1'], profile: { default: true } }); if (!r.ok) throw new Error('env'); return r.env; };
function host() {
  return createPtyHost({ spawn: nodePtySpawn, ps: psSnapshot, kill: (p, s) => { try { process.kill(p, s); return true; } catch { return false; } }, uuid: () => crypto.randomUUID(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), inputAllowed: () => true, pending: queuedBytes });
}
async function until(f: () => boolean, what: string, ms = 10_000) { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('timeout: ' + what); await new Promise((r) => setTimeout(r, 25)); } }
function open(h: ReturnType<typeof host>, args = ['-i']) {
  const r = h.start({ file: '/bin/sh', args, cwd: home, env: env(), cols: 80, rows: 24 });
  if (!r.ok) throw new Error('start ' + r.reason);
  let out = '';
  let exit: { code: number; signal: number | null } | null = null;
  h.subscribe((m) => { if ('handle' in m && m.handle !== r.handle) return; if ('seq' in m) out += m.data; if ('exit' in m) exit = m.exit; });
  return { handle: r.handle, out: () => out, exit: () => exit };
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('echo, resize, Ctrl-C and exit through the real PTY', { skip, timeout: 30_000 }, async (ctx) => {
  const h = host();
  ctx.after(() => h.endAll());
  const t = open(h);
  h.write(t.handle, 'echo pty-$((6*7))\r');
  await until(() => /pty-42/.test(t.out()), 'echo');
  h.resize(t.handle, 100, 30);
  h.write(t.handle, 'stty size\r');
  await until(() => /30 100/.test(t.out()), 'stty size');
  const t0 = Date.now();
  h.write(t.handle, 'sleep 30\r');
  await new Promise((r) => setTimeout(r, 300));
  h.write(t.handle, '\x03');
  h.write(t.handle, 'echo rc=$?\r');
  await until(() => /rc=130/.test(t.out()), 'interrupt');
  assert.ok(Date.now() - t0 < 10_000);
  h.write(t.handle, 'exit 3\r');
  await until(() => t.exit() !== null, 'exit');
  assert.equal(t.exit()!.code, 3);
});

test('the child sees only BASE_ENV keys, TERM and the PS1 the test set; the canary never', { skip, timeout: 20_000 }, async (ctx) => {
  const h = host();
  ctx.after(() => h.endAll());
  const t = open(h, ['-c', '/usr/bin/env; echo END']);
  await until(() => /END/.test(t.out()), 'env');
  assert.equal(/SECRET_CANARY|canary-0/.test(t.out()), false);
  const keys = t.out().split(/\r?\n/).map((l) => l.split('=')[0]).filter((k) => /^[A-Z_]+$/.test(k ?? ''));
  for (const k of keys) assert.ok(['PATH', 'HOME', 'LANG', 'TERM', 'PS1', 'PWD', 'SHLVL', '_', 'OLDPWD', 'END'].includes(k!), k);
});

test('no file descriptor of main reaches the child beyond 0-2 (and the shell\'s own)', { skip, timeout: 20_000 }, async (ctx) => {
  const h = host();
  ctx.after(() => h.endAll());
  const t = open(h, ['-c', 'for f in /dev/fd/*; do echo FD:${f##*/}; done; echo END']);
  await until(() => /END/.test(t.out()), 'fds');
  const fds = [...t.out().matchAll(/FD:(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(fds.filter((n) => n > 2).length <= 1, String(fds)); // 0-2 plus at most the descriptor the glob itself opens (code review L-e)
});

test('end tears down the shell, a background job and a nohup job; nothing is left on the tty', { skip, timeout: 30_000 }, async (ctx) => {
  const h = host();
  ctx.after(() => h.endAll()); // GA-5 i3: cleanup even when an assertion or wait fails first
  const t = open(h);
  h.write(t.handle, 'echo SH=$$\r');
  h.write(t.handle, 'sleep 1000 &\r');
  h.write(t.handle, 'echo BG1=$!\r');
  h.write(t.handle, 'nohup sleep 1001 >/dev/null 2>&1 &\r');
  h.write(t.handle, 'echo BG2=$!\r');
  await until(() => /BG2=\d+/.test(t.out()), 'pids');
  const pids = ['SH', 'BG1', 'BG2'].map((k) => Number(new RegExp(k + '=(\\d+)').exec(t.out())![1]));
  await h.refresh();
  assert.ok(pids.every(alive));
  const r = await h.end(t.handle);
  assert.ok(r && !r.failed);
  await until(() => !pids.some(alive), 'all gone', 5_000);
});

test('node-pty still exposes the write queue the busy budget reads (pinned to node-pty 1.1.0)', { skip, timeout: 10_000 }, async () => {
  const p = pty.spawn('/bin/cat', [], { cols: 20, rows: 5, env: { PATH: '/usr/bin:/bin' } });
  assert.ok(Number.isFinite(queuedBytes(p)), 'node-pty private _writeStream._writeQueue is still there');
  p.kill();
});
