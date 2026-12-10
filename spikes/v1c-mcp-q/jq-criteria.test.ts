// V1C J-Q agy: the pure evaluator over synthetic captures only. Every row, pass/fail combinations, invalid and truncated streams, the
// Q-P1 required as a valid record, the whole-exchange judge (Q-A), recovered runs, and the numberless vocabulary (no ids, paths or counts in rows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DENIED_TEXT, REQUIRED, evaluateJQ, judgeExchange, mentions, type JCall, type JQCaptures } from './jq-criteria.ts';

const ID = '00000000-0000-4000-8000-0000000000a1', OTHER = '00000000-0000-4000-8000-0000000000b2', REFS = ['s1', 's2'];
const env = (refs: string[]) => JSON.stringify({ items: refs.map((ref) => ({ ref })) });
const st = (state: string, info: Record<string, unknown> = {}, server = 'xaibo') => JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'c1', step_index: 3, state,
  step_type: 'tool', tool_name: 'call_mcp_tool', tool_info: { parameters: { ServerName: server, ToolName: 'sessions' }, ...info } } });
const BLOCKED = [st('ACTIVE'), st('ERROR', { error: { message: 'permission check failed for mcp xaibo/sessions' } })].join('\n');
const DONE = (refs: string[]) => [JSON.stringify({ event: 'init' }), st('ACTIVE'), st('DONE', { output: env(refs) }), JSON.stringify({ event: 'result' })].join('\n');
const prompt = (stream: string | null, launched: string[] | null = [ID]) => ({ stream, truncated: false, exit: 0, launched });
const call = (o: Partial<JCall> = {}): JCall => ({ valid: true, list: true, refs: null, denied: true, exit: { code: 0, signal: null }, ...o });
function good(): JQCaptures {
  return {
    version: '1.5.6', id: ID, expected: REFS, sole: true,
    hits: [{ tree: 'home', rel: '.gemini/config/mcp_config.json', path: '/mcpServers/xaibo', command: true, args: true, types: [], env: false, trust: false }],
    install: { offer: 'absent', registered: 'yes', changes: [{ tree: 'home', rel: '.gemini/config/mcp_config.json', kind: 'modified' }], exact: true, othersKept: true, soleGrant: true },
    list: { exit: 0, shows: true }, p1: prompt(BLOCKED), p2: prompt(DONE(REFS)),
    removal: { pre: 'zero-byte', conflicts: 0, bytesEqual: true, grantGone: true, recordGone: true, untouched: true }, unlisted: { exit: 0, gone: true },
    cases: { 'empty-object': { pre: 'empty-object', registered: 'yes', conflicts: 0, bytesEqual: true, grantGone: true, recordGone: true, untouched: true, restored: true } },
    foreign: { offer: 'conflict', refused: 'existing', unchanged: true, restored: true, untouched: true }, changed: { conflict: true, kept: true, grantGone: true, restored: true, untouched: true },
    audit: { before: { tcp: true, dns: true }, after: { tcp: true, dns: true }, quiet: true, revoked: true, scoped: call({ refs: REFS, denied: false }), empty: call(), ungranted: call(), revoke: call() },
    guards: { 'jq-agy': 'MATCH' }, recovered: false, emergency: false, credentialChanged: false, projectChanged: false,
  };
}
const row = (c: JQCaptures, k: string) => { const r = evaluateJQ(c).find((x) => x.criterion === k)!; return r.result + ':' + r.reason; };
const pass = (c: JQCaptures) => row(c, 'pass');
const mod = (f: (c: JQCaptures) => void) => { const c = good(); f(c); return c; };

test('a complete good run: every required row verified, Q-P1 records the native confirmation, pass', () => {
  const rows = evaluateJQ(good());
  for (const k of REQUIRED) assert.equal(rows.find((r) => r.criterion === k)?.result, 'verified', k);
  assert.equal(row(good(), 'Q-P1'), 'verified:required');
  assert.equal(row(good(), 'credential-changed'), 'verified:no');
  assert.equal(pass(good()), 'verified:all');
  assert.equal(rows.some((r) => r.criterion === 'restore'), false);
});

test('Q-P1 records any valid native state; a missing or invalid first stream fails the pass (review #4)', () => {
  assert.equal(row(mod((c) => { c.p1 = prompt(DONE(REFS)); c.p2 = prompt(DONE(REFS)); }), 'Q-P1'), 'verified:completed');
  assert.equal(row(mod((c) => { c.p1 = prompt(JSON.stringify({ event: 'result' })); }), 'Q-P1'), 'verified:none');
  const bad = mod((c) => { c.p1 = prompt('not json'); });
  assert.equal(row(bad, 'Q-P1'), 'invalid:stream-malformed');
  assert.equal(pass(bad), 'negative:Q-P1');
  const none = mod((c) => { c.p1 = null; });
  assert.deepEqual([row(none, 'Q-P1'), pass(none)], ['not-run:no-prompt', 'negative:Q-P1']);
  assert.equal(pass(mod((c) => { c.p1 = { ...prompt(BLOCKED), truncated: true }; })), 'negative:Q-P1');
});

test('each failing required row names itself in the pass row', () => {
  const cases: [string, (c: JQCaptures) => void, string][] = [
    ['version', (c) => { c.version = '1.5.7'; }, 'invalid:version'],
    ['Q-I', (c) => { c.install!.offer = 'unverified'; }, 'negative:offer-not-absent'],
    ['Q-I', (c) => { c.install!.registered = 'drift'; }, 'negative:not-registered'],
    ['Q-I', (c) => { c.install!.changes.push({ tree: 'home', rel: '.gemini/antigravity-cli/settings.json', kind: 'modified' }); }, 'negative:other-file-changed'],
    ['Q-I', (c) => { c.install!.changes.push({ tree: 'project', rel: '.mcp.json', kind: 'added' }); }, 'negative:project-write'],
    ['Q-I', (c) => { c.install!.changes = []; }, 'negative:no-write'],
    ['Q-I', (c) => { c.install!.exact = false; }, 'negative:entry-mismatch'],
    ['Q-I', (c) => { c.install!.othersKept = false; }, 'negative:other-keys-changed'],
    ['Q-I', (c) => { c.install = null; }, 'not-run:no-install'],
    ['Q-I', (c) => { c.sole = false; }, 'negative:not-sole'],
    ['Q-I', (c) => { c.sole = null; }, 'invalid:no-sole-scan'],
    ['Q-I', (c) => { c.install!.soleGrant = false; }, 'negative:other-grant'],
    ['Q-I', (c) => { c.hits = [...c.hits!, c.hits![0]!]; }, 'negative:not-sole-entry'],
    ['Q-I', (c) => { c.hits = [{ ...c.hits![0]!, args: false }]; }, 'negative:not-sole-entry'],
    ['Q-I', (c) => { c.hits = null; }, 'negative:not-sole-entry'],
    ['Q-L', (c) => { c.list = { exit: 0, shows: false }; }, 'negative:not-listed'],
    ['Q-L', (c) => { c.list = { exit: 137, shows: true }; }, 'negative:egress-attempt'],
    ['Q-L', (c) => { c.list = { exit: 1, shows: true }; }, 'negative:list-failed'],
    ['Q-L', (c) => { c.list = null; }, 'not-run:no-list'],
    ['Q-P2', (c) => { c.p2 = prompt(DONE(['s1'])); }, 'negative:answer-mismatch'],
    ['Q-P2', (c) => { c.p2 = prompt(DONE([...REFS, 's9'])); }, 'negative:answer-mismatch'],
    ['Q-P2', (c) => { c.p2 = prompt(BLOCKED); }, 'negative:confirmation-required'],
    ['Q-P2', (c) => { c.p2 = prompt(JSON.stringify({ event: 'result' })); }, 'negative:no-call'],
    ['Q-P2', (c) => { c.p2 = prompt(DONE(REFS).replace(/"ServerName":"xaibo"/g, '"ServerName":"other"')); }, 'negative:no-call'],
    ['Q-P2', (c) => { c.p2 = { ...prompt(DONE(REFS)), truncated: true }; }, 'invalid:truncated'],
    ['Q-P2', (c) => { c.p2 = prompt(DONE(REFS) + '\n' + JSON.stringify({ event: 'mystery', x: 'xaibo' })); }, 'invalid:unknown-shape'],
    ['Q-P2', (c) => { c.p2 = prompt([st('ACTIVE'), st('DONE', { output: env(REFS) }), st('DONE', { output: env(REFS) })].join('\n')); }, 'invalid:ambiguous-call'],
    ['Q-P2', (c) => { c.p2 = null; }, 'not-run:no-prompt'],
    ['Q-P2', (c) => { c.p1 = prompt(DONE(REFS)); c.p2 = null; }, 'not-run:not-blocked'],
    ['Q-Ls', (c) => { c.p2!.launched = [OTHER]; }, 'negative:other-registration'],
    ['Q-Ls', (c) => { c.p1!.launched = [ID, OTHER]; }, 'negative:other-registration'],
    ['Q-Ls', (c) => { c.p2!.launched = []; }, 'negative:not-launched'],
    ['Q-Ls', (c) => { c.p1!.launched = null; }, 'invalid:no-sampler'],
    ['Q-Ls', (c) => { c.p2!.launched = null; }, 'invalid:no-sampler'],
    ['Q-Ls', (c) => { c.id = null; }, 'negative:other-registration'],
    ['Q-R0', (c) => { c.removal!.bytesEqual = false; }, 'negative:bytes-differ'],
    ['Q-R0', (c) => { c.removal!.conflicts = 1; }, 'negative:conflict'],
    ['Q-R0', (c) => { c.removal!.grantGone = false; }, 'negative:grant-left'],
    ['Q-R0', (c) => { c.removal!.recordGone = false; }, 'negative:record-left'],
    ['Q-R0', (c) => { c.unlisted = { exit: 0, gone: false }; }, 'negative:still-listed'],
    ['Q-R0', (c) => { c.unlisted = { exit: 137, gone: true }; }, 'negative:egress-attempt'],
    ['Q-R0', (c) => { c.unlisted = null; }, 'not-run:no-list'],
    ['Q-R0', (c) => { c.removal = null; }, 'not-run:no-removal'],
    ['Q-R-empty-object', (c) => { c.cases = {}; }, 'not-run:no-case'],
    ['Q-R-empty-object', (c) => { c.cases['empty-object']!.registered = 'drift'; }, 'negative:not-registered'],
    ['Q-R-empty-object', (c) => { c.cases['empty-object']!.bytesEqual = false; }, 'negative:bytes-differ'],
    ['Q-R-empty-object', (c) => { c.cases['empty-object']!.conflicts = 1; }, 'negative:conflict'],
    ['Q-R-empty-object', (c) => { c.cases['empty-object']!.grantGone = false; }, 'negative:grant-left'],
    ['Q-R-empty-object', (c) => { c.cases['empty-object']!.recordGone = false; }, 'negative:record-left'],
    ['Q-R-empty-object', (c) => { c.cases['empty-object']!.restored = false; }, 'negative:not-restored'],
    ['Q-R-empty-object', (c) => { c.cases['empty-object']!.pre = 'zero-byte'; }, 'invalid:pre-state-mismatch'],
    ['Q-R-zero-byte', (c) => { c.removal!.pre = 'other'; }, 'not-run:no-case'], // an original that is neither: both spike-set cases are needed
    ['Q-R-zero-byte', (c) => { c.removal!.pre = 'empty-object'; }, 'not-run:no-case'], // original {}: the 0-byte case is still required
    ['Q-F', (c) => { c.foreign!.offer = 'absent'; }, 'negative:offer-not-conflict'],
    ['Q-F', (c) => { c.foreign!.refused = null; }, 'negative:not-refused'],
    ['Q-F', (c) => { c.foreign!.unchanged = false; }, 'negative:route-wrote'],
    ['Q-F', (c) => { c.foreign!.restored = false; }, 'negative:not-restored'],
    ['Q-F', (c) => { c.foreign = null; }, 'not-run:no-case'],
    ['Q-X', (c) => { c.changed!.conflict = false; }, 'negative:no-conflict'],
    ['Q-X', (c) => { c.changed!.kept = false; }, 'negative:changed-value-removed'],
    ['Q-X', (c) => { c.changed!.grantGone = false; }, 'negative:grant-left'],
    ['Q-X', (c) => { c.changed!.restored = false; }, 'negative:not-restored'],
    ['Q-A-list', (c) => { c.audit!.scoped.list = false; }, 'negative:not-listed'],
    ['Q-A-call', (c) => { c.audit!.scoped.refs = ['s1']; }, 'negative:answer-mismatch'],
    ['Q-A-empty', (c) => { c.audit!.empty = call({ denied: false, refs: [] }); }, 'negative:answered'],
    ['Q-A-ungranted', (c) => { c.audit!.ungranted = call({ denied: false, refs: REFS }); }, 'negative:answered'],
    ['Q-A-revoke', (c) => { c.audit!.revoke = call({ denied: false, refs: REFS }); }, 'negative:answered'],
    ['Q-A-revoke', (c) => { c.audit!.revoked = false; }, 'invalid:not-revoked-after-initialize'],
    ['Q-A-revoke', (c) => { c.audit!.revoke.list = false; }, 'invalid:not-revoked-after-initialize'],
    ['Q-A-egress', (c) => { c.audit!.empty.exit = { code: null, signal: 'SIGKILL' }; }, 'negative:egress-attempt'],
    ['Q-A-egress', (c) => { c.audit!.scoped.exit = { code: 1, signal: null }; }, 'invalid:helper-exit'],
    ['Q-A-controls', (c) => { c.audit!.after.dns = false; }, 'invalid:control-missed'],
    ['Q-A-controls', (c) => { c.audit!.quiet = false; }, 'invalid:quiet-baseline'],
    ['Q-A-list', (c) => { c.audit = null; }, 'not-run:no-audit'],
    ['Q-A-list', (c) => { c.audit!.scoped.valid = false; }, 'invalid:malformed-exchange'],
    ['Q-A-empty', (c) => { c.audit!.empty.valid = false; }, 'invalid:malformed-exchange'],
    ['Q-A-ungranted', (c) => { c.audit!.ungranted.valid = false; }, 'invalid:malformed-exchange'],
    ['Q-A-revoke', (c) => { c.audit!.revoke.valid = false; }, 'invalid:malformed-exchange'],
    ['Q-K', (c) => { c.removal!.untouched = false; }, 'negative:settings-changed'],
    ['Q-K', (c) => { c.cases['empty-object']!.untouched = false; }, 'negative:settings-changed'],
    ['Q-K', (c) => { c.foreign!.untouched = false; }, 'negative:settings-changed'],
    ['Q-K', (c) => { c.changed!.untouched = false; }, 'negative:settings-changed'],
    ['Q-K', (c) => { c.projectChanged = true; }, 'negative:project-changed'],
    ['Q-K', (c) => { c.projectChanged = null; }, 'not-run:not-measured'],
    ['Q-K', (c) => { Object.assign(c.removal!, { untouched: undefined }); }, 'not-run:not-measured'],
    ['guard', (c) => { c.guards = { 'jq-agy': 'DIFF' }; }, 'negative:guard-diff'],
    ['guard', (c) => { c.guards = { 'jq-agy': null }; }, 'invalid:not-compared'],
    ['guard', (c) => { c.guards = {}; }, 'invalid:not-compared'],
  ];
  for (const [k, f, want] of cases) {
    const c = mod(f);
    assert.equal(row(c, k), want, k + ' ' + want);
    assert.equal(pass(c), 'negative:' + k, k + ' ' + want);
  }
});

const SEEDED = [...REFS, 's7'];
const fr = (id: number, result: unknown) => ({ jsonrpc: '2.0', id, result });
const text = (t: string, isError?: boolean) => ({ content: [{ type: 'text', text: t }], ...(isError === undefined ? {} : { isError }) });
const ex = (frames: unknown[], tail = '') => judgeExchange({ frames, code: 0, signal: null, tail }, SEEDED);
const base = (r3: unknown) => [fr(1, { protocolVersion: 'x' }), fr(2, { tools: [{ name: 'sessions' }, { name: 'session', inputSchema: { properties: { ref: {} } } }] }), fr(3, r3)];
test('judgeExchange (review #2): the complete exchange; a denial is the complete payload with no seeded ref anywhere', () => {
  assert.deepEqual(ex(base(text(env(REFS)))), { valid: true, list: true, refs: REFS, denied: false, exit: { code: 0, signal: null } });
  assert.deepEqual(ex(base(text(DENIED_TEXT, true))), { valid: true, list: true, refs: null, denied: true, exit: { code: 0, signal: null } });
  const invalid = (frames: unknown[]) => assert.equal(ex(frames).valid, false, JSON.stringify(frames));
  invalid([...base(text(DENIED_TEXT, true)), fr(3, text(env(REFS)))]); // a second response for the call
  invalid([...base(text(DENIED_TEXT, true)), fr(4, text(env(REFS)))]); // a response to no request
  invalid([...base(text(DENIED_TEXT, true)), { jsonrpc: '2.0', method: 'notifications/message', params: { data: env(REFS) } }]); // an extra frame
  invalid([...base(text(DENIED_TEXT, true)), null]); // a malformed line
  invalid(base({ content: [{ type: 'text', text: DENIED_TEXT }, { type: 'text', text: env(REFS) }], isError: true })); // an extra block
  invalid(base({ content: [{ type: 'text', text: DENIED_TEXT, data: env(REFS) }], isError: true })); // an extra key on the block
  invalid(base({ ...text(DENIED_TEXT, true), structuredContent: { items: [{ ref: 's1' }] } })); // an extra result key
  invalid(base(text(DENIED_TEXT, true)).slice(1)); // initialize missing
  invalid([fr(1, {}), { jsonrpc: '2.0', id: 2, error: { code: -1 } }, fr(3, text(DENIED_TEXT, true))]); // an error response
  invalid(base(text(DENIED_TEXT, true)).map((f) => ({ ...f, extra: 1 })));
  const leak = ex([fr(1, { note: 's7' }), ...base(text(DENIED_TEXT, true)).slice(1)]); // a seeded ref of another scope inside an otherwise valid frame
  assert.deepEqual([leak.valid, leak.denied], [true, false]);
  assert.equal(ex(base(text('denied', true))).denied, false); // only the fixed text is a denial
  // fix-check #1: three valid responses followed by leaked bytes with no final newline
  assert.equal(ex(base(text(DENIED_TEXT, true)), env(REFS)).valid, false);
  assert.equal(ex(base(text(DENIED_TEXT, true)), ' ').valid, false); // any unconsumed byte
  // fix-check #2: refs inside decoded strings, unquoted or in a JSON-encoded envelope, are leaks; longer tokens are not
  const leaks = (r1: unknown) => ex([fr(1, r1), ...base(text(DENIED_TEXT, true)).slice(1)]).denied === false;
  assert.equal(leaks({ note: 'refs: s7' }), true);
  assert.equal(leaks({ note: env(['s7']) }), true);
  assert.equal(leaks({ note: JSON.stringify(JSON.stringify({ deep: ['x s7 y'] })) }), true); // JSON in JSON
  assert.equal(leaks({ s7: 1 }), true); // a key
  assert.equal(leaks({ note: 's77 xs7 s7x' }), false);
  assert.equal(mentions('{"a": [1, "s1"]}', SEEDED), true);
  assert.equal(mentions(JSON.stringify('"'.repeat(1) + 's7"'), SEEDED, 0), true);
  assert.equal(ex(base(text(DENIED_TEXT))).denied, false); // without isError it is no denial
});

test('egress needs verified controls first; an empty or ungranted call that returns refs is never denied', () => {
  const c = mod((x) => { x.audit!.before.tcp = false; x.audit!.scoped.exit = { code: null, signal: 'SIGTERM' }; });
  assert.equal(row(c, 'Q-A-egress'), 'invalid:controls');
  assert.equal(row(mod((x) => { x.audit!.empty = call({ denied: true, refs: REFS }); }), 'Q-A-empty'), 'negative:answered');
});

test('emergency restore and recovered runs never pass; credential changes are a record', () => {
  const e = mod((c) => { c.emergency = true; });
  assert.equal(row(e, 'restore'), 'negative:emergency-restore');
  assert.equal(pass(e), 'negative:emergency-restore');
  assert.deepEqual(evaluateJQ(mod((c) => { c.recovered = true; })), [{ agent: 'agy', criterion: 'run', result: 'invalid', reason: 'recovered' }]);
  const cred = mod((c) => { c.credentialChanged = true; });
  assert.equal(row(cred, 'credential-changed'), 'verified:yes');
  assert.equal(pass(cred), 'verified:all');
});

test('rows are numberless: no id, ref, path or count from the captures reaches a row', () => {
  const c = mod((x) => { x.install!.changes.push({ tree: 'home', rel: '/tmp/xaibo-fixture/someone/' + ID, kind: 'added' }); x.p2 = prompt(DONE(['s4242'])); });
  const text = JSON.stringify(evaluateJQ(c));
  for (const s of [ID, 's4242', 'xaibo-fixture', 'someone']) assert.equal(text.includes(s), false, s);
  for (const r of evaluateJQ(good())) assert.deepEqual(Object.keys(r).sort(), ['agent', 'criterion', 'reason', 'result']);
});

test('GC-2 e3: prompt evidence needs a recorded clean exit (missing, nonzero or signalled: invalid)', () => {
  for (const exit of [1, 137, -1]) {
    assert.equal(row(mod((c) => { c.p2!.exit = exit; }), 'Q-P2'), 'invalid:prompt-exit', String(exit));
    assert.equal(pass(mod((c) => { c.p2!.exit = exit; })), 'negative:Q-P2', String(exit));
    assert.equal(row(mod((c) => { c.p1!.exit = exit; }), 'Q-P1'), 'invalid:prompt-exit', String(exit));
  }
});
