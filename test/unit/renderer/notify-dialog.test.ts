// XAIBO-PROD-739 (V1B-T06c2; design §6.16.4, D-B-13, D-B-14; plan .handoff/v1b-t06c-design.md "T06c2"): the Codex notify row in Optional
// sources (agent-map/integration-panel.ts notifyRows) and its dialog model (integration-dialog.ts): the preview at once, applied by its id;
// removal is the route preview; titles, labels, the fixed disclosures and outcomes in words. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ConnectPreview, IntegrationDetail, NotifyView, RemovalPreview } from '../../../src/shared/ipc.ts';
import { actionTitle, applyLabel, canApply, dialogStep, effectTexts, openDialog, previewItems, refusalText, type DialogAction, type DialogState } from '../../../src/renderer/agent-map/integration-dialog.ts';
import { notifyRows } from '../../../src/renderer/agent-map/integration-panel.ts';

const P = '00000000-0000-4000-8000-0000000e7101', V1 = '00000000-0000-4000-8000-0000000e71a1', V2 = '00000000-0000-4000-8000-0000000e71a2', E = '00000000-0000-4000-8000-0000000e71e1';
const step = { route: 'codex-notify' as const, target: '/tmp/c/config.toml', diff: [{ pointer: '/notify', new: ['/tmp/d/integrations/bin/xaibo-notify', P], replaced: { type: 'array', sha256: 'c811de97e011' } }] };
const preview = (id: string): ConnectPreview => ({ status: 'preview', previewId: id, profileId: P, ttlMs: 300_000, steps: [step], retention: null, trustSteps: [] });
const removal: RemovalPreview = { status: 'preview', previewId: V2, profileId: P, ttlMs: 300_000, items: [{ entry: E, route: 'codex-notify', profileId: P, state: 'connected', reason: null }] };
const act = (o: Partial<{ enabled: boolean; original: boolean }> = {}): DialogAction => ({ kind: 'notify', profileId: P, enabled: o.enabled ?? true, original: o.original ?? false });
const reply = (s: DialogState, r: unknown) => dialogStep(s, { type: 'reply', seq: s.seq, reply: r as never });
const detail = (agent: string, notify: NotifyView | null, pid: string | null = P): IntegrationDetail => ({
  row: { key: { agent, profileId: pid }, name: agent === 'codex' ? 'Codex' : 'Claude Code', profileLabel: 'Default profile', version: '0.160.0', state: 'detected', reasons: [], lifecycleGaps: [], receipt: null,
    content: { mode: 'unavailable', assurance: 'unavailable', evidence: null, gaps: [] } },
  profiles: [{ id: P, label: 'Default profile' }], entries: [], trustSteps: [], boundary: null, compatibility: [], grants: null, telemetry: null, notify,
});
const row = (n: NotifyView) => notifyRows(detail('codex', n))[0]!;

test('rows: Off offers Preview (Optional activity capture / Existing notifier preserved); configured offers Preview removal; receipt; review states', () => {
  assert.deepEqual(row({ offer: { state: 'absent' }, entry: null, data: null }),
    { source: 'Codex notify', state: 'Off', coverage: 'Optional activity capture', details: '', action: { kind: 'preview', label: 'Preview Codex notify', existing: false, target: 'notify' } });
  assert.deepEqual(row({ offer: { state: 'existing', layout: 'supported' }, entry: null, data: null }).coverage, 'Existing notifier preserved');
  assert.equal(row({ offer: { state: 'existing', layout: 'supported' }, entry: null, data: null }).action?.existing, true);
  const unsupported = row({ offer: { state: 'existing', layout: 'unsupported' }, entry: null, data: null });
  assert.deepEqual([unsupported.state, unsupported.coverage, unsupported.action], ['Off', 'Cannot safely edit this configuration', null]);
  const on = row({ offer: { state: 'connected' }, entry: { id: E, state: 'configured', original: true }, data: null });
  assert.deepEqual([on.state, on.coverage], ['Configured · waiting for first data', 'Existing notifier preserved']);
  assert.deepEqual(on.action, { kind: 'removal', label: 'Preview removal of Codex notify', existing: false, target: 'notify' });
  assert.equal(row({ offer: { state: 'connected' }, entry: { id: E, state: 'configured', original: false }, data: { source: 'hook', event: 'notify', receivedAt: 5 } }).state, 'Activity received');
  const pending = row({ offer: { state: 'connected' }, entry: null, data: null });
  assert.deepEqual([pending.state, pending.action], ['Needs review', null], 'design review 6: a pending entry needs recovery, not a removal that changes nothing');
  const conflict = row({ offer: { state: 'conflict' }, entry: null, data: null });
  assert.deepEqual([conflict.state, conflict.action], ['Needs review', null]);
  assert.deepEqual([row({ offer: { state: 'unverified' }, entry: null, data: null }).state, row({ offer: { state: 'unverified' }, entry: null, data: null }).action], ['Not verified for this version', null]);
  assert.deepEqual([row({ offer: { state: 'unknown' }, entry: null, data: null }).state, row({ offer: { state: 'unknown' }, entry: null, data: null }).action], ['Unknown', null]);
  const upgraded = row({ offer: { state: 'unverified' }, entry: { id: E, state: 'configured', original: false }, data: null });
  assert.deepEqual([upgraded.state, upgraded.action?.kind], ['Configured · waiting for first data', 'removal'], 'an entry after a Codex upgrade can still be removed');
  assert.deepEqual(notifyRows(detail('claude', null)), []);
  assert.deepEqual(notifyRows(detail('codex', null)), []);
  assert.deepEqual(notifyRows(detail('codex', { offer: { state: 'absent' }, entry: null, data: null }, null)), [], 'agent rows have none');
});

test('enable: the preview at once, reviewed, applied by its id; success says waiting for first data; titles and labels', () => {
  const o = openDialog(act());
  assert.equal(o.s.phase, 'loading');
  assert.deepEqual(o.send, { seq: o.s.seq, kind: 'preview', retention: false });
  const r = reply(o.s, preview(V1));
  assert.equal(r.s.phase, 'review');
  assert.equal(canApply(r.s), true);
  const items = previewItems(r.s, detail('codex', null));
  assert.deepEqual(items.map((i) => i.title), ['Codex notify']);
  assert.ok(items[0]!.lines.some((l) => l.kind === 'remove' && l.text.includes('existing array value')), 'the replaced value as type and hash');
  const a = dialogStep(r.s, { type: 'apply' });
  assert.deepEqual(a.send, { seq: a.s.seq, kind: 'apply', previewId: V1 });
  const done = reply(a.s, { status: 'applied', entries: [E], trustSteps: [] });
  assert.equal(done.s.phase, 'success');
  assert.equal(done.s.text, 'Configured · waiting for first data.');
  assert.equal(actionTitle(act(), 'Codex'), 'Codex notify');
  assert.equal(actionTitle(act({ enabled: false }), 'Codex'), 'Remove Codex notify');
  assert.equal(applyLabel(act()), 'Apply selected changes');
  assert.equal(applyLabel(act({ enabled: false })), 'Remove Codex notify');
});

test('disclosures: an existing notifier preserved (with the technical detail and the data-folder warning); otherwise optional capture', () => {
  const s = (o: Partial<{ enabled: boolean; original: boolean }>) => openDialog(act(o)).s;
  const kept = effectTexts(s({ original: true }));
  assert.equal(kept[0], 'Existing notifier preserved, even if capture fails.');
  const tech = kept.find((t) => t.startsWith('Its arguments, input, output and exit result are preserved'));
  assert.ok(tech && tech.includes('byte for byte') && tech.includes('signal'), 'design review 11');
  assert.ok(kept.includes("Deleting Xaibo's data folder without removing this stops your notifier."));
  const fresh = effectTexts(s({ original: false }));
  assert.ok(fresh[0]!.startsWith('Optional activity capture'));
  assert.ok(!fresh.some((t) => t.includes('Existing notifier preserved')));
  assert.ok(fresh.includes("Deleting Xaibo's data folder without removing this leaves Codex calling a missing helper."));
  for (const t of [kept, fresh]) {
    assert.ok(t.includes('Verified on Codex 0.160.0 exec; other Codex surfaces are unverified.'));
    assert.ok(t.includes('Applies to Codex sessions started after you apply.'));
    assert.ok(t.some((x) => x.includes('never the prompt or reply text')), 'no notification text is kept');
  }
  const rm = effectTexts(s({ enabled: false, original: true }));
  const back = 'Puts your original notifier back; values you changed since are kept.';
  assert.ok(rm.includes('Existing history remains available.') && rm.includes(back) && rm.includes('Restart running Codex sessions after removal.'));
  assert.ok(!effectTexts(s({ enabled: false, original: false })).includes(back));
});

test('design review 3: once the preview is in, it decides whether an original notifier is kept, not the (possibly stale) row', () => {
  const noOriginal = { ...preview(V1), steps: [{ ...step, diff: [{ pointer: '/notify', new: step.diff[0]!.new }] }] };
  const r = reply(openDialog(act({ original: true })).s, noOriginal);
  assert.ok(effectTexts(r.s)[0]!.startsWith('Optional activity capture'));
  const r2 = reply(openDialog(act({ original: false })).s, preview(V1));
  assert.equal(effectTexts(r2.s)[0], 'Existing notifier preserved, even if capture fails.');
});

test('diff review 1: after an apply, unknown keeps the shared may-have-been-applied words, never Nothing was changed', () => {
  const a = dialogStep(reply(openDialog(act()).s, preview(V1)).s, { type: 'apply' });
  const r = reply(a.s, { status: 'refused', code: 'unknown' });
  assert.equal(r.s.text, refusalText('unknown'));
  assert.ok(!r.s.text.includes('Nothing was changed'));
});

test('design review 4: notify refusal and partial texts', () => {
  const said = (r: unknown) => reply(openDialog(act()).s, r).s.text;
  assert.equal(said({ status: 'refused', code: 'unknown' }), "Codex's configuration couldn't be read. Nothing was changed.");
  assert.equal(said({ status: 'refused', code: 'conflict' }), "A Xaibo notify value is in this configuration without Xaibo's record. Nothing was changed.");
  assert.equal(said({ status: 'refused', code: 'shim-missing' }), "Xaibo's notify helper isn't installed. Nothing was changed.");
  const a = dialogStep(reply(openDialog(act()).s, preview(V1)).s, { type: 'apply' });
  const part = reply(a.s, { status: 'partial', reverted: [], conflicts: [], remaining: [], code: 'failed' });
  assert.deepEqual([part.s.phase, part.s.text], ['failed', 'Codex notify may be partly configured. Check the panel before trying again.']);
});

test('removal: the route preview; done says removed; a conflict keeps the modal; a stale enable refused as connected is said for notify', () => {
  const o = openDialog(act({ enabled: false }));
  const r = reply(o.s, removal);
  assert.deepEqual(previewItems(r.s, detail('codex', null)).map((i) => i.title), ['Codex notify · Default profile']);
  const a = dialogStep(r.s, { type: 'apply' });
  const done = reply(a.s, { status: 'disconnected', reverted: [{ entry: E, route: 'codex-notify', result: 'restored' }], conflicts: [], remaining: [] });
  assert.equal(done.s.phase, 'success');
  assert.equal(done.s.text, 'Codex notify removed. Existing history remains available.');
  const c = reply(dialogStep(reply(openDialog(act({ enabled: false })).s, removal).s, { type: 'apply' }).s,
    { status: 'partial', reverted: [], conflicts: [{ entry: E, route: 'codex-notify', pointer: '/notify' }], remaining: [] });
  assert.equal(c.s.phase, 'failed');
  assert.ok(c.s.text.startsWith('Configuration conflict — your changes were kept'));
  const stale = reply(openDialog(act()).s, { status: 'refused', code: 'connected' });
  assert.equal(stale.s.text, 'Codex notify is already set up for this profile.');
});
