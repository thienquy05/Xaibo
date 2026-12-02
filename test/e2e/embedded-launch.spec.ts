// XAIBO-PROD-699 (V1A-T07; FR-24, EC-20, EC-76, EC-85; design §6.15.2, §6.15.3, OQ-V1A-4): embedded launch and the resume lock.
// The launch dialog offers External terminal (checked), Embedded terminal and a disabled Agent protocol with its reason; Embedded
// uses the same preview and native grant, then main starts the agent in a PTY (no Terminal). Until the provisional row binds
// (reliable session evidence) the terminal is visible but input stays off ("Ownership unavailable — awaiting session evidence");
// the binding opens the session with its terminal Controlled here, input reaches the agent, and a second Resume is locked
// (Details says why). End (confirmed in main) leaves no orphan. A synthetic agent stands in for Claude: it writes one synthetic
// transcript under its pre-allocated session id, then echoes its input.
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, shot, test } from './fixtures.ts';

// The synthetic agent only prints and echoes; the test writes its transcript through touchStore (the audit allows store writes only there).
const FAKE = `#!/bin/sh
case "$1" in
  --session-id) echo "synthetic agent ready"; exec cat ;;
  --resume) echo "synthetic agent resumed"; exec cat ;;
esac
echo "2.1.319 (Claude Code)"
`;
const line = (id: string, cwd: string, uuid: string, parent: string | null, text: string) => `${JSON.stringify({ parentUuid: parent, isSidechain: false, type: 'user', uuid,
  timestamp: new Date().toISOString(), userType: 'external', entrypoint: 'cli', cwd, sessionId: id, version: '2.1.319', message: { role: 'user', content: text } })}\n`;
const stubDialogs = (app: ElectronApplication) => app.evaluate(({ dialog: d }) => {
  const g = globalThis as unknown as { xaiboBoxes: { title: string; message: string }[] };
  g.xaiboBoxes = [];
  d.showMessageBox = (async (...args: unknown[]) => {
    const o = args.at(-1) as { title: string; message: string; buttons: string[] };
    g.xaiboBoxes.push({ title: o.title, message: o.message });
    await new Promise((r) => setTimeout(r, 900)); // past the grant's click guard
    return { response: 1, checkboxChecked: false };
  }) as typeof d.showMessageBox;
});
const boxes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { xaiboBoxes: { title: string; message: string }[] }).xaiboBoxes);
const panel = (page: Page) => page.getByRole('region', { name: 'Terminal', exact: true });
const screen = (page: Page) => panel(page).locator('.xterm-rows').innerText();

test('EC-20 embedded: launch embedded, bound Controlled here with input, a second resume locked; exit frees it; an embedded resume locks again', async ({ xaibo }) => {
  test.setTimeout(120_000);
  writeFileSync(path.join(xaibo.home, 'bin', 'claude'), FAKE, { mode: 0o755 });
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const cwd = path.join(xaibo.home, 'embedded project');
  mkdirSync(cwd);
  await stubDialogs(run.app!);
  await page.getByRole('link', { name: 'Session' }).click();
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Launch an agent' });
  await expect(dialog.getByRole('combobox', { name: 'Agent' })).toHaveValue('claude', { timeout: 20_000 });
  await dialog.getByRole('textbox', { name: 'Working directory' }).fill(cwd);
  const dest = dialog.getByRole('group', { name: 'Launch destination' });
  await expect(dest.getByRole('radio', { name: 'External terminal' })).toBeChecked();
  await expect(dest.getByRole('radio', { name: 'Agent protocol' })).toBeDisabled();
  await expect(dest).toContainText('No verified agent protocol support');
  await dest.getByRole('radio', { name: 'Embedded terminal' }).check();
  const preview = dialog.getByRole('region', { name: 'Command preview' });
  await expect(preview).toContainText("'--session-id' '", { timeout: 20_000 });
  await shot(page, 'embedded-launch-dialog');
  const id = (await preview.innerText()).match(/'--session-id' '([0-9a-f-]{36})'/)![1]!;
  await dialog.getByRole('button', { name: 'Launch embedded' }).click();

  // before binding: the Starting… pane shows the running terminal, input off, ownership unavailable
  const pane = page.locator('.x-provisional-pane');
  await expect(panel(page)).toContainText('Ownership unavailable — awaiting session evidence', { timeout: 20_000 });
  await expect.poll(() => screen(page), { timeout: 15_000 }).toMatch(/synthetic agent ready/);
  await expect(pane).toContainText('Running in an embedded terminal');
  await expect(pane.getByRole('button', { name: 'Remove provisional row' })).toHaveCount(0); // review H1: End, never Remove, while it runs
  await shot(page, 'embedded-starting-pane');
  const dir = path.join(xaibo.home, '.claude', 'projects', '-embedded-launch'), file = path.join(dir, `${id}.jsonl`), real = realpathSync(cwd);
  xaibo.touchStore(() => { mkdirSync(dir, { recursive: true }); writeFileSync(file, line(id, real, '00000000-0000-4000-8000-0000000e0711', null, 'embedded synthetic prompt')); });

  // the binding (the synthetic transcript) opens the session with its terminal, Controlled here
  await expect(page.locator('#open-session-title')).toContainText('embedded synthetic prompt', { timeout: 30_000 });
  const p = panel(page);
  await expect(p).toContainText('Controlled here', { timeout: 20_000 });
  await expect.poll(() => screen(page), { timeout: 15_000 }).toMatch(/synthetic agent ready/);
  await p.getByRole('button', { name: 'Enter terminal' }).click();
  await page.keyboard.type('hello embedded');
  await page.keyboard.press('Enter');
  await expect.poll(() => screen(page), { timeout: 15_000 }).toMatch(/^hello embedded$/m);
  await shot(page, 'embedded-controlled-session');
  // XAIBO-PROD-705: every badge follows the terminal, the list row included
  await expect(page.locator('.x-srow', { hasText: 'embedded synthetic prompt' }).first()).toContainText('Controlled here');
  const grants = (await boxes(run.app!)).filter((b) => b.title === 'Grant launch');
  expect(grants.map((b) => b.message)).toEqual([expect.stringContaining('embedded terminal')]);

  // EC-20: a session Controlled here is locked against a second resume; Details says why
  const head = page.locator('.x-open-head');
  await expect(head.getByRole('button', { name: /^Resume/ })).toHaveCount(0, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(page.locator('[data-field="resume"]')).toContainText('Resume: Controlled here: this session already runs in an embedded terminal');
  await page.getByRole('button', { name: 'Close details' }).click();

  // the agent exits (EOF to the synthetic agent; End's teardown needs /bin/ps, which the E2E audit profile denies, T03c): the lock goes
  await p.getByRole('button', { name: 'Enter terminal' }).click();
  await page.keyboard.press('Control+D');
  await expect(p).toContainText(/exited/i, { timeout: 20_000 });

  // embedded resume of the session Xaibo owned (plan V1A-T07): the warning names the destination, then it binds again, Controlled
  // here, and a second resume is locked again
  // the lock goes with the terminal: Resume comes back without reopening the session
  await head.getByRole('button', { name: 'Resume embedded' }).click({ timeout: 20_000 });
  // the exited session is not proven idle: the warning names the destination it continues with
  const warn = page.getByRole('dialog', { name: 'Resume may create concurrent work' });
  await expect(warn).toBeVisible({ timeout: 10_000 });
  await warn.getByRole('button', { name: 'Resume embedded anyway' }).click();
  await expect.poll(() => screen(page), { timeout: 20_000 }).toMatch(/synthetic agent resumed/);
  xaibo.touchStore(() => appendFileSync(file, line(id, real, '00000000-0000-4000-8000-0000000e0712', '00000000-0000-4000-8000-0000000e0711', 'embedded resumed prompt')));
  await expect(panel(page)).toContainText('Controlled here', { timeout: 30_000 });
  await expect(head.getByRole('button', { name: /^Resume/ })).toHaveCount(0, { timeout: 20_000 });
  await panel(page).getByRole('button', { name: 'Enter terminal' }).click();
  await page.keyboard.press('Control+D');
  await expect(panel(page)).toContainText(/exited/i, { timeout: 20_000 });
  expect(errors).toEqual([]);
});
