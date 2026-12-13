// XAIBO-PROD-658 (V1M-T16c; design §6.14.6/§6.14.7, D-M-17, D-M-21): Settings -> Autonomy and Mission setup in the packaged app, and the
// Missions list setup notice. The setup commands carry this Mac's user name and paths: this spec never reads their text and takes no
// screenshot with them open (design review 6). Synthetic data only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures.ts';

test('Settings -> Autonomy: thresholds required, a preset and thresholds saved and read back, a service rejection on its field', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Settings' }).click();
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Autonomy', exact: true }) });
  await expect(section.getByText('Balanced · 2 workers · 2 h · Small merges')).toBeVisible();
  await expect(page.getByText('Not saved yet: missions cannot be approved until both thresholds are saved.')).toBeVisible();
  if (process.env.XAIBO_SHOT) await section.screenshot({ path: path.join(process.env.XAIBO_SHOT, 'settings-autonomy.png') });

  await section.getByRole('button', { name: 'Save' }).click();
  const tokens = section.getByRole('textbox', { name: 'Token threshold' });
  await expect(tokens).toBeFocused();
  await expect(tokens).toHaveAttribute('aria-invalid', 'true');
  await expect(section.locator('#autonomy-tokens-error')).toHaveText('Required.');

  await section.getByRole('radio', { name: /^Cautious/ }).check();
  await tokens.fill('120000');
  await section.getByRole('textbox', { name: 'Cost threshold (~$)' }).fill('30');
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.getByText('Saved.')).toBeVisible();

  // read back after leaving Settings
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Dashboard' }).click();
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Settings' }).click();
  await expect(section.getByRole('radio', { name: /^Cautious/ })).toBeChecked();
  await expect(section.getByRole('textbox', { name: 'Token threshold' })).toHaveValue('120000');
  await expect(page.getByText('Not saved yet')).toHaveCount(0);

  // the service decides ranges: 0 workers comes back on the Workers field
  await section.getByText('Advanced', { exact: true }).click();
  await section.getByRole('textbox', { name: 'Workers' }).fill('0');
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.locator('#autonomy-workers-error')).toHaveText('Not valid.');
  await expect(section.getByRole('textbox', { name: 'Workers' })).toBeFocused();
  await expect(section.getByRole('checkbox', { name: /Codex/ })).toBeDisabled();
});

test('Settings -> Mission setup: state and containment in words, Recheck; a cancelled containment check writes no record (D-M-21); the Missions notice', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  const call = (req: unknown) => page.evaluate((r) => (window as unknown as { xaibo: { mission(x: unknown): Promise<unknown> } }).xaibo.mission(r), req);
  // code review 1 (D-M-21): a synthetic earlier record (fake hashes: Out of date here) must survive a cancelled check byte for byte
  const recordPath = path.join(run.dataDir, 'missions', 'containment.json');
  mkdirSync(path.dirname(recordPath), { recursive: true });
  const record = JSON.stringify({ profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'c'.repeat(64), macosBuild: '1A1', at: 1_800_000_000_000, positive: true, controls: [] });
  writeFileSync(recordPath, record);
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Settings' }).click();
  const section = page.locator('section', { has: page.getByRole('heading', { name: 'Mission setup' }) });
  await expect(section.getByText('Containment check', { exact: true })).toBeVisible();
  await expect(section.getByText('Out of date: run it again')).toBeVisible();
  if (process.platform === 'linux') { // XAIBO-PROD-796 (L05c-F4): the Linux reason from the first read, before any Recheck; no containment check
    await expect(section.getByText('Unavailable on Linux: no check containment')).toBeVisible();
    await expect(section.getByRole('button', { name: 'Run containment check' })).toHaveCount(0);
    expect(await call({ op: 'missionContainment' })).toEqual({ status: 'refused', code: 'unavailable' }); // review 2: main refuses too
    return;
  }
  // the commands exist only when the plan could be drafted (the E2E Mac has no pinned Claude copy); never their text
  await expect(section.getByText(/^Setup commands$|^Commands unavailable\.$/)).toHaveCount(1);
  if (process.env.XAIBO_SHOT) await section.screenshot({ path: path.join(process.env.XAIBO_SHOT, 'settings-mission-setup.png') }); // disclosures closed

  await section.getByRole('button', { name: 'Recheck' }).click();
  await expect(section.getByText(/^Rechecked\.|^Recheck result unavailable\./)).toBeVisible({ timeout: 30_000 });

  // D-M-21: Cancel on main's native confirmation keeps the previous state; nothing is written
  await run.app!.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox; });
  await section.getByRole('button', { name: 'Run containment check' }).click();
  await expect(section.getByText('Cancelled. The previous result is kept.')).toBeVisible();
  expect(readFileSync(recordPath, 'utf8')).toBe(record);
  await expect(section.getByText('Out of date: run it again')).toBeVisible();

  // the Missions list says Setup incomplete only when the owner can act; Open setup lands on this section
  const s = await call({ op: 'missionSetup' }) as { value: { state: string } };
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Missions' }).click();
  if (['needs-setup', 'needs-baseline', 'problems'].includes(s.value.state)) {
    await page.getByRole('link', { name: 'Open setup' }).click();
    await expect(page.getByRole('heading', { name: 'Mission setup' })).toBeFocused();
  } else {
    await expect(page.getByText('Setup incomplete')).toHaveCount(0);
  }
});
