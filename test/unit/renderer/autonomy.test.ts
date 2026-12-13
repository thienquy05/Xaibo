// XAIBO-PROD-658 (V1M-T16c; design §6.14.6/§6.14.7, .handoff/v1m-t16c-design.md v2): Settings -> Autonomy and Mission setup, and the
// Missions list setup notice. The draft round-trips through the service's own parsePolicy; the renderer never copies its ranges. The setup
// commands carry real machine data, so no test asserts their text (design review 6). Server-rendered markup only; flows are in the E2E.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { PRESETS, parsePolicy } from '../../../src/service/missions/policy.ts';
import { draftOf, parseAutonomy, pickPreset, presetLine, problemsToErrors, toPolicy } from '../../../src/renderer/settings/autonomy-view.ts';

const loader = registerHooks({ load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText };
} });
const { AutonomyForm } = await import(new URL('../../../src/renderer/settings/Autonomy.tsx', import.meta.url).href);
const setup = await import(new URL('../../../src/renderer/settings/MissionSetup.tsx', import.meta.url).href);
const { MissionList } = await import(new URL('../../../src/renderer/missions/Missions.tsx', import.meta.url).href);
loader.deregister();

const autonomySrc = readFileSync(new URL('../../../src/renderer/settings/Autonomy.tsx', import.meta.url), 'utf8');
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const ok = (value: unknown) => ({ status: 'ok', value });
const noop = () => {};
const presets = PRESETS;

test('parseAutonomy: the service reply (policy or null, presets) parses; anything else is unavailable', () => {
  const r = parseAutonomy(ok({ ok: true, policy: null, presets }));
  assert.equal(r?.policy, null);
  assert.equal(r?.presets.cautious.workers, 1);
  assert.equal(parseAutonomy(ok({ ok: true, policy: 'x', presets })), null);
  assert.equal(parseAutonomy({ status: 'refused', code: 'unavailable' }), null);
  assert.equal(parseAutonomy(null), null);
});

test('draftOf(null): Balanced selected, presets supply no thresholds; Save needs both thresholds (Required)', () => {
  const d = draftOf(null, presets);
  assert.equal(d.preset, 'balanced');
  assert.deepEqual([d.tokens, d.costUsd, d.workers, d.wallMinutes, d.merge], ['', '', '2', '120', 'small-auto']);
  assert.deepEqual(d.agents, ['claude-code']);
  const r = toPolicy(d);
  assert.equal(r.ok, false);
  assert.deepEqual(!r.ok && r.errors, { tokens: 'Required.', costUsd: 'Required.' });
});

test('toPolicy: a complete draft passes the service parsePolicy exactly (schema, preset, every field)', () => {
  const r = toPolicy({ ...draftOf(null, presets), tokens: '120000', costUsd: '30' });
  assert.ok(r.ok);
  const p = parsePolicy(r.ok ? r.policy : null);
  assert.ok(p.ok, JSON.stringify(p));
  assert.equal(r.ok && r.policy.preset, 'balanced');
  assert.equal(r.ok && r.policy.tokens, 120000);
});

test('pickPreset: only workers, wall time and merge change; Advanced edits and thresholds are kept (DD3-08)', () => {
  const d = pickPreset({ ...draftOf(null, presets), retries: '0', tokens: '5', costUsd: '2' }, 'cautious', presets);
  assert.deepEqual([d.preset, d.workers, d.wallMinutes, d.merge, d.retries, d.tokens, d.costUsd], ['cautious', '1', '60', 'pr-only', '0', '5', '2']);
});

test('numbers (design review 4): empty or blank is Required; a comma or text is not a number; ranges are the service\'s', () => {
  const base = { ...draftOf(null, presets), tokens: '120000', costUsd: '30' };
  const e = (o: Record<string, unknown>) => { const r = toPolicy({ ...base, ...o }); return r.ok ? null : r.errors; };
  assert.deepEqual(e({ tokens: ' ' }), { tokens: 'Required.' });
  assert.match(e({ tokens: '120,000' })!.tokens!, /digits only/);
  assert.match(e({ workers: '12abc' })!.workers!, /number/);
  const r = toPolicy({ ...base, workers: '1.5' });
  assert.ok(r.ok && r.policy.workers === 1.5, 'the service decides the range and integer rule');
});

test('rows (design review 5): sensitive paths drop empty lines; arguments drop only a trailing empty line; duplicate routing tags are an error', () => {
  const base = { ...draftOf(null, presets), tokens: '1', costUsd: '1' };
  const r = toPolicy({ ...base, sensitivePaths: 'a/\n\n  b/  \n', checks: [{ executable: 'npm', args: 'run\n\ntest\n', cwd: '.', timeout: '600' }] });
  assert.ok(r.ok);
  assert.deepEqual(r.ok && r.policy.sensitivePaths, ['a/', 'b/']);
  assert.deepEqual(r.ok && r.policy.requiredChecks, [{ executable: 'npm', args: ['run', '', 'test'], cwd: '.', timeoutSec: 600 }]);
  const dup = toPolicy({ ...base, routing: [{ tag: 'ui', agent: 'claude-code' }, { tag: 'ui', agent: 'claude-code' }] });
  assert.ok(!dup.ok && /once/.test(dup.errors.routing!));
  const t = toPolicy({ ...base, checks: [{ executable: '', args: '', cwd: '.', timeout: 'x' }] });
  assert.ok(!t.ok && t.errors['check.0.executable'] && t.errors['check.0.timeout']);
});

test('agents (design review 9): a stored Codex or agy entry is dropped from the draft (only narrows)', () => {
  const stored = parsePolicy({ ...presets.balanced, tokens: 1, costUsd: 1 });
  assert.ok(stored.ok);
  const d = draftOf({ ...(stored.ok ? stored.policy : presets.balanced), agents: ['claude-code', 'codex'] } as never, presets);
  assert.deepEqual(d.agents, ['claude-code']);
});

test('problemsToErrors (design review 3): field and group problems map to their ids; unknown or missing at goes to one section line', () => {
  const r = problemsToErrors([{ code: 'invalid', at: 'workers' }, { code: 'invalid', at: 'attempt.turns' }, { code: 'invalid', at: 'requiredChecks' }, { code: 'unknown-field', at: 'zzz' }, { code: 'invalid' }]);
  assert.deepEqual(Object.keys(r.fields).sort(), ['attempt.turns', 'requiredChecks', 'workers']);
  assert.ok(r.section && r.section.length > 0);
  assert.equal(problemsToErrors([{ code: 'limit-missing', at: 'tokens' }]).fields.tokens, 'Required.');
});

test('presetLine: one line per card from the preset values', () => {
  assert.equal(presetLine('cautious', presets.cautious), 'Cautious · 1 worker · 1 h · PR only');
  assert.equal(presetLine('balanced', presets.balanced), 'Balanced · 2 workers · 2 h · Small merges');
  assert.equal(presetLine('overnight', presets.overnight), 'Overnight · 2 workers · 8 h · Small merges');
});

const form = (o: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(AutonomyForm, { draft: { ...draftOf(null, presets), tokens: '120000', costUsd: '30' }, presets, errors: {}, section: null,
  busy: false, note: '', readOnly: false, onChange: noop, onPreset: noop, onSave: noop, ...o }));
test('AutonomyForm: presets in a fieldset, the PR-only helper, thresholds, collapsed Advanced, disabled agents with reasons, the consequence line before Save', () => {
  const html = form(), t = text(html);
  assert.match(html, /<fieldset[^>]*><legend>Preset<\/legend>/);
  for (const w of ['Cautious · 1 worker · 1 h · PR only', 'This version prepares local PRs only; nothing merges.', 'Token threshold', 'Cost threshold', 'digits only',
    'Advanced', 'Codex', 'agy', 'Required checks', 'Routing', 'Off: missions cannot run', 'Lower limits apply to running missions at once; higher limits apply to future runs only.']) assert.ok(t.includes(w), w);
  assert.match(html, /<details[^>]*><summary>Advanced<\/summary>/);
  assert.match(html, /<input type="checkbox"[^>]*disabled=""[^>]*>[^<]*Codex/);
  assert.ok(t.indexOf('Lower limits apply') < t.indexOf('Save'), 'consequences shown before Save');
  assert.ok(!t.includes('Copy'));
});

test('AutonomyForm: a field error is tied to its input; a group error to its fieldset; the section error has its own line', () => {
  const html = form({ errors: { tokens: 'Required.', requiredChecks: 'Not valid.' }, section: "Couldn't save; try fewer or shorter entries." });
  assert.match(html, /aria-invalid="true"[^>]*aria-describedby="[^"]*autonomy-tokens-error/);
  assert.match(html, /id="autonomy-tokens-error"[^>]*>Required\./);
  assert.match(html, /id="autonomy-requiredChecks-error"[^>]*>Not valid\./);
  assert.ok(html.includes('Couldn&#x27;t save; try fewer or shorter entries.'));
});

const status = (o: Record<string, unknown> = {}) => ({ state: 'needs-setup', problems: [], preview: true, factsReason: 'no-supervisor', commands: { setup: ['echo one'], removal: ['echo two'] }, containment: 'none', containmentAt: null, ...o });
test('parseSetup and the setup words: states, problems as data when unknown, containment line, notice only for actionable states (design review 7)', () => {
  assert.equal(setup.parseSetup(ok(status()))?.state, 'needs-setup');
  assert.equal(setup.parseSetup(ok(status({ state: 'weird' }))), null);
  assert.equal(setup.parseSetup(ok(status({ containment: 'maybe' }))), null);
  assert.equal(setup.parseSetup({ status: 'refused', code: 'unavailable' }), null);
  assert.equal(setup.stateText('admitted'), 'Ready');
  assert.equal(setup.stateText('needs-baseline'), 'Users created; record the baseline');
  assert.equal(setup.problemText('zzz-code'), 'zzz-code');
  assert.equal(setup.problemText('linux-unsupported'), 'Unavailable on Linux: no check containment'); // XAIBO-PROD-790 (decision D)
  assert.equal(setup.containmentText('none', null), 'Not run');
  assert.match(setup.containmentText('stale', 1), /Out of date/);
  assert.deepEqual(['unavailable', 'needs-setup', 'needs-baseline', 'problems', 'admitted'].map(setup.needsNotice), [false, true, true, true, false]);
});

test('action results: baseline and containment outcomes in words; a cancel says nothing changed', () => {
  assert.equal(setup.baselineText({ status: 'cancelled' }), 'Cancelled. Nothing was recorded.');
  assert.match(setup.baselineText({ status: 'refused', code: 'needs-setup' }), /needs-setup/);
  assert.equal(setup.containmentResultText({ status: 'cancelled' }), 'Cancelled. The previous result is kept.');
  assert.equal(setup.containmentResultText(ok({ ok: true, controls: [], positive: true })), 'Containment check passed.');
  assert.match(setup.containmentResultText(ok({ ok: false, code: 'record', controls: [], positive: false })), /failed \(record\)/);
  assert.equal(setup.containmentResultText('junk'), 'Result unavailable.');
});

test('SetupView: state, containment line, commands in read-only scrollable blocks (no Copy), Record baseline only when the users need one', () => {
  const v = (o: Record<string, unknown>, extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(setup.SetupView, { status: setup.parseSetup(ok(status(o))), busy: false, note: '', onRecheck: noop, onBaseline: noop, onContainment: noop, ...extra }));
  const html = v({}), t = text(html);
  assert.match(html, /<h2 id="mission-setup-heading" tabindex="-1">Mission setup<\/h2>/);
  for (const w of ['Not set up', 'Containment check', 'Not run', 'Setup commands', 'Removal commands', 'Recheck', 'Run containment check']) assert.ok(t.includes(w), w);
  assert.match(html, /<pre[^>]*tabindex="0"/);
  assert.ok(!t.includes('Copy') && !t.includes('Record baseline'));
  assert.ok(text(v({ state: 'needs-baseline' })).includes('Record baseline'));
  const busy = v({}, { busy: true });
  assert.ok((busy.match(/disabled=""/g) ?? []).length >= 2, 'actions disabled while one runs');
  // XAIBO-PROD-796 (L05c-F4): Linux has no check containment, so no Run containment check
  const linux = text(v({ state: 'unavailable', problems: ['linux-unsupported'], commands: null }));
  assert.ok(linux.includes('Unavailable on Linux: no check containment') && !linux.includes('Run containment check'));
});

test('MissionList: Setup incomplete with Open setup when the setup needs the owner; nothing for unavailable or unknown', () => {
  const l = (s: string | null) => renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 0, next: null, items: [] }, query: '', filter: 'all', onQuery: noop, onFilter: noop, onOpen: noop, onMore: noop, onRetry: noop, setup: s, onOpenSetup: noop }));
  assert.match(text(l('needs-setup')), /Setup incomplete · Open setup/);
  assert.match(l('needs-setup'), /<a [^>]*href="#settings"[^>]*>Open setup<\/a>/);
  assert.ok(!text(l('unavailable')).includes('Setup incomplete'));
  assert.ok(!text(l(null)).includes('Setup incomplete'));
});

test('XAIBO-PROD-658 reviews: routes to a disabled agent read and save as Claude Code (security L1); merge/transport problems go to the section line (code L4); plan codes have words', () => {
  const stored = parsePolicy({ ...presets.balanced, tokens: 1, costUsd: 1 });
  assert.ok(stored.ok);
  const d = draftOf({ ...(stored.ok ? stored.policy : presets.balanced), routing: { ui: 'codex' } } as never, presets);
  assert.deepEqual(d.routing, [{ tag: 'ui', agent: 'claude-code' }]);
  const r = toPolicy({ ...d, routing: [{ tag: 'ui', agent: 'agy' }] });
  assert.ok(r.ok && r.policy.routing.ui === 'claude-code');
  const m = problemsToErrors([{ code: 'invalid', at: 'merge' }, { code: 'invalid', at: 'providerTransport' }]);
  assert.deepEqual(m.fields, {});
  assert.ok(m.section);
  assert.notEqual(setup.problemText('claude-missing'), 'claude-missing');
  assert.notEqual(setup.problemText('no-launcher'), 'no-launcher');
});

test('XAIBO-PROD-658 code review: the section error is announced (polite region), Not saved yet sits inside the section, fields are disabled while saving, numeric input mode only on numbers', () => {
  const html = form({ section: 'Save result unavailable.', configured: false, draft: { ...draftOf(null, presets), checks: [{ executable: 'npm', args: '', cwd: '.', timeout: '600' }] } });
  assert.match(html, /aria-live="polite"[^>]*>Save result unavailable\.</);
  const sec = html.slice(html.indexOf('<section'));
  assert.ok(sec.includes('Not saved yet: missions cannot be approved until both thresholds are saved.'));
  assert.ok(!/id="autonomy-check\.0\.executable"[^>]*inputmode/i.test(html) && !/inputmode="decimal"[^>]*id="autonomy-check\.0\.executable"/i.test(html));
  assert.match(html, /id="autonomy-tokens"[^>]*inputMode="decimal"|inputMode="decimal"[^>]*id="autonomy-tokens"|id="autonomy-tokens"[^>]*inputmode="decimal"/);
  assert.match(form({ busy: true }), /<fieldset class="x-aform" disabled=""/);
});

test('XAIBO-PROD-658 re-review: the save lock is an unnamed wrapper (role none); errors are focused after the commit that re-enables the form (E2E-found)', () => {
  assert.match(form(), /<fieldset class="x-aform"[^>]*role="none"/);
  assert.ok(autonomySrc.includes('setFocusTick'), 'focus runs from an effect after the render, not a frame that can precede it');
});
