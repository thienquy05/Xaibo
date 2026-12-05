// XAIBO-PROD-727 (V1B-T09b; S-17, FR-35, design §6.16.3, §6.16.6, D-B-07): the Tools and skills disclosure in the Agent Map
// integration panel, in the packaged app over the real service and the T09a inspector. Synthetic config only, inside the run's
// temp home: a Claude user config with one mcpServers key (its value and an oauthAccount carry canaries), a personal skill
// manifest and a skill folder without one; a Codex config.toml with one mcp_servers table. Claude: both items, Configured
// observed (source, This profile, read time), Loaded/Connected and Activated/Called Unknown with their reasons; the filter by
// pointer and keyboard (manual activation); the absence note and source limits; no canary anywhere in the page. Codex: its
// server, Connected Unknown, its limits. Light and dark captures for the visual check (XAIBO_SHOT). Nothing is installed.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, shot, test } from './fixtures.ts';

test('Tools and skills: configured evidence observed, other facets Unknown with reasons, filter, keyboard, no config values', async ({ xaibo }) => {
  test.setTimeout(120_000);
  const home = xaibo.home;
  const claudeConfig = JSON.stringify({ mcpServers: { 'example-server': { command: '/bin/canary-command', env: { API_KEY: 'canary-secret' } } }, oauthAccount: { emailAddress: 'canary-account' } });
  xaibo.touchStore(() => {
    // the default profile reads <home>/.claude.json, an env profile <root>/.claude.json: both hold the same synthetic config
    writeFileSync(path.join(home, '.claude.json'), claudeConfig);
    writeFileSync(path.join(home, '.claude', '.claude.json'), claudeConfig);
    mkdirSync(path.join(home, '.claude', 'skills', 'example-skill'), { recursive: true });
    writeFileSync(path.join(home, '.claude', 'skills', 'example-skill', 'SKILL.md'), '---\nname: example-skill\ndescription: Synthetic skill for the inspector check.\n---\ncanary-body\n');
    mkdirSync(path.join(home, '.claude', 'skills', 'no-manifest'), { recursive: true });
    writeFileSync(path.join(home, '.codex', 'config.toml'), '[mcp_servers.example-codex]\ncommand = "canary-codex"\n');
  });
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Agent Map' }).click();
  await page.getByRole('group', { name: 'Agent Map view' }).getByRole('button', { name: 'Agents' }).click();
  await page.getByRole('button', { name: /^Claude Code · / }).click();
  const pane = page.getByRole('region', { name: 'Integration: Claude Code' });
  await expect(pane.getByRole('heading', { level: 2 })).toBeFocused();

  const summary = pane.locator('summary', { hasText: 'Tools and skills' });
  await expect(summary).toBeVisible();
  await summary.focus();
  await page.keyboard.press('Enter'); // a native disclosure: Enter opens it and reads the evidence
  const items = pane.getByRole('list', { name: 'Tools and skills items' });
  await expect(items.getByRole('listitem')).toHaveCount(2, { timeout: 15_000 });
  const skill = items.getByRole('listitem').filter({ hasText: 'example-skill' }), server = items.getByRole('listitem').filter({ hasText: 'example-server' });
  await expect(skill).toContainText('Skill · This profile');
  await expect(skill).toContainText(/Configured\s*Observed · Skill manifest · This profile · read \d{4}-\d\d-\d\d \d\d:\d\d/);
  await expect(skill).toContainText('LoadedUnknown — runtime inventory not verified');
  await expect(skill).toContainText('ActivatedUnknown — no verified invocation mapping');
  await expect(server).toContainText('Tool server · This profile');
  await expect(server).toContainText(/Observed · User config · This profile · read \d{4}-/);
  await expect(server).toContainText('ConnectedUnknown — runtime inventory not verified');
  await expect(server).toContainText('CalledUnknown — no verified invocation mapping');
  await expect(server.locator('.x-sr-only').first()).toHaveText(/^example-server, Configured: Observed; source User config, scope This profile, observed \d{4}-/); // copy row §8
  await expect(items).not.toContainText('no-manifest'); // a folder without a validated manifest is not an item
  await expect(pane).toContainText('Missing evidence does not prove absence.');
  await pane.locator('summary', { hasText: 'Source limits' }).click();
  await expect(pane).toContainText('Plugin-provided servers and skills are not read.');
  expect(await page.content()).not.toMatch(/canary/); // keys and manifest names only, never a value, an account or a body

  // filter: a manual selector; arrows move focus only, Enter selects, focus stays
  const filter = pane.getByRole('group', { name: 'Tools and skills filter' });
  await expect(filter.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  await filter.getByRole('button', { name: 'Tool servers' }).click();
  await expect(items.getByRole('listitem')).toHaveCount(1);
  await expect(items).toContainText('example-server');
  await page.keyboard.press('ArrowLeft');
  await expect(filter.getByRole('button', { name: 'Skills' })).toBeFocused();
  await expect(filter.getByRole('button', { name: 'Tool servers' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  await expect(filter.getByRole('button', { name: 'Skills' })).toHaveAttribute('aria-pressed', 'true');
  await expect(filter.getByRole('button', { name: 'Skills' })).toBeFocused();
  await expect(items.getByRole('listitem')).toHaveCount(1);
  await expect(items).toContainText('example-skill');
  await filter.getByRole('button', { name: 'All' }).click();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await summary.scrollIntoViewIfNeeded();
    await shot(page, `inspector-claude-${scheme}`);
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // Codex: its configured server; Connected has no collected runtime status; its own limits
  await page.getByRole('button', { name: /^Codex · / }).click();
  const codex = page.getByRole('region', { name: 'Integration: Codex' });
  await expect(codex.getByRole('heading', { level: 2 })).toBeFocused();
  await codex.locator('summary', { hasText: 'Tools and skills' }).click();
  const codexItems = codex.getByRole('list', { name: 'Tools and skills items' });
  await expect(codexItems.getByRole('listitem')).toHaveCount(1, { timeout: 15_000 });
  await expect(codexItems).toContainText(/example-codex\s*Tool server · This profile/);
  await expect(codexItems).toContainText(/Observed · User config · This profile · read \d{4}-/);
  await expect(codexItems).toContainText('ConnectedUnknown — no collected runtime status');
  await codex.locator('summary', { hasText: 'Source limits' }).click();
  await expect(codex).toContainText('Codex skills are not read: location not verified.');
  expect(await page.content()).not.toMatch(/canary/);

  // narrow: the items wrap, no horizontal scrolling in the panel
  await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(720, 800));
  await expect.poll(() => codex.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, 'inspector-codex-narrow');
  expect(errors).toEqual([]);
  await xaibo.quit(run);
});
