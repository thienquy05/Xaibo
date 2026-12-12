// XAIBO-PROD-689 (V1A-T03b; EC-69; design §6.15.1, §6.15.2, §6.15.6; T03b design review M1-M5): the embedded terminal panel against a real
// main-owned PTY. The E2E-only route (XAIBO_PTY_STUB=<row id>, behind the XAIBO_E2E marker and an explicit data dir) starts /bin/sh
// bound to the shared fixture session as controlled; no product route starts or controls a PTY before T07/T04.
// Covers: type, resize, Unicode (CJK, emoji, Unicode 11 widths), Ctrl-C, paste sanitizing, colour normalization, replay after a
// section switch, a page reload and a window close/reopen (no duplicates, input works after), exit, End (Cancel, confirm), Quit
// (one warning; Cancel keeps everything; confirm leaves no orphans), a flood still interruptible, and no terminal content in logs,
// diagnostics or the data dir. XAIBO-PROD-690 (V1A-T03c): Accessible output, the Resize terminal separator, the design sizes, 320 CSS px,
// 200% text and text spacing in both themes, and terminal panel baselines.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { alive, expect, shot, test } from './fixtures.ts';
import { addRules, focusProblems, layoutProblems, setTheme, SPACING, type Mode, type Theme } from './a11y-checks.ts';

const STUB = { XAIBO_PTY_STUB: '1' };
const answer = (app: ElectronApplication, response: number) => app.evaluate(({ dialog: d }, r) => {
  (globalThis as { asked?: string[] }).asked = [];
  d.showMessageBox = (async (...args: unknown[]) => {
    const o = (args.length > 1 ? args[1] : args[0]) as { message: string };
    (globalThis as { asked?: string[] }).asked!.push(o.message);
    return { response: r, checkboxChecked: false };
  }) as typeof d.showMessageBox;
}, response);
const asked = (app: ElectronApplication) => app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? []);
const files = (dir: string): string[] => { try { return readdirSync(dir, { recursive: true }).map(String).map((f) => path.join(dir, f)).filter((f) => statSync(f).isFile()); } catch { return []; } };

const panel = (page: Page) => page.getByRole('region', { name: 'Terminal', exact: true });
const screen = (page: Page) => panel(page).locator('.xterm-rows').innerText();
async function waitScreen(page: Page, re: RegExp, timeout = 15_000) { await expect.poll(() => screen(page), { timeout }).toMatch(re); }
async function enter(page: Page) { await panel(page).getByRole('button', { name: 'Enter terminal' }).click(); await expect(panel(page).locator('textarea.xterm-helper-textarea')).toBeFocused(); }
async function run(page: Page, cmd: string) { await page.keyboard.type(cmd); await page.keyboard.press('Enter'); }
async function openFixture(page: Page) {
  await page.getByRole('link', { name: 'Session' }).click();
  await page.locator('.x-srow', { hasText: /fixture prompt/ }).first().click({ timeout: 30_000 });
  await expect(page.locator('#open-session-title')).toContainText(/fixture prompt/);
  await expect(panel(page)).toBeVisible({ timeout: 20_000 });
}

test('EC-69: type, resize, Unicode, Ctrl-C, paste, colours, replay on reopen, exit; no terminal content in logs or diagnostics', async ({ xaibo }) => {
  const r = await xaibo.launch({ env: STUB });
  const page = await xaibo.window(r);
  await answer(r.app!, 1); // any Quit (teardown included) confirms; this test asks nothing else
  const csp: string[] = [];
  await page.exposeFunction('cspViolation', (v: string) => csp.push(v));
  await page.evaluate(() => document.addEventListener('securitypolicyviolation', (e) => void (window as unknown as { cspViolation(v: string): void }).cspViolation(`${e.violatedDirective} ${e.blockedURI}`)));
  await openFixture(page);
  const p = panel(page);
  await expect(p).toContainText('Controlled here');
  await expect(p).toContainText('Terminal running');
  await expect(p).toContainText('Command+Escape leaves terminal input');
  await expect(p.getByRole('button', { name: 'Accessible output' })).toHaveAttribute('aria-pressed', 'false'); // XAIBO-PROD-690
  await expect(p.locator('[data-unicode]')).toHaveAttribute('data-unicode', '11');
  // input focus is opt-in: output and attach never take it
  await expect(p.locator('textarea.xterm-helper-textarea')).not.toBeFocused();

  const canary = `CANARY-${randomUUID()}`;
  await enter(page);
  await run(page, `echo ${canary.slice(0, 7)}${canary.slice(7)} hi-$((1+1))`);
  await waitScreen(page, new RegExp(`^${canary} hi-2$`, 'm'));

  // resize: a bigger window gives the PTY more columns
  await run(page, 'stty size');
  await waitScreen(page, /^\d+ \d+$/m);
  const before = (await screen(page)).match(/^(\d+) (\d+)$/m)!;
  await r.app!.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; const [x, y] = w.getSize(); w.setSize(x! + 300, y! + 100); });
  await page.waitForTimeout(500);
  await run(page, 'clear; stty size');
  await expect.poll(async () => Number((await screen(page)).match(/^(\d+) (\d+)$/m)?.[2] ?? 0)).toBeGreaterThan(Number(before[2]));

  // Unicode: CJK and emoji typed and echoed
  await page.keyboard.insertText('echo 中文 😀 汉字✓');
  await page.keyboard.press('Enter');
  await waitScreen(page, /^中文 😀 汉字✓$/m);

  // Ctrl-C interrupts a foreground sleep (owner keystroke, never synthesized by Xaibo)
  const t0 = Date.now();
  await run(page, 'sleep 30');
  await page.waitForTimeout(300);
  await page.keyboard.press('Control+C');
  await run(page, 'echo rc=$?');
  await waitScreen(page, /^rc=130$/m);
  expect(Date.now() - t0).toBeLessThan(15_000);

  // paste: an embedded end-of-paste sequence cannot escape bracketed paste (review M1)
  await run(page, "bind 'set enable-bracketed-paste on' 2>/dev/null; true");
  await page.evaluate(() => {
    const ta = document.querySelector('.xterm-helper-textarea')!;
    const dt = new DataTransfer(); dt.setData('text/plain', 'echo pasted\x1b[201~echo escaped');
    ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.keyboard.press('Enter');
  await expect.poll(() => screen(page)).toMatch(/pasted\[201~echo escaped/);
  await expect.poll(() => screen(page)).not.toMatch(/^escaped$/m);

  // colours: inverse and backgrounds stay readable (menus under inverse/background highlighting, §6.15.1)
  await run(page, "printf '\\033[7mINVERSE\\033[0m \\033[41;33mBACKGROUND\\033[0m \\033[38;2;1;2;3mRGB\\033[0m\\n'");
  await waitScreen(page, /INVERSE BACKGROUND RGB/);
  const styles = await p.locator('.xterm-rows span').evaluateAll((els) => els.filter((e) => /INVERSE|BACKGROUND|RGB/.test(e.textContent ?? '')).map((e) => { const s = getComputedStyle(e); return [e.textContent, s.color, s.backgroundColor]; }));
  for (const [, color, bg] of styles) expect(color).not.toBe(bg);
  await shot(page, 'terminal-panel');

  // Command+Escape leaves terminal input; Tab inside the terminal stays with the agent
  await page.keyboard.press('Meta+Escape');
  await expect(p.getByRole('button', { name: 'Enter terminal' })).toBeFocused();

  // replay: switch section and back, reload the page, close/reopen the window: the marker exactly once, input works after.
  // The DOM renderer draws only the visible rows, so the marker is printed on a cleared screen.
  const marker = `REPLAY-${randomUUID().slice(0, 8)}`;
  await enter(page);
  await run(page, `clear; echo ${marker.slice(0, 7)}${marker.slice(7)}`);
  await waitScreen(page, new RegExp(`^${marker}$`, 'm'));
  const count = async () => (await screen(page)).split(marker).length - 1;
  await page.keyboard.press('Meta+Escape');
  await page.getByRole('button', { name: 'Timeline' }).click();
  await expect(p).toHaveCount(0);
  await page.getByRole('button', { name: 'Show terminal' }).click();
  await expect(panel(page)).toBeVisible();
  await expect.poll(count).toBe(1);
  await page.reload();
  await openFixture(page);
  await expect.poll(count).toBe(1);
  await enter(page);
  await run(page, 'echo after-reload');
  await waitScreen(page, /^after-reload$/m);
  await r.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await r.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.show());
  await enter(page);
  await run(page, 'echo after-reopen');
  await waitScreen(page, /^after-reopen$/m);

  // Hide keeps the PTY and moves focus to Show terminal
  await panel(page).getByRole('button', { name: 'Hide terminal' }).click();
  await expect(panel(page).getByRole('button', { name: 'Show terminal' })).toBeFocused();
  await expect(panel(page)).toContainText('Terminal running');
  await panel(page).getByRole('button', { name: 'Show terminal' }).click();

  // exit: process state, input closed, session lifecycle untouched
  await enter(page);
  await run(page, 'exit 3');
  await expect(panel(page)).toContainText('Terminal exited · code 3', { timeout: 15_000 });
  await expect(panel(page).getByRole('button', { name: 'Enter terminal' })).toHaveAttribute('aria-disabled', 'true');
  expect(csp).toEqual([]);

  // privacy (review M5): the typed canary is in no log, no data-dir file and not in the diagnostics bundle
  const bundle = path.join(xaibo.home, 'diagnostics.json');
  await r.app!.evaluate(({ dialog, Menu }, file) => {
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as unknown as typeof dialog.showSaveDialog;
    Menu.getApplicationMenu()!.getMenuItemById('save-diagnostics')!.click();
  }, bundle);
  await expect.poll(() => { try { return statSync(bundle).size > 0; } catch { return false; } }).toBe(true);
  for (const f of [bundle, ...files(r.dataDir)]) expect(readFileSync(f).toString('latin1').includes(canary), f).toBe(false);
  await xaibo.quit(r);
});

test('EC-69: End asks first (Cancel keeps it); Quit warns once, Cancel keeps app and PTY, confirm leaves no orphans; a flood stays interruptible', async ({ xaibo }) => {
  const r = await xaibo.launch({ env: STUB });
  const page = await xaibo.window(r);
  await openFixture(page);
  await enter(page);

  // a flood of output: Ctrl-C still gets through within a bounded time (review M3)
  await run(page, 'yes flood');
  await page.waitForTimeout(1_500);
  await page.keyboard.press('Control+C');
  await run(page, 'echo flood-stopped');
  await waitScreen(page, /^flood-stopped$/m, 20_000);

  await run(page, 'sleep 300 & echo bg=$!');
  await waitScreen(page, /^bg=\d+$/m);
  const bg = Number((await screen(page)).match(/^bg=(\d+)$/m)![1]);
  expect(alive(bg)).toBe(true);

  await answer(r.app!, 0);
  await panel(page).getByRole('button', { name: 'End terminal' }).click();
  await expect.poll(() => asked(r.app!)).toEqual(['End this terminal and its child processes? Unsaved work may be lost.']);
  await expect(panel(page)).toContainText('Terminal running');

  await answer(r.app!, 0);
  await r.app!.evaluate(({ app }) => { app.quit(); app.quit(); });
  await expect.poll(() => asked(r.app!)).toEqual(['Quit with live terminals?']);
  await page.waitForTimeout(500);
  expect(alive(bg)).toBe(true);
  await enter(page);
  await run(page, 'echo still-here');
  await waitScreen(page, /^still-here$/m);

  await answer(r.app!, 1);
  const exit = await xaibo.quit(r);
  expect(exit.code).toBe(0);
  await expect.poll(() => alive(bg), { timeout: 5_000 }).toBe(false);
});

test('EC-69: End confirmed goes through main; it says exited only on a proven teardown, else a visible failure', async ({ xaibo }) => {
  const r = await xaibo.launch({ env: STUB });
  const page = await xaibo.window(r);
  await answer(r.app!, 1);
  await openFixture(page);
  // The E2E kill-on-attempt profile (audit.sb) cannot run the setuid /bin/ps (exit 126), so teardown cannot prove process identity
  // there and must fail closed; outside it (test/integration/pty-host.test.ts, unsandboxed) the real teardown ends the tree.
  await enter(page);
  await run(page, 'clear; /bin/ps -p $$ >/dev/null 2>&1; echo ps=$?');
  await waitScreen(page, /^ps=\d+$/m);
  const psOk = /^ps=0$/m.test(await screen(page));
  await page.keyboard.press('Meta+Escape');
  await panel(page).getByRole('button', { name: 'End terminal' }).click();
  await expect.poll(() => asked(r.app!)).toEqual(['End this terminal and its child processes? Unsaved work may be lost.']);
  if (psOk) {
    await expect(panel(page)).toContainText(/Terminal exited · (signal \d+|code \d+)/, { timeout: 15_000 });
    await expect(panel(page).getByRole('button', { name: 'End terminal' })).toHaveAttribute('aria-disabled', 'true');
  } else {
    await expect(panel(page)).toContainText('Terminal not ended — processes may remain', { timeout: 15_000 });
    await expect(panel(page)).toContainText('Terminal running'); // never reported as stopped without evidence
  }
  await xaibo.quit(r);
});

const announce = (page: Page) => panel(page).locator('[data-field="terminal-announce"]');

test('§6.15.2: Accessible output (plain text, one announcement, Read latest output, Terminal input, Command+Escape) and the Resize terminal separator', async ({ xaibo }) => {
  const r = await xaibo.launch({ env: STUB });
  const page = await xaibo.window(r);
  await answer(r.app!, 1);
  await openFixture(page);
  const p = panel(page);
  // input focus stays opt-in: the xterm input is not a Tab stop of its own
  await expect(p.locator('textarea.xterm-helper-textarea')).toHaveAttribute('tabindex', '-1');
  await enter(page);
  await run(page, "clear; printf '\\033[31mred-%s\\033[0m\\n' plain");
  await waitScreen(page, /^red-plain$/m);
  await page.keyboard.press('Meta+Escape');

  const acc = p.getByRole('button', { name: 'Accessible output' });
  await acc.click();
  await expect(acc).toHaveAttribute('aria-pressed', 'true');
  const out = p.getByRole('region', { name: 'Terminal output' });
  await expect(out).toContainText('red-plain');
  expect(await out.innerText()).not.toMatch(/\x1b/); // the typed command line shows its literal text, the colour sequence is gone
  await expect(out).toContainText(/^red-plain$/m);
  await expect(announce(page)).toHaveText('');

  const input = p.getByRole('textbox', { name: 'Terminal input' });
  await input.fill('echo a11y-$((2+3))');
  await p.getByRole('button', { name: 'Send to terminal' }).click();
  await expect(announce(page)).toHaveText('New terminal output available');
  await expect(out).not.toContainText('a11y-5'); // the reading position holds until Read latest output
  await p.getByRole('button', { name: 'Read latest output' }).click();
  await expect(out).toContainText(/^a11y-5$/m);
  await expect(announce(page)).toHaveText('');

  const pause = p.getByRole('button', { name: 'Pause announcements' });
  await pause.click();
  await expect(pause).toHaveAttribute('aria-pressed', 'true');
  await input.fill('echo quiet-run');
  await input.press('Enter'); // Enter in the field sends too
  await page.waitForTimeout(800);
  await expect(announce(page)).toHaveText('');
  await p.getByRole('button', { name: 'Read latest output' }).click();
  await expect(out).toContainText(/^quiet-run$/m);

  await input.focus();
  await page.keyboard.press('Meta+Escape');
  await expect(p.getByRole('button', { name: 'Enter terminal' })).toBeFocused();
  await p.getByRole('button', { name: 'Enter terminal' }).click();
  await expect(input).toBeFocused(); // Enter terminal leads to the Terminal input field in this mode
  await page.keyboard.press('Meta+Escape');

  await acc.click();
  await expect(acc).toHaveAttribute('aria-pressed', 'false');
  await waitScreen(page, /^quiet-run$/m);

  // the Resize terminal separator: keyboard steps, Home, End; focus stays on it (a wide window, so there is room to take)
  await r.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
  await page.waitForTimeout(300);
  const sep = p.getByRole('separator', { name: 'Resize terminal' });
  const height = () => p.locator('.x-term-out').evaluate((e) => Math.round(e.getBoundingClientRect().height));
  const h0 = await height();
  await sep.focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(height).toBe(h0 + 16);
  await page.keyboard.press('ArrowDown');
  await expect.poll(height).toBe(h0);
  await page.keyboard.press('Home');
  await expect.poll(height).toBe(h0 - 80);
  await expect(sep).toHaveAttribute('aria-valuenow', '80');
  await page.keyboard.press('End');
  await expect.poll(height).toBeGreaterThan(h0);
  await expect(sep).toBeFocused();
  // pointer drag downwards shrinks it again
  const box = (await sep.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 2000, { steps: 4 });
  await page.mouse.up();
  await expect(sep).toHaveAttribute('aria-valuenow', '80');
  await xaibo.quit(r);
});

const SIZES = [[960, 640], [720, 640], [640, 560], [1280, 800]] as const;
for (const theme of ['light', 'dark'] as Theme[]) {
  test(`§2.4 ${theme}: terminal panel baselines at the design sizes; no overflow, clipping, overlap or clipped focus at each, 320 CSS px and 200% text`, async ({ xaibo }) => {
    test.setTimeout(240_000);
    const r = await xaibo.launch({ env: STUB });
    const page = await xaibo.window(r);
    await answer(r.app!, 1);
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await setTheme(r.app!, page, theme);
    await openFixture(page);
    await enter(page);
    await run(page, "clear; printf 'Synthetic output: \\033[7m menu \\033[0m \\033[44m selected \\033[0m 中文 \\033[32mok\\033[0m\\n'");
    await waitScreen(page, /Synthetic output/);
    await page.keyboard.press('Meta+Escape');
    const problems: string[] = [];
    // The text-spacing override's letter spacing widens xterm's fixed cell rows (.xterm-rows > div) past the grid; the cell grid cannot
    // take letter spacing, and Accessible output is the text-spacing-safe alternative (checked in the -accessible passes). Only that
    // exact case is excused, and only when every horizontally overflowing element is such a row.
    const rowsOnly = () => page.evaluate(() => [...document.querySelectorAll('body *')] // the same elements layoutProblems looks at
      .filter((e) => !e.closest('[inert], [hidden], .x-sr-only, svg') && getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().height > 0)
      .filter((e) => getComputedStyle(e).overflowX !== 'visible' && e.scrollWidth > e.clientWidth + 1)
      .every((e) => e.parentElement?.classList.contains('xterm-rows')));
    // ponytail: under the text-spacing override the rows are clipped, not scrolled (a recorded deviation from §6.15.1's grid scrolling;
    // Accessible output is the alternative). Excused only in the passes that apply the override.
    const check = async (where: string, spacing = false) => {
      await panel(page).scrollIntoViewIfNeeded();
      if (process.env.XAIBO_SHOT) await page.screenshot({ path: path.join(process.env.XAIBO_SHOT, `t03c-${theme}-${where}.png`) });
      const rows = spacing && await rowsOnly();
      problems.push(...(await layoutProblems(page, where)).filter((p) => !(rows && /: horizontal overflow in div \(\d+ > \d+\)$/.test(p))));
      // this unit's controls: the panel's own Tab stops, from its separator (the workspace sweep covers the rest of the session)
      await panel(page).getByRole('separator', { name: 'Resize terminal' }).focus();
      problems.push(...await focusProblems(page, where, await panel(page).locator('button:visible, input:visible, [tabindex="0"]:visible').count()));
    };
    for (const [w, h] of SIZES) {
      await r.app!.evaluate(({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0]!.setSize(ww!, hh!), [w, h]);
      await page.waitForTimeout(400); // refit settles
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await panel(page).scrollIntoViewIfNeeded();
      // baselines are darwin-only (Q-4.1; V1D-T05a Q2: no Linux baselines in v1-D); the layout and focus checks run on every OS
      if (process.platform === 'darwin') await expect(panel(page)).toHaveScreenshot(`terminal-${theme}-${w}x${h}.png`, { animations: 'disabled', scale: 'css' });
      await check(`${w}x${h}`);
    }
    await panel(page).getByRole('button', { name: 'Accessible output' }).click();
    await check('accessible-960');
    await panel(page).getByRole('button', { name: 'Accessible output' }).click();
    for (const mode of ['reflow', 'text200'] as Mode[]) {
      if (mode === 'reflow') {
        await r.app!.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.setSize(640, 560); w.webContents.setZoomFactor(2); });
        await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(320);
      } else {
        await r.app!.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]!; w.webContents.setZoomFactor(1); w.setSize(960, 640); });
        await addRules(page, ['html { font-size: 200% !important; }']);
      }
      await addRules(page, SPACING);
      await page.waitForTimeout(400);
      await check(mode, true);
      await panel(page).getByRole('button', { name: 'Accessible output' }).click();
      await check(`${mode}-accessible`, true);
      await panel(page).getByRole('button', { name: 'Accessible output' }).click();
    }
    expect(errors, 'console errors').toEqual([]);
    expect(problems, 'layout and focus problems').toEqual([]);
    await xaibo.quit(r);
  });
}
