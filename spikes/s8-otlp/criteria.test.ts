// V1B-S8-T1 S-tests for the pure criteria (written first; extended for the Codex first review r1): every criterion branch
// over synthetic captures, invalid-start propagation per mode, version pooling refused, nested envelopes, the evidence
// projection (names and key paths only, never values) and content-off detection. The receiver's checks bind 127.0.0.1
// and live in receiver.unsandboxed-test.ts. Synthetic data only; no agent runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envelopeOk, evaluate, keyPaths, nameOk, type CaptureSet, type Req, type Start } from './criteria.ts';

const CANARY = 'canary-value-7f3e', EMAIL = 'someone@example.com', README = 'synthetic readme canary for s8';
const UUID = ['0b9e7c2a', '1111', '4222', '8333', '444455556666'].join('-'); // built at runtime: no uuid shape in the source
const attr = (key: string, v: string) => ({ key, value: { stringValue: v } });
const logs = (names: string[], extra: object[] = [], schemaUrl?: string) => ({ resourceLogs: [{ resource: { attributes: [attr('service.name', CANARY), attr('user.email', EMAIL)] },
  ...(schemaUrl ? { schemaUrl } : {}), scopeLogs: [{ logRecords: names.map((n) => ({ body: { stringValue: n }, attributes: [attr('event.name', n.split('.').pop()!), attr('session.id', UUID),
    attr('prompt.id', UUID), { key: 'event.sequence', value: { intValue: '3' } }, attr('cost_usd', '0.01'), ...extra] })) }] }] });
const metrics = (names: string[]) => ({ resourceMetrics: [{ scopeMetrics: [{ metrics: names.map((n) => ({ name: n, sum: { dataPoints: [{ asDouble: 1.5, attributes: [attr('session.id', UUID)] }] } })) }] }] });
const ok = (at: number, signal: 'logs' | 'metrics' | 'traces', body: unknown): Req => ({ at, signal, status: 200, check: 'ok', headerNames: ['host', 'content-type', 'x-xaibo-token'], body });
const start = (o: Partial<Start> & Pick<Start, 'mode'>): Start => ({ label: o.mode, agent: 'claude', surface: 'claude-cli', io: 'log', versions: ['2.1.337', '2.1.337'], guard: 'MATCH',
  marks: { start: 1_000, exit: 20_000, end: 40_000 }, exitCode: 0, failMs: 30_000, down: o.mode === 'down' ? { closed: true, rebound: true } : null, configError: false,
  consoleSinks: [], truncated: false, malformed: false, receiverFailed: false, portIndex: 0, reqs: [], ...o });
const set = (starts: Start[], o: Partial<CaptureSet> = {}): CaptureSet => ({ canaries: ['Reply with the single word OK.', README], traces: false, restored: { claude: true }, starts, ...o });
const rowsOf = (s: CaptureSet) => evaluate(s).rows;
const row = (s: CaptureSet, criterion: string, sub: string | null = null, surface = 'claude-cli') =>
  rowsOf(s).find((r) => r.criterion === criterion && r.sub === sub && r.surface === surface);
const rr = (s: CaptureSet, c: string, sub: string | null = null) => { const r = row(s, c, sub); return [r?.result, r?.reason, r?.obs]; };
const happy = () => set([
  start({ mode: 'hold', marks: { start: 1_000, exit: 90_000, end: 110_000 }, reqs: [ok(3_000, 'logs', logs(['claude_code.api_request', 'claude_code.tool_result'])), ok(62_000, 'metrics', metrics(['claude_code.token.usage', 'claude_code.cost.usage'])), ok(70_000, 'logs', logs(['claude_code.api_request']))] }),
  start({ mode: 'quick', reqs: [ok(9_000, 'logs', logs(['claude_code.api_request'])), ok(18_000, 'metrics', metrics(['claude_code.token.usage']))] }),
]);

test('config: verified with deliveries; rejected config, empty collection and invalid starts are never negatives of absence', () => {
  assert.deepEqual(rr(happy(), 'config'), ['verified', 'observed', null]);
  assert.equal(row(set([start({ mode: 'quick', configError: true })]), 'config')?.reason, 'config-rejected');
  assert.deepEqual(rr(set([start({ mode: 'quick' })]), 'config').slice(0, 2), ['invalid', 'collection-empty']);
  const bad = set([start({ mode: 'quick', guard: 'DIFF', reqs: [ok(2_000, 'logs', logs(['claude_code.api_request']))] })]);
  assert.ok(rowsOf(bad).filter((r) => r.surface === 'claude-cli').every((r) => r.result === 'invalid' && r.reason === 'guard-diff'));
  for (const [o, reason] of [[{ versions: ['2.1.337', '2.1.338'] }, 'version-changed'], [{ exitCode: 124 }, 'version-changed'], [{ exitCode: 142 }, 'deadline'],
    [{ truncated: true }, 'collection-truncated'], [{ malformed: true }, 'malformed-capture'], [{ receiverFailed: true }, 'receiver-failed']] as [Partial<Start>, string][]) {
    assert.equal(row(set([start({ mode: 'quick', ...o, reqs: [ok(2_000, 'logs', logs(['a.b']))] })]), 'config')?.reason, reason, reason);
  }
  assert.equal(row(set([start({ mode: 'quick', configError: true })]), 'signal', 'logs')?.reason, 'config-rejected', 'dependent rows follow config');
  // failure-mode starts alone still show whether the config delivered
  assert.equal(row(set([start({ mode: 'fail503', reqs: [ok(35_000, 'logs', logs(['a.b']))] })]), 'config')?.result, 'verified');
});

test('r1-8: an invalid start of a mode makes that mode invalid; two pinned versions are never pooled', () => {
  const s = set([...happy().starts.slice(0, 1), start({ mode: 'quick', guard: 'DIFF' })]);
  assert.deepEqual(rr(s, 'near-exit-receipt', 'logs').slice(0, 2), ['invalid', 'guard-diff']);
  const empty = set([...happy().starts.slice(0, 1), start({ mode: 'quick' })]);
  assert.deepEqual(rr(empty, 'near-exit-receipt', 'logs').slice(0, 2), ['invalid', 'collection-empty'], 'r2-D8: an empty quick start never borrows the hold receipts');
  const exErr = set([...happy().starts, start({ mode: 'exporter', configError: true })]);
  assert.deepEqual([rr(exErr, 'config')[0], rr(exErr, 'exporter', 'logs').slice(0, 2)], ['verified', ['negative', 'config-rejected']], 'r2-D8: an exporter-only config error stays on the exporter rows');
  assert.deepEqual(rr(s, 'first-receipt', 'logs').slice(0, 2), ['invalid', 'guard-diff'], 'success modes include quick');
  assert.equal(row(s, 'signal', 'logs')?.result, 'verified', 'independent valid starts keep their rows');
  const two = set([happy().starts[0]!, start({ mode: 'quick', versions: ['2.1.338', '2.1.338'], reqs: [ok(2_000, 'logs', logs(['a.b']))] })]);
  assert.ok(rowsOf(two).filter((r) => r.surface === 'claude-cli').every((r) => r.result === 'invalid' && r.reason === 'version-changed'));
  const down = set([...happy().starts, start({ mode: 'down', down: { closed: true, rebound: false } })]);
  assert.deepEqual(rr(down, 'failure', 'down').slice(0, 2), ['invalid', 'receiver-failed'], 'down without a recorded rebind is no experiment');
});

test('signals, nested envelopes, names, correlation types, cost (an agent estimate), billing unavailable, traces not configured', () => {
  const s = happy();
  assert.equal(row(s, 'signal', 'logs')?.result, 'verified');
  assert.deepEqual(rr(s, 'signal', 'traces').slice(0, 2), ['not-run', 'not-configured']);
  assert.deepEqual(rr(set(happy().starts, { traces: true }), 'signal', 'traces').slice(0, 2), ['negative', 'absent-in-window']);
  assert.equal(row(s, 'envelope', 'logs')?.result, 'verified');
  assert.deepEqual(rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', { resourceLogs: [{}] })] })]), 'envelope', 'logs').slice(0, 2), ['not-run', 'not-observed'], 'no record: not a verified envelope');
  assert.deepEqual(rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', { resourceLogs: [{ scopeLogs: [{ logRecords: [{}] }] }] })] })]), 'envelope', 'logs').slice(0, 2), ['not-run', 'not-observed'], 'r2-D7: an empty leaf is not a supported record');
  assert.equal(envelopeOk({ resourceLogs: [] }, 'logs'), true);
  assert.equal(envelopeOk({ resourceLogs: [{ scopeLogs: [{ logRecords: 'x' }] }] }, 'logs'), false);
  assert.equal(envelopeOk({ resourceLogs: [1] }, 'logs'), false);
  assert.equal(envelopeOk({ resourceMetrics: [] }, 'logs'), false);
  assert.deepEqual(row(s, 'event-names')?.names, ['api_request', 'claude_code.api_request', 'claude_code.tool_result', 'tool_result']);
  assert.deepEqual(row(s, 'metric-names')?.names, ['claude_code.cost.usage', 'claude_code.token.usage']);
  assert.deepEqual(rr(s, 'correlation', 'session.id'), ['verified', 'observed', 'stringValue']);
  assert.equal(row(s, 'correlation', 'event.sequence')?.obs, 'intValue');
  assert.equal(row(s, 'correlation', 'app.entrypoint')?.result, 'negative');
  const blank = set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['a.b'], [attr('app.entrypoint', '')]))] })]);
  assert.deepEqual(rr(blank, 'correlation', 'app.entrypoint').slice(0, 2), ['negative', 'unsupported-shape'], 'r2-D11: an empty identifier is not usable');
  assert.deepEqual(rr(s, 'cost').slice(0, 3), ['verified', 'observed', 'agent-estimate']);
  assert.deepEqual(rr(s, 'billing').slice(0, 2), ['negative', 'billing-provenance-unverified']);
  assert.equal(row(s, 'version')?.obs, '2.1.337');
  assert.deepEqual(rr(s, 'restore').slice(0, 2), ['verified', 'observed']);
  assert.deepEqual(rr(set(happy().starts, { restored: { claude: false } }), 'restore').slice(0, 2), ['negative', 'mismatch']);
});

test('generic GenAI needs gen_ai keys AND an observed convention schema version', () => {
  const k = [attr('gen_ai.usage.input_tokens', '1')];
  assert.deepEqual(rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['a.b'], k))] })]), 'generic-genai').slice(0, 2), ['not-run', 'not-observed']);
  const v = row(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['a.b'], k, 'https://opentelemetry.io/schemas/1.26.0'))] })]), 'generic-genai');
  assert.deepEqual([v?.result, v?.obs, v?.names], ['verified', '1.26.0', ['gen_ai.usage.input_tokens']]);
});

test('auth, host, origin, media and body bound come from the receiver checks', () => {
  const rej = (check: Req['check'], status: number): Req => ({ at: 4_000, signal: 'logs', status, check, headerNames: [] });
  const s = set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['a.b'])), rej('token', 401), rej('host', 403), rej('origin', 403), rej('media', 415), rej('too-large', 413)] })]);
  for (const c of ['token', 'host', 'origin', 'media']) assert.deepEqual(rr(s, c).slice(0, 2), ['negative', 'mismatch'], c);
  assert.deepEqual([row(s, 'body-bound')?.result, row(s, 'body-bound')?.obs], ['negative', 'oversize']);
  for (const c of ['token', 'host', 'origin', 'media']) assert.equal(row(happy(), c)?.result, 'verified', c);
  assert.equal(row(happy(), 'body-bound')?.obs, 'within-limit');
});

test('timing: first receipt and batch-gap buckets; a near-exit receipt is an observation, never an exit-flush claim', () => {
  const s = happy();
  assert.equal(row(s, 'first-receipt', 'logs')?.obs, 'under-5s');
  assert.equal(row(s, 'first-receipt', 'metrics')?.obs, '5-to-60s');
  assert.equal(row(s, 'batch-gap', 'logs')?.obs, 'max-over-60s');
  assert.deepEqual(rr(s, 'batch-gap', 'metrics').slice(0, 2), ['negative', 'not-observed']);
  assert.deepEqual(rr(s, 'near-exit-receipt', 'metrics'), ['verified', 'observed', 'near-exit']);
  assert.deepEqual(rr(s, 'near-exit-receipt', 'logs'), ['verified', 'observed', 'earlier-only']);
  assert.deepEqual(rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'metrics', metrics(['a.b']))] }), happy().starts[0]!]), 'near-exit-receipt', 'logs'), ['negative', 'absent-in-window', 'none']);
  assert.deepEqual(rr(set([start({ mode: 'hold', reqs: [ok(2_000, 'logs', logs(['a.b']))] })]), 'near-exit-receipt', 'logs').slice(0, 2), ['not-run', 'surface-not-run']);
  assert.equal(rowsOf(s).some((r) => r.criterion === 'exit-flush'), false);
});

test('failure modes and exporter preservation are observations per signal, never inferred from silence', () => {
  const body = logs(['claude_code.api_request']);
  const f = set([...happy().starts, start({ mode: 'fail503', reqs: [{ at: 5_000, signal: 'logs', status: 503, check: 'mode-503', headerNames: [], body }, ok(33_000, 'logs', body)] }),
    start({ mode: 'fail400', reqs: [{ at: 5_000, signal: 'logs', status: 400, check: 'mode-400', headerNames: [], body }] }),
    start({ mode: 'down', exitCode: 1, reqs: [ok(35_000, 'metrics', metrics(['a.b']))] })]);
  assert.deepEqual(rr(f, 'failure', 'fail503'), ['verified', 'observed', 'resent+completed']);
  assert.equal(row(f, 'failure', 'fail400')?.obs, 'none-after-rejection+completed');
  assert.equal(row(f, 'failure', 'down')?.obs, 'delivered-after-recovery+not-completed');
  assert.deepEqual(rr(set([...happy().starts, start({ mode: 'fail503' })]), 'failure', 'fail503'), ['negative', 'not-observed', 'no-attempt-observed+completed']);
  const e = (consoleSinks: ('logs' | 'metrics')[], reqs: Req[], sig: 'logs' | 'metrics') => row(set([...happy().starts, start({ mode: 'exporter', consoleSinks, reqs })]), 'exporter', sig);
  assert.deepEqual([e(['logs'], [ok(2_000, 'logs', logs(['a.b']))], 'logs')?.result, e(['logs'], [ok(2_000, 'logs', logs(['a.b']))], 'logs')?.obs], ['verified', 'coexist+console-text-none']);
  assert.equal(e(['logs'], [ok(2_000, 'logs', logs(['a.b']))], 'metrics')?.obs, 'neither+console-text-none', 'one signal never verifies another');
  assert.equal(e([], [ok(2_000, 'logs', logs(['a.b']))], 'logs')?.obs, 'console-missing+console-text-none');
  assert.equal(e(['metrics'], [], 'metrics')?.obs, 'otlp-missing+console-text-none');
  assert.equal(row(set([...happy().starts, start({ mode: 'exporter', consoleHint: 'names-unstructured', reqs: [ok(2_000, 'logs', logs(['a.b']))] })]), 'exporter', 'logs')?.obs, 'console-missing+console-text-names-unstructured');
});

test('content off: a canary, a real value under a content key, or an opaque log body is never verified', () => {
  for (const p of ['prompt', 'response', 'tool']) assert.equal(row(happy(), 'content-off', p)?.result, p === 'prompt' ? 'not-run' : 'verified', p); // r3-3: no user_prompt event in happy()
  const one = (extra: object[], names = ['claude_code.tool_result']) => rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(names, extra))] })]), 'content-off', 'tool').slice(0, 2);
  assert.deepEqual(one([attr('note', 'x Reply with the single word OK. x')]), ['negative', 'content-detected']);
  assert.deepEqual(one([attr('tool_result', README)]), ['negative', 'content-detected']);
  assert.deepEqual(one([attr('assistant_response', 'OK')]), ['negative', 'content-detected']);
  assert.deepEqual(one([attr('prompt', '<REDACTED>')]), ['verified', 'observed']);
  // gate B r1 e2: prompt_text with non-canary words is content; prompt_length and input_tokens are not
  const prompt = (extra: object[]) => rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['claude_code.user_prompt'], extra))] })]), 'content-off', 'prompt').slice(0, 2);
  assert.deepEqual(prompt([attr('prompt_text', 'plain non-canary words')]), ['negative', 'content-detected']);
  assert.deepEqual(prompt([attr('system_content', 'plain non-canary words')]), ['negative', 'content-detected']);
  assert.deepEqual(prompt([attr('prompt_length', '22'), attr('input_tokens', '5')]), ['verified', 'observed']);
  assert.deepEqual(one([{ key: 'tool_input', value: { arrayValue: { values: [{ intValue: 7 }, { boolValue: true }] } } }]), ['negative', 'content-detected'], 'r3-3: numbers and booleans are content');
  assert.deepEqual(one([{ key: 'tool_result', value: { intValue: '42' } }]), ['negative', 'content-detected']);
  const diag = row(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['claude_code.tool_result'], [attr('arguments', 'cat x'), attr('prompt', '<REDACTED>')]))] })]), 'content-off', 'tool');
  assert.deepEqual(diag?.names, ['arguments'], 'diagnostics name the content keys with real values, never their values');
  assert.deepEqual(rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['claude_code.api_request']))] })]), 'content-off', 'tool').slice(0, 2), ['not-run', 'not-observed'], 'r3-3: no tool event, no tool claim');
  assert.deepEqual(one([], ['ExampleAccount']), ['negative', 'unsupported-shape']);
  assert.deepEqual(one([{ key: 'tool_input', value: { kvlistValue: { values: [attr('cmd', 'cat x')] } } }]), ['negative', 'content-detected'], 'r2-D4: nested values');
  assert.deepEqual(one([{ key: 'assistant_response', value: { bytesValue: 'T0s=' } }]), ['negative', 'content-detected'], 'r2-D4: bytes');
  const pt = { resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'a.b', sum: { dataPoints: [{ asDouble: 1, attributes: [attr('prompt', 'hello there')] }] } }] }] }] };
  assert.deepEqual(rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'logs', logs(['claude_code.tool_result'])), ok(3_000, 'metrics', pt)] })]), 'content-off', 'tool').slice(0, 2), ['negative', 'content-detected'], 'r2-D4: metric points');
  assert.deepEqual(rr(set([start({ mode: 'quick', reqs: [ok(2_000, 'metrics', metrics(['a.b']))] })]), 'content-off', 'tool').slice(0, 2), ['not-run', 'not-observed'], 'r2-D4: no log event exercised');
});

test('planned surfaces: Codex IDE not-run, Gemini and agy deferred; codex rows never inherit Claude names', () => {
  const s = set([...happy().starts, start({ mode: 'quick', agent: 'codex', surface: 'codex-exec', versions: ['0.160.0', '0.160.0'], reqs: [ok(2_000, 'logs', logs(['codex.api_request']))] })]);
  assert.deepEqual([row(s, 'coverage', null, 'codex-ide')?.result, row(s, 'coverage', null, 'codex-ide')?.reason], ['not-run', 'surface-not-run']);
  assert.equal(row(s, 'coverage', null, 'codex-app-server')?.result, 'not-run');
  assert.equal(row(s, 'coverage', null, 'gemini-cli')?.reason, 'deferred');
  assert.equal(row(s, 'coverage', null, 'agy')?.reason, 'deferred');
  assert.deepEqual(row(s, 'event-names', null, 'codex-exec')?.names, ['api_request', 'codex.api_request']);
  assert.equal(row(s, 'correlation', 'prompt.id', 'codex-exec'), undefined); // Claude's correlation list is not Codex's
});

test('evidence never carries values: canaries, emails, uuids, hex ids, numbers, ports, prompts or log message bodies', () => {
  for (const bad of [CANARY.toUpperCase() + '@x', EMAIL, UUID, 'abcdef0123456789abcdef', 'abcdefabcdefabcdef', 'span_1234567', 'a'.repeat(65), 'x y', '']) assert.equal(nameOk(bad), false, bad);
  for (const good of ['claude_code.api_request', 'session.id', 'gen_ai.usage.input_tokens', 'cost_usd']) assert.equal(nameOk(good), true, good);
  const s = set([...happy().starts, start({ mode: 'exporter', reqs: [ok(2_000, 'logs', logs(['ExampleAccount']))] })]);
  const e = JSON.stringify(evaluate(s));
  for (const v of [CANARY, EMAIL, UUID, '0.01', '1.5', 'Reply with', 'ExampleAccount']) assert.ok(!e.includes(v), v);
  const paths = keyPaths({ resourceLogs: [{ [UUID]: 1, abcdefabcdefabcdef: 2, a: [{ b: 'x' }] }] });
  assert.ok(paths.includes('resourceLogs[].a[].b:string') && paths.includes('resourceLogs[].<dynamic>:number'));
  assert.ok(!paths.join().includes(UUID) && !paths.join().includes('abcdefabcdefabcdef'));
  assert.ok(evaluate(happy()).schemas['claude-cli']!.logs.includes('resourceLogs[].scopeLogs[].logRecords[].attributes[].value.stringValue:string'));
});
