// V1C J-Q agy: the jq collector on synthetic temp profiles only (env overrides; never ~/.xaibo-spike-profiles, the real repo .cache, a live
// agent, in-profile or guard.ts). The production route on a 0-byte and a {} pre-state (both removals in one run), the one file it writes,
// sole-source refusal, run-specific refs, unrelated changes judged before restoration, foreign refused, changed -> conflict kept, recover after a kill, credential files untouched, links refused, one run
// at a time, refused overrides in the live CLI, and the reduce path. Q-A (sandbox-exec + the packaged helper): jq.unsandboxed-test.ts.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpCommand } from '../../src/service/integrations/mcp.ts';
import { readGrants } from '../../src/mcp/grants.ts';
import { ctx, type Ctx } from './block.ts';
import { dactive, djournal, done, lAllow, lPrompt, version } from './discover.ts';
import { evaluateJQ } from './jq-criteria.ts';
import { changed, foreign, install, jfinish, jinit, jload, jqCtx, jsnap, listed, optsOf, remove, removeOther, restore, untouched } from './jq.ts';
import { snapD } from './discover.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const SETTINGS = JSON.stringify({ colorScheme: 'dark', permissions: { allow: ['view_file(*)'] } }), HOOKS = JSON.stringify({ hooks: {} });
function world(pre: string | null = ''): Ctx & { base: string; home: string; cfg: string } {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cjq-')));
  dirs.push(base);
  const profiles = join(base, 'profiles'), res = join(base, 'res'), p = join(profiles, 'agy-a'), home = join(p, 'home');
  mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
  mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true });
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  writeFileSync(join(p, 'versions.log'), 'd\tagy 1.5.6\tagy 1.5.6\n');
  writeFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), SETTINGS);
  writeFileSync(join(home, '.gemini', 'config', 'hooks.json'), HOOKS);
  if (pre !== null) writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), pre);
  mkdirSync(res);
  for (const h of ['xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(res, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const c = ctx({ XAIBO_V1CQ_RAW: join(base, 'raw'), XAIBO_V1CQ_PROFILES: profiles, XAIBO_V1CQ_PROJECT: join(base, 'proj'), XAIBO_V1CQ_RESOURCES: res });
  return { ...c, base, home, cfg: join(home, '.gemini', 'config', 'mcp_config.json') };
}
const jf = (w: Ctx, f: string) => join(w.raw, 'jq', 'discover', 'agy', f);
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const data = (w: Ctx) => join(w.raw, 'jq', 'discover', 'agy', 'data');
const env = (refs: string[]) => JSON.stringify({ items: refs.map((ref) => ({ ref })) });
const st = (state: string, info: Record<string, unknown> = {}) => JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'c1', step_index: 2, state, step_type: 'tool',
  tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'xaibo', ToolName: 'sessions' }, ...info } } });
async function started(w: Ctx) {
  await jinit(w);
  version(jqCtx(w), 'agy', 'a', 'pre');
  jsnap(w);
}

test('the whole sequence on a 0-byte file (agy-a today): one file written, 0 bytes back, foreign refused, changed kept, restore, reduce', async () => {
  const w = world('');
  await started(w);
  install(w);
  const id = djournal(jqCtx(w), 'agy').ids.agy!;
  assert.deepEqual(json(w.cfg), { mcpServers: { xaibo: { command: mcpCommand(data(w)), args: ['--registration', id] } } });
  const i = json(jf(w, 'install.json')), l = json(jf(w, 'l-agy.json'));
  assert.deepEqual([i.offer, i.registered, i.exact, i.othersKept, i.soleGrant, i.changes], ['absent', 'yes', true, true, true, [{ tree: 'home', rel: '.gemini/config/mcp_config.json', kind: 'modified' }]]);
  assert.deepEqual([l.sole, l.hits.length, l.hits[0].command, l.hits[0].args], [true, 1, true, true]); // sole source before, exactly ours after
  assert.equal(readFileSync(join(w.home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'), SETTINGS);
  assert.equal(readFileSync(join(w.home, '.gemini', 'config', 'hooks.json'), 'utf8'), HOOKS);
  assert.ok(readGrants(data(w))!.some((g) => g.id === id && g.client.agent === 'agy' && g.sessions !== null));
  writeFileSync(jf(w, 'agy-list.out'), 'xaibo: ' + mcpCommand(data(w)) + ' --registration ' + id + '\n');
  listed(w, 'list', 0);
  const refs = json(jf(w, 'expected.json')).A as string[];
  writeFileSync(jf(w, 'agy-p1.out'), [st('ACTIVE'), st('ERROR', { error: { message: 'permission check failed for mcp xaibo/sessions' } })].join('\n'));
  writeFileSync(jf(w, 'agy-p1-launched.json'), JSON.stringify({ samples: 3, ids: [id] }));
  lPrompt(jqCtx(w), 'agy', 'agy', 'p1', 0);
  lAllow(jqCtx(w), 'agy', 'agy'); // the disposable allowance only after the blocked first stream
  assert.deepEqual(json(join(w.home, '.gemini', 'antigravity-cli', 'settings.json')).permissions.allow, ['view_file(*)', 'mcp(xaibo/sessions)']);
  writeFileSync(jf(w, 'agy-p2.out'), [st('ACTIVE'), st('DONE', { output: env(refs) })].join('\n'));
  writeFileSync(jf(w, 'agy-p2-launched.json'), JSON.stringify({ samples: 3, ids: [id] }));
  lPrompt(jqCtx(w), 'agy', 'agy', 'p2', 0);
  remove(w);
  assert.equal(readFileSync(w.cfg).length, 0); // byte-identical: the 0-byte file comes back
  assert.deepEqual(json(jf(w, 'removal.json')), { pre: 'zero-byte', conflicts: 0, bytesEqual: true, grantGone: true, recordGone: true, untouched: true });
  writeFileSync(jf(w, 'agy-list2.out'), 'No MCP servers configured.\n');
  listed(w, 'unlisted', 0);
  removeOther(w); // the {} pre-state through the production route, then the 0-byte file back (the original covers zero-byte)
  assert.equal(existsSync(jf(w, 'removal-zero-byte.json')), false);
  assert.deepEqual(json(jf(w, 'removal-empty-object.json')), { pre: 'empty-object', registered: 'yes', conflicts: 0, bytesEqual: true, grantGone: true, recordGone: true, untouched: true, restored: true });
  assert.equal(readFileSync(w.cfg).length, 0);
  foreign(w);
  assert.deepEqual(json(jf(w, 'foreign.json')), { offer: 'conflict', refused: 'existing', unchanged: true, restored: true, untouched: true });
  assert.equal(readFileSync(w.cfg).length, 0);
  changed(w);
  assert.deepEqual(json(jf(w, 'changed.json')), { conflict: true, kept: true, grantGone: true, restored: true, untouched: true });
  assert.equal(readFileSync(w.cfg).length, 0);
  assert.deepEqual(readGrants(data(w))!.map((g) => g.id), []);
  restore(w);
  assert.equal(readFileSync(join(w.home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'), SETTINGS); // the allowance is gone again
  version(jqCtx(w), 'agy', 'a', 'post');
  done(jqCtx(w), 'agy');
  assert.equal(await jfinish(w), true);
  assert.equal(dactive(jqCtx(w)), null);
  assert.equal(existsSync(data(w)), false);
  const rows = evaluateJQ({ ...jload(w)!, guards: { 'jq-agy': 'MATCH' } });
  const r = (k: string) => { const x = rows.find((y) => y.criterion === k)!; return x.result + ':' + x.reason; };
  assert.deepEqual(['version', 'Q-I', 'Q-L', 'Q-P1', 'Q-P2', 'Q-Ls', 'Q-R0', 'Q-R-zero-byte', 'Q-R-empty-object', 'Q-F', 'Q-X', 'Q-K'].map(r), ['verified:pinned', 'verified:one-file-exact-entry', 'verified:entry-listed',
    'verified:required', 'verified:exact-answer', 'verified:launched-own', 'verified:byte-identical-zero-byte', 'verified:byte-identical-original', 'verified:byte-identical-spike-set', 'verified:refused-unchanged',
    'verified:conflict-kept-revoked', 'verified:kept']);
  assert.deepEqual([r('Q-A-call'), r('pass')], ['not-run:no-audit', 'negative:Q-A-list']); // Q-A: jq.unsandboxed-test.ts
});

test('an original with another server and unrelated keys: only the entry added, removal byte-identical, both spike-set pre-states run', async () => {
  const pre = JSON.stringify({ mcpServers: { other: { command: '/bin/echo' } }, theme: 1 }, null, 4) + '\n';
  const w = world(pre);
  await started(w);
  install(w);
  const d = json(w.cfg);
  assert.deepEqual([Object.keys(d.mcpServers).sort(), d.theme], [['other', 'xaibo'], 1]);
  assert.deepEqual([json(jf(w, 'install.json')).exact, json(jf(w, 'install.json')).othersKept], [true, true]);
  remove(w);
  assert.equal(readFileSync(w.cfg, 'utf8'), pre);
  removeOther(w); // fix-check #3: an original that is neither runs both spike-set cases
  const z = json(jf(w, 'removal-zero-byte.json')), e = json(jf(w, 'removal-empty-object.json'));
  assert.deepEqual([json(jf(w, 'removal.json')).pre, z.pre, z.bytesEqual, z.untouched, z.restored, e.pre, e.bytesEqual, e.untouched, e.restored], ['other', 'zero-byte', true, true, true, 'empty-object', true, true, true]);
  assert.equal(readFileSync(w.cfg, 'utf8'), pre);
  assert.deepEqual(readGrants(data(w))!.map((g) => g.id), []);
  const rows = evaluateJQ({ ...jload(w)!, recovered: false });
  assert.deepEqual(['Q-R-zero-byte', 'Q-R-empty-object'].map((k) => rows.find((x) => x.criterion === k)!.reason), ['byte-identical-spike-set', 'byte-identical-spike-set']);
  await jfinish(w, true);
});

test('refusals before any change: version not under test, an existing xaibo entry (sole source), no config folder, a link at the config folder', async () => {
  const w = world();
  await started(w);
  writeFileSync(jf(w, 'version-a-pre.json'), JSON.stringify({ version: '1.5.7' }));
  assert.throws(() => install(w), /not the one under test/);
  assert.equal(readFileSync(w.cfg).length, 0);
  await jfinish(w, true);
  const w2 = world(JSON.stringify({ mcpServers: { xaibo: { command: '/usr/bin/true' } } }));
  await started(w2);
  assert.throws(() => install(w2), /competing xaibo registration/); // the sole-source scan runs before the offer (which would say conflict)
  assert.equal(json(jf(w2, 'l-agy.json')).sole, false);
  assert.deepEqual(readGrants(data(w2)) ?? [], []);
  await jfinish(w2, true);
  const w3 = world();
  rmSync(join(w3.home, '.gemini', 'config'), { recursive: true });
  await started(w3);
  assert.throws(() => install(w3), /no .gemini\/config folder/);
  await jfinish(w3, true);
  const w4 = world();
  mkdirSync(join(w4.base, 'elsewhere'));
  rmSync(join(w4.home, '.gemini', 'config'), { recursive: true });
  symlinkSync(join(w4.base, 'elsewhere'), join(w4.home, '.gemini', 'config'));
  await jinit(w4);
  assert.throws(() => optsOf(jqCtx(w4)), /symbolic link/);
  assert.throws(() => jsnap(w4), /symbolic link or special file/); // a link in the checked home refuses before any backup
  assert.equal(existsSync(jf(w4, 'backup-l')), false);
});

test('recover after a simulated kill: after install, and with a foreign entry written mid-case; grants gone, credential files untouched', async () => {
  const w = world();
  writeFileSync(join(w.home, '.gemini', 'oauth_creds.json'), 'secret-1');
  await started(w);
  assert.equal(existsSync(join(jf(w, 'backup-l'), 'home', '.gemini', 'oauth_creds.json')), false); // never copied
  assert.ok(readdirSync(join(jf(w, 'backup-l'), 'home', '.gemini', 'config')).includes('mcp_config.json'));
  install(w);
  writeFileSync(join(w.home, '.gemini', 'oauth_creds.json'), 'secret-2'); // agy refreshed its sign-in during the run
  assert.equal(await jfinish(w, true), true); // run.sh recover, after its fail-closed waits
  assert.equal(readFileSync(w.cfg).length, 0);
  assert.equal(readFileSync(join(w.home, '.gemini', 'oauth_creds.json'), 'utf8'), 'secret-2'); // never overwritten
  const j = djournal(jqCtx(w), 'agy');
  assert.deepEqual([j.recovered, j.emergency, j.credentialChanged], [true, true, true]);
  assert.equal(existsSync(data(w)), false);
  assert.deepEqual(evaluateJQ(jload(w)!).map((r) => r.reason), ['recovered']);
  const w2 = world();
  await started(w2);
  install(w2);
  remove(w2);
  writeFileSync(w2.cfg, '{"mcpServers":{"xaibo":{"command":"/usr/bin/true","args":[]}}}'); // killed after foreign-written
  assert.equal(await jfinish(w2, true), true);
  assert.equal(readFileSync(w2.cfg).length, 0);
});

test('review #3: refs are run-specific; a competing xaibo registration anywhere agy reads refuses install before any change', async () => {
  const w = world();
  await started(w);
  const exp = json(jf(w, 'expected.json')) as Record<string, string[]>;
  assert.deepEqual([exp.A!.length, exp.B!.length, exp.C!.length], [2, 1, 1]);
  assert.ok(Object.values(exp).flat().every((r) => /^s\d{9}$/.test(r) && Number(r.slice(1)) > 100_000_000)); // never the fixture's s1, s2
  await jfinish(w, true);
  const w2 = world();
  writeFileSync(join(w2.home, '.gemini', 'antigravity-cli', 'settings.json'), JSON.stringify({ mcpServers: { xaibo: { command: '/usr/bin/true' } } }));
  await started(w2);
  assert.throws(() => install(w2), /competing xaibo registration/);
  assert.equal(readFileSync(w2.cfg).length, 0);
  assert.deepEqual(readGrants(data(w2)) ?? [], []);
  assert.equal(evaluateJQ({ ...jload(w2)!, recovered: false }).find((r) => r.criterion === 'Q-I')!.reason, 'not-sole');
  await jfinish(w2, true);
  const w3 = world();
  writeFileSync(join(w3.base, '.mcp.json'), JSON.stringify({ mcpServers: { xaibo: {} } })); // project-level, above the project
  await started(w3);
  assert.throws(() => install(w3), /competing xaibo registration/);
  await jfinish(w3, true);
});

test('review #1: unrelated changes are judged around the operation, before any restoration: only /mcpServers/xaibo may differ', async () => {
  const w = world(JSON.stringify({ mcpServers: { other: {} }, theme: 1 }));
  await started(w);
  const k = jqCtx(w), hooks = join(w.home, '.gemini', 'config', 'hooks.json'), op = (f: () => void) => { snapD(k, 'agy', 'a', 'ta'); f(); snapD(k, 'agy', 'a', 'tb'); return untouched(k, 'ta', 'tb'); };
  assert.equal(op(() => writeFileSync(w.cfg, JSON.stringify({ mcpServers: { other: {}, xaibo: { command: 'x' } }, theme: 1 }))), true);
  assert.equal(op(() => writeFileSync(w.cfg, JSON.stringify({ mcpServers: { other: {} }, theme: 1 }))), true);
  assert.equal(op(() => writeFileSync(w.cfg, JSON.stringify({ mcpServers: { xaibo: {} }, theme: 1 }))), false); // another server lost
  assert.equal(op(() => writeFileSync(w.cfg, JSON.stringify({ mcpServers: { other: {} }, theme: 2 }))), false); // an unrelated key
  assert.equal(op(() => writeFileSync(hooks, '{"hooks":{"x":1}}')), false); // hooks.json damaged
  assert.equal(op(() => writeFileSync(join(w.project, 'stray'), 'x')), false); // a project write
  assert.equal(op(() => writeFileSync(join(w.home, '.gemini', 'oauth_creds.json'), 'tok')), true); // credential-named: its own row
  await jfinish(w, true);
  assert.equal(readFileSync(hooks, 'utf8'), HOOKS); // restoration stays cleanup only
});

test('one run at a time; the live CLI refuses test overrides', async () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'jq.ts'), 'active'], { env: { ...process.env, XAIBO_V1CQ_RAW: '/tmp/x' }, encoding: 'utf8' });
  assert.deepEqual([r.status, /refused in the live block/.test(r.stderr)], [3, true]);
  const w = world();
  mkdirSync(join(w.raw, 'discover'), { recursive: true });
  writeFileSync(join(w.raw, 'discover', 'active'), 'gemini'); // a discover part still active
  await assert.rejects(jinit(w), /did not finish/);
  const w2 = world();
  mkdirSync(w2.raw, { recursive: true });
  writeFileSync(join(w2.raw, 'active'), 'codex'); // a block part still active
  await assert.rejects(jinit(w2), /did not finish/);
  const w3 = world();
  await jinit(w3);
  await assert.rejects(jinit(w3), /did not finish/);
  assert.equal(await jfinish(w3, true), true);
  await assert.rejects(jinit(w3), /earlier jq raw dir/);
  assert.throws(() => install(world()), /no journal/);
});
