// V1C record K r2.1 (J-D discovery): the discover collector on synthetic temp profiles only (env overrides; never ~/.xaibo-spike-profiles,
// the real repo .cache, a live agent, in-profile or guard.ts). Step R round trip and restore, credential-file stop, sole-source refusal,
// Gemini placement and precedence setup, Claude C2 plugin dir shapes, argv builders, confinement, recovery and the reduce path.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpCommand } from '../../src/service/integrations/mcp.ts';
import { readGrants } from '../../src/mcp/grants.ts';
import { PROMPT_C, ctx, put, type Ctx } from './block.ts';
import { PINNED, evaluateDiscover, type DAgent } from './discover-criteria.ts';
import { PROMPT_CN, argvFor, callD, dactive, lAllow, dfinish, dinit, djournal, dload, done, launchedIds, lBlocked, lCheck, lEnd, lGrant, lOp, lPlace, lPlan, lPrompt, lProbe, lSnap, lSole,
  market, rOp, rRestore, rSnap, waitsup } from './discover.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const FREEZE = { general: { enableAutoUpdate: false } };
function mkProfile(profiles: string, a: string, slot: string): string {
  const p = join(profiles, a + '-' + slot);
  mkdirSync(join(p, 'home'), { recursive: true });
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  writeFileSync(join(p, 'versions.log'), 'd\tx ' + PINNED[a as DAgent] + '\tx ' + PINNED[a as DAgent] + '\n');
  return join(p, 'home');
}
function world(): Ctx & { base: string; home: (a: string, slot?: string) => string } {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cd-')));
  dirs.push(base);
  const profiles = join(base, 'profiles'), res = join(base, 'res');
  for (const a of ['gemini', 'agy', 'claude']) mkProfile(profiles, a, 'a');
  mkdirSync(join(profiles, 'gemini-a', 'home', '.gemini'), { recursive: true });
  writeFileSync(join(profiles, 'gemini-a', 'home', '.gemini', 'settings.json'), JSON.stringify(FREEZE));
  mkdirSync(res);
  for (const h of ['xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(res, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const c = ctx({ XAIBO_V1CQ_RAW: join(base, 'raw'), XAIBO_V1CQ_PROFILES: profiles, XAIBO_V1CQ_PROJECT: join(base, 'proj'), XAIBO_V1CQ_RESOURCES: res });
  return { ...c, base, home: (a, slot = 'a') => join(profiles, a + '-' + slot, 'home') };
}
const shim = (w: Ctx, a: string) => mcpCommand(join(w.raw, 'discover', a, 'data'));
const dfile = (w: Ctx, a: string, f: string) => join(w.raw, 'discover', a, f);
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const env = (refs: string[]) => JSON.stringify({ items: refs.map((ref) => ({ ref })) });

test('step R (Gemini, default layout): reference write, key diff, entry types, removal residue, restore to S0', async () => {
  const w = world();
  await dinit(w, 'gemini');
  const home = mkProfile(w.profiles, 'gemini', 'b'); // in-profile creates the fresh profile after init
  mkdirSync(join(home, '.gemini'));
  const f = join(home, '.gemini', 'settings.json');
  writeFileSync(f, JSON.stringify(FREEZE));
  const orig = readFileSync(f);
  rSnap(w, 'gemini', 'default');
  const id = djournal(w, 'gemini').ids['r-default']!;
  writeFileSync(f, JSON.stringify({ ...FREEZE, mcpServers: { xaibo: { command: shim(w, 'gemini'), args: ['--registration', id] } } }));
  writeFileSync(f + '.bak', 'x');
  rOp(w, 'gemini', 'default', 'add', 0);
  const r = json(dfile(w, 'gemini', 'r-default.json'));
  assert.deepEqual(r.add.changes.map((x: { rel: string; kind: string }) => x.rel + ':' + x.kind).sort(), ['.gemini/settings.json.bak:added', '.gemini/settings.json:modified']);
  assert.deepEqual(r.add.keys[0].diff.added, ['/mcpServers/xaibo/command', '/mcpServers/xaibo/args/0', '/mcpServers/xaibo/args/1']);
  assert.deepEqual([r.hits.length, r.hits[0].command, r.hits[0].args, r.hits[0].env, r.hits[0].types], [1, true, true, false, ['command:string', 'args:array']]);
  writeFileSync(f, JSON.stringify({ ...FREEZE, mcpServers: {} }));
  rOp(w, 'gemini', 'default', 'remove', 0);
  assert.equal(json(dfile(w, 'gemini', 'r-default.json')).remove.equalS0, false);
  rRestore(w, 'gemini', 'default');
  assert.ok(readFileSync(f).equals(orig));
  assert.equal(existsSync(f + '.bak'), false);
  assert.equal(djournal(w, 'gemini').rOpen, undefined);
  assert.ok(existsSync(join(w.profiles, 'gemini-b', '.xaibo-v1cq-discover')));
  const rows = evaluateDiscover({ ...dload(w, 'gemini')!, recovered: false });
  assert.deepEqual(['D-W', 'D-K', 'D-T', 'D-B', 'D-U'].map((k) => rows.find((x) => x.criterion === k)!.reason), ['one-file', 'only-entry-added', 'no-env-no-trust', 'backup-created', 'residue']);
});

test('step R refuses an existing b profile this part did not create, and a b profile with sign-in state', async () => {
  const w = world();
  mkProfile(w.profiles, 'gemini', 'b');
  await assert.rejects(dinit(w, 'gemini'), /not created by this part/);
  const w2 = world();
  await dinit(w2, 'gemini');
  const home = mkProfile(w2.profiles, 'gemini', 'b');
  mkdirSync(join(home, '.gemini'));
  writeFileSync(join(home, '.gemini', 'oauth_creds.json'), '{}');
  assert.throws(() => rSnap(w2, 'gemini', 'default'), /without sign-in state/);
  assert.equal(djournal(w2, 'gemini').rOpen, undefined);
});

test('restore (record K amendment, review #2): credential files are never copied, overwritten or deleted, nor their directories, even in unwalked additions; reported, not a stop', async () => {
  const w = world(), home = w.home('gemini'), g = join(home, '.gemini');
  writeFileSync(join(g, 'gemini-credentials.json'), 'secret-1');
  await dinit(w, 'gemini');
  lSnap(w, 'gemini');
  assert.equal(existsSync(join(w.raw, 'discover', 'gemini', 'backup-l', 'home', '.gemini', 'gemini-credentials.json')), false); // never copied
  writeFileSync(join(g, 'settings.json'), '{"changed":true}');
  writeFileSync(join(g, 'gemini-credentials.json'), 'secret-2');
  mkdirSync(join(g, 'tmp', 'chats'), { recursive: true });
  writeFileSync(join(g, 'tmp', 'chats', 'x.json'), '{}');
  mkdirSync(join(home, 'newdir', 'deep'), { recursive: true }); // outside .gemini: the home is walked at its top level only
  writeFileSync(join(home, 'newdir', 'deep', 'token'), 't');
  writeFileSync(join(home, 'newdir', 'other.txt'), 'o');
  mkdirSync(join(home, 'plain'));
  writeFileSync(join(home, 'plain', 'x'), 'x');
  lEnd(w, 'gemini', 'dot-gemini');
  assert.equal(readFileSync(join(g, 'settings.json'), 'utf8'), JSON.stringify(FREEZE));
  assert.equal(readFileSync(join(g, 'gemini-credentials.json'), 'utf8'), 'secret-2');
  assert.equal(existsSync(join(g, 'tmp')), false);
  assert.equal(readFileSync(join(home, 'newdir', 'deep', 'token'), 'utf8'), 't'); // kept with its directories
  assert.equal(existsSync(join(home, 'newdir', 'other.txt')), false);
  assert.equal(existsSync(join(home, 'plain')), false);
  assert.equal(djournal(w, 'gemini').credentialChanged, true);
  const rows = evaluateDiscover({ ...dload(w, 'gemini')!, recovered: false });
  assert.deepEqual(rows.filter((r) => r.criterion === 'credential-changed').map((r) => r.reason), ['yes']);
  symlinkSync('/etc/hosts', join(g, 'oauth_creds.json')); // a credential-named link: the type check stays
  assert.throws(() => lEnd(w, 'gemini', 'dot-gemini'), /not a regular file/);
  rmSync(join(g, 'oauth_creds.json'));
  assert.equal(dfinish(w, true), true);
  assert.equal(dactive(w), null);
});

test('finish always restores and verifies after the last supervised call, also after done (review #3)', async () => {
  const w = world();
  await dinit(w, 'gemini');
  const bhome = mkProfile(w.profiles, 'gemini', 'b');
  rSnap(w, 'gemini', 'default');
  rRestore(w, 'gemini', 'default');
  writeFileSync(join(bhome, 'after-version.json'), '{}'); // a final version call on the b profile
  lSnap(w, 'gemini');
  lEnd(w, 'gemini', 'dot-gemini');
  writeFileSync(join(w.home('gemini'), '.gemini', 'settings.json'), '{"by":"final call"}');
  done(w, 'gemini');
  assert.equal(dfinish(w), true);
  assert.equal(readFileSync(join(w.home('gemini'), '.gemini', 'settings.json'), 'utf8'), JSON.stringify(FREEZE));
  assert.equal(existsSync(join(bhome, 'after-version.json')), false);
  assert.equal(djournal(w, 'gemini').emergency, undefined); // a finished run's final restore is not an emergency
});

test('sole source [L3]: an existing entry, a plugin marker or a project-level registration refuses the step', async () => {
  const w = world();
  await dinit(w, 'gemini');
  lSnap(w, 'gemini');
  lSole(w, 'gemini', 'dot-gemini');
  assert.equal(json(dfile(w, 'gemini', 'l-dot-gemini.json')).sole, true);
  writeFileSync(join(w.home('gemini'), 'settings.json'), JSON.stringify({ mcpServers: { xaibo: { command: '/usr/bin/true' } } }));
  assert.throws(() => lSole(w, 'gemini', 'cli-root'), /step is refused/);
  assert.equal(json(dfile(w, 'gemini', 'l-cli-root.json')).sole, false);
  const w2 = world();
  writeFileSync(join(w2.base, '.mcp.json'), JSON.stringify({ mcpServers: { xaibo: {} } })); // project-level, above the project, under its trusted ancestor
  await dinit(w2, 'agy');
  lSnap(w2, 'agy');
  assert.throws(() => lSole(w2, 'agy', 'agy'), /step is refused/);
  const w4 = world();
  writeFileSync(join(w4.home('gemini'), '.gemini', 'settings.json'), '{ // a comment: not JSON');
  await dinit(w4, 'gemini');
  lSnap(w4, 'gemini');
  assert.throws(() => lSole(w4, 'gemini', 'dot-gemini'), /cannot be completely read/); // review #7: fail closed
  assert.equal(json(dfile(w4, 'gemini', 'l-dot-gemini.json')).sole, false);
  const w5 = world();
  writeFileSync(join(w5.home('gemini'), 'settings.json'), JSON.stringify({ pad: 'x'.repeat(17 << 20) }));
  await dinit(w5, 'gemini');
  lSnap(w5, 'gemini');
  assert.throws(() => lSole(w5, 'gemini', 'dot-gemini'), /cannot be completely read/);
  const w6 = world(); // agy's own empty mcp_config.json (0 bytes) is no entry; whitespace is still not JSON and refuses
  mkdirSync(join(w6.home('agy'), '.gemini', 'config'), { recursive: true });
  writeFileSync(join(w6.home('agy'), '.gemini', 'config', 'mcp_config.json'), '');
  await dinit(w6, 'agy');
  lSnap(w6, 'agy');
  lSole(w6, 'agy', 'agy');
  assert.equal(json(dfile(w6, 'agy', 'l-agy.json')).sole, true);
  writeFileSync(join(w6.home('agy'), '.gemini', 'config', 'mcp_config.json'), ' \n');
  assert.throws(() => lSole(w6, 'agy', 'agy'), /cannot be completely read/);
  const w3 = world();
  mkdirSync(join(w3.home('claude'), '.claude', 'plugins'), { recursive: true });
  writeFileSync(join(w3.home('claude'), '.claude', 'plugins', 'known_marketplaces.json'), JSON.stringify({ xaibo: { source: {} } }));
  await dinit(w3, 'claude');
  lSnap(w3, 'claude');
  assert.throws(() => lSole(w3, 'claude', 'mcp-json'), /step is refused/);
});

test('agy allowance (record K amendment): the settings rule only after a blocked xaibo/sessions stream, once, never through a link; l-end restores', async () => {
  const w = world();
  const dir = join(w.home('agy'), '.gemini', 'antigravity-cli'), f = join(dir, 'settings.json');
  mkdirSync(dir, { recursive: true });
  writeFileSync(f, JSON.stringify({ colorScheme: 'dark', permissions: { allow: ['view_file(*)'] } }));
  const orig = readFileSync(f);
  await dinit(w, 'agy');
  lSnap(w, 'agy');
  assert.throws(() => lAllow(w, 'agy', 'agy'), /no blocked first stream/);
  assert.throws(() => argvFor(w, 'agy', 'prompt-allow', 'agy'), /l-allow first/);
  const C = '00000000-0000-4000-8000-0000000000c1', st = (state: string, extra = {}) => JSON.stringify({ event: 'step_update', step_update: { conversation_id: C, step_index: 4, state, step_type: 'tool',
    tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'xaibo', ToolName: 'sessions' }, ...extra } } });
  writeFileSync(dfile(w, 'agy', 'agy-p1.out'), [st('ACTIVE'), st('ERROR', { error: { message: 'permission check failed: user denied permission for mcp(xaibo/sessions)' } })].join('\n'));
  assert.throws(() => lAllow(w, 'gemini', 'agy'), /./);
  lAllow(w, 'agy', 'agy');
  assert.deepEqual(json(f), { colorScheme: 'dark', permissions: { allow: ['view_file(*)', 'mcp(xaibo/sessions)'] } });
  assert.equal(argvFor(w, 'agy', 'prompt-allow', 'agy').includes('--dangerously-skip-permissions'), false);
  writeFileSync(dfile(w, 'agy', 'agy-p2.out'), '');
  assert.throws(() => lAllow(w, 'agy', 'agy'), /allowance run is spent/);
  lEnd(w, 'agy', 'agy');
  assert.deepEqual(readFileSync(f), orig);
  const w2 = world(); // a link at the settings path is never written through
  const d2 = join(w2.home('agy'), '.gemini', 'antigravity-cli');
  mkdirSync(d2, { recursive: true });
  await dinit(w2, 'agy');
  lSnap(w2, 'agy');
  writeFileSync(dfile(w2, 'agy', 'agy-p1.out'), [st('ACTIVE'), st('ERROR', { error: { message: 'user denied permission' } })].join('\n'));
  symlinkSync(join(w2.base, 'elsewhere.json'), join(d2, 'settings.json'));
  assert.throws(() => lAllow(w2, 'agy', 'agy'));
  assert.equal(existsSync(join(w2.base, 'elsewhere.json')), false);
});

test('Gemini: plan from step R, placement and exact check per candidate; the precedence probe gives every candidate its own id and grant', async () => {
  const w = world();
  await dinit(w, 'gemini');
  const bhome = mkProfile(w.profiles, 'gemini', 'b');
  rSnap(w, 'gemini', 'default');
  mkdirSync(join(bhome, '.gemini'));
  writeFileSync(join(bhome, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { xaibo: { command: 'x', args: [] } } }));
  rOp(w, 'gemini', 'default', 'add', 0);
  rRestore(w, 'gemini', 'default');
  assert.deepEqual([lPlan(w, 'dot-gemini'), lPlan(w, 'cli-root')], ['agent', 'place']);
  lSnap(w, 'gemini');
  lSole(w, 'gemini', 'cli-root');
  const id = lGrant(w, 'gemini', 'cli-root');
  lPlace(w, 'cli-root');
  lCheck(w, 'gemini', 'cli-root');
  const l = json(dfile(w, 'gemini', 'l-cli-root.json'));
  const exp = json(dfile(w, 'gemini', 'expected.json')) as Record<string, string[]>;
  assert.deepEqual([l.hits.length, l.hits[0].rel, l.hits[0].command, l.hits[0].args, l.expected, l.refs], [1, 'settings.json', true, true, { tree: 'home', rel: 'settings.json' }, exp.B]);
  assert.deepEqual([exp.A.length, exp.B.length, exp.C.length], [2, 1, 1]);
  assert.deepEqual(json(join(w.home('gemini'), 'settings.json')).mcpServers.xaibo, { command: shim(w, 'gemini'), args: ['--registration', id] });
  lEnd(w, 'gemini', 'cli-root');
  assert.equal(existsSync(join(w.home('gemini'), 'settings.json')), false);
  assert.deepEqual(readGrants(join(w.raw, 'discover', 'gemini', 'data')) ?? [], []);
  lProbe(w);
  const ids = json(dfile(w, 'gemini', 'l-probe.json')).ids as Record<string, string>;
  assert.deepEqual(Object.keys(ids).sort(), ['home:.gemini/settings.json', 'home:settings.json']);
  assert.notEqual(ids['home:.gemini/settings.json'], ids['home:settings.json']);
  assert.deepEqual(json(dfile(w, 'gemini', 'l-probe.json')).cands, { 'home:.gemini/settings.json': exp.A, 'home:settings.json': exp.B }); // review #6: a distinct scope each
  const scopes = (readGrants(join(w.raw, 'discover', 'gemini', 'data')) ?? []).map((g) => JSON.stringify(g.sessions));
  assert.equal(new Set(scopes).size, 2);
  assert.equal(json(join(w.home('gemini'), '.gemini', 'settings.json')).mcpServers.xaibo.args[1], ids['home:.gemini/settings.json']);
  assert.equal(json(join(w.home('gemini'), '.gemini', 'settings.json')).general.enableAutoUpdate, false); // unrelated keys kept
  assert.equal(json(join(w.home('gemini'), 'settings.json')).mcpServers.xaibo.args[1], ids['home:settings.json']);
  assert.deepEqual((readGrants(join(w.raw, 'discover', 'gemini', 'data')) ?? []).map((g) => g.id).sort(), Object.values(ids).sort());
  lEnd(w, 'gemini', 'probe');
  assert.equal(readFileSync(join(w.home('gemini'), '.gemini', 'settings.json'), 'utf8'), JSON.stringify(FREEZE));
});

test('Claude C2 plugin dir: marketplace xaibo, plugin xaibo-mcp, exactly one declaration shape per trial', async () => {
  const w = world();
  await dinit(w, 'claude');
  lSnap(w, 'claude');
  const id = lGrant(w, 'claude', 'mcp-json'), id2 = lGrant(w, 'claude', 'plugin-json');
  const m = join(w.raw, 'discover', 'claude', 'data', 'integrations', 'claude-market');
  market(w, 'mcp-json');
  const mk = json(join(m, '.claude-plugin', 'marketplace.json'));
  assert.deepEqual([mk.name, mk.plugins.map((p: { name: string; source: string }) => p.name + '@' + p.source)], ['xaibo', ['xaibo-mcp@./xaibo-mcp']]);
  assert.equal(json(join(m, 'xaibo-mcp', '.claude-plugin', 'plugin.json')).mcpServers, undefined);
  assert.deepEqual(json(join(m, 'xaibo-mcp', '.mcp.json')), { mcpServers: { xaibo: { command: shim(w, 'claude'), args: ['--registration', id] } } });
  market(w, 'plugin-json');
  assert.equal(existsSync(join(m, 'xaibo-mcp', '.mcp.json')), false);
  assert.deepEqual(json(join(m, 'xaibo-mcp', '.claude-plugin', 'plugin.json')).mcpServers, { xaibo: { command: shim(w, 'claude'), args: ['--registration', id2] } });
  assert.deepEqual(readdirSync(join(m, 'xaibo-mcp')).sort(), ['.claude-plugin']);
});

const FORBIDDEN = ['--settings', '--mcp-config', '--yolo', '-y', '--dangerously-skip-permissions', '--mode', '--approval-mode', '--permission-mode'];
test('argv: exact agent commands, no injected config or bypass flag; the allowance only from a blocked first stream, within budget', async () => {
  const w = world(), tail = (xs: string[], n: number) => xs.slice(-n);
  await dinit(w, 'gemini');
  lSnap(w, 'gemini');
  const id = lGrant(w, 'gemini', 'dot-gemini');
  const all: string[][] = [];
  const g = (k: string, t = 'dot-gemini') => { const x = argvFor(w, 'gemini', k, t); all.push(x); return x; };
  assert.deepEqual(tail(g('add'), 9), ['gemini', 'mcp', 'add', '-s', 'user', 'xaibo', shim(w, 'gemini'), '--registration', id]);
  assert.deepEqual(g('add').slice(0, 5), ['/bin/sh', '-c', '[ "$(pwd -P)" = "$1" ] || exit 99; shift; exec "$@"', 'sh', realpathSync.native(w.project)]);
  assert.deepEqual(tail(g('prompt'), 5), ['gemini', '-p', PROMPT_C, '-o', 'stream-json']);
  assert.deepEqual(tail(g('remove'), 6), ['gemini', 'mcp', 'remove', '-s', 'user', 'xaibo']);
  assert.throws(() => g('prompt-allow'), /no blocked call/);
  const blocked = [JSON.stringify({ type: 'tool_use', tool_name: 'xaibo__sessions', tool_id: 't1', parameters: {} }), JSON.stringify({ type: 'tool_result', tool_id: 't1', status: 'error', error: { message: 'requires confirmation' } })].join('\n');
  writeFileSync(dfile(w, 'gemini', 'dot-gemini-p1.out'), blocked);
  assert.equal(lBlocked(w, 'gemini', 'dot-gemini'), true);
  assert.deepEqual(tail(g('prompt-allow'), 2), ['--allowed-tools', 'xaibo__sessions']);
  writeFileSync(dfile(w, 'gemini', 'dot-gemini-p2.out'), '');
  writeFileSync(dfile(w, 'gemini', 'cli-root-p1.out'), blocked);
  assert.equal(lBlocked(w, 'gemini', 'cli-root'), false); // Gemini: one allowance run in total
  writeFileSync(dfile(w, 'gemini', 'cli-root-p1.out'), blocked.replace('xaibo__sessions', 'x y'));
  assert.throws(() => argvFor(w, 'gemini', 'prompt-allow', 'cli-root'), /no blocked call/); // malformed names never reach argv
  await dfinish(w);
  await dinit(w, 'agy');
  lSnap(w, 'agy');
  const aid = lGrant(w, 'agy', 'agy');
  const ag = (k: string) => { const x = argvFor(w, 'agy', k, 'agy'); all.push(x); return x; };
  assert.deepEqual(tail(ag('add'), 8), ['agy', 'mcp', 'add', 'xaibo', '--', shim(w, 'agy'), '--registration', aid]);
  assert.deepEqual(tail(ag('prompt'), 5), ['agy', '--print', PROMPT_C, '--output-format', 'stream-json']);
  assert.throws(() => ag('prompt-allow'), /l-allow first/); // agy's allowance is the settings rule, never a flag
  writeFileSync(dfile(w, 'agy', 'agy-p1.out'), blocked);
  assert.equal(lBlocked(w, 'agy', 'agy'), true); // agy amendment: one settings-rule allowance per trial
  assert.throws(() => lAllow(w, 'agy', 'agy'), /not exactly xaibo\/sessions/); // a family-G name never becomes an agy rule
  await dfinish(w);
  await dinit(w, 'claude');
  mkProfile(w.profiles, 'claude', 'b');
  lSnap(w, 'claude');
  const bin = process.execPath, cli = realpathSync.native(join(w.raw, 'discover', 'claude', 'data', 'integrations', 'cli-home'));
  const install = argvFor(w, 'claude', 'install', 'mcp-json', bin, '/usr/bin:relative');
  all.push(install);
  assert.deepEqual(install.slice(4, 8), [cli, '/usr/bin/env', '-i', 'PATH=/usr/bin']);
  assert.ok(install.includes('HOME=' + cli) && install.includes('CLAUDE_CONFIG_DIR=' + join(w.home('claude'), '.claude')));
  assert.deepEqual(tail(install, 4), ['plugin', 'install', 'xaibo-mcp@xaibo', '-s', 'user'].slice(1));
  assert.throws(() => argvFor(w, 'claude', 'market-add', 'mcp-json', bin), /build the plugin dir first/);
  assert.ok(argvFor(w, 'claude', 'install', 'r-mcp-json', bin).includes('CLAUDE_CONFIG_DIR=' + join(w.home('claude', 'b'), '.claude')));
  const prompt = argvFor(w, 'claude', 'prompt', 'mcp-json', bin);
  all.push(prompt);
  assert.deepEqual(tail(prompt, 6), [bin, '-p', PROMPT_CN, '--output-format', 'stream-json', '--verbose']); // D-C-11: names the exact tool
  assert.equal(prompt.includes('/usr/bin/env'), false);
  assert.throws(() => argvFor(w, 'claude', 'prompt', 'mcp-json', 'claude'), /absolute path/);
  for (const x of all) for (const f of FORBIDDEN) assert.equal(x.includes(f), false, f);
});

test('confinement and run state: overrides refused live, a link in a checked tree refuses l-snap, one run at a time, waitsup fails closed', async () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'discover.ts'), 'active'], { env: { ...process.env, XAIBO_V1CQ_RAW: '/tmp/x' }, encoding: 'utf8' });
  assert.deepEqual([r.status, /refused in the live block/.test(r.stderr)], [3, true]);
  const w = world();
  symlinkSync('/etc/hosts', join(w.home('gemini'), '.gemini', 'linked.json'));
  await dinit(w, 'gemini');
  assert.throws(() => lSnap(w, 'gemini'), /symbolic link or special file/);
  assert.equal(existsSync(join(w.raw, 'discover', 'gemini', 'backup-l')), false);
  await assert.rejects(dinit(w, 'agy'), /did not finish/);
  const w2 = world();
  mkdirSync(w2.raw, { recursive: true });
  writeFileSync(join(w2.raw, 'active'), 'codex'); // a block part still active
  await assert.rejects(dinit(w2, 'agy'), /did not finish/);
  const pids = join(w.profiles, 'agy-a', 'pids');
  const child = spawn('/bin/sleep', ['5']);
  // ps may be unavailable where the tests run: waitsup then fails closed on its own query, so a synthetic start time keeps the case valid
  const lstart = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(child.pid)], { encoding: 'utf8' }).stdout?.trim() || 'Tue Dec  9 02:25:47 2026';
  writeFileSync(pids, child.pid + '\t' + lstart + '\n');
  await assert.rejects(waitsup(w, 'agy', 'a', 300), /still running/);
  writeFileSync(pids, child.pid + '\tnot a start time\n');
  await assert.rejects(waitsup(w, 'agy', 'a', 300), /still running/); // a damaged record counts as running
  child.kill('SIGKILL');
  await new Promise((res) => child.on('close', res));
  writeFileSync(pids, child.pid + '\t' + lstart + '\n');
  await waitsup(w, 'agy', 'a', 300);
  assert.deepEqual(launchedIds(['1 /bin/sh /d/integrations/bin/xaibo-mcp --registration 00000000-0000-4000-8000-000000000001',
    '2 /d/integrations/bin/xaibo-mcp-server --registration 00000000-0000-4000-8000-000000000002', '3 /other/xaibo-mcp --registration 00000000-0000-4000-8000-000000000003',
    '4 /d/integrations/bin/xaibo-mcp --registration not-a-uuid'].join('\n'), '/d/integrations/bin'), ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']);
});

test('recovery after a kill restores the open step R trial (emergency) and clears the run; recovered runs give one row', async () => {
  const w = world();
  await dinit(w, 'gemini');
  const home = mkProfile(w.profiles, 'gemini', 'b');
  rSnap(w, 'gemini', 'default');
  mkdirSync(join(home, '.gemini'));
  writeFileSync(join(home, '.gemini', 'settings.json'), '{"mcpServers":{"xaibo":{}}}');
  assert.equal(dfinish(w, true), true);
  assert.equal(existsSync(join(home, '.gemini')), false);
  const j = djournal(w, 'gemini');
  assert.deepEqual([j.emergency, j.recovered, j.rOpen], [true, true, undefined]);
  assert.equal(dactive(w), null);
  assert.equal(existsSync(join(w.raw, 'discover', 'gemini', 'data')), false);
  assert.deepEqual(evaluateDiscover(dload(w, 'gemini')!).map((x) => x.reason), ['recovered']);
});

test('a complete step L trial reduces to D-S, D-C, D-L rows from the captures (exact answer correlated to its registration)', async () => {
  const w = world();
  await dinit(w, 'gemini');
  lSnap(w, 'gemini');
  lSole(w, 'gemini', 'dot-gemini');
  const id = lGrant(w, 'gemini', 'dot-gemini');
  lPlace(w, 'dot-gemini'); // stands in for the agent's own registration command
  lCheck(w, 'gemini', 'dot-gemini');
  writeFileSync(dfile(w, 'gemini', 'dot-gemini-list.out'), 'xaibo: ' + shim(w, 'gemini') + ' --registration ' + id + ' (stdio)\n');
  lOp(w, 'gemini', 'dot-gemini', 'list', 0);
  const refs = (json(dfile(w, 'gemini', 'expected.json')) as Record<string, string[]>).A;
  writeFileSync(dfile(w, 'gemini', 'dot-gemini-p1.out'), [JSON.stringify({ type: 'init' }), JSON.stringify({ type: 'tool_use', tool_name: 'xaibo__sessions', tool_id: 't1', parameters: {} }),
    JSON.stringify({ type: 'tool_result', tool_id: 't1', status: 'success', output: env(refs) }), JSON.stringify({ type: 'result', status: 'success' })].join('\n'));
  writeFileSync(dfile(w, 'gemini', 'dot-gemini-p1-launched.json'), JSON.stringify({ samples: 4, ids: [id] }));
  lPrompt(w, 'gemini', 'dot-gemini', 'p1', 0);
  lEnd(w, 'gemini', 'dot-gemini');
  done(w, 'gemini');
  assert.equal(dfinish(w), true);
  const rows = evaluateDiscover(dload(w, 'gemini')!);
  const rr = (k: string) => { const x = rows.find((y) => y.criterion === k && y.trial === 'dot-gemini')!; return [x.result, x.reason]; };
  assert.deepEqual([rr('D-S'), rr('D-C'), rr('D-N'), rr('D-L')], [['verified', 'entry-listed'], ['verified', 'completed'], ['verified', 'names-server'], ['verified', 'h2']]);
  assert.deepEqual(rows.find((x) => x.criterion === 'D-P')!.reason, 'unchanged');
});

test('finish keeps the recovery state when a journaled snapshot is missing; slots that never started are skipped (fix-check #1)', async () => {
  const w = world();
  await dinit(w, 'gemini');
  assert.equal(dfinish(w, true), true); // nothing started: nothing to restore
  const w2 = world();
  await dinit(w2, 'gemini');
  lSnap(w2, 'gemini');
  writeFileSync(join(w2.home('gemini'), '.gemini', 'settings.json'), '{"modified":true}');
  rmSync(dfile(w2, 'gemini', 'inv-l-s0.json'));
  assert.throws(() => dfinish(w2, true), /snapshot is missing/);
  assert.equal(dactive(w2), 'gemini');
  assert.ok(existsSync(join(w2.raw, 'discover', 'gemini', 'backup-l')) && existsSync(dfile(w2, 'gemini', 'journal.json')));
  const w3 = world();
  await dinit(w3, 'gemini');
  mkProfile(w3.profiles, 'gemini', 'b');
  rSnap(w3, 'gemini', 'default');
  rmSync(dfile(w3, 'gemini', 'inv-r-default-s0.json'));
  assert.throws(() => dfinish(w3, true), /snapshot is missing/);
  assert.equal(dactive(w3), 'gemini');
});

test('final cleanup of the data dir keeps credential files and their directories, deletes everything else (fix-check #2)', async () => {
  const w = world();
  await dinit(w, 'claude');
  lSnap(w, 'claude');
  const data = join(w.raw, 'discover', 'claude', 'data');
  writeFileSync(join(data, 'token'), 't1');
  writeFileSync(join(data, 'integrations', 'cli-home', 'token'), 't2');
  writeFileSync(join(data, 'other.json'), '{}');
  done(w, 'claude');
  assert.equal(dfinish(w), true);
  assert.equal(readFileSync(join(data, 'token'), 'utf8'), 't1');
  assert.equal(readFileSync(join(data, 'integrations', 'cli-home', 'token'), 'utf8'), 't2');
  assert.deepEqual([existsSync(join(data, 'other.json')), existsSync(join(data, 'xaibo.db')), existsSync(join(data, 'integrations', 'bin'))], [false, false, false]);
  assert.equal(djournal(w, 'claude').credentialChanged, true);
  assert.equal(dactive(w), null);
});

test('contained relative links (agy log amendment): recorded as links, never followed; restore removes added ones and recreates changed or removed ones', async () => {
  const w = world(), cli = join(w.home('agy'), '.gemini', 'antigravity-cli');
  mkdirSync(join(cli, 'log'), { recursive: true });
  writeFileSync(join(cli, 'log', 'cli-1_1.log'), 'old');
  symlinkSync('log/cli-1_1.log', join(cli, 'cli.log'));
  symlinkSync('log/rotated-away.log', join(cli, 'dangling.log')); // a dangling contained target is allowed (agy rotates)
  await dinit(w, 'agy');
  lSnap(w, 'agy');
  const inv = json(dfile(w, 'agy', 'inv-l-s0.json'));
  assert.equal(inv.home['.gemini/antigravity-cli/cli.log'].t, 'l');
  writeFileSync(join(cli, 'log', 'cli-2_2.log'), 'new'); // the "agent" rotates its log
  rmSync(join(cli, 'cli.log'));
  symlinkSync('log/cli-2_2.log', join(cli, 'cli.log'));
  symlinkSync('log/cli-2_2.log', join(cli, 'extra.log'));
  rmSync(join(cli, 'dangling.log'));
  lEnd(w, 'agy', 'agy');
  assert.equal(readlinkSync(join(cli, 'cli.log')), 'log/cli-1_1.log');
  assert.equal(readlinkSync(join(cli, 'dangling.log')), 'log/rotated-away.log');
  assert.deepEqual([existsSync(join(cli, 'extra.log')), existsSync(join(cli, 'log', 'cli-2_2.log'))], [false, false]);
  assert.equal(readFileSync(join(cli, 'log', 'cli-1_1.log'), 'utf8'), 'old');
  rmSync(join(cli, 'cli.log'));
  symlinkSync('/etc/hosts', join(cli, 'cli.log')); // changed to an absolute target: put back to the recorded one
  done(w, 'agy');
  assert.equal(dfinish(w), true);
  assert.equal(readlinkSync(join(cli, 'cli.log')), 'log/cli-1_1.log');
});

test('links that stay refused: absolute, escaping, through another link, credential-named', async () => {
  const refused = async (make: (g: string) => void) => {
    const w = world(), g = join(w.home('agy'), '.gemini');
    mkdirSync(join(g, 'sub'), { recursive: true });
    writeFileSync(join(g, 'sub', 'f.log'), 'x');
    make(g);
    await dinit(w, 'agy');
    assert.throws(() => lSnap(w, 'agy'), /symbolic link or special file/);
    assert.equal(existsSync(join(w.raw, 'discover', 'agy', 'backup-l')), false);
  };
  await refused((g) => symlinkSync('/etc/hosts', join(g, 'abs.log')));
  await refused((g) => symlinkSync('../../../outside', join(g, 'up.log')));
  await refused((g) => { symlinkSync('sub', join(g, 'dirlink')); symlinkSync('dirlink/f.log', join(g, 'via.log')); });
  await refused((g) => { symlinkSync('sub/f.log', join(g, 'a.log')); symlinkSync('a.log', join(g, 'b.log')); }); // a link to a link
  await refused((g) => symlinkSync('sub/f.log', join(g, 'oauth_token')));
  await refused((g) => { mkdirSync(join(g, 'real')); symlinkSync('../real', join(g, 'sub', 'alias')); symlinkSync('alias/../../outside', join(g, 'sub', 'leak')); }); // '..' never, even if it normalizes inside
  await refused((g) => symlinkSync('sub/../sub/f.log', join(g, 'inner.log')));
  await refused((g) => symlinkSync('./sub/f.log', join(g, 'dot.log')));
  await refused((g) => symlinkSync('sub//f.log', join(g, 'empty.log')));
});

test('captures (review #1): opened O_NOFOLLOW|O_CREAT|O_EXCL by the collector, never through a planted link; exit codes and the size cap pass through', async () => {
  const w = world();
  await dinit(w, 'agy');
  const fake = join(w.base, 'fake-in-profile.sh');
  writeFileSync(fake, '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n');
  chmodSync(fake, 0o755);
  const code = await callD(w, 'agy', 'a', false, 'proj', 'c1', [], ['/bin/sh', '-c', 'pwd -P; echo err >&2; exit 7'], fake);
  assert.equal(code, 7);
  assert.equal(readFileSync(dfile(w, 'agy', 'c1.out'), 'utf8'), realpathSync.native(w.project) + '\n');
  assert.equal(readFileSync(dfile(w, 'agy', 'c1.err'), 'utf8'), 'err\n');
  await assert.rejects(callD(w, 'agy', 'a', false, 'proj', 'c1', [], ['/usr/bin/true'], fake), /EEXIST/);
  const victim = join(w.base, 'victim');
  writeFileSync(victim, 'keep');
  symlinkSync(victim, dfile(w, 'agy', 'c2.out'));
  await assert.rejects(callD(w, 'agy', 'a', false, 'proj', 'c2', [], ['/bin/sh', '-c', 'echo overwrite'], fake));
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
  assert.equal(await callD(w, 'agy', 'a', false, 'proj', 'c3', [], ['/bin/sh', '-c', 'head -c 4096 /dev/zero'], fake, 1024), 153); // SIGXFSZ at the cap
  assert.ok(existsSync(dfile(w, 'agy', 'c3.out.truncated')));
  await assert.rejects(callD(w, 'agy', 'a', false, 'proj', '../c4', [], ['/usr/bin/true'], fake), /bad capture name/);
});

test('put (block.ts) never follows a link planted at its temp name', () => {
  const w = world(), f = join(w.base, 'out.json'), victim = join(w.base, 'victim');
  writeFileSync(victim, 'keep');
  symlinkSync(victim, f + '.tmp');
  put(f, '{}');
  assert.equal(readFileSync(victim, 'utf8'), 'keep');
  assert.equal(readFileSync(f, 'utf8'), '{}');
});
