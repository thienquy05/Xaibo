// XAIBO-PROD-656 (V1M-T16a; design §6.14, D-M-23): the Missions area in the packaged app. A draft run is made through the production
// intake path (main's native folder picker stubbed to a synthetic repository with owner-written docs; the renderer bridge sends a slug
// and intake ids only), then shown in the inventory and on its page: Awaiting approval, Not started (never zero spend), Nothing needs
// you only after a read, the approved task with its evidence word, the read-only Plan/PRD/Audit views with Close and focus return,
// repository text shown literally, and Stop with an explicit result. Synthetic data only. The run strip needs a running run, which
// needs the owner's provisioning (T05); its rendering is covered by test/unit/renderer/missions.test.ts.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, shot, test } from './fixtures.ts';
import { setTheme } from './a11y-checks.ts';

const tasks = JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions: [],
  tasks: [{ id: 'nav-labels', title: 'Nav labels', role: 'code', tier: 'small', deps: [], claims: ['src/nav.ts'], acceptance: ['AC-1'], agent: 'claude-code', tags: [],
    checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }] }] });

test('Missions: a draft run in the inventory and on its page; read-only views; literal repo text; Stop result explicit', async ({ xaibo }) => {
  test.setTimeout(180_000);
  const wt = path.join(path.dirname(xaibo.home), 'repo-missions');
  mkdirSync(path.join(wt, '.git', 'objects'), { recursive: true });
  mkdirSync(path.join(wt, '.git', 'refs'));
  writeFileSync(path.join(wt, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const root = path.join(wt, 'docs', 'missions', 'nav-polish');
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'prd.md'), '# PRD\n\nNavigation polish <img src=x onerror=alert(1)>.\n');
  writeFileSync(path.join(root, 'plan.md'), '# Plan\n\nOne task: <b>labels</b>.\n');
  writeFileSync(path.join(root, 'tasks.json'), tasks);

  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  await run.app!.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog; }, wt);
  const call = (req: unknown) => page.evaluate((r) => (window as unknown as { xaibo: { mission(x: unknown): Promise<unknown> } }).xaibo.mission(r), req);
  // the denied roots are known once the service has read the login-shell environment; until then intake refuses 'denied-unavailable'
  let opened = { status: '', value: { intakeId: '' } };
  await expect.poll(async () => (opened = await call({ op: 'intakeOpen', slug: 'nav-polish' }) as typeof opened).status, { timeout: 30_000 }).toBe('ok');
  const approved = await call({ op: 'intakeApprove', intakeId: opened.value.intakeId }) as { status: string; value: { runId: string } };
  expect(approved).toMatchObject({ status: 'ok' });

  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Missions' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Missions' })).toBeFocused();
  const row = page.locator('.x-mrow', { hasText: 'nav-polish' });
  await expect(row).toContainText('Awaiting approval');
  // XAIBO-PROD-696 (design §6.14 DD5): no zero Needs you and no Not started on the row; the page says Not started once
  await expect(row).not.toContainText('Needs you');
  await expect(row).not.toContainText('Not started');
  await expect(page.getByRole('region', { name: 'Running missions' })).toHaveCount(0); // a draft holds no authority
  await shot(page, 'missions-list');

  await page.getByRole('searchbox', { name: 'Search' }).fill('zzz');
  await page.getByRole('searchbox', { name: 'Search' }).press('Enter');
  await expect(page.getByText('No missions match this search.')).toBeVisible();
  await page.getByRole('searchbox', { name: 'Search' }).fill('NAV');
  await page.getByRole('searchbox', { name: 'Search' }).press('Enter');
  const link = page.getByRole('link', { name: 'nav-polish' });
  await link.click();

  await expect(page.getByRole('heading', { level: 1, name: 'nav-polish' })).toBeFocused();
  await expect(page.getByText('Nothing needs you.')).toBeVisible();
  await expect(page.locator('[data-field="mission-summary"]')).toHaveText(/^Not started · \d+ planned tasks?$/);
  const task = page.locator('#task-nav-labels');
  await expect(task).not.toContainText('Evidence unavailable'); // a pending task nothing has attempted yet
  await expect(task).toContainText('Pending');
  await task.locator('summary').click();
  await expect(task).toContainText('Dependencies');
  await shot(page, 'mission-page');
  if (process.env.XAIBO_SHOT) { // visual check only: the same page dark and at the design viewport
    await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1440, 900));
    await setTheme(run.app!, page, 'dark');
    await shot(page, 'mission-page-dark-1440');
    await setTheme(run.app!, page, 'light');
    await shot(page, 'mission-page-light-1440');
  }

  // XAIBO-PROD-657 (V1M-T16b): the approval sheet; no provisioning in E2E, so Approve run stays disabled with one reason line beside it
  const review = page.getByRole('button', { name: 'Review approval' });
  await review.click();
  const sheet = page.getByRole('dialog', { name: 'Approve run · nav-polish' });
  await expect(sheet.getByRole('heading', { name: 'Approve run · nav-polish' })).toBeFocused();
  await expect(sheet.locator('#approve-reason')).not.toBeEmpty();
  await expect(sheet.getByRole('button', { name: 'Approve run' })).toBeDisabled();
  await shot(page, 'mission-approve-locked');
  await page.keyboard.press('Enter'); // Enter elsewhere grants nothing
  await expect(sheet.getByRole('button', { name: 'Approve run' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(review).toBeFocused();

  const plan = page.getByRole('button', { name: 'Plan' });
  await plan.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Plan · nav-polish' })).toBeFocused();
  await expect(page.locator('.x-mtext').first()).toContainText('One task: <b>labels</b>.');
  await expect(page.locator('.x-mtext b')).toHaveCount(0);
  await shot(page, 'mission-plan');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(plan).toBeFocused();

  await page.getByRole('button', { name: 'PRD' }).click();
  await expect(page.locator('.x-mtext')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('.x-mtext img')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'PRD' })).toBeFocused();

  await page.getByRole('button', { name: 'Audit log' }).click();
  await expect(page.getByRole('table')).toContainText('draft');
  await shot(page, 'mission-audit');
  await page.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Stop nav-polish run' }).click();
  await expect(page.locator('.x-qual')).toContainText(/Stop(ped| requested| result unavailable| failed)/);
  await expect(page.locator('.x-qual')).not.toHaveText('Stopping…', { timeout: 15_000 });
  // the result stays on the strip (the run left the live states) until Dismiss; focus then returns to the page heading
  const strip = page.getByRole('region', { name: 'Running missions' });
  await expect(strip).toContainText('nav-polish');
  await expect(strip.getByRole('button', { name: /^Stop / })).toHaveCount(0); // T16a re-review L: no Stop for a run kept only for its result
  await strip.getByRole('button', { name: 'Dismiss Stop result for nav-polish' }).click();
  await expect(strip).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'nav-polish' })).toBeFocused();

  await page.getByRole('link', { name: '← Missions' }).click();
  await expect(page.getByRole('link', { name: 'nav-polish' })).toBeFocused();
});
