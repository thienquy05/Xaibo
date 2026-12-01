// V1M-T18 DL-3 (GM-EC134, owner D-M-47): the full approval sheet in the packaged app. Before the owner provisions (T05) main locks the
// sheet, so this test stubs main's mission handler for approvalPreview (a complete synthetic summary) and approve (the owner cancels the
// native consent); every other op goes to the real handler. Checks: the sheet's three blocks and its one collapsed Details with every
// disclosure, plain words (no raw JSON), repository text with bidi controls made visible, Enter elsewhere grants nothing, Approve run asks
// main exactly once and a cancelled consent grants nothing, keyboard-only Details, Escape and focus return, and a narrow window. Synthetic data only.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, shot, test } from './fixtures.ts';
import { setTheme } from './a11y-checks.ts';

const tasks = JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions: [],
  tasks: [{ id: 'nav-labels', title: 'Nav labels', role: 'code', tier: 'small', deps: [], claims: ['src/nav.ts'], acceptance: ['AC-1'], agent: 'claude-code', tags: [],
    checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }] }] });
const RLO = String.fromCharCode(0x202e); // a right-to-left override in repository text must show as an escape
const SHOWN_RLO = String.fromCharCode(92) + 'u202E';
const SUMMARY = {
  slug: 'nav-polish', repoKey: 'repo:synthetic', tasks: 1, may: ['edit claimed paths in task worktrees', 'run the approved checks ' + RLO + 'txt'], wont: ['push or open a PR', 'merge'],
  limits: { workers: 1, wallMinutes: 120, tokens: 120000, costUsd: 30, launchCapUsd: 1, target: 'mission/nav-polish' }, managed: 'none',
  principals: { author: 1, reviewer: 1, check: 1 },
  checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }],
  pins: [{ name: 'npm', path: '/usr/local/bin/npm', sha: 'a'.repeat(64) }],
  // GM-8: the real policy shape (objects and arrays as canonical JSON), so the no-JSON assertion below can fail
  policy: [{ key: 'retries', value: '1', changed: false }, { key: 'workers', value: '1', changed: true }, { key: 'small', value: '{"lines":50,"files":5}', changed: false },
    { key: 'requiredChecks', value: '[{"executable":"npm","args":["test"],"cwd":".","timeoutSec":600}]', changed: false }, { key: 'merge', value: '"pr-only"', changed: false }],
  questions: [{ id: 'Q1', blocking: false, decision: 'default accepted', text: 'Label case: sentence case' }],
  contracts: [{ role: 'author', digest: 'b'.repeat(64), agent: 'claude-code', pin: null }],
  worktree: { root: '.xaibo/worktrees', base: 'c'.repeat(40), branchPrefix: 'mission/nav-polish' }, claims: { paths: 1 },
  inputsDigest: 'd'.repeat(64), policyDigest: 'e'.repeat(64), narrowed: ['costUsd 30 (Settings 50)'], disabled: ['codex', 'agy'],
};

test('Missions approval sheet (GM-EC134): full disclosure, plain words, no grant without explicit approval, keyboard, narrow window', async ({ xaibo }) => {
  test.setTimeout(180_000);
  const wt = path.join(path.dirname(xaibo.home), 'repo-approval');
  mkdirSync(path.join(wt, '.git', 'objects'), { recursive: true });
  mkdirSync(path.join(wt, '.git', 'refs'));
  writeFileSync(path.join(wt, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const root = path.join(wt, 'docs', 'missions', 'nav-polish');
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'prd.md'), '# PRD\n\nNavigation polish.\n');
  writeFileSync(path.join(root, 'plan.md'), '# Plan\n\nOne task.\n');
  writeFileSync(path.join(root, 'tasks.json'), tasks);

  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  await run.app!.evaluate(({ dialog }, f) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [f] })) as typeof dialog.showOpenDialog; }, wt);
  const call = (req: unknown) => page.evaluate((r) => (window as unknown as { xaibo: { mission(x: unknown): Promise<unknown> } }).xaibo.mission(r), req);
  let opened = { status: '', value: { intakeId: '' } };
  await expect.poll(async () => (opened = await call({ op: 'intakeOpen', slug: 'nav-polish' }) as typeof opened).status, { timeout: 30_000 }).toBe('ok');
  expect(await call({ op: 'intakeApprove', intakeId: opened.value.intakeId })).toMatchObject({ status: 'ok' });

  // the stub: main's own handler stays behind it for every other op
  await run.app!.evaluate(({ ipcMain }, s) => {
    type H = (e: unknown, r: unknown) => unknown;
    const real = (ipcMain as unknown as { _invokeHandlers: Map<string, H> })._invokeHandlers.get('mission');
    if (!real) throw new Error('no mission handler');
    const ops: string[] = [];
    (globalThis as unknown as { missionOps: string[] }).missionOps = ops;
    ipcMain.removeHandler('mission');
    ipcMain.handle('mission', async (e, r: { op?: unknown }) => {
      ops.push(String(r?.op));
      if (r?.op === 'approvalPreview') return { status: 'ok', value: { summary: s } };
      if (r?.op === 'approve') return { status: 'cancelled' };
      return real(e, r);
    });
  }, SUMMARY);
  const ops = () => run.app!.evaluate(() => (globalThis as unknown as { missionOps: string[] }).missionOps);
  const approvals = async () => (await ops()).filter((o) => o === 'approve');

  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Missions' }).click();
  await page.getByRole('link', { name: 'nav-polish' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'nav-polish' })).toBeFocused();
  const review = page.getByRole('button', { name: 'Review approval' });
  await review.click();
  const sheet = page.getByRole('dialog', { name: 'Approve run · nav-polish' });
  await expect(sheet.getByRole('heading', { name: 'Approve run · nav-polish' })).toBeFocused();
  const approve = sheet.getByRole('button', { name: 'Approve run' });
  await expect(approve).toBeEnabled();
  await expect(sheet.locator('#approve-reason')).toHaveCount(0);

  // What, Allowed, Limits, the warning; then one collapsed Details
  await expect(sheet.getByRole('heading', { level: 3 })).toHaveText(['What', 'Allowed', 'Limits']);
  await expect(sheet).toContainText('One run of 1 task in repo:synthetic.');
  await expect(sheet.locator('.x-allowed li')).toHaveText(['May edit claimed paths in task worktrees', 'May run the approved checks ' + SHOWN_RLO + 'txt', 'Won’t push or open a PR', 'Won’t merge']);
  for (const [k, v] of [['Workers', '1 worker'], ['Wall time', '120 min'], ['Tokens', '120,000 tokens'], ['Stop threshold', '~$30 (~$1 per launch)'], ['Target', 'mission/nav-polish']] as const) {
    await expect(sheet.locator('dt', { hasText: k }).first().locator('xpath=following-sibling::dd[1]')).toHaveText(v);
  }
  await expect(sheet).toContainText('Thresholds may overshoot; worst-case spend unavailable.');
  const details = sheet.locator('details');
  await expect(details).not.toHaveAttribute('open', '');
  await shot(page, 'mission-approve-full');

  // Enter elsewhere grants nothing
  await page.keyboard.press('Enter');
  expect(await approvals()).toEqual([]);

  // keyboard-only Details: every disclosure, plain words
  await sheet.locator('summary', { hasText: 'Details' }).focus();
  await page.keyboard.press('Enter');
  await expect(details).toHaveAttribute('open', '');
  await expect(details.getByRole('heading', { level: 3 })).toHaveText(['Binding', 'Questions', 'Data movement', 'Checks', 'Remaining limits', 'Narrowed', 'Disabled', 'Consequences']);
  await expect(details).toContainText('Q1: default accepted · Label case: sentence case');
  await expect(details).toContainText('author: claude-code, contract ' + 'b'.repeat(64));
  await expect(details).toContainText('"npm" ["test"] in ".", 600 s');
  await expect(details).toContainText('Run by the external verifier, network off.');
  await expect(details).toContainText('workers: 1 (changed from the preset)');
  await expect(details).toContainText('small: lines 50, files 5'); // GM-8: objects as plain words
  await expect(details).toContainText('merge: pr-only');
  await expect(details).toContainText('24 h after approval');
  expect(await sheet.innerText()).not.toMatch(/[{}]|":/); // no raw JSON anywhere on the sheet
  await shot(page, 'mission-approve-details');

  // Approve run asks main exactly once; a cancelled native consent grants nothing and leaves the sheet ready
  await approve.click();
  await expect(approve).toBeEnabled();
  // focus stays in the sheet: the enabled action, or Close when the refocus frame runs before the re-render (Approval.tsx refocus order)
  await expect.poll(() => page.evaluate(() => (document.activeElement?.closest('dialog') ? document.activeElement.textContent : null))).toMatch(/^(Approve run|Close)$/);
  test.info().annotations.push({ type: 'focus after cancel', description: String(await page.evaluate(() => document.activeElement?.textContent)) });
  expect(await approvals()).toEqual(['approve']);
  await expect(sheet).toBeVisible();

  // a narrow window: the sheet fits inside its 16 px margins and the page never scrolls sideways
  await page.setViewportSize({ width: 480, height: 800 });
  const box = await sheet.boundingBox();
  expect(box!.width).toBeLessThanOrEqual(480 - 32 + 0.5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await shot(page, 'mission-approve-narrow');
  if (process.env.XAIBO_SHOT) {
    await setTheme(run.app!, page, 'dark');
    await shot(page, 'mission-approve-narrow-dark');
    await setTheme(run.app!, page, 'light');
  }

  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(review).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'nav-polish' })).toBeVisible();
  expect(await approvals()).toEqual(['approve']);
});
