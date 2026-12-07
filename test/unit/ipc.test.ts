// XAIBO-PROD-104 (P1-T06): versioned IPC messages with hand-written validation; invalid messages dropped and counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { accept, applyRefusal, CATEGORY_IDS, COMPARE_METRICS, healthText, METRICS_PAGE, parseHealth, parseMetricsReply, parseMetricsRequest, parsePortMessage, parsePortRequest, parseServiceCommand, parseServiceEvent, READ_ONLY_BANNER, SERVICE_METRICS, validateSample as validateSampleIpc } from '../../src/shared/ipc.ts';
import { validateSample as validateSampleMetrics } from '../../src/shared/metrics.ts';

test('service commands: known types pass, extra fields are stripped', () => {
  for (const type of ['quit', 'wake', 'port', 'reloadPrices'] as const) assert.deepEqual(parseServiceCommand({ v: 1, type, extra: 'x' }), { v: 1, type });
});

test('unknown versions, unknown types and non-objects are rejected', () => {
  for (const bad of [{ v: 2, type: 'quit' }, { type: 'quit' }, { v: 1, type: 'shutdown' }, { v: 1 }, null, undefined, 'quit', 1, [], [{ v: 1, type: 'quit' }]]) {
    assert.equal(parseServiceCommand(bad), null, JSON.stringify(bad));
  }
});

test('ready: readOnly is null or a known reason', () => {
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'ready', readOnly: null }), { v: 1, type: 'ready', readOnly: null });
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'ready', readOnly: 'migration-failed' }), { v: 1, type: 'ready', readOnly: 'migration-failed' });
  assert.equal(parseServiceEvent({ v: 1, type: 'ready', readOnly: 'other' }), null);
  assert.equal(parseServiceEvent({ v: 1, type: 'ready' }), null);
  assert.equal(parseServiceEvent({ v: 1, type: 'quit' }), null);
});

test('notify (P3-T11): agent name, label or null, wait state only; extra fields are stripped', () => {
  const ok = { v: 1, type: 'notify', agent: 'Claude Code', label: null, state: 'waiting-for-permission' } as const;
  assert.deepEqual(parseServiceEvent({ ...ok, cwd: '/tmp/x', prompt: 'p' }), ok);
  assert.deepEqual(parseServiceEvent({ ...ok, label: 'Alpha', state: 'needs-input' }), { ...ok, label: 'Alpha', state: 'needs-input' });
  for (const bad of [{ state: 'error' }, { state: 'idle' }, { agent: '' }, { agent: 'x'.repeat(65) }, { agent: 1 }, { label: 'x'.repeat(129) }, { label: undefined }]) {
    assert.equal(parseServiceEvent({ ...ok, ...bad }), null, JSON.stringify(bad));
  }
});

test('health: state, attempt and readOnly are checked; text is plain', () => {
  const h = { v: 1, type: 'health', state: 'restarting', attempt: 2, readOnly: null } as const;
  assert.deepEqual(parseHealth(h), h);
  assert.equal(parseHealth({ ...h, state: 'dead' }), null);
  assert.equal(parseHealth({ ...h, attempt: -1 }), null);
  assert.equal(parseHealth({ ...h, attempt: 1.5 }), null);
  assert.equal(parseHealth({ ...h, readOnly: 'x' }), null);
  assert.equal(healthText({ ...h, state: 'starting', attempt: 0 }), 'Starting');
  assert.equal(healthText({ ...h, state: 'running', attempt: 0 }), 'Running');
  assert.equal(healthText(h), 'Restarting (attempt 2)');
  assert.equal(healthText({ ...h, state: 'stopped', attempt: 0 }), 'Stopped');
  assert.equal(READ_ONLY_BANNER['migration-failed'], 'Database migration failed: read-only');
  assert.equal(READ_ONLY_BANNER['newer-schema'], 'Database is from a newer Xaibo version: read-only');
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'ready', readOnly: 'newer-schema' }), { v: 1, type: 'ready', readOnly: 'newer-schema' });
});

test('accept() hands valid messages on and counts the dropped ones', () => {
  const got: unknown[] = [];
  const onMessage = accept(parseServiceCommand, (m) => got.push(m));
  onMessage({ v: 1, type: 'wake' });
  onMessage({ v: 9, type: 'wake' });
  onMessage('junk');
  assert.deepEqual(got, [{ v: 1, type: 'wake' }]);
  assert.equal(onMessage.dropped, 2);
});

// P1-T12 (XAIBO-PROD-110): renderer <-> service port messages and the setPath command.
const row = { id: 7, agent: 'claude', entrypoint: 'cli', origin: 'CLI', interactive: true, model: 'Model unavailable', cwd: '/tmp/xaibo-fixture/a', title: null, lastActivity: 5, drift: false, compressed: false, quarantined: 0,
  live: null, contextPct: null, costUsd: null, costCoverage: 'unavailable', tokens: null, tokensComplete: true };

// P3-T10 (XAIBO-PROD-310): live status, context and cost on rows; coverage banners; delta ids for the perf trace.
const live = { lifecycle: 'busy', confidence: 'confirmed', health: 'connected', reason: 'Finishing…', outcome: null, findings: ['R2', 'R5'], since: null };
test('rows: live status, context and cost are validated field by field', () => {
  const full = { ...row, live, contextPct: 42.5, costUsd: 0.12, costCoverage: 'partial' };
  assert.deepEqual(parsePortMessage({ v: 1, type: 'sessions', rows: [full] }), { v: 1, type: 'sessions', rows: [full] });
  assert.deepEqual(parsePortMessage({ v: 1, type: 'sessions', rows: [{ ...full, live: { ...live, extra: '<b>' } }] }), { v: 1, type: 'sessions', rows: [full] });
  for (const bad of [{ live: { ...live, lifecycle: 'asleep' } }, { live: { ...live, confidence: 'sure' } }, { live: { ...live, health: 'fine' } },
    { live: { ...live, reason: 'Doing things' } }, { live: { ...live, outcome: 'exploded' } }, { live: { ...live, findings: ['R9'] } },
    { live: { ...live, findings: ['R1', 'R1'] } }, { live: { ...live, findings: 'R1' } }, { live: 'busy' }, { live: undefined },
    { contextPct: -1 }, { contextPct: 101 }, { contextPct: Number.NaN }, { contextPct: '5' }, { costUsd: -0.01 }, { costUsd: Number.POSITIVE_INFINITY },
    { costCoverage: 'some' }, { costCoverage: undefined }]) {
    assert.equal(parsePortMessage({ v: 1, type: 'sessions', rows: [{ ...full, ...bad }] }), null, JSON.stringify(bad));
  }
});

test('sessions deltas may carry a positive integer delta id (perf trace); anything else drops the message', () => {
  assert.deepEqual(parsePortMessage({ v: 1, type: 'sessions', rows: [row], delta: 9 }), { v: 1, type: 'sessions', rows: [row], delta: 9 });
  assert.deepEqual(parsePortMessage({ v: 1, type: 'sessions', rows: [row] }), { v: 1, type: 'sessions', rows: [row] });
  for (const delta of [0, -1, 1.5, '9', null]) assert.equal(parsePortMessage({ v: 1, type: 'sessions', rows: [row], delta }), null, String(delta));
});

test('coverage banners: each kind validated; one bad banner drops the message', () => {
  const banners = [
    { kind: 'hook-gap', reason: 'spool-overflow', agent: 'claude', count: 3, from: 10, to: 20 },
    { kind: 'hook-gap', reason: 'spool-saturated', agent: null, count: null, from: 10, to: null },
    { kind: 'disk-full' },
    { kind: 'hooks-blocked', agent: 'claude', state: 'blocked' },
    { kind: 'hooks-blocked', agent: 'claude', state: 'unknown' },
    { kind: 'awaiting-trust', agent: 'codex', steps: ['Open Codex', 'Approve the Xaibo hooks'] },
  ];
  assert.deepEqual(parsePortMessage({ v: 1, type: 'coverage', banners }), { v: 1, type: 'coverage', banners });
  assert.deepEqual(parsePortMessage({ v: 1, type: 'coverage', banners: [{ kind: 'disk-full', extra: 1 }] }), { v: 1, type: 'coverage', banners: [{ kind: 'disk-full' }] });
  for (const bad of [{ kind: 'meltdown' }, { ...banners[0], reason: 'gone' }, { ...banners[0], count: -1 }, { ...banners[0], agent: 'Bad Agent' },
    { ...banners[0], from: 'x' }, { ...banners[3], state: 'fine' }, { ...banners[5], steps: 'do it' }, { ...banners[5], steps: [5] },
    { ...banners[5], steps: Array(17).fill('x') }, { ...banners[5], agent: undefined }, null]) {
    assert.equal(parsePortMessage({ v: 1, type: 'coverage', banners: [banners[2], bad] }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage({ v: 1, type: 'coverage', banners: Array(65).fill({ kind: 'disk-full' }) }), null, 'bounded');
});

test('setPath command: agent id and an absolute path only', () => {
  assert.deepEqual(parseServiceCommand({ v: 1, type: 'setPath', agent: 'claude', path: '/tmp/x/claude', extra: 1 }), { v: 1, type: 'setPath', agent: 'claude', path: '/tmp/x/claude' });
  for (const bad of [{ agent: 'Claude!', path: '/tmp/x' }, { agent: 'claude', path: 'relative' }, { agent: 'claude' }, { path: '/tmp/x' }, { agent: 'claude', path: '/tmp/\0x' }]) {
    assert.equal(parseServiceCommand({ v: 1, type: 'setPath', ...bad }), null, JSON.stringify(bad));
  }
});

test('listSessions request: id, cursor and limit are checked', () => {
  const req = { v: 1, type: 'listSessions', id: 3, cursor: { lastActivity: null, id: 9 }, limit: 50 };
  assert.deepEqual(parsePortRequest({ ...req, extra: true }), req);
  assert.deepEqual(parsePortRequest({ ...req, cursor: null }), { ...req, cursor: null });
  for (const bad of [{ id: -1 }, { id: 1.5 }, { limit: 0 }, { limit: '50' }, { cursor: { id: 9 } }, { cursor: { lastActivity: 'x', id: 9 } }, { cursor: { lastActivity: 1, id: -2 } }, { type: 'deleteAll' }]) {
    assert.equal(parsePortRequest({ ...req, ...bad }), null, JSON.stringify(bad));
  }
});

test('port messages: page, sessions and agents validated field by field; one bad row drops the message', () => {
  const page = { v: 1, type: 'page', id: 3, rows: [row], next: { lastActivity: 5, id: 7 } };
  assert.deepEqual(parsePortMessage(page), page);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'sessions', rows: [{ ...row, junk: '<b>' }] }), { v: 1, type: 'sessions', rows: [row] });
  const agents = { v: 1, type: 'agents', agents: [{ agent: 'claude', name: 'Claude Code', state: 'detected', version: '2.1.319' }] };
  assert.deepEqual(parsePortMessage(agents), agents);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'agents', agents: null }), { v: 1, type: 'agents', agents: null });
  for (const bad of [{ ...row, id: '7' }, { ...row, cwd: 5 }, { ...row, drift: 'no' }, { ...row, quarantined: -1 }, { ...row, lastActivity: Number.NaN }, { ...row, agent: 'x'.repeat(65) },
    { ...row, origin: 5 }, { ...row, origin: 'x'.repeat(65) }, { ...row, origin: undefined }, { ...row, interactive: 'yes' }, { ...row, interactive: undefined }, { ...row, model: null }, { ...row, model: 5 }]) {
    assert.equal(parsePortMessage({ ...page, rows: [row, bad] }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage({ ...page, rows: 'all' }), null);
  assert.equal(parsePortMessage({ v: 1, type: 'agents', agents: [{ agent: 'claude', name: 'C', state: 'maybe', version: null }] }), null);
});

// XAIBO-PROD-404 (P4-T04a): state onset, session tokens and the live-set request/reply.
test('rows: since is a finite time or null; tokens a non-negative safe integer or null; tokensComplete a boolean', () => {
  const full = { ...row, live: { ...live, lifecycle: 'needs-input', since: 1234 }, tokens: 5000, tokensComplete: false };
  assert.deepEqual(parsePortMessage({ v: 1, type: 'sessions', rows: [full] }), { v: 1, type: 'sessions', rows: [full] });
  for (const bad of [{ live: { ...live, since: 'x' } }, { live: { ...live, since: Number.NaN } }, { live: { ...live, since: undefined } },
    { tokens: -1 }, { tokens: 1.5 }, { tokens: '5' }, { tokens: undefined }, { tokensComplete: 'yes' }, { tokensComplete: undefined }]) {
    assert.equal(parsePortMessage({ v: 1, type: 'sessions', rows: [{ ...full, ...bad }] }), null, JSON.stringify(bad));
  }
});

test('liveSet: request carries an id only; reply rows are validated and more is a boolean', () => {
  assert.deepEqual(parsePortRequest({ v: 1, type: 'liveSet', id: 4, extra: 1 }), { v: 1, type: 'liveSet', id: 4 });
  for (const id of [-1, 1.5, '4', undefined]) assert.equal(parsePortRequest({ v: 1, type: 'liveSet', id }), null, String(id));
  const reply = { v: 1, type: 'liveSet', id: 4, rows: [row], more: false };
  assert.deepEqual(parsePortMessage(reply), reply);
  for (const bad of [{ more: 'no' }, { more: undefined }, { id: -1 }, { rows: [{ ...row, id: 'x' }] }, { rows: 'all' }]) {
    assert.equal(parsePortMessage({ ...reply, ...bad }), null, JSON.stringify(bad));
  }
});

// XAIBO-PROD-405 (P4-T04b1): usage scopes and observed-history pages.
const scope = { scope: 4, agent: 'codex', profile: 'Default profile', verified: true, stream: 'codex:primary', windowMinutes: 300, usedPercent: 101.5,
  resetsAt: 9, plan: 'pro', credits: { hasCredits: true, unlimited: null, balance: '12.50' }, asOf: 5, firstObservedAt: 5, measuredAt: 5, unavailable: null,
  profileId: 'c1', generation: 1, boundary: { method: 'api-key', at: 3, reason: 'method' } }; // XAIBO-PROD-582
const blank = { scope: null, agent: 'agy', profile: 'Default profile', verified: null, stream: null, windowMinutes: null, usedPercent: null, resetsAt: null,
  plan: null, credits: null, asOf: null, firstObservedAt: null, measuredAt: null, unavailable: 'passive', profileId: 'a1', generation: null, boundary: null };
const VIEW = { profileId: '00000000-0000-4000-8000-0000000c8201', revision: 0, method: 'unknown', source: null, at: null, declaration: null, evidence: null, conflict: false,
  usingDeclaration: false, outputStatus: 'unavailable', generation: 0, boundary: null };
const CONS = { generation: 1, scope: 4, tokens: 175, estimatedUsd: 0.75, coverage: 'partial', from: 3, to: 5, limited: false }; // XAIBO-PROD-583
const profile = { profileId: VIEW.profileId, agent: 'claude', label: 'Default profile', signIn: VIEW, consumption: [CONS], consumptionLimited: false };
test('usage: request id only; reply scopes validated field by field and bounded', () => {
  assert.deepEqual(parsePortRequest({ v: 1, type: 'usage', id: 2, x: 1 }), { v: 1, type: 'usage', id: 2 });
  assert.equal(parsePortRequest({ v: 1, type: 'usage', id: -2 }), null);
  const reply = { v: 1, type: 'usage', id: 2, scopes: [scope, blank, { ...blank, agent: 'claude', unavailable: 'no-observation' }], profiles: [profile, { ...profile, profileId: 'r1', agent: 'acme', signIn: null }] };
  assert.deepEqual(parsePortMessage(reply), reply);
  assert.deepEqual(parsePortMessage({ ...reply, scopes: [{ ...scope, extra: '<b>', credits: { ...scope.credits, junk: 1 } }] }), { ...reply, scopes: [scope] });
  // XAIBO-PROD-582: identity and sign-in fields, bounded; a profile's sign-in view as strict as the signIn reply's
  for (const bad of [{ profileId: '' }, { profileId: '../x' }, { profileId: 5 }, { generation: -1 }, { generation: 257 }, { generation: 1.5 }, { boundary: { method: 'guess', at: 3, reason: 'method' } },
    { boundary: { method: 'api-key', at: 'x', reason: 'method' } }, { boundary: { method: 'api-key', at: 3, reason: 'other' } }, { boundary: { method: 'api-key', at: 3, reason: 'method', path: '/x' } }]) {
    assert.equal(parsePortMessage({ ...reply, scopes: [{ ...scope, ...bad }] }), null, JSON.stringify(bad));
  }
  for (const bad of [{ profileId: '' }, { agent: 'Bad Agent' }, { label: 5 }, { label: 'x'.repeat(4098) }, { signIn: { ...VIEW, method: 'guess' } }, { signIn: { ...VIEW, profileId: '00000000-0000-4000-8000-0000000c82ff' } }, { extra: 1 }]) {
    assert.equal(parsePortMessage({ ...reply, profiles: [{ ...profile, ...bad }] }), null, JSON.stringify(bad));
  }
  for (const bad of [{ generation: -1 }, { generation: 257 }, { scope: -2 }, { tokens: -1 }, { tokens: 1.5 }, { estimatedUsd: -0.1 }, { estimatedUsd: Number.NaN }, { coverage: 'complete' },
    { from: 'x' }, { to: null, from: 7 }, { limited: 1 }, { epoch: 'epoch-a' }]) {
    assert.equal(parsePortMessage({ ...reply, profiles: [{ ...profile, consumption: [{ ...CONS, ...bad }] }] }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage({ ...reply, profiles: [{ ...profile, consumption: Array(65).fill(CONS) }] }), null, 'consumption bounded');
  assert.equal(parsePortMessage({ ...reply, profiles: [{ ...profile, consumptionLimited: 'yes' }] }), null, 'review M3: a boolean');
  assert.equal(parsePortMessage({ ...reply, profiles: undefined }), null, 'profiles required');
  assert.equal(parsePortMessage({ ...reply, profiles: Array(257).fill(profile) }), null, 'profiles bounded');
  for (const bad of [{ scope: -1 }, { agent: 'Bad Agent' }, { profile: 5 }, { profile: 'x'.repeat(4098) }, { verified: 'yes' }, { stream: 'x'.repeat(81) },
    { windowMinutes: 0.5 }, { usedPercent: -1 }, { usedPercent: Number.NaN }, { resetsAt: 'x' }, { plan: 'x'.repeat(33) }, { credits: 'lots' },
    { credits: { hasCredits: 'y', unlimited: null, balance: null } }, { credits: { hasCredits: null, unlimited: null, balance: 'x'.repeat(33) } },
    { asOf: Number.NaN }, { firstObservedAt: 'x' }, { measuredAt: undefined }, { unavailable: 'later' }, { unavailable: undefined }]) {
    assert.equal(parsePortMessage({ ...reply, scopes: [bad && { ...scope, ...bad }] }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage({ ...reply, scopes: Array(257).fill(blank) }), null, 'bounded');
});

test('usageHistory: request fields checked; reply records and cursor validated', () => {
  const req = { v: 1, type: 'usageHistory', id: 6, scope: 4, stream: 'five_hour', from: 10, to: 20, cursor: { measuredAt: 12, id: 3 }, limit: 50 };
  assert.deepEqual(parsePortRequest({ ...req, extra: 1 }), req);
  assert.deepEqual(parsePortRequest({ ...req, cursor: null }), { ...req, cursor: null });
  for (const bad of [{ id: -1 }, { scope: -4 }, { scope: 1.5 }, { stream: '' }, { stream: 'x'.repeat(81) }, { from: 'x' }, { to: Number.NaN }, { from: 30 },
    { cursor: { measuredAt: 'x', id: 3 } }, { cursor: { measuredAt: 12 } }, { limit: 0 }, { limit: 2.5 }]) {
    assert.equal(parsePortRequest({ ...req, ...bad }), null, JSON.stringify(bad));
  }
  const rec = { id: 3, kind: 'transition', measuredAt: 12, usedPercent: 40, windowMinutes: 300, resetsAt: null, sourceTimeKnown: false };
  const reply = { v: 1, type: 'usageHistory', id: 6, records: [rec], next: { measuredAt: 12, id: 3 } };
  assert.deepEqual(parsePortMessage(reply), reply);
  assert.deepEqual(parsePortMessage({ ...reply, next: null }), { ...reply, next: null });
  for (const bad of [{ id: 'x' }, { kind: 'guess' }, { measuredAt: null }, { usedPercent: -1 }, { windowMinutes: -5 }, { resetsAt: 'x' }, { sourceTimeKnown: 1 }]) {
    assert.equal(parsePortMessage({ ...reply, records: [{ ...rec, ...bad }] }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage({ ...reply, records: Array(101).fill(rec) }), null, 'bounded');
});

test('review: utilization above 10,000 % (the service bound) drops the message', () => {
  assert.equal(parsePortMessage({ v: 1, type: 'usage', id: 2, scopes: [{ ...scope, usedPercent: 10_001 }] }), null);
  assert.equal(parsePortMessage({ v: 1, type: 'usageHistory', id: 6, records: [{ id: 3, kind: 'sample', measuredAt: 12, usedPercent: 10_001, windowMinutes: 300, resetsAt: null, sourceTimeKnown: false }], next: null }), null);
});

// XAIBO-PROD-410 (P4-T05b1): single-session requests and replies; every field bounded, untrusted text stays a string.
test('session, transcript and slice requests: fields checked', () => {
  assert.deepEqual(parsePortRequest({ v: 1, type: 'session', id: 3, session: 9 }), { v: 1, type: 'session', id: 3, session: 9 });
  for (const at of ['first', 'latest', { after: { seq: 4, id: 2 } }, { before: { seq: -1, id: 2 } }]) {
    const req = { v: 1, type: 'transcript', id: 3, session: 9, at, limit: 50 };
    assert.deepEqual(parsePortRequest(req), req, JSON.stringify(at));
  }
  const slice = { v: 1, type: 'slice', id: 3, session: 9, event: 12, part: 'reasoning', offset: 0 };
  assert.deepEqual(parsePortRequest(slice), slice);
  assert.deepEqual(parsePortRequest({ ...slice, call: 'toolu_1' }), { ...slice, call: 'toolu_1' }); // XAIBO-PROD-446
  for (const bad of [
    { v: 1, type: 'session', id: 3, session: 0 }, { v: 1, type: 'session', id: 3 },
    { v: 1, type: 'transcript', id: 3, session: 9, at: 'middle', limit: 50 },
    { v: 1, type: 'transcript', id: 3, session: 9, at: { after: { seq: 1.5, id: 2 } }, limit: 50 },
    { v: 1, type: 'transcript', id: 3, session: 9, at: { after: { seq: 1, id: 2 }, before: { seq: 1, id: 2 } }, limit: 50 },
    { v: 1, type: 'transcript', id: 3, session: 9, at: 'first', limit: 0 },
    { ...slice, part: 'raw' }, { ...slice, offset: -1 }, { ...slice, offset: 1.5 }, { ...slice, event: 0 },
    { ...slice, call: '' }, { ...slice, call: 'c'.repeat(257) }, { ...slice, call: 7 }, { ...slice, call: null },
  ]) assert.equal(parsePortRequest(bad), null, JSON.stringify(bad));
});

test('session, transcript and slice replies: bounds and fixed codes validated', () => {
  const detail = { row, coverage: ['compressed', 'hook-gap'], context: null };
  assert.deepEqual(parsePortMessage({ v: 1, type: 'session', id: 3, detail }), { v: 1, type: 'session', id: 3, detail });
  assert.deepEqual(parsePortMessage({ v: 1, type: 'session', id: 3, detail: null }), { v: 1, type: 'session', id: 3, detail: null });
  assert.equal(parsePortMessage({ v: 1, type: 'session', id: 3, detail: { row, coverage: ['made-up'], context: null } }), null);
  assert.equal(parsePortMessage({ v: 1, type: 'session', id: 3, detail: { row, coverage: [] } }), null); // context is required
  // XAIBO-PROD-414 (P4-T06a): the newest context generation's latest reading, validated field by field.
  const context = { generation: 2, used: 40000, window: 200000, basis: 'reported', source: 'statusline', asOf: null, observedAt: 9 };
  const withCtx = { ...detail, context };
  assert.deepEqual(parsePortMessage({ v: 1, type: 'session', id: 3, detail: withCtx }), { v: 1, type: 'session', id: 3, detail: withCtx });
  const nulls = { ...context, used: null, window: null, basis: 'unavailable', source: 'compaction' };
  assert.deepEqual(parsePortMessage({ v: 1, type: 'session', id: 3, detail: { ...detail, context: nulls } })?.type, 'session');
  for (const bad of [
    { ...context, generation: -1 }, { ...context, generation: 1.5 }, { ...context, used: -1 }, { ...context, used: 1.5 },
    { ...context, window: -5 }, { ...context, basis: 'guessed' }, { ...context, source: 'model-list' }, { ...context, asOf: 'now' },
    { ...context, observedAt: null }, { ...context, extra: 1 }, 'context',
    { ...context, basis: 'unavailable' }, { ...context, window: null }, // review M1: window and basis must agree
  ]) assert.equal(parsePortMessage({ v: 1, type: 'session', id: 3, detail: { ...detail, context: bad } }), null, JSON.stringify(bad));
  const item = { event: 12, seq: 4, ts: null, kind: 'response', preview: 'Done', length: 4, reasoning: true, callId: null };
  const page = { v: 1, type: 'transcript', id: 3, items: [item, { ...item, event: 13, kind: 'tool-call', preview: null, reasoning: false, callId: 'toolu_1' }], prev: null, next: { seq: 5, id: 13 } };
  assert.deepEqual(parsePortMessage(page), page);
  for (const bad of [
    { ...page, items: Array.from({ length: 101 }, () => item) },
    { ...page, items: [{ ...item, kind: 'html' }] },
    { ...page, items: [{ ...item, preview: 'x'.repeat(4097) }] },
    { ...page, items: [{ ...item, length: -1 }] },
    { ...page, next: { seq: 5 } },
  ]) assert.equal(parsePortMessage(bad), null);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'slice', id: 3, text: 'abc', next: 3 }), { v: 1, type: 'slice', id: 3, text: 'abc', next: 3 });
  assert.equal(parsePortMessage({ v: 1, type: 'slice', id: 3, text: 'x'.repeat(16 * 1024 + 1), next: null }), null);
  assert.equal(parsePortMessage({ v: 1, type: 'slice', id: 3, text: 'abc', next: -2 }), null);
});

// XAIBO-PROD-411 (P4-T05b2): tool, subagent, file and model-marker pages; fixed enums and bounds.
test('tools, subagents, files and markers requests: fields checked', () => {
  for (const type of ['tools', 'subagents', 'files']) {
    for (const cursor of [null, 7]) {
      const req = { v: 1, type, id: 3, session: 9, cursor, limit: 50 };
      assert.deepEqual(parsePortRequest(req), req);
    }
    for (const bad of [{ cursor: 0 }, { cursor: 1.5 }, { cursor: '7' }, { limit: 0 }, { session: 0 }]) {
      assert.equal(parsePortRequest({ v: 1, type, id: 3, session: 9, cursor: null, limit: 50, ...bad }), null, `${type} ${JSON.stringify(bad)}`);
    }
  }
  const mk = { v: 1, type: 'markers', id: 3, session: 9, cursor: { ts: 5, id: 2 }, limit: 50 };
  assert.deepEqual(parsePortRequest(mk), mk);
  assert.deepEqual(parsePortRequest({ ...mk, cursor: null }), { ...mk, cursor: null });
  for (const cursor of [{ ts: 5 }, { ts: 1.5, id: 2 }, { ts: 5, id: 0 }, 7]) assert.equal(parsePortRequest({ ...mk, cursor }), null, JSON.stringify(cursor));
});

test('tools, subagents, files and markers replies: bounds and fixed codes validated', () => {
  const tool = { call: 4, callId: 'toolu_1', tool: 'Read', sources: ['transcript', 'hook'], argsEvent: 12, resultEvent: null, ts: 100, durationMs: 10, approval: 'approved', error: false };
  const tools = { v: 1, type: 'tools', id: 3, calls: [tool, { ...tool, call: 5, callId: null, tool: null, sources: [], argsEvent: null, ts: null, durationMs: null, approval: null, error: null }], next: 5 };
  assert.deepEqual(parsePortMessage(tools), tools);
  for (const bad of [{ approval: 'maybe' }, { durationMs: -1 }, { sources: ['x'.repeat(33)] }, { sources: Array(9).fill('hook') }, { callId: '' }, { error: 'no' }, { argsEvent: 0 }]) {
    assert.equal(parsePortMessage({ ...tools, calls: [{ ...tool, ...bad }] }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage({ ...tools, calls: Array(101).fill(tool) }), null);
  assert.equal(parsePortMessage({ ...tools, next: 0 }), null);

  const sub = { id: 10, nativeId: 'agent-a', agentType: 'general-purpose', model: 'model-late', start: 1, end: 2, records: 3, lifecycle: 'ended' };
  const subs = { v: 1, type: 'subagents', id: 3, subagents: [sub, { ...sub, id: 11, agentType: null, start: null, end: null, records: 0, lifecycle: null }], next: null };
  assert.deepEqual(parsePortMessage(subs), subs);
  for (const bad of [{ lifecycle: 'zombie' }, { records: -1 }, { nativeId: '' }, { model: 'x'.repeat(4098) }]) {
    assert.equal(parsePortMessage({ ...subs, subagents: [{ ...sub, ...bad }] }), null, JSON.stringify(bad));
  }

  const touch = { path: '/w/a.ts', kind: 'write_confirmed', callId: 'toolu_1', call: 4 };
  const files = { v: 1, type: 'files', id: 3, touches: [touch, { ...touch, callId: null }], next: 4 };
  assert.deepEqual(parsePortMessage(files), files);
  for (const bad of [{ kind: 'deleted' }, { path: '' }, { path: 'x'.repeat(4097) }, { call: 0 }]) {
    assert.equal(parsePortMessage({ ...files, touches: [{ ...touch, ...bad }] }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage({ ...files, touches: Array(201).fill(touch) }), null);

  const marker = { turn: 3, ts: 100, model: 'model-b · low' };
  const markers = { v: 1, type: 'markers', id: 3, markers: [marker], next: { ts: 100, id: 3 } };
  assert.deepEqual(parsePortMessage(markers), markers);
  for (const bad of [{ ...markers, markers: [{ ...marker, ts: null }] }, { ...markers, markers: [{ ...marker, model: '' }] }, { ...markers, next: { ts: 100 } }]) {
    assert.equal(parsePortMessage(bad), null, JSON.stringify(bad));
  }
});

// XAIBO-PROD-417 (P4-T07a; PRD FR-48, US-18; design §6.3.2): the session cost breakdown request and reply.
test('cost request and reply: bounded groups, fixed names, finite non-negative amounts, rates and counts', () => {
  assert.deepEqual(parsePortRequest({ v: 1, type: 'cost', id: 3, session: 9 }), { v: 1, type: 'cost', id: 3, session: 9 });
  for (const bad of [{ v: 1, type: 'cost', id: 3, session: 0 }, { v: 1, type: 'cost', id: 3 }]) assert.equal(parsePortRequest(bad), null);
  const comp = { name: 'uncached_input', tokens: 10, missing: 0, unpriced: 0, rate: 4, rateVaries: false, usd: 0.00004 };
  const group = { model: 'Claude Opus 5.5', revision: 2, basis: 'token_table', requests: 2, priced: 2, from: 1, to: 2,
    components: [comp, { ...comp, name: 'cache_write_1h', tokens: null, missing: 2, unpriced: 1, rate: null, rateVaries: true, usd: null }] };
  const rev = { id: 2, label: 'bundled-1', pricesAsOf: '2026-11-01', source: 'bundled', references: ['anthropic: https://example.com/p (retrieved 2026-11-01)'] };
  const cost = { amountUsd: 0, basis: 'agent_reported', coverage: 'full', reportedUsd: 0, requests: 2, priced: 2, gaps: ['cache_write'],
    reasons: ['unpriced-model'], groups: [group], more: false, revisions: [rev] };
  const msg = { v: 1, type: 'cost', id: 3, cost };
  assert.deepEqual(parsePortMessage(msg), msg);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'cost', id: 3, cost: null }), { v: 1, type: 'cost', id: 3, cost: null });
  for (const bad of [
    { ...cost, amountUsd: -1 }, { ...cost, amountUsd: Infinity }, { ...cost, basis: 'guess' }, { ...cost, coverage: 'most' },
    { ...cost, reportedUsd: NaN }, { ...cost, requests: -1 }, { ...cost, gaps: ['<b>'] }, { ...cost, reasons: Array(17).fill('x') },
    { ...cost, groups: Array(33).fill(group) }, { ...cost, more: 'no' }, { ...cost, revisions: [{ ...rev, source: 'web' }] },
    { ...cost, revisions: [{ ...rev, references: Array(9).fill('r') }] }, { ...cost, groups: [{ ...group, basis: 'agent_reported' }] },
    { ...cost, groups: [{ ...group, components: [{ ...comp, name: 'reasoning' }] }] }, { ...cost, groups: [{ ...group, components: [{ ...comp, rate: -4 }] }] },
    { ...cost, groups: [{ ...group, components: [{ ...comp, tokens: 1.5 }] }] }, { ...cost, groups: [{ ...group, revision: 0 }] },
    { ...cost, extra: 1 },
    { ...cost, groups: [{ ...group, components: [comp, comp] }] }, { ...cost, groups: [{ ...group, priced: 3 }] }, // review L7
    { ...cost, groups: [{ ...group, components: [{ ...comp, unpriced: -1 }] }] }, { ...cost, priced: 3 },
  ]) assert.equal(parsePortMessage({ v: 1, type: 'cost', id: 3, cost: bad }), null, JSON.stringify(bad));
});

test('P4-T10c1: the resync push carries nothing; extra fields are stripped', () => {
  assert.deepEqual(parsePortMessage({ v: 1, type: 'resync', rows: [1], delta: 3, extra: 'x' }), { v: 1, type: 'resync' });
  assert.equal(parsePortMessage({ v: 2, type: 'resync' }), null);
});

test('P4-T10c2: metrics carry every known key as a safe non-negative integer; anything else is stripped or rejected', () => {
  const metrics = { writerQueueAgeMs: 0, parseLagMs: 1500, walBytes: 1 << 20, watchHandles: 200, statusSessions: 500, deltaResyncs: 7, diskFull: 1, metricsPaused: 0 };
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'metrics', metrics: { ...metrics, path: '/tmp/x' }, extra: 'x' }), { v: 1, type: 'metrics', metrics });
  for (const bad of [{ walBytes: -1 }, { walBytes: 1.5 }, { walBytes: '1' }, { walBytes: 2 ** 53 }, { diskFull: null }, { parseLagMs: undefined }, { metricsPaused: undefined }, { metricsPaused: -1 }]) {
    assert.equal(parseServiceEvent({ v: 1, type: 'metrics', metrics: { ...metrics, ...bad } }), null, JSON.stringify(bad));
  }
  for (const bad of [null, [], 'x']) assert.equal(parseServiceEvent({ v: 1, type: 'metrics', metrics: bad }), null);
});

// XAIBO-PROD-504 (P5-T01): history, projects, folders and overlay requests; the overlay op is exact-key, names bounded.
test('P5-T01: history, projects and folders requests: filters, cursor and limit checked', () => {
  const filter = { mode: 'all', agent: null, project: null, folder: null };
  const req = { v: 1, type: 'history', id: 1, filter, cursor: null, limit: 50 };
  assert.deepEqual(parsePortRequest(req), req);
  const cursor = { pinned: true, lastActivity: null, id: 3 };
  assert.deepEqual(parsePortRequest({ ...req, cursor }), { ...req, cursor });
  assert.deepEqual(parsePortRequest({ ...req, filter: { mode: 'archived', agent: 'codex', project: 2, folder: 5 } }),
    { ...req, filter: { mode: 'archived', agent: 'codex', project: 2, folder: 5 } });
  assert.deepEqual(parsePortRequest({ ...req, filter: { ...filter, mode: 'trash' } }), { ...req, filter: { ...filter, mode: 'trash' } }); // P5-T03
  for (const bad of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { cursor: { pinned: 1, lastActivity: null, id: 3 } }, { cursor: { pinned: true, lastActivity: null, id: 0 } },
    { cursor: { pinned: true, lastActivity: 1, id: 3, x: 1 } }, { filter: { ...filter, mode: 'deleted' } }, { filter: { ...filter, project: -1 } },
    { filter: { ...filter, agent: 'Bad Agent' } }, { filter: { mode: 'all' } }, { filter: { ...filter, extra: 1 } }])
    assert.equal(parsePortRequest({ ...req, ...bad }), null, JSON.stringify(bad));
  assert.deepEqual(parsePortRequest({ v: 1, type: 'projects', id: 2, cursor: null, limit: 10 }), { v: 1, type: 'projects', id: 2, cursor: null, limit: 10 });
  assert.deepEqual(parsePortRequest({ v: 1, type: 'folders', id: 3, project: 1, cursor: 4, limit: 10 }), { v: 1, type: 'folders', id: 3, project: 1, cursor: 4, limit: 10 });
  assert.equal(parsePortRequest({ v: 1, type: 'folders', id: 3, project: 0, cursor: null, limit: 10 }), null);
});

test('P5-T01: overlay ops are exact shapes; names are bounded strings; session ids positive', () => {
  const ok = [{ kind: 'pin', session: 1, on: true }, { kind: 'archive', session: 1, on: false }, { kind: 'move', session: 1, project: 2, folder: null },
    { kind: 'move', session: 1, project: null, folder: null }, { kind: 'newProject', name: 'Alpha' }, { kind: 'newFolder', project: 2, name: 'Docs' },
    { kind: 'confirmLabel', session: 9 }, { kind: 'trash', session: 3, on: true }, { kind: 'trash', session: 3, on: false }];
  for (const op of ok) assert.deepEqual(parsePortRequest({ v: 1, type: 'overlay', id: 1, op }), { v: 1, type: 'overlay', id: 1, op }, JSON.stringify(op));
  const bad = [{ kind: 'pin', session: 1, on: 1 }, { kind: 'pin', session: 0, on: true }, { kind: 'pin', session: 1, on: true, agent: 'claude' },
    { kind: 'move', session: 1, project: 2 }, { kind: 'newProject', name: 'x'.repeat(201) }, { kind: 'newProject', name: 5 }, { kind: 'delete', session: 1 },
    { kind: 'confirmLabel', session: 1, label: 'x' }, { kind: 'trash', session: 1 }, { kind: 'trash', session: 1, on: 'yes' }, { kind: 'trash', session: 1, on: true, at: 5 }, null, []];
  for (const op of bad) assert.equal(parsePortRequest({ v: 1, type: 'overlay', id: 1, op }), null, JSON.stringify(op));
});

test('P5-T01: history, projects, folders and overlay replies validated', () => {
  const row = { id: 1, agent: 'claude', entrypoint: null, origin: null, interactive: null, model: 'Model unavailable', cwd: null, title: null, lastActivity: 1,
    drift: false, compressed: false, quarantined: 0, live: null, contextPct: null, costUsd: null, costCoverage: 'unavailable', tokens: null, tokensComplete: false };
  const h = { ...row, project: { id: 2, name: 'Alpha' }, folder: null, pinned: true, archivedAt: null, trashedAt: null, trashPurgeAt: null,
    keep: false, purgeAt: null }; // XAIBO-PROD-527 (P5-T18 part 1): Keep and the retention purge date are part of every row
  const msg = { v: 1, type: 'history', id: 1, rows: [h], next: { pinned: true, lastActivity: 1, id: 1 } };
  assert.deepEqual(parsePortMessage(msg), msg);
  const trashed = { ...msg, rows: [{ ...h, trashedAt: 10, trashPurgeAt: 20 }] }; // P5-T03
  assert.deepEqual(parsePortMessage(trashed), trashed);
  for (const bad of [{ pinned: 'yes' }, { project: { id: 0, name: 'x' } }, { project: { id: 1, name: '' } }, { archivedAt: 'x' }, { trashedAt: 'x' }, { trashPurgeAt: Infinity },
    { trashedAt: undefined }])
    assert.equal(parsePortMessage({ ...msg, rows: [{ ...h, ...bad }] }), null, JSON.stringify(bad));
  assert.deepEqual(parsePortMessage({ v: 1, type: 'projects', id: 2, projects: [{ id: 1, name: 'A' }], next: null }), { v: 1, type: 'projects', id: 2, projects: [{ id: 1, name: 'A' }], next: null });
  assert.deepEqual(parsePortMessage({ v: 1, type: 'folders', id: 3, folders: [], next: 4 }), { v: 1, type: 'folders', id: 3, folders: [], next: 4 });
  for (const result of [{ ok: true }, { ok: true, id: 3 }, { ok: false, error: 'limit' }])
    assert.deepEqual(parsePortMessage({ v: 1, type: 'overlay', id: 4, result }), { v: 1, type: 'overlay', id: 4, result });
  for (const result of [{ ok: false, error: 'boom' }, { ok: true, id: 0 }, { ok: 'yes' }])
    assert.equal(parsePortMessage({ v: 1, type: 'overlay', id: 4, result }), null, JSON.stringify(result));
});

// XAIBO-PROD-510 (P5-T01c): map groups are exact shapes; a group names a project (or none = automatic) and a place.
test('P5-T01c: mapGroups requests and the history group filter take exact group shapes only', () => {
  const groups = [{ project: null, at: { repo: '/r/.git', worktree: null } }, { project: null, at: { repo: '/r/.git', worktree: '/r' } },
    { project: null, at: { cwd: '/x' } }, { project: null, at: { cwd: null } }, { project: 3, at: null }, { project: 3, at: { cwd: '/x' } },
    { project: 3, at: { repo: '/r/.git', worktree: '/r' } }];
  const req = { v: 1, type: 'mapGroups', id: 1, parent: null, cursor: null, limit: 10 };
  assert.deepEqual(parsePortRequest(req), req);
  for (const g of groups) {
    assert.deepEqual(parsePortRequest({ ...req, parent: g, cursor: g }), { ...req, parent: g, cursor: g }, JSON.stringify(g));
    const filter = { mode: 'all', agent: null, project: null, folder: null, group: g };
    const h = { v: 1, type: 'history', id: 2, filter, cursor: null, limit: 50 };
    assert.deepEqual(parsePortRequest(h), h);
  }
  const badGroups = [{ project: null, at: null }, { project: 0, at: null }, { project: null, at: { repo: '/r' } }, { project: null, at: { repo: '', worktree: null } },
    { project: null, at: { repo: '/r', worktree: null, cwd: null } }, { project: null, at: { cwd: 3 } }, { project: null, at: { repo: '/r', worktree: '' } },
    { project: null, at: { cwd: 'x'.repeat(64 * 1024 + 1) } }, { project: null }, { project: null, at: { cwd: '/x' }, extra: 1 }, 'x', []];
  for (const g of badGroups) {
    assert.equal(parsePortRequest({ ...req, parent: g }), null, JSON.stringify(g));
    assert.equal(parsePortRequest({ ...req, cursor: g }), null, JSON.stringify(g));
    assert.equal(parsePortRequest({ v: 1, type: 'history', id: 2, filter: { mode: 'all', agent: null, project: null, folder: null, group: g }, cursor: null, limit: 50 }), null);
  }
  for (const bad of [{ limit: 0 }, { limit: 101 }, { id: -1 }]) assert.equal(parsePortRequest({ ...req, ...bad }), null, JSON.stringify(bad));
});

test('P5-T01c: mapGroups replies: counts are counts or null, agents ids or null, reasons known or null', () => {
  const node = { group: { project: null, at: { cwd: '/x' } }, project: null, reasons: ['no-git', null], sessions: 3, live: null, agents: ['claude', 'codex'] };
  const msg = { v: 1, type: 'mapGroups', id: 1, groups: [node, { ...node, group: { project: 2, at: null }, project: { id: 2, name: 'Work' }, reasons: [], agents: null, sessions: null, live: 1 }],
    next: { project: 2, at: null } };
  assert.deepEqual(parsePortMessage(msg), msg);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'mapGroups', id: 1, groups: [], next: null, failed: true }), { v: 1, type: 'mapGroups', id: 1, groups: [], next: null, failed: true });
  for (const bad of [{ sessions: -1 }, { live: 1.5 }, { agents: ['Bad Agent'] }, { reasons: ['guess'] }, { project: { id: 0, name: 'x' } }, { group: { project: null, at: null } }, { extra: 1 }])
    assert.equal(parsePortMessage({ ...msg, groups: [{ ...node, ...bad }] }), null, JSON.stringify(bad));
  assert.equal(parsePortMessage({ ...msg, next: { project: null, at: null } }), null);
  assert.equal(parsePortMessage({ ...msg, groups: Array.from({ length: 101 }, () => node) }), null);
});

// XAIBO-PROD-523 (P5-T17a): the monthly ledger request and reply are validated field by field and bounded.
test('monthly: request filter, end month and limit checked; reply months, quota and cursors validated', () => {
  const req = { v: 1, type: 'monthly', id: 3, filter: { agent: 'codex', model: 'model-a' }, end: '2026-03', limit: 12 };
  assert.deepEqual(parsePortRequest(req), req);
  assert.deepEqual(parsePortRequest({ ...req, filter: { agent: null, model: null }, end: null }), { ...req, filter: { agent: null, model: null }, end: null });
  for (const bad of [{ limit: 0 }, { limit: 13 }, { end: '2026-3' }, { end: '2026-13' }, { end: 202603 }, { filter: { agent: 'Bad Agent', model: null } },
    { filter: { agent: null } }, { filter: { agent: null, model: null, extra: 1 } }, { filter: { agent: null, model: 'x'.repeat(300) } }])
    assert.equal(parsePortRequest({ ...req, ...bad }), null, JSON.stringify(bad));
  const month = { month: '2026-03', monthToDate: false, detail: 'full', observed: true, sessions: 1, turns: 2,
    tokens: { uncachedInput: 1, cacheRead: 2, cacheWrite: 3, output: 4, total: 10, gaps: 0 }, cost: { usd: 0.25, full: 3, partial: 0, none: 0, pending: 0 }, priceRevisions: [1] };
  const empty = { ...month, month: '2026-02', observed: false, sessions: null, turns: null, tokens: null, cost: null, priceRevisions: [] };
  const quota = { month: '2026-03', scope: 1, label: 'Default profile', agent: 'codex', limitId: 'primary', windowMinutes: 300, verified: true, peakPercent: 61, observations: 2 };
  const msg = { v: 1, type: 'monthly', id: 3, months: [empty, month], quota: [quota], older: null, newer: '2026-05', agents: ['codex'], models: ['model-a', ''] };
  assert.deepEqual(parsePortMessage(msg), msg);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'monthly', id: 3, months: [], quota: [], older: null, newer: null, agents: [], models: [], failed: true }),
    { v: 1, type: 'monthly', id: 3, months: [], quota: [], older: null, newer: null, agents: [], models: [], failed: true });
  for (const bad of [{ month: '2026-3' }, { detail: 'gone' }, { sessions: -1 }, { tokens: { ...month.tokens, output: -1 } }, { tokens: { ...month.tokens, total: 1 } },
    { cost: { ...month.cost, usd: -1 } }, { priceRevisions: [0] }, { observed: false }, { extra: 1 }])
    assert.equal(parsePortMessage({ ...msg, months: [{ ...month, ...bad }] }), null, JSON.stringify(bad));
  for (const bad of [{ scope: 0 }, { peakPercent: 10_001 }, { label: '' }, { windowMinutes: -1 }, { agent: 'Bad Agent' }, { extra: 1 }])
    assert.equal(parsePortMessage({ ...msg, quota: [{ ...quota, ...bad }] }), null, JSON.stringify(bad));
  assert.equal(parsePortMessage({ ...msg, months: Array.from({ length: 13 }, () => month) }), null, 'at most 12 months');
  assert.equal(parsePortMessage({ ...msg, older: '2026' }), null);
  assert.equal(parsePortMessage({ ...msg, failed: false }), null);
});

test('P5-T17a review L10: monthly replies need unique ascending months, quota inside the page, and empty arrays when failed', () => {
  const month = (m: string) => ({ month: m, monthToDate: false, detail: 'full', observed: false, sessions: null, turns: null, tokens: null, cost: null, priceRevisions: [] });
  const quota = { month: '2026-03', scope: 1, label: null, agent: null, limitId: 'primary', windowMinutes: null, verified: false, peakPercent: 5, observations: 1 };
  const msg = { v: 1, type: 'monthly', id: 1, months: [month('2026-02'), month('2026-03')], quota: [quota], older: null, newer: null, agents: [], models: [] };
  assert.ok(parsePortMessage(msg));
  assert.equal(parsePortMessage({ ...msg, months: [month('2026-03'), month('2026-02')] }), null, 'descending');
  assert.equal(parsePortMessage({ ...msg, months: [month('2026-03'), month('2026-03')] }), null, 'duplicate');
  assert.equal(parsePortMessage({ ...msg, quota: [{ ...quota, month: '2026-04' }] }), null, 'quota outside the page');
  assert.equal(parsePortMessage({ ...msg, failed: true }), null, 'failed with content');
  const observed = { ...month('2026-03'), observed: true, sessions: 1, turns: 0, tokens: null, cost: null };
  assert.ok(parsePortMessage({ ...msg, months: [month('2026-02'), observed] }), 'sessions without usage: tokens and cost unavailable');
});

// XAIBO-PROD-612 review (LOW 2): a stale or unknown lock reaches main's confirmation as itself, never as busy
test('applyRefusal keeps the lock codes', () => {
  for (const c of ['busy', 'stale-lock', 'lock-unknown'] as const) assert.deepEqual(applyRefusal(c), { status: 'refused', code: c });
  assert.deepEqual(applyRefusal('nonsense'), { status: 'refused', code: 'failed' });
});

// XAIBO-PROD-613: the renderer asks for a lock-clear preview with nothing but an id; main alone confirms kind lock-clear
test('lockClearPreview and the lock-clear apply kind parse strictly', () => {
  assert.deepEqual(parsePortRequest({ v: 1, type: 'lockClearPreview', id: 3 }), { v: 1, type: 'lockClearPreview', id: 3 });
  assert.equal(parsePortRequest({ v: 1, type: 'lockClearPreview', id: 3, path: '/x' }), null);
  const pid = '00000000-0000-4000-8000-0000000c1e01';
  assert.deepEqual(parsePortMessage({ v: 1, type: 'lockClearPreview', id: 3, result: { status: 'preview', previewId: pid, ttlMs: 1000 } }), { v: 1, type: 'lockClearPreview', id: 3, result: { status: 'preview', previewId: pid, ttlMs: 1000 } });
  assert.deepEqual(parsePortMessage({ v: 1, type: 'lockClearPreview', id: 3, result: { status: 'refused', code: 'lock-manual' } }), { v: 1, type: 'lockClearPreview', id: 3, result: { status: 'refused', code: 'lock-manual' } });
  assert.equal(parsePortMessage({ v: 1, type: 'lockClearPreview', id: 3, result: { status: 'cleared' } }), null, 'a preview request never answers an outcome');
  assert.deepEqual(applyRefusal('lock-changed'), { status: 'refused', code: 'lock-changed' });
});

// V1B-T12a (review r1 #9): the metrics-store paused flag is its own key, separate from the SQLite diskFull.
test('V1B-T12a: SERVICE_METRICS carries metricsPaused (0/1) beside diskFull', () => {
  assert.deepEqual([...SERVICE_METRICS], ['writerQueueAgeMs', 'parseLagMs', 'walBytes', 'watchHandles', 'statusSessions', 'deltaResyncs', 'diskFull', 'metricsPaused']);
  const metrics = { writerQueueAgeMs: 0, parseLagMs: 0, walBytes: 0, watchHandles: 0, statusSessions: 0, deltaResyncs: 0, diskFull: 0, metricsPaused: 1 };
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'metrics', metrics }), { v: 1, type: 'metrics', metrics });
});

// V1B-T12a (review r1 #1): main forwards the renderer's paint-stage summary to the service; exact keys, numbers only.
test('V1B-T12a: paintStats main -> service command: exact keys, finite >= 0, integer n, maxMs <= sumMs', () => {
  const ok = { v: 1, type: 'paintStats', n: 2, sumMs: 30.5, maxMs: 20 } as const;
  assert.deepEqual(parseServiceCommand(ok), ok);
  assert.deepEqual(parseServiceCommand({ ...ok, n: 0, sumMs: 0, maxMs: 0 }), { ...ok, n: 0, sumMs: 0, maxMs: 0 });
  for (const bad of [{ n: 1.5 }, { n: -1 }, { n: '2' }, { sumMs: -1 }, { maxMs: NaN }, { sumMs: Infinity }, { maxMs: 40 }, { path: '/tmp/x' }, { v: 2 }]) {
    assert.equal(parseServiceCommand({ ...ok, ...bad }), null, JSON.stringify(bad));
  }
  assert.equal(parseServiceCommand({ v: 1, type: 'paintStats', n: 2, sumMs: 30.5 }), null, 'missing key');
});

// XAIBO-PROD-721 (V1B-T12b): the Diagnostics query channel renderer -> main: two exact request shapes (main fixes the page
// size); main's reply is re-validated in the renderer (validateSample per sample, at most METRICS_PAGE samples).
test('V1B-T12b: parseMetricsRequest: page (optional positive integer before) or export; exact keys', () => {
  assert.equal(METRICS_PAGE, 50);
  assert.deepEqual(parseMetricsRequest({ op: 'page' }), { op: 'page' });
  assert.deepEqual(parseMetricsRequest({ op: 'page', before: 5 }), { op: 'page', before: 5 });
  assert.deepEqual(parseMetricsRequest({ op: 'export' }), { op: 'export' });
  assert.deepEqual(parseMetricsRequest({ op: 'page', before: 253_402_300_799_999 }), { op: 'page', before: 253_402_300_799_999 }); // the last ms of year 9999
  for (const bad of [{ op: 'page', before: 0 }, { op: 'page', before: -1 }, { op: 'page', before: 253_402_300_800_000 }, { op: 'page', before: 8.64e15 + 1 }, { op: 'page', before: 1.5 }, { op: 'page', before: '5' }, { op: 'page', before: NaN },
    { op: 'page', limit: 10 }, { op: 'export', path: '/tmp/x' }, { op: 'delete' }, {}, null, [], 'page']) {
    assert.equal(parseMetricsRequest(bad), null, JSON.stringify(bad));
  }
});

test('V1B-T12b: parseMetricsReply: a page of valid samples or a fixed status; anything else is null', () => {
  assert.equal(validateSampleIpc, validateSampleMetrics, 'one validator, re-exported by shared/metrics.ts');
  const s = { v: 1, t0: 1_000, t1: 301_000, m: { hookN: 1, hookSumMs: 2, hookMaxMs: 2 } };
  const page = { status: 'ok', now: 400_000, samples: [s], more: false, skipped: 0, bytes: 4_096, oldest: 1_000, paused: 0 };
  assert.deepEqual(parseMetricsReply(page), page);
  assert.deepEqual(parseMetricsReply({ ...page, bytes: null, oldest: null, paused: null, samples: [] }), { ...page, bytes: null, oldest: null, paused: null, samples: [] });
  for (const status of ['saved', 'canceled', 'failed', 'invalid']) assert.deepEqual(parseMetricsReply({ status }), { status });
  for (const bad of [{ samples: [{ ...s, m: { hookN: 'x' } }] }, { samples: [{ ...s, note: 'x' }] }, { samples: Array(51).fill(s) }, { extra: 1 },
    { paused: 3 }, { bytes: -1 }, { more: 'no' }, { now: 1.5 }, { skipped: -1 }, { status: 'done' }]) {
    assert.equal(parseMetricsReply({ ...page, ...bad }), null, JSON.stringify(bad));
  }
  assert.equal(parseMetricsReply({ status: 'saved', path: '/tmp/x' }), null);
  assert.equal(parseMetricsReply(null), null);
});

// XAIBO-PROD-722 (V1B-T07a): the Compare port request and reply: exact keys, a MapGroup or null, a bounded range; the reply
// carries at most 16 agent rows, each with exactly the 16 metrics of fixed shape (numbers >= 0 or null, fixed enums).
test('V1B-T07a: compare request: filter exact keys, safe-integer range 0 < from < to within 400 days, MapGroup or null', () => {
  const filter = { agent: 'claude', model: null, group: { project: null, at: { repo: 'repo-a', worktree: null } }, from: 1_000, to: 2_000 };
  assert.deepEqual(parsePortRequest({ v: 1, type: 'compare', id: 3, filter }), { v: 1, type: 'compare', id: 3, filter });
  assert.deepEqual(parsePortRequest({ v: 1, type: 'compare', id: 3, filter: { ...filter, group: null, agent: null, model: 'm' } }), { v: 1, type: 'compare', id: 3, filter: { ...filter, group: null, agent: null, model: 'm' } });
  for (const bad of [{ from: 2_000 }, { from: 0 }, { to: 1.5 }, { to: 1_000 + 401 * 86_400_000 }, { agent: 'Not An Id!' }, { model: 5 }, { group: { project: 'x', at: null } }, { extra: 1 }]) {
    assert.equal(parsePortRequest({ v: 1, type: 'compare', id: 3, filter: { ...filter, ...bad } }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortRequest({ v: 1, type: 'compare', id: 3 }), null);
});

// Gate B r2 (GB-2, XAIBO-PROD-742): the renderer sends local midnights, so 400 inclusive days across DST changes can be 400 days + 1 h
// (New York 2025-10-30 00:00 EDT to 2026-12-04 00:00 EST); the shared filter check accepts it and still refuses 401 days.
test('compare request: a 400-day local range across DST changes (400 days + 1 h) is accepted', () => {
  const filter = { agent: null, model: null, group: null, from: Date.UTC(2025, 9, 30, 4), to: Date.UTC(2026, 11, 4, 5) };
  assert.equal(filter.to - filter.from, 400 * 86_400_000 + 3_600_000);
  assert.deepEqual(parsePortRequest({ v: 1, type: 'compare', id: 3, filter }), { v: 1, type: 'compare', id: 3, filter });
  assert.equal(parsePortRequest({ v: 1, type: 'compare', id: 3, filter: { ...filter, to: filter.from + 401 * 86_400_000 } }), null);
});

test('V1B-T07a: compare reply: at most 16 rows, all 16 metrics, metric shape and enums; failed form', () => {
  const metric = { value: 2, covered: 1, eligible: 2, basis: 'sessions', subtotal: true, uncertain: false, reason: null };
  const metrics = Object.fromEntries(COMPARE_METRICS.map((k) => [k, metric]));
  const ok = { v: 1, type: 'compare', id: 4, asOf: 5_000, rows: [{ agent: 'claude', metrics }] };
  assert.deepEqual(parsePortMessage(ok), ok);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'compare', id: 4, asOf: 5_000, rows: [], failed: true }), { v: 1, type: 'compare', id: 4, asOf: 5_000, rows: [], failed: true });
  const unavailable = { value: null, covered: null, eligible: null, basis: 'sessions', subtotal: false, uncertain: false, reason: 'not-recorded' };
  assert.ok(parsePortMessage({ ...ok, rows: [{ agent: 'codex', metrics: { ...metrics, findings: unavailable } }] }));
  const { findings: _f, ...missing } = metrics;
  for (const rows of [Array(17).fill(ok.rows[0]), [{ agent: 'claude', metrics: missing }], [{ agent: 'claude', metrics: { ...metrics, extra: metric } }],
    [{ agent: 'claude', metrics: { ...metrics, turns: { ...metric, value: -1 } } }], [{ agent: 'claude', metrics: { ...metrics, turns: { ...metric, basis: 'days' } } }],
    [{ agent: 'claude', metrics: { ...metrics, turns: { ...metric, reason: 'guess' } } }], [{ agent: 'claude', metrics: { ...metrics, turns: { ...metric, note: 'x' } } }],
    [{ agent: 'claude', metrics: { ...metrics, cost: { ...metric, value: Infinity } } }]]) {
    assert.equal(parsePortMessage({ ...ok, rows }), null);
  }
});

test('V1B-T08a: categories request: exact keys, store session id', () => {
  assert.deepEqual(parsePortRequest({ v: 1, type: 'categories', id: 5, session: 7 }), { v: 1, type: 'categories', id: 5, session: 7 });
  for (const bad of [{ session: -1 }, { session: 1.5 }, { session: '7' }, { session: null }, { extra: 1 }]) {
    assert.equal(parsePortRequest({ v: 1, type: 'categories', id: 5, session: 7, ...bad }), null, JSON.stringify(bad));
  }
  assert.equal(parsePortRequest({ v: 1, type: 'categories', id: 5 }), null);
});

test('V1B-T08a: categories reply: exactly the 12 rows in order, integers, fixed enums; failed form; no strings beyond enums', () => {
  const rows = CATEGORY_IDS.map((id) => ({ id, tokens: id === 'systemPrompt' ? 1000 : null, reason: id === 'systemPrompt' || id === 'messages' ? null : 'skills-incomplete' }));
  const ok = { v: 1, type: 'categories', id: 4, session: 9, generation: 2, used: 10_000, state: 'ok', rows, remainder: { kind: 'unattributed', tokens: 9000, estimated: true } };
  assert.deepEqual(parsePortMessage(ok), ok);
  const failed = { v: 1, type: 'categories', id: 4, session: 9, generation: null, used: null, state: 'no-total', rows: [], remainder: null, failed: true };
  assert.deepEqual(parsePortMessage(failed), failed);
  const bads: object[] = [
    { rows: rows.slice(1) }, { rows: [rows[1], rows[0], ...rows.slice(2)] }, { rows: [] },
    { rows: rows.map((r, i) => (i === 2 ? { ...r, reason: 'other' } : r)) }, { rows: rows.map((r, i) => (i === 2 ? { ...r, tokens: -1 } : r)) },
    { rows: rows.map((r, i) => (i === 2 ? { ...r, tokens: 1.5 } : r)) }, { rows: rows.map((r, i) => (i === 2 ? { ...r, text: 'secret' } : r)) },
    { state: 'other' }, { remainder: { kind: 'other', tokens: 1, estimated: true } }, { remainder: { kind: 'residual', tokens: 1, estimated: 'yes' } },
    { generation: -1 }, { used: 'x' }, { extra: 1 }, { failed: false }, { failed: true }, { remainder: null }, { state: 'mismatch' },
  ];
  for (const bad of bads) assert.equal(parsePortMessage({ ...ok, ...bad }), null, JSON.stringify(bad));
});

test('V1B-T09a: inspector request: exact keys, a uuid profile id', () => {
  const profile = randomUUID();
  assert.deepEqual(parsePortRequest({ v: 1, type: 'inspector', id: 5, profile }), { v: 1, type: 'inspector', id: 5, profile });
  for (const bad of [{ profile: 'p1' }, { profile: null }, { profile: 7 }, { extra: 1 }, { session: 3 }]) {
    assert.equal(parsePortRequest({ v: 1, type: 'inspector', id: 5, profile, ...bad }), null, JSON.stringify(bad));
  }
});

test('V1B-T09a: inspector reply: bounded items, fixed facet enums, gaps and placeholder; failed form', () => {
  const profile = randomUUID();
  const item = { kind: 'server', name: 'docs', configured: { state: 'observed', source: 'user-config', scope: 'profile', at: 10 },
    loaded: { state: 'unknown', reason: 'runtime-unverified' }, called: { state: 'unknown', reason: 'no-invocation-mapping' } };
  const ok = { v: 1, type: 'inspector', id: 4, profile, agent: 'claude', readAt: 10, items: [item], gaps: [{ source: 'claude-skills', reason: 'unreadable' }], placeholder: null, truncated: false };
  assert.deepEqual(parsePortMessage(ok), ok);
  const agy = { ...ok, agent: 'agy', items: [], gaps: [], placeholder: { configured: 'no-inventory', loaded: 'no-runtime-inventory', called: 'no-invocation-mapping' } };
  assert.deepEqual(parsePortMessage(agy), agy);
  const failed = { v: 1, type: 'inspector', id: 4, profile, agent: null, readAt: null, items: [], gaps: [], placeholder: null, truncated: false, failed: true };
  assert.deepEqual(parsePortMessage(failed), failed);
  const bads: object[] = [
    { items: [{ ...item, kind: 'plugin' }] }, { items: [{ ...item, name: '' }] }, { items: [{ ...item, name: 'n'.repeat(129) }] }, { items: [{ ...item, name: 'a\x00b' }] },
    { items: [{ ...item, configured: { state: 'observed', source: 'prompt', scope: 'profile', at: 1 } }] }, { items: [{ ...item, configured: { state: 'observed', source: 'user-config', scope: 'session', at: 1 } }] },
    { items: [{ ...item, configured: { state: 'observed', source: 'user-config', scope: 'profile', at: -1 } }] }, { items: [{ ...item, loaded: { state: 'unknown', reason: 'other' } }] },
    { items: [{ ...item, loaded: { state: 'unknown', reason: 'runtime-unverified', text: 'x' } }] }, { items: [{ ...item, extra: 1 }] },
    { items: Array.from({ length: 201 }, () => item) }, { gaps: [{ source: 'other', reason: 'unreadable' }] }, { gaps: [{ source: 'claude-skills', reason: 'other' }] },
    { placeholder: { configured: 'other', loaded: 'no-inventory', called: 'no-inventory' } }, { agent: 'Bad Agent!' }, { readAt: 'x' }, { truncated: 'no' },
    { extra: 1 }, { failed: false }, { failed: true }, { profile: 'p1' },
  ];
  for (const bad of bads) assert.equal(parsePortMessage({ ...ok, ...bad }), null, JSON.stringify(bad));
});
