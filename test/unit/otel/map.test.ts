// XAIBO-PROD-733 (V1B-T05a; EC-89, D-B-08, design .handoff/v1b-t05-design.md r1): mapOtlp turns an authenticated OTLP/HTTP JSON
// payload into storable records. Identity attributes are removed at every depth (resource, scope, record, nested kvlist, body,
// array members) and URL userinfo is removed; only listed fields are copied (span events, exemplars, trace ids are not); Claude
// session.id and Codex conversation.id are the only correlation ids (generic gen_ai.conversation.id stays in the attributes,
// owner point O3); noise Codex logs/metrics and Claude/Codex traces are dropped and counted; every record satisfies the store's
// CHECKs (fallback names); dedup is Claude's session/prompt/sequence triple, else a hash of the stripped record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapOtlp, OTEL_MAX_RECORDS, OTEL_PAYLOAD_BYTES, OTEL_RECORD_BYTES } from '../../../src/service/adapters/generic/otel.ts';

const FX = join(import.meta.dirname, '..', '..', 'fixtures', 'synthetic', 'otel');
const load = (rel: string): unknown => JSON.parse(readFileSync(join(FX, rel), 'utf8'));
const S = '00000000-0000-4000-8000-000000001000', C = '00000000-0000-4000-8000-000000002100';
const NOW = Date.UTC(2026, 0, 2);
const T0 = Date.UTC(2026, 0, 1);
const noCanary = (x: unknown, what: string) => assert.doesNotMatch(JSON.stringify(x), /IDENTITY-CANARY/, what + ': an identity value survived');
type Rec = ReturnType<typeof mapOtlp>['records'][number];
const attrs = (r: Rec) => (r.data as { attributes: Record<string, unknown> }).attributes;

test('Claude logs: prefixed names, session.id correlation, sequence dedup, identity stripped everywhere, URL userinfo removed', () => {
  const { records, dropped } = mapOtlp('claude', 'logs', load('claude-2.1.337/logs.json'), NOW);
  assert.equal(dropped, 0);
  assert.deepEqual(records.map((r) => r.name), ['claude_code.user_prompt', 'claude_code.api_request', 'claude_code.tool_result']);
  assert.ok(records.every((r) => r.signal === 'logs' && r.nativeSession === S));
  assert.deepEqual(records.map((r) => r.dedup), [1, 2, 3].map((n) => `seq:${S}:prompt-fixture-1:${n}`));
  assert.deepEqual(records.map((r) => r.sourceTs), [T0 + 1000, T0 + 2000, T0 + 3000]);
  noCanary(records, 'claude logs');
  const api = attrs(records[1]!);
  assert.equal(api['input_tokens'], 10);
  assert.equal(api['request_id'], 'req_fixture_1');
  assert.equal(api['service.name'], 'claude-code', 'resource attributes merged');
  assert.equal(api['anthropic.custom_base_url'], 'https://example.invalid/v1', 'userinfo removed from a URL value');
  for (const k of ['user.email', 'user.account_uuid', 'user.account_id', 'user.id', 'organization.id']) assert.ok(!(k in api), k);
});

test('Claude metrics: only the four mapped names; data points keep session.id and their value', () => {
  const { records } = mapOtlp('claude', 'metrics', load('claude-2.1.337/metrics.json'), NOW);
  assert.deepEqual(records.map((r) => r.name), ['claude_code.token.usage', 'claude_code.cost.usage']);
  assert.ok(records.every((r) => r.signal === 'metrics' && r.nativeSession === S && r.dedup.startsWith('sha256:')));
  assert.equal((records[0]!.data as { value: unknown }).value, 10);
  noCanary(records, 'claude metrics');
});

test('Codex logs: conversation.id correlation, string intValues decoded, content kept, noise dropped and counted', () => {
  const { records, dropped } = mapOtlp('codex', 'logs', load('codex-0.160.0/logs.json'), NOW);
  assert.deepEqual(records.map((r) => r.name), ['codex.user_prompt', 'codex.api_request', 'codex.tool_result', 'codex.sse_event']);
  assert.equal(dropped, 3, 'token-less sse_event, websocket_request, startup_phase');
  assert.equal(mapOtlp('codex', 'logs', load('codex-0.160.0/logs.json'), NOW).limited, 0, 'GB-1 review R3: noise is not a limit drop');
  assert.ok(records.every((r) => r.nativeSession === C));
  assert.equal(attrs(records[0]!)['prompt'], 'fixture prompt text', 'P1: received content is kept');
  assert.equal(attrs(records[0]!)['prompt_length'], 18, 'a safe decimal-string intValue becomes a number');
  assert.equal(attrs(records[2]!)['output'], 'fixture output');
  assert.equal(attrs(records[3]!)['input_token_count'], 10);
  noCanary(records, 'codex logs');
});

test('Codex metrics: only codex.turn.token_usage, always uncorrelated (no conversation id on metrics)', () => {
  const { records, dropped } = mapOtlp('codex', 'metrics', load('codex-0.160.0/metrics.json'), NOW);
  assert.deepEqual(records.map((r) => r.name), ['codex.turn.token_usage']);
  assert.equal(dropped, 1);
  assert.equal(records[0]!.nativeSession, null);
  assert.equal(attrs(records[0]!)['token_type'], 'input');
  noCanary(records, 'codex metrics');
});

test('Claude and Codex traces are not configured: dropped and counted', () => {
  for (const agent of ['claude', 'codex']) {
    const { records, dropped } = mapOtlp(agent, 'traces', load('generic/traces.json'), NOW);
    assert.equal(records.length, 0, agent);
    assert.equal(dropped, 1, agent);
  }
});

test('O3: generic spans are stored uncorrelated; gen_ai.conversation.id stays an attribute; span events are not copied', () => {
  const { records } = mapOtlp('acme-agent', 'traces', load('generic/traces.json'), NOW);
  assert.equal(records.length, 1);
  const [r] = records;
  assert.equal(r!.name, 'chat fixture-model');
  assert.equal(r!.nativeSession, null);
  assert.equal(attrs(r!)['gen_ai.conversation.id'], 'conv-fixture-1');
  assert.equal(attrs(r!)['gen_ai.usage.input_tokens'], 10);
  assert.equal(attrs(r!)['service.name'], 'codex', 'kept as data; the binding is the registration (integration test)');
  noCanary(records, 'generic traces');
  assert.doesNotMatch(JSON.stringify(records), /fixture\.event|trace-fixture-1/, 'span events and trace ids are not copied');
});

test('F1/F5: identity removed inside nested kvlists, bodies and arrays; a nameless log gets the fallback name', () => {
  const { records } = mapOtlp('acme-agent', 'logs', load('generic/logs.json'), NOW);
  assert.equal(records.length, 1);
  assert.equal(records[0]!.name, 'log');
  noCanary(records, 'nested generic log');
  const d = records[0]!.data as { attributes: { meta: Record<string, unknown>; list: Record<string, unknown>[] }; body: Record<string, unknown> };
  assert.deepEqual(d.body, { message: 'hello fixture' });
  assert.deepEqual(d.attributes.meta, { endpoint: 'https://example.invalid/v1' });
  assert.deepEqual(d.attributes.list, [{ ok: 'kept' }]);
});

const one = (attributes: unknown[], extra: Record<string, unknown> = {}) => ({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ timeUnixNano: String(BigInt(T0) * 1000000n), body: { stringValue: 'fixture.event' }, attributes, ...extra }] }] }] });

test('bounds: prototype keys, over-long keys and depth beyond 4 are dropped; unsafe integers stay strings; time outside the window is null', () => {
  let deep: unknown = { stringValue: 'bottom' };
  for (let i = 0; i < 6; i++) deep = { kvlistValue: { values: [{ key: 'k', value: deep }] } };
  const { records } = mapOtlp('acme-agent', 'logs', one([
    { key: '__proto__', value: { stringValue: 'x' } }, { key: 'constructor', value: { stringValue: 'x' } }, { key: 'x'.repeat(257), value: { stringValue: 'x' } },
    { key: 'big', value: { intValue: '9007199254740993' } }, { key: 'deep', value: deep }, { key: 'kept', value: { boolValue: true } },
  ]), NOW);
  const a = attrs(records[0]!);
  assert.equal(Object.getPrototypeOf(JSON.parse(JSON.stringify(a))), Object.prototype);
  assert.deepEqual(Object.keys(a).sort(), ['big', 'deep', 'kept']);
  assert.equal(a['big'], '9007199254740993');
  assert.doesNotMatch(JSON.stringify(a['deep']), /bottom/, 'values deeper than 4 levels are dropped');
  const future = mapOtlp('acme-agent', 'logs', one([], { timeUnixNano: String(BigInt(NOW + 2 * 86_400_000) * 1000000n) }), NOW).records[0]!;
  assert.equal(future.sourceTs, null);
  const bad = mapOtlp('acme-agent', 'logs', one([], { timeUnixNano: 'soon' }), NOW).records[0]!;
  assert.equal(bad.sourceTs, null);
});

test('dedup: an identical record hashes the same, a changed attribute does not; the hash never covers identity', () => {
  const a = mapOtlp('acme-agent', 'logs', one([{ key: 'n', value: { intValue: 1 } }]), NOW).records[0]!;
  const b = mapOtlp('acme-agent', 'logs', one([{ key: 'n', value: { intValue: 1 } }, { key: 'user.email', value: { stringValue: 'IDENTITY-CANARY-X' } }]), NOW).records[0]!;
  const c = mapOtlp('acme-agent', 'logs', one([{ key: 'n', value: { intValue: 2 } }]), NOW).records[0]!;
  assert.equal(a.dedup, b.dedup, 'identity is stripped before hashing');
  assert.notEqual(a.dedup, c.dedup);
});

test('F4: at most OTEL_MAX_RECORDS records per payload; the rest are counted as dropped', () => {
  const rec = (i: number) => ({ timeUnixNano: String(BigInt(T0 + i) * 1000000n), body: { stringValue: 'fixture.event' }, attributes: [{ key: 'i', value: { intValue: i } }] });
  const body = { resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: OTEL_MAX_RECORDS + 500 }, (_, i) => rec(i)) }] }] };
  const { records, dropped, limited } = mapOtlp('acme-agent', 'logs', body, NOW);
  assert.equal(records.length, OTEL_MAX_RECORDS);
  assert.equal(dropped, 500);
  assert.equal(limited, 500, 'GB-1 review R3: the count cap drops are limit drops');
});

test('diff review: an over-long prefixed Claude name falls back; userinfo to the last @ is removed; resource keys never crowd out record keys', () => {
  const long = mapOtlp('claude', 'logs', one([{ key: 'event.name', value: { stringValue: 'a'.repeat(250) } }, { key: 'session.id', value: { stringValue: S } }], { body: undefined }), NOW).records[0]!; // GB-2: with a session, so not noise
  assert.equal(long.name, 'log');
  const url = mapOtlp('acme-agent', 'logs', one([{ key: 'u', value: { stringValue: 'https://alice@corp:se@cret@example.invalid/x' } }]), NOW).records[0]!;
  assert.equal(attrs(url)['u'], 'https://example.invalid/x');
  const resource = { attributes: Array.from({ length: 300 }, (_, i) => ({ key: 'r' + i, value: { intValue: i } })) };
  const body = { resourceLogs: [{ resource, scopeLogs: [{ logRecords: [{ body: { stringValue: 'claude_code.user_prompt' }, attributes: [{ key: 'session.id', value: { stringValue: S } }] }] }] }] };
  assert.equal(mapOtlp('claude', 'logs', body, NOW).records[0]!.nativeSession, S);
});

test('diff review M2: a record over OTEL_RECORD_BYTES is dropped; record JSON per payload stops at OTEL_PAYLOAD_BYTES', () => {
  const big = mapOtlp('acme-agent', 'logs', one([{ key: 'x', value: { stringValue: 'y'.repeat(OTEL_RECORD_BYTES) } }]), NOW);
  assert.deepEqual([big.records.length, big.dropped, big.limited], [0, 1, 1], 'GB-1 review R3: the record cap drop is a limit drop');
  const rec = (i: number) => ({ body: { stringValue: 'fixture.event' }, attributes: [{ key: 'i', value: { intValue: i } }, { key: 'x', value: { stringValue: 'y'.repeat(40_000) } }] });
  const n = 200, m = mapOtlp('acme-agent', 'logs', { resourceLogs: [{ scopeLogs: [{ logRecords: Array.from({ length: n }, (_, i) => rec(i)) }] }] }, NOW);
  const stored = m.records.reduce((a, r) => a + Buffer.byteLength(r.json), 0);
  assert.ok(stored <= OTEL_PAYLOAD_BYTES && m.records.length > 50 && m.records.length < n, `${m.records.length} records, ${stored} bytes`);
  assert.equal(m.records.length + m.dropped, n);
  assert.equal(m.limited, m.dropped, 'GB-1 review R3: every payload cap drop is a limit drop');
});

// Gate B r2 (GB-2, XAIBO-PROD-742): a Claude log with no session.id and an event name Claude is not known to send (or none) is noise:
// dropped and counted, never a limit drop, never stored. A known event name without session.id, or any name with one, is still kept.
test('Claude logs: no session.id and an unknown event name is noise; a known name or a session.id keeps the record', () => {
  const ev = (name: string) => ({ key: 'event.name', value: { stringValue: name } }), sid = { key: 'session.id', value: { stringValue: S } };
  for (const attrs of [[ev('fixture_unknown_event')], []]) {
    const m = mapOtlp('claude', 'logs', one(attrs, { body: undefined }), NOW);
    assert.deepEqual([m.records.length, m.dropped, m.limited], [0, 1, 0], JSON.stringify(attrs));
  }
  assert.deepEqual(mapOtlp('claude', 'logs', one([ev('user_prompt')], { body: undefined }), NOW).records.map((r) => r.name), ['claude_code.user_prompt'], 'a known event without session.id is kept');
  const kept = mapOtlp('claude', 'logs', one([ev('fixture_unknown_event'), sid], { body: undefined }), NOW).records;
  assert.deepEqual(kept.map((r) => [r.name, r.nativeSession]), [['claude_code.fixture_unknown_event', S]], 'any event with a session.id is kept');
});

// Gate B r3 N1 (GB-3, XAIBO-PROD-743): every Claude log event S8 verified (docs/plans/phase0_spikes.md S8 "Events";
// spikes/s8-otlp/evidence/s8.json) is a known event: kept and stored without a session.id, never counted as noise. An unknown name
// without a session.id stays noise.
test('Claude logs: every S8-verified event name without session.id is kept; an unknown name without one is still noise', () => {
  const S8_CLAUDE_EVENTS = ['api_request', 'assistant_response', 'user_prompt', 'tool_decision', 'tool_result', 'mcp_server_connection', 'plugin_loaded', 'managed_settings_resolved'];
  const lost = S8_CLAUDE_EVENTS.flatMap((name) => [name, 'claude_code.' + name]).filter((raw) => {
    const m = mapOtlp('claude', 'logs', one([{ key: 'event.name', value: { stringValue: raw } }], { body: undefined }), NOW);
    const want = 'claude_code.' + (raw.startsWith('claude_code.') ? raw.slice(12) : raw);
    return !(m.dropped === 0 && m.records.length === 1 && m.records[0]!.name === want && m.records[0]!.nativeSession === null);
  });
  assert.deepEqual(lost, [], 'S8-verified events without session.id dropped as noise');
  const noise = mapOtlp('claude', 'logs', one([{ key: 'event.name', value: { stringValue: 'fixture_unknown_event' } }], { body: undefined }), NOW);
  assert.deepEqual([noise.records.length, noise.dropped, noise.limited], [0, 1, 0], 'an unknown name without session.id is noise');
});
