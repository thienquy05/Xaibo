// V1C-T08c (XAIBO-PROD-761, run 400; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 section 5; design §6.17.4): an MCP
// interrupt request through the real product path. A synthetic Codex rollout gives the fake app-server's thread a stored session row;
// Launch → Agent protocol starts the owned channel (Controlled here) and a prompt starts a turn; two synthetic registrations are
// written into the isolated data dir; the test is the MCP client (src/mcp/live.ts, the same code xaibo-mcp runs). The request appears in
// Needs attention without taking focus; Review opens main's native warning (stubbed; the exact request is captured): Cancel sends
// nothing and the agent hears "cancelled"; Interrupt reaches the fake app-server as turn/interrupt for the bound turn and the agent
// hears "requested". Settled entries can be dismissed. Synthetic ids and paths only.
import { mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, REPO, shot, test } from './fixtures.ts';
import { loadScenario, writeFakeCodex } from '../fixtures/fake-codex-appserver.ts';
import { loadGrant } from '../../src/mcp/grants.ts';
import { liveClient, type ControlAnswer } from '../../src/mcp/live.ts';
import { createGrant, updateGrant } from '../../src/service/mcp-grants.ts';
import { liveKey } from '../../src/shared/hook-protocol.ts';

type Box = { message: string; detail?: string; buttons: string[]; defaultId: number; cancelId: number };
/** main's message boxes: each answer in turn, after the click guard; every box recorded. */
const answer = (app: ElectronApplication, answers: number[]) => app.evaluate(({ dialog: d }, list) => {
  const g = globalThis as unknown as { boxes: Box[]; answers: number[] };
  g.boxes = []; g.answers = [...list];
  d.showMessageBox = (async (...args: unknown[]) => {
    g.boxes.push(args.at(-1) as never);
    await new Promise((r) => setTimeout(r, 900));
    return { response: g.answers.length ? g.answers.shift()! : 0, checkboxChecked: false };
  }) as typeof d.showMessageBox;
}, answers);
const boxes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { boxes: Box[] }).boxes);

const sc = loadScenario('approval');
/** The simple-turn rollout with the fake thread's id and the owned cwd. */
function seedRollout(home: string, cwd: string) {
  const dir = path.join(REPO, 'test', 'fixtures', 'synthetic', 'codex', '0.160.0', 'simple-turn');
  const name = readdirSync(dir).find((f) => f.startsWith('rollout-'))!;
  const id = /([0-9a-f-]{36})\.jsonl$/.exec(name)![1]!;
  const text = readFileSync(path.join(dir, name), 'utf8').replaceAll(id, sc.ids.thread).replaceAll('/tmp/xaibo-fixture/alpha', cwd);
  const out = path.join(home, '.codex', 'sessions', '2026', '01', '01');
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, name.replace(id, sc.ids.thread)), text);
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
  await expect(page.getByRole('region', { name: 'Owned controls' })).toBeVisible({ timeout: 30_000 });
}

test('MCP interrupt: the request waits in Needs attention; the dialog shows the exact request; Cancel sends nothing; Interrupt reaches the bound turn', async ({ xaibo }) => {
  writeFakeCodex(path.join(xaibo.home, 'bin'));
  const cwd = path.join(xaibo.home, 'owned mcp');
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, 'scenario.json'), JSON.stringify(sc));
  xaibo.touchStore(() => seedRollout(xaibo.home, cwd));
  const r = await xaibo.launch({ unaudited: true }); // as owned-controls.spec.ts: setuid /bin/ps cannot run under sandbox-exec
  const page = await xaibo.window(r);
  await answer(r.app!, [1]); // the launch grant
  await launchOwned(page, cwd);
  const own = page.getByRole('region', { name: 'Owned controls' });
  await own.getByRole('textbox', { name: 'Prompt' }).fill('Synthetic listing request');
  await own.getByRole('button', { name: 'Send prompt' }).click();
  await expect(own.locator('article', { hasText: 'Permission requested' }).first()).toBeVisible({ timeout: 15_000 }); // the turn runs

  // the stored row of the owned thread, and two registrations that may read it and ask for interrupts
  const db = new DatabaseSync(path.join(r.dataDir, 'xaibo.db'), { readOnly: true });
  let row: { id: number; profile_id: string; cwd: string } | undefined;
  await expect.poll(() => (row = db.prepare('SELECT id, profile_id, cwd FROM sessions WHERE agent = ? AND native_session_id = ?').get('codex', sc.ids.thread) as typeof row) !== undefined,
    { timeout: 30_000 }).toBe(true);
  const claude = (db.prepare("SELECT id FROM profiles WHERE agent = 'claude' LIMIT 1").get() as { id: string }).id;
  db.close();
  const scope = { profiles: [{ agent: 'codex', profile: row!.profile_id }], projects: [{ kind: 'cwd' as const, path: row!.cwd }] };
  const regs = [0, 1].map(() => { const id = createGrant(r.dataDir, { client: { agent: 'claude', profile: claude } }).id; updateGrant(r.dataDir, id, 1, { sessions: scope, usage: [], control: true }); return id; });
  const session = { id: row!.id, k: liveKey('codex', row!.profile_id, sc.ids.thread) };
  const ask = (reg: string) => liveClient(r.dataDir).control(loadGrant(r.dataDir, reg)!, session);
  const log = () => (existsSync(path.join(cwd, 'fake-appserver.log')) ? readFileSync(path.join(cwd, 'fake-appserver.log'), 'utf8') : '');

  await page.getByRole('link', { name: 'Dashboard' }).click();
  await page.getByRole('button', { name: /^Needs attention/ }).click();
  const focused = () => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}#${a.id}[${a.getAttribute('aria-controls') ?? ''}]` : ''; });
  const before = await focused();

  // 1. Cancel: nothing is sent; the agent hears cancelled
  await answer(r.app!, [0]);
  const first: Promise<ControlAnswer> = ask(regs[0]!);
  const group = page.getByRole('list', { name: 'Interrupt requests' });
  await expect(group.getByRole('listitem')).toHaveCount(1, { timeout: 15_000 });
  await expect(group).toContainText('Interrupt requested');
  await expect(group).toContainText('→ Codex');
  await expect(page.getByRole('button', { name: /^Needs attention/ })).toContainText(/Needs attention [1-9]/);
  expect(await focused()).toBe(before); // arrival never takes focus
  await shot(page, 'mcp-control-pending');
  await expect(group.getByRole('button', { name: /^Review/ })).toHaveAccessibleDescription(/\S/); // the recorded session title
  await group.getByRole('button', { name: /^Review/ }).click();
  expect(await first).toEqual({ kind: 'done', outcome: 'cancelled' });
  await expect(group).toContainText('Cancelled — nothing interrupted');
  await expect(page.locator(':focus')).toHaveText('Cancelled — nothing interrupted'); // focus returns to the outcome
  const box = (await boxes(r.app!))[0]!;
  expect([box.message, box.buttons, box.defaultId, box.cancelId]).toEqual(['Interrupt this turn?', ['Cancel', 'Interrupt'], 0, 0]);
  const lines = box.detail!.split('\n');
  expect(lines[0]).toMatch(new RegExp(`^Session: .* · "codex" / "${row!.profile_id}" · Controlled here · ID "${sc.ids.thread}"$`));
  expect(lines[1]).toBe(`Turn: "${sc.ids.turn}"`);
  expect(lines[2]).toBe(`Requested by: "Claude Code · Default profile" · "claude" / "${claude}" · Registration ${regs[0]}`);
  expect(lines.at(-1)).toBe('Only this turn stops.');
  expect(log()).not.toContain('turn/interrupt');

  // 2. Interrupt (another registration: the first one cools down after a decline)
  await answer(r.app!, [1]);
  const second = ask(regs[1]!);
  await expect(group.getByRole('listitem')).toHaveCount(2, { timeout: 15_000 });
  await group.getByRole('listitem').filter({ hasText: 'Interrupt requested' }).getByRole('button', { name: /^Review/ }).click();
  expect(await second).toEqual({ kind: 'done', outcome: 'requested' });
  await expect.poll(() => log().split('\n').some((l) => l.includes('"turn/interrupt"') && l.includes(sc.ids.turn))).toBe(true);
  await expect(group).toContainText(/Requested|Turn stopped|Turn ended/);
  await shot(page, 'mcp-control-outcomes');

  // settled entries can be dismissed
  const cancelled = group.getByRole('listitem').filter({ hasText: 'Cancelled — nothing interrupted' });
  await cancelled.getByRole('button', { name: 'Close interrupt request' }).click();
  await expect(group.getByRole('listitem')).toHaveCount(1);
  await expect(page.locator(':focus')).toHaveText(/Requested|Turn stopped|Turn ended/); // the next entry
  await expect(group).toContainText('Turn stopped', { timeout: 15_000 }); // the fake ends the interrupted turn: the record reconciles
  await group.getByRole('button', { name: 'Close interrupt request' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Needs attention' })).toBeFocused(); // the last one: the view heading
  await answer(r.app!, [1]); // the Quit warning (the owned channel is live)
  await xaibo.quit(r);
});
