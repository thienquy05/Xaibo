// V1C J-Q Claude: the jq claude collector on synthetic temp profiles only (env overrides; never ~/.xaibo-spike-profiles, the real repo
// .cache, a live agent, in-profile, sandbox-exec, the real keychain, the unified log or guard.ts). The production route runs against
// test/helpers/fake-claude.ts (2.1.340's plugin verbs): install as Connect runs it, removal revoke-first with the engine's D-C-12
// classification, the refused cases with the spike's seeds put back, the (a) group's sequence with injected keychain and log seams (no
// sandbox here: the controls are honestly not denied), the no-relocation comparison, cleanup through the route, recover, finish, reduce.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mcpPluginEvidence } from '../../src/service/adapters/claude/setup.ts';
import { readManifest } from '../../src/service/config/transaction.ts';
import { readGrants } from '../../src/mcp/grants.ts';
import { writeFakeClaude } from '../../test/helpers/fake-claude.ts';
import { denyProfile } from '../shared/in-profile.ts';
import { GATE, ctx, endOwned, type Ctx, type Launch } from './block.ts';
import { dactive, done, lPrompt, step, version } from './discover.ts';
import { EXACT_TOOL, TOOLS, evaluateCQ, isDc12 } from './jq-claude-criteria.ts';
import { aRules, agroup, argvOf, cases, cevidence, cfinish, cinit, cj, cleanup, cload, install, kcClean, optsOf, profiles, remove, restoreSeed, runIn, seed, watchWrites, type KcOps } from './jq-claude.ts';
import { jqCtx } from './jq.ts';

const dirs: string[] = [];
const psOk = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8' }).status === 0;
const LS = 'Tue Dec  9 02:25:47 2026'; // a well-formed start time (the ident seam)
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const SETTINGS = { theme: 'dark', permissions: { allow: ['Read'] } };
function world(o: { settings?: object; staleCache?: boolean; version?: string } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1cjqc-')));
  dirs.push(base);
  const profiles = join(base, 'profiles'), res = join(base, 'res'), p = join(profiles, 'claude-a'), home = join(p, 'home'), cfg = join(home, '.claude');
  mkdirSync(cfg, { recursive: true });
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  const v = o.version ?? '2.1.341';
  writeFileSync(join(p, 'versions.log'), 'd\t' + v + ' (Claude Code)\t' + v + ' (Claude Code)\n');
  writeFileSync(join(cfg, 'settings.json'), JSON.stringify(o.settings ?? SETTINGS, null, 2));
  writeFileSync(join(cfg, '.claude.json'), JSON.stringify({ numStartups: 3 }));
  if (o.staleCache) { // the CLI's residue of an earlier run: no load source
    mkdirSync(join(cfg, 'plugins', 'cache', 'xaibo-mcp', 'xaibo-mcp', '1.0.0'), { recursive: true });
    writeFileSync(join(cfg, 'plugins', 'cache', 'xaibo-mcp', 'xaibo-mcp', '1.0.0', '.mcp.json'), JSON.stringify({ mcpServers: { xaibo: { command: '/x', args: [] } } }));
  }
  mkdirSync(res);
  for (const h of ['xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(res, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const claude = join(base, 'fake-claude');
  writeFakeClaude(claude);
  const c = ctx({ XAIBO_V1CQ_RAW: join(base, 'raw'), XAIBO_V1CQ_PROFILES: profiles, XAIBO_V1CQ_PROJECT: join(base, 'proj'), XAIBO_V1CQ_RESOURCES: res });
  return { ...c, base, p, home, cfg, claude };
}
type W = ReturnType<typeof world>;
const cf = (w: Ctx, f: string) => join(w.raw, 'jq', 'discover', 'claude', f);
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const data = (w: Ctx) => join(w.raw, 'jq', 'discover', 'claude', 'data');
async function started(w: W) {
  await cinit(w, w.claude, '/usr/bin:/bin');
  version(jqCtx(w), 'claude', 'a', 'pre');
}
const init = JSON.stringify({ type: 'system', subtype: 'init', tools: [...TOOLS, 'Read'] });
const use = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: EXACT_TOOL, input: {} }] } });
const result = (text: string, isError: boolean) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', is_error: isError, content: text }] } });
function fakeKc(): KcOps & { made: string[] } {
  const made: string[] = [];
  return { made, list: () => ['/tmp/xaibo-fixture/login.keychain-db'], setList: () => true, create: (kc) => { writeFileSync(kc, ''); made.push(kc); return true; }, add: () => true,
    remove: (kc) => { rmSync(kc, { force: true }); return true; }, lookupArgv: () => ['/bin/sh', '-c', 'kill -9 $$'] };
}
function sb(w: W) { // in-profile's sandbox.sb as the last --audit-net call leaves it
  writeFileSync(join(w.p, 'sandbox.sb'), denyProfile([{ path: join(w.base, 'real', '.claude'), file: false }]) + '(deny network-outbound (remote ip "*:*") (with send-signal SIGKILL))\n');
  profiles(w, {}, join(w.base, 'real'));
}

test('the whole sequence through the fake CLI: route install, prompts, revoke-first removal, refused cases, (a) with seams, finish, reduce', { timeout: 120_000 }, async () => {
  const w = world({ staleCache: true });
  await started(w);
  sb(w);
  assert.equal(readFileSync(cf(w, 'deny.sb'), 'utf8').includes('network-outbound'), false);
  const a = readFileSync(cf(w, 'a.sb'), 'utf8');
  assert.ok(a.includes('(deny mach-lookup (with send-signal SIGKILL) (with message') && a.includes('(regex #"/\\.credentials\\.json$")') && a.includes(join(w.home, '.claude', '.credentials.json')));
  assert.ok(a.indexOf('(deny mach-lookup') < a.indexOf('(deny network-outbound') && a.trimEnd().endsWith('(allow network-outbound (remote ip "localhost:*"))'));
  // Q-I
  await install(w);
  const i = json(cf(w, 'install.json')), j = cj(jqCtx(w)), id = j.entry!.registration!;
  assert.deepEqual([i.sole, i.offer, i.applied, i.error, i.registered, i.evidence, i.dirOurs, i.grantScoped, i.soleGrant, i.lock, i.xaibo], [true, 'absent', true, null, 'yes', 'connected', true, true, true, true, []]);
  assert.deepEqual(i.steps.filter((s: string) => s === 'marketplace-add' || s === 'install'), ['marketplace-add', 'install']);
  assert.equal(json(join(w.cfg, 'settings.json')).enabledPlugins['xaibo-mcp@xaibo-mcp'], true); // Claude's (fake) CLI wrote it, not Xaibo
  // Q-L / Q-P (streams written as the prompts would leave them)
  writeFileSync(cf(w, 'mcp-json-p1.out'), [init, use, result('Claude requested permissions to use ' + EXACT_TOOL + ", but you haven't granted it yet.", true)].join('\n'));
  writeFileSync(cf(w, 'mcp-json-p1-launched.json'), JSON.stringify({ samples: 2, ids: [id] }));
  lPrompt(jqCtx(w), 'claude', 'mcp-json', 'p1', 0);
  const argv = argvOf(w, 'prompt-allow');
  assert.deepEqual(argv.slice(argv.indexOf('--allowedTools')), ['--allowedTools', EXACT_TOOL]);
  assert.equal(argvOf(w, 'prompt').includes('--allowedTools'), false);
  const refs = json(cf(w, 'expected.json')).A as string[];
  writeFileSync(cf(w, 'mcp-json-p2.out'), [init, use, result(JSON.stringify({ items: refs.map((ref) => ({ ref })) }), false)].join('\n'));
  writeFileSync(cf(w, 'mcp-json-p2-launched.json'), JSON.stringify({ samples: 2, ids: [id] }));
  lPrompt(jqCtx(w), 'claude', 'mcp-json', 'p2', 0);
  // Q-R
  await remove(w);
  const r = json(cf(w, 'removal.json'));
  assert.deepEqual([r.revokedFirst, r.result, r.conflicts, r.kept, r.evidence, r.recordGone, r.dirGone, r.grantGone, r.lock, r.xaibo], [true, 'removed', [], 0, 'complete', true, true, true, true, []]);
  assert.ok(r.residue.length > 0 && r.residue.every(isDc12), JSON.stringify(r.residue));
  assert.equal(json(join(w.cfg, 'settings.json')).enabledPlugins?.['xaibo-mcp@xaibo-mcp'], undefined);
  // Q-F / Q-X: refused, no CLI step, the seeds put back
  const before = readFileSync(join(w.cfg, 'settings.json'), 'utf8');
  await cases(w);
  const k = json(cf(w, 'cases.json'));
  assert.deepEqual([k.foreignMarketplace.refused, k.foreignMarketplace.steps, k.foreignMarketplace.untouched, k.foreignMarketplace.restored], ['duplicate', [], true, true]);
  assert.equal(k.install.applied, true);
  for (const [name, pointer] of [['foreignPlugin', 'marketplace:xaibo-mcp'], ['changedFile', 'file:xaibo-mcp/.mcp.json'], ['changedEnabled', '/enabledPlugins/xaibo-mcp@xaibo-mcp']] as const)
    assert.deepEqual([k[name].refused, k[name].conflicts, k[name].steps, k[name].revoked, k[name].untouched, k[name].restored, k[name].xaibo], ['conflict', [pointer], [], true, true, true, []], name);
  assert.equal(k.final.result, 'removed');
  assert.ok(cj(jqCtx(w)).seeds.every((s) => s.restored));
  const after1 = JSON.parse(readFileSync(join(w.cfg, 'settings.json'), 'utf8'));
  assert.deepEqual([after1.theme, after1.permissions, after1.enabledPlugins?.['other@xaibo-mcp']], [JSON.parse(before).theme, JSON.parse(before).permissions, undefined]);
  // (a) with seams: no sandbox here, so the planted reads leak and the method is reported invalid, never verified
  const kc = fakeKc();
  await agroup(w, { sandbox: false, kc, logShow: () => '', settle: 0, ident: () => LS }); // ps cannot identify processes in every test sandbox
  const ag = json(cf(w, 'a.json'));
  assert.deepEqual(ag.verbs.map((v: { where: string; name: string; code: number }) => v.where + ':' + v.name + ':' + v.code), ['claude-a', 'nr-unset', 'nr-set']
    .flatMap((x) => ['marketplace-add', 'install', 'uninstall', 'marketplace-remove'].map((n) => x + ':' + n + ':0')));
  assert.deepEqual([ag.installed, ag.removed, ag.compensated, ag.kcRestored], [true, true, false, true]);
  assert.ok(ag.nr.unset.paths.includes('w:.claude.json') && ag.nr.set.paths.includes('w:.claude/.claude.json')); // the fake relocates .claude.json like 2.1.340
  assert.deepEqual([ag.nr.unset.installed, ag.nr.unset.removed, ag.nr.unset.claudeJson, ag.nr.set.installed, ag.nr.set.removed, ag.nr.set.claudeJson], [true, true, 'home', true, true, 'config']);
  const tags = json(cf(w, 'a-meta.json')).tags; // second fix-check 1: the verbs and the controls each under their own profile and tag
  assert.ok(/^xaibo-v1cq-a-[0-9a-f]{12}$/.test(tags.a) && tags.ctl === tags.a.replace('-a-', '-ctl-'));
  assert.ok(readFileSync(cf(w, 'a.sb'), 'utf8').includes('(allow process-fork (with report) (with message "' + tags.a + '"))'));
  assert.ok(readFileSync(cf(w, 'ctl.sb'), 'utf8').includes('(allow process-fork (with report) (with message "' + tags.ctl + '"))') && !readFileSync(cf(w, 'ctl.sb'), 'utf8').includes(tags.a));
  assert.deepEqual(ag.tags, tags);
  assert.deepEqual(ag.controls.map((t: { kind: string; signal: string | null; leak: boolean }) => t.kind + ':' + t.signal + ':' + t.leak),
    ['direct:SIGKILL:false', 'descendant:null:true', 'planted:null:true', 'direct:SIGKILL:false', 'descendant:null:true', 'planted:null:true']);
  assert.equal(existsSync(kc.made[0]!), false);
  assert.equal(readdirSync(cf(w, 'a-plant'), { recursive: true }).filter((f) => String(f).endsWith('.credentials.json')).length, 0); // the planted files are gone
  assert.equal(mcpPluginEvidence(w.cfg, data(w), 'v1cq-claude'), 'disconnected-externally');
  writeFileSync(join(w.p, 'versions.log'), 'd\t2.1.341 (Claude Code)\t2.1.341 (Claude Code)\n');
  version(jqCtx(w), 'claude', 'a', 'post');
  done(jqCtx(w), 'claude');
  assert.equal(await cfinish(w, false, kc), true);
  assert.deepEqual([dactive(jqCtx(w)), existsSync(data(w)), existsSync(join(w.base, 'profiles', 'claude-nr'))], [null, false, false]);
  const rows = evaluateCQ({ ...cload(w)!, guards: { 'jq-claude': 'MATCH', 'jq-claude-a': 'MATCH' } });
  const rr = (x: string) => { const y = rows.find((z) => z.criterion === x)!; return y.result + ':' + y.reason; };
  assert.deepEqual(['version', 'Q-I', 'Q-L', 'Q-P1', 'Q-P2', 'Q-Ls', 'Q-R', 'Q-R-changes', 'Q-F-marketplace', 'Q-F-plugin', 'Q-X-file', 'Q-X-enabled', 'Q-C-final', 'project', 'guard'].map(rr),
    ['verified:pinned', 'verified:route-installed', 'verified:exact-tools', 'verified:blocked', 'verified:exact-answer', 'verified:launched-own', 'verified:dc12-residue', 'verified:none',
      'verified:refused-no-cli', 'verified:conflict-no-cli', 'verified:conflict-no-cli', 'verified:conflict-no-cli', 'verified:dc12-residue', 'verified:unchanged', 'verified:match']);
  assert.deepEqual([rr('cli-writes'), rr('Q-A-list'), rr('a-controls'), rr('a-verbs'), rr('a-nr'), rr('a-keychain-list')], ['negative:outside-config', 'not-run:no-audit', 'invalid:not-denied',
    'verified:succeeded', 'negative:claude-json-relocated', 'verified:restored']); // the fake logs beside the config dir; Q-A: jq.unsandboxed-test.ts
  assert.equal(rows.find((z) => z.criterion === 'cli-writes')!.paths!.every((x) => x.startsWith('home:')), true);
});

test('refusals before any change: version not under test, a competing registration (sole source), a claude-nr folder left over', { timeout: 60_000 }, async () => {
  const w = world({ version: '2.1.339' });
  await started(w);
  await assert.rejects(install(w), /not the one under test/);
  assert.equal(json(join(w.cfg, 'settings.json')).enabledPlugins, undefined);
  assert.deepEqual(readGrants(data(w)) ?? [], []);
  assert.equal(await cfinish(w, true), true);
  const w2 = world({ settings: { mcpServers: { xaibo: { command: '/usr/bin/true' } } } });
  await started(w2);
  await assert.rejects(install(w2), /competing xaibo registration/);
  assert.equal(json(cf(w2, 'install.json')).sole, false);
  assert.deepEqual(readGrants(data(w2)) ?? [], []);
  assert.equal(await cfinish(w2, true), true);
  const w3 = world();
  mkdirSync(join(w3.base, 'profiles', 'claude-nr'));
  await assert.rejects(cinit(w3, w3.claude, '/usr/bin:/bin'), /claude-nr folder exists/);
});

test('recover: an installed entry is removed through the route (revoke first); seeds go back only while unchanged; credential files untouched', { timeout: 60_000 }, async () => {
  const w = world();
  writeFileSync(join(w.cfg, '.credentials.json'), 'secret-1');
  await started(w);
  await install(w);
  writeFileSync(join(w.cfg, '.credentials.json'), 'secret-2'); // Claude refreshed its sign-in during the run
  const k = jqCtx(w), j = cj(k), s = join(w.cfg, 'settings.json'), pre = readFileSync(s);
  seed(k, j, s, 'profiles', () => Buffer.from('{"seeded":true}\n')); // killed right after the spike's own write
  const x = join(w.cfg, 'plugins', 'known_marketplaces.json'), s2 = seed(k, j, x, 'profiles', () => Buffer.from('{"seeded":2}\n'));
  writeFileSync(x, '{"changedByClaude":true}'); // someone else wrote it after the seed: never overwritten
  assert.equal(restoreSeed(k, s2), false);
  await cleanup(w); // run.sh runs it under deny.sb before finish
  assert.deepEqual(readManifest(data(w)).filter((e) => e.route === 'claude-mcp-plugin'), []);
  assert.equal(await cfinish(w, true), false); // Codex review 4: an unresolved seed keeps the active marker, journal and backups
  assert.deepEqual([dactive(jqCtx(w)), existsSync(cf(w, 'seed-1')), existsSync(data(w))], ['claude', true, true]);
  assert.deepEqual([readFileSync(s).equals(pre) || JSON.parse(readFileSync(s, 'utf8')).seeded === undefined, json(x)], [true, { changedByClaude: true }]); // the CLI may reformat it, the spike never
  assert.equal(readFileSync(join(w.cfg, '.credentials.json'), 'utf8'), 'secret-2'); // never overwritten
  const jj = json(cf(w, 'journal.json'));
  assert.deepEqual([jj.recovered, jj.emergency, jj.seedConflict, jj.credentialChanged], [true, true, true, true]);
  assert.deepEqual(evaluateCQ(cload(w)!).map((r) => r.reason), ['recovered', 'recovered']);
});

test('Codex review 4: seeds are replaced atomically; a kill during the seed write or during the restore leaves a resolvable state', { timeout: 60_000 }, async () => {
  const w = world();
  await started(w);
  const k = jqCtx(w), j = cj(k), s = join(w.cfg, 'settings.json'), pre = readFileSync(s), kill = () => { throw new Error('killed'); };
  assert.throws(() => seed(k, j, s, 'profiles', () => Buffer.from('{"seeded":1}\n'), kill), /killed/); // killed after the temp write
  assert.ok(readFileSync(s).equals(pre)); // the target was never touched
  const s1 = cj(k).seeds[0]!;
  assert.equal(existsSync(s1.tmp), true);
  const x = join(w.cfg, '.claude.json'), xpre = readFileSync(x), s2 = seed(k, cj(k), x, 'profiles', () => Buffer.from('{"seeded":2}\n'));
  assert.throws(() => restoreSeed(k, s2, kill), /killed/); // killed during the restore, before its rename
  assert.equal(readFileSync(x, 'utf8'), '{"seeded":2}\n');
  assert.equal(await cfinish(w, true), true); // recover resolves both
  assert.deepEqual([readFileSync(s).equals(pre), readFileSync(x).equals(xpre), existsSync(s1.tmp), existsSync(s2.tmp)], [true, true, false, false]);
  const jj = json(cf(w, 'journal.json'));
  assert.deepEqual([jj.seedConflict, jj.emergency, jj.seeds.every((y: { restored: boolean }) => y.restored)], [undefined, true, true]);
});

test('Codex review 2: the disposable keychain gone and the search list back are verified; until both hold, finish keeps everything', { timeout: 60_000 }, async () => {
  for (const fault of ['delete', 'list'] as const) {
    const w = world();
    await started(w);
    const k = jqCtx(w), j = cj(k), kc = cf(w, 'a-kc.keychain-db'), list0 = ['/tmp/xaibo-fixture/login.keychain-db'];
    writeFileSync(cf(w, 'a-kclist.json'), JSON.stringify(list0));
    writeFileSync(kc, '');
    j.kc = kc;
    step(k, j, 'kc-created');
    let list = [...list0, kc];
    const ops = (broken: boolean): KcOps => ({ list: () => list, setList: (l) => { if (broken && fault === 'list') return false; list = l; return true; }, create: () => true, add: () => true,
      remove: (f) => { if (broken && fault === 'delete') return false; rmSync(f, { force: true }); return true; }, lookupArgv: () => [] });
    assert.equal(kcClean(k, cj(k), ops(true)), false);
    assert.equal(await cfinish(w, true, ops(true)), false, fault);
    assert.deepEqual([dactive(k), json(cf(w, 'journal.json')).kcRemoved, existsSync(cf(w, 'a-kclist.json'))], ['claude', undefined, true], fault);
    assert.equal(await cfinish(w, true, ops(false)), true, fault); // a later recover retries and succeeds
    assert.deepEqual([existsSync(kc), list, dactive(k)], [false, list0, null], fault);
  }
});

test('third fix-check 1: a journaled group is stopped before seeds or cleanup while its leader is identifiably ours; a gone leader is never signalled', { timeout: 60_000, skip: !psOk && 'ps cannot identify processes here (sandboxed); runs unsandboxed' }, async () => {
  const w = world();
  await started(w);
  const k = jqCtx(w), s = join(w.cfg, 'settings.json'), pre = readFileSync(s), pf = cf(w, 'v-pids.json');
  seed(k, cj(k), s, 'profiles', () => Buffer.from('{"seeded":true}\n'));
  // the leader alive with its start time (a collector killed mid-verb): the whole group is ended, then the seed goes back
  const alive = spawn('/bin/sh', ['-c', '/bin/sleep 30 & /bin/sleep 30'], { detached: true, stdio: 'ignore' }), aliveExit = new Promise((r) => alive.on('exit', r));
  const l1 = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(alive.pid)], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(pf, JSON.stringify([{ cmd: ['/bin/sh'], pid: alive.pid, pgid: alive.pid, lstart: l1 }]));
  await cleanup(w);
  await aliveExit;
  assert.throws(() => process.kill(-alive.pid!, 0), /ESRCH/);
  assert.ok(readFileSync(s).equals(pre));
  // the leader gone while a member still runs: its group id is never signalled by number; recovery waits and fails closed
  const s2 = seed(k, cj(k), s, 'profiles', () => Buffer.from('{"seeded":2}\n'));
  const leader = spawn('/bin/sh', ['-c', '/bin/sleep 30 & echo $!; /bin/sleep 1'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const lstart = spawnSync('/bin/ps', ['-o', 'lstart=', '-p', String(leader.pid)], { encoding: 'utf8' }).stdout.trim();
  let out = '';
  leader.stdout!.on('data', (d: Buffer) => { out += d.toString(); });
  await new Promise((r) => leader.on('exit', r)); // not 'close': the member keeps the pipe open
  while (!out.includes('\n')) await new Promise((r) => setTimeout(r, 20));
  leader.stdout!.destroy();
  const member = Number(out.trim());
  writeFileSync(pf, JSON.stringify([{ cmd: ['/bin/sh'], pid: leader.pid, pgid: leader.pid, lstart }]));
  await assert.rejects(cleanup(w), /never signalled by number/);
  process.kill(member, 0); // still running: nothing was sent
  assert.equal(readFileSync(s, 'utf8'), '{"seeded":2}\n'); // and nothing was restored beside it
  process.kill(member, 'SIGKILL'); // the test's own cleanup
  for (let i = 0; i < 50; i++) { try { process.kill(member, 0); } catch { break; } await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(await cfinish(w, true), true);
  assert.equal(s2.restored || json(cf(w, 'journal.json')).seeds[1].restored, true);
});
test('Codex review 3: a damaged group record stops cleanup and finish before any seed is restored', { timeout: 60_000 }, async () => {
  const w2 = world();
  await started(w2);
  const k2 = jqCtx(w2), s2 = join(w2.cfg, 'settings.json');
  seed(k2, cj(k2), s2, 'profiles', () => Buffer.from('{"seeded":true}\n'));
  writeFileSync(cf(w2, 'v-pids.json'), JSON.stringify([{ pid: 1, lstart: 'damaged' }]));
  await assert.rejects(cleanup(w2), /damaged/);
  await assert.rejects(cfinish(w2, true), /damaged/);
  assert.equal(readFileSync(s2, 'utf8'), '{"seeded":true}\n'); // nothing was restored while a group could still run
  writeFileSync(cf(w2, 'v-pids.json'), '[]');
  assert.equal(await cfinish(w2, true), true);
});

test('finish keeps everything while a route entry is left; Xaibo writes are recorded only inside the window', { timeout: 60_000 }, async () => {
  const w = world();
  await started(w);
  await install(w);
  assert.equal(await cfinish(w, true), false); // no cleanup ran: the entry stays, so does the data dir and the active marker
  assert.deepEqual([dactive(jqCtx(w)), existsSync(data(w))], ['claude', true]);
  await cleanup(w);
  assert.equal(await cfinish(w, true), true);
  const f = join(w.base, 'outside.txt');
  const r = await watchWrites(() => { writeFileSync(f, 'x'); return 1; });
  writeFileSync(f + '2', 'y');
  assert.deepEqual([r.value, r.paths], [1, [f]]);
  assert.equal(optsOf.length, 2);
});

test('second fix-check 2: a launch whose identity cannot be journaled never runs; its record stays until its group is gone', { timeout: 60_000 }, async () => {
  const w = world();
  await started(w);
  const k = jqCtx(w), pf = cf(w, 'v-pids.json'), cwd = realpathSync.native(w.base), marker = join(w.base, 'ran');
  await assert.rejects(runIn(null, ['/usr/bin/touch', marker], { PATH: '/usr/bin:/bin' }, cwd, pf, 30_000, () => null), /never ran/);
  const [rec] = json(pf) as Launch[];
  assert.deepEqual([rec!.cmd, rec!.lstart, rec!.pgid === rec!.pid, typeof rec!.pid], [['/usr/bin/touch', marker], null, true, 'number']);
  assert.equal(existsSync(marker), false); // the gate never said go: the command never ran
  assert.throws(() => process.kill(-rec!.pid!, 0), /ESRCH/); // its group is gone
  await endOwned(pf); // resolved: the group is gone
  // the same unresolved record while its group still runs: cleanup and finish stop before any seed or route step
  const s = join(w.cfg, 'settings.json');
  seed(k, cj(k), s, 'profiles', () => Buffer.from('{"seeded":true}\n'));
  const live = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' }), exited = new Promise((r) => live.on('exit', r));
  writeFileSync(pf, JSON.stringify([{ cmd: ['/bin/sleep', '30'], pid: live.pid, pgid: live.pid, lstart: null }]));
  await assert.rejects(cleanup(w), /still present/);
  assert.equal(readFileSync(s, 'utf8'), '{"seeded":true}\n');
  process.kill(-live.pid!, 'SIGKILL');
  await exited;
  assert.equal(await cfinish(w, true), true); // absence established: recovery proceeds
});

test('second fix-check 2: the gate execs only after "go"; EOF exits 70 without running; an intent without a pid resolves as not-run', { timeout: 60_000 }, async () => {
  const w = world();
  await started(w);
  const run = async (say: string | null) => {
    const marker = join(w.base, 'gate-' + (say ?? 'eof'));
    const ch = spawn('/bin/sh', ['-c', GATE, 'sh', '/usr/bin/touch', marker], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
    const done = new Promise<number | null>((r) => ch.on('exit', (c) => r(c)));
    const g = ch.stdio[3] as import('node:stream').Writable;
    if (say === null) g.end(); else g.end(say);
    return [await done, existsSync(marker)];
  };
  assert.deepEqual(await run(null), [70, false]); // the collector died before "go"
  assert.deepEqual(await run('nope\n'), [70, false]);
  assert.deepEqual(await run('go\n'), [0, true]);
  const pf = cf(w, 'v-pids.json');
  writeFileSync(pf, JSON.stringify([{ cmd: ['/bin/sleep', '37.25'] }])); // killed between the intent and the pid record: the command cannot have started
  await endOwned(pf);
  writeFileSync(pf, '[{"pid": 0}]');
  await assert.rejects(endOwned(pf), /damaged/);
  writeFileSync(pf, '[]');
  assert.equal(await cfinish(w, true), true);
});

test('third fix-check 1: a member outliving its leader is never signalled by number; runIn fails closed and the launch stays journaled', { timeout: 60_000 }, async () => {
  const w = world();
  await started(w);
  const pf = cf(w, 'v-pids.json'), cwd = realpathSync.native(w.base);
  await assert.rejects(runIn(null, ['/bin/sh', '-c', '/bin/sleep 30 > /dev/null 2>&1 & exit 0'], { PATH: '/usr/bin:/bin' }, cwd, pf, 30_000, () => LS), /outlived its leader/);
  const [rec] = json(pf) as Launch[];
  process.kill(-rec!.pid!, 0); // the member still runs: nothing signalled the group after its leader exited
  await assert.rejects(cleanup(w), /never signalled by number/); // recovery waits for absence, fails closed, sends nothing
  process.kill(-rec!.pid!, 0);
  process.kill(-rec!.pid!, 'SIGKILL'); // the test's own cleanup of the surviving member
  for (let i = 0; i < 50; i++) { try { process.kill(-rec!.pid!, 0); } catch { break; } await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(await cfinish(w, true), true);
});

test('fourth fix-check 1: with a launch unresolved, (a) keeps the disposable keychain and the journal; recover cleans it only after every launch is gone', { timeout: 120_000 }, async () => {
  const w = world();
  await started(w);
  sb(w);
  const pf = cf(w, 'v-pids.json'), kc = fakeKc();
  let removes = 0;
  const ops: KcOps = { ...kc, remove: (f) => { removes++; return kc.remove(f); } };
  const live = spawn('/bin/sleep', ['30'], { detached: true, stdio: 'ignore' }), exited = new Promise((r) => live.on('exit', r));
  writeFileSync(pf, JSON.stringify([{ cmd: ['/bin/sleep', '30'], pid: live.pid, pgid: live.pid, lstart: null }])); // a launch whose group still runs
  await agroup(w, { sandbox: false, kc: ops, logShow: () => '', settle: 0, ident: () => LS });
  assert.deepEqual([removes, existsSync(kc.made[0]!), json(cf(w, 'a.json')).kcRestored, json(cf(w, 'journal.json')).kcRemoved], [0, true, false, undefined]);
  assert.ok(json(cf(w, 'journal.json')).steps.includes('kc-kept-unresolved-launch'));
  await assert.rejects(cfinish(w, true, ops), /still present/); // recover: stop first, so the keychain stays while the group runs
  assert.deepEqual([removes, existsSync(kc.made[0]!)], [0, true]);
  process.kill(-live.pid!, 'SIGKILL');
  await exited;
  assert.equal(await cfinish(w, true, ops), true);
  assert.deepEqual([removes, existsSync(kc.made[0]!)], [1, false]);
});

test('fourth fix-check 2: a hanging launch whose identity probe became unavailable still fails at its deadline, bounded, record kept', { timeout: 30_000 }, async () => {
  const w = world();
  await started(w);
  const pf = cf(w, 'v-pids.json'), cwd = realpathSync.native(w.base);
  let probes = 0;
  const ident = () => (probes++ === 0 ? LS : null); // identified at launch, unavailable at the deadline: no signal can be sent
  const t0 = Date.now();
  await assert.rejects(runIn(null, ['/bin/sleep', '30'], { PATH: '/usr/bin:/bin' }, cwd, pf, 500, ident), /passed its deadline and its group is still present/);
  assert.ok(Date.now() - t0 < 15_000); // bounded: deadline + 3 s + 2 s
  const [rec] = json(pf) as Launch[];
  assert.equal(rec!.lstart, LS); // the record stays for recovery
  process.kill(rec!.pid!, 0); // still running: nothing was signalled by number
  process.kill(-rec!.pid!, 'SIGKILL'); // the test's own cleanup
  for (let i = 0; i < 50; i++) { try { process.kill(-rec!.pid!, 0); } catch { break; } await new Promise((r) => setTimeout(r, 100)); }
  assert.equal(await cfinish(w, true), true);
});

test('fifth fix-check: the collector PROCESS exits after abandoning a hanging launch at its deadline; the record stays', { timeout: 60_000 }, async () => {
  const w = world();
  await started(w);
  const pf = cf(w, 'v-pids.json'), cwd = realpathSync.native(w.base), drv = join(w.base, 'driver.mjs');
  // the CLI's own pattern (main: a BlockError only sets process.exitCode), with a hanging verb and a probe unavailable after the launch
  writeFileSync(drv, [
    'import { runIn } from ' + JSON.stringify(pathToFileURL(join(import.meta.dirname, 'jq-claude.ts')).href) + ';',
    'let n = 0;',
    'try { await runIn(null, ["/bin/sleep", "30"], { PATH: "/usr/bin:/bin" }, ' + JSON.stringify(cwd) + ', ' + JSON.stringify(pf) + ', 500, () => (n++ === 0 ? ' + JSON.stringify(LS) + ' : null)); }',
    'catch (e) { process.stderr.write(String(e.message) + "\\n"); process.exitCode = e.code ?? 9; }',
  ].join('\n'));
  const t0 = Date.now(), r = spawnSync(process.execPath, [drv], { encoding: 'utf8', timeout: 30_000 });
  assert.deepEqual([r.status, r.signal, /passed its deadline and its group is still present/.test(r.stderr)], [1, null, true], r.stderr);
  assert.ok(Date.now() - t0 < 15_000); // deadline + 3 s + 2 s + start-up, never the child's 30 s
  const [rec] = json(pf) as Launch[];
  assert.equal(rec!.lstart, LS); // the journal keeps the launch for recovery
  process.kill(rec!.pid!, 0); // abandoned, not signalled: still running
  process.kill(-rec!.pid!, 'SIGKILL'); // the test's own cleanup
  for (let i = 0; i < 50; i++) { try { process.kill(-rec!.pid!, 0); } catch { break; } await new Promise((res) => setTimeout(res, 100)); }
  assert.equal(await cfinish(w, true), true);
});

test('aRules quotes paths safely; the live CLI refuses test overrides; one run at a time', async () => {
  assert.throws(() => aRules('/a"b', [], 'xaibo-v1cq-a-x'), /quoted safely/);
  assert.throws(() => aRules('/k', ['relative/x'], 'xaibo-v1cq-a-x'), /quoted safely/);
  assert.throws(() => aRules('/k', [], 'bad"tag'), /tag cannot be quoted/);
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'jq-claude.ts'), 'active'], { env: { ...process.env, XAIBO_V1CQ_RAW: '/tmp/x' }, encoding: 'utf8' });
  assert.deepEqual([r.status, /refused in the live block/.test(r.stderr)], [3, true]);
  const w = world();
  mkdirSync(join(w.raw, 'jq', 'discover'), { recursive: true });
  writeFileSync(join(w.raw, 'jq', 'discover', 'active'), 'agy'); // the agy part still active
  await assert.rejects(cinit(w, w.claude, '/usr/bin:/bin'), /did not finish/);
});

test('GC-2 e5: the exported jq-claude evidence is numberless (no prompt count); the committed file too', () => {
  const nums: string[] = [];
  const walk = (v: unknown, p: string) => { if (typeof v === 'number') nums.push(p); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p + '/' + k); };
  walk(JSON.parse(JSON.stringify(cevidence('2.1.341', [{ agent: 'claude', group: 'jq', criterion: 'pass', result: 'verified', reason: 'all' }]))), '');
  walk(JSON.parse(readFileSync(join(import.meta.dirname, 'evidence', 'v1c-mcp-q-jq-claude.json'), 'utf8')), '/committed');
  assert.deepEqual(nums, []);
});
