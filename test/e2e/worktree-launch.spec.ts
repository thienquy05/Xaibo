// XAIBO-PROD-702/703 (V1A-T09/T10; design .handoff/v1a-t09-t10-design.md, design §6.15.3 and §6.15.5): New worktree in the launch
// dialog, on the packaged app with the stubbed Terminal spawner (XAIBO_LAUNCH_STUB=1) and a synthetic repository the test makes in
// its temp HOME. New worktree is disabled outside a repository, with a checkout filter and without git (XAIBO_GIT_STUB=none, honoured
// only under the XAIBO_E2E marker). The preview names every write category and shows the setup script (control and bidi characters
// visible, never run); Create worktree is confirmed in main's native sheet; the reconciled result launches into the new cwd. Ignored
// candidates start unchecked; a copied file arrives; a skipped selection says may be partial. Removal is previewed, confirmed in
// main's sheet, removes the directory and keeps the branch. A worktree whose metadata vanished reconciles to Worktree may be partial
// after a restart and blocks launch. Labels follow design §6.15.3/§6.15.5.
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { resolveGit } from '../../src/service/worktrees/engine.ts';
import { expect, shot, test } from './fixtures.ts';

const GIT = resolveGit();
test.skip(GIT === null, 'no usable git on this machine');

const stubDialogs = (app: ElectronApplication) => app.evaluate(({ dialog: d }) => {
  const g = globalThis as unknown as { xaiboBoxes: { title: string; detail: string }[] };
  g.xaiboBoxes = [];
  d.showMessageBox = (async (...args: unknown[]) => {
    const o = args.at(-1) as { title: string; detail: string };
    g.xaiboBoxes.push({ title: o.title, detail: o.detail });
    await new Promise((r) => setTimeout(r, 900)); // past the click guard
    return { response: 1, checkboxChecked: false };
  }) as typeof d.showMessageBox;
});
const boxes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { xaiboBoxes: { title: string; detail: string }[] }).xaiboBoxes);

/** A synthetic repository under the test HOME: a.txt, an ignored secret.env and cache/ (one file, one escaping link), a setup script with a bidi override. */
function makeRepo(home: string, name = 'wt-project', o: { filter?: boolean } = {}) {
  const repo = path.join(home, name);
  mkdirSync(repo);
  const env = { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const g = (...args: string[]) => execFileSync(GIT!, ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], { cwd: repo, env, encoding: 'utf8' }).trim();
  g('-c', 'init.defaultBranch=main', 'init', '-q');
  writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  writeFileSync(path.join(repo, '.gitignore'), 'secret.env\ncache/\n');
  mkdirSync(path.join(repo, 'script'));
  writeFileSync(path.join(repo, 'script', 'setup'), `#!/bin/sh\n# synthetic \u{202e}setup\ntouch ${path.join(home, 'setup-ran')}\n`);
  if (o.filter) writeFileSync(path.join(repo, '.gitattributes'), '*.bin filter=lfs\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  writeFileSync(path.join(repo, 'secret.env'), 'ignored canary\n');
  mkdirSync(path.join(repo, 'cache'));
  writeFileSync(path.join(repo, 'cache', 'f1'), 'f1\n');
  symlinkSync('../../outside', path.join(repo, 'cache', 'escape'));
  return { repo: realpathSync(repo), g };
}
async function openLaunch(page: Page, cwd: string) {
  await page.getByRole('link', { name: 'Session' }).click();
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Launch an agent' });
  await expect(dialog.getByRole('combobox', { name: 'Agent' })).toHaveValue('claude', { timeout: 20_000 });
  await dialog.getByRole('textbox', { name: 'Working directory' }).fill(cwd);
  return dialog;
}
async function previewWorktree(page: Page, cwd: string, branch: string) {
  const dialog = await openLaunch(page, cwd);
  const box = dialog.getByRole('checkbox', { name: 'New worktree' });
  await expect(box).toBeEnabled({ timeout: 20_000 });
  await expect(box).not.toBeChecked();
  await box.check();
  await dialog.getByRole('textbox', { name: 'Branch' }).fill(branch);
  await dialog.getByRole('button', { name: 'Preview worktree' }).click();
  return dialog;
}

test('New worktree is disabled outside a repository, with a checkout filter, and without git', async ({ xaibo }) => {
  const plain = path.join(xaibo.home, 'plain');
  mkdirSync(plain);
  const { repo: filtered } = makeRepo(xaibo.home, 'filtered', { filter: true });
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  let dialog = await openLaunch(page, plain);
  await expect(dialog.getByRole('checkbox', { name: 'New worktree' })).toBeDisabled({ timeout: 20_000 });
  await expect(dialog).toContainText('cwd is not in a verified git repository');
  await dialog.getByRole('textbox', { name: 'Working directory' }).fill(filtered);
  await expect(dialog.getByRole('checkbox', { name: 'New worktree' })).toBeDisabled({ timeout: 20_000 });
  await expect(dialog).toContainText(/filter/i);
  await xaibo.quit(run);
  const nogit = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1', XAIBO_GIT_STUB: 'none' } });
  const page2 = await xaibo.window(nogit);
  const { repo } = makeRepo(xaibo.home);
  dialog = await openLaunch(page2, repo);
  await expect(dialog.getByRole('checkbox', { name: 'New worktree' })).toBeDisabled({ timeout: 20_000 });
  await expect(dialog).toContainText('git unavailable');
});

test('preview lists every write and the setup script, never run; Create worktree, then Launch runs in the new worktree; an existing branch is refused', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const { repo, g } = makeRepo(xaibo.home);
  g('branch', 'taken');
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  await stubDialogs(run.app!);
  let dialog = await previewWorktree(page, repo, 'taken');
  await expect(dialog).toContainText(/branch.*exists/i, { timeout: 20_000 });
  await expect(dialog.getByRole('button', { name: 'Create worktree' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  dialog = await previewWorktree(page, repo, 'feature/e2e');
  const writes = dialog.getByRole('region', { name: 'Writes' });
  await expect(writes).toContainText('wt-project-feature-e2e', { timeout: 20_000 });
  for (const t of ['refs/heads/feature/e2e', 'checkout files', '.git', 'worktree metadata', 'Xaibo']) await expect(writes).toContainText(t);
  const setup = dialog.getByRole('region', { name: 'Setup script — shown only, never run' });
  await expect(setup).toContainText('script/setup');
  await expect(setup).toContainText('\\' + 'u202E'); // the bidi override shown as text (design §6.3, review L10)
  await expect(setup.getByRole('button', { name: /run/i })).toHaveCount(0);
  await shot(page, 'worktree-preview');
  await dialog.getByRole('button', { name: 'Create worktree' }).click();
  await expect(dialog).toContainText('feature/e2e', { timeout: 30_000 });
  const wt = path.join(path.dirname(repo), 'wt-project-feature-e2e');
  await expect.poll(() => existsSync(path.join(wt, 'a.txt')), { timeout: 30_000 }).toBe(true); // the branch name shows before creation ends
  expect(existsSync(path.join(xaibo.home, 'setup-ran'))).toBe(false);
  await dialog.getByRole('button', { name: 'Launch in terminal' }).click();
  await expect(page.getByRole('heading', { name: 'Starting…', level: 2 })).toBeFocused({ timeout: 20_000 });
  const stub = path.join(run.dataDir, 'logs', 'launch-stub.jsonl');
  await expect.poll(() => existsSync(stub)).toBe(true);
  const script = (JSON.parse(readFileSync(stub, 'utf8').trim().split('\n').at(-1)!) as { script: string }).script;
  expect(script).toContain(`cd -- '${realpathSync(wt)}' || exit 1`);
  expect((await boxes(run.app!)).map((b) => b.title)).toEqual(['Create worktree', 'Grant launch']);
});

test('ignored files start unchecked; a copied file arrives after measurement; a skipped selection says may be partial', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const { repo } = makeRepo(xaibo.home);
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  await stubDialogs(run.app!);
  const dialog = await previewWorktree(page, repo, 'feature/copy');
  const ignored = dialog.getByRole('region', { name: 'Ignored files' });
  const secret = ignored.getByRole('checkbox', { name: 'secret.env' });
  const cache = ignored.getByRole('checkbox', { name: 'cache' });
  await expect(secret).not.toBeChecked({ timeout: 20_000 });
  await expect(cache).not.toBeChecked();
  await secret.check();
  await ignored.getByRole('combobox', { name: 'Policy for secret.env' }).selectOption({ label: 'Copy' });
  await cache.check();
  await expect(ignored).toContainText('15 B', { timeout: 20_000 });
  await shot(page, 'worktree-ignored');
  await dialog.getByRole('button', { name: 'Create worktree' }).click();
  await expect(dialog).toContainText('may be partial', { timeout: 30_000 });
  const wt = path.join(path.dirname(repo), 'wt-project-feature-copy');
  expect(readFileSync(path.join(wt, 'secret.env'), 'utf8')).toBe('ignored canary\n');
  expect(existsSync(path.join(wt, 'cache', 'f1'))).toBe(true);
  expect(existsSync(path.join(wt, 'cache', 'escape'))).toBe(false);
});

test('removal: the preview discloses deletions and Branch retained; confirmed in main, the directory goes and the branch stays', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const { repo, g } = makeRepo(xaibo.home);
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  await stubDialogs(run.app!);
  const dialog = await previewWorktree(page, repo, 'feature/rm');
  await dialog.getByRole('button', { name: 'Create worktree' }).click();
  await dialog.getByRole('button', { name: 'Preview removal' }).click({ timeout: 30_000 });
  await expect(dialog).toContainText('Branch retained', { timeout: 20_000 });
  await expect(dialog).toContainText('feature/rm');
  await shot(page, 'worktree-removal');
  await dialog.getByRole('button', { name: 'Remove worktree' }).click();
  const wt = path.join(path.dirname(repo), 'wt-project-feature-rm');
  await expect.poll(() => existsSync(wt), { timeout: 30_000 }).toBe(false);
  expect(g('branch', '--list', 'feature/rm')).toContain('feature/rm');
  expect((await boxes(run.app!)).map((b) => b.title)).toEqual(['Create worktree', 'Remove worktree']);
});

test('a worktree whose metadata vanished reconciles to Worktree may be partial after a restart and blocks launch', async ({ xaibo }) => {
  test.setTimeout(150_000);
  const { repo } = makeRepo(xaibo.home);
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  await stubDialogs(run.app!);
  const dialog = await previewWorktree(page, repo, 'feature/partial');
  await dialog.getByRole('button', { name: 'Create worktree' }).click();
  await expect(dialog.getByRole('button', { name: 'Launch in terminal' })).toBeVisible({ timeout: 30_000 });
  await xaibo.quit(run);
  rmSync(path.join(repo, '.git', 'worktrees', 'wt-project-feature-partial'), { recursive: true });
  const again = await xaibo.launch({ dataDir: run.dataDir, env: { XAIBO_LAUNCH_STUB: '1' } });
  const page2 = await xaibo.window(again);
  const d2 = await openLaunch(page2, path.join(path.dirname(repo), 'wt-project-feature-partial'));
  await expect(d2).toContainText('Worktree may be partial', { timeout: 20_000 });
  await expect(d2.getByRole('button', { name: 'Launch in terminal' })).toBeDisabled();
  await expect(d2.getByRole('button', { name: 'Preview removal' })).toBeVisible();
});

// ---- v1-A gate round 1, GA-3 (.handoff/gateA-r1-triage.md): WorktreeSection has no renderer unit seam (effects and replies), so E2E ----

test('GA-3 f2: a creation that ends failed or partial keeps Launch unavailable in the dialog', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const { repo } = makeRepo(xaibo.home);
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  await stubDialogs(run.app!);
  const dialog = await previewWorktree(page, repo, 'feature/fail');
  await expect(dialog.getByRole('region', { name: 'Writes' })).toContainText('wt-project-feature-fail', { timeout: 20_000 });
  const gitDir = path.join(repo, '.git');
  chmodSync(gitDir, 0o555); // git cannot add the worktree's metadata after the preview: the creation does not end created
  try {
    await dialog.getByRole('button', { name: 'Create worktree' }).click();
    await expect(dialog).toContainText('Worktree may be partial', { timeout: 30_000 });
  } finally { chmodSync(gitDir, 0o755); }
  await page.waitForTimeout(1_500); // the launch preview for the original cwd has had time to arrive
  const launch = dialog.getByRole('button', { name: 'Launch in terminal' });
  expect((await launch.count()) === 0 || (await launch.isDisabled()), 'Launch re-enabled in the original folder after a failed or partial creation').toBe(true);
});

test('GA-3 f1: changing the working directory clears the worktree preview made for the previous folder', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const { repo } = makeRepo(xaibo.home);
  const { repo: other } = makeRepo(xaibo.home, 'wt-other');
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  const dialog = await previewWorktree(page, repo, 'feature/f1');
  const writes = dialog.getByRole('region', { name: 'Writes' });
  await expect(writes).toContainText('wt-project-feature-f1', { timeout: 20_000 });
  await dialog.getByRole('textbox', { name: 'Working directory' }).fill(other);
  await page.waitForTimeout(1_500); // past the options debounce: the new folder's options have arrived
  await expect(dialog.getByRole('checkbox', { name: 'New worktree' })).toBeEnabled({ timeout: 20_000 });
  await expect(writes).toHaveCount(0);
  await expect(dialog).not.toContainText('wt-project-feature-f1');
  await expect(dialog.getByRole('button', { name: 'Create worktree' })).not.toBeEnabled();
});

test('GA-3 f3: ignored candidates show their total and page with More; a long removal list says how many more', async ({ xaibo }) => {
  test.setTimeout(150_000);
  const { repo, g } = makeRepo(xaibo.home);
  appendFileSync(path.join(repo, '.gitignore'), '*.log\n');
  g('commit', '-qam', 'ignore logs');
  for (let i = 0; i < 105; i++) writeFileSync(path.join(repo, `n${String(i).padStart(3, '0')}.log`), 'log\n');
  for (let i = 0; i < 60; i++) writeFileSync(path.join(repo, 'cache', `g${String(i).padStart(2, '0')}`), 'g\n');
  rmSync(path.join(repo, 'cache', 'escape')); // every selected entry copies, so the removal preview is not refused
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  await stubDialogs(run.app!);
  const dialog = await previewWorktree(page, repo, 'feature/f3');
  const ignored = dialog.getByRole('region', { name: 'Ignored files' });
  await expect(ignored.getByRole('checkbox')).toHaveCount(100, { timeout: 20_000 }); // one page of the 107 candidates
  await expect(ignored).toContainText('107');
  await ignored.getByRole('button', { name: /more/i }).click();
  await expect(ignored.getByRole('checkbox')).toHaveCount(107, { timeout: 20_000 });
  await ignored.getByRole('checkbox', { name: 'cache' }).check();
  await expect(ignored).toContainText('Selected:', { timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Create worktree' }).click();
  await dialog.getByRole('button', { name: 'Preview removal' }).click({ timeout: 30_000 });
  const removal = dialog.getByRole('region', { name: 'Removal preview' });
  await expect(removal).toContainText('Branch retained', { timeout: 20_000 });
  await expect(removal).toContainText(/and \d+ more/);
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md, Renderer); unit cover in test/unit/renderer/workspace-live.test.ts ----

test('GA-6 R-R1: nine paced selection changes each measure and Create stays possible (main keeps 8 previews)', async ({ xaibo }) => {
  test.setTimeout(150_000);
  const { repo, g } = makeRepo(xaibo.home);
  appendFileSync(path.join(repo, '.gitignore'), '*.log\n');
  g('commit', '-qam', 'ignore logs');
  for (let i = 0; i < 9; i++) writeFileSync(path.join(repo, `p${i}.log`), 'log\n');
  const run = await xaibo.launch({ env: { XAIBO_LAUNCH_STUB: '1' } });
  const page = await xaibo.window(run);
  await stubDialogs(run.app!);
  const dialog = await previewWorktree(page, repo, 'feature/r1');
  const ignored = dialog.getByRole('region', { name: 'Ignored files' });
  for (let i = 0; i < 9; i++) { // paced: each selection change is measured before the next one
    await ignored.getByRole('checkbox', { name: `p${i}.log` }).check({ timeout: 20_000 });
    await expect(ignored).toContainText(new RegExp(`Selected: ${4 * (i + 1)} B, \\d+ entries`), { timeout: 20_000 });
  }
  await expect(dialog).not.toContainText('expired');
  const create = dialog.getByRole('button', { name: 'Create worktree' });
  await expect(create).toBeEnabled();
  await create.click();
  await expect(dialog).toContainText('Worktree created: feature/r1', { timeout: 30_000 });
  for (let i = 0; i < 9; i++) expect(existsSync(path.join(path.dirname(repo), 'wt-project-feature-r1', `p${i}.log`))).toBe(true);
});
