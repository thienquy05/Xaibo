// XAIBO-PROD-529 (P5-T18 part 3a; design §6.4; look D-P5-09): the Session list as a history browser in the packaged app.
// Synthetic Claude sessions in two folders plus the Codex/Antigravity fixtures: the mode group (aria-pressed, roving
// arrows without activation, Enter activates), empty Archived/Trash, search with emphasized snippets, the coverage note
// and zero matches, clearing the search, the agent filter, a folder group from Projects and folders, and no horizontal scroll at
// the minimum window. Pin/Keep/Trash rows need part 3b's actions (their lines are covered at U level).
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, openSessions, seedCodexAgy, shot, test } from './fixtures.ts';

const sid = (i: number) => `00000000-0000-4000-8000-00000000ab${String(i).padStart(2, '0')}`;
function claude(home: string, i: number, cwd: string, prompt: string) {
  const dir = path.join(home, '.claude', 'projects', cwd.replaceAll('/', '-'));
  mkdirSync(dir, { recursive: true });
  const line = { parentUuid: null, type: 'user', uuid: `00000000-0000-4000-8000-00000000cd${String(i).padStart(2, '0')}`, timestamp: `2026-11-1${i}T10:00:00.000Z`,
    cwd, sessionId: sid(i), entrypoint: 'cli', message: { role: 'user', content: prompt } };
  writeFileSync(path.join(dir, `${sid(i)}.jsonl`), `${JSON.stringify(line)}\n`);
}
const rows = (page: Page) => page.getByRole('list', { name: 'Sessions' }).getByRole('listitem');
const modes = (page: Page) => page.getByRole('group', { name: 'Session list mode' });

test('Session list browsing: modes, search, agent filter, folder group', async ({ xaibo }) => {
  test.setTimeout(150_000);
  xaibo.touchStore(() => {
    claude(xaibo.home, 1, '/tmp/xaibo-fixture/atlas', 'Add a token bucket rate limiter to the public endpoints');
    claude(xaibo.home, 2, '/tmp/xaibo-fixture/notes', 'Summarize the meeting notes');
    seedCodexAgy(xaibo.home);
  });
  const run = await xaibo.launch();
  const page = await xaibo.window(run);
  await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
  await openSessions(page);
  const pane = page.getByRole('region', { name: 'Session list' });
  await expect(rows(page).filter({ hasText: 'rate limiter' })).toHaveCount(1, { timeout: 20_000 });
  await expect(rows(page).filter({ hasText: 'meeting notes' })).toHaveCount(1);
  await expect(pane.getByRole('heading', { name: 'All sessions' })).toBeVisible();

  // the mode group (XAIBO-PROD-693, design §6.4 DD5): All sessions, Live, Archived; arrows move focus without activating; Enter
  // activates and keeps focus; Trash and Suppressed sit under the list's More actions
  const all = modes(page).getByRole('button', { name: 'All sessions' });
  await expect(modes(page).getByRole('button')).toHaveText(['All sessions', 'Live', 'Archived']);
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await all.focus();
  await page.keyboard.press('ArrowRight');
  const live = modes(page).getByRole('button', { name: 'Live' });
  await expect(live).toBeFocused();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('End');
  const archived = modes(page).getByRole('button', { name: 'Archived' });
  await expect(archived).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(archived).toHaveAttribute('aria-pressed', 'true');
  await expect(archived).toBeFocused();
  await expect(pane.getByText('No archived sessions.')).toBeVisible();
  const listMenu = page.getByRole('menu', { name: 'More list actions' });
  await pane.getByRole('button', { name: 'More list actions' }).click();
  await expect(listMenu.getByRole('menuitemcheckbox')).toHaveText(['Trash', 'Suppressed']);
  await listMenu.getByRole('menuitemcheckbox', { name: 'Trash' }).click();
  await expect(pane.getByRole('button', { name: 'More list actions' })).toBeFocused();
  await expect(pane.getByText('Trash is empty.')).toBeVisible();
  await expect(modes(page).locator('[aria-pressed="true"]')).toHaveCount(0);
  await pane.getByRole('button', { name: 'More list actions' }).click();
  await expect(listMenu.getByRole('menuitemcheckbox', { name: 'Trash' })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await live.click();
  await expect(pane.getByRole('searchbox', { name: 'Search sessions' })).toBeHidden();
  await expect(pane.getByRole('button', { name: 'Filters' })).toHaveCount(0);
  await all.click();
  await expect(rows(page).filter({ hasText: 'rate limiter' })).toHaveCount(1);

  // search: the settled query applies without Apply and keeps focus in the field; matched terms emphasized as text; the
  // coverage note behind About search
  const search = pane.getByRole('searchbox', { name: 'Search sessions' });
  await expect(pane.getByRole('search').getByRole('button', { name: 'Apply' })).toHaveCount(0);
  await expect(async () => {
    await search.fill('limiter');
    await search.press('Enter'); // review: Enter re-runs the same query while the index fills
    await expect(rows(page).filter({ hasText: 'rate limiter' })).toHaveCount(1, { timeout: 1_000 });
    await expect(rows(page)).toHaveCount(1, { timeout: 1_000 });
  }).toPass({ timeout: 30_000 }); // the content index fills after the import
  await expect(search).toBeFocused();
  await expect(pane.getByRole('heading', { name: 'Matches' })).toBeVisible();
  await expect(pane.getByText('Search relevance')).toBeVisible();
  await expect(rows(page).first().locator('[data-field="snippet"] mark')).toHaveText(['limiter']);
  const coverage = pane.getByText('Search covers retained indexed content; incomplete sources may have gaps. Only the first 64 KiB of each item is searchable.');
  await expect(coverage).toBeHidden();
  await pane.getByRole('button', { name: 'About search' }).click();
  await expect(coverage).toBeVisible();
  await shot(page, 'history-search-light');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await shot(page, 'history-search-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await search.fill('zzzunmatched');
  await search.press('Enter'); // Enter applies at once
  await expect(pane.getByText('No matches. Change filters or clear search.')).toBeVisible();
  await expect(search).toBeFocused();
  await search.fill('');
  await expect(rows(page).filter({ hasText: 'meeting notes' })).toHaveCount(1);

  // the agent filter, in the Filters region; the active filter stays named while it is collapsed
  const filters = pane.getByRole('button', { name: 'Filters' });
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await filters.click();
  await expect(filters).toHaveAttribute('aria-expanded', 'true');
  const region = pane.getByRole('region', { name: 'Filters' });
  await region.getByLabel('Agent').selectOption('codex');
  await region.getByRole('button', { name: 'Apply' }).click();
  await expect(rows(page).filter({ hasText: 'meeting notes' })).toHaveCount(0);
  await expect(rows(page).locator('[data-field="agent"]')).toHaveText([/codex/]);
  await expect(pane.locator('[data-field="filter-summary"]')).toHaveText(/^Filtered: /);
  await region.getByRole('button', { name: 'Reset' }).click();
  await expect(rows(page).filter({ hasText: 'meeting notes' })).toHaveCount(1);
  await expect(pane.locator('[data-field="filter-summary"]')).toHaveCount(0);

  // Projects and folders, in the same region: a cwd group without a repository says so; picking it filters and keeps focus on it
  const atlas = region.getByRole('button', { name: /^atlas/ });
  await expect(atlas).toBeVisible({ timeout: 15_000 });
  await expect(region.getByText('Repository grouping unavailable').first()).toBeVisible();
  await atlas.click();
  await expect(atlas).toHaveAttribute('aria-pressed', 'true');
  await expect(atlas).toBeFocused();
  await expect(rows(page).filter({ hasText: 'meeting notes' })).toHaveCount(0);
  await expect(rows(page).filter({ hasText: 'rate limiter' })).toHaveCount(1);
  await expect(pane.locator('[data-field="filter-summary"]')).toHaveText('Filtered: atlas');
  await shot(page, 'history-group-light');
  await region.getByRole('button', { name: 'Reset' }).click(); // review: Reset clears Projects and folders too
  await expect(atlas).toHaveAttribute('aria-pressed', 'false');
  await expect(region.getByRole('button', { name: 'All projects' })).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page).filter({ hasText: 'meeting notes' })).toHaveCount(1);

  // the minimum window: no horizontal page scroll
  await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(640, 560));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await shot(page, 'history-640');
});
