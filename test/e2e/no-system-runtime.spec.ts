// P7-T12 (MVP hardening sweep; plan P7-T12, PRD §9 packaged artifact): the packaged app needs no system Node or Docker (the
// run's PATH is the fake agents' folder plus /usr/bin:/bin, none of which holds node or docker), its hook helper runs as a single
// executable through that PATH, and its app data is private: every folder 0700 and every file 0600 under the data dir (the
// deployed hook helpers may be 0755 inside the 0700 integrations/bin; never writable by others).
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { claudeProfile } from '../helpers/hook-socket.ts';
import { expect, test } from './fixtures.ts';
import { HELPERS } from './release.ts'; // XAIBO-PROD-792: per OS

const SID = '00000000-0000-4000-8000-0000000f7201';

function loose(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const f = path.join(d, name), st = lstatSync(f);
      if (st.isSymbolicLink() || st.isSocket()) continue; // sockets live in 0700 folders; links are not followed
      // the deployed helpers are executables the agents' hooks run (as the same user) inside the 0700 integrations/bin: read and
      // execute for others is unreachable there; write for group or others never
      const helper = st.isFile() && path.basename(d) === 'bin' && path.basename(path.dirname(d)) === 'integrations';
      if ((st.mode & (helper ? 0o022 : 0o077)) !== 0) out.push(`${path.relative(root, f)} ${(st.mode & 0o777).toString(8)}`);
      if (st.isDirectory()) walk(f);
    }
  };
  if ((lstatSync(root).mode & 0o077) !== 0) out.push(`. ${(lstatSync(root).mode & 0o777).toString(8)}`);
  walk(root);
  return out;
}

test('packaged app: no system Node or Docker on PATH, the hook helper runs, app data is 0700/0600', async ({ xaibo }) => {
  for (const d of ['/usr/bin', '/bin', path.join(xaibo.home, 'bin')]) for (const exe of ['node', 'docker']) expect(existsSync(path.join(d, exe)), `${d}/${exe}`).toBe(false);
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  let profile: string | null = null;
  await expect.poll(() => (profile = claudeProfile(run.dataDir)), { timeout: 20_000 }).toBeTruthy();
  const h = await xaibo.hook(run, profile!, { hook_event_name: 'UserPromptSubmit', session_id: SID, cwd: '/tmp/xaibo-fixture/runtime', prompt: 'runtime fixture prompt' });
  expect(h.exit).toEqual({ code: 0, signal: null });
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Session', exact: true }).click();
  await expect(page.locator('.x-srow', { has: page.locator('[data-field="folder"]', { hasText: /^runtime$/ }) }) /* XAIBO-PROD-693: the folder label */).toBeVisible({ timeout: 20_000 }); // the hooked session arrived
  expect(loose(run.dataDir)).toEqual([]);
});

// V1C-T03 (XAIBO-PROD-751; plan v1-C setup record B): the packaged MCP server (xaibo-mcp shim -> xaibo-mcp-server SEA), deployed into a
// data dir's integrations/bin as V1C-T09 will, answers the MCP handshake with no system Node on PATH; stdout is frames only, stderr empty.
test('packaged xaibo-mcp: runs through its shim without system Node; frames only on stdout', async ({ xaibo }) => {
  const data = mkdtempSync(path.join(xaibo.home, 'mcp-data-'));
  const bin = path.join(data, 'integrations', 'bin');
  mkdirSync(bin, { recursive: true, mode: 0o700 });
  for (const d of [data, path.dirname(bin), bin]) chmodSync(d, 0o700);
  for (const n of ['xaibo-mcp', 'xaibo-mcp-server']) { copyFileSync(path.join(HELPERS, n), path.join(bin, n)); chmodSync(path.join(bin, n), 0o755); }
  const input = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }].map((m) => JSON.stringify(m)).join('\n');
  // V1C-T04: the registered argv
  // XAIBO-PROD-793 (review r1 9): both helper runs under the audit (macOS sandbox-exec, Linux trace-launch.sh)
  const mcp = xaibo.audited(path.join(bin, 'xaibo-mcp'), ['--registration', '00000000-0000-4000-8000-000000000041']);
  const r = spawnSync(mcp.file, mcp.args, { env: { PATH: `${path.join(xaibo.home, 'bin')}:/usr/bin:/bin`, HOME: xaibo.home, ...mcp.env }, input: `${input}\n`, encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' }); // review M3: strace blocks SIGTERM
  expect(r.stderr).toBe('');
  expect(r.status).toBe(0);
  const f = r.stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: { protocolVersion?: string; tools?: unknown[] } });
  expect(f.map((x) => x.id)).toEqual([1, 2]);
  expect(f[0]!.result.protocolVersion).toBe('2025-11-25');
  expect(f[1]!.result.tools).toHaveLength(4);
  // the SEA's fatal startup path (no data dir from a shim): one fixed stderr line, nothing on stdout
  const server = xaibo.audited(path.join(bin, 'xaibo-mcp-server'), []);
  const fatal = spawnSync(server.file, server.args, { env: { PATH: '/usr/bin:/bin', HOME: xaibo.home, ...server.env }, input: '', encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' });
  expect([fatal.status, fatal.stdout, fatal.stderr]).toEqual([2, '', 'xaibo-mcp: data-dir\n']);
});
