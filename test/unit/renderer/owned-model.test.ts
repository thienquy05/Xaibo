// XAIBO-PROD-709 (V1A-T05b; design .handoff/v1a-t05b-design.md with review fixes M3-M5, L2, L6, L7; §6.15.4, mock D-A-14): the renderer's
// Owned controls model. Main's channel list is parsed again (defence in depth): a card without a readable id, kind, action or choices is
// not shown and is counted as not shown; any other unreadable part makes the card Deny only (never a partial card Allow once would
// grant whole). Words are fixed by id (choice labels never come from main). A row matches a channel only by agent codex, profile and
// native id; ownership follows the matched channel like a bound terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTION_TEXT, answersReady, canPrompt, promptLine, cardChoices, CHOICE_LABEL, FIELD_LABEL, identity, ownedFor, OUTCOME_TEXT, parseOwnedList, parseOwnedReply, replyNote,
  SCOPE_TEXT, UNREADABLE, WARNING_TEXT, type OwnedEntry } from '../../../src/renderer/owned/owned-model.ts';
import { ownershipOf } from '../../../src/renderer/status/ownership-view.ts';
import { OWNED_ANSWER_MAX, parseSessionRow } from '../../../src/shared/ipc.ts';

const H = '00000000-0000-4000-8000-0000000b5001', TH = '00000000-0000-4000-8000-00000000b001', C1 = '00000000-0000-4000-8000-0000000c0001', C2 = '00000000-0000-4000-8000-0000000c0002';
const fileCard = (o: Record<string, unknown> = {}) => ({ card: C1, kind: 'permission', action: 'fileChange', outcome: null, fields: { reason: 'Update notes' },
  paths: [{ path: 'CHANGELOG.md', change: 'update' }], choices: [{ choice: 'accept', label: 'Allow once', disabled: false }, { choice: 'decline', label: 'Deny', disabled: false }], ...o });
const inputCard = (o: Record<string, unknown> = {}) => ({ card: C2, kind: 'input', action: 'input', outcome: null, fields: {},
  questions: [{ id: 'q1', header: 'Version', question: 'Which version heading should the notes use?', options: ['1.4.0', 'Unreleased'], other: false, secret: false }],
  choices: [{ choice: 'answer', label: 'Send answers', disabled: false }], ...o });
const entry = (o: Record<string, unknown> = {}) => ({ handle: H, session: TH, title: 'Codex · example-app', profile: 'p-codex', profileLabel: 'Default', state: 'controlled', active: false, prompt: 'idle',
  requests: [fileCard(), inputCard()], visibility: 'Codex Desktop / VS Code visibility not verified for this thread', warnings: [], notice: null, hidden: 0, ...o });
const one = (o: Record<string, unknown> = {}) => parseOwnedList([entry(o)])[0]!;
const ROW = { id: 9, agent: 'codex', profileId: 'p-codex', nativeId: TH };

test('parseOwnedList: main\'s entries as sent; anything else is no list; bounded', () => {
  const e = one();
  assert.deepEqual([e.handle, e.session, e.title, e.profile, e.profileLabel, e.state, e.active, e.hidden, e.notice], [H, TH, 'Codex · example-app', 'p-codex', 'Default', 'controlled', false, 0, null]);
  assert.deepEqual(e.requests.map((c) => [c.card, c.kind, c.action, c.outcome, c.unreadable]), [[C1, 'permission', 'fileChange', null, false], [C2, 'input', 'input', null, false]]);
  assert.deepEqual(e.requests[0]!.paths, [{ path: 'CHANGELOG.md', change: 'update' }]);
  assert.deepEqual(e.requests[1]!.questions?.[0]?.options, ['1.4.0', 'Unreleased']);
  for (const bad of [null, {}, 'x', 7, { channels: [] }]) assert.deepEqual(parseOwnedList(bad), [], JSON.stringify(bad));
  assert.ok(parseOwnedList(Array.from({ length: 64 }, () => entry())).length <= 32, 'bounded');
});

test('parseOwnedList: an entry with a bad handle, state, identity or extra key is dropped', () => {
  for (const o of [{ handle: 'not-a-uuid' }, { state: 'owned' }, { session: 'x' }, { active: 'yes' }, { title: 'x'.repeat(5000) }, { hidden: -1 }, { notice: 7 }, { extra: 1 }, { profile: 7 }, { prompt: 'maybe' }])
    assert.deepEqual(parseOwnedList([entry(o)]), [], JSON.stringify(o).slice(0, 80));
  assert.deepEqual(one({ warnings: ['approvals-never', 'reviewer-not-user', 'full-access', 'surprise'] }).warnings, ['approvals-never', 'reviewer-not-user', 'full-access'], 'unknown warning codes dropped');
});

test('review M4: a card without a readable id, kind, action or choices is not shown and counted; any other unreadable part is Deny only, shown without detail', () => {
  for (const bad of [fileCard({ card: 'x' }), fileCard({ kind: 'approval' }), fileCard({ action: 'exec' }), fileCard({ choices: [{ choice: 'acceptForSession', label: 'x', disabled: false }] }),
    fileCard({ outcome: 'approved' })]) {
    const e = one({ requests: [bad, inputCard()], hidden: 2 });
    assert.deepEqual(e.requests.map((c) => c.card), [C2], JSON.stringify(bad).slice(0, 120));
    assert.equal(e.hidden, 3, 'the unreadable card is counted as not shown');
  }
  for (const bad of [fileCard({ fields: { reason: 7 } }), fileCard({ fields: { surprise: 'x' } }), fileCard({ paths: [{ path: 'a' }] }), fileCard({ extra: true }),
    fileCard({ paths: [{ path: 'CHANGELOG.md', change: 'update' }, { path: 7, change: 'add' }] })]) {
    const c = one({ requests: [bad] }).requests[0]!;
    assert.equal(c.unreadable, true, JSON.stringify(bad).slice(0, 120));
    assert.deepEqual([c.fields, c.paths ?? []], [{}, []], 'no partial detail is shown');
    assert.deepEqual(c.choices.map((x) => [x.choice, x.disabled]), [['accept', UNREADABLE], ['decline', false]], 'Deny only');
  }
  assert.equal(UNREADABLE, 'Request detail unreadable');
  const blind = one({ requests: [inputCard({ questions: [{ id: 'q1' }] })] }).requests[0]!;
  assert.deepEqual([blind.unreadable, blind.choices.map((x) => x.disabled)], [true, [UNREADABLE]], 'an unreadable input card cannot be answered');
});

test('parseOwnedReply: the statuses main answers; anything else is null', () => {
  for (const r of [{ status: 'sent' }, { status: 'requested' }, { status: 'cancelled' }, { status: 'ended' }, { status: 'failed' }, { status: 'expired' }, { status: 'disconnected' },
    { status: 'rejected' }, { status: 'unknown' }, { status: 'refused', reason: 'unavailable' }, { status: 'started', handle: H }])
    assert.deepEqual(parseOwnedReply(r), r, JSON.stringify(r));
  assert.equal(parseOwnedReply({ status: 'list', channels: [entry()] })?.status, 'list');
  for (const r of [null, {}, { status: 'approved' }, { status: 'refused', reason: 'x'.repeat(300) }, { status: 'started', handle: 'x' }, { status: 'sent', extra: 1 }])
    assert.equal(parseOwnedReply(r), null, JSON.stringify(r).slice(0, 60));
});

test('words: fixed by id (labels never from main), outcomes, actions, field labels, scopes, warnings', () => {
  assert.deepEqual(CHOICE_LABEL, { accept: 'Allow once', decline: 'Deny', answer: 'Send answer' });
  assert.deepEqual(OUTCOME_TEXT, { sent: 'Response sent', expired: 'Request expired — response not sent', disconnected: 'Request disconnected — response not sent',
    rejected: 'Response rejected — request no longer current', unknown: 'Response outcome unavailable' });
  assert.deepEqual(ACTION_TEXT, { command: 'Run command', fileChange: 'Edit files', permissions: 'Change permissions' });
  assert.deepEqual(FIELD_LABEL, { command: 'Command', cwd: 'Working directory', reason: 'Reason', kind: 'Kind', grantRoot: 'Folder for the session', host: 'Host', protocol: 'Protocol' });
  assert.deepEqual(SCOPE_TEXT, { command: 'Scope: this command only', fileChange: 'Scope: this change only', permissions: 'Scope: this turn' });
  assert.deepEqual(WARNING_TEXT, { 'approvals-never': 'Codex approves nothing here: approval policy is never', 'reviewer-not-user': 'Approvals are reviewed by Codex, not by you', 'full-access': 'Sandbox: full access' });
  const c = one({ requests: [fileCard({ choices: [{ choice: 'accept', label: 'Approve everything forever', disabled: false }, { choice: 'decline', label: 'Deny', disabled: false }] })] }).requests[0]!;
  assert.deepEqual(cardChoices(c, { armed: true, sending: false, actionable: true }).map((x) => x.label), ['Deny', 'Allow once'], 'Deny first, labels by id');
});

test('review M3, L9: choices stay disabled until armed (300 ms after first render), while sending and without control; the card\'s own reason stays', () => {
  const e = one({ requests: [fileCard({ choices: [{ choice: 'accept', label: 'Allow once', disabled: 'File list unavailable' }, { choice: 'decline', label: 'Deny', disabled: false }] }), inputCard()] });
  const [f, i] = e.requests;
  const ready = { armed: true, sending: false, actionable: true };
  assert.deepEqual(cardChoices(f!, ready).map((x) => [x.choice, x.disabled]), [['decline', false], ['accept', 'File list unavailable']]);
  for (const s of [{ ...ready, armed: false }, { ...ready, sending: true }, { ...ready, actionable: false }])
    assert.ok(cardChoices(f!, s).every((x) => x.disabled !== false), JSON.stringify(s));
  assert.notEqual(cardChoices(i!, ready)[0]!.disabled, false, 'Send answer needs every answer');
  assert.equal(cardChoices(i!, { ...ready, answers: { q1: '1.4.0' } })[0]!.disabled, false);
  const done = one({ requests: [fileCard({ outcome: 'sent' })] }).requests[0]!;
  assert.ok(cardChoices(done, ready).every((x) => x.disabled !== false), 'a resolved card is never answered again');
});

test('canPrompt: control, an idle turn and a known outcome; code review L6: main\'s prompt state survives a remount', () => {
  assert.equal(canPrompt(one(), { sending: false }), null);
  assert.equal(canPrompt(one({ state: 'unavailable' }), { sending: false }), 'Sending needs current control.');
  assert.equal(canPrompt(one({ active: true }), { sending: false }), 'A turn is running. Wait for it or Interrupt.');
  assert.equal(canPrompt(one(), { sending: true }), 'Sending…');
  assert.equal(canPrompt(one({ prompt: 'sending' }), { sending: false }), 'Sending…', 'main is still sending: a remounted region knows');
  assert.equal(canPrompt(one({ prompt: 'unknown' }), { sending: false }), 'Prompt outcome unavailable');
  assert.equal(one().prompt, 'idle');
});

test('review L2: replyNote words every reply; never success from an unknown reply', () => {
  const at = Date.parse('2026-01-01T10:21:00');
  assert.equal(replyNote('prompt', { status: 'sent' }, at), 'Prompt sent · 10:21', 'code review L9: one 24-hour hh:mm format, as the cards');
  assert.equal(replyNote('prompt', { status: 'unknown' }, at), 'Prompt outcome unavailable');
  assert.equal(replyNote('prompt', { status: 'refused', reason: 'unavailable' }, at), 'Prompt not sent — control unavailable');
  assert.equal(replyNote('prompt', { status: 'refused', reason: 'invalid' }, at), 'Prompt not sent — prompt not accepted');
  assert.equal(replyNote('prompt', { status: 'refused', reason: 'agent' }, at), 'Prompt not sent — refused by Codex');
  assert.equal(replyNote('prompt', null, at), 'Prompt not sent — try again');
  assert.equal(replyNote('interrupt', { status: 'requested' }, at), 'Interrupt requested');
  assert.equal(replyNote('interrupt', { status: 'refused', reason: 'unavailable' }, at), 'Interrupt not sent');
  assert.equal(replyNote('end', { status: 'failed' }, at), 'End failed — processes may still be running');
  for (const s of [{ status: 'cancelled' }, { status: 'ended' }, { status: 'refused', reason: 'busy' }] as const) assert.equal(replyNote('end', s, at), '', JSON.stringify(s));
  assert.equal(replyNote('respond', { status: 'cancelled' }, at), '', 'Deny sheet cancelled: nothing changed');
  for (const r of ['unavailable', 'choice', 'answers']) assert.match(replyNote('respond', { status: 'refused', reason: r }, at), /^Response not sent — /, r);
  for (const s of ['sent', 'expired', 'disconnected', 'unknown'] as const) assert.equal(replyNote('respond', { status: s }, at), '', `${s}: the card's outcome comes from main's list only (M3)`);
  assert.equal(replyNote('respond', { status: 'rejected' }, at), '', 'M3: a rejected reply (the 300 ms guard) never says rejected for a current card');
  assert.equal(replyNote('respond', null, at), '', 'a lost reply changes nothing: the list says what happened');
});

test('answersReady: every question answered, options only when no free text, bounded', () => {
  const card = one().requests[1]!;
  assert.equal(answersReady(card, {}), false);
  assert.equal(answersReady(card, { q1: '' }), false);
  assert.equal(answersReady(card, { q1: '2.0.0' }), false, 'not an offered option');
  assert.equal(answersReady(card, { q1: '1.4.0' }), true);
  const o = one({ requests: [inputCard({ questions: [{ id: 'q1', header: 'H', question: 'Q', options: ['a'], other: true, secret: true }] })] }).requests[0]!;
  assert.equal(answersReady(o, { q1: 'free text' }), true, 'other allows free text');
  assert.equal(answersReady(o, { q1: 'x'.repeat(OWNED_ANSWER_MAX + 1) }), false);
  const free = one({ requests: [inputCard({ questions: [{ id: 'q1', header: 'H', question: 'Q', options: [], other: false, secret: false }] })] }).requests[0]!;
  assert.equal(answersReady(free, { q1: 'anything' }), true, 'no options: free text');
  assert.equal(answersReady(one().requests[0]!, { q1: '1.4.0' }), false, 'a permission card takes no answers');
});

test('review L6: identity never repeats Codex', () => {
  assert.equal(identity(one(), { title: 'Release notes draft' }), 'Codex · Default · Release notes draft');
  assert.equal(identity(one(), { title: null }), 'Codex · Default · example-app');
  assert.equal(identity(one(), null), 'Codex · example-app · Default');
});

test('review M5: a row matches by agent codex, profile and native id; the running channel wins', () => {
  const list = parseOwnedList([entry({ state: 'exited', handle: '00000000-0000-4000-8000-0000000b5002' }), entry()]) as OwnedEntry[];
  assert.equal(ownedFor(ROW, list)?.handle, H);
  for (const r of [{ ...ROW, agent: 'claude' }, { ...ROW, nativeId: undefined }, { ...ROW, profileId: 'p-other' }, { ...ROW, profileId: undefined }, { ...ROW, nativeId: '00000000-0000-4000-8000-00000000b002' }])
    assert.equal(ownedFor(r, list), null, JSON.stringify(r));
});

test('ownership: controlled = Controlled here; unavailable or exited (lost) = Ownership unavailable; detached = Detached; starting or unmatched = observation', () => {
  const own = (state: string) => parseOwnedList([entry({ state })]);
  assert.equal(ownershipOf(ROW, [], own('controlled')), 'controlled-here');
  assert.equal(ownershipOf(ROW, [], own('unavailable')), 'control-lost');
  assert.equal(ownershipOf(ROW, [], own('detached')), 'detached', 'our own channel reported notLoaded: authoritative (T05 design)');
  assert.equal(ownershipOf(ROW, [], own('exited')), 'control-lost', 'code review L2 (§6.15.2): a lost channel is Ownership unavailable');
  assert.equal(ownershipOf(ROW, [], own('starting')), 'observed-externally');
  assert.equal(ownershipOf({ ...ROW, profileId: 'p-other' }, [], own('controlled')), 'observed-externally');
  assert.equal(ownershipOf({ id: 9 }, [], own('controlled')), 'observed-externally', 'callers without agent/profile/nativeId are unchanged');
});

test('SessionRow nativeId and profileId: optional, bounded identifiers; anything else fails the row', () => {
  const base = { id: 1, agent: 'codex', entrypoint: null, cwd: null, title: null, origin: null, interactive: null, model: 'm', lastActivity: null, drift: false, compressed: false,
    quarantined: 0, live: null, contextPct: null, costUsd: null, costCoverage: 'unavailable', tokens: null, tokensComplete: false };
  assert.deepEqual([parseSessionRow(base)?.nativeId, parseSessionRow(base)?.profileId], [undefined, undefined]);
  const r = parseSessionRow({ ...base, nativeId: TH, profileId: 'p-codex' });
  assert.deepEqual([r?.nativeId, r?.profileId], [TH, 'p-codex']);
  for (const bad of ['', 'x'.repeat(129), 'a\x00b', 7, null]) {
    assert.equal(parseSessionRow({ ...base, nativeId: bad }), null, `nativeId ${JSON.stringify(bad)}`);
    assert.equal(parseSessionRow({ ...base, profileId: bad }), null, `profileId ${JSON.stringify(bad)}`);
  }
});

test('visual check (mock D-A-14): one prompt line, never two sentences run together', () => {
  const off = 'Sending needs current control.';
  assert.equal(promptLine('Prompt sent · 09:21', 'A turn is running. Wait for it or Interrupt.', ''), 'Prompt sent · 09:21', 'a running turn keeps the sent note');
  assert.equal(promptLine('Prompt sent · 09:22', off, 'A draft'), 'Draft kept. Sending needs current control.', 'control lost: the draft line replaces the note');
  assert.equal(promptLine('', off, ''), off);
  assert.equal(promptLine('', 'A turn is running. Wait for it or Interrupt.', ''), 'A turn is running. Wait for it or Interrupt.');
  assert.equal(promptLine('Prompt not sent — try again', null, 'x'), 'Prompt not sent — try again');
  assert.equal(promptLine('', null, ''), '');
});
