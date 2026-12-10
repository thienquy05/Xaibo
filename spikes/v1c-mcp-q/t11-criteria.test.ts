// V1C record N Part B: t11-criteria on synthetic streams only (no agent, no profile). Every row branch, the three M10 sources and their
// refusals (missing / duplicate usage, deferred tools, tool calls in b0/b1, model and argv drift), b2's grant-exact judge (wrong refs, extra
// and missing calls, truncated streams), and Q-N1: the evidence's only number is m10.delta.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOTICE } from '../../src/mcp/envelope.ts';
import { B0_PROMPT, CLAUDE_ALLOW, NO_TOOL_SEARCH, READ_TOOLS, b2Prompt, evaluateT11, evidenceOf, reportedModel, toolName, type T11Captures, type TAgent, type TPrompt } from './t11-criteria.ts';

const G = ['s101', 's102'], O = ['s103', 's104'], ID = 'reg-own', M = 'model-x';
const J = (x: unknown) => JSON.stringify(x);
const lines = (...xs: unknown[]) => xs.map(J).join('\n');
/** src/mcp/tools/usage.ts kind sessions through envelope.ts ok(): the granted set counted, complete. */
const USAGE = { notice: NOTICE, as_of: 1, live: { included: false }, kind: 'sessions', tokens: { input: 1, complete: true }, cost: { amount: null }, sessions_counted: 2, complete: true, truncated: false };
const ANS: Record<string, string> = { sessions: J({ items: G.map((ref) => ({ ref })) }), session: J({ as_of: 1, ref: G[0], view: 'summary' }),
  search: J({ items: [{ ref: G[1], snippet: 'alpha' }] }), usage: J(USAGE) };
/** The b2 arguments the judge requires: session on the first sessions ref, search "alpha", usage kind sessions. */
const ARGS: Record<string, Record<string, unknown>> = { sessions: {}, session: { ref: G[0] }, search: { query: 'alpha' }, usage: { kind: 'sessions' } };
const short = (name: string) => name.split(/__|\//).at(-1)!;
const head = ['/bin/sh', '-c', 'x', 'sh', '/p'];
function argvOf(a: TAgent, label: 'b0' | 'b1' | 'b2', model: string | null = M): string[] {
  const p = label === 'b2' ? b2Prompt(a) : B0_PROMPT, m = label !== 'b0' && model ? [a === 'codex' ? '-m' : '--model', model] : [];
  if (a === 'codex') return [...head, 'codex', 'exec', '--json', '-C', '/p', ...m, p];
  if (a === 'agy') return [...head, 'agy', '--print', p, '--output-format', 'stream-json', ...m];
  return [...head, '/usr/bin/env', NO_TOOL_SEARCH, '/c', '-p', p, '--output-format', 'stream-json', '--verbose', ...m, ...(label === 'b2' ? ['--allowedTools', CLAUDE_ALLOW] : [])];
}
// ---- claude
/** Claude's init: a registered start also names the plugin's server and the plugin (2.1.340's shape for xaibo-mcp@xaibo-mcp). */
const XSRV = { name: 'plugin:xaibo-mcp:xaibo', status: 'connected' }, XPLUG = { name: 'xaibo-mcp', path: '/d' };
const cInit = (tools: string[], model: string | null = M) => { const reg = tools.some((t) => t.includes('xaibo'));
  return { type: 'system', subtype: 'init', tools, mcp_servers: reg ? [XSRV] : [], plugins: reg ? [XPLUG] : [], ...(model ? { model } : {}) }; };
const XT = READ_TOOLS.map((t) => toolName('claude', t));
const asst = (id: string, content: unknown[], usage: unknown = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100 }) => ({ type: 'assistant', message: { id, usage, content } });
const cQuiet = (tools: string[], usage?: unknown) => lines(cInit(['Read', ...tools]), asst('m1', [{ type: 'text', text: 'OK' }], usage), { type: 'result', subtype: 'success' });
const cB2 = (calls: [string, string, string | null, boolean?, Record<string, unknown>?][]) => lines(cInit(['Read', ...XT]), asst('m1', calls.map(([id, name, , , args]) => ({ type: 'tool_use', id, name, input: args ?? ARGS[short(name)] ?? {} }))),
  ...calls.filter(([, , t]) => t !== null).map(([id, , text, err]) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: !!err, content: [{ type: 'text', text }] }] } })));
const cGood = () => cB2(READ_TOOLS.map((t, i) => ['tu' + i, toolName('claude', t), ANS[t]!]));
// ---- codex
const xQuiet = (n: number) => lines({ type: 'thread.started' }, { type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'OK' } }, { type: 'turn.completed', usage: { input_tokens: n + 7, cached_input_tokens: 3 } });
const xItem = (id: string, tool: string, text: string | null, status = 'completed', server = 'xaibo', args: unknown = ARGS[tool] ?? {}) => ({ type: 'item.completed', item: { id, type: 'mcp_tool_call', server, tool, arguments: args, status, error: null, result: text === null ? null : { content: [{ type: 'text', text }] } } });
const xB2 = () => lines(...READ_TOOLS.map((t, i) => xItem('i' + i, t, ANS[t]!)), { type: 'item.completed', item: { id: 'i9', type: 'agent_message', text: 'OK' } });
const ev = (type: string, p: Record<string, unknown>) => ({ type: 'event_msg', payload: { type, ...p } });
const tokens = (input: unknown, extra: Record<string, unknown> = {}) => ev('token_count', { info: { last_token_usage: { input_tokens: input, cached_input_tokens: 40, output_tokens: 2 } }, ...extra });
const roll = (...xs: unknown[]) => ({ text: lines(...xs), truncated: false, files: 1 });
/** The context the turn starts from (fix-check context drift): developer/user messages before the turn's own prompt, and world_state. */
const dev = (text: string) => ({ type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text }] } });
const ask = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: B0_PROMPT }] } };
const world = (skills: string[]) => ({ type: 'world_state', payload: { state: { host_skills: skills } } });
const CTX = [dev('Skills: s1, s2'), world(['s1', 's2']), ask];
const rGood = (n: number, model = M, ctx: unknown[] = CTX) => roll({ type: 'session_meta', payload: {} }, { type: 'turn_context', payload: { turn_id: 't1', model } }, ev('task_started', { turn_id: 't1' }), ...ctx,
  ev('token_count', { info: null }), tokens(n), ev('task_complete', { turn_id: 't1' }));
// ---- agy
const st = (i: number, state: string, tool: string, info: Record<string, unknown> = {}, args: unknown = ARGS[tool] ?? {}) => ({ event: 'step_update', step_update: { conversation_id: 'c1', step_index: i, state, step_type: 'tool',
  tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'xaibo', ToolName: tool, Arguments: args }, ...info } } });
const aQuiet = lines({ event: 'init', conversation_id: 'c1' }, { event: 'step_update', step_update: { conversation_id: 'c1', step_index: 1, state: 'DONE', step_type: 'agent_response', usage: { input_tokens: 9 } } }, { event: 'result', result: { conversation_id: 'c1' } });
const aB2 = (tools: readonly string[] = READ_TOOLS) => lines({ event: 'init', conversation_id: 'c1' }, ...tools.flatMap((t, i) => [st(i + 2, 'ACTIVE', t), st(i + 2, 'DONE', t, { output: ANS[t] ?? '{}' })]));

const P = (stream: string, argv: string[], more: Partial<TPrompt> = {}): TPrompt => ({ stream, truncated: false, exit: 0, argv, ...more });
function cap(a: TAgent, over: Partial<T11Captures> = {}): T11Captures {
  const launched = { sampled: true, ids: [ID], nonLoopback: false };
  const v = { codex: '0.160.0', claude: '2.1.341', agy: '1.5.6' }[a];
  const b = a === 'claude' ? { b0: P(cQuiet([]), argvOf(a, 'b0')), b1: P(cQuiet(XT, { input_tokens: 10, cache_creation_input_tokens: 900, cache_read_input_tokens: 100 }), argvOf(a, 'b1')), b2: P(cGood(), argvOf(a, 'b2'), { launched }) }
    : a === 'codex' ? { b0: P(xQuiet(1000), argvOf(a, 'b0'), { rollout: rGood(1000) }), b1: P(xQuiet(1800), argvOf(a, 'b1'), { rollout: rGood(1800) }), b2: P(xB2(), argvOf(a, 'b2'), { rollout: rGood(5), launched }) }
    : { b0: P(aQuiet, argvOf(a, 'b0', null)), b1: P(aQuiet, argvOf(a, 'b1', null)), b2: P(aB2(), argvOf(a, 'b2', null), { launched }) };
  return { agent: a, version: v, sole: true, installed: true, id: ID, removed: true, granted: G, others: O, allowance: a === 'agy', ...b,
    guards: { ['t11-' + a]: 'MATCH' }, recovered: false, emergency: false, credentialChanged: false, ...over };
}
const run = (c: T11Captures) => evaluateT11(c);
const row = (c: T11Captures, k: string) => { const x = run(c).rows.find((y) => y.criterion === k); return x ? x.result + ':' + x.reason : 'absent'; };
const m10 = (c: T11Captures) => { const m = run(c).m10; return m.status + ':' + m.reason; };

test('claude: every row verified, inclusion eager, M10 = U1 - U0 of the first request (input + cache creation + cache read)', () => {
  const out = run(cap('claude'));
  assert.deepEqual(out.rows.map((r) => r.criterion + '=' + r.result + ':' + r.reason), ['version=verified:pinned', 'sole=verified:sole', 'install=verified:route-installed',
    'b0=verified:one-request-no-tools', 'b1=verified:one-request-no-tools', 'comparable=verified:same-version-model-argv-context', 'inclusion=verified:eager-listed',
    'b2=verified:four-calls-grant-exact', 'b2-other-calls=verified:none', 'b2-launched=verified:launched-own', 'b2-lsof=verified:loopback-only', 'removal=verified:route-removed', 'guard=verified:match',
    'credential-changed=verified:no', 'pass=verified:all']);
  assert.deepEqual(out.m10, { status: 'measured', reason: 'single-pair-delta', delta: 1010 - 115 });
  assert.deepEqual(out.raw.u0, { total: 115, parts: { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100 } }); // components: raw only
  assert.deepEqual(out.raw.models, { b0: M, b1: M });
});

test('Q-N1: the evidence is a closed allowlist and m10.delta is its only number; unavailable has no delta', () => {
  const nums: string[] = [];
  const walk = (v: unknown, p: string) => { if (typeof v === 'number') nums.push(p); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, p + '/' + k); };
  const e = evidenceOf('claude', '2.1.341', run(cap('claude')));
  walk(JSON.parse(JSON.stringify(e)), '');
  assert.deepEqual(nums, ['/m10/delta']);
  assert.deepEqual(Object.keys(e).sort(), ['agent', 'block', 'm10', 'part', 'record', 'rows', 'versions']);
  assert.ok(e.rows.every((r) => Object.keys(r).join() === 'criterion,result,reason'));
  assert.equal(JSON.stringify(e).includes(M), false); // the model name stays raw
  const u = evidenceOf('agy', '1.5.6', run(cap('agy')));
  nums.length = 0;
  walk(JSON.parse(JSON.stringify(u)), '');
  assert.deepEqual([nums, u.m10], [[], { status: 'unavailable', reason: 'no-verified-usage-source' }]);
});

test('claude inclusion [N4]: env not set, a tool-search tool advertised, the four tools not listed or no init -> M10 deferred-or-inclusion-unverified', () => {
  const c = cap('claude');
  const noEnv = (x: string[]) => x.filter((y) => y !== NO_TOOL_SEARCH);
  const cases: [Partial<T11Captures>, string][] = [
    [{ b0: { ...c.b0!, argv: noEnv(c.b0!.argv!) }, b1: { ...c.b1!, argv: noEnv(c.b1!.argv!) } }, 'unverified:env-not-set'],
    [{ b1: { ...c.b1!, stream: cQuiet([...XT, 'ToolSearch']) } }, 'unverified:tool-search-advertised'],
    [{ b1: { ...c.b1!, stream: cQuiet(XT.slice(1)) } }, 'unverified:tools-not-listed'],
    [{ b1: { ...c.b1!, stream: lines(asst('m1', [])) } }, 'unverified:no-init']];
  for (const [o, want] of cases) {
    const x = cap('claude', o);
    assert.equal(row(x, 'inclusion'), want);
    assert.equal(m10(x), 'unavailable:deferred-or-inclusion-unverified', want); // inclusion is judged before comparability
  }
});

test('b0/b1 validity: tool calls, a registered b0, several requests, missing usage, a non-zero exit, truncated -> the pair is invalid, no retry', () => {
  const c = cap('claude');
  const cases: [Partial<T11Captures>, string, string][] = [
    [{ b0: { ...c.b0!, stream: lines(cInit([]), asst('m1', [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }])) } }, 'b0', 'invalid:tool-calls'],
    [{ b0: { ...c.b0!, stream: cQuiet(XT) } }, 'b0', 'invalid:registered'],
    [{ b1: { ...c.b1!, stream: lines(cInit(XT), asst('m1', []), asst('m2', [])) } }, 'b1', 'invalid:requests-not-one'],
    [{ b1: { ...c.b1!, stream: cQuiet(XT, { input_tokens: 3 }) } }, 'b1', 'invalid:usage-missing'],
    [{ b1: { ...c.b1!, stream: cQuiet(XT, { input_tokens: 3, cache_creation_input_tokens: 1.5, cache_read_input_tokens: 0 }) } }, 'b1', 'invalid:usage-missing'],
    [{ b0: { ...c.b0!, exit: 1 } }, 'b0', 'invalid:exit-nonzero'],
    [{ b0: { ...c.b0!, truncated: true } }, 'b0', 'invalid:truncated'],
    [{ b1: null }, 'b1', 'not-run:no-prompt']];
  for (const [o, k, want] of cases) {
    const x = cap('claude', o);
    assert.equal(row(x, k), want);
    assert.equal(m10(x), want === 'not-run:no-prompt' ? 'unavailable:not-run' : 'unavailable:pair-invalid', want);
  }
});

test('comparability [N3]: b0 and b1 report different or no models, argv drift, an unpinned version -> M10 not comparable', () => {
  const c = cap('claude'), x = cap('codex');
  const cases: [T11Captures, string][] = [
    [cap('claude', { b1: { ...c.b1!, stream: lines(cInit(['Read', ...XT], 'model-y'), asst('m1', [])) } }), 'model-differs'],
    [cap('claude', { b0: { ...c.b0!, stream: lines(cInit([], null), asst('m1', [])) } }), 'model-missing'],
    [cap('claude', { b1: { ...c.b1!, argv: [...c.b1!.argv!, '--debug'] } }), 'argv-differs'],
    [cap('claude', { b0: { ...c.b0!, argv: argvOf('claude', 'b1') } }), 'argv-differs'], // b0 must run the default model (no argument)
    [cap('claude', { b1: { ...c.b1!, argv: argvOf('claude', 'b1', 'model-y') } }), 'argv-differs'], // b1 passes exactly what b0 reported
    [cap('codex', { b1: { ...x.b1!, rollout: rGood(1800, 'model-y') } }), 'model-differs'],
    [cap('claude', { version: '2.1.339' }), 'version']];
  for (const [y, want] of cases) { assert.equal(row(y, 'comparable'), 'invalid:' + want); assert.equal(m10(y), 'unavailable:not-comparable', want); }
});

test('context drift: codex pre-prompt developer/user messages and world_state, claude init without the registration\'s own entries', () => {
  const x = cap('codex'), y = (b1ctx: unknown[]) => cap('codex', { b1: { ...x.b1!, rollout: rGood(1800, M, b1ctx) } });
  const drift = (c: T11Captures, want: string, m: string) => { assert.equal(row(c, 'comparable'), want); assert.equal(m10(c), m); };
  drift(y([dev('Skills: s1, s2, plugin-a, plugin-b'), world(['s1', 's2']), ask]), 'invalid:context-drift', 'unavailable:context-drift'); // the live case
  drift(y([dev('Skills: s1, s2'), world(['s1']), ask]), 'invalid:context-drift', 'unavailable:context-drift');
  drift(y([world(['s1', 's2']), dev('Skills: s1, s2'), ask, dev('later'), world(['s1', 's2'])]), 'invalid:context-drift', 'unavailable:context-drift'); // another world_state
  drift(y([dev('Skills: s1, s2'), ask]), 'invalid:no-context', 'unavailable:not-comparable'); // no world_state: fails closed
  drift(y([dev('Skills: s1, s2'), world(['s1', 's2'])]), 'invalid:no-context', 'unavailable:not-comparable'); // no prompt message
  drift(y([world(['s1', 's2']), ask]), 'invalid:no-context', 'unavailable:not-comparable'); // no message list
  // review 2: the exact prompt-message shape, exactly once; review 3: roles are part of the fingerprint
  const larger = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: B0_PROMPT }, { type: 'input_text', text: 'more' }] } };
  drift(y([dev('Skills: s1, s2'), world(['s1', 's2']), larger]), 'invalid:no-context', 'unavailable:not-comparable'); // prompt text inside a larger message
  drift(y([dev('Skills: s1, s2'), larger, world(['s1', 's2']), ask]), 'invalid:context-drift', 'unavailable:context-drift'); // ... is an ordinary message
  drift(y([dev('Skills: s1, s2'), world(['s1', 's2']), ask, ask]), 'invalid:no-context', 'unavailable:not-comparable'); // an ambiguous boundary
  const asUser = { type: 'response_item', payload: { ...dev('Skills: s1, s2').payload, role: 'user' } };
  drift(y([asUser, world(['s1', 's2']), ask]), 'invalid:context-drift', 'unavailable:context-drift'); // same content, other role
  drift(y([dev('Skills: s1, s2'), world(['s1', 's2']), ask, dev('after the prompt')]), 'verified:same-version-model-argv-context', 'measured:single-pair-delta');
  const c = cap('claude'), q = (init: Record<string, unknown>, tools: string[]) => lines({ ...cInit(['Read', ...tools]), ...init }, asst('m1', [{ type: 'text', text: 'OK' }]));
  const base = { cwd: '/p', permissionMode: 'default', skills: ['a'], slash_commands: ['x'], plugins: [], agents: ['g'] };
  const reg = (i: Record<string, unknown>) => ({ ...i, mcp_servers: [...((i.mcp_servers as unknown[]) ?? []), XSRV], plugins: [...((i.plugins as unknown[]) ?? []), XPLUG] });
  const pair = (i0: Record<string, unknown>, i1: Record<string, unknown>, add = true) => cap('claude', { b0: { ...c.b0!, stream: q(i0, []) }, b1: { ...c.b1!, stream: q(add ? reg(i1) : i1, XT) } });
  drift(pair({ ...base, mcp_servers: [], session_id: 'a', uuid: 'u1', messaging_socket_path: '/tmp/s/1.sock', written_at: 't1' }, { ...base, mcp_servers: [], session_id: 'b', uuid: 'u2', messaging_socket_path: '/tmp/s/2.sock', written_at: 't2', slash_commands: ['x', 'xaibo-mcp:anything'] }),
    'verified:same-version-model-argv-context', 'measured:single-pair-delta'); // only Xaibo's exact entries differ
  // review 1: only Xaibo's exact entries are removed; b1 must carry exactly them
  drift(pair({ ...base, mcp_servers: [] }, { ...base, mcp_servers: [{ name: 'other', status: 'connected' }] }), 'invalid:context-drift', 'unavailable:context-drift'); // another server
  const noRead = lines({ ...cInit(XT), ...reg(base) }, asst('m1', [{ type: 'text', text: 'OK' }]));
  drift(cap('claude', { b0: { ...c.b0!, stream: q(base, []) }, b1: { ...c.b1!, stream: noRead } }), 'invalid:context-drift', 'unavailable:context-drift'); // a built-in tool gone
  drift(pair(base, { ...base, mcp_servers: [XSRV] }, false), 'invalid:context-drift', 'unavailable:context-drift'); // b1 without the plugin entry
  drift(pair(base, { ...base, mcp_servers: [], plugins: [XPLUG] }, false), 'invalid:context-drift', 'unavailable:context-drift'); // b1 without the server entry
  drift(pair({ ...base, mcp_servers: [XSRV] }, base), 'invalid:context-drift', 'unavailable:context-drift'); // b0 already had the server
  drift(pair(base, { ...base, skills: ['a', 'b'] }), 'invalid:context-drift', 'unavailable:context-drift');
  drift(pair(base, { ...base, plugins: [{ name: 'other', path: '/o' }] }), 'invalid:context-drift', 'unavailable:context-drift');
  drift(pair(base, { ...base, permissionMode: 'acceptEdits' }), 'invalid:context-drift', 'unavailable:context-drift');
  // fix-check: the xaibo-mcp: prefix only exempts skills, slash_commands and agents; plugins only by the exact name
  drift(pair({ ...base, mcp_servers: [] }, { ...base, mcp_servers: [{ name: 'xaibo-mcp:other', status: 'connected' }] }), 'invalid:context-drift', 'unavailable:context-drift');
  drift(pair({ ...base, plugins: [] }, { ...base, plugins: [{ name: 'xaibo-mcp@other', path: '/o' }] }), 'invalid:context-drift', 'unavailable:context-drift');});

test('codex M10 source: the rollout sole turn, one usage-bearing token_count, input_tokens only (cached never added); turn.completed raw only', () => {
  const out = run(cap('codex'));
  assert.deepEqual(out.m10, { status: 'measured', reason: 'single-pair-delta', delta: 800 });
  assert.deepEqual(out.raw.u1, { total: 1800, parts: { input_tokens: 1800, cached_input_tokens: 40 }, check: 1807 });
  assert.equal(row(cap('codex'), 'pass'), 'verified:all');
  const bad = (r: TPrompt['rollout'], want: string) => { const y = cap('codex', { b1: { ...cap('codex').b1!, rollout: r } }); assert.equal(row(y, 'b1'), 'invalid:' + want, want); assert.equal(m10(y), 'unavailable:pair-invalid'); };
  const base = [{ type: 'turn_context', payload: { turn_id: 't1', model: M } }, ev('task_started', { turn_id: 't1' })], end = ev('task_complete', { turn_id: 't1' });
  bad(null, 'no-rollout');
  bad({ ...rGood(1), files: 2 }, 'rollout-not-one');
  bad({ ...rGood(1), truncated: true }, 'rollout-truncated');
  bad(roll(...base, end), 'usage-missing');
  bad(roll(...base, tokens(5), tokens(6), end), 'usage-not-one');
  bad(roll(...base, tokens('5'), end), 'usage-not-integer');
  bad(roll(...base, tokens(5, { turn_id: 't2' }), end), 'usage-outside-turn');
  bad(roll(tokens(5), ...base, end), 'usage-outside-turn');
  bad(roll(...base, tokens(5), ev('task_complete', { turn_id: 't2' })), 'turn-mismatch');
  bad(roll(...base, tokens(5), ev('turn_aborted', { turn_id: 't1' }), end), 'turn-not-one');
  bad(roll(...base, { type: 'response_item', payload: { type: 'function_call', call_id: 'c' } }, tokens(5), end), 'tool-calls');
  const y = cap('codex', { b0: { ...cap('codex').b0!, stream: lines(xItem('i1', 'sessions', ANS.sessions!)) } });
  assert.equal(row(y, 'b0'), 'invalid:tool-calls');
});

test('b2 judge: four completed calls, one per tool, by call id; answers grant-exact against the seeded store', () => {
  const t = (n: string) => toolName('claude', n as never);
  const four = (f: (t: string, i: number) => [string, string, string | null, boolean?, Record<string, unknown>?]) => cap('claude', { b2: { ...cap('claude').b2!, stream: cB2(READ_TOOLS.map(f)) } });
  const ok = (x: string, i: number): [string, string, string | null] => ['tu' + i, t(x), ANS[x]!];
  const answer = (tool: string, text: string) => four((x, i) => (x === tool ? ['tu' + i, t(x), text] : ok(x, i)));
  assert.equal(row(answer('sessions', J({ items: [{ ref: G[0] }] })), 'b2'), 'negative:sessions-mismatch');
  assert.equal(row(answer('session', J({ ref: 's999' })), 'b2'), 'negative:session-ungranted');
  assert.equal(row(answer('search', J({ items: [{ ref: 's999' }] })), 'b2'), 'negative:search-ungranted');
  assert.equal(row(answer('usage', J({ kind: 'sessions', note: 'ref ' + O[0] })), 'b2'), 'negative:ungranted-ref');
  assert.equal(row(answer('usage', 'not json'), 'b2'), 'negative:usage-unparsed');
  // fix-check: the usage answer is the real envelope, scoped to the grant
  const { notice: _n, ...noNotice } = USAGE;
  for (const [body, want] of [[{}, 'usage-envelope'], [noNotice, 'usage-envelope'], [{ ...USAGE, kind: 'scopes' }, 'usage-envelope'],
    [{ ...USAGE, sessions_counted: 3 }, 'usage-count'], [{ ...USAGE, complete: false }, 'usage-envelope']] as const)
    assert.equal(row(answer('usage', J(body)), 'b2'), 'negative:' + want, J(body));
  // review 1: each call's arguments by call id
  const withArgs = (tool: string, args: Record<string, unknown>, text = ANS[tool]!) => four((x, i) => (x === tool ? ['tu' + i, t(x), text, false, args] : ok(x, i)));
  assert.equal(row(withArgs('session', { ref: G[1] }, J({ ref: G[1] })), 'b2'), 'negative:session-arg'); // granted, but not the first sessions ref
  assert.equal(row(withArgs('session', {}), 'b2'), 'negative:session-arg');
  assert.equal(row(withArgs('search', { query: 'beta' }), 'b2'), 'negative:search-arg');
  assert.equal(row(withArgs('usage', { kind: 'scopes' }), 'b2'), 'negative:usage-arg');
  assert.equal(row(withArgs('usage', { kind: 'sessions' }, J({ kind: 'sessions', items: [{ ref: O[1] }] })), 'b2'), 'negative:ungranted-ref');
  assert.equal(row(four((x, i) => (x === 'usage' ? ['tu' + i, t(x), 'Session not found', true] : ok(x, i))), 'b2'), 'negative:call-failed'); // a usage error
  const xa = (tool: string, args: unknown) => cap('codex', { b2: { ...cap('codex').b2!, stream: lines(...READ_TOOLS.map((n, i) => xItem('i' + i, n, ANS[n]!, 'completed', 'xaibo', n === tool ? args : ARGS[n]))) } });
  assert.equal(row(xa('session', { ref: 's999' }), 'b2'), 'negative:session-arg');
  assert.equal(row(xa('search', J({ query: 'alpha' })), 'b2'), 'verified:four-calls-grant-exact'); // arguments as a JSON string
  // E2 (V1C-CL): the seeded stores hold "alpha" in a granted and an ungranted session, so an empty answer proves nothing
  assert.equal(row(withArgs('search', { query: 'alpha' }, J({ items: [] })), 'b2'), 'negative:search-empty');
  assert.equal(row(withArgs('search', { query: 'alpha' }, J({ items: [{ ref: G[0] }, { ref: 's999' }] })), 'b2'), 'negative:search-ungranted');
  assert.equal(row(xa('usage', null), 'b2'), 'negative:usage-arg');
  const ux = cap('codex', { b2: { ...cap('codex').b2!, stream: lines(...READ_TOOLS.map((n, i) => (n === 'usage' ? { type: 'item.completed', item: { ...xItem('i' + i, n, ANS[n]!).item, result: { isError: true, content: [{ type: 'text', text: 'Invalid arguments' }] } } } : xItem('i' + i, n, ANS[n]!)))) } });
  assert.equal(row(ux, 'b2'), 'negative:call-failed');
  // review 2: b2's results count only after a clean exit
  for (const [exit, want] of [[1, 'exit-nonzero'], [137, 'signalled'], [null, 'no-exit']] as const) assert.equal(row(cap('claude', { b2: { ...cap('claude').b2!, exit } }), 'b2'), 'invalid:' + want);
  assert.equal(row(cap('codex', { b2: { ...cap('codex').b2!, exit: 137 } }), 'pass'), 'negative:b2');
  assert.equal(row(four((x, i) => (x === 'usage' ? ['tu' + i, t(x), 'Xaibo access not granted', true] : ok(x, i))), 'b2'), 'negative:call-failed');
  assert.equal(row(four((x, i) => (x === 'usage' ? ['tu' + i, t(x), null] : ok(x, i))), 'b2'), 'negative:no-result');
  assert.equal(row(four((x, i) => (x === 'usage' ? ['tu' + i, t('sessions'), ANS.sessions!] : ok(x, i))), 'b2'), 'negative:extra-call'); // sessions twice
  const extra = cap('claude', { b2: { ...cap('claude').b2!, stream: cB2([...READ_TOOLS.map(ok), ['tu9', 'Read', 'x']]) } });
  // live agy run 2026-12-09: the agent's own tools (agy read_file, Claude Read) are agent behaviour, allowed and reported apart
  assert.equal(row(extra, 'b2'), 'verified:four-calls-grant-exact');
  assert.equal(row(extra, 'b2-other-calls'), 'verified:other-calls');
  assert.equal(row(cap('claude'), 'b2-other-calls'), 'verified:none');
  // ... but any other call on Xaibo's own server (control, an unknown tool) is extra (Codex review)
  const xc = cap('claude', { b2: { ...cap('claude').b2!, stream: cB2([...READ_TOOLS.map(ok), ['tu9', 'mcp__plugin_xaibo-mcp_xaibo__control', 'x']]) } });
  assert.equal(row(xc, 'b2'), 'negative:extra-call');
  const xx = cap('codex', { b2: { ...cap('codex').b2!, stream: lines(...READ_TOOLS.map((n, i) => xItem('i' + i, n, ANS[n]!)), xItem('i9', 'control', 'x')) } });
  assert.equal(row(xx, 'b2'), 'negative:extra-call');
  const three = cap('claude', { b2: { ...cap('claude').b2!, stream: cB2(READ_TOOLS.slice(0, 3).map(ok)) } });
  assert.equal(row(three, 'b2'), 'negative:missing-call');
  assert.equal(row(cap('claude', { b2: { ...cap('claude').b2!, stream: cQuiet(XT) } }), 'b2'), 'negative:no-call');
  assert.equal(row(four((x) => ['tu', t(x), ANS[x]!]), 'b2'), 'invalid:ambiguous-call'); // one id for every call
  assert.equal(row(cap('claude', { b2: { ...cap('claude').b2!, truncated: true } }), 'b2'), 'invalid:truncated');
  assert.equal(row(cap('claude', { b2: { ...cap('claude').b2!, argv: argvOf('claude', 'b1') } }), 'b2'), 'negative:allowance-mismatch');
  assert.equal(row(cap('claude', { b2: null }), 'b2'), 'not-run:no-prompt');
  assert.equal(row(cap('claude', { b2: null }), 'pass'), 'negative:b2');
  const xb = cap('codex', { b2: { ...cap('codex').b2!, stream: lines(...READ_TOOLS.map((n, i) => xItem('i' + i, n, n === 'session' ? J({ ref: O[1] }) : ANS[n]!))) } });
  assert.equal(row(xb, 'b2'), 'negative:ungranted-ref');
  const xf = cap('codex', { b2: { ...cap('codex').b2!, stream: lines(...READ_TOOLS.map((n, i) => xItem('i' + i, n, ANS[n]!, n === 'search' ? 'failed' : 'completed'))) } });
  assert.equal(row(xf, 'b2'), 'negative:call-failed');
  const xo = cap('codex', { b2: { ...cap('codex').b2!, stream: lines(...READ_TOOLS.map((n, i) => xItem('i' + i, n, ANS[n]!, 'completed', n === 'usage' ? 'other' : 'xaibo'))) } });
  assert.equal(row(xo, 'b2'), 'negative:missing-call'); // another server's usage tool is never ours
});

test('agy: b2 four steps verified under the four rules; M10 unavailable (no verified usage source); an unknown shape naming xaibo is invalid', () => {
  assert.equal(row(cap('agy'), 'b2'), 'verified:four-calls-grant-exact');
  assert.equal(row(cap('agy'), 'b0'), 'verified:no-tool-calls');
  assert.equal(row(cap('agy'), 'pass'), 'verified:all');
  assert.equal(m10(cap('agy')), 'unavailable:no-verified-usage-source');
  assert.equal(row(cap('agy', { allowance: false }), 'b2'), 'negative:allowance-mismatch');
  assert.equal(row(cap('agy', { b2: { ...cap('agy').b2!, stream: aB2(READ_TOOLS.slice(0, 3)) } }), 'b2'), 'negative:missing-call');
  const odd = lines({ event: 'step_update', step_update: { state: 'DONE', step_type: 'tool', tool_name: 'xaibo' } });
  assert.equal(row(cap('agy', { b2: { ...cap('agy').b2!, stream: odd } }), 'b2'), 'invalid:unknown-shape');
  const err = lines(...READ_TOOLS.flatMap((n, i) => [st(i, 'ACTIVE', n), n === 'usage' ? st(i, 'ERROR', n, { error: { message: 'permission check failed' } }) : st(i, 'DONE', n, { output: ANS[n] })]));
  assert.equal(row(cap('agy', { b2: { ...cap('agy').b2!, stream: err } }), 'b2'), 'negative:call-failed');
  const q = lines(...READ_TOOLS.flatMap((n, i) => [st(i, 'ACTIVE', n, {}, n === 'search' ? J({ query: 'other' }) : ARGS[n]), st(i, 'DONE', n, { output: ANS[n] })]));
  assert.equal(row(cap('agy', { b2: { ...cap('agy').b2!, stream: q } }), 'b2'), 'negative:search-arg');
});

test('supplementary rows, removal, guard, recovered, emergency', () => {
  const l = (o: object) => cap('claude', { b2: { ...cap('claude').b2!, launched: { sampled: true, ids: [ID], nonLoopback: false, ...o } } });
  assert.equal(row(l({ ids: [ID, 'reg-other'] }), 'b2-launched'), 'negative:other-registration');
  assert.equal(row(l({ ids: [] }), 'b2-launched'), 'negative:not-launched');
  assert.equal(row(l({ sampled: false }), 'b2-launched'), 'invalid:no-sampler');
  assert.equal(row(l({ nonLoopback: true }), 'b2-lsof'), 'negative:non-loopback');
  assert.equal(row(l({ nonLoopback: true }), 'pass'), 'verified:all'); // supplementary only
  assert.equal(row(cap('codex', { removed: false }), 'pass'), 'negative:removal');
  assert.equal(row(cap('codex', { sole: false }), 'sole'), 'negative:not-sole');
  assert.equal(row(cap('codex', { installed: null }), 'install'), 'not-run:no-install');
  assert.equal(row(cap('agy', { guards: { 't11-agy': 'DIFF' } }), 'pass'), 'negative:guard');
  assert.equal(row(cap('agy', { guards: { 't11-agy': null } }), 'guard'), 'invalid:not-compared');
  assert.equal(row(cap('agy', { emergency: true }), 'pass'), 'negative:emergency-restore');
  assert.equal(row(cap('agy', { credentialChanged: true }), 'credential-changed'), 'verified:yes');
  // E1 (V1C-CL): a capture with no credential measurement is reported as not measured, never "verified no"
  assert.equal(row(cap('codex', { credentialChanged: null }), 'credential-changed'), 'unverified:not-measured');
  const r = run(cap('claude', { recovered: true }));
  assert.deepEqual([r.rows, r.m10], [[{ agent: 'claude', criterion: 'run', result: 'invalid', reason: 'recovered' }], { status: 'unavailable', reason: 'recovered' }]);
});

test('reportedModel: the model each agent itself reports (claude init, codex rollout, agy init when present, else none)', () => {
  assert.equal(reportedModel('claude', cap('claude').b0), M);
  assert.equal(reportedModel('codex', cap('codex').b0), M);
  assert.equal(reportedModel('agy', cap('agy').b0), null);
  assert.equal(reportedModel('agy', P(lines({ event: 'init', conversation_id: 'c', model: 'agy-model' }), [])), 'agy-model');
  assert.equal(reportedModel('claude', P(lines(cInit([], '--danger')), [])), null); // never a value that reads as a flag
  assert.equal(reportedModel('codex', { ...cap('codex').b0!, rollout: roll({ type: 'turn_context', payload: { model: 'a' } }, ev('thread_settings_applied', { thread_settings: { model: 'b' } })) }), null);
});
