// V1C-T03 (XAIBO-PROD-751; plan v1-C setup record B2, record A; security review 2026-12-08 #3-#5): the rolldown bundle of
// src/mcp/main.ts imports only allowlisted node: built-ins (no network, child process, vm or workers), carries no file-write or
// code-generation call, and the bundled server speaks MCP over real pipes with nothing on stderr; a bad data dir is one fixed line.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ALLOWED_IMPORTS, bundleMcp } from '../../../scripts/build-mcp.ts';

const built = bundleMcp();

test('the bundle imports only the allowlisted built-ins and has no write or codegen call', async () => {
  const { code, imports } = await built;
  assert.ok(imports.length > 0);
  for (const i of imports) assert.ok(ALLOWED_IMPORTS.includes(i), i);
  for (const m of ['http', 'https', 'http2', 'tls', 'dgram', 'dns', 'child_process', 'worker_threads', 'vm']) assert.equal(ALLOWED_IMPORTS.includes(`node:${m}`), false);
  // V1C-T06 (record D r3 section 3, M6): node:net only as a client of the validated Unix path: every connect is the { path } form,
  // never host/port, and nothing listens
  const connects = code.match(/\bconnect\(/g) ?? [];
  assert.ok(connects.length > 0, 'the live client is bundled');
  assert.equal((code.match(/\bconnect\(\{\s*path\b/g) ?? []).length, connects.length);
  assert.doesNotMatch(code, /\bcreateServer\b|\.listen\(|createConnection\b/);
  assert.doesNotMatch(code, /\b(writeFile|appendFile|createWriteStream|renameSync|unlinkSync|mkdirSync|rmSync)\b|new Function\(|\beval\(/);
  assert.doesNotMatch(code, /\bajv\b/i);
});

const REG = ['--registration', '00000000-0000-4000-8000-000000000041'];
function exec(file: string, input: string, env: Record<string, string>, args: string[] = REG) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const c = spawn(process.execPath, [file, ...args], { env: { PATH: '/usr/bin:/bin', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d: Buffer) => { stdout += d; });
    c.stderr.on('data', (d: Buffer) => { stderr += d; });
    c.on('error', reject);
    c.on('close', (code) => resolve({ code, stdout, stderr }));
    c.stdin.end(input);
  });
}

test('the bundled server speaks MCP over pipes; stderr stays empty', { timeout: 30_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'xaibo-mcp-bundle-'));
  const file = path.join(dir, 'xaibo-mcp.mjs');
  writeFileSync(file, (await built).code);
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'synthetic', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sessions', arguments: {} } },
  ].map((m) => JSON.stringify(m)).join('\n');
  const r = await exec(file, `${lines}\n`, { XAIBO_DATA_DIR: dir } /* NODE_OPTIONS: the SEA ignores it, the shim removes it (shim.test.ts) */);
  assert.equal(r.stderr, '');
  assert.equal(r.code, 0);
  const f = r.stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: number; result: Record<string, unknown> });
  assert.deepEqual(f.map((x) => x.id), [1, 2, 3]);
  assert.equal(f[0]!.result.protocolVersion, '2025-06-18');
  assert.equal((f[1]!.result.tools as unknown[]).length, 4); // control is never enabled from argv or env
  assert.equal(f[2]!.result.isError, true); // no grant file in the data dir (V1C-T04): denied before any read
  for (const bad of [{}, { XAIBO_DATA_DIR: 'relative/dir' }] as Record<string, string>[]) {
    const e = await exec(file, '', bad);
    assert.deepEqual([e.code, e.stdout, e.stderr], [2, '', 'xaibo-mcp: data-dir\n']);
  }
  // V1C-T04: exactly --registration <uuid>, else one fixed line before stdin is read
  for (const args of [[], ['--registration'], ['--registration', 'x'], [...REG, 'extra']]) {
    const e = await exec(file, '', { XAIBO_DATA_DIR: dir }, args);
    assert.deepEqual([e.code, e.stdout, e.stderr], [2, '', 'xaibo-mcp: argv\n'], args.join(' '));
  }
});
