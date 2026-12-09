// V1C SG block record H r5 (H3-b): start A end to end with the PACKAGED helper (npm run dist:mac) under one combined profile on a temp
// world: TCP/DNS controls killed before and after, quiet baseline exits 1, the direct client lists tools, gets exactly the granted refs and
// the helper exits 0. Runs sandbox-exec: unsandboxed only (npm run spike:test:unsandboxed). Skips when the packaged helpers are missing.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { denyProfile } from '../shared/in-profile.ts';
import { ctx, finish, init, qAudit } from './block.ts';

const RES = join(import.meta.dirname, '..', '..', 'release', 'mac-arm64', 'Xaibo.app', 'Contents', 'Resources', 'bin');
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('start A: audited direct client against the packaged helper', { skip: !existsSync(join(RES, 'xaibo-mcp-server')) && 'packaged helpers missing (npm run dist:mac)' }, async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cq-u-')));
  dirs.push(base);
  const p = join(base, 'profiles', 'codex-a');
  mkdirSync(join(p, 'home', '.codex'), { recursive: true });
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  writeFileSync(join(p, 'sandbox.sb'), denyProfile([{ path: join(base, 'denied'), file: false }]));
  const c = ctx({ XAIBO_V1CQ_RAW: join(base, 'raw'), XAIBO_V1CQ_PROFILES: join(base, 'profiles'), XAIBO_V1CQ_PROJECT: join(base, 'proj'), XAIBO_V1CQ_RESOURCES: RES });
  await init(c, 'codex');
  await qAudit(c);
  const a = JSON.parse(readFileSync(join(base, 'raw', 'codex', 'audit.json'), 'utf8'));
  const expected = JSON.parse(readFileSync(join(base, 'raw', 'codex', 'expected.json'), 'utf8'));
  assert.deepEqual(a, { before: { tcp: true, dns: true }, after: { tcp: true, dns: true }, quiet: true, list: true, refs: expected, exit: { code: 0, signal: null } });
  await finish(c);
});
