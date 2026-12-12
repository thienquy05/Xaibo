// XAIBO-PROD-723 (V1B-T07b; S-16, US-10; design §6.16.1): Dashboard > Compare in the packaged app over synthetic Claude
// transcripts in one folder (session 1: two replies on Opus; session 2: one reply on Sonnet; each reply 1,000 input +
// 500 output tokens). The view group reaches Compare by keyboard; filters query only on Apply; the metric switch is local;
// values carry their completeness; a model filter leaves session metrics "Not attributable to a model"; a custom range
// with the end before the start keeps the input, says why and disables Apply; Reset restores the defaults; the Compare
// state survives a view switch; Observed quota history opens Usage and history. Synthetic ids and paths only.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, shot, test } from './fixtures.ts';

const CWD = '/tmp/xaibo-fixture/compare-view';
const sid = (i: number) => `00000000-0000-4000-8000-0000000fc0${String(i).padStart(2, '0')}`;

function transcript(home: string, i: number, at: Date, model: string, replies: number) {
  const project = path.join(home, '.claude', 'projects', CWD.replaceAll('/', '-'));
  mkdirSync(project, { recursive: true });
  const base = (type: string, k: number) => ({ parentUuid: null, isSidechain: false, type, uuid: `00000000-0000-4000-8000-0000000fc${i}${String(k).padStart(2, '0')}`,
    timestamp: new Date(at.getTime() + k * 1000).toISOString(), userType: 'external', entrypoint: 'cli', cwd: CWD, sessionId: sid(i), version: '2.1.319' });
  const lines: object[] = [{ ...base('user', 0), message: { role: 'user', content: 'Summarize the notes' } }];
  for (let k = 1; k <= replies; k++) {
    lines.push({ ...base('assistant', k), message: { model, id: `msg_compare_${i}_${k}`, type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Done.' }],
      usage: { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 500, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } } } });
  }
  writeFileSync(path.join(project, `${sid(i)}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
}
async function pickProject(page: Page) {
  const select = page.getByRole('group', { name: 'Compare filters' }).getByLabel('Project');
  // the options are re-read when the select takes focus; blur first, as focus() on an already focused select fires no focus event
  await expect(async () => { await select.blur(); await select.focus(); await expect(select.locator('option', { hasText: 'compare-view' })).toHaveCount(1, { timeout: 1_000 }); }).toPass({ timeout: 30_000 });
  await expect(select.locator('option', { hasText: 'compare-view' })).toHaveCount(1, { timeout: 20_000 });
  const value = await select.locator('option', { hasText: 'compare-view' }).getAttribute('value');
  await select.selectOption(value!);
}

test('Compare: keyboard view, filters on Apply, metric switch, completeness, model filter, custom range errors, Reset, state kept, quota link', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const now = Date.now(), monthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const at = new Date(Math.max(monthStart + 60_000, now - 3 * 3600_000)); // inside this month, before now
  xaibo.touchStore(() => {
    transcript(xaibo.home, 1, at, 'claude-opus-5-5', 2);
    transcript(xaibo.home, 2, new Date(at.getTime() + 60_000), 'claude-sonnet-5-5', 1);
  });
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  const views = page.getByRole('group', { name: 'Dashboard view' });
  await views.getByRole('button', { name: /^Live sessions/ }).focus();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const compare = views.getByRole('button', { name: 'Compare' });
  await expect(compare).toHaveAttribute('aria-pressed', 'true');
  await expect(compare).toBeFocused();
  const body = page.locator('#view-compare');
  await expect(body).toContainText('observed workload, not a quality benchmark');
  // V1D-T05a: one comparison runs at a time and an overlapping one is refused (busy -> Retry): wait for each answer's scope line before the
  // next Apply (the container was slow enough to overlap the view's first query with the first Apply)
  await expect(body).toContainText(/All agents · All models · All projects · .* · Calculated/, { timeout: 20_000 }); // the success form (delta review L3)
  const filters = page.getByRole('group', { name: 'Compare filters' });
  await filters.getByLabel('Agent').selectOption('claude');
  await pickProject(page);
  await filters.getByRole('button', { name: 'Apply' }).click();
  await expect(body).toContainText(/Claude Code · All models · Folder: xaibo-fixture\/compare-view · .* · Calculated/, { timeout: 20_000 });
  const metric = body.getByLabel('Metric');
  await metric.selectOption('input');
  const table = body.getByRole('table', { name: 'Selected metric by agent' });
  const claude = table.getByRole('row').filter({ hasText: /Claude/ });
  await expect(claude).toContainText('3,000', { timeout: 20_000 });
  await expect(claude).toContainText('Data completeness 100% · 3/3 requests');
  await metric.selectOption('sessions');
  await expect(claude).toContainText('2');
  await metric.selectOption('activeTime');
  await expect(claude).toContainText('Not reported by this agent');
  await expect(body.getByRole('img', { name: /Active time by agent/ })).toBeVisible();
  await body.getByText('All metrics', { exact: true }).click();
  await expect(body.getByRole('table', { name: 'All metrics by agent' })).toContainText('Not recorded'); // findings
  await shot(page, 'compare-all-metrics');

  // a model filter: request metrics follow it, session metrics are not attributable
  await filters.getByLabel('Model').focus();
  await expect(filters.getByLabel('Model').locator('option[value="claude-sonnet-5-5"]')).toHaveCount(1);
  await filters.getByLabel('Model').selectOption('claude-sonnet-5-5');
  await expect(filters.getByLabel('Model')).toHaveValue('claude-sonnet-5-5');
  await filters.getByRole('button', { name: 'Apply' }).click();
  await expect(body).toContainText(/Claude Code · claude-sonnet-5-5 · Folder: xaibo-fixture\/compare-view · .* · Calculated/, { timeout: 20_000 });
  await metric.selectOption('sessions');
  await expect(claude).toContainText('1');
  await metric.selectOption('turns');
  await expect(claude).toContainText('Not attributable to a model');

  // a custom range with the end before the start: input kept, error tied to the field, Apply disabled
  await filters.getByLabel('Time range').selectOption('custom');
  await filters.getByLabel('Start date').fill('2026-11-05');
  await filters.getByLabel('End date').fill('2026-11-03');
  await expect(filters).toContainText('The end date is before the start date.');
  await expect(filters.getByLabel('End date')).toHaveAttribute('aria-invalid', 'true');
  await expect(filters.getByRole('button', { name: 'Apply' })).toHaveAttribute('aria-disabled', 'true');
  await expect(filters.getByLabel('End date')).toHaveValue('2026-11-03');

  // Reset: defaults back, focus stays on Reset
  const reset = filters.getByRole('button', { name: 'Reset' });
  await reset.click();
  await expect(reset).toBeFocused();
  await expect(filters.getByLabel('Time range')).toHaveValue('month');
  await expect(filters.getByLabel('Model')).toHaveValue('');
  await expect(body).toContainText(/All agents · All models · All projects · .* · Calculated/, { timeout: 20_000 }); // Reset's answer, before the remount queries

  // state survives a view switch
  await metric.selectOption('output');
  await views.getByRole('button', { name: /^Live sessions/ }).click();
  await views.getByRole('button', { name: 'Compare' }).click();
  await expect(body.getByLabel('Metric')).toHaveValue('output');

  // account history stays separate
  await body.getByRole('button', { name: 'Observed quota history' }).click();
  await expect(views.getByRole('button', { name: /^Usage and history/ })).toHaveAttribute('aria-pressed', 'true');
  await xaibo.quit(run);
});

// Gate B r1 d2 (XAIBO-PROD-741): coming back to Compare with a saved project filter queries that project once its options load; it
// never reports the project as no longer listed (the first query reads the fetched options, not the state before the render).
test('Compare: a saved project filter is restored after a view switch', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const now = Date.now(), monthStart = new Date(new Date(now).getFullYear(), new Date(now).getMonth(), 1).getTime();
  const at = new Date(Math.max(monthStart + 60_000, now - 3 * 3600_000));
  xaibo.touchStore(() => { transcript(xaibo.home, 1, at, 'claude-opus-5-5', 2); });
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  const views = page.getByRole('group', { name: 'Dashboard view' });
  await views.getByRole('button', { name: 'Compare' }).click();
  const body = page.locator('#view-compare');
  const filters = page.getByRole('group', { name: 'Compare filters' });
  await pickProject(page);
  await filters.getByRole('button', { name: 'Apply' }).click();
  const summary = body.locator('p.x-hint[aria-live="polite"]');
  await expect(summary).toContainText('compare-view', { timeout: 20_000 });
  await expect(summary).toContainText('Calculated', { timeout: 20_000 });
  await views.getByRole('button', { name: /^Live sessions/ }).click();
  await views.getByRole('button', { name: 'Compare' }).click();
  await expect(summary).toContainText('compare-view', { timeout: 20_000 });
  await expect(summary).toContainText('Calculated', { timeout: 20_000 });
  await expect(body).not.toContainText('no longer listed');
  await xaibo.quit(run);
});
