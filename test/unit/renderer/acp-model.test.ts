// XAIBO-PROD-710 (V1A-T06b; design .handoff/v1a-t06b-design.md, §6.15.4): the renderer's Agent protocol (ACP) model. Main's ACP channel list is
// parsed again (a request that cannot be read is not shown and is counted); option labels come from the option kind (never main's text),
// Deny kinds first, Allow always outlined with the agent's own words only as a hint; each request has main's stable card id and outcome
// (review M2: words come from main's list, a reply only sets a transient line); a row matches by its stored session id or by
// agent + profile + native id; ownership follows the channel's authority.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { acpFor, acpPromptNote, acpRespondNote, AUTHORITY_TEXT, orderedOptions, parseAcpList, parseAcpReply } from '../../../src/renderer/owned/acp-model.ts';
import { hhmm, OUTCOME_TEXT } from '../../../src/renderer/owned/owned-model.ts';
import { ownershipOf } from '../../../src/renderer/status/ownership-view.ts';

const H = '00000000-0000-4000-8000-0000000ac001', T1 = '00000000-0000-4000-8000-0000000ac0a1';
const opt = (id: string, kind: string, label = 'x', enabled = true) => ({ id, kind, label, name: `Name ${id}`, enabled });
const C1 = '00000000-0000-4000-8000-0000000acc01';
const req = (o: Record<string, unknown> = {}) => ({ card: C1, token: T1, outcome: null, kind: 'permission', title: 'Write file', toolKind: 'edit', locations: ['notes.txt'], input: '{"path":"notes.txt"}', incomplete: false,
  options: [opt('o-allow', 'allow_once'), opt('o-deny', 'reject_once')], ...o });
const chan = (o: Record<string, unknown> = {}) => ({ handle: H, title: 'Antigravity CLI · proj', session: null, agent: 'agy', profile: 'default', nativeId: 'sess-0001',
  authority: 'controlled', active: false, permission: true, pending: [req()], coverage: [], ...o });
const one = (o: Record<string, unknown> = {}) => parseAcpList([chan(o)])[0]!;

test('parseAcpList: main\'s channels as sent; anything else is no list; bounded', () => {
  const c = one();
  assert.deepEqual([c.handle, c.title, c.session, c.agent, c.profile, c.nativeId, c.authority, c.active, c.hidden], [H, 'Antigravity CLI · proj', null, 'agy', 'default', 'sess-0001', 'controlled', false, 0]);
  assert.deepEqual(c.pending.map((r) => [r.card, r.token, r.outcome, r.title, r.toolKind, r.locations, r.incomplete]), [[C1, T1, null, 'Write file', 'edit', ['notes.txt'], false]]);
  assert.equal(c.permission, true);
  assert.equal(one({ pending: [req({ outcome: 'sent' })] }).pending[0]!.outcome, 'sent');
  for (const bad of [null, {}, 'x', { channels: [] }]) assert.deepEqual(parseAcpList(bad), [], JSON.stringify(bad));
  assert.ok(parseAcpList(Array.from({ length: 64 }, () => chan())).length <= 32);
  assert.equal(one({ session: 7, nativeId: null }).session, 7);
});

test('parseAcpList: a channel with a bad handle, authority or extra key is dropped; a bad request is not shown and counted', () => {
  for (const o of [{ handle: 'x' }, { authority: 'owner' }, { active: 'no' }, { session: -1 }, { nativeId: '' }, { extra: 1 }, { coverage: [7] }, { title: 'x'.repeat(5000) }, { permission: 'yes' }])
    assert.deepEqual(parseAcpList([chan(o)]), [], JSON.stringify(o).slice(0, 60));
  for (const bad of [req({ token: 'x' }), req({ card: 'x' }), req({ outcome: 'approved' }), req({ kind: 'input' }), req({ options: [{ id: 'a' }] }), req({ locations: [7] }), req({ extra: 1 })]) {
    const c = one({ pending: [bad, req({ card: '00000000-0000-4000-8000-0000000acc02', token: '00000000-0000-4000-8000-0000000ac0a2' })] });
    assert.deepEqual([c.pending.length, c.hidden], [1, 1], JSON.stringify(bad).slice(0, 80));
  }
});

test('parseAcpReply: main\'s results, a list, or a refusal code; anything else null', () => {
  for (const r of ['sent', 'busy', 'unavailable', 'rejected', 'disconnected', 'cancelled', 'ended', 'failed']) assert.deepEqual(parseAcpReply({ ok: true, result: r }), { ok: true, result: r });
  assert.equal(parseAcpReply({ ok: true, channels: [chan()] })?.ok, true);
  for (const code of ['invalid', 'unknown']) assert.deepEqual(parseAcpReply({ ok: false, code }), { ok: false, code });
  for (const r of [null, {}, { ok: true, result: 'approved' }, { ok: false, code: 'x' }, { ok: true, result: 'sent', extra: 1 }]) assert.equal(parseAcpReply(r), null, JSON.stringify(r));
});

test('options: labels from the kind, Deny kinds first, Allow once filled, Allow always outlined with the agent\'s words as a hint; main\'s enabled flag and permission support honoured', () => {
  const c = one({ pending: [req({ options: [opt('a1', 'allow_always', 'Approve everything'), opt('a0', 'allow_once', 'Yes!'), opt('r1', 'reject_always'), opt('r0', 'reject_once'), opt('u', 'mystery', 'x', false)] })] });
  assert.deepEqual(orderedOptions(c.pending[0]!, true).map((o) => [o.id, o.label, o.tone, o.disabled, o.hint]), [
    ['r0', 'Deny', 'danger', false, null], ['r1', 'Deny always', 'danger', false, null], ['a0', 'Allow once', 'allow', false, null], ['a1', 'Allow always', 'outline', false, 'Name a1'],
    ['u', 'Unsupported option', 'off', 'Unsupported option', null]]);
  const inc = one({ pending: [req({ incomplete: true, options: [opt('a0', 'allow_once', 'x', false), opt('r0', 'reject_once')] })] });
  assert.deepEqual(orderedOptions(inc.pending[0]!, true).map((o) => [o.id, o.disabled]), [['r0', false], ['a0', 'Request detail incomplete']]);
  const off = one({ permission: false });
  assert.ok(orderedOptions(off.pending[0]!, off.permission).every((o) => o.disabled === 'This agent\'s requests cannot be answered here'), 'review L4');
});

test('words: authority, prompt replies, respond replies', () => {
  assert.deepEqual(AUTHORITY_TEXT, { pending: 'Control pending', controlled: null, stale: 'Control unavailable — authority stale', lost: 'Control unavailable — connection lost', unavailable: 'Control unavailable' });
  const at = Date.parse('2026-01-01T10:21:00');
  assert.equal(acpPromptNote('sent', at), `Prompt sent · ${hhmm(at)}`);
  assert.equal(acpPromptNote('busy', at), 'Prompt not sent — a turn is running');
  assert.equal(acpPromptNote('unavailable', at), 'Prompt not sent — control unavailable');
  assert.equal(acpPromptNote(null, at), 'Prompt not sent — try again');
  assert.equal(acpRespondNote('sent'), '', "sent: the card's outcome comes from main's list (review M2)");
  assert.equal(acpRespondNote('unavailable'), 'Response not sent — control unavailable');
  // 710 code review L3: nothing was sent and the card stays open, so the click says so
  for (const s of ['rejected', 'disconnected', null] as const) assert.equal(acpRespondNote(s), 'Response not sent — try again', String(s));
  assert.equal(OUTCOME_TEXT.expired, 'Request expired — response not sent', 'ACP outcomes use the shared words');
});

test('row match: the stored session id, or agent + profile + native id; controlled wins', () => {
  const list = parseAcpList([chan({ handle: '00000000-0000-4000-8000-0000000ac002', authority: 'lost' }), chan(), chan({ handle: '00000000-0000-4000-8000-0000000ac003', session: 9, nativeId: null })]);
  assert.equal(acpFor({ id: 4, agent: 'agy', profileId: 'default', nativeId: 'sess-0001' }, list)?.handle, H);
  assert.equal(acpFor({ id: 9, agent: 'agy' }, list)?.handle, '00000000-0000-4000-8000-0000000ac003');
  for (const r of [{ id: 4, agent: 'claude', profileId: 'default', nativeId: 'sess-0001' }, { id: 4, agent: 'agy', profileId: 'other', nativeId: 'sess-0001' }, { id: 4, agent: 'agy' }])
    assert.equal(acpFor(r, list), null, JSON.stringify(r));
});

test('ownership: controlled = Controlled here; stale or lost = Ownership unavailable; pending, unavailable or unmatched = observation', () => {
  const row = { id: 4, agent: 'agy', profileId: 'default', nativeId: 'sess-0001' };
  const by = (authority: string) => ownershipOf(row, [], [], parseAcpList([chan({ authority })]));
  assert.equal(by('controlled'), 'controlled-here');
  assert.equal(by('stale'), 'control-lost');
  assert.equal(by('lost'), 'control-lost');
  assert.equal(by('pending'), 'observed-externally');
  assert.equal(by('unavailable'), 'observed-externally');
  assert.equal(ownershipOf({ id: 4 }, [], [], parseAcpList([chan()])), 'observed-externally');
});

test('710 code review L1: a controlled channel wins over an unavailable or lost one on the same session, whatever the order', () => {
  const dead = (authority: string, n: number) => chan({ handle: `00000000-0000-4000-8000-0000000ac0${n}0`, authority });
  const row = { id: 4, agent: 'agy', profileId: 'default', nativeId: 'sess-0001' };
  for (const first of ['unavailable', 'lost']) {
    const list = parseAcpList([dead(first, 1), chan()]);
    assert.equal(acpFor(row, list)?.handle, H, first);
    assert.equal(ownershipOf(row, [], [], list), 'controlled-here', first);
  }
  const stale = parseAcpList([dead('unavailable', 1), dead('stale', 2)]);
  assert.equal(acpFor(row, stale)?.authority, 'stale', 'then one not lost (pending or stale)');
});
