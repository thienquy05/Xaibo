// XAIBO-PROD-659 (V1M-T16d; design §6.14.3, D-M-15, .handoff/v1m-t16d-design.md v2): the New mission intake. Owner-authored documents only;
// the renderer sends a slug and the service's intake ids; questions and defaults are decided one by one; Approve inputs creates a draft that
// grants nothing. Repository text renders as text with controls made visible. Server-rendered markup only; flows are in the E2E.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { lockText } from '../../../src/renderer/missions/model.ts';

const loader = registerHooks({ load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText };
} });
const intake = await import(new URL('../../../src/renderer/missions/Intake.tsx', import.meta.url).href);
const { MissionList } = await import(new URL('../../../src/renderer/missions/Missions.tsx', import.meta.url).href);
loader.deregister();

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const ok = (value: unknown) => ({ status: 'ok', value });
const noop = () => {};
const RLO = String.fromCodePoint(0x202e);
const reviewReply = (o: Record<string, unknown> = {}) => ok({ ok: true, reviewedDigest: 'e'.repeat(64), locks: [{ code: 'unanswered', at: 'q1' }, { code: 'unresolved-default', at: 'q2' }], locksTotal: 70,
  tasks: [{ id: 't1', role: 'code', tier: 'small', dispatchable: true }, { id: 't2', role: 'research', tier: 'small', dispatchable: false }],
  questions: [{ id: 'q1', blocking: true, hasDefault: false, decided: null }, { id: 'q2', blocking: false, hasDefault: true, decided: null }], lengths: { prd: 1, plan: 1, tasks: 1 }, ...o });
const questionsReply = ok({ ok: true, total: 2, next: null, items: [
  { id: 'q1', text: 'Tabs <b>or</b> spaces?' + RLO, blocking: true, default: null, decided: null, decision: null },
  { id: 'q2', text: 'Keep labels?', blocking: false, default: 'Yes', decided: null, decision: null }] });

test('slug check: lowercase letters, digits and hyphens, up to 58', () => {
  assert.ok(intake.SLUG.test('nav-polish'));
  for (const bad of ['', 'Nav', '-x', 'a b', 'x'.repeat(59), 'a/b']) assert.ok(!intake.SLUG.test(bad), bad);
});

test('parseOpen / openText: ok, cancelled, refusals in words (busy is the picker); malformed is unavailable', () => {
  assert.deepEqual(intake.parseOpen(ok({ ok: true, intakeId: '00000000-0000-4000-8000-000000000001', slug: 'nav', repoKey: '/x/.git', reviewedDigest: 'e'.repeat(64) })),
    { kind: 'ok', intakeId: '00000000-0000-4000-8000-000000000001', slug: 'nav' });
  assert.deepEqual(intake.parseOpen({ status: 'cancelled' }), { kind: 'cancelled' });
  assert.equal(intake.openText({ status: 'cancelled' }), 'No folder chosen.');
  assert.equal(intake.openText({ status: 'refused', code: 'not-repository' }), 'That folder is not a Git repository root.');
  assert.equal(intake.openText({ status: 'refused', code: 'busy' }), 'A folder picker is already open.');
  assert.match(intake.openText({ status: 'refused', code: 'missing' }), /write prd\.md, plan\.md and tasks\.json first/);
  assert.equal(intake.parseOpen(ok({ ok: true, intakeId: 'not a uuid', slug: 'nav' })), null);
  assert.equal(intake.openText('junk'), 'Result unavailable.');
});

test('lockText (design review 4): intake blockers in words; an owner-written at part shows controls visibly', () => {
  assert.equal(lockText('unanswered:q1'), 'Answer question (q1)');
  assert.match(lockText('unresolved-default:q2'), /default/);
  assert.match(lockText('sensitive:aws-key'), /secret/);
  assert.equal(lockText('not-found'), 'This intake was closed. Start again');
  assert.ok(lockText('unanswered:q' + RLO).includes('u202E') && !lockText('unanswered:q' + RLO).includes(RLO));
});

test('parseReview and parseQuestions: locks as code:at, counts, a task summary; questions with defaults and decisions; malformed is unavailable', () => {
  const r = intake.parseReview(reviewReply());
  assert.deepEqual(r?.locks, ['unanswered:q1', 'unresolved-default:q2']);
  assert.equal(r?.locksTotal, 70);
  assert.deepEqual([r?.tasks, r?.research], [2, 1]);
  assert.equal(intake.parseReview(reviewReply({ locks: 'x' })), null);
  const q = intake.parseQuestions(questionsReply);
  assert.equal(q?.items[1]?.default, 'Yes');
  assert.equal(intake.parseQuestions(ok({ ok: true, total: 1, next: null, items: [{ id: 'q1' }] })), null);
});

test('approveResult (design review 6): ok with a valid run id; changed, locked, closed and unknown kept apart', () => {
  assert.deepEqual(intake.approveResult(ok({ ok: true, runId: 'run-1' })), { kind: 'ok', runId: 'run-1' });
  assert.equal(intake.approveResult(ok({ ok: true, runId: 'a b' })).kind, 'unknown');
  assert.equal(intake.approveResult({ status: 'refused', code: 'changed' }).kind, 'changed');
  assert.equal(intake.approveResult({ status: 'locked', locks: ['unanswered:q1'] }).kind, 'locked');
  assert.equal(intake.approveResult({ status: 'refused', code: 'not-found' }).kind, 'closed');
  assert.deepEqual(intake.approveResult('junk'), { kind: 'unknown', note: 'Outcome unknown; check Missions.' });
});

test('IntakeStart: name field (maxLength 58), one documents helper, Choose repository, the rule only as an error', () => {
  const html = renderToStaticMarkup(createElement(intake.IntakeStart, { slug: 'nav', error: null, busy: false, note: '', onSlug: noop, onChoose: noop, onBack: noop }));
  const t = text(html);
  assert.match(html, /<h1 id="intake-heading" tabindex="-1">New mission<\/h1>/);
  assert.match(html, /maxLength="58"|maxlength="58"/);
  assert.ok(t.includes('Write docs/missions/nav/prd.md, plan.md and tasks.json in the repository first.'));
  assert.ok(t.includes('Choose repository'));
  assert.ok(!t.includes('Lowercase'));
  const err = renderToStaticMarkup(createElement(intake.IntakeStart, { slug: 'Nav', error: 'Use lowercase letters, digits and hyphens.', busy: false, note: '', onSlug: noop, onChoose: noop, onBack: noop }));
  assert.match(err, /aria-invalid="true"/);
  assert.ok(text(err).includes('Use lowercase letters, digits and hyphens.'));
});

test('IntakeReview: questions as text (markup and controls literal), Accept default only with a default (no bulk), blockers with N more, Approve inputs disabled with one reason line, no previews or repository path', () => {
  const html = renderToStaticMarkup(createElement(intake.IntakeReview, { slug: 'nav', review: intake.parseReview(reviewReply()), questions: intake.parseQuestions(questionsReply), drafts: {}, errors: {}, busy: false, note: '',
    onDraft: noop, onAnswer: noop, onDefault: noop, onApprove: noop, onRecheck: noop, onCancel: noop, onMore: noop }));
  const t = text(html);
  assert.match(html, /<h1 id="intake-review-heading" tabindex="-1">New mission · nav<\/h1>/);
  assert.ok(html.includes('Tabs &lt;b&gt;or&lt;/b&gt; spaces?') && !html.includes('<b>or</b>'));
  assert.ok(t.includes('u202E') && !html.includes(RLO));
  assert.equal((html.match(/>Accept default</g) ?? []).length, 1);
  assert.ok(!/accept all/i.test(t));
  assert.ok(t.includes('Blocking') && t.includes('Default: Yes') && t.includes('and 68 more'));
  assert.ok(t.includes('2 tasks') && t.includes('1 research task cannot run in this version'));
  assert.match(html, /<button type="button" class="x-btn x-btn-primary" disabled="">Approve inputs<\/button>/);
  assert.ok(t.includes('Answer question (q1)'));
  assert.match(html, /<textarea[^>]*maxLength="2000"|<textarea[^>]*maxlength="2000"/);
  assert.ok(!t.includes('/x/.git') && !t.includes('PRD'));
  const clear = renderToStaticMarkup(createElement(intake.IntakeReview, { slug: 'nav', review: intake.parseReview(reviewReply({ locks: [], locksTotal: 0 })), questions: intake.parseQuestions(questionsReply), drafts: {}, errors: {}, busy: false, note: '',
    onDraft: noop, onAnswer: noop, onDefault: noop, onApprove: noop, onRecheck: noop, onCancel: noop, onMore: noop }));
  assert.match(clear, /<button type="button" class="x-btn x-btn-primary">Approve inputs<\/button>/);
  const busy = renderToStaticMarkup(createElement(intake.IntakeReview, { slug: 'nav', review: intake.parseReview(reviewReply({ locks: [], locksTotal: 0 })), questions: intake.parseQuestions(questionsReply), drafts: {}, errors: {}, busy: true, note: '',
    onDraft: noop, onAnswer: noop, onDefault: noop, onApprove: noop, onRecheck: noop, onCancel: noop, onMore: noop }));
  assert.match(busy, /disabled=""[^>]*>Approve inputs/);
  assert.match(busy, /disabled=""[^>]*>Accept default/);
});

test('MissionList: a New mission button in the header', () => {
  const html = renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 0, next: null, items: [] }, query: '', filter: 'all', onQuery: noop, onFilter: noop, onOpen: noop, onMore: noop, onRetry: noop, onNew: noop }));
  assert.match(html, />New mission<\/button>/);
});

const reviewProps = (o: Record<string, unknown> = {}) => ({ slug: 'nav', review: intake.parseReview(reviewReply({ locks: [], locksTotal: 0 })), questions: intake.parseQuestions(questionsReply), drafts: {}, errors: {}, busy: false, note: '',
  onDraft: noop, onAnswer: noop, onDefault: noop, onApprove: noop, onRecheck: noop, onCancel: noop, onMore: noop, ...o });
test('XAIBO-PROD-659 reviews: a failed document check shows its reason and blocks Approve; unavailable questions block Approve (security note 4)', () => {
  const failed = renderToStaticMarkup(createElement(intake.IntakeReview, reviewProps({ review: null, reviewError: lockText('missing') })));
  assert.ok(text(failed).includes('Documents unavailable: A mission document is missing'));
  assert.ok(!text(failed).includes('Checking the documents'));
  assert.match(failed, /disabled=""[^>]*>Approve inputs/);
  const noQs = renderToStaticMarkup(createElement(intake.IntakeReview, reviewProps({ questions: null })));
  assert.match(noQs, /disabled=""[^>]*>Approve inputs/);
});

test('XAIBO-PROD-659 code review 6: question text and defaults keep line breaks as layout; other controls stay visible', () => {
  const q = ok({ ok: true, total: 1, next: null, items: [{ id: 'q1', text: 'line one\nline two' + RLO, blocking: false, default: 'a\nb', decided: null, decision: null }] });
  const html = renderToStaticMarkup(createElement(intake.IntakeReview, reviewProps({ questions: intake.parseQuestions(q) })));
  assert.ok(html.includes('line one\nline two') && !html.includes('x0A'));
  assert.ok(html.includes('u202E') && !html.includes(RLO));
});

test('XAIBO-PROD-659 code review 7: answer refusals in answer words', () => {
  assert.equal(intake.answerError('control-char'), 'This answer contains control characters.');
  assert.match(intake.answerError('sensitive'), /answer looks like it contains a secret/);
  assert.match(intake.answerError('invalid'), /up to 2000 characters/);
});

test('XAIBO-PROD-659 security note 3: Back is disabled while a folder pick is pending', () => {
  const html = renderToStaticMarkup(createElement(intake.IntakeStart, { slug: 'nav', error: null, busy: true, note: '', onSlug: noop, onChoose: noop, onBack: noop }));
  assert.match(html, /<a class="x-back"[^>]*aria-disabled="true"/);
});

test('XAIBO-PROD-659 code review 3: a reload reads question pages until it has at least as many as were loaded', async () => {
  const page = (cursor: number) => ok({ ok: true, total: 30, next: cursor + 25 < 30 ? cursor + 25 : null,
    items: Array.from({ length: Math.min(25, 30 - cursor) }, (_, i) => ({ id: 'q' + (cursor + i), text: 't', blocking: false, default: null, decided: null, decision: null })) });
  const asked: number[] = [];
  const call = async (r: unknown) => { const c = (r as { cursor: number }).cursor; asked.push(c); return page(c); };
  const all = await intake.loadQuestions(call, '00000000-0000-4000-8000-000000000001', 30);
  assert.equal(all?.items.length, 30);
  assert.deepEqual(asked, [0, 25]);
  asked.length = 0;
  assert.equal((await intake.loadQuestions(call, '00000000-0000-4000-8000-000000000001', 0))?.items.length, 25);
  assert.deepEqual(asked, [0]);
});

const intakeSrc = readFileSync(new URL('../../../src/renderer/missions/Intake.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../../src/renderer/styles/tokens.css', import.meta.url), 'utf8');
test('XAIBO-PROD-659 re-review: definite approve refusals are refused, ambiguous ones unknown; the unknown guard lives in closed(); a late pick is closed; defaults and answers keep line breaks', () => {
  const r = intake.approveResult({ status: 'refused', code: 'tasks-invalid' });
  assert.equal(r.kind, 'refused');
  assert.equal(r.note, 'tasks.json is not valid.');
  assert.equal(intake.approveResult({ status: 'refused', code: 'failed' }).kind, 'unknown');
  const closedFn = intakeSrc.slice(intakeSrc.indexOf('const closed = '), intakeSrc.indexOf('const closed = ') + 400);
  assert.ok(closedFn.includes('unknown.current'), 'every not-found path honours an unknown approve');
  assert.ok(intakeSrc.includes('alive.current'), 'a pick finishing after the flow is left is closed');
  assert.match(css, /\.x-qtext-hint\s*\{[^}]*white-space:\s*pre-wrap/);
});

// Gate M round 1 (XAIBO-PROD-684, Codex f1/f2): question ids are repository text; saves count only on the service's ok reply
test('GM-5 f1: question ids naming Object.prototype members (constructor, toString) render empty drafts with no error and no crash', () => {
  const qs = { total: 2, next: null, items: ['constructor', 'toString'].map((id) => ({ id, text: 'Q', blocking: false, default: null, decided: null, decision: null })) };
  const html = renderToStaticMarkup(createElement(intake.IntakeReview, { slug: 'm1', review: { locks: [], locksTotal: 0, tasks: 1, research: 0 }, questions: qs, drafts: {}, errors: {}, busy: false, note: '',
    onDraft: noop, onAnswer: noop, onDefault: noop, onApprove: noop, onRecheck: noop, onCancel: noop, onMore: noop }));
  assert.ok(!html.includes('aria-invalid'), 'no inherited error marks the field invalid');
  assert.ok(!html.includes('function'), 'no inherited function rendered');
  assert.equal(intake.own({}, 'constructor'), undefined);
  assert.equal(intake.own({ constructor: 'mine' }, 'constructor'), 'mine');
});

test('GM-5 f2: saveOutcome is ok only for the service ok reply; clearSent keeps text typed while the save was pending', () => {
  assert.equal(intake.saveOutcome(ok({ ok: true })), 'ok');
  assert.equal(intake.saveOutcome(null), 'unknown', 'a lost reply is not a save');
  assert.equal(intake.saveOutcome(ok({})), 'unknown', 'a malformed reply is not a save');
  assert.equal(intake.saveOutcome({ status: 'refused', code: 'locked' }), 'locked');
  assert.deepEqual(intake.clearSent({ q: 'a', r: 'b' }, 'q', 'a'), { r: 'b' });
  assert.deepEqual(intake.clearSent({ q: 'a more' }, 'q', 'a'), { q: 'a more' }, 'typed after sending: kept');
  assert.deepEqual(intake.clearSent({}, 'constructor', ''), {});
});

test('GM-5 review: a refusal main or the transport gives without the service answering is unknown, never a definite refusal; a __proto__ id renders', () => {
  for (const code of ['timeout', 'unavailable', 'restart', 'exit', 'busy', 'failed']) assert.equal(intake.saveOutcome({ status: 'refused', code }), 'unknown', code);
  assert.equal(intake.saveOutcome({ status: 'refused', code: 'control-char' }), 'control-char');
  const qs = { total: 1, next: null, items: [{ id: '__proto__', text: 'Q', blocking: false, default: null, decided: null, decision: null }] };
  const html = renderToStaticMarkup(createElement(intake.IntakeReview, { slug: 'm1', review: { locks: [], locksTotal: 0, tasks: 1, research: 0 }, questions: qs, drafts: {}, errors: {}, busy: false, note: '',
    onDraft: noop, onAnswer: noop, onDefault: noop, onApprove: noop, onRecheck: noop, onCancel: noop, onMore: noop }));
  assert.ok(!html.includes('aria-invalid'));
});
