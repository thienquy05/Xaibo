// XAIBO-PROD-732 (V1B-T04c; design §6.16.4, .handoff/v1b-t04-design.md "T04c plan" r1): the telemetry dialog model in
// agent-map/integration-dialog.ts and the Optional sources rows in agent-map/integration-panel.ts. No existing exporter: the preview
// at once; an existing one: the dialog opens at Keep current telemetry destination with Apply off (No changes selected), Send asks
// for the replace preview, Keep drops it and a late reply; a stale detail refused as existing moves to the choice. Removal is the
// route preview. Outcomes and the fixed disclosures in words; rows per agent with their action. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ConnectPreview, IntegrationDetail, RemovalPreview } from '../../../src/shared/ipc.ts';
import { actionTitle, applyLabel, canApply, closeNote, dialogStep, effectTexts, openDialog, previewItems, refusalText, type DialogAction, type DialogState } from '../../../src/renderer/agent-map/integration-dialog.ts';
import { telemetryRows } from '../../../src/renderer/agent-map/integration-panel.ts';

const P = '00000000-0000-4000-8000-0000000e7001', V1 = '00000000-0000-4000-8000-0000000e70a1', V2 = '00000000-0000-4000-8000-0000000e70a2', E = '00000000-0000-4000-8000-0000000e70e1';
const step = { route: 'claude-otel' as const, target: '/tmp/p/settings.json', diff: [{ pointer: '/env/OTEL_EXPORTER_OTLP_HEADERS', new: 'x-xaibo-token=<xaibo token>' }] };
const preview = (id: string): ConnectPreview => ({ status: 'preview', previewId: id, profileId: P, ttlMs: 300_000, steps: [step], retention: null, trustSteps: [] });
const removal: RemovalPreview = { status: 'preview', previewId: V2, profileId: P, ttlMs: 300_000, items: [{ entry: E, route: 'claude-otel', profileId: P, state: 'connected', reason: null }] };
const tel = (o: Partial<{ agent: 'claude' | 'codex'; enabled: boolean; existing: boolean }> = {}): DialogAction => ({ kind: 'telemetry', profileId: P, agent: o.agent ?? 'claude', enabled: o.enabled ?? true, existing: o.existing ?? false });
const reply = (s: DialogState, r: unknown) => dialogStep(s, { type: 'reply', seq: s.seq, reply: r as never });
type Tel = NonNullable<IntegrationDetail['telemetry']>;
const detail = (agent: string, telemetry: Tel | null): IntegrationDetail => ({
  row: { key: { agent, profileId: P }, name: agent === 'codex' ? 'Codex' : 'Claude Code', profileLabel: 'Default profile', version: '1.0.0', state: 'detected', reasons: [], lifecycleGaps: [], receipt: null,
    content: { mode: 'unavailable', assurance: 'unavailable', evidence: null, gaps: [] } },
  profiles: [{ id: P, label: 'Default profile' }], entries: [], trustSteps: [], boundary: null, compatibility: [], grants: null, telemetry,
});

test('no existing exporter: the preview at once, reviewed, applied by its id; success says waiting for first data', () => {
  const o = openDialog(tel());
  assert.equal(o.s.phase, 'loading');
  assert.deepEqual(o.send, { seq: o.s.seq, kind: 'preview', retention: false, replace: false });
  const r = reply(o.s, preview(V1));
  assert.equal(r.s.phase, 'review');
  assert.equal(canApply(r.s), true);
  assert.deepEqual(previewItems(r.s, detail('claude', null)).map((i) => i.title), ['Claude telemetry']);
  const a = dialogStep(r.s, { type: 'apply' });
  assert.deepEqual(a.send, { seq: a.s.seq, kind: 'apply', previewId: V1 });
  const done = reply(a.s, { status: 'applied', entries: [E], trustSteps: [] });
  assert.equal(done.s.phase, 'success');
  assert.equal(done.s.text, 'Configured · waiting for first data.');
  assert.equal(applyLabel(tel()), 'Apply selected changes');
  assert.equal(actionTitle(tel(), 'Claude Code'), 'Telemetry: Claude Code');
});

test('existing exporter: Keep is the default (no request, Apply off); Send asks for the replace preview; Keep drops it and a late reply', () => {
  const o = openDialog(tel({ existing: true }));
  assert.equal(o.s.phase, 'choose');
  assert.equal(o.send, undefined, 'nothing is asked while Keep is chosen');
  assert.equal(canApply(o.s), false);
  assert.equal(o.s.text, 'No changes selected');
  assert.equal(closeNote(o.s), 'Kept current telemetry destination');
  const send = dialogStep(o.s, { type: 'choice', send: true });
  assert.equal(send.s.phase, 'recalculating');
  assert.deepEqual(send.send, { seq: send.s.seq, kind: 'preview', retention: false, replace: true });
  const keep = dialogStep(send.s, { type: 'choice', send: false });
  assert.equal(keep.s.phase, 'choose');
  assert.equal(keep.s.preview, null);
  assert.ok(keep.s.seq > send.s.seq, 'a newer request number drops the late replace preview');
  assert.equal(dialogStep(keep.s, { type: 'reply', seq: send.s.seq, reply: preview(V1) }).s, keep.s, 'late reply dropped');
  const again = dialogStep(keep.s, { type: 'choice', send: true });
  const r = reply(again.s, preview(V1));
  assert.equal(r.s.phase, 'review');
  assert.equal(r.s.choice, 'send');
  assert.equal(closeNote(r.s), null);
  assert.ok(effectTexts(r.s).includes("Existing export destination will stop receiving this profile's telemetry."));
  const a = dialogStep(r.s, { type: 'apply' });
  const np = reply(a.s, { status: 'needs-preview', preview: preview(V2) });
  assert.equal(np.s.phase, 'review');
  assert.equal(np.s.choice, 'send', 'a fresh preview stays on Send');
});

test('a stale detail: a preview refused as existing moves to the choice; other refusals read in words', () => {
  const o = openDialog(tel());
  const r = reply(o.s, { status: 'refused', code: 'existing' });
  assert.equal(r.s.phase, 'choose');
  assert.equal(r.s.choice, 'keep');
  assert.equal(refusalText('layout'), 'Cannot safely edit this configuration. Nothing was changed.');
  for (const c of ['receiver-unavailable', 'connected', 'policy', 'changed', 'existing']) assert.ok(!refusalText(c).startsWith("Couldn't continue"), c);
});

test('removal: the route preview, history kept; a conflict keeps the modal with the owner\'s changes kept', () => {
  const o = openDialog(tel({ enabled: false }));
  assert.deepEqual(o.send, { seq: o.s.seq, kind: 'preview', retention: false, replace: false });
  const r = reply(o.s, removal);
  assert.equal(r.s.phase, 'review');
  assert.ok(effectTexts(r.s).includes('Existing history remains available.'));
  assert.equal(applyLabel(tel({ enabled: false })), 'Remove telemetry');
  const a = dialogStep(r.s, { type: 'apply' });
  const ok = reply(a.s, { status: 'disconnected', reverted: [{ entry: E, route: 'claude-otel', result: 'restored' }], conflicts: [], remaining: [] });
  assert.equal(ok.s.phase, 'success');
  assert.equal(ok.s.text, 'Telemetry removed. Existing history remains available.');
  const c = reply(a.s, { status: 'partial', reverted: [{ entry: E, route: 'claude-otel', result: 'structural' }], conflicts: [{ entry: E, route: 'claude-otel', pointer: '/env/OTEL_LOGS_EXPORTER' }], remaining: [] });
  assert.equal(c.s.phase, 'failed');
  assert.match(c.s.text, /^Configuration conflict — your changes were kept/);
});

test('disclosures: conversation not completed, owner-only when readable by others, closed-port risk, Codex content kept, unread Claude layers', () => {
  const claude = reply(openDialog(tel()).s, preview(V1)).s, codex = reply(openDialog(tel({ agent: 'codex' })).s, preview(V1)).s;
  for (const s of [claude, codex]) {
    const t = effectTexts(s);
    assert.ok(t.includes('Telemetry does not complete conversation history.'));
    assert.ok(t.includes('If others can read this file, Xaibo makes it owner-only.'));
    assert.ok(t.some((x) => x.includes('while Xaibo is closed')), 'D-B-10 (3)');
    assert.ok(t.some((x) => x.includes('private local registration')));
  }
  assert.ok(effectTexts(codex).some((x) => x.includes('prompt text')), 'D-B-08 Codex content');
  assert.ok(effectTexts(claude).some((x) => x.includes('project or local settings')), 'unread Claude layers');
});

test('Optional sources rows: per agent, state words and the action each state offers', () => {
  const rx = { state: 'listening' as const, port: 39318 };
  const off = telemetryRows(detail('claude', { offer: { state: 'absent' }, receiver: rx, entry: null }));
  assert.deepEqual(off.map((r) => [r.source, r.state, r.coverage, r.action?.kind, r.action?.label]), [['Claude Telemetry', 'Off', 'Local usage and timing', 'preview', 'Preview Claude telemetry']]);
  const ex = telemetryRows(detail('codex', { offer: { state: 'existing', layout: 'supported', contentOn: false }, receiver: rx, entry: null }))[0]!;
  assert.deepEqual([ex.source, ex.coverage, ex.action?.existing], ['Codex Telemetry', 'IDE unavailable', true]);
  assert.equal(telemetryRows(detail('codex', { offer: { state: 'existing', layout: 'unsupported', contentOn: false }, receiver: rx, entry: null }))[0]!.action, null);
  const st = (e: Tel['entry'], receiver: Tel['receiver'] = rx) => telemetryRows(detail('claude', { offer: { state: 'connected' }, receiver, entry: e }))[0]!;
  assert.equal(st({ id: E, state: 'configured' }).state, 'Configured · waiting for first data');
  assert.equal(st({ id: E, state: 'configured' }).action?.label, 'Preview removal of Claude telemetry');
  const moved = st({ id: E, state: 'port-changed' });
  assert.equal(moved.state, 'Port changed — review configuration');
  assert.match(moved.details, /Preview removal, then Preview again/);
  assert.equal(st({ id: E, state: 'access-removed' }).state, 'Access removed; configuration needs review');
  assert.match(st({ id: E, state: 'configured' }, { state: 'off', port: null }).details, /^Local receiver: Off · No activity received yet/); // XAIBO-PROD-735: + facts
  assert.match(st({ id: E, state: 'configured' }).details, /^Local receiver: Listening · Port: 39318 · /);
  for (const [state, words] of [['policy', 'Set by managed policy'], ['unverified', 'Not verified for this version'], ['unknown', 'Unknown']] as const) {
    const r = telemetryRows(detail('claude', { offer: { state }, receiver: rx, entry: null }))[0]!;
    assert.deepEqual([r.state, r.action], [words, null]);
  }
  assert.deepEqual(telemetryRows(detail('gemini', null)).map((r) => [r.source, r.state, r.coverage, r.action]), [['Gemini Telemetry', 'Unavailable', 'Gemini qualification deferred', null]]);
  assert.deepEqual(telemetryRows(detail('agy', null)).map((r) => [r.source, r.coverage]), [['agy Telemetry', 'No verified telemetry contract']]);
  assert.deepEqual(telemetryRows(detail('report-agent', null)), []);
});

test('XAIBO-PROD-735 (V1B-T05c): first-data receipt, correlation and content facts; the Generic Telemetry row never has an action', () => {
  const rx = { state: 'listening' as const, port: 39318 }, at = Date.UTC(2026, 11, 1, 10, 0), last = at + 300_000;
  const claude = (data: Tel['data'], entry: Tel['entry'] = { id: E, state: 'configured' }) => telemetryRows(detail('claude', { offer: { state: 'connected' }, receiver: rx, entry, data }))[0]!;
  const waiting = claude(null);
  assert.equal(waiting.state, 'Configured · waiting for first data');
  assert.match(waiting.details, /No activity received yet/);
  assert.doesNotMatch(waiting.details, /Session correlation/, 'no log record: no correlation claim');
  const got = claude({ firstAt: at, lastAt: last, correlation: 'native' });
  assert.equal(got.state, 'Activity received');
  assert.match(got.details, /Activity received: 2026-12-0\d \d\d:\d\d–2026-12-0\d \d\d:\d\d/);
  assert.match(got.details, /Session correlation: native session id/);
  assert.match(got.details, /Content incomplete — telemetry does not complete conversation history/);
  assert.equal(got.action?.kind, 'removal');
  // GB-1 review R3: records Xaibo's limits dropped are said; none dropped says nothing
  const DROPPED = /Content incomplete — some records were dropped by Xaibo's limits/;
  assert.doesNotMatch(got.details, DROPPED);
  assert.doesNotMatch(claude({ firstAt: at, lastAt: last, correlation: 'native', dropped: 0 }).details, DROPPED);
  assert.match(claude({ firstAt: at, lastAt: last, correlation: 'native', dropped: 3 }).details, DROPPED);
  assert.match(claude({ firstAt: at, lastAt: last, correlation: 'missing' }).details, /Session correlation unavailable — reliable identity missing/);
  assert.doesNotMatch(claude({ firstAt: at, lastAt: last, correlation: null }).details, /Session correlation/, 'metrics only: no claim');
  assert.equal(claude({ firstAt: at, lastAt: last, correlation: 'native' }, { id: E, state: 'access-removed' }).state, 'Access removed; configuration needs review', 'the entry state wins');
  const generic = (t: Tel) => telemetryRows(detail('acme-agent', t));
  const off = generic({ offer: { state: 'absent' }, receiver: rx, entry: null, data: null });
  assert.deepEqual(off.map((r) => [r.source, r.state, r.coverage, r.action]), [['Generic Telemetry', 'Off', 'Content incomplete', null]]);
  assert.match(off[0]!.details, /Contract: generic OTLP v1 · Set up: operator registration/);
  const unknown = generic({ offer: { state: 'unknown' }, receiver: rx, entry: null, data: null })[0]!;
  assert.deepEqual([unknown.state, unknown.action], ['Unknown', null]);
  assert.doesNotMatch(unknown.details, /Set up/);
  const gWait = generic({ offer: { state: 'connected' }, receiver: rx, entry: { id: E, state: 'configured' }, data: null })[0]!;
  assert.deepEqual([gWait.state, gWait.action], ['Configured · waiting for first data', null]);
  assert.match(gWait.details, /Contract: generic OTLP v1/);
  assert.match(gWait.details, /Session correlation unavailable/, 'generic producers never correlate (O3)');
  const gGot = generic({ offer: { state: 'connected' }, receiver: rx, entry: { id: E, state: 'configured' }, data: { firstAt: at, lastAt: last, correlation: null } })[0]!;
  assert.deepEqual([gGot.state, gGot.coverage, gGot.action], ['Activity received', 'Content incomplete', null]);
  assert.match(gGot.details, /Session correlation unavailable — reliable identity missing/);
  assert.match(gGot.details, /Port: 39318/, 'the generic contract points producers at this port');
});
