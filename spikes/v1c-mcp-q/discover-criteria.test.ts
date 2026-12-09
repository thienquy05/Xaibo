// V1C record K r2.1 (J-D discovery): S-tests for the pure discovery rows, written before discover-criteria.ts. Synthetic captures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dshape, evaluateDiscover, fileShape, parseDStream, toolShape, type DCaptures, type DOp, type DRow, type LTrial, type Prompt, type RTrial } from './discover-criteria.ts';

const EXP = ['s1', 's2'], EXPB = ['s3'];
const ID = '00000000-0000-4000-8000-000000000001', ID2 = '00000000-0000-4000-8000-000000000002';
const env = (refs: string[]) => JSON.stringify({ NOTICE: 'untrusted data', items: refs.map((ref) => ({ ref, title: 'synthetic' })) });
const ctl = { before: { tcp: true, dns: true }, after: { tcp: true, dns: true }, quiet: true };
const row = (rows: DRow[], c: string, trial?: string) => rows.find((r) => r.criterion === c && (trial === undefined || r.trial === trial))!;
const rr = (rows: DRow[], c: string, trial?: string) => { const r = row(rows, c, trial); return r && [r.result, r.reason]; };

// Claude-family stream (claude -p stream-json; an agy candidate)
const NAME = 'mcp__plugin_xaibo-mcp_xaibo__sessions';
const init = (tools: string[] = [NAME]) => JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: [{ name: 'plugin:xaibo-mcp:xaibo', status: 'connected' }] });
const use = (name = NAME, id = 'tu1') => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const res = (text: string, isError = false, id = 'tu1') => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: [{ type: 'text', text }] }] } });
const done = (denials: unknown[] = []) => JSON.stringify({ type: 'result', subtype: 'success', result: 'OK', permission_denials: denials });
const cs = (...l: string[]) => l.join('\n');
// Gemini-family stream (UNVERIFIED candidate shapes)
const guse = (name = 'xaibo__sessions', id = 't1') => JSON.stringify({ type: 'tool_use', tool_name: name, tool_id: id, parameters: {} });
const gres = (o: { status?: string; output?: string; error?: unknown; id?: string } = {}) => JSON.stringify({ type: 'tool_result', tool_id: o.id ?? 't1', status: o.status ?? 'success', ...(o.output !== undefined ? { output: o.output } : {}), ...(o.error ? { error: o.error } : {}) });
const gs = (...l: string[]) => [JSON.stringify({ type: 'init', session_id: 'x', model: 'm' }), ...l, JSON.stringify({ type: 'result', status: 'success' })].join('\n');
const blocked = () => gs(guse(), gres({ status: 'error', error: { message: 'requires confirmation' } }));

test('vocabulary: file, key and tool shapes keep known names and replace every other segment', () => {
  assert.equal(fileShape('home', '.gemini/settings.json'), 'home:.gemini/settings.json');
  assert.equal(fileShape('home', '.claude/plugins/cache/xaibo/xaibo-mcp/1.0.0/.mcp.json'), 'home:.claude/plugins/cache/xaibo/xaibo-mcp/<dyn>/.mcp.json');
  assert.equal(fileShape('custom', 'me' + String.fromCharCode(64) + 'example.test/x.json'), 'custom:<dyn>/<dyn>'); // email-shaped, built at runtime
  assert.equal(dshape('/projects/~/me' + String.fromCharCode(64) + 'example.test/mcpServers/xaibo/args/0'), '/projects/<dyn>/<dyn>/mcpServers/xaibo/args/<dyn>');
  assert.equal(dshape('/enabledPlugins/xaibo-mcp@xaibo'), '/enabledPlugins/xaibo-mcp@xaibo');
  assert.equal(dshape('/mcpServers/other/command'), '/mcpServers/<dyn>/command');
  assert.equal(toolShape(NAME), NAME);
  assert.equal(toolShape('mcp__someone_private__sessions'), 'mcp__<dyn>_<dyn>__sessions');
  assert.equal(toolShape('xaibo__sessions'), 'xaibo__sessions');
});

test('parseDStream claude: completed call, confirmation bound to the call id, listed tools', () => {
  const ok = parseDStream('claude', cs(init(), use(), res(env(EXP)), done()), false);
  assert.deepEqual([ok.valid, ok.state, ok.name, ok.listed, ok.text], [true, 'completed', NAME, true, env(EXP)]);
  const req = parseDStream('claude', cs(init([]), use(), res('Claude requested permissions to use ' + NAME + ", but you haven't granted it yet.", true), done([{ tool_name: NAME, tool_use_id: 'tu1', tool_input: {} }])), false);
  assert.deepEqual([req.state, req.listed], ['required', false]);
  assert.equal(parseDStream('claude', cs(use(), done([{ tool_name: NAME, tool_use_id: 'tu1' }])), false).state, 'required');
  assert.equal(parseDStream('claude', cs(use(), res('access denied by policy', true)), false).state, 'denied');
  assert.equal(parseDStream('claude', cs(use(), res('boom', true)), false).state, 'failed');
  assert.equal(parseDStream('claude', cs(init(), done()), false).state, 'none');
  assert.equal(parseDStream('claude', cs(use('mcp__other__list')), false).state, 'none');
  assert.equal(parseDStream('claude', cs(use('mcp__other__sessions'), res('x', true)), false).state, 'none'); // another server, named: not ours
  assert.equal(parseDStream('claude', 'not json', false).reason, 'stream-malformed');
  assert.equal(parseDStream('claude', cs(use()), true).reason, 'truncated');
  assert.equal(parseDStream('claude', null, false).reason, 'no-stream');
  assert.equal(parseDStream('claude', cs(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: NAME }] } })), false).reason, 'unknown-shape');
  assert.equal(parseDStream('claude', cs(JSON.stringify({ type: 'tool_call', server: 'xaibo' })), false).reason, 'unknown-shape');
  assert.equal(parseDStream('claude', cs(use('../../etc x')), false).reason, 'unknown-shape');
});

test('parseDStream: name, result and confirmation bind to one exact Xaibo call id; ambiguous attribution is invalid', () => {
  assert.equal(parseDStream('claude', cs(use(NAME, 'tu1'), use(NAME, 'tu2'), res(env(EXP), false, 'tu2')), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('claude', cs(use(), res(env(EXP)), res('boom', true)), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('claude', cs(use(), done([{ tool_name: NAME }])), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('claude', cs(use(), done([{ tool_name: NAME, tool_use_id: 'tu9' }])), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('claude', cs(use('mcp__other__sessions', 'o1'), use(), res(env(['s9']), false, 'o1'), res(env(EXP))), false).text, env(EXP)); // the other server's result never counts
  assert.equal(parseDStream('gemini', gs(guse('sessions'), gres({ output: env(EXP) })), false).reason, 'ambiguous-call'); // no server segment
  assert.equal(parseDStream('gemini', gs(guse(), guse('other__list'), gres({ output: env(EXP) })), false).reason, 'ambiguous-call'); // fix-check #3: an id reused by another tool
  assert.equal(parseDStream('claude', cs(use(), use('mcp__other__list'), res(env(EXP))), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('claude', cs(use(), use(), res(env(EXP))), false).reason, 'ambiguous-call'); // the same Xaibo use repeated
  assert.equal(parseDStream('gemini', gs(guse(), gres({ output: env(EXP), id: 't2' })), false).state, 'none'); // a result for another id
});

test('parseDStream gemini (candidate shapes, unverified): success, confirmation, unknown shapes invalid', () => {
  const ok = parseDStream('gemini', gs(guse(), gres({ output: env(EXP) })), false);
  assert.deepEqual([ok.valid, ok.state, ok.name, ok.text], [true, 'completed', 'xaibo__sessions', env(EXP)]);
  assert.equal(parseDStream('gemini', gs(guse(), gres({ status: 'error', error: { type: 'x', message: 'requires user confirmation in non-interactive mode' } })), false).state, 'required');
  assert.equal(parseDStream('gemini', gs(guse(), gres({ status: 'error', error: { message: 'boom' } })), false).state, 'failed');
  assert.equal(parseDStream('gemini', gs(JSON.stringify({ type: 'tool_use', tool_name: 'xaibo__sessions' })), false).reason, 'unknown-shape');
  assert.equal(parseDStream('gemini', gs(JSON.stringify({ type: 'tool_result', tool_id: 't1' })), false).reason, 'unknown-shape');
  assert.equal(parseDStream('gemini', gs(use()), false).reason, 'unknown-shape'); // a claude-family event mentioning xaibo is not a gemini shape
  assert.equal(parseDStream('gemini', gs(JSON.stringify({ type: 'message', role: 'assistant', content: 'xaibo OK' })), false).state, 'none');
  assert.equal(parseDStream('agy', cs(use(), res(env(EXP))), false).state, 'completed'); // agy: either family
  assert.equal(parseDStream('agy', gs(guse(), gres({ output: env(EXP) })), false).state, 'completed');
});

// agy 1.5.6 family X (live shape, record K amendment): `event` instead of `type`, step_update tool steps keyed by conversation + step
const CONV = '00000000-0000-4000-8000-0000000000c1';
const xstep = (i: number, state: string, info: Record<string, unknown> = {}, tool = 'call_mcp_tool') => JSON.stringify({ event: 'step_update',
  step_update: { conversation_id: CONV, step_index: i, state, step_type: 'tool', tool_name: tool, tool_info: { name: tool, parameters: { Arguments: {}, ServerName: 'xaibo', ToolName: 'sessions' }, ...info } } });
const xs = (...l: string[]) => [JSON.stringify({ event: 'init', conversation_id: CONV, init: { tools: ['call_mcp_tool'] } }), ...l,
  JSON.stringify({ event: 'result', result: { conversation_id: CONV, status: 'SUCCESS', denied_actions: [{ action: 'mcp' }] } })].join('\n');
test('parseDStream agy family X: ACTIVE then DONE/ERROR is one call; the headless permission denial is required; ambiguity stays invalid', () => {
  const ok = parseDStream('agy', xs(xstep(4, 'ACTIVE'), xstep(4, 'DONE', { output: env(EXP) })), false);
  assert.deepEqual([ok.valid, ok.name, ok.state, ok.text], [true, 'xaibo/sessions', 'completed', env(EXP)]);
  const denied = xs(xstep(4, 'ACTIVE'), xstep(4, 'ERROR', { error: { type: 'TOOL_ERROR', message: 'permission check failed for mcp "xaibo/sessions": user denied permission for mcp(xaibo/sessions)' } }));
  assert.equal(parseDStream('agy', denied, false).state, 'required');
  assert.equal(parseDStream('agy', xs(xstep(2, 'ACTIVE', {}, 'read_file'), xstep(2, 'DONE', { output: 'x' }, 'read_file')), false).state, 'none');
  assert.equal(parseDStream('agy', xs(xstep(4, 'DONE', { output: env(EXP) })), false).state, 'completed'); // a step seen only when done
  assert.equal(parseDStream('agy', xs(xstep(4, 'ACTIVE'), xstep(4, 'ACTIVE')), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('agy', xs(xstep(4, 'ACTIVE'), xstep(5, 'ACTIVE'), xstep(5, 'DONE', { output: env(EXP) })), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('agy', xs(xstep(4, 'ACTIVE'), xstep(4, 'DONE', { output: env(EXP) }), xstep(4, 'ERROR')), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('agy', xs(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: 'xaibo', ToolName: 'sessions' } } } })), false).reason, 'unknown-shape'); // no step key
  assert.equal(parseDStream('agy', xs(JSON.stringify({ event: 'tool_call', server: 'xaibo' })), false).reason, 'unknown-shape');
  // fix-check: identity fixed per step; exact ServerName/ToolName; the envelope is checked before filtering
  assert.equal(parseDStream('agy', xs(xstep(4, 'ACTIVE'), xstep(4, 'DONE', { output: env(EXP) }, 'read_file')), false).reason, 'ambiguous-call');
  const other = (srv: string, i = 4, state = 'ACTIVE', info: Record<string, unknown> = {}) => JSON.stringify({ event: 'step_update', step_update: { conversation_id: CONV, step_index: i, state, step_type: 'tool',
    tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: srv, ToolName: 'sessions' }, ...info } } });
  assert.equal(parseDStream('agy', xs(other('other_xaibo'), other('other_xaibo', 4, 'DONE', { output: env(EXP) })), false).state, 'none');
  assert.equal(parseDStream('agy', xs(xstep(4, 'ACTIVE'), other('other_xaibo', 4, 'DONE', { output: env(EXP) })), false).reason, 'ambiguous-call');
  assert.equal(parseDStream('agy', xs(xstep(4, 'ACTIVE'), xstep(4, 'DONE', { output: env(EXP) }), JSON.stringify({ event: 'step_update', step_update: { state: 'DONE', note: 'xaibo' } })), false).reason, 'unknown-shape');
  assert.equal(parseDStream('agy', xs(xstep(4, 'ACTIVE'), xstep(4, 'CANCELLED')), false).reason, 'unknown-shape');
  assert.equal(parseDStream('claude', xs(xstep(4, 'ACTIVE')), false).reason, 'stream-malformed'); // family X only for agy
});

const op = (o: Partial<DOp> = {}): DOp => ({ exit: 0, changes: [{ tree: 'home', rel: '.gemini/settings.json', kind: 'modified' }], keys: [{ tree: 'home', rel: '.gemini/settings.json', diff: { added: ['/mcpServers/xaibo/command', '/mcpServers/xaibo/args/0', '/mcpServers/xaibo/args/1'], removed: [], changed: [] } }], ...o });
const hit = { tree: 'home' as const, rel: '.gemini/settings.json', path: '/mcpServers/xaibo', command: true, args: true, types: ['args:array', 'command:string'], env: false, trust: false };
const rm0 = { exit: 0, changes: [], keys: [], equalS0: true, left: 0 };
const rtrial = (trial: string, o: Partial<RTrial> = {}): RTrial => ({ trial, add: op(), remove: rm0, hits: [hit], ...o });
const p = (stream: string | null, launched: string[] | null = [ID], o: Partial<Prompt> = {}): Prompt => ({ stream, truncated: false, exit: 0, launched, ...o });
const ltrial = (trial: string, o: Partial<LTrial> = {}): LTrial => ({ trial, probe: false, sole: true, expected: { tree: 'home', rel: '.gemini/settings.json' }, id: ID, refs: EXP,
  hits: [hit], list: { exit: 0, shows: true }, p1: p(gs(guse(), gres({ output: env(EXP) }))), p2: null, ops: [0, 0, 0], ...o });
const good = (o: Partial<DCaptures> = {}): DCaptures => ({ agent: 'gemini', version: '0.46.0', r: [rtrial('r-default'), rtrial('r-unset'), rtrial('r-custom')],
  l: [ltrial('home')], controls: { r: ctl, l: ctl }, guards: { 'd-gemini': 'MATCH' }, recovered: false, emergency: false, credentialChanged: false, projectChanged: false, ...o });

test('step R rows: D-W one file, D-K only the entry, D-T no env/trust, D-B, D-U', () => {
  const rows = evaluateDiscover(good());
  assert.deepEqual(rr(rows, 'version'), ['verified', 'pinned']);
  assert.deepEqual(rr(rows, 'D-W', 'r-default'), ['verified', 'one-file']);
  assert.equal(row(rows, 'D-W', 'r-default').file, 'home:.gemini/settings.json');
  assert.deepEqual(row(rows, 'D-K', 'r-default').paths, ['/mcpServers/xaibo/command', '/mcpServers/xaibo/args/<dyn>']);
  assert.deepEqual(rr(rows, 'D-T', 'r-default'), ['verified', 'no-env-no-trust']);
  assert.deepEqual(row(rows, 'D-T', 'r-default').paths, ['args:array', 'command:string']);
  assert.deepEqual(rr(rows, 'D-B', 'r-default'), ['verified', 'none']);
  assert.deepEqual(rr(rows, 'D-U', 'r-default'), ['verified', 'byte-identical']);
  const w = (changes: DOp['changes']) => rr(evaluateDiscover(good({ r: [rtrial('r-default', { add: op({ changes }) })] })), 'D-W', 'r-default');
  assert.deepEqual(w([]), ['negative', 'no-write']);
  assert.deepEqual(w([...op().changes, { tree: 'project', rel: '.gemini/settings.json', kind: 'added' }]), ['negative', 'project-write']);
  assert.deepEqual(w([...op().changes, { tree: 'home', rel: 'settings.json', kind: 'added' }]), ['negative', 'multiple-files']);
  const bk = evaluateDiscover(good({ r: [rtrial('r-default', { add: op({ changes: [...op().changes, { tree: 'home', rel: '.gemini/settings.json.bak', kind: 'added' }] }) })] }));
  assert.deepEqual(rr(bk, 'D-W', 'r-default'), ['verified', 'one-file']);
  assert.deepEqual(rr(bk, 'D-B', 'r-default'), ['verified', 'backup-created']);
  const k = (diff: NonNullable<DOp['keys'][number]['diff']> | null) => rr(evaluateDiscover(good({ r: [rtrial('r-default', { add: op({ keys: [{ tree: 'home', rel: '.gemini/settings.json', diff }] }) })] })), 'D-K', 'r-default');
  assert.deepEqual(k({ added: ['/mcpServers/xaibo/command'], removed: [], changed: ['/general/x'] }), ['negative', 'other-keys-changed']);
  assert.deepEqual(k({ added: ['/somethingElse'], removed: [], changed: [] }), ['negative', 'unexpected-keys']);
  assert.deepEqual(k(null), ['invalid', 'not-json']);
  assert.deepEqual(rr(evaluateDiscover(good({ r: [rtrial('r-default', { hits: [{ ...hit, env: true, types: [...hit.types, 'env:object'] }] })] })), 'D-T', 'r-default'), ['negative', 'env-present']);
  assert.deepEqual(rr(evaluateDiscover(good({ r: [rtrial('r-default', { hits: [{ ...hit, trust: true }] })] })), 'D-T', 'r-default'), ['negative', 'trust-present']);
  assert.deepEqual(rr(evaluateDiscover(good({ r: [rtrial('r-default', { hits: [] })] })), 'D-T', 'r-default'), ['negative', 'no-entry']);
  assert.deepEqual(rr(evaluateDiscover(good({ r: [rtrial('r-default', { remove: { ...rm0, changes: op().changes, equalS0: false } })] })), 'D-U', 'r-default'), ['negative', 'residue']);
  assert.deepEqual(rr(evaluateDiscover(good({ r: [rtrial('r-default', { add: null })] })), 'D-W', 'r-default'), ['not-run', 'no-add']);
});

test('D-E: never verified from parent exits alone; controls, exits and effects gate it; without descendant accounting it stays unverified', () => {
  const e = (o: Partial<DCaptures>, phase: string) => rr(evaluateDiscover(good(o)), 'D-E', phase);
  assert.deepEqual(e({}, 'r'), ['unverified', 'no-descendant-accounting']);
  assert.deepEqual(e({}, 'l'), ['unverified', 'no-descendant-accounting']);
  assert.deepEqual(e({ r: [rtrial('r-default', { add: op({ exit: 137 }) })] }, 'r'), ['negative', 'egress-attempt']);
  assert.deepEqual(e({ r: [rtrial('r-default', { exits: [137] })] }, 'r'), ['negative', 'egress-attempt']);
  assert.deepEqual(e({ r: [rtrial('r-default', { add: op({ exit: 1 }) })] }, 'r'), ['unverified', 'exit-nonzero']);
  assert.deepEqual(e({ r: [rtrial('r-default', { remove: null })] }, 'r'), ['unverified', 'exit-nonzero']);
  assert.deepEqual(e({ r: [rtrial('r-default', { hits: [] })] }, 'r'), ['unverified', 'effect-missing']);
  assert.deepEqual(e({ r: [rtrial('r-default', { remove: { ...rm0, left: 1 } })] }, 'r'), ['unverified', 'effect-missing']);
  assert.deepEqual(e({ r: [] }, 'r'), ['unverified', 'effect-missing']);
  assert.deepEqual(e({ controls: { r: { ...ctl, after: { tcp: false, dns: true } }, l: ctl } }, 'r'), ['invalid', 'control-missed']);
  assert.deepEqual(e({ controls: { r: { ...ctl, quiet: false }, l: ctl } }, 'r'), ['invalid', 'quiet-baseline']);
  assert.deepEqual(e({ controls: { r: ctl, l: null } }, 'l'), ['invalid', 'control-missed']);
  assert.deepEqual(e({ l: [ltrial('home', { ops: [0, 137] })] }, 'l'), ['negative', 'egress-attempt']);
  assert.deepEqual(e({ l: [ltrial('home', { list: { exit: 137, shows: false } })] }, 'l'), ['negative', 'egress-attempt']);
  assert.deepEqual(e({ l: [ltrial('home', { ops: [0, 2] })] }, 'l'), ['unverified', 'exit-nonzero']);
  assert.deepEqual(e({ l: [ltrial('home', { list: { exit: 0, shows: false } })] }, 'l'), ['unverified', 'effect-missing']);
  assert.deepEqual(e({ l: [ltrial('home', { hits: null })] }, 'l'), ['unverified', 'effect-missing']);
});

test('step L rows: D-S, D-C, D-N, D-L from the exact answer of the trial scope (ps only supplementary D-Ls)', () => {
  const rows = evaluateDiscover(good());
  assert.deepEqual(rr(rows, 'D-S', 'home'), ['verified', 'entry-listed']);
  assert.deepEqual(rr(rows, 'D-C', 'home'), ['verified', 'completed']);
  assert.deepEqual([...rr(rows, 'D-N', 'home'), row(rows, 'D-N', 'home').paths], ['verified', 'names-server', ['xaibo__sessions']]);
  assert.deepEqual(rr(rows, 'D-L', 'home'), ['verified', 'h2']);
  assert.deepEqual(rr(rows, 'D-Ls', 'home'), ['verified', 'launched-own']);
  assert.deepEqual(rr(rows, 'D-L2', 'home'), ['not-run', 'not-needed']);
  assert.deepEqual(rr(rows, 'D-P'), ['verified', 'unchanged']);
  assert.deepEqual(rr(rows, 'guard'), ['verified', 'match']);
  const claude = evaluateDiscover(good({ agent: 'claude', version: '2.1.340', r: [], l: [ltrial('mcp-json', { p1: p(cs(init(), use(), res(env(EXP)), done())) })] }));
  assert.deepEqual(rr(claude, 'D-L', 'mcp-json'), ['verified', 'exact-answer']);
  const l = (o: Partial<LTrial>) => rr(evaluateDiscover(good({ l: [ltrial('home', o)] })), 'D-L', 'home');
  assert.deepEqual(l({ sole: false }), ['not-run', 'sole-source-refused']);
  assert.deepEqual(l({ hits: null }), ['not-run', 'no-registration']);
  assert.deepEqual(l({ hits: [hit, { ...hit, rel: 'settings.json' }] }), ['negative', 'not-sole']);
  assert.deepEqual(l({ hits: [{ ...hit, rel: 'settings.json' }] }), ['negative', 'unexpected-file']);
  assert.deepEqual(l({ hits: [{ ...hit, args: false }] }), ['negative', 'command-mismatch']);
  assert.deepEqual(l({ hits: [{ ...hit, env: true }] }), ['negative', 'env-or-trust']);
  assert.deepEqual(l({ p1: null }), ['not-run', 'no-prompt']);
  assert.deepEqual(l({ refs: null }), ['invalid', 'no-scope']);
  assert.deepEqual(l({ p1: p(gs(guse(), gres({ output: env(EXP) })), null) }), ['verified', 'h2']); // ps never decides D-L
  assert.deepEqual(l({ p1: p(gs(guse(), gres({ output: env(EXPB) }))) }), ['negative', 'answer-mismatch']); // another registration's scope
  assert.deepEqual(l({ p1: p(gs(guse(), gres({ output: env([...EXP, 's9']) }))) }), ['negative', 'answer-mismatch']);
  assert.deepEqual(l({ p1: p(gs(guse('sessions'), gres({ output: env(EXP) }))) }), ['invalid', 'ambiguous-call']);
  assert.deepEqual(l({ p1: p(blocked()) }), ['unverified', 'confirmation-required']);
  assert.deepEqual(l({ p1: p(gs()) }), ['negative', 'no-call']);
  assert.deepEqual(l({ p1: p(gs(guse(), gres({ status: 'error', error: { message: 'boom' } }))) }), ['negative', 'call-failed']);
  assert.deepEqual(l({ p1: p(gs(guse()), [ID], { truncated: true }) }), ['invalid', 'truncated']);
  const ls = (launched: string[] | null) => rr(evaluateDiscover(good({ l: [ltrial('home', { p1: p(gs(), launched) })] })), 'D-Ls', 'home');
  assert.deepEqual(ls(null), ['invalid', 'no-sampler']);
  assert.deepEqual(ls([]), ['negative', 'not-launched']);
  assert.deepEqual(ls([ID, ID2]), ['negative', 'other-registration']);
  const s = (list: LTrial['list']) => rr(evaluateDiscover(good({ l: [ltrial('home', { list })] })), 'D-S', 'home');
  assert.deepEqual(s(null), ['not-run', 'no-list']);
  assert.deepEqual(s({ exit: 0, shows: false }), ['negative', 'not-listed']);
  assert.deepEqual(s({ exit: 137, shows: false }), ['negative', 'egress-attempt']);
  assert.deepEqual(rr(evaluateDiscover(good({ l: [ltrial('home', { p1: p(gs()) })] })), 'D-N', 'home'), ['not-run', 'no-call']);
});

test('D-L2: the exact-tool allowance run is supplementary, separate from D-C; not run when not blocked, budget or agy', () => {
  const rows = evaluateDiscover(good({ l: [ltrial('home', { p1: p(blocked()), p2: p(gs(guse(), gres({ output: env(EXP) }))) })] }));
  assert.deepEqual(rr(rows, 'D-C', 'home'), ['verified', 'required']);
  assert.deepEqual(rr(rows, 'D-L', 'home'), ['unverified', 'confirmation-required']);
  assert.deepEqual(rr(rows, 'D-L2', 'home'), ['verified', 'h2']);
  assert.deepEqual(rr(evaluateDiscover(good({ l: [ltrial('home', { p1: p(blocked()) })] })), 'D-L2', 'home'), ['not-run', 'budget']);
  assert.deepEqual(rr(evaluateDiscover(good({ agent: 'agy', version: '1.5.6', r: [], l: [ltrial('agy', { p1: p(blocked()) })] })), 'D-L2', 'agy'), ['not-run', 'no-allow-flag']);
  assert.deepEqual(rr(evaluateDiscover(good({ l: [ltrial('home', { p1: p(gs(guse(), gres({ status: 'error', error: { message: 'access denied' } }))) })] })), 'D-C', 'home'), ['verified', 'denied']);
  assert.deepEqual(rr(evaluateDiscover(good({ l: [ltrial('home', { p1: p(gs()) })] })), 'D-C', 'home'), ['negative', 'no-call']);
  assert.deepEqual(rr(evaluateDiscover(good({ l: [ltrial('home', { p1: p('x') })] })), 'D-C', 'home'), ['invalid', 'stream-malformed']);
});

test('D-H (Gemini): the probe winner comes from the exact answer (a distinct scope per candidate); ps is the supplementary D-Hs', () => {
  const cands = { 'home:.gemini/settings.json': EXP, 'home:settings.json': EXPB };
  const probe = (stream: string, launched: string[] | null = [ID2]) => ltrial('probe', { probe: true, sole: null, expected: null, id: null, refs: null, cands,
    ids: { 'home:.gemini/settings.json': ID, 'home:settings.json': ID2 }, hits: null, list: null, ops: [], p1: p(stream, launched) });
  const h = (pr: LTrial, c = 'D-H') => { const r = row(evaluateDiscover(good({ l: [ltrial('home'), pr] })), c, 'probe'); return [r.result, r.reason, r.file]; };
  const answer = (refs: string[]) => gs(guse(), gres({ output: env(refs) }));
  assert.deepEqual(h(probe(answer(EXPB))), ['verified', 'winner', 'home:settings.json']);
  assert.deepEqual(h(probe(answer(EXP), [])), ['verified', 'winner', 'home:.gemini/settings.json']); // ps does not decide
  assert.deepEqual(h(probe(answer([...EXP, 's9']))), ['negative', 'answer-mismatch', undefined]); // the ungranted sentinel never counts
  assert.deepEqual(h(probe(blocked())), ['unverified', 'confirmation-required', undefined]);
  assert.deepEqual(h(probe(gs())), ['negative', 'no-call', undefined]);
  assert.deepEqual(h(probe('x')), ['invalid', 'stream-malformed', undefined]);
  assert.deepEqual(h(probe(gs(), [ID2]), 'D-Hs'), ['verified', 'one-launched', 'home:settings.json']);
  assert.deepEqual(h(probe(gs(), []), 'D-Hs'), ['negative', 'none-launched', undefined]);
  assert.deepEqual(h(probe(gs(), [ID, ID2]), 'D-Hs'), ['negative', 'several-launched', undefined]);
  assert.deepEqual(h(probe(gs(), ['00000000-0000-4000-8000-000000000009']), 'D-Hs'), ['invalid', 'unknown-registration', undefined]);
  assert.deepEqual(h(probe(gs(), null), 'D-Hs'), ['invalid', 'no-sampler', undefined]);
  const rows = evaluateDiscover(good({ l: [ltrial('home'), probe(answer(EXP))] }));
  assert.deepEqual(rr(rows, 'D-H', 'unset'), ['unverified', 'layout-not-tested']);
  assert.deepEqual(rr(rows, 'D-H', 'custom'), ['unverified', 'layout-not-tested']);
  assert.equal(row(rows, 'D-L', 'probe'), undefined); // the probe never earns D-L
  assert.equal(row(evaluateDiscover(good({ agent: 'agy', version: '1.5.6' })), 'D-H'), undefined);
  assert.deepEqual(rr(evaluateDiscover(good({ l: [ltrial('home')] })), 'D-H', 'probe'), ['not-run', 'no-probe']);
});

test('Claude C2: D-W records the plugin files, D-RF the registry files, D-K per file; writes outside the config dir are negative', () => {
  const ch: DOp['changes'] = [{ tree: 'home', rel: '.claude/settings.json', kind: 'modified' }, { tree: 'home', rel: '.claude/plugins/known_marketplaces.json', kind: 'added' },
    { tree: 'home', rel: '.claude/plugins/installed_plugins.json', kind: 'added' }, { tree: 'home', rel: '.claude/plugins/cache/xaibo/xaibo-mcp/1.0.0/.mcp.json', kind: 'added' }];
  const keys: DOp['keys'] = [{ tree: 'home', rel: '.claude/settings.json', diff: { added: ['/enabledPlugins/xaibo-mcp@xaibo'], removed: [], changed: [] } }];
  const rows = evaluateDiscover(good({ agent: 'claude', version: '2.1.340', r: [rtrial('mcp-json', { add: op({ changes: ch, keys }), hits: [{ ...hit, rel: '.claude/plugins/cache/xaibo/xaibo-mcp/1.0.0/.mcp.json' }] })], l: [] }));
  assert.deepEqual(rr(rows, 'D-W', 'mcp-json'), ['verified', 'recorded']);
  assert.ok(row(rows, 'D-W', 'mcp-json').paths!.includes('home:.claude/plugins/cache/xaibo/xaibo-mcp/<dyn>/.mcp.json'));
  assert.deepEqual([...rr(rows, 'D-RF', 'mcp-json'), row(rows, 'D-RF', 'mcp-json').paths], ['verified', 'recorded', ['known_marketplaces.json', 'installed_plugins.json', 'settings.json', 'plugins-cache'].sort()]);
  assert.deepEqual([...rr(rows, 'D-K', 'mcp-json'), row(rows, 'D-K', 'mcp-json').paths], ['verified', 'recorded', ['settings.json#/enabledPlugins/xaibo-mcp@xaibo']]);
  assert.deepEqual(rr(rows, 'D-T', 'mcp-json'), ['verified', 'no-env-no-trust']);
  const bad = evaluateDiscover(good({ agent: 'claude', version: '2.1.340', r: [rtrial('mcp-json', { add: op({ changes: [...ch, { tree: 'project', rel: '.mcp.json', kind: 'added' }], keys }) })], l: [] }));
  assert.deepEqual(rr(bad, 'D-W', 'mcp-json'), ['negative', 'project-write']);
  const out = evaluateDiscover(good({ agent: 'claude', version: '2.1.340', r: [rtrial('mcp-json', { add: op({ changes: [...ch, { tree: 'home', rel: '.claude.json', kind: 'added' }], keys }) })], l: [] }));
  assert.deepEqual(rr(out, 'D-W', 'mcp-json'), ['negative', 'outside-config']);
  assert.deepEqual(rr(evaluateDiscover(good({ agent: 'claude', version: '2.1.340', r: [rtrial('mcp-json', { add: op({ changes: [], keys: [] }) })], l: [] })), 'D-RF', 'mcp-json'), ['negative', 'no-registry-write']);
});

test('run state: recovered gives one invalid row; emergency, credential-changed yes/no, project change, guard, version', () => {
  assert.deepEqual(evaluateDiscover(good({ recovered: true })).map((r) => [r.criterion, r.result, r.reason]), [['run', 'invalid', 'recovered']]);
  assert.deepEqual(rr(evaluateDiscover(good({ emergency: true })), 'restore'), ['negative', 'emergency-restore']);
  assert.equal(row(evaluateDiscover(good()), 'restore'), undefined);
  assert.deepEqual(rr(evaluateDiscover(good({ credentialChanged: true })), 'credential-changed'), ['verified', 'yes']);
  assert.deepEqual(rr(evaluateDiscover(good()), 'credential-changed'), ['verified', 'no']);
  assert.deepEqual(rr(evaluateDiscover(good({ projectChanged: true })), 'D-P'), ['negative', 'project-changed']);
  assert.deepEqual(rr(evaluateDiscover(good({ projectChanged: null })), 'D-P'), ['invalid', 'not-measured']);
  assert.deepEqual(rr(evaluateDiscover(good({ guards: { 'd-gemini': 'DIFF' } })), 'guard'), ['negative', 'guard-diff']);
  assert.deepEqual(rr(evaluateDiscover(good({ guards: {} })), 'guard'), ['invalid', 'not-compared']);
  assert.deepEqual(rr(evaluateDiscover(good({ version: '0.47.0' })), 'version'), ['invalid', 'version']);
  for (const r of evaluateDiscover(good())) for (const v of [r.reason, r.file ?? '', ...(r.paths ?? [])]) assert.doesNotMatch(v, /0000-4000|\/Users\/|s1|s2/); // numberless: no id, path or ref
});
