// V1A-T11 (S-40, FR-55, EC-112, M8; design .handoff v1a-t11 incl. review fixes H2, M2-M5, L6): the service side of terminal
// program status. Facets are kept per session key with the highest generation and, within it, only a higher seq; a clear deletes;
// at most 64 keys. The merge never touches a session with evidence (engine status or any stored row but OTel) beyond attaching
// the facet, and derives a heuristic lifecycle only for an allowlisted agent/version with no evidence; the allowlist is empty
// until S15 records a combination. Synthetic ids only; the store lives in a temp folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createTerminalFacets, terminalAllowed, terminalEvidence, TERMINAL_ALLOWLIST, withTerminal } from '../../../src/service/status/terminal.ts';
import { parsePortMessage, parsePortRequest, parseServiceCommand, type LiveStatus, type ServiceCommand, type TermFacet } from '../../../src/shared/ipc.ts';
import { resumeLiveness } from '../../../src/service/status/resume-liveness.ts';
import { openStore } from '../../../src/service/store/db.ts';
import { createEngine, type StatusEngine } from '../../../src/service/status/engine.ts';
import { hookObs, SID, T0 } from '../../helpers/status.ts';
import { tempDir } from '../../helpers/tmp.ts';

type Cmd = Extract<ServiceCommand, { type: 'terminalStatus' }>;
const sid = (i: number) => `00000000-0000-4000-8000-${String(0xf1200 + i).padStart(12, '0')}`;
const cmd = (o: Partial<Cmd> = {}): Cmd => ({ v: 1, type: 'terminalStatus', agent: 'claude', profile: 'p1', sid: SID, gen: 1, seq: 1, state: 'working', kind: null, at: T0, ...o }) as Cmd;
const facet = (state: TermFacet['state'], kind: TermFacet['kind'] = null, at = T0 + 50): TermFacet => ({ state, kind, at });
const DERIVE = { evidence: false, allowed: true };
/** The LiveStatus fields without the facet. */
const core = (s: LiveStatus | null) => {
  if (!s) return s;
  const { terminal: _t, ...rest } = s;
  return rest;
};
const toLive = (s: ReturnType<StatusEngine['status']>): LiveStatus | null => s && ({ lifecycle: s.lifecycle, confidence: s.confidence, health: s.health,
  reason: s.reason, outcome: s.outcome, findings: s.findings, since: s.since }) as LiveStatus;

async function engineStore(onWait?: (...a: unknown[]) => void) {
  const dir = tempDir('xaibo-term-status-');
  const { db } = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'b') });
  let now = T0;
  const make = () => createEngine({ db, now: () => now, settleMs: 4000, log: () => {}, onWait });
  return { db, make, at: (ms: number) => { now = T0 + ms; } };
}

test('mapping without evidence for an allowlisted agent: every derived status is heuristic (M8)', () => {
  const at = T0 + 50;
  const table: [TermFacet['state'], TermFacet['kind'], LiveStatus['lifecycle'], number | null][] = [
    ['working', null, 'busy', null],
    ['blocked', 'permission', 'waiting-for-permission', at],
    ['blocked', 'question', 'needs-input', at],
    ['blocked', 'auth', 'needs-input', at],
    ['blocked', null, 'needs-input', at],
    ['idle', null, 'idle', null],
    ['done', null, 'idle', null],
    ['error', null, 'unknown', null],
    ['unknown', null, 'unknown', null],
  ];
  for (const [state, kind, lifecycle, since] of table) {
    const f = facet(state, kind, at);
    const r = withTerminal(null, f, DERIVE);
    assert.deepEqual(core(r), { lifecycle, confidence: 'heuristic', health: 'connected', reason: null, outcome: null, findings: [], since }, `${state}/${kind}`);
    assert.deepEqual(r!.terminal, f);
  }
});

test('review H2: the allowlist is empty, so a report never sets a lifecycle, with or without evidence', () => {
  assert.equal(TERMINAL_ALLOWLIST.size, 0);
  for (const [agent, version] of [['claude', '2.1.0'], ['codex', null], ['gemini', '0.9.0']] as const) assert.equal(terminalAllowed(agent, version), false, agent);
  const f = facet('blocked', 'permission');
  assert.equal(withTerminal(null, f, { evidence: false, allowed: terminalAllowed('claude', null) }), null, 'no evidence: no lifecycle claim');
  const engine: LiveStatus = { lifecycle: 'idle', confidence: 'confirmed', health: 'connected', reason: null, outcome: null, findings: [], since: null };
  const r = withTerminal(engine, f, { evidence: true, allowed: false });
  assert.deepEqual([core(r), r!.terminal], [engine, f], 'facet only');
});

test('evidence present: the engine lifecycle stands and the facet is attached (hook disagreement, also after an engine reload)', async () => {
  const s = await engineStore();
  let e = s.make();
  e.ingest(hookObs('claude', { hook_event_name: 'UserPromptSubmit', prompt: 'p' }, { at: 0 }));
  e.ingest(hookObs('claude', { hook_event_name: 'Stop' }, { at: 100 }));
  s.at(10_000);
  const key = { agent: 'claude', profile: 'p1', sid: SID };
  const f = facet('working');
  for (let round = 0; round < 2; round++) {
    const live = toLive(e.status('claude', 'p1', SID));
    assert.deepEqual([live?.lifecycle, live?.confidence], ['idle', 'confirmed']);
    const r = withTerminal(live, f, { evidence: terminalEvidence(s.db, key), allowed: true });
    assert.deepEqual(core(r), live, round ? 'after a reload from the store' : 'the hook lifecycle stands');
    assert.deepEqual(r!.terminal, f);
    e.close();
    e = s.make();
  }
});

test('facets: a lower generation or a stale seq is dropped; a higher generation replaces', () => {
  const f = createTerminalFacets();
  assert.equal(f.apply(cmd({ gen: 2, seq: 1, state: 'working', at: T0 + 1 })), true);
  assert.equal(f.apply(cmd({ gen: 1, seq: 9, state: 'blocked', kind: 'permission' })), false, 'lower generation');
  assert.equal(f.apply(cmd({ gen: 2, seq: 1, state: 'idle' })), false, 'replayed seq');
  assert.deepEqual(f.get('claude', 'p1', SID), facet('working', null, T0 + 1));
  assert.equal(f.apply(cmd({ gen: 2, seq: 2, state: 'idle', at: T0 + 2 })), true);
  assert.equal(f.apply(cmd({ gen: 3, seq: 1, state: 'blocked', kind: 'question', at: T0 + 3 })), true, 'a newer PTY generation');
  assert.deepEqual(f.get('claude', 'p1', SID), facet('blocked', 'question', T0 + 3));
  assert.equal(f.get('claude', 'p2', SID), null, 'another profile is another session');
});

test('a clear deletes the facet: the session is Unknown again; a lower-generation clear is ignored (review M3)', () => {
  const f = createTerminalFacets();
  f.apply(cmd({ gen: 3, seq: 1, state: 'working' }));
  assert.equal(f.apply(cmd({ gen: 2, seq: 99, state: null })), false, 'an old PTY\'s unbind never wipes the newer facet');
  assert.notEqual(f.get('claude', 'p1', SID), null);
  assert.equal(f.apply(cmd({ gen: 3, seq: 2, state: null })), true);
  assert.equal(f.get('claude', 'p1', SID), null);
  assert.equal(withTerminal(null, f.get('claude', 'p1', SID), DERIVE), null, 'nothing left to show');
});

test('code review L-2: a clear removes the record, so cleared sessions never push a live facet out of the cap', () => {
  const f = createTerminalFacets();
  f.apply(cmd({ sid: sid(900) }));
  for (let i = 0; i < 100; i++) { f.apply(cmd({ sid: sid(i) })); f.apply(cmd({ sid: sid(i), seq: 2, state: null })); }
  assert.equal(f.size(), 1);
  assert.notEqual(f.get('claude', 'p1', sid(900)), null);
});

test('error is a facet only: never an error lifecycle', () => {
  const r = withTerminal(null, facet('error'), DERIVE);
  assert.equal(r!.lifecycle, 'unknown');
  assert.equal(r!.terminal!.state, 'error');
});

test('at most 64 sessions are kept; the least recently updated leaves first', () => {
  const f = createTerminalFacets();
  for (let i = 0; i < 64; i++) f.apply(cmd({ sid: sid(i) }));
  f.apply(cmd({ sid: sid(0), seq: 2, state: 'idle' }));
  f.apply(cmd({ sid: sid(64) }));
  assert.equal(f.size(), 64);
  assert.equal(f.get('claude', 'p1', sid(1)), null, 'the least recently updated left');
  assert.notEqual(f.get('claude', 'p1', sid(0)), null);
  assert.notEqual(f.get('claude', 'p1', sid(64)), null);
});

test('parseServiceCommand: a well-formed terminalStatus passes; bad enums, lengths, non-integers and extra keys are refused', () => {
  for (const ok of [cmd(), cmd({ state: 'blocked', kind: 'auth' }), cmd({ state: null, kind: null }), cmd({ state: 'unknown' }), cmd({ profile: 'p'.repeat(256), sid: 's'.repeat(256) })])
    assert.deepEqual(parseServiceCommand(ok), ok, JSON.stringify(ok).slice(0, 120));
  const bad: Record<string, unknown>[] = [
    { state: 'clear' }, { state: 'busy' }, { state: 'Working' }, { kind: 'other' }, { kind: 1 },
    { agent: 'a'.repeat(257) }, { profile: 'p'.repeat(257) }, { sid: 's'.repeat(257) }, { sid: '' }, { sid: 7 },
    { gen: 1.5 }, { gen: -1 }, { gen: Number.NaN }, { gen: '1' }, { gen: 2 ** 53 }, { seq: 0.5 }, { seq: -2 }, { seq: null },
    { at: Number.NaN }, { at: -1 }, { at: '1' }, { pid: 1 }, { msg: 'x' }, { title: 'x' },
  ];
  for (const b of bad) assert.equal(parseServiceCommand({ ...cmd(), ...b }), null, JSON.stringify(b).slice(0, 80));
  const { at: _at, ...missing } = cmd();
  assert.equal(parseServiceCommand(missing), null, 'missing key');
});

test('review L6: a renderer port never carries terminalStatus', () => {
  assert.equal(parsePortRequest(cmd()), null);
  assert.equal(parsePortRequest({ ...cmd(), id: 1 }), null);
});

test('review M2: a terminal-derived status is connected, never ended or error, and resume never reads it as not live', () => {
  for (const [state, kind] of [['working', null], ['blocked', 'permission'], ['blocked', 'question'], ['blocked', 'auth'], ['blocked', null], ['idle', null], ['done', null], ['error', null], ['unknown', null]] as const) {
    const r = withTerminal(null, facet(state, kind), DERIVE)!;
    assert.equal(r.health, 'connected');
    assert.equal(r.confidence, 'heuristic');
    assert.equal(['ended', 'error'].includes(r.lifecycle), false, state);
    assert.notEqual(resumeLiveness({ status: r }), 'not-live', `${state}/${kind}`);
  }
});

test('review M2: notifications stay confirmed-only: a terminal wait never reaches the engine or onWait', async () => {
  const waits: unknown[][] = [];
  const s = await engineStore((...a) => waits.push(a));
  const e = s.make();
  const f = createTerminalFacets();
  f.apply(cmd({ state: 'blocked', kind: 'permission' }));
  const r = withTerminal(toLive(e.status('claude', 'p1', SID)), f.get('claude', 'p1', SID), DERIVE);
  assert.equal(r!.lifecycle, 'waiting-for-permission');
  assert.equal(e.status('claude', 'p1', SID), null, 'the engine never sees the report');
  assert.deepEqual(waits, []);
  e.close();
});

test('review M4: evidence is any stored row but OTel; a store error counts as evidence', async () => {
  const s = await engineStore();
  const db = s.db;
  db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES ('p1', 'claude', '/tmp/xaibo-fixture/root', 'default')").run();
  let n = 0;
  const session = (i: number) => Number(db.prepare("INSERT INTO sessions (agent, profile_id, native_session_id) VALUES ('claude', 'p1', ?)").run(sid(i)).lastInsertRowid);
  const event = (i: number, source: string, revision = 'current') => db.prepare(`INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind,
    source_seq, received_ts, revision_status) VALUES (?, 1, ?, 'observed', ?, 'user', ?, ?, ?)`).run(session(i), source, `n${++n}`, n, T0, revision);
  event(1, 'hook');
  event(2, 'otel');
  event(3, 'futuresrc', 'superseded');
  db.prepare(`INSERT INTO status_evidence (agent, profile_id, native_session_id, dedup, ts, rank, seq, confidence, ev) VALUES ('claude', 'p1', ?, 'd:1', ?, 1, 1, 'confirmed', '[]')`).run(sid(4), T0);
  db.prepare(`INSERT INTO hook_delivery (delivery_id, agent, profile_key, native_session_id, event, received_ts, committed_ts) VALUES ('d-ev-5', 'claude', 'p1', ?, 'Stop', ?, ?)`).run(sid(5), T0, T0);
  const has = (i: number, profile = 'p1') => terminalEvidence(db, { agent: 'claude', profile, sid: sid(i) });
  assert.equal(has(1), true, 'a hook event');
  assert.equal(has(2), false, 'OTel alone is not evidence');
  assert.equal(has(3), true, 'an unknown future source counts (by exclusion), any revision status');
  assert.equal(has(4), true, 'a status_evidence row');
  assert.equal(has(5), true, 'a hook_delivery row');
  assert.equal(has(6), false, 'nothing stored');
  assert.equal(has(1, 'p2'), false, 'keyed by the exact session');
  db.close();
  assert.equal(has(6), true, 'a store error fails closed: facet only');
});

test('review M5: the renderer row parser keeps terminal off the port until T07', () => {
  const live = { lifecycle: 'busy', confidence: 'heuristic', health: 'connected', reason: null, outcome: null, findings: [], since: null, terminal: facet('working') };
  const row = { id: 7, agent: 'claude', entrypoint: 'cli', origin: 'CLI', interactive: true, model: 'Model unavailable', cwd: '/tmp/xaibo-fixture/a', title: null,
    lastActivity: 5, drift: false, compressed: false, quarantined: 0, live, contextPct: null, costUsd: null, costCoverage: 'unavailable', tokens: null, tokensComplete: true };
  const m = parsePortMessage({ v: 1, type: 'sessions', rows: [row] });
  assert.ok(m && m.type === 'sessions');
  assert.equal('terminal' in (m.rows[0]!.live ?? {}), false);
});
