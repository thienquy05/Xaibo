// XAIBO-PROD-659 (V1M-T16d; design §6.14.3, D-M-15): the New mission intake in the packaged app, and the carried main intakeOp cases: a
// cancelled folder pick, a picked path that does not exist (realpath failure), an existing folder that is not a repository, a second pick
// while one is open (busy), then the full flow on a synthetic repository (question markup literal, an answer, a default accepted
// individually, Approve inputs -> the draft's page). main's log keeps codes only: no slug, path, question or answer text. Synthetic data only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures.ts';

const SLUG = 'zq-intake-probe-7';
const tasks = JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Labels read well' }],
  questions: [{ id: 'q1', text: 'Tabs <b>or</b> spaces?', blocking: true }, { id: 'q2', text: 'Keep the old labels?', blocking: false, default: 'Yes' }],
  tasks: [{ id: 'nav-labels', title: 'Nav labels', role: 'code', tier: 'small', deps: [], claims: ['src/nav.ts'], acceptance: ['AC-1'], agent: 'claude-code', tags: [],
    checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }] }] });

test('New mission: picker cancel, realpath failure, not a repository, busy; then answer, accept a default, Approve inputs; codes-only log', async ({ xaibo }) => {
  test.setTimeout(180_000);
  const base = path.dirname(xaibo.home);
  const wt = path.join(base, 'repo-intake');
  mkdirSync(path.join(wt, '.git', 'objects'), { recursive: true });
  mkdirSync(path.join(wt, '.git', 'refs'));
  writeFileSync(path.join(wt, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const root = path.join(wt, 'docs', 'missions', SLUG);
  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'prd.md'), '# PRD\n\nNavigation labels.\n');
  writeFileSync(path.join(root, 'plan.md'), '# Plan\n\nOne task.\n');
  writeFileSync(path.join(root, 'tasks.json'), tasks);
  const plain = path.join(base, 'not-a-repo');
  mkdirSync(plain, { recursive: true });

  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  // main's native folder sheet, stubbed: the pick and an optional hold are set per case
  await run.app!.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { pick: { canceled: boolean; filePaths: string[] }; hold: Promise<void> | null };
    g.pick = { canceled: true, filePaths: [] };
    g.hold = null;
    dialog.showOpenDialog = (async () => { if (g.hold) await g.hold; return g.pick; }) as typeof dialog.showOpenDialog;
  });
  const pick = (p: string | null) => run.app!.evaluate((_e, x) => { (globalThis as unknown as { pick: unknown }).pick = x === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [x] }; }, p);
  const call = (req: unknown) => page.evaluate((r) => (window as unknown as { xaibo: { mission(x: unknown): Promise<unknown> } }).xaibo.mission(r), req);

  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Missions' }).click();
  await page.getByRole('button', { name: 'New mission' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New mission' })).toBeFocused();
  const name = page.getByRole('textbox', { name: 'Mission name' });
  const choose = page.getByRole('button', { name: 'Choose repository…' });
  await name.fill('Bad Name');
  await choose.click();
  await expect(page.getByText('Use lowercase letters, digits and hyphens.')).toBeVisible();
  await expect(name).toBeFocused();

  await name.fill(SLUG);
  await expect(page.getByText(`Write docs/missions/${SLUG}/prd.md, plan.md and tasks.json in the repository first.`)).toBeVisible();
  if (process.env.XAIBO_SHOT) await page.screenshot({ path: path.join(process.env.XAIBO_SHOT, 'intake-start.png') });
  await choose.click();
  await expect(page.getByText('No folder chosen.')).toBeVisible();

  await pick(path.join(base, 'does-not-exist'));
  await choose.click();
  await expect(page.getByText('That folder is not a Git repository root.')).toBeVisible();

  // the service reads the denied roots from the login environment at boot: wait until it answers for real
  await pick(plain);
  await expect.poll(async () => JSON.stringify(await call({ op: 'intakeOpen', slug: SLUG })), { timeout: 30_000 }).toContain('not-repository');
  await choose.click();
  await expect(page.getByText('That folder is not a Git repository root.')).toBeVisible();

  // busy: a second open while main's folder sheet is still open
  await run.app!.evaluate(() => { const g = globalThis as unknown as { hold: Promise<void> | null; release: () => void }; g.hold = new Promise<void>((r) => { g.release = r; }); });
  await pick(null);
  const first = call({ op: 'intakeOpen', slug: SLUG });
  await expect.poll(async () => JSON.stringify(await call({ op: 'intakeOpen', slug: SLUG }))).toContain('busy');
  await run.app!.evaluate(() => { const g = globalThis as unknown as { hold: Promise<void> | null; release: () => void }; g.hold = null; g.release(); });
  expect(await first).toMatchObject({ status: 'cancelled' });

  // the full flow
  await pick(wt);
  await choose.click();
  await expect(page.getByRole('heading', { level: 1, name: `New mission · ${SLUG}` })).toBeFocused();
  await expect(page.locator('.x-qtext').first()).toContainText('Tabs <b>or</b> spaces?');
  await expect(page.locator('.x-qtext b')).toHaveCount(0);
  const approve = page.getByRole('button', { name: 'Approve inputs' });
  await expect(approve).toBeDisabled();
  if (process.env.XAIBO_SHOT) await page.screenshot({ path: path.join(process.env.XAIBO_SHOT, 'intake-review.png'), fullPage: true }); // no paths on this page
  await expect(page.getByText('Answer question (q1)').first()).toBeVisible();
  await page.getByRole('textbox', { name: 'Your answer, question q1' }).fill('Spaces, synthetic answer');
  await page.getByRole('button', { name: 'Save answer' }).first().click();
  await expect(page.getByText('Answer saved.')).toBeVisible();
  await expect(page.getByText('q1 · Blocking · Answered')).toBeVisible();
  await expect(page.getByText('Answer: Spaces, synthetic answer')).toBeVisible();
  await page.getByRole('button', { name: 'Accept default' }).click();
  await expect(page.getByText('Default accepted.', { exact: true })).toBeVisible();
  await expect(page.locator('#intake-q-1-state')).toBeFocused();
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByRole('heading', { level: 1, name: SLUG })).toBeFocused();
  await expect(page.locator('.x-mhead')).toContainText('Awaiting approval');

  // D-M-15 log shape: outcome codes, never the slug, a path, the question or the answer
  const log = readFileSync(path.join(run.dataDir, 'logs', 'xaibo.log'), 'utf8');
  for (const line of ['mission_intakeOpen_cancelled', 'mission_intakeOpen_not-repository', 'mission_intakeAnswer_ok', 'mission_intakeDefault_ok', 'mission_intakeApprove_ok']) expect(log).toContain(line);
  for (const secret of [SLUG, base, 'synthetic answer', 'Tabs', 'Keep the old labels']) expect(log).not.toContain(secret);
  expect(log).not.toContain('mission_intakeClose_not-found'); // code review 4: the service closed it on approve; no second close
});
