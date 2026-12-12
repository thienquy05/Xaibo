// XAIBO-PROD-790 (V1D-T04a; plan v1-D Linux setup record, hook socket row): the hook socket is private to the uid that runs Xaibo.
// run/ is 0700 and the socket and token 0600, so a second local uid can neither connect nor read the token, even when it can
// reach the data dir. Needs two uids, so it runs as root (scripts/linux/run.sh root-test sets XB_UIDS); root starts the server
// as the first uid and probes as the second; the first uid connecting is the positive control.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, chownSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const uids = (process.env.XB_UIDS ?? '').split(',').map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
const skip = !(process.getuid?.() === 0 && uids.length === 2) && 'needs root and two uids (XB_UIDS): scripts/linux/run.sh root-test';
const REPO = join(import.meta.dirname, '..', '..');
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const PROBE = `const net = require('node:net'), fs = require('node:fs');
const [sock, token, run] = process.argv.slice(1);
const tryFs = (f) => { try { f(); return 'ok'; } catch (e) { return e.code; } };
const c = net.connect(sock);
c.on('connect', () => { out('ok'); c.destroy(); });
c.on('error', (e) => out(e.code));
function out(conn) { process.stdout.write(JSON.stringify({ conn, token: tryFs(() => fs.readFileSync(token)), list: tryFs(() => fs.readdirSync(run)) })); }`;
const probe = (uid: number, sock: string, token: string, run: string) => {
  const r = spawnSync(process.execPath, ['-e', PROBE, sock, token, run], { uid, gid: uid, env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8', timeout: 5_000 });
  return JSON.parse(r.stdout) as { conn: string; token: string; list: string };
};

test('a second uid cannot connect to the hook socket, read its token or list run/; the owner uid can connect', { skip, timeout: 20_000 }, async () => {
  const [a, b] = uids as [number, number];
  const base = mkdtempSync('/tmp/xsuid-'); // not the run's 0700 temp root: the second uid must be able to reach the data dir
  dirs.push(base);
  chmodSync(base, 0o755);
  const data = join(base, 'data');
  mkdirSync(data, { mode: 0o755 });
  chownSync(data, a, a);
  const script = join(base, 'server.ts');
  writeFileSync(script, `import { startSocketServer } from ${JSON.stringify(join(REPO, 'src/service/receivers/socket.ts'))};
import { createLogger } from ${JSON.stringify(join(REPO, 'src/shared/log.ts'))};
const dir = process.argv[2]!;
const s = await startSocketServer({ dataDir: dir, deadlineMs: 2_000, onEnvelope: async () => ({ status: 'accepted', code: 'ok' }), log: createLogger({ dir: dir + '/logs', secret: Buffer.alloc(32, 7) }) });
process.stdout.write(JSON.stringify({ path: s.path, token: s.tokenFile }) + '\\n');
process.stdin.resume();
process.stdin.on('end', () => { void s.close().then(() => process.exit(0)); });
`);
  chmodSync(script, 0o644);
  const server = spawn(process.execPath, [script, data], { uid: a, gid: a, env: { PATH: '/usr/bin:/bin', HOME: data }, stdio: ['pipe', 'pipe', 'inherit'] });
  try {
    const s = await new Promise<{ path: string; token: string }>((resolve, reject) => {
      let buf = '';
      server.stdout.on('data', (d: Buffer) => { buf += d.toString(); if (buf.includes('\n')) resolve(JSON.parse(buf) as { path: string; token: string }); });
      server.once('exit', (c) => reject(new Error('server exited ' + c)));
    });
    const run = join(data, 'run');
    assert.deepEqual(probe(a, s.path, s.token, run), { conn: 'ok', token: 'ok', list: 'ok' }, 'positive control: the owner uid');
    const other = probe(b, s.path, s.token, run);
    assert.ok(other.conn === 'EACCES' || other.conn === 'EPERM', 'second uid connect: ' + other.conn);
    assert.equal(other.token, 'EACCES');
    assert.equal(other.list, 'EACCES');
  } finally { server.stdin.end(); server.kill(); }
});
