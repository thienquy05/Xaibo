// XAIBO-PROD-721 (V1B-T12b; S-44, FR-59, EC-118; design §6.16.5, §6.16.6): Settings > Diagnostics in the packaged app over a
// seeded synthetic metrics file (numbers only) in an isolated data dir. The summary sits after Storage; View diagnostics opens
// the detail view in the Settings body (heading focused, Settings drafts kept); rows carry units, sources and completeness;
// Previous interval shows the recorded restart gap; Export masked bundle uses main's save dialog (stubbed in main): Cancel
// leaves no file and keeps focus on Export, a path gets the 0600 sanitized bundle with localMetrics; Back to settings restores
// focus to View diagnostics. 640 px and 320 CSS px (reflow) have no horizontal scroll.
import { mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { layoutProblems, setTheme } from './a11y-checks.ts';
import { expect, shot, test } from './fixtures.ts';

const MIN = 60_000;
const zeros = { err_ENOSPC: 0, err_EDQUOT: 0, err_EACCES: 0, err_EPERM: 0, err_ENOENT: 0, err_EMFILE: 0, err_SQLITE_BUSY: 0, err_OTHER: 0 };
const m = { hookN: 4, hookSumMs: 50, hookMaxMs: 30, fileN: 2, fileSumMs: 80, fileMaxMs: 60, paintN: 3, paintSumMs: 30, paintMaxMs: 16,
  queueAgeMaxMs: 0, backlogMax: 0, rssBytes: 64 * 1024 * 1024, heapUsedBytes: 32 * 1024 * 1024, cpuUserUs: 2_400_000, cpuSystemUs: 600_000, accepted: 600, committed: 900, ...zeros };

function seed(dataDir: string) {
  const dir = path.join(dataDir, 'metrics');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const t1 = Math.floor(Date.now() / MIN) * MIN - MIN;
  const older = { v: 1, t0: t1 - 10 * MIN, t1: t1 - 5 * MIN, m, gap: { from: t1 - 15 * MIN, to: t1 - 10 * MIN, reason: 'restart' } }; // adjacent to newer

  const newer = { v: 1, t0: t1 - 5 * MIN, t1, m: { ...m, err_ENOENT: 2 } };
  for (const s of [older, newer]) {
    const f = path.join(dir, `${new Date(s.t1).toISOString().slice(0, 10)}.jsonl`);
    writeFileSync(f, `${existsSync(f) ? readFileSync(f, 'utf8') : ''}${JSON.stringify(s)}\n`, { mode: 0o600 });
  }
}
const stubSave = (app: ElectronApplication, file: string | null) => app.evaluate(({ dialog }, f) => {
  dialog.showSaveDialog = (async () => (f ? { canceled: false, filePath: f } : { canceled: true, filePath: undefined })) as typeof dialog.showSaveDialog;
}, file);
const hScroll = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);

test('Settings Diagnostics: summary, detail rows, gap, export cancel and save, Back focus, narrow widths', async ({ xaibo }) => {
  test.setTimeout(180_000);
  const dataDir = path.join(path.dirname(xaibo.home), 'data-diag');
  seed(dataDir);
  const run = await xaibo.launch({ dataDir });
  const app = run.app!;
  const page = await xaibo.window(run);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 900));
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Settings' }).click();
  const summary = page.getByRole('region', { name: 'Diagnostics' });
  await expect(summary).toContainText('Local metrics · up to 30 days · 16 MiB maximum');
  await expect(summary).toContainText(/Latest sample \d{2}:\d{2}/);
  await expect(summary).toContainText(/Measured size: \d+ KiB/);
  await summary.scrollIntoViewIfNeeded();
  await shot(page, 'diagnostics-summary-light');

  // a Settings draft survives the detail view
  const days = page.getByRole('region', { name: 'Session retention' }).getByRole('textbox', { name: 'Number of days' });
  await days.fill('77');
  const view = summary.getByRole('button', { name: 'View diagnostics' });
  await view.click();
  const heading = page.getByRole('heading', { level: 1, name: 'Diagnostics' });
  await expect(heading).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeHidden();
  const table = page.getByRole('table', { name: 'Metrics for the selected interval' });
  await expect(table.getByRole('row', { name: /Hook to screen · hook → commit stage/ })).toContainText('mean 12.5 · max 30');
  await expect(table.getByRole('row', { name: /File to screen · file → commit stage/ })).toContainText('2 batches');
  await expect(table.getByRole('row', { name: /delta → paint stage/ })).toContainText('mean 10 · max 16');
  await expect(table.getByRole('row', { name: /^Memory/ })).toContainText('MiB');
  await expect(table.getByRole('row', { name: /Error code ENOENT/ })).toContainText('2');
  await expect(table.getByRole('row', { name: /Usage broker/ })).toContainText('unavailable — not available yet');
  await expect(table.getByRole('row', { name: /Guard decision latency/ })).toContainText('unavailable — not available yet');
  await expect(page.getByText(/Recording gap/)).toHaveCount(0);
  await shot(page, 'diagnostics-detail-light');
  await setTheme(app, page, 'dark');
  await shot(page, 'diagnostics-detail-dark');
  await setTheme(app, page, 'light');

  await page.getByRole('button', { name: 'Previous interval' }).click();
  await expect(page.getByText(/^Recording gap · .+ · restart · no values filled across the gap$/)).toBeVisible();
  await expect(page.getByText('End of available records')).toBeVisible();
  await page.getByText(/^Recording gap/).scrollIntoViewIfNeeded();
  await shot(page, 'diagnostics-gap-light');
  await page.getByRole('button', { name: 'Next interval' }).click();
  await expect(page.getByText(/Recording gap/)).toHaveCount(0);

  // export: Cancel leaves no file and keeps focus on Export; a path gets the sanitized 0600 bundle with localMetrics
  const out = path.join(path.dirname(xaibo.home), 'diag-export.json');
  const exp = page.getByRole('button', { name: 'Export masked bundle' });
  // security review M2 + XAIBO-PROD-742 (GB-2): without a physical input in the window in the last 2 s an export is
  // canceled, not failed: no save dialog opens and nothing is logged
  type Asked = { xaiboAsked?: boolean };
  await app.evaluate(({ dialog }) => {
    (globalThis as Asked).xaiboAsked = false;
    dialog.showSaveDialog = (async () => { (globalThis as Asked).xaiboAsked = true; return { canceled: true, filePath: '' }; }) as typeof dialog.showSaveDialog;
  });
  await page.waitForTimeout(2_200); // past the last click's 2 s window
  expect(await page.evaluate(() => (window as unknown as { xaibo: { metrics(r: unknown): Promise<unknown> } }).xaibo.metrics({ op: 'export' }))).toEqual({ status: 'canceled' });
  expect(await app.evaluate(() => (globalThis as Asked).xaiboAsked)).toBe(false);
  await stubSave(app, null);
  await exp.click();
  await expect(exp).toBeFocused();
  await expect(exp).not.toHaveAttribute('aria-busy', 'true');
  expect(existsSync(out)).toBe(false);
  await stubSave(app, out);
  await exp.click();
  await expect(page.getByText('Masked bundle saved.')).toBeVisible();
  await expect(exp).toBeFocused();
  expect(statSync(out).mode & 0o777).toBe(0o600);
  const bundle = JSON.parse(readFileSync(out, 'utf8')) as { format: string; localMetrics: { samples: unknown[] } };
  expect(bundle.format).toBe('xaibo-diagnostics-1');
  expect(bundle.localMetrics.samples).toHaveLength(2);
  await expect(table).toBeVisible();

  // narrow: 640 px and 320 CSS px reflow, no horizontal scroll, no layout problems
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(640, 640));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(640);
  expect(await hScroll(page)).toBe(false);
  expect(await layoutProblems(page, 'diagnostics-640')).toEqual([]);
  await shot(page, 'diagnostics-640');
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setSize(640, 560); w.webContents.setZoomFactor(2); });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(330); // the zoom has applied
  expect(await hScroll(page)).toBe(false);
  expect(await layoutProblems(page, 'diagnostics-reflow')).toEqual([]);
  await table.getByRole('row').nth(1).scrollIntoViewIfNeeded();
  if (process.env.XAIBO_SHOT) { // Playwright's screenshot is blank under setZoomFactor; Electron's own capture is not
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0]!.webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(path.join(process.env.XAIBO_SHOT, 'diagnostics-reflow.png'), Buffer.from(png, 'base64'));
  }
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.webContents.setZoomFactor(1); w.setSize(1280, 900); });

  await page.getByRole('button', { name: 'Back to settings' }).click();
  await expect(view).toBeFocused();
  await expect(days).toHaveValue('77');
  await xaibo.quit(run);
});
