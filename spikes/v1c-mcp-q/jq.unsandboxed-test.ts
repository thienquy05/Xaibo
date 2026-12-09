// V1C J-Q agy, Q-A (H1): the audited direct-client start end to end with the PACKAGED helper (npm run dist:mac) under one combined profile on
// a temp world: controls killed before and after, quiet baseline exits 1, the scoped grant lists sessions and answers exactly, the empty
// grant, an ungranted registration and a client whose grant was revoked after initialize are denied, every helper exits 0. Runs
// sandbox-exec: unsandboxed only (npm run spike:test:unsandboxed). Skips when the packaged helpers are missing.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGrants } from '../../src/mcp/grants.ts';
import { denyProfile } from '../shared/in-profile.ts';
import { ctx } from './block.ts';
import { audit, jfinish, jinit, jsnap } from './jq.ts';

const RES = join(import.meta.dirname, '..', '..', 'release', 'mac-arm64', 'Xaibo.app', 'Contents', 'Resources', 'bin');
const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

test('Q-A: audited direct client against the packaged helper (scoped, empty, ungranted, revoked after initialize)', { skip: !existsSync(join(RES, 'xaibo-mcp-server')) && 'packaged helpers missing (npm run dist:mac)' }, async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cjq-u-')));
  dirs.push(base);
  const p = join(base, 'profiles', 'agy-a');
  mkdirSync(join(p, 'home', '.gemini', 'config'), { recursive: true });
  mkdirSync(join(p, 'tmp'));
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  // an in-profile profile as the last --audit-net call leaves it: its network rules are replaced, never doubled
  writeFileSync(join(p, 'sandbox.sb'), denyProfile([{ path: join(base, 'denied'), file: false }]) + '(deny network-outbound (remote ip "*:*") (with send-signal SIGKILL))\n');
  const c = ctx({ XAIBO_V1CQ_RAW: join(base, 'raw'), XAIBO_V1CQ_PROFILES: join(base, 'profiles'), XAIBO_V1CQ_PROJECT: join(base, 'proj'), XAIBO_V1CQ_RESOURCES: RES });
  await jinit(c);
  jsnap(c);
  await audit(c);
  const raw = join(base, 'raw', 'jq', 'discover', 'agy');
  const a = JSON.parse(readFileSync(join(raw, 'audit.json'), 'utf8')), expected = JSON.parse(readFileSync(join(raw, 'expected.json'), 'utf8')).A;
  const ok = { code: 0, signal: null }, denied = { valid: true, list: true, refs: null, denied: true, exit: ok };
  assert.deepEqual(a, { before: { tcp: true, dns: true }, after: { tcp: true, dns: true }, quiet: true, revoked: true,
    scoped: { valid: true, list: true, refs: expected, denied: false, exit: ok }, empty: denied, ungranted: denied, revoke: denied });
  assert.equal(readFileSync(join(raw, 'audit-combined.sb'), 'utf8').split('\n').filter((l) => l.startsWith('(deny network-outbound')).length, 2);
  assert.deepEqual(readGrants(join(raw, 'data')), []);
  assert.equal(await jfinish(c), true);
});
