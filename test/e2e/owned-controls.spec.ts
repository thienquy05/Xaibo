// XAIBO-PROD-709 (V1A-T05b; EC-68, S-22; design .handoff/v1a-t05b-design.md, §6.15.4, mock D-A-14): Owned controls through the real product
// path. The fixture home's bin/codex is replaced by the T05 process fake (writeFakeCodex: --version prints 0.160.0, then a scripted
// app-server reading scenario.json from its cwd); Launch → Agent protocol → main's native grant (stubbed, 900 ms > CLICK_MS) → the Owned
// controls region. Covers: identity, Native identity, the EC-68 visibility line, Send prompt → Prompt sent, a Permission requested card
// (Deny then Allow once; nothing answerable at once), Allow once → Response sent (the fake received accept for that request), Deny
// through the Cancel-default sheet (Cancel keeps the card, Deny sends decline), no focus theft on arrival, the process exiting →
// Request disconnected and Control unavailable, End through its sheet (the fake is gone), A11Y names, and no prompt or command text
// in logs, diagnostics or the data dir.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { alive, expect, shot, test } from './fixtures.ts';
import { loadScenario, writeFakeCodex } from '../fixtures/fake-codex-appserver.ts';

const PROMPT = 'Run the owned listing please';
/** main's message boxes: each answer in turn (then 1), after CLICK_MS; every box recorded. */
const answer = (app: ElectronApplication, answers: number[]) => app.evaluate(({ dialog: d }, list) => {
  const g = globalThis as unknown as { boxes: { message: string; detail?: string; buttons: string[]; defaultId: number; cancelId: number }[]; answers: number[] };
  g.boxes = []; g.answers = [...list];
  d.showMessageBox = (async (...args: unknown[]) => {
    g.boxes.push(args.at(-1) as never);
    await new Promise((r) => setTimeout(r, 900));
    return { response: g.answers.length ? g.answers.shift()! : 1, checkboxChecked: false };
  }) as typeof d.showMessageBox;
}, answers);
const boxes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { boxes: { message: string; detail?: string; buttons: string[]; defaultId: number; cancelId: number }[] }).boxes);
const files = (dir: string): string[] => { try { return readdirSync(dir, { recursive: true }).map(String).map((f) => path.join(dir, f)).filter((f) => statSync(f).isFile()); } catch { return []; } };
const region = (page: Page) => page.getByRole('region', { name: 'Owned controls' });

async function setup(home: string, scenario: string) {
  writeFakeCodex(path.join(home, 'bin'));
  const cwd = path.join(home, `owned ${scenario}`);
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, 'scenario.json'), JSON.stringify(loadScenario(scenario)));
  return { cwd, real: realpathSync(cwd) };
}
async function launchOwned(page: Page, cwd: string) {
  await page.getByRole('link', { name: 'Session' }).click();
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Launch an agent' });
  await expect(dialog.getByRole('combobox', { name: 'Agent' })).toHaveValue('claude', { timeout: 20_000 });
  await dialog.getByRole('combobox', { name: 'Agent' }).selectOption('codex');
  await dialog.getByRole('textbox', { name: 'Working directory' }).fill(cwd);
  await dialog.getByRole('radio', { name: 'Agent protocol' }).check();
  await expect(dialog.getByRole('region', { name: 'Command preview' })).toContainText("'app-server'", { timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Launch with agent protocol' }).click();
  await expect(region(page)).toBeVisible({ timeout: 30_000 });
}

test('Owned controls: launch through the grant, prompt, Allow once, Deny with Cancel then confirm, End; nothing in logs', async ({ xaibo }) => {
  const { cwd, real } = await setup(xaibo.home, 'approval');
  const r = await xaibo.launch({ unaudited: true }); // owner 2026-12-03: setuid /bin/ps cannot run under sandbox-exec (fixtures.ts unaudited)
  const page = await xaibo.window(r);
  await answer(r.app!, [1, 0, 1, 1]); // grant; Deny sheet Cancel; Deny sheet Deny; End
  await launchOwned(page, cwd);
  const g = await boxes(r.app!);
  expect(g.map((b) => [b.message.split('\n')[0], b.buttons, b.defaultId, b.cancelId])).toEqual([['Allow Xaibo to start this agent for Owned controls?', ['Cancel', 'Grant launch'], 0, 0]]);
  expect(g[0]!.detail).toContain('Template: ["app-server"]');

  const own = region(page);
  await expect(own.getByRole('heading', { name: 'Owned controls' })).toBeVisible();
  await expect(own).toContainText('Default');
  await expect(own).toContainText('Codex Desktop / VS Code visibility not verified for this thread');
  await own.getByText('Native identity').click();
  await expect(own).toContainText(/Thread [0-9a-f-]{36} · app-server 0\.160\.0/);
  await shot(page, 'owned-controls-start');

  await own.getByRole('textbox', { name: 'Prompt' }).fill(PROMPT);
  const sendBtn = own.getByRole('button', { name: 'Send prompt' });
  await sendBtn.click();
  await expect(own).toContainText(/Prompt sent · \d{2}:\d{2}/, { timeout: 15_000 });
  const card = own.locator('article', { hasText: 'Permission requested' }).first();
  await expect(card).toContainText('Run command', { timeout: 15_000 });
  await expect(card).toContainText('Command: ls -la');
  await expect(sendBtn).toBeFocused(); // no focus theft on arrival
  await expect(card.getByRole('button', { name: 'Allow once' })).toBeVisible();
  await page.waitForTimeout(400); // the 300 ms guard (M3)
  await shot(page, 'owned-controls-card');
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(card).toContainText('Response sent', { timeout: 15_000 });
  const log = () => (existsSync(path.join(real, 'fake-appserver.log')) ? readFileSync(path.join(real, 'fake-appserver.log'), 'utf8') : '');
  await expect.poll(() => /"result":\{"decision":"accept"\}/.test(log())).toBe(true);

  // a second turn: Deny goes through main's Cancel-default sheet
  await expect(sendBtn).not.toHaveAttribute('aria-disabled', 'true', { timeout: 15_000 });
  await own.getByRole('textbox', { name: 'Prompt' }).fill(PROMPT);
  await sendBtn.click();
  const second = own.locator('article', { hasText: 'Permission requested' }).nth(1);
  await expect(second.getByRole('button', { name: 'Deny' })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(400);
  await second.getByRole('button', { name: 'Deny' }).click(); // sheet answered Cancel
  await expect.poll(async () => (await boxes(r.app!)).length).toBe(2);
  await expect(second).not.toContainText('Response sent');
  await second.getByRole('button', { name: 'Deny' }).click(); // sheet answered Deny
  await expect(second).toContainText('Response sent', { timeout: 15_000 });
  await expect.poll(() => /"result":\{"decision":"decline"\}/.test(log())).toBe(true);
  const deny = (await boxes(r.app!))[1]!;
  expect([deny.message, deny.buttons, deny.defaultId, deny.cancelId]).toEqual(['Deny this request?', ['Cancel', 'Deny'], 0, 0]);
  expect(deny.detail).toContain('Codex · Default profile · owned approval');

  const pid = Number(readFileSync(path.join(real, 'fake-appserver.pid'), 'utf8'));
  expect(alive(pid)).toBe(true);
  await own.getByRole('button', { name: 'End agent' }).click();
  await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
  await expect(region(page)).toHaveCount(0, { timeout: 10_000 });
  expect(await page.evaluate(() => document.activeElement?.tagName ?? 'BODY')).not.toBe('BODY'); // code review L8: focus lands on a heading, never the page body

  await xaibo.quit(r);
  const leaked = files(r.dataDir).filter((f) => { try { const t = readFileSync(f, 'latin1'); return t.includes(PROMPT) || t.includes('ls -la'); } catch { return false; } });
  expect(leaked).toEqual([]);
});

test('Owned controls: the process exits with a request pending → Request disconnected, Control unavailable, draft kept, actions off', async ({ xaibo }) => {
  const { cwd } = await setup(xaibo.home, 'exit');
  const r = await xaibo.launch({ unaudited: true }); // owner 2026-12-03: setuid /bin/ps cannot run under sandbox-exec (fixtures.ts unaudited)
  const page = await xaibo.window(r);
  await answer(r.app!, [1]);
  await launchOwned(page, cwd);
  const own = region(page);
  await own.getByRole('textbox', { name: 'Prompt' }).fill(PROMPT);
  await own.getByRole('button', { name: 'Send prompt' }).click();
  await expect(own).toContainText('Request disconnected — response not sent', { timeout: 15_000 });
  await expect(own).toContainText('Control unavailable — connection lost');
  await own.getByRole('textbox', { name: 'Prompt' }).fill('A draft that stays');
  await expect(own.getByRole('button', { name: 'Send prompt' })).toHaveAttribute('aria-disabled', 'true');
  await expect(own.getByRole('textbox', { name: 'Prompt' })).toHaveValue('A draft that stays');
  for (const name of ['Deny', 'Allow once']) await expect(own.getByRole('button', { name }).first()).toHaveAttribute('aria-disabled', 'true');
  await shot(page, 'owned-controls-lost');
  await xaibo.quit(r);
});
