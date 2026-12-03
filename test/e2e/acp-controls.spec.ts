// XAIBO-PROD-710 (V1A-T06b; S-30, EC-88; design .handoff/v1a-t06b-design.md scope 7, §6.15.4): Agent protocol controls for agy through the
// real product path. The fixture home's bin/agy is a wrapper around the T06 fake agent (test/fixtures/acp/fake-agent.ts: --version prints
// 1.5.6, then ACP over stdio with its scenario from fake-acp.json in its cwd). Launch → Agent protocol → main's native grant (stubbed,
// 900 ms > CLICK_MS) → the Owned controls region; Send prompt → Permission requested card (Deny first, nothing answerable at once) →
// Allow once → Response sent (the fake logged the chosen option); End through its sheet (the fake is gone). Launched without sandbox-exec
// like owned-controls.spec.ts (setuid /bin/ps cannot run under Seatbelt; owner 2026-12-03).
// ponytail: Codex app-server Resume and Fork (design scope 7, D-A-16) have no E2E here: unit tests only (flow-appserver-resume.test.ts,
// appserver-control.test.ts): a stored app-server-eligible Codex row cannot be seeded in E2E without a real rollout of that kind. Add
// it when a synthetic app-server rollout fixture can be seeded.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { alive, expect, shot, test } from './fixtures.ts';

const FAKE = path.join(import.meta.dirname, '..', 'fixtures', 'acp', 'fake-agent.ts');
const answer = (app: ElectronApplication) => app.evaluate(({ dialog: d }) => {
  d.showMessageBox = (async () => { await new Promise((r) => setTimeout(r, 900)); return { response: 1, checkboxChecked: false }; }) as typeof d.showMessageBox;
});
const region = (page: Page) => page.getByRole('region', { name: 'Owned controls' });

test('Agent protocol (agy): launch through the grant, prompt, Allow once, End', async ({ xaibo }) => {
  const agy = path.join(xaibo.home, 'bin', 'agy');
  writeFileSync(agy, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${process.execPath}' '${FAKE}' "$@"\n`);
  chmodSync(agy, 0o755);
  mkdirSync(path.join(xaibo.home, '.gemini', 'antigravity-cli'), { recursive: true }); // agy's profile root: its default profile exists
  const cwd = path.join(xaibo.home, 'acp project');
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, 'fake-acp.json'), JSON.stringify({ scenario: 'permission' }));
  const real = realpathSync(cwd);
  const r = await xaibo.launch({ unaudited: true });
  const page = await xaibo.window(r);
  await answer(r.app!);
  await page.getByRole('link', { name: 'Session' }).click();
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Launch an agent' });
  await expect(dialog.getByRole('combobox', { name: 'Agent' })).toHaveValue('claude', { timeout: 20_000 });
  await dialog.getByRole('combobox', { name: 'Agent' }).selectOption('agy');
  await dialog.getByRole('textbox', { name: 'Working directory' }).fill(cwd);
  await dialog.getByRole('radio', { name: 'Agent protocol' }).check();
  await expect(dialog.getByRole('region', { name: 'Command preview' })).toContainText("'acp'", { timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Launch with agent protocol' }).click();
  const own = region(page);
  await expect(own).toBeVisible({ timeout: 30_000 });
  await expect(own.getByRole('button', { name: 'Send prompt' })).not.toHaveAttribute('aria-disabled', 'true', { timeout: 20_000 });
  await own.getByRole('textbox', { name: 'Prompt' }).fill('Write the file please');
  await own.getByRole('button', { name: 'Send prompt' }).click();
  const card = own.locator('article', { hasText: 'Permission requested' }).first();
  await expect(card).toContainText('Write file', { timeout: 15_000 });
  await expect(card).toContainText('Location: notes.txt');
  const html = await card.innerHTML();
  expect(html.indexOf('>Deny<')).toBeLessThan(html.indexOf('>Allow once<'));
  await page.waitForTimeout(400);
  await shot(page, 'acp-controls-card');
  await card.getByRole('button', { name: 'Allow once' }).click();
  await expect(card).toContainText('Response sent', { timeout: 15_000 });
  const log = () => (existsSync(path.join(real, 'acp-log.jsonl')) ? readFileSync(path.join(real, 'acp-log.jsonl'), 'utf8') : '');
  await expect.poll(() => /"optionId":"opt-allow"/.test(log())).toBe(true);
  const pid = Number((log().match(/"pid":(\d+)/) ?? [])[1]);
  await own.getByRole('button', { name: 'End agent' }).click();
  if (pid) await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
  await expect(region(page)).toHaveCount(0, { timeout: 10_000 });
  await xaibo.quit(r);
});
