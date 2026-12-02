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
import { shortTime } from '../../../src/renderer/model.ts';
import { approveOutcome, filterItems, leftText, liveRuns, lockText, needText, parseApproval, parseAudit, parseList, parseSlice, parseTasks, parseView, refreshed, resumeText, runName, spendText, stateLabel, stopLabel, stopText, urgentStop } from '../../../src/renderer/missions/model.ts';

const loader = registerHooks({ load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText };
} });
const { MissionAttention, MissionList, MissionPage, RunStrip } = await import(new URL('../../../src/renderer/missions/Missions.tsx', import.meta.url).href);
const { ApprovalContent } = await import(new URL('../../../src/renderer/missions/Approval.tsx', import.meta.url).href);
loader.deregister();

const missionsSrc = readFileSync(new URL('../../../src/renderer/missions/Missions.tsx', import.meta.url), 'utf8');
const ok = (value: unknown) => ({ status: 'ok', value });
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
type Cov = 'full' | 'partial' | 'unavailable';
const spend = (usd: number | null, coverage: Cov, limitUsd: number | null = 30) => ({ usd, coverage, limitUsd });
const item = (o: Record<string, unknown> = {}) => ({ runId: 'run-1', slug: 'nav-polish', state: 'paused', needsYou: 3, tasks: 4, prepared: 1, spend: spend(18.4, 'partial'), endsAt: null, ...o });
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
  const deps64 = Array.from({ length: 64 }, (_, i) => 'T' + (i + 2));
  assert.equal(parseTasks(ok({ ok: true, total: 1, next: null, items: [{ id: 'T1', role: 'code', tier: 'small', state: 'verified', deps: deps64, evidence: 'current' }] }))?.items[0]!.deps.length, 64, 'V1M-T17f4a: the 64 deps the tasks schema allows');
  assert.equal(parseTasks(ok({ ok: true, total: 1, next: null, items: [{ id: 'T1', role: 'code', tier: 'small', state: 'verified', deps: [...deps64, 'T99'], evidence: 'current' }] })), null);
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

test('V1M-T17f6 (D-M-32 item 1): a Stop main could neither journal nor save is unconfirmed and urgent, unless processes are still running', () => {
  const lost = stopText(ok({ journaled: false, durable: false, results: [] }));
  assert.equal(lost, 'Stop unconfirmed: not saved, so a restart of Xaibo would lose it. Try Stop again.');
  assert.equal(stopText(ok({ journaled: false, durable: 'no', results: [] })), 'Stop result unavailable. Try Stop again.', 'code review 6: a malformed durable is unavailable');
  assert.ok(urgentStop(lost));
  assert.equal(stopText(ok({ journaled: false, durable: true, results: [] })), 'Stop requested. Result unavailable.', 'a saved stop mark survives a restart');
  assert.equal(stopText(ok({ journaled: false, durable: false, results: [{ leaseId: 'l', runId: 'r', stopped: false, survivors: ['p'] }] })), 'Stop failed: 1 process still running.');
});

test('V1M-T17f6 (design §6.14.3): time left in whole minutes; under a minute; the limit reached', () => {
  const now = 1_800_000_000_000;
  assert.equal(leftText(now + 58 * 60_000 + 5_000, now), '58 min left');
  assert.equal(leftText(now + 125 * 60_000, now), '2 h 5 min left');
  assert.equal(leftText(now + 120 * 60_000, now), '2 h 0 min left', 'zero units after a leading one stay');
  assert.equal(leftText(now + (26 * 60 + 5) * 60_000, now), '1 d 2 h 5 min left', 'code review 4: a day unit from 24 h');
  assert.equal(leftText(now + 30_000, now), '<1 min left');
  assert.equal(leftText(now, now), 'Time limit reached');
});

test('V1M-T17f6: list items take an end time or null (a wrong type is unavailable); the strip shows the time left, or the last known end when stale', () => {
  const now = Date.now();
  assert.equal(parseList(ok({ ok: true, total: 1, next: null, items: [item({ endsAt: now })] }))?.items[0]!.endsAt, now);
  assert.equal(parseList(ok({ ok: true, total: 1, next: null, items: [item({ endsAt: null })] }))?.items[0]!.endsAt, null);
  assert.equal(parseList(ok({ ok: true, total: 1, next: null, items: [item({ endsAt: 'soon' })] })), null);
  const r = parseList(ok({ ok: true, total: 1, next: null, items: [item({ state: 'running', endsAt: now + 58 * 60_000 + 30_000 })] }))!.items[0]!;
  const live = text(renderToStaticMarkup(createElement(RunStrip, { runs: [r], notes: {}, stale: false, onOpen: () => {}, onStop: () => {}, onDismiss: () => {} })));
  assert.match(live, /Running · nav-polish · 58 min left/);
  const hm = (t: number) => new Date(t).toTimeString().slice(0, 5);
  const seen = now - 120_000;
  const stale = text(renderToStaticMarkup(createElement(RunStrip, { runs: [r], notes: {}, stale: true, seenAt: seen, onOpen: () => {}, onStop: () => {}, onDismiss: () => {} })));
  assert.ok(stale.includes('ends ' + shortTime(r.endsAt!, Date.now()) + ' (as of ' + shortTime(seen, Date.now()) + ')'), stale);
  assert.equal(shortTime(now, now), hm(now), 'today: the time only');
  assert.ok(!stale.includes('min left'), 'no countdown from stale data');
  const bare = text(renderToStaticMarkup(createElement(RunStrip, { runs: [r], notes: {}, stale: true, onOpen: () => {}, onStop: () => {}, onDismiss: () => {} })));
  assert.ok(bare.includes('ends ' + shortTime(r.endsAt!, Date.now())) && !bare.includes('as of'), 'code review 7: no read time known');
  const far = parseList(ok({ ok: true, total: 1, next: null, items: [item({ state: 'running', endsAt: now + 30 * 3600_000 })] }))!.items[0]!;
  const d = new Date(far.endsAt!), pad = (n: number) => String(n).padStart(2, '0');
  const farText = text(renderToStaticMarkup(createElement(RunStrip, { runs: [far], notes: {}, stale: true, seenAt: now, onOpen: () => {}, onStop: () => {}, onDismiss: () => {} })));
  assert.ok(farText.includes('ends ' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hm(far.endsAt!)), 'code review 4: another day carries its date: ' + farText);
});

test('V1M-T17f6 (D-M-44): the mission page says how many integration branches the run no longer uses; not a Needs you item', () => {
  const page = (branches?: number) => text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: parseView(ok(view({ details: { escalations: 1, packages: 0, ...(branches === undefined ? {} : { branches }) } })))! }, tasks: { kind: 'loading' },
    onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  assert.match(page(2), /2 integration branches no longer used \(listed in the report\)/);
  assert.match(page(1), /1 integration branch no longer used/);
  assert.ok(!page(0).includes('integration branch'));
  assert.ok(!page().includes('integration branch'), 'an older service without the count');
  assert.equal(parseView(ok(view({ details: { escalations: 1, packages: 0, branches: -1 } }))), null);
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
  assert.ok(!t.includes('missions loaded'), 'review L1: no end-of-list sentence when nothing more loads');
  const more = text(renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 4, next: 1, items: [item()] }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} })));
  assert.match(more, /1 of 4 missions loaded Load more/);
  const empty = text(renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 0, next: null, items: [] }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} })));
  assert.match(empty, /No missions yet/);
  const none = text(renderToStaticMarkup(createElement(MissionList, { state: { kind: 'ok', total: 1, next: null, items: [item()] }, query: 'zzz', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} })));
  assert.match(none, /No missions match/);
  assert.match(text(renderToStaticMarkup(createElement(MissionList, { state: { kind: 'loading' }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} }))), /Loading missions/);
  const failed = renderToStaticMarkup(createElement(MissionList, { state: { kind: 'failed' }, query: '', filter: 'all', onQuery: () => {}, onFilter: () => {}, onOpen: () => {}, onMore: () => {}, onRetry: () => {} }));
  assert.match(text(failed), /Missions could not be loaded/);
  assert.match(failed, />Retry</);
});

test('MissionPage: header, the one summary line (XAIBO-PROD-696), Needs you and Tasks; repo text renders as text; Nothing needs you only after a read', () => {
  const tasks = { kind: 'ok', total: 1, next: null, items: [{ id: '<img src=x>', role: 'code', tier: 'small', state: 'verified', deps: [], evidence: 'current' }] };
  const html = renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: parseView(ok(view())) }, tasks, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} }));
  const t = text(html);
  assert.match(html, /<h1[^>]*>nav-polish<\/h1>/);
  for (const w of ['Plan', 'PRD', 'Audit log', 'Stop', 'Restore coverage', 'Review PR', 'Resolve escalation', 'Tasks', 'Current', 'Verified', 'Spend details']) assert.ok(t.includes(w), w);
  // review M2: the summary line itself, after start: known nonzero progress then spend with its qualifiers
  assert.match(html, /data-field="mission-summary">1 PR ready · Needs you 3 · 1 blocked · ~\$18\.40 subtotal \/ \$30 · total unavailable</);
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

// XAIBO-PROD-657 (V1M-T16b; .handoff/v1m-t16b-design.md v2): approval sheet, Resume, Stop all, collision-proof Stop labels, visible bidi
// controls, Dashboard attention records; T16a carried LOWs (no Stop on a finished kept run, named Dismiss).
const preview = (o: Record<string, unknown> = {}) => ({
  slug: 'nav-polish', repoKey: 'repo:synthetic', tasks: 2, may: ['Run the Claude author on claimed files in task worktrees'], wont: ['Merge, push or publish anything (local PR packages only)'],
  limits: { workers: 1, wallMinutes: 120, tokens: 120000, costUsd: 30, target: 'mission/nav-polish', launchCapUsd: 2.5 }, managed: 'none', principals: { author: 1, reviewer: 1, check: 1 },
  checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }], pins: [{ name: 'npm', path: '/opt/fixture/bin/npm', sha: 'e'.repeat(12) }],
  policy: [{ key: 'workers', value: '1', changed: false }, { key: 'merge', value: '"pr-only"', changed: true }],
  questions: [{ id: 'q1', blocking: false, decision: 'default', text: 'tabs' + String.fromCodePoint(0x202e) + 'x' }],
  contracts: [{ role: 'author', digest: '111111111111', agent: 'claude-code', pin: '2.1.332' }],
  worktree: { root: '/opt/fixture/missions.noindex', base: 'a'.repeat(40), branchPrefix: 'mission/nav-polish-tasks' },
  claims: { paths: 2 }, inputsDigest: 'c'.repeat(64), policyDigest: 'd'.repeat(64), expiresAt: 1_800_086_400_000, narrowed: [], disabled: ['research: not qualified'], ...o });
const noop = () => {};
const sheet = (p: Record<string, unknown>) => renderToStaticMarkup(createElement(ApprovalContent, { name: 'nav-polish', phase: 'idle', note: '', onApprove: noop, onClose: noop, onRetry: noop, onCheck: noop, ...p }));

test('XAIBO-PROD-657 runName/stopLabel: the name alone when unique; the run id added when another run shares it (T16a review L5)', () => {
  const a = item({ runId: 'run-a', slug: 'docs' }), b = item({ runId: 'run-b', slug: 'docs' }), c = item({ runId: 'run-c', slug: 'nav' }), n1 = item({ runId: 'run-x', slug: null }), n2 = item({ runId: 'run-y', slug: null });
  assert.equal(stopLabel(c, [a, b, c]), 'Stop nav run');
  assert.equal(stopLabel(a, [a, b, c]), 'Stop docs (run-a) run');
  assert.equal(runName(b, [a, b]), 'docs (run-b)');
  assert.equal(runName(n1, [n1, n2]), 'Unnamed mission (run-x)');
  assert.equal(runName(a, []), 'docs');
});

test('XAIBO-PROD-657 parseApproval: a valid summary, locks (filtered) and refusals parse; malformed or oversized is unavailable', () => {
  const p = parseApproval(ok({ summary: preview() }));
  assert.equal(p?.kind, 'ok');
  assert.equal(p?.kind === 'ok' && p.s.limits.target, 'mission/nav-polish');
  assert.deepEqual(parseApproval({ status: 'locked', locks: ['target-missing', 'BAD', 'widening:merge'] }), { kind: 'locked', locks: ['target-missing', 'widening:merge'] });
  assert.deepEqual(parseApproval({ status: 'refused', code: 'unprovisioned' }), { kind: 'refused', code: 'unprovisioned' });
  assert.equal(parseApproval(ok({ summary: preview({ may: Array.from({ length: 65 }, () => 'x') }) })), null);
  assert.equal(parseApproval(ok({ summary: preview({ tasks: -1 }) })), null);
  assert.equal(parseApproval(ok({ summary: preview({ repoKey: 'x'.repeat(6001) }) })), null);
  assert.equal(parseApproval(ok({ summary: preview({ checks: [{ executable: 'npm', args: 'test', cwd: '.', timeoutSec: 1 }] }) })), null);
  assert.equal(parseApproval({ status: 'locked', locks: 'x' }), null);
  assert.equal(parseApproval('junk'), null);
});

test('XAIBO-PROD-657 lockText, approveOutcome, resumeText: words for locks and refusals; unknown and malformed outcomes never read as approved', () => {
  assert.equal(lockText('unprovisioned'), 'Mission setup incomplete');
  assert.equal(lockText('check-not-installed'), 'A check is not installed');
  assert.equal(lockText('target-missing'), 'The target branch does not exist');
  assert.equal(lockText('changed'), 'Details changed. Review again.');
  assert.equal(lockText('widening:merge'), 'A mission override widens policy (merge)');
  assert.equal(lockText('zzz'), 'Locked (zzz)');
  assert.deepEqual(approveOutcome({ status: 'approved' }), { state: 'approved', note: 'Run approved.' });
  assert.deepEqual(approveOutcome({ status: 'cancelled' }), { state: 'cancelled', note: '' });
  assert.deepEqual(approveOutcome({ status: 'locked', locks: ['inputs-changed'] }), { state: 'locked', note: 'The mission documents changed since intake', locks: ['inputs-changed'] });
  assert.deepEqual(approveOutcome({ status: 'refused', code: 'changed' }), { state: 'refused', note: 'Details changed. Review again.' });
  const unknown = { state: 'unknown', note: 'Approval outcome unknown. Check the run before approving again.' };
  assert.deepEqual(approveOutcome({ status: 'unknown' }), unknown);
  assert.deepEqual(approveOutcome('junk'), unknown);
  assert.equal(resumeText({ status: 'resumed' }), 'Resumed.');
  assert.equal(resumeText({ status: 'cancelled' }), '');
  assert.equal(resumeText({ status: 'refused', code: 'unprovisioned' }), 'Resume refused: Mission setup incomplete');
  assert.equal(resumeText(null), 'Resume result unavailable.');
});

test('XAIBO-PROD-657 ApprovalContent: What, Allowed, Limits, the overshoot helper and one collapsed Details with Consequences; bidi shown; Approve run enabled', () => {
  const p = parseApproval(ok({ summary: preview() }));
  const html = sheet({ preview: p });
  const t = text(html);
  assert.match(html, /<h2[^>]*id="approve-heading"[^>]*>Approve run · nav-polish<\/h2>/);
  for (const w of ['What', '2 tasks', 'Allowed', 'May', 'Run the Claude author', 'Won’t', 'Merge, push or publish anything', 'Limits', '1 worker', '120 min', '120,000 tokens', '~$30', 'mission/nav-polish',
    'Thresholds may overshoot; worst-case spend unavailable.', 'Details', 'Binding', '24 h after approval', 'Questions', 'Data movement', 'Checks', 'npm', 'Remaining limits', 'changed from the preset', 'Disabled', 'research: not qualified', 'Consequences', 'Stop cannot undo']) assert.ok(t.includes(w), w);
  assert.ok(t.includes('tabs' + String.fromCharCode(92) + 'u202Ex'), 'bidi in a question is visible, as text.ts visible() shows it everywhere (code review 1)');
  assert.ok(html.includes('&quot;npm&quot; [&quot;test&quot;] in &quot;.&quot;'), 'check executable, arguments and cwd quoted as main quotes them (security review 4)');
  assert.ok(!html.includes(String.fromCodePoint(0x202e)));
  assert.match(html, /<details><summary>Details<\/summary>/);
  // XAIBO-PROD-696 (design §6.14 DD5): visible Approve on success fill, accessible name Approve run
  assert.match(html, /<button type="button" class="x-btn x-btn-primary x-btn-success" aria-label="Approve run"><svg[^]*?<\/svg>Approve<\/button>/);
});

test('XAIBO-PROD-657 ApprovalContent: locked or refused disables Approve run with ONE reason line beside it (aria-describedby); Blockers list all; submitting and unknown block a second submit', () => {
  const locked = sheet({ preview: { kind: 'locked', locks: ['check-not-installed', 'target-missing'] } });
  assert.match(locked, /<button type="button" class="x-btn x-btn-primary x-btn-success" aria-label="Approve run" disabled="" aria-describedby="approve-reason"><svg[^]*?<\/svg>Approve<\/button>/);
  assert.match(locked, /id="approve-reason"[^>]*>A check is not installed</);
  const lt = text(locked);
  assert.ok(lt.includes('Blockers') && lt.includes('The target branch does not exist'));
  const refused = sheet({ preview: { kind: 'refused', code: 'unprovisioned' } });
  assert.match(refused, /id="approve-reason"[^>]*>Mission setup incomplete</);
  assert.match(refused, /aria-label="Approve run" disabled=""/);
  const ok1 = parseApproval(ok({ summary: preview() }));
  const busy = sheet({ preview: ok1, phase: 'submitting' });
  assert.match(busy, /aria-label="Approve run" disabled=""/);
  assert.ok(text(busy).includes('Waiting for your confirmation…'));
  const unk = sheet({ preview: ok1, phase: 'unknown', note: 'Approval outcome unknown. Check the run before approving again.' });
  assert.match(unk, /aria-label="Approve run" disabled=""/);
  assert.match(unk, />Check run<\/button>/);
  assert.match(text(sheet({ preview: { kind: 'loading' } })), /Loading approval…/);
  const failed = sheet({ preview: { kind: 'failed' } });
  assert.match(text(failed), /Approval details unavailable\./);
  assert.match(failed, />Retry</);
  assert.match(failed, /aria-label="Approve run" disabled=""/);
});

test('XAIBO-PROD-657 MissionPage: Review approval for a draft, Resume for a paused run, the Stop label given, Return to Dashboard, a Needs you heading id', () => {
  const base = { tasks: { kind: 'loading' }, onBack: noop, onOpenView: noop, onStop: noop, stopNote: '', onMoreTasks: noop, onRetry: noop, onReview: noop, onResume: noop };
  const draft = renderToStaticMarkup(createElement(MissionPage, { ...base, view: { kind: 'ok', view: parseView(ok(view({ state: 'draft', actions: { approve: true, stop: true, resume: false } }))) }, stopName: 'Stop nav-polish (run-1) run' }));
  assert.match(draft, />Review approval<\/button>/);
  assert.ok(!draft.includes('>Resume<'));
  assert.match(draft, /aria-label="Stop nav-polish \(run-1\) run"/);
  assert.match(draft, /<h2 id="mission-needs-heading" tabindex="-1">Needs you<\/h2>/);
  assert.match(draft, /data-field="mission-summary">Not started</, 'review M2: one sentence before a run (tasks still loading: no count)');
  assert.ok(!draft.includes('Spend details'), 'no spend details before a run');
  const paused = renderToStaticMarkup(createElement(MissionPage, { ...base, view: { kind: 'ok', view: parseView(ok(view())) }, backTo: 'Dashboard', note: 'Resumed.' }));
  assert.match(paused, />Resume<\/button>/);
  assert.ok(!paused.includes('Review approval'));
  assert.match(text(paused), /Return to Dashboard/);
  assert.match(text(paused), /Resumed\./);
  const busy = renderToStaticMarkup(createElement(MissionPage, { ...base, view: { kind: 'ok', view: parseView(ok(view())) }, busy: true }));
  assert.match(busy, /disabled=""[^>]*>Resume</);
});

test('XAIBO-PROD-657 RunStrip: a finished run kept for its result has no Stop; Dismiss is named; Stop all only with two or more live runs; duplicate names get run ids', () => {
  const kept = renderToStaticMarkup(createElement(RunStrip, { runs: [item({ state: 'stopped', slug: 'docs-cleanup' })], notes: { 'run-1': 'Stopped in 1.2 s.' }, stale: false, onOpen: noop, onStop: noop, onDismiss: noop }));
  assert.ok(!kept.includes('aria-label="Stop docs-cleanup run"'), 'no Stop on a concluded run');
  assert.match(kept, /aria-label="Dismiss Stop result for docs-cleanup"/);
  const two = [item({ runId: 'run-a', slug: 'docs', state: 'running' }), item({ runId: 'run-b', slug: 'docs', state: 'paused' })];
  const both = renderToStaticMarkup(createElement(RunStrip, { runs: two, peers: two, notes: {}, stale: false, onOpen: noop, onStop: noop, onDismiss: noop, onStopAll: noop }));
  assert.match(both, /aria-label="Stop docs \(run-a\) run"/);
  assert.match(both, /aria-label="Stop docs \(run-b\) run"/);
  assert.match(both, />Stop all<\/button>/);
  const one = renderToStaticMarkup(createElement(RunStrip, { runs: [two[0], item({ runId: 'run-c', state: 'completed' })], notes: { 'run-c': 'Stopped.' }, stale: false, onOpen: noop, onStop: noop, onDismiss: noop, onStopAll: noop }));
  assert.ok(!one.includes('Stop all'), 'one live run: no Stop all');
});

test('XAIBO-PROD-657 MissionAttention: one record per run that needs you, an Open button named with the mission; Last known when stale; nothing when none', () => {
  const items = [item({ runId: 'run-a', slug: 'nav-polish', needsYou: 3 }), item({ runId: 'run-b', slug: 'docs', needsYou: 0 })];
  const html = renderToStaticMarkup(createElement(MissionAttention, { items, stale: false, onOpen: noop }));
  const t = text(html);
  assert.match(html, /<h3[^>]*>Mission decisions<\/h3>/);
  assert.ok(t.includes('nav-polish · Needs you 3'));
  assert.ok(!t.includes('docs'));
  assert.match(html, /aria-label="Open Needs you for nav-polish"/);
  assert.match(text(renderToStaticMarkup(createElement(MissionAttention, { items, stale: true, onOpen: noop }))), /Last known mission decisions/);
  assert.equal(renderToStaticMarkup(createElement(MissionAttention, { items: [items[1]], stale: false, onOpen: noop })), '');
});

test('XAIBO-PROD-657 (security review 1, code review 2): service-sized strings parse; transient refusals read as unavailable (Retry), lasting ones keep their reason', () => {
  const long = parseApproval(ok({ summary: preview({ questions: [{ id: 'q1', blocking: false, decision: 'default', text: 'x'.repeat(2000) }] }) }));
  assert.equal(long?.kind, 'ok');
  for (const code of ['busy', 'failed', 'unavailable', 'timeout', 'restart', 'exit']) assert.equal(parseApproval({ status: 'refused', code }), null, code);
  assert.deepEqual(parseApproval({ status: 'refused', code: 'unprovisioned' }), { kind: 'refused', code: 'unprovisioned' });
});

test('XAIBO-PROD-657 (code review 1): Plan/PRD text uses visibleBlock (controls and bidi visible; newline and tab stay layout)', () => {
  assert.ok(missionsSrc.includes("visibleBlock(parts.map((x) => x.text).join(''))"));
});

test('XAIBO-PROD-657 (re-review N1 regression): the strip decides a blur after the commit (a removed control is detached by then; a disabled one stays)', () => {
  const blur = missionsSrc.slice(missionsSrc.indexOf('onBlur={(e) =>'), missionsSrc.indexOf('onBlur={(e) =>') + 400);
  assert.ok(blur.includes('queueMicrotask'), blur);
});

// Gate M round 1 (XAIBO-PROD-684, Codex f3): a failed refresh never leaves old facts looking current
test('GM-5 f3: a failed refresh keeps the last good data marked stale with its read time; the page and tasks say Last known with Retry', () => {
  const V = parseView(ok(view()))!;
  assert.deepEqual(refreshed({ kind: 'loading' }, null, true, 1000), { kind: 'failed' });
  const s1 = refreshed({ kind: 'loading' }, { view: V }, true, 1000);
  assert.deepEqual(s1, { kind: 'ok', view: V, seenAt: 1000, stale: false });
  const s2 = refreshed(s1, null, false, 2000);
  assert.deepEqual(s2, { kind: 'ok', view: V, seenAt: 1000, stale: true }, 'data kept, marked stale, read time kept');
  assert.deepEqual(refreshed<{ view: typeof V }>(s2, { view: V }, false, 3000), { kind: 'ok', view: V, seenAt: 3000, stale: false });
  const seen = Date.now() - 60_000;
  const tasks = { kind: 'ok', total: 0, next: null, items: [], seenAt: seen, stale: true };
  const page = (v: unknown) => text(renderToStaticMarkup(createElement(MissionPage, { view: v, tasks, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  const stale = page({ kind: 'ok', view: V, seenAt: seen, stale: true });
  assert.ok(stale.includes('Last known · as of ' + shortTime(seen, Date.now())), stale);
  assert.ok(stale.includes('Retry'));
  assert.ok(stale.includes('Stop'), 'Stop stays available');
  assert.ok(stale.includes('Tasks: last known'), 'the task list says so too');
  const fresh = page({ kind: 'ok', view: V, seenAt: seen, stale: false });
  assert.ok(!fresh.includes('Last known ·'), 'current page facts have no qualifier');
  assert.ok(fresh.includes('Retry'), 'GM-7: the stale task list still offers Retry');
});

test('GM-5 review: a stale view without a read time still says Last known (never silently current)', () => {
  const V = parseView(ok(view()))!;
  const html = text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: V, stale: true }, tasks: { kind: 'ok', total: 0, next: null, items: [], stale: true }, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  assert.ok(html.includes('Last known'), html);
  assert.ok(html.includes('Tasks: last known'));
});

test('GM-5 re-review: the Retry focus restore waits a frame (React 19 applies the state after the promise callback)', () => {
  const src = readFileSync(new URL('../../../src/renderer/missions/Missions.tsx', import.meta.url), 'utf8');
  const retry = src.slice(src.indexOf('onRetry={() => void loadRun(runId, false)'), src.indexOf('onRetry={() => void loadRun(runId, false)') + 260);
  assert.match(retry, /\.then\(\(\) => requestAnimationFrame\(/, retry);
});

test('GM-7 f3: Retry is offered when only the task list is stale', () => {
  const V = parseView(ok(view()))!;
  const html = text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: V, seenAt: Date.now(), stale: false }, tasks: { kind: 'ok', total: 0, next: null, items: [], seenAt: Date.now() - 60_000, stale: true },
    onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  assert.ok(html.includes('Tasks: last known'), html);
  assert.ok(html.includes('Retry'), 'a Retry for the stale task list');
  assert.ok(!html.includes('Last known ·'), 'the page facts themselves are current');
});

test('GM-7 review: Retry is offered when the task list failed on its first load', () => {
  const V = parseView(ok(view()))!;
  const html = text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: V, seenAt: Date.now(), stale: false }, tasks: { kind: 'failed' },
    onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  assert.ok(html.includes('Tasks unavailable.') && html.includes('Retry'), html);
});

test('XAIBO-PROD-687 MissionPage: tokens say at least unless token coverage is full (report rule, DL-10)', () => {
  const page = (tokenCoverage?: string) => {
    const v = parseView(ok(view({ summary: { ...view().summary, spend: { ...view().summary.spend, ...(tokenCoverage === undefined ? {} : { tokenCoverage }) } } })));
    assert.ok(v, 'parses: ' + tokenCoverage);
    assert.equal(v.summary.spend.coverage, 'partial', 'cost coverage stays partial');
    return text(renderToStaticMarkup(createElement(MissionPage, { view: { kind: 'ok', view: v }, tasks: { kind: 'loading' }, onBack: () => {}, onOpenView: () => {}, onStop: () => {}, stopNote: '', onMoreTasks: () => {}, onRetry: () => {} })));
  };
  assert.ok(page('partial').includes('Tokens at least 72,000 / 120,000'), page('partial'));
  const full = page('full');
  assert.ok(full.includes('Tokens 72,000 / 120,000'), full);
  assert.ok(!full.includes('Tokens at least'), 'full token coverage is exact');
  assert.ok(page().includes('Tokens at least'), 'absent coverage is a lower bound');
  assert.equal(parseView(ok(view({ summary: { ...view().summary, spend: { ...view().summary.spend, tokenCoverage: 'maybe' } } }))), null);
});

test('XAIBO-PROD-687 DL-25 Approval: focus is applied after the commit, never in an animation frame', () => {
  const approvalSrc = readFileSync(new URL('../../../src/renderer/missions/Approval.tsx', import.meta.url), 'utf8');
  assert.ok(!approvalSrc.includes('requestAnimationFrame'));
});


// XAIBO-PROD-696 (design §6.14 DD5): no zero columns; Not started once at page level; no evidence boilerplate before an attempt
test('rowFacts: nonzero Needs you; PR ready and spend only once started; a measured zero spend is left to Details', async () => {
  const { rowFacts } = await import('../../../src/renderer/missions/model.ts');
  const item = (o: object) => ({ runId: 'r', slug: 'x', state: 'running', needsYou: 0, tasks: 3, prepared: 0, spend: spend(4.1, 'full', 20), endsAt: null, ...o });
  assert.deepEqual(rowFacts(item({ state: 'draft', spend: spend(null, 'unavailable', null) })), []);
  assert.deepEqual(rowFacts(item({ state: 'draft', needsYou: 1, spend: spend(null, 'unavailable', null) })), ['Needs you 1']);
  assert.deepEqual(rowFacts(item({ needsYou: 2, prepared: 1 })), ['Needs you 2', '1 PR ready', '~$4.10 / $20']);
  assert.deepEqual(rowFacts(item({ spend: spend(0, 'full', null) })), []);
  assert.deepEqual(rowFacts(item({ spend: spend(null, 'unavailable', 20) })), ['Spend unavailable / $20']);
});

test('summaryLine: one sentence before a run; known nonzero progress and spend with its qualifiers after', async () => {
  const { summaryLine } = await import('../../../src/renderer/missions/model.ts');
  const view = (state: string, s: object) => ({ state, summary: { prepared: 0, needsYou: 0, blocked: 0, spend: spend(null, 'unavailable', null), ...s } }) as never;
  assert.equal(summaryLine(view('draft', {}), 6), 'Not started · 6 planned tasks');
  assert.equal(summaryLine(view('draft', {}), 1), 'Not started · 1 planned task');
  assert.equal(summaryLine(view('draft', {}), null), 'Not started');
  assert.equal(summaryLine(view('running', { prepared: 2, blocked: 1, spend: spend(18.4, 'partial') }), 6), '2 PR ready · 1 blocked · ~$18.40 subtotal / $30 · total unavailable');
  assert.equal(summaryLine(view('running', { needsYou: 1, spend: spend(null, 'unavailable', 20) }), 6), 'Needs you 1 · Spend unavailable / $20');
});

test('evidenceShown: pending and ready tasks without an attempt carry no Evidence unavailable; attempted ones still do', async () => {
  const { evidenceShown } = await import('../../../src/renderer/missions/model.ts');
  const t = (state: string, evidence: string) => ({ id: 'T1', role: 'worker', tier: 'small', state, deps: [], evidence }) as never;
  assert.equal(evidenceShown(t('pending', 'unavailable')), false);
  assert.equal(evidenceShown(t('ready', 'unavailable')), false);
  assert.equal(evidenceShown(t('running', 'unavailable')), true);
  assert.equal(evidenceShown(t('failed', 'unavailable')), true);
  assert.equal(evidenceShown(t('pending', 'invalidated')), true);
});
