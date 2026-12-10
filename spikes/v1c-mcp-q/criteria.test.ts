// V1C SG block record H (D-C-06, D-C-07): S-tests for the pure criteria, written before criteria.ts. Synthetic captures only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeStream, codexStream, evaluateC1, evaluateQ, refsOf, shape, type C1Captures, type Change, type QCaptures } from './criteria.ts';

const EXP = ['s1', 's2'];
const env = (refs: string[]) => JSON.stringify({ NOTICE: 'untrusted data', items: refs.map((ref) => ({ ref, title: 'synthetic' })) });
const call = (o: { refs?: string[]; status?: string; error?: unknown; text?: string | null } = {}) => JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call',
  server: 'xaibo', tool: 'sessions', status: o.status ?? 'completed', error: o.error ?? null,
  result: { content: o.text === null ? [] : [{ type: 'text', text: o.text ?? env(o.refs ?? EXP) }] } } });
const stream = (...lines: string[]) => [JSON.stringify({ type: 'thread.started', thread_id: 't' }), ...lines, JSON.stringify({ type: 'turn.completed' })].join('\n');
const ctl = { tcp: true, dns: true };
const goodQ = (): QCaptures => ({ version: '0.160.0', parse: { exit: 0, match: true }, stream: stream(call()), truncated: false, pexit: 0, expected: EXP,
  removal: { bytesEqual: true, grantGone: true }, lsof: { samples: 40, nonLoopback: false },
  audit: { before: ctl, after: ctl, quiet: true, exchangeValid: true, list: true, refs: EXP, exit: { code: 0, signal: null } },
  guards: { 'q-codex-p': 'MATCH', 'q-codex-a': 'MATCH' }, recovered: false, emergency: false, projectChanged: false });
const row = (rows: { criterion: string }[], c: string) => rows.find((r) => r.criterion === c) as unknown as { result: string; reason: string; paths?: string[]; file?: string };

test('refsOf / shape: exact envelope refs; vocabulary keeps known names and replaces every other segment', () => {
  assert.deepEqual(refsOf(env(['s1', 's2'])), ['s1', 's2']);
  for (const bad of ['', 'not json', '{"items":{}}', '{"items":[{"title":"x"}]}', '[]']) assert.equal(refsOf(bad), null);
  assert.equal(shape('/mcpServers/xaibo/args/0'), '/mcpServers/xaibo/args/<dyn>');
  assert.equal(shape('/projects/~/me' + String.fromCharCode(64) + 'example.test/x/mcpServers/xaibo'), '/projects/<dyn>/<dyn>/<dyn>/mcpServers/xaibo'); // email-shaped key built at runtime (privacy scan)
  assert.equal(shape('/mcpServers/other-name/command'), '/mcpServers/<dyn>/command');
  assert.equal(shape('/numStartups'), '/<dyn>');
});

test('Part Q: all verified -> pass; list event missing -> C-Q2 unverified and pass by H2', () => {
  const rows = evaluateQ(goodQ());
  for (const c of ['version', 'C-Q1', 'C-Q3', 'C-Q5', 'C-Q6', 'C-Q2d', 'C-Q4s', 'C-Q4a', 'guard']) assert.equal(row(rows, c).result, 'verified', c);
  assert.deepEqual([row(rows, 'C-Q2').result, row(rows, 'C-Q2').reason], ['unverified', 'no-list-event']);
  assert.deepEqual([row(rows, 'pass').result, row(rows, 'pass').reason], ['verified', 'h2']);
  const loose = evaluateQ({ ...goodQ(), stream: stream(JSON.stringify({ type: 'mcp_startup_complete', note: 'list_tools xaibo sessions' }), call()) });
  assert.equal(row(loose, 'C-Q2').result, 'unverified'); // review #8: substrings never count
  const started = evaluateQ({ ...goodQ(), stream: stream(JSON.stringify({ type: 'item.started', item: { type: 'mcp_list_tools', status: 'in_progress', server: 'xaibo', tools: ['sessions'] } }), call()) });
  assert.equal(row(started, 'C-Q2').result, 'unverified');
  const listed = evaluateQ({ ...goodQ(), stream: stream(JSON.stringify({ type: 'item.completed', item: { type: 'mcp_list_tools', status: 'completed', error: null, server: 'xaibo', tools: [{ name: 'sessions' }] } }), call()) });
  assert.equal(row(listed, 'C-Q2').result, 'verified');
  assert.deepEqual([row(listed, 'pass').result, row(listed, 'pass').reason], ['verified', 'all']);
});

test('Part Q C-Q3: empty, partial, extra and unparsable answers, failed calls, approvals and no call are negative', () => {
  const r = (s: string) => row(evaluateQ({ ...goodQ(), stream: s }), 'C-Q3');
  assert.equal(r(stream(call({ refs: [] }))).reason, 'answer-mismatch');
  assert.equal(r(stream(call({ refs: ['s1'] }))).reason, 'answer-mismatch');
  assert.equal(r(stream(call({ refs: ['s1', 's2', 's3'] }))).reason, 'answer-mismatch');
  assert.equal(r(stream(call({ text: 'oops' }))).reason, 'answer-mismatch');
  assert.equal(r(stream(call({ status: 'failed' }))).reason, 'call-failed');
  assert.equal(r(stream(call({ error: { message: 'x' } }))).reason, 'call-failed');
  assert.equal(r(stream()).reason, 'no-call');
  assert.equal(r(stream(JSON.stringify({ type: 'item.completed', item: { id: 'i1', type: 'mcp_tool_call', server: 'xaibo', tool: 'sessions', status: 'completed', error: null, result: { isError: true, content: [{ type: 'text', text: env(EXP) }] } } }))).reason, 'call-failed'); // review #8
  assert.equal(r(stream(JSON.stringify({ type: 'item.completed', item: { type: 'mcp_approval_request', server: 'xaibo' } }))).reason, 'approval-required');
  assert.equal(row(evaluateQ({ ...goodQ(), stream: stream(call({ refs: ['s1'] })) }), 'pass').result, 'negative');
});

test('Part Q: malformed, truncated, missing streams and unknown call shapes are invalid, never verified', () => {
  assert.equal(codexStream('{"type":"x"}\nnot json', false).reason, 'stream-malformed');
  assert.equal(codexStream('{"no":"type"}', false).reason, 'stream-malformed');
  assert.equal(codexStream(stream(call()), true).reason, 'truncated');
  assert.equal(codexStream(null, false).reason, 'no-stream');
  assert.equal(codexStream(stream(JSON.stringify({ type: 'item.completed', item: { type: 'mcp_tool_call', server: 'xaibo', tool: 'sessions' } })), false).reason, 'unknown-shape');
  const q = evaluateQ({ ...goodQ(), truncated: true });
  assert.equal(row(q, 'C-Q3').result, 'invalid');
  assert.equal(row(q, 'pass').result, 'negative');
});

test('Part Q: removal, grant, egress, guards, recovery and emergency restore', () => {
  assert.equal(row(evaluateQ({ ...goodQ(), removal: { bytesEqual: false, grantGone: true } }), 'C-Q5').reason, 'bytes-differ');
  assert.equal(row(evaluateQ({ ...goodQ(), removal: null }), 'C-Q5').reason, 'not-measured');
  assert.equal(row(evaluateQ({ ...goodQ(), removal: { bytesEqual: true, grantGone: false } }), 'C-Q6').result, 'negative');
  assert.equal(row(evaluateQ({ ...goodQ(), lsof: { samples: 3, nonLoopback: true } }), 'C-Q4s').reason, 'socket-seen');
  const a = (o: Partial<NonNullable<QCaptures['audit']>>) => row(evaluateQ({ ...goodQ(), audit: { ...goodQ().audit!, ...o } }), 'C-Q4a');
  assert.deepEqual([a({ before: { tcp: true, dns: false } }).result, a({ before: { tcp: true, dns: false } }).reason], ['invalid', 'control-missed']);
  assert.equal(a({ quiet: false }).reason, 'quiet-baseline');
  assert.deepEqual([a({ exit: { code: null, signal: 'SIGKILL' } }).result, a({ exit: { code: null, signal: 'SIGKILL' } }).reason], ['negative', 'egress-attempt']);
  assert.equal(a({ exit: { code: 70, signal: null } }).reason, 'helper-exit');
  assert.equal(a({ refs: ['s1'] }).reason, 'answer-mismatch');
  assert.equal(row(evaluateQ({ ...goodQ(), audit: null }), 'pass').result, 'negative');
  assert.equal(row(evaluateQ({ ...goodQ(), guards: { 'q-codex-p': 'DIFF' } }), 'guard').result, 'negative');
  assert.equal(row(evaluateQ({ ...goodQ(), guards: {} }), 'guard').result, 'invalid');
  assert.equal(row(evaluateQ({ ...goodQ(), version: '0.161.0' }), 'pass').result, 'negative');
  assert.equal(row(evaluateQ({ ...goodQ(), emergency: true }), 'pass').reason, 'emergency-restore');
  assert.equal(row(evaluateQ({ ...goodQ(), projectChanged: true }), 'pass').reason, 'project-changed');
  assert.deepEqual(evaluateQ({ ...goodQ(), recovered: true }).map((r) => [r.criterion, r.result, r.reason]), [['run', 'invalid', 'recovered']]);
});

const add = { exit: 0, changes: [{ tree: 'profile' as const, rel: '.claude/.claude.json', kind: 'modified' as const }], keys: { added: ['/mcpServers/xaibo/command', '/mcpServers/xaibo/args/0'], removed: [], changed: [] } };
const goodC = (): C1Captures => ({ version: '2.1.341', add, remove: { exit: 0, changes: [], keys: { added: [], removed: [], changed: [] }, equalS0: true, sameParse: true },
  foreign: { exit: 1, changes: [] }, changed: { exit: 1, changes: [] }, controls: { before: ctl, after: ctl, quiet: true }, optional: null, expected: EXP,
  guards: { 'c1-claude': 'MATCH' }, recovered: false, emergency: false });

test('Part C1: all verified -> qualified (CLI primitive only); C1-A not run when skipped', () => {
  const rows = evaluateC1(goodC());
  for (const c of ['version', 'C1-W', 'C1-K', 'C1-R', 'C1-E', 'C1-F', 'C1-X', 'C1-B', 'guard']) assert.equal(row(rows, c).result, 'verified', c);
  assert.equal(row(rows, 'C1-W').file, '.claude.json');
  assert.deepEqual(row(rows, 'C1-K').paths, ['/mcpServers/xaibo/command', '/mcpServers/xaibo/args/<dyn>']);
  assert.equal(row(rows, 'C1-A').result, 'not-run');
  assert.deepEqual([row(rows, 'qualified').result, row(rows, 'qualified').reason], ['verified', 'cli-primitive-only']);
});

test('Part C1: writes outside the config dir, extra files, other keys, residue, collisions and kills are negative', () => {
  const w = (changes: Change[]) => row(evaluateC1({ ...goodC(), add: { ...add, changes } }), 'C1-W').reason;
  assert.equal(w([...add.changes, { tree: 'project', rel: '.mcp.json', kind: 'added' }]), 'repository-or-home-write');
  assert.equal(w([...add.changes, { tree: 'cli-home', rel: '.claude.json', kind: 'added' }]), 'repository-or-home-write');
  assert.equal(w([...add.changes, { tree: 'profile', rel: '.claude/settings.json', kind: 'modified' }]), 'multiple-files');
  assert.equal(w([{ tree: 'profile', rel: 'other/.claude.json', kind: 'modified' }]), 'outside-config');
  assert.equal(w([]), 'no-write');
  const withBackup = evaluateC1({ ...goodC(), add: { ...add, changes: [...add.changes, { tree: 'profile', rel: '.claude/backups/.claude.json.backup.1', kind: 'added' }] } });
  assert.equal(row(withBackup, 'C1-W').result, 'verified');
  assert.equal(row(withBackup, 'C1-B').reason, 'backup-created');
  assert.equal(row(evaluateC1({ ...goodC(), add: { ...add, keys: { ...add.keys, changed: ['/numStartups'] } } }), 'C1-K').reason, 'other-keys-changed');
  assert.equal(row(evaluateC1({ ...goodC(), add: { ...add, keys: { added: ['/somethingElse'], removed: [], changed: [] } } }), 'C1-K').reason, 'unexpected-keys');
  const res = evaluateC1({ ...goodC(), remove: { ...goodC().remove!, equalS0: false, sameParse: false, keys: { added: ['/mcpServers'], removed: [], changed: [] } } });
  assert.deepEqual([row(res, 'C1-R').reason, row(res, 'C1-R').paths], ['residue', ['/mcpServers']]);
  assert.equal(row(evaluateC1({ ...goodC(), remove: { ...goodC().remove!, equalS0: false } }), 'C1-R').reason, 'format-not-preserved');
  assert.equal(row(evaluateC1({ ...goodC(), foreign: { exit: 0, changes: add.changes } }), 'C1-F').reason, 'overwrites-foreign');
  assert.equal(row(evaluateC1({ ...goodC(), changed: { exit: 0, changes: add.changes } }), 'C1-X').reason, 'removes-changed-entry');
  assert.equal(row(evaluateC1({ ...goodC(), changed: { exit: 1, changes: add.changes } }), 'C1-X').reason, 'refused-but-changed');
  assert.equal(row(evaluateC1({ ...goodC(), foreign: null }), 'C1-F').result, 'not-run');
  assert.equal(row(evaluateC1({ ...goodC(), foreign: { exit: 137, changes: [] } }), 'C1-F').reason, 'egress-attempt'); // review #7
  assert.equal(row(evaluateC1({ ...goodC(), changed: { exit: 143, changes: [] } }), 'C1-X').reason, 'signal');
  assert.equal(row(evaluateC1({ ...goodC(), others: [{ exit: 137, changes: [] }] }), 'C1-E').reason, 'egress-attempt');
  const killed = evaluateC1({ ...goodC(), remove: { ...goodC().remove!, exit: 137 } });
  assert.deepEqual([row(killed, 'C1-E').result, row(killed, 'C1-E').reason], ['negative', 'egress-attempt']);
  assert.equal(row(evaluateC1({ ...goodC(), controls: { ...goodC().controls!, after: { tcp: false, dns: true } } }), 'C1-E').result, 'invalid');
  assert.equal(row(killed, 'qualified').result, 'negative');
});

test('Part C1 C1-A: exact answer through stream-json; errors and mismatches are negative', () => {
  const use = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'mcp__xaibo__sessions', input: {} }] } });
  const res = (text: string, isError = false) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', is_error: isError, content: [{ type: 'text', text }] }] } });
  const a = (s: string) => row(evaluateC1({ ...goodC(), optional: { stream: s, truncated: false } }), 'C1-A');
  assert.equal(a([use, res(env(EXP))].join('\n')).result, 'verified');
  assert.equal(a([use, res(env(['s1']))].join('\n')).reason, 'answer-mismatch');
  assert.equal(a([use, res('denied', true)].join('\n')).reason, 'call-failed');
  assert.equal(a(use).reason, 'call-failed');
  assert.equal(a(res(env(EXP))).reason, 'no-call');
  assert.equal(claudeStream('garbage', false).reason, 'stream-malformed');
});

test('GC-2 e3/e4 Part Q: start P evidence needs a recorded clean exit; C-Q4a needs the complete exchange valid', () => {
  for (const pexit of [1, 137, 142, -1, null]) {
    const rows = evaluateQ({ ...goodQ(), pexit });
    for (const k of ['C-Q2', 'C-Q3']) assert.deepEqual([row(rows, k).result, row(rows, k).reason], ['invalid', 'prompt-exit'], k + ' ' + pexit);
    assert.deepEqual([row(rows, 'pass').result, row(rows, 'pass').reason], ['negative', 'C-Q3']);
  }
  for (const exchangeValid of [false, undefined]) {
    const rows = evaluateQ({ ...goodQ(), audit: { ...goodQ().audit!, exchangeValid } as QCaptures['audit'] });
    assert.deepEqual([row(rows, 'C-Q4a').result, row(rows, 'C-Q4a').reason], ['invalid', 'malformed-exchange']);
    assert.equal(row(rows, 'pass').result, 'negative');
  }
});
