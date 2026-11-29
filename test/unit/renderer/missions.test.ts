// XAIBO-PROD-656 (V1M-T16a; design §6.14, owner-approved mock 2026-11-29, D-M-23): the Missions renderer model and pages.
// main's replies are re-validated here (malformed or oversized = unavailable, never empty); every word for states, spend,
// owner actions, evidence and Stop results is honest about coverage. Server-rendered markup only; flows are in the E2E.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { filterItems, liveRuns, needText, parseAudit, parseList, parseSlice, parseTasks, parseView, spendText, stateLabel, stopText } from '../../../src/renderer/missions/model.ts';

const loader = registerHooks({ load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText };
} });
const { MissionList, MissionPage, RunStrip } = await import(new URL('../../../src/renderer/missions/Missions.tsx', import.meta.url).href);
loader.deregister();

const ok = (value: unknown) => ({ status: 'ok', value });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
type Cov = 'full' | 'partial' | 'unavailable';
const spend = (usd: number | null, coverage: Cov, limitUsd: number | null = 30) => ({ usd, coverage, limitUsd });
const item = (o: Record<string, unknown> = {}) => ({ runId: 'run-1', slug: 'nav-polish', state: 'paused', needsYou: 3, tasks: 4, prepared: 1, spend: spend(18.4, 'partial'), ...o });
const view = (o: Record<string, unknown> = {}) => ({ ok: true, slug: 'nav-polish', state: 'paused', pauseReason: 'coverage', actions: { approve: false, stop: true, resume: true },
  summary: { prepared: 1, needsYou: 3, blocked: 1, spend: { usd: 18.4, coverage: 'partial', tokens: 72000, unpriced: 1, limitUsd: 30, limitTokens: 120000 } },
  needs: [{ kind: 'restore-coverage', taskId: null }, { kind: 'review-pr', taskId: null }, { kind: 'resolve-escalation', taskId: 'focus-trap' }], needsTotal: 3,
  details: { escalations: 1, packages: 0 }, ...o });

test('state labels: every run state has words; an unknown state never reads as a known one', () => {
  assert.equal(stateLabel('draft'), 'Awaiting approval');
  assert.equal(stateLabel('completed'), 'Done');
  assert.equal(stateLabel('stopping'), 'Stopping');
  assert.equal(stateLabel('failed'), 'Failed');
  assert.equal(stateLabel('weird'), 'Unknown state');
});

test('parseList: a valid page parses; refusals, wrong shapes, oversized pages and bad strings are unavailable (null)', () => {
  const p = parseList(ok({ ok: true, total: 2, next: null, items: [item(), item({ runId: 'run-2', slug: null, state: 'running' })] }));
  assert.equal(p?.total, 2);
  assert.equal(p?.items[1]?.slug, null);
  assert.equal(parseList({ status: 'refused', code: 'unavailable' }), null);
  assert.equal(parseList(ok({ ok: true, total: 1, next: null, items: [item({ needsYou: -1 })] })), null);
  assert.equal(parseList(ok({ ok: true, total: 1, next: null, items: [item({ runId: 'x'.repeat(129) })] })), null);
  assert.equal(parseList(ok({ ok: true, total: 51, next: 3, items: Array.from({ length: 51 }, () => item()) })), null);
  assert.equal(parseList(ok({ ok: true, total: 1, next: null, items: [item({ spend: spend(1, 'maybe' as Cov) })] })), null);
  assert.equal(parseList(null), null);
});

test('parseView / parseTasks / parseAudit / parseSlice: valid shapes parse, anything else is unavailable', () => {
  assert.equal(parseView(ok(view()))?.needs.length, 3);
  assert.equal(parseView(ok(view({ needs: [{ kind: 'hack', taskId: null }] }))), null);
  assert.equal(parseView(ok(view({ summary: { prepared: 1, needsYou: 'x', blocked: 0, spend: view().summary.spend } }))), null);
  const t = parseTasks(ok({ ok: true, total: 1, next: null, items: [{ id: 'T1', role: 'code', tier: 'small', state: 'verified', deps: ['T0'], evidence: 'current' }] }));
  assert.equal(t?.items[0]?.evidence, 'current');
  assert.equal(parseTasks(ok({ ok: true, total: 1, next: null, items: [{ id: 'T1', role: 'code', tier: 'small', state: 'verified', deps: [], evidence: 'verified' }] })), null);
  const a = parseAudit(ok({ ok: true, next: 7, items: [{ seq: 7, at: 1_800_000_000_000, kind: 'run', subject: 'run-1', from: 'draft', to: 'approved', actor: 'owner' }] }));
  assert.equal(a?.next, 7);
  assert.equal(parseAudit(ok({ ok: true, next: null, items: [{ seq: 'a' }] })), null);
  const s = parseSlice(ok({ ok: true, text: '# PRD <b>x</b>', offset: 0, next: null, total: 14 }));
  assert.equal(s?.text, '# PRD <b>x</b>');
  assert.equal(parseSlice(ok({ ok: true, text: 'x'.repeat(16 * 1024 + 1), offset: 0, next: null, total: 1 })), null);
});

test('spendText: honest subtotal and unavailable wording; a draft is Not started, never zero', () => {
  assert.equal(spendText(spend(18.4, 'partial'), 'paused'), '~$18.40 subtotal / $30 · total unavailable');
  assert.equal(spendText(spend(4.1, 'full', 20), 'running'), '~$4.10 / $20');
  assert.equal(spendText(spend(null, 'unavailable', 20), 'running'), 'Spend unavailable / $20');
  assert.equal(spendText(spend(null, 'unavailable', null), 'draft'), 'Not started');
  assert.equal(spendText(spend(0.001, 'full', null), 'completed'), '~$<0.01');
});

test('needText: the four owner actions keep their design names and name the task when there is one', () => {
  assert.deepEqual(needText({ kind: 'restore-coverage', taskId: null }), { line: 'A price is missing: spend total unavailable', action: 'Restore coverage' });
  assert.deepEqual(needText({ kind: 'resolve-escalation', taskId: 'focus-trap' }), { line: 'Escalated: focus-trap', action: 'Resolve escalation' });
  assert.deepEqual(needText({ kind: 'answer-question', taskId: 'T2' }), { line: 'Question parked: T2', action: 'Answer question' });
  assert.deepEqual(needText({ kind: 'review-pr', taskId: null }), { line: 'Local PR package ready', action: 'Review PR' });
});

test('stopText: stopped, still running, not journaled and refused stay distinct; a refusal is never Stopped', () => {
  assert.equal(stopText(ok({ journaled: true, results: [] })), 'Stopped. No mission processes were running.');
  assert.equal(stopText(ok({ journaled: true, results: [{ leaseId: 'l1', runId: 'r', stopped: true, survivors: [], elapsedMs: 1200 }] })), 'Stopped in 1.2 s.');
  assert.equal(stopText(ok({ journaled: true, results: [{ leaseId: 'l1', runId: 'r', stopped: false, survivors: ['p1', 'p2'] }] })), 'Stop failed: 2 processes still running.');
  assert.equal(stopText(ok({ journaled: false, results: [] })), 'Stop requested. Result unavailable.');
  assert.equal(stopText({ status: 'refused', code: 'unavailable' }), 'Stop result unavailable (unavailable). Try Stop again.');
  assert.equal(stopText('junk'), 'Stop result unavailable. Try Stop again.');
});

test('stopText (review L1): malformed results are unavailable; survivors count whatever stopped says; a lease code is unconfirmed', () => {
  assert.equal(stopText(ok({ journaled: true, results: [1, 2] })), 'Stop result unavailable. Try Stop again.');
  assert.equal(stopText(ok({ journaled: true, results: [{ leaseId: 'l', runId: 'r', stopped: 'yes', survivors: [] }] })), 'Stop result unavailable. Try Stop again.');
  assert.equal(stopText(ok({ journaled: true, results: [{ leaseId: 'l', runId: 'r', stopped: true, survivors: ['p'] }] })), 'Stop failed: 1 process still running.');
  assert.equal(stopText(ok({ journaled: true, results: [{ leaseId: 'l', runId: 'r', stopped: false, survivors: [], code: 'timeout' }] })), 'Stop unconfirmed (timeout). Try Stop again.');
});

test('liveRuns and filterItems: the strip lists approved, running, paused and stopping runs; search matches the name, state filters exactly', () => {
  const items = [item({ runId: 'a', state: 'running' }), item({ runId: 'b', state: 'paused' }), item({ runId: 'c', state: 'approved', slug: 'docs' }), item({ runId: 'd', state: 'stopping' }), item({ runId: 'e', state: 'completed' })];
  assert.deepEqual(liveRuns(items).map((i) => i.runId), ['a', 'b', 'c', 'd']); // review H1: a paused run keeps its grant
  assert.deepEqual(filterItems(items, 'DOC', 'all').map((i) => i.runId), ['c']);
  assert.deepEqual(filterItems(items, '', 'paused').map((i) => i.runId), ['b']);
});

test('MissionList: rows show name, state, Needs you, PR ready and spend; empty, no match, loading and failure differ', () => {
  const html = renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 1, next: null, items: [item()] }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} }));
  const t = text(html);
  assert.match(html, /<h1[^>]*id="missions-heading"[^>]*>Missions<\/h1>/);
  assert.match(t, /nav-polish/);
  assert.match(t, /Paused/);
  assert.match(t, /Needs you 3/);
  assert.match(t, /1 PR ready/);
  assert.match(t, /~\$18\.40 subtotal \/ \$30 · total unavailable/);
  const empty = text(renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 0, next: null, items: [] }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} })));
  assert.match(empty, /No missions yet/);
  const none = text(renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 1, next: null, items: [item()] }, query: 'zzz', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} })));
  assert.match(none, /No missions match/);
  assert.match(text(renderToStaticMarkup(createElement(MissionList, { state: { kind: 'loading' }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} }))), /Loading missions/);
  const failed = renderToStaticMarkup(createElement(MissionList, { state: { kind: 'failed' }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} }));
  assert.match(text(failed), /Missions could not be loaded/);
  assert.match(failed, />Retry</);
});

test('MissionPage: header, four summary values, Needs you and Tasks; repo text renders as text; Nothing needs you only after a read', () => {
  const tasks = { kind: 'ok', total: 1, next: null, items: [{ id: '<img src=x>', role: 'code', tier: 'small', state: 'verified', deps: [], evidence: 'current' }] };
  const html = renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: parseView(ok(view())) }, tasks, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} }));
  const t = text(html);
  assert.match(html, /<h1[^>]*>nav-polish<\/h1>/);
  for (const w of ['Plan', 'PRD', 'Audit log', 'Stop', 'PR ready', 'Needs you', 'Blocked', 'Spend', 'Restore coverage', 'Review PR', 'Resolve escalation', 'Tasks', 'Current', 'Verified']) assert.ok(t.includes(w), w);
  assert.match(t, /~\$18\.40 subtotal \/ \$30 · total unavailable/);
  assert.ok(!html.includes('<img'), 'task ids are text');
  assert.ok(html.includes('&lt;img src=x&gt;'));
  const empty = text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: parseView(ok(view({ needs: [], needsTotal: 0, state: 'completed', actions: { approve: false, stop: false, resume: false } }))) }, tasks, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  assert.match(empty, /Nothing needs you\./);
  assert.ok(!/\bStop\b/.test(empty.replace('Stopped', '')), 'no Stop for a concluded run');
  const loading = text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'loading' }, tasks: { kind: 'loading' }, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  assert.ok(!loading.includes('Nothing needs you'));
  const failed = text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'failed' }, tasks: { kind: 'failed' }, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  assert.ok(!failed.includes('Nothing needs you'));
  assert.match(failed, /Mission could not be loaded/);
});

test('MissionPage: the h1 is the same element while loading and when loaded (same place under .x-mhead), so focus survives the load', () => {
  const at = (html: string) => html.indexOf('<div class="x-mhead"><h1 id="mission-heading" tabindex="-1">');
  const loading = renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'loading' }, tasks: { kind: 'loading' }, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} }));
  const loaded = renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: parseView(ok(view())) }, tasks: { kind: 'loading' }, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} }));
  assert.ok(at(loaded) > 0);
  assert.equal(at(loading), at(loaded));
});

test('RunStrip (reviews): a last-known qualifier when stale; Stop disabled while stopping; a final result has Dismiss', () => {
  const r = item({ state: 'running', slug: 'docs-cleanup' });
  const stale = text(renderToStaticMarkup(createElement(RunStrip, { runs: [r], notes: {}, stale: true, onOpen: () => {}, onStop: () => {}, onDismiss: () => {} })));
  assert.match(stale, /Last known/);
  const busy = renderToStaticMarkup(createElement(RunStrip, { runs: [r], notes: { 'run-1': 'Stopping…' }, stale: false, onOpen: () => {}, onStop: () => {}, onDismiss: () => {} }));
  assert.match(busy, /<button[^>]*disabled=""[^>]*aria-label="Stop docs-cleanup run"|<button[^>]*aria-label="Stop docs-cleanup run"[^>]*disabled=""/);
  const done = renderToStaticMarkup(createElement(RunStrip, { runs: [r], notes: { 'run-1': 'Stop failed: 1 process still running.' }, stale: false, onOpen: () => {}, onStop: () => {}, onDismiss: () => {} }));
  assert.match(done, /role="alert"[^>]*>Stop failed: 1 process still running\./);
  assert.match(text(done), /Dismiss/);
});

test('RunStrip: one line per live run with a scoped Stop; nothing for no live runs', () => {
  const html = renderToStaticMarkup(createElement(RunStrip, { runs: [item({ state: 'running', slug: 'docs-cleanup' })], notes: {}, onOpen: () => {}, onStop: () => {} }));
  assert.match(html, /aria-label="Running missions"/);
  assert.match(text(html), /Running · docs-cleanup/);
  assert.match(html, /aria-label="Stop docs-cleanup run"/);
  assert.equal(renderToStaticMarkup(createElement(RunStrip, { runs: [], notes: {}, onOpen: () => {}, onStop: () => {} })), '');
});
