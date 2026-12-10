// V1C record N Part B: the t11 collector on synthetic temp profiles only (env overrides; never ~/.xaibo-spike-profiles, the real repo
// .cache, a live agent, in-profile, sandbox-exec or guard.ts). The three starts go through discover's callD with a fake launcher (the test
// seam) that prints a canned stream (and, for codex, leaves one new rollout); claude's route runs against test/helpers/fake-claude.ts.
// Round trips per agent (init, sole, b0, production install, b1 with b0's reported model, b2 with the exact allowance, production removal,
// restore, finish), the prompt cap and order, recover after a kill, credential files untouched, one run at a time, refused overrides.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGrants } from '../../src/mcp/grants.ts';
import { NOTICE } from '../../src/mcp/envelope.ts';
import { writeFakeClaude } from '../../test/helpers/fake-claude.ts';
import { openStore } from '../../src/service/store/db.ts';
import { VISIBLE_EVENT } from '../../src/service/history/visible.ts';
import { ctx, type Ctx } from './block.ts';
import { jqCtx, jsnap } from './jq.ts';
import { CLAUDE_ALLOW, NO_TOOL_SEARCH, READ_TOOLS, evaluateT11, toolName, type Label, type TAgent } from './t11-criteria.ts';
import { codexTomlSole, tactive, tallow, tcall, tctx, tdone, tfinish, tinit, tinstall, tload, tp, tremove, trestore, tsole, tversion } from './t11.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const M = 'model-x', TOML = 'model = "o3"\n\n[tui]\nx = 1\n', SETTINGS = JSON.stringify({ colorScheme: 'dark', permissions: { allow: ['view_file(*)'] } });
const V = { codex: '0.160.0', claude: '2.1.341', agy: '1.5.6' };
function world(a: TAgent) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'v1ct11-')));
  dirs.push(base);
  const profiles = join(base, 'profiles'), res = join(base, 'res'), p = join(profiles, a + '-a'), home = join(p, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  writeFileSync(join(p, 'versions.log'), 'd\tx ' + V[a] + '\tx ' + V[a] + '\n');
  if (a === 'codex') { mkdirSync(join(home, '.codex', 'sessions'), { recursive: true }); writeFileSync(join(home, '.codex', 'config.toml'), TOML); writeFileSync(join(home, '.codex', 'auth.json'), 'secret-1'); }
  if (a === 'agy') {
    for (const d of ['config', 'antigravity-cli']) mkdirSync(join(home, '.gemini', d), { recursive: true });
    writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), '');
    writeFileSync(join(home, '.gemini', 'antigravity-cli', 'settings.json'), SETTINGS);
    writeFileSync(join(home, '.gemini', 'oauth_creds.json'), 'secret-1');
  }
  if (a === 'claude') {
    mkdirSync(join(home, '.claude'), { recursive: true });
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ theme: 'dark' }));
    writeFileSync(join(home, '.claude', '.claude.json'), JSON.stringify({ numStartups: 3 }));
    writeFileSync(join(home, '.claude', '.credentials.json'), 'secret-1');
  }
  mkdirSync(res);
  for (const h of ['xaibo-mcp', 'xaibo-mcp-server']) writeFileSync(join(res, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const claude = join(base, 'fake-claude');
  writeFakeClaude(claude);
  const c = ctx({ XAIBO_V1CQ_RAW: join(base, 'raw'), XAIBO_V1CQ_PROFILES: profiles, XAIBO_V1CQ_PROJECT: join(base, 'proj'), XAIBO_V1CQ_RESOURCES: res });
  return { ...c, a, base, home, claude, n: 0 };
}
type W = ReturnType<typeof world>;
const J = (x: unknown) => JSON.stringify(x);
const lines = (...xs: unknown[]) => xs.map(J).join('\n') + '\n';
/** A fake in-profile launcher for one start: records its argv (after --), prints the canned stream, codex: leaves one new rollout. */
function launcher(w: W, stream: string, rollout?: string): { file: string; args: string } {
  const n = ++w.n, out = join(w.base, 'stream-' + n), args = join(w.base, 'args-' + n), file = join(w.base, 'launch-' + n + '.sh');
  writeFileSync(out, stream);
  const day = join(w.home, '.codex', 'sessions', '2026', '12', '09');
  if (rollout) writeFileSync(out + '.roll', rollout);
  writeFileSync(file, '#!/bin/sh\nwhile [ "$1" != -- ]; do shift; done; shift\nprintf \'%s\\n\' "$@" > \'' + args + '\'\ncat \'' + out + '\'\n'
    + (rollout ? "mkdir -p '" + day + "' && cp '" + out + ".roll' '" + day + "/rollout-" + n + ".jsonl'\n" : ''), { mode: 0o755 });
  return { file, args };
}
const argsOf = (l: { args: string }) => readFileSync(l.args, 'utf8').trimEnd().split('\n');
const rec = (w: W) => JSON.parse(readFileSync(tp(w, w.a, 't11.json'), 'utf8')) as { granted: string[]; others: string[]; model: string | null; prompts: Label[] };
const ans = (w: W): Record<string, string> => { const g = rec(w).granted; return { sessions: J({ items: g.map((ref) => ({ ref })) }), session: J({ ref: g[0] }), search: J({ items: [{ ref: g[0], snippet: 'alpha' }] }),
  usage: J({ notice: NOTICE, as_of: 1, kind: 'sessions', tokens: {}, cost: {}, sessions_counted: g.length, complete: true, truncated: false }) }; };
// per agent canned streams
const ev = (type: string, p: Record<string, unknown>) => ({ type: 'event_msg', payload: { type, ...p } });
const rollout = (n: number) => lines({ type: 'turn_context', payload: { turn_id: 't1', model: M } }, ev('task_started', { turn_id: 't1' }),
  { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'instructions' }] } }, { type: 'world_state', payload: { state: { host_skills: [] } } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Reply with the single word OK.' }] } },
  ev('token_count', { info: { last_token_usage: { input_tokens: n, cached_input_tokens: 9 } } }), ev('task_complete', { turn_id: 't1' }));
function quiet(w: W, registered: boolean): string {
  if (w.a === 'codex') return lines({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'OK' } });
  if (w.a === 'agy') return lines({ event: 'init', conversation_id: 'c1' }, { event: 'result', result: { conversation_id: 'c1' } });
  return lines({ type: 'system', subtype: 'init', model: M, tools: ['Read', ...(registered ? READ_TOOLS.map((t) => toolName('claude', t)) : [])],
    mcp_servers: registered ? [{ name: 'plugin:xaibo-mcp:xaibo', status: 'connected' }] : [], plugins: registered ? [{ name: 'xaibo-mcp', path: '/d' }] : [] },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'OK' }], usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: registered ? 900 : 100 } } });
}
function four(w: W): string {
  const A = ans(w);
  const g = rec(w).granted, X: Record<string, unknown> = { sessions: {}, session: { ref: g[0] }, search: { query: 'alpha' }, usage: { kind: 'sessions' } };
  if (w.a === 'codex') return lines(...READ_TOOLS.map((t, i) => ({ type: 'item.completed', item: { id: 'i' + i, type: 'mcp_tool_call', server: 'xaibo', tool: t, arguments: X[t], status: 'completed', error: null, result: { content: [{ type: 'text', text: A[t] }] } } })));
  if (w.a === 'agy') return lines(...READ_TOOLS.flatMap((t, i) => ['ACTIVE', 'DONE'].map((state) => ({ event: 'step_update', step_update: { conversation_id: 'c1', step_index: i, state, step_type: 'tool',
    tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'xaibo', ToolName: t, Arguments: X[t] }, ...(state === 'DONE' ? { output: A[t] } : {}) } } }))));
  return lines({ type: 'system', subtype: 'init', model: M, tools: READ_TOOLS.map((t) => toolName('claude', t)) },
    { type: 'assistant', message: { id: 'm1', usage: {}, content: READ_TOOLS.map((t, i) => ({ type: 'tool_use', id: 'tu' + i, name: toolName('claude', t), input: X[t] })) } },
    ...READ_TOOLS.map((t, i) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu' + i, content: A[t] }] } })));
}
async function start(w: W, label: Label) {
  const l = launcher(w, label === 'b2' ? four(w) : quiet(w, label === 'b1'), w.a === 'codex' ? rollout(label === 'b1' ? 1700 : 1000) : undefined);
  assert.equal(await tcall(w, label, l.file), 0);
  return argsOf(l);
}
async function begin(w: W) {
  await tinit(w, w.a, w.claude, '/usr/bin:/bin');
  tversion(w, 'pre');
  if (w.a === 'agy') jsnap(tctx(w));
  tsole(w);
}

for (const a of ['codex', 'agy', 'claude'] as const) {
  test(a + ': init, sole, b0 (default model), route install, b1 (b0\'s model), b2 (exact allowance), route removal, restore, finish; credentials untouched', { timeout: 120_000 }, async () => {
    const w = world(a);
    await begin(w);
    await assert.rejects(tcall(w, 'b1'), /order/); // nothing launched, nothing counted
    const x0 = await start(w, 'b0');
    assert.equal(x0.includes(M), false); // b0: the agent's default model
    assert.equal(rec(w).model, a === 'agy' ? null : M); // the model the agent reported (agy's stream carries none here)
    await tinstall(w);
    if (a === 'codex') assert.match(readFileSync(join(w.home, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.xaibo\]/);
    if (a === 'agy') assert.match(readFileSync(join(w.home, '.gemini', 'config', 'mcp_config.json'), 'utf8'), /xaibo/);
    const x1 = await start(w, 'b1');
    const flag = a === 'codex' ? '-m' : '--model';
    assert.deepEqual(a === 'agy' ? x1 : x1.filter((s, i) => !(s === flag || x1[i - 1] === flag)), x0); // b1 = b0 + the reported model only
    if (a !== 'agy') assert.deepEqual(x1.slice(x1.indexOf(flag), x1.indexOf(flag) + 2), [flag, M]);
    if (a === 'claude') assert.ok(x0.includes(NO_TOOL_SEARCH) && x1.includes(NO_TOOL_SEARCH));
    if (a === 'agy') {
      await assert.rejects(tcall(w, 'b2'), /allow first/);
      tallow(w);
      assert.deepEqual(JSON.parse(readFileSync(join(w.home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')).permissions.allow,
        ['view_file(*)', ...READ_TOOLS.map((t) => 'mcp(xaibo/' + t + ')')]);
    }
    if (a === 'agy') writeFileSync(join(w.home, '.gemini', 'oauth_creds.json'), 'secret-2'); // agy refreshed its sign-in during the run
    const x2 = await start(w, 'b2');
    if (a === 'claude') assert.deepEqual(x2.slice(x2.indexOf('--allowedTools')), ['--allowedTools', CLAUDE_ALLOW]);
    else assert.equal(x2.includes('--allowedTools'), false);
    await assert.rejects(tcall(w, 'b2'), /budget/); // a 4th start (or a retry) is refused
    assert.deepEqual(rec(w).prompts, ['b0', 'b1', 'b2']);
    await tremove(w);
    if (a === 'codex') assert.equal(readFileSync(join(w.home, '.codex', 'config.toml'), 'utf8'), TOML);
    if (a === 'agy') { trestore(w); assert.equal(readFileSync(join(w.home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'), SETTINGS); assert.equal(readFileSync(join(w.home, '.gemini', 'config', 'mcp_config.json')).length, 0); }
    else assert.throws(() => trestore(w), /agy only/);
    tversion(w, 'post');
    tdone(w);
    assert.equal(await tfinish(w), true);
    assert.equal(tactive(w), null);
    const cred = a === 'codex' ? join(w.home, '.codex', 'auth.json') : a === 'agy' ? join(w.home, '.gemini', 'oauth_creds.json') : join(w.home, '.claude', '.credentials.json');
    assert.equal(readFileSync(cred, 'utf8'), a === 'agy' ? 'secret-2' : 'secret-1'); // never copied, overwritten or deleted
    assert.equal(existsSync(join(tp(w, a), 'backup-l', 'home', '.gemini', 'oauth_creds.json')), false);
    const out = evaluateT11({ ...tload(w, a)!, guards: { ['t11-' + a]: 'MATCH' } });
    const r = (k: string) => { const y = out.rows.find((z) => z.criterion === k)!; return y.result + ':' + y.reason; };
    assert.deepEqual(['version', 'sole', 'install', 'b0', 'b1', 'b2', 'removal', 'pass'].map(r), ['verified:pinned', 'verified:sole', 'verified:route-installed',
      'verified:' + (a === 'agy' ? 'no-tool-calls' : 'one-request-no-tools'), 'verified:' + (a === 'agy' ? 'no-tool-calls' : 'one-request-no-tools'), 'verified:four-calls-grant-exact',
      'verified:route-removed', 'verified:all']);
    assert.equal(r('b2-launched'), 'invalid:no-sampler'); // no sampler in tests (supplementary)
    assert.deepEqual(out.m10, a === 'codex' ? { status: 'measured', reason: 'single-pair-delta', delta: 700 } : a === 'claude' ? { status: 'measured', reason: 'single-pair-delta', delta: 800 }
      : { status: 'unavailable', reason: 'no-verified-usage-source' });
    if (a === 'agy') assert.equal(tload(w, a)!.credentialChanged, true);
  });
}

test('recover after a kill: codex between b1 and b2 (removal through the route, config back), agy after the allowance (settings back); rows say recovered', async () => {
  const w = world('codex');
  await begin(w);
  await start(w, 'b0');
  await tinstall(w);
  await start(w, 'b1');
  assert.equal(await tfinish(w, true), true); // run.sh recover, after its fail-closed waits
  assert.equal(readFileSync(join(w.home, '.codex', 'config.toml'), 'utf8'), TOML);
  assert.equal(readFileSync(join(w.home, '.codex', 'auth.json'), 'utf8'), 'secret-1');
  assert.equal(tactive(w), null);
  assert.deepEqual(readGrants(tp(w, 'codex', 'data')) ?? [], []);
  assert.deepEqual(evaluateT11(tload(w, 'codex')!).rows.map((x) => x.reason), ['recovered']);
  const g = world('agy');
  await begin(g);
  await start(g, 'b0');
  await tinstall(g);
  await start(g, 'b1');
  tallow(g);
  writeFileSync(join(g.home, '.gemini', 'oauth_creds.json'), 'secret-2');
  assert.equal(await tfinish(g, true), true);
  assert.equal(readFileSync(join(g.home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'), SETTINGS);
  assert.equal(readFileSync(join(g.home, '.gemini', 'config', 'mcp_config.json')).length, 0);
  assert.equal(readFileSync(join(g.home, '.gemini', 'oauth_creds.json'), 'utf8'), 'secret-2');
  assert.deepEqual(evaluateT11(tload(g, 'agy')!).m10, { status: 'unavailable', reason: 'recovered' });
});

test('a start the collector journaled but that was killed still counts; order and state refusals; sole-source refusal', async () => {
  const w = world('codex');
  await begin(w);
  await assert.rejects(tinstall(w), /after b0/);
  writeFileSync(join(w.base, 'killed.sh'), '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
  assert.equal(await tcall(w, 'b0', join(w.base, 'killed.sh')), 137); // the start was killed: it is spent anyway
  assert.deepEqual(rec(w).prompts, ['b0']);
  await assert.rejects(tcall(w, 'b0'), /budget/);
  await tfinish(w, true);
  const x = world('codex');
  writeFileSync(join(x.home, '.codex', 'config.toml'), TOML + '[mcp_servers.other]\ncommand = "/bin/xaibo-old"\n');
  await tinit(x, 'codex');
  tversion(x, 'pre');
  assert.throws(() => tsole(x), /competing xaibo registration/);
  await assert.rejects(tcall(x, 'b0'), /sole-source/);
  await tfinish(x, true);
  const v = world('agy');
  writeFileSync(join(v.base, 'profiles', 'agy-a', 'versions.log'), 'd\tx 1.5.7\tx 1.5.7\n');
  await tinit(v, 'agy');
  assert.throws(() => tversion(v, 'pre'), /not the one under test/);
  await tfinish(v, true);
});

test('one run at a time across parts; the live CLI refuses test overrides', async () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 't11.ts'), 'active'], { env: { ...process.env, XAIBO_V1CQ_RAW: '/tmp/x' }, encoding: 'utf8' });
  assert.deepEqual([r.status, /refused in the live block/.test(r.stderr)], [3, true]);
  const w = world('agy');
  mkdirSync(join(w.raw, 'jq', 'discover'), { recursive: true });
  writeFileSync(join(w.raw, 'jq', 'discover', 'active'), 'agy'); // a J-Q part still active
  await assert.rejects(tinit(w, 'agy'), /did not finish/);
  const x = world('codex');
  await tinit(x, 'codex');
  await assert.rejects(tinit(x, 'agy'), /did not finish/); // t11 codex active: no other t11 agent
  assert.equal(await tfinish(x, true), true);
  await assert.rejects(tinit(x, 'codex'), /earlier t11 raw dir/);
  assert.equal(existsSync(join(jqCtx(tctx(x)).raw, 'discover', 'codex', 'journal.json')), true); // block's codex part lives in t11's tree
});

// Live run 2026-12-09: a Codex project trust entry for a path under the repo (named Xaibo) refused the sole check; only a real registration may
test('codex sole-source: a trust entry naming a path with xaibo passes; an mcp server, the marker block or an unparsable file refuses', () => {
  assert.equal(codexTomlSole('model = "o3"\n[projects."/tmp/Xaibo/x"]\ntrust_level = "trusted"\n'), true);
  assert.equal(codexTomlSole(''), true);
  assert.equal(codexTomlSole('[mcp_servers.xaibo]\ncommand = "/bin/true"\n'), false);
  assert.equal(codexTomlSole('[mcp_servers.Other]\ncommand = "/d/integrations/bin/xaibo-mcp"\n'), false);
  assert.equal(codexTomlSole('[mcp_servers.other]\ncommand = "/bin/sh"\nargs = ["/d/bin/xaibo-mcp", "--registration", "x"]\n'), false);
  assert.equal(codexTomlSole('# >>> xaibo mcp\n# <<< xaibo mcp\n'), false);
  assert.equal(codexTomlSole('this is = = not toml'), false);
});

test('E1, E2 (V1C-CL): codex credential row unmeasured until finish; the seeded stores answer "alpha" in one granted and one ungranted session', async () => {
  for (const a of ['codex', 'agy'] as const) { // block.ts seed (codex) and discover.ts seedD (agy, claude), after the run's rekey
    const w = world(a);
    await tinit(w, a, w.claude, '/usr/bin:/bin');
    if (a === 'codex') assert.equal(tload(w, a)!.credentialChanged, null); // block's journal has not measured it yet
    const { db } = await openStore({ file: join(tp(w, a, 'data'), 'xaibo.db'), backupDir: join(tp(w, a, 'data'), 'backups') });
    const hits = (db.prepare(`SELECT DISTINCT 's' || e.session_id AS ref FROM event_fts m JOIN events e ON e.id = m.rowid WHERE event_fts MATCH 'alpha' AND ${VISIBLE_EVENT}`).all() as { ref: string }[]).map((x) => x.ref);
    db.close();
    const r = rec(w);
    assert.deepEqual(hits.sort(), [r.granted[0]!, r.others[0]!].sort());
    assert.equal(await tfinish(w, true), true);
  }
});
