// V1C-J-R/J-F Claude (XAIBO-PROD-775; record M r2.1, D-C-12, D-C-14 Q-M3; design §6.17.1-6.17.3): the Xaibo MCP opt-in for Claude 2.1.340
// in the packaged app over the real service and the packaged helpers. Claude's MCP route is its plugin xaibo-mcp@xaibo-mcp, installed and
// removed only through `claude plugin`; here a fake claude (test/helpers/fake-claude.ts, 2.1.340's plugin verbs, plus --version) replaces
// the fixture's claude stub on PATH. One disposable Claude profile (a manual root under the run's TMPDIR) with two synthetic sessions in two plain project folders.
// The Optional sources "Xaibo MCP" row is Off with Preview and states Claude's own permission check and the removal residue; the opt-in
// sheet with one project → Allow access → main's confirmation (kind mcp, stubbed, captured: settings.json, /enabledPlugins/xaibo-mcp@xaibo-mcp)
// → the plugin is enabled and its cached .mcp.json names exactly the shim and the registration; the grant is Claude's with the chosen
// scope; the registered command (under the audit profile) answers within the grant; Revoke denies its next call; Preview removal states
// the plugin-command residue → Remove: the grant is gone and the plugin is no longer enabled. The real-class Claude profile of the run's
// HOME stays Unavailable with its reason (MCP_PLUGIN_REAL false). Synthetic ids and paths only.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ElectronApplication, Page } from '@playwright/test';
import { FAKE_CLAUDE } from '../helpers/fake-claude.ts';
import { treeHashes } from './audit.ts';
import { expect, REPO, shot, test } from './fixtures.ts';
import type { Xaibo } from './fixtures.ts';

type Box = { title?: string; message: string; detail?: string; buttons: string[]; defaultId: number; cancelId: number };
/** main's message boxes: each answer in turn, after the click guard; every box recorded (as mcp-optin.spec.ts). */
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

const FIXTURE = path.join(REPO, 'test', 'fixtures', 'synthetic', 'claude', '2.1.319', 'usage-basic');
const FIXTURE_ID = '00000000-0000-4000-8000-000000001000';
const REF = 'xaibo-mcp@xaibo-mcp';
const count = (dataDir: string, sql: string, ...args: string[]) => {
  try { const db = new DatabaseSync(path.join(dataDir, 'xaibo.db'), { readOnly: true }); try { return Number(Object.values(db.prepare(sql).get(...args) ?? {})[0]); } finally { db.close(); } } catch { return -1; }
};
/** The fixture transcript as session `id` in `cwd`, under the profile's projects folder. */
function transcript(claudeDir: string, id: string, cwd: string) {
  const out = path.join(claudeDir, 'projects', cwd.replaceAll(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, id + '.jsonl'), readFileSync(path.join(FIXTURE, FIXTURE_ID + '.jsonl'), 'utf8').replaceAll(FIXTURE_ID, id).replaceAll('/tmp/xaibo-fixture/alpha', cwd));
}
/** Agent Map → Agents → a Claude profile's integration pane. */
async function openPane(page: Page, profile: RegExp) {
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Agent Map' }).click();
  await page.getByRole('group', { name: 'Agent Map view' }).getByRole('button', { name: 'Agents' }).click();
  await page.getByRole('button', { name: profile }).first().click();
  const pane = page.getByRole('region', { name: 'Integration: Claude Code' });
  await expect(pane.getByRole('heading', { level: 2 })).toBeFocused();
  return pane;
}
type Grants = { registrations: { id: string; revision: number; client: { agent: string; profile: string }; sessions: { profiles: unknown[]; projects: unknown[] } | null; usage: string[]; control: boolean }[] };
const grants = (dataDir: string): Grants => (existsSync(path.join(dataDir, 'mcp-grants.json')) ? JSON.parse(readFileSync(path.join(dataDir, 'mcp-grants.json'), 'utf8')) as Grants : { registrations: [] });
/** Every file and folder under a project folder, with content hashes. */
const tree = (dir: string) => JSON.stringify([readdirSync(dir, { recursive: true }).map(String).sort(), treeHashes(dir)]);

/** The exact registered command (the cached plugin's .mcp.json), under the E2E audit profile, as an MCP client would start it:
 *  initialize, initialized, tools/list, tools/call sessions; stdin closes after the call's answer (as mcp-optin.spec.ts). */
function exchange(audited: Xaibo['audited'], command: string, args: string[], cwd: string, home: string): Promise<{ frames: { id?: number; result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean }; error?: unknown }[]; code: number | null; signal: string | null }> {
  return new Promise((resolve) => {
    const a = audited(command, args); // XAIBO-PROD-793: macOS sandbox-exec, Linux trace-launch.sh
    const child = spawn(a.file, a.args, { cwd, env: { PATH: '/usr/bin:/bin', HOME: home, ...a.env }, stdio: ['pipe', 'pipe', 'ignore'] });
    const frames: { id?: number }[] = [];
    let buf = '';
    const timer = setTimeout(() => a.kill(child, 'SIGTERM'), 30_000);
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        const f = JSON.parse(buf.slice(0, i)) as { id?: number };
        frames.push(f);
        if (f.id === 3) child.stdin.end();
      }
    });
    child.stdin.on('error', () => {});
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ frames: frames as never, code, signal }); });
    child.stdin.write([{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'xaibo-e2e', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'sessions', arguments: {} } }].map((m) => JSON.stringify(m)).join('\n') + '\n');
  });
}

const P = '00000000-0000-4000-8000-0000000f0c01';
const SA = '00000000-0000-4000-8000-0000000f0c11', SB = '00000000-0000-4000-8000-0000000f0c12';
const NOTE = "Claude's own permission check also applies";
const RESIDUE = "Removal uses Claude's plugin commands, which may leave empty plugin entries, the plugin cache and backups";

test('Xaibo MCP (Claude 2.1.340): opt-in on a disposable profile through claude plugin, the registered command answers within the grant, revoke, removal; a real profile stays Unavailable', async ({ xaibo }) => {
  test.setTimeout(240_000);
  const root = path.dirname(xaibo.home), tmp = path.join(root, 'tmp');
  chmodSync(tmp, 0o700); // the service's disposable root must be private for its config evidence to be read
  // the fake claude 2.1.340 on PATH (the fixture's bin, replacing its 2.1.319 stub): --version for detection, the plugin verbs for the route.
  // The fixture's PATH is kept, so its fake codex still shadows any codex installed on the machine.
  const anchor = "const fs = require('fs'), path = require('path');";
  if (!FAKE_CLAUDE.includes(anchor)) throw new Error('fake-claude changed: anchor missing');
  writeFileSync(path.join(xaibo.home, 'bin', 'claude'), FAKE_CLAUDE.replace(anchor, () => anchor + "\nif (process.argv[2] === '--version') { console.log('2.1.340 (Claude Code)'); process.exit(0); }"), { mode: 0o755 });
  const dataDir = path.join(root, 'data-mcp-claude');
  mkdirSync(dataDir, { mode: 0o700 });
  const first = await xaibo.launch({ dataDir });
  await xaibo.window(first);
  await expect.poll(() => count(dataDir, 'SELECT count(*) FROM profiles'), { timeout: 30_000 }).toBeGreaterThan(0);
  await xaibo.quit(first);

  mkdirSync(path.join(tmp, 'profiles'), { mode: 0o700, recursive: true });
  mkdirSync(path.join(tmp, 'profiles', 'claude-m'), { mode: 0o700 });
  const claudeDir = realpathSync(path.join(tmp, 'profiles', 'claude-m'));
  const settings = path.join(claudeDir, 'settings.json');
  const settingsBefore = JSON.stringify({ theme: 'dark' }, null, 2) + '\n';
  writeFileSync(settings, settingsBefore);
  const cliLog = () => (existsSync(path.join(path.dirname(claudeDir), 'fake-claude.log')) ? readFileSync(path.join(path.dirname(claudeDir), 'fake-claude.log'), 'utf8').trim().split('\n')
    .map((l) => (JSON.parse(l) as { argv: string[]; dir: string })).filter((c) => c.dir === claudeDir).map((c) => c.argv.join(' ')) : []);
  const projects = path.join(root, 'projects');
  const [alpha, beta] = ['mcp-alpha', 'mcp-beta'].map((n) => { mkdirSync(path.join(projects, n), { recursive: true }); writeFileSync(path.join(projects, n, 'README.md'), 'synthetic\n'); return realpathSync(path.join(projects, n)); }) as [string, string];
  transcript(claudeDir, SA, alpha);
  transcript(claudeDir, SB, beta);
  const db = new DatabaseSync(path.join(dataDir, 'xaibo.db'));
  try {
    db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, 'claude', ?, 'manual')").run(P, claudeDir);
    const kv = db.prepare("SELECT value FROM kv WHERE key = 'agent.claude.roots'").get() as { value: string } | undefined;
    db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('agent.claude.roots', ?)").run(JSON.stringify([...(kv ? JSON.parse(kv.value) as string[] : []), claudeDir]));
  } finally { db.close(); }
  const trees = () => [tree(alpha), tree(beta)];
  const treesBefore = trees();

  const run = await xaibo.launch({ dataDir });
  const page = await xaibo.window(run);
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
  await expect.poll(() => count(dataDir, 'SELECT count(*) FROM sessions WHERE profile_id = ?', P), { timeout: 30_000 }).toBe(2);
  let pane = await openPane(page, /^Claude Code · .*claude-m$/);
  const row = () => pane.getByRole('table').getByRole('row', { name: /Xaibo MCP/ });
  const details = () => pane.locator('details', { hasText: 'Xaibo MCP details' });

  // 1. offered on the disposable profile, with Claude's own permission check and the removal residue stated
  await expect(row()).toContainText('Off', { timeout: 20_000 });
  await expect(row()).not.toContainText('Not verified');
  await expect(details()).toContainText(NOTE);
  await expect(details()).toContainText(RESIDUE);
  await details().scrollIntoViewIfNeeded();
  await shot(page, 'mcp-optin-claude-row-off');
  await pane.getByRole('button', { name: 'Preview Xaibo MCP' }).click();
  const sheet = page.getByRole('dialog', { name: 'Let Claude Code read Xaibo history?' });
  await expect(sheet).toBeVisible();
  const box = (name: RegExp) => sheet.getByRole('checkbox', { name });
  await expect(box(/mcp-alpha/)).toBeVisible({ timeout: 20_000 });
  await expect(box(/mcp-beta/)).toBeVisible();
  await box(/mcp-alpha/).check();
  await expect(sheet).toContainText('1 selected');
  await sheet.getByText('Details', { exact: true }).click();
  await expect(sheet.locator('pre')).toContainText('/enabledPlugins/' + REF, { timeout: 20_000 }); // the live configuration preview
  await shot(page, 'mcp-optin-claude-sheet');
  await answer(run.app!, [1]);
  await sheet.getByRole('button', { name: 'Allow access' }).click();
  await expect(sheet).toBeHidden({ timeout: 30_000 });
  await expect(pane).toContainText('Xaibo MCP enabled. Reload the agent to use the updated tools.', { timeout: 20_000 });
  const optInBoxes = await boxes(run.app!);
  expect(optInBoxes).toHaveLength(1);
  const optIn = optInBoxes[0]!;
  expect([optIn.title, optIn.buttons, optIn.defaultId, optIn.cancelId]).toEqual(['Allow Xaibo MCP access', ['Cancel', 'Allow access'], 0, 0]);
  expect(optIn.message).toMatch(/^Let this agent read Xaibo history with this access\?/);
  expect(optIn.detail).toContain(settings);
  expect(optIn.detail).toContain('/enabledPlugins/' + REF + ' = true');
  expect(optIn.detail).toContain('removal may leave residue');
  expect(optIn.detail).toContain(path.join(dataDir, 'integrations', 'bin', 'xaibo-mcp'));
  expect(optIn.detail).toContain(alpha);
  expect(optIn.detail).not.toContain(beta);

  // the plugin is enabled through claude plugin; its cached .mcp.json names exactly the shim and the registration; the grant is Claude's
  const s1 = JSON.parse(readFileSync(settings, 'utf8')) as { theme: string; enabledPlugins?: Record<string, boolean> };
  expect([s1.theme, s1.enabledPlugins?.[REF]]).toEqual(['dark', true]);
  const cached = JSON.parse(readFileSync(path.join(claudeDir, 'plugins', 'cache', 'xaibo-mcp', 'xaibo-mcp', '1.0.0', '.mcp.json'), 'utf8')) as { mcpServers: { xaibo: { command: string; args: string[] } } };
  const reg = cached.mcpServers.xaibo;
  const id = reg.args[1] ?? '';
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(cached).toEqual({ mcpServers: { xaibo: { command: path.join(dataDir, 'integrations', 'bin', 'xaibo-mcp'), args: ['--registration', id] } } });
  const g1 = grants(dataDir).registrations.find((g) => g.id === id)!;
  expect(g1.client).toEqual({ agent: 'claude', profile: P });
  expect([g1.sessions, g1.usage, g1.control]).toEqual([{ profiles: [{ agent: 'claude', profile: P }], projects: [{ kind: 'cwd', path: alpha }] }, [], false]);
  expect(trees()).toEqual(treesBefore);
  expect([alpha, beta, REPO].some((d) => existsSync(path.join(d, '.mcp.json')))).toBe(false);
  await expect(row()).toContainText('On', { timeout: 20_000 });
  await expect(details()).toContainText(NOTE);

  // 2. the exact registered command answers within the grant
  const call = async () => {
    const r = await exchange(xaibo.audited, reg.command, reg.args, alpha, xaibo.home);
    expect([r.code, r.signal]).toEqual([0, null]);
    expect(r.frames.find((f) => f.id === 2)?.result?.tools?.some((t) => t.name === 'sessions')).toBe(true);
    return r.frames.find((f) => f.id === 3)!;
  };
  const first3 = await call();
  expect(first3.result?.isError).toBeUndefined();
  expect((JSON.parse(first3.result!.content![0]!.text) as { items: { cwd: string }[] }).items.map((i) => i.cwd).sort()).toEqual([alpha]);

  // 3. Revoke in the row's Details: the registered command's next call is denied
  await pane.getByText('Xaibo MCP details', { exact: true }).click();
  await pane.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(pane).toContainText('Access revoked. Already returned content cannot be recalled.', { timeout: 20_000 });
  expect(grants(dataDir).registrations.some((g) => g.id === id)).toBe(false);
  const denied = await call();
  expect(denied.result?.isError).toBe(true);
  expect(denied.result?.content?.[0]?.text).toBe('Xaibo access not granted');
  await expect(row()).toContainText('Needs attention', { timeout: 20_000 });
  await expect(details()).toContainText(RESIDUE); // Codex review 1: the residue disclosure stays in every recorded-entry state

  // 4. Preview removal states the plugin-command residue → Remove: the plugin is no longer enabled; the grant is gone
  await pane.getByRole('button', { name: 'Back to map' }).click();
  pane = await openPane(page, /^Claude Code · .*claude-m$/);
  await pane.getByRole('button', { name: 'Preview removal of Xaibo MCP' }).click();
  const dialog = page.getByRole('dialog', { name: 'Remove Xaibo MCP' });
  await expect(dialog).toContainText('Access is revoked first; new calls are denied.', { timeout: 20_000 });
  await expect(dialog).toContainText("Removes Xaibo's MCP plugin through Claude's own plugin commands; they may leave empty plugin entries, the plugin cache and backups.");
  await expect(dialog).not.toContainText('Removes only the unchanged Xaibo MCP block');
  await expect(dialog).toContainText("Xaibo's plugin is removed through Claude's plugin commands; Claude's files are not restored");
  await expect(dialog).not.toContainText('earlier values restored');
  await shot(page, 'mcp-optin-claude-removal');
  await answer(run.app!, []);
  await dialog.getByRole('button', { name: 'Remove Xaibo MCP' }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  expect(await boxes(run.app!)).toEqual([]); // a disposable profile: no real-profile confirmation
  const s2 = JSON.parse(readFileSync(settings, 'utf8')) as { theme: string; enabledPlugins?: Record<string, boolean> };
  expect([s2.theme, s2.enabledPlugins?.[REF]]).toEqual(['dark', undefined]);
  // Codex review 2 (D-C-12 condition 1): removed through Claude's own commands only, never by Xaibo restoring Claude's files: the CLI ran
  // exactly add/install then uninstall/marketplace remove in this profile, settings.json keeps the CLI's empty structures (not the original
  // bytes), and Claude's residue stays (its plugin cache, backups and the .claude.json key)
  expect(cliLog().filter((c) => c.startsWith('plugin '))).toEqual([expect.stringMatching(/^plugin marketplace add \/.*\/integrations\/claude-mcp-plugin\//),
    'plugin install ' + REF + ' -s user', 'plugin uninstall ' + REF + ' -s user', 'plugin marketplace remove xaibo-mcp']);
  expect(readFileSync(settings, 'utf8')).not.toBe(settingsBefore);
  expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ theme: 'dark', enabledPlugins: {}, extraKnownMarketplaces: {} });
  expect(existsSync(path.join(claudeDir, 'plugins', 'cache', 'xaibo-mcp'))).toBe(true);
  expect(readdirSync(path.join(claudeDir, 'backups')).length).toBeGreaterThan(0);
  expect((JSON.parse(readFileSync(path.join(claudeDir, '.claude.json'), 'utf8')) as Record<string, unknown>)['fakeCliPluginState']).toEqual({ installs: 1 });
  expect(grants(dataDir).registrations).toEqual([]);
  await expect(row()).toContainText('Off', { timeout: 20_000 });
  expect(trees()).toEqual(treesBefore);

  // 5. the run's HOME Claude profile (a real-class root): Unavailable with its reason, no action
  await pane.getByRole('button', { name: 'Back to map' }).click();
  pane = await openPane(page, /^Claude Code · Default profile/); // review L3: the run's HOME profile by its label
  await expect(row()).toContainText('Unavailable', { timeout: 20_000 });
  await expect(row()).toContainText('Not verified for real profiles');
  await expect(pane.getByRole('button', { name: 'Preview Xaibo MCP' })).toHaveCount(0);
  const realDetails = pane.locator('details', { hasText: 'Xaibo MCP details' });
  await expect(realDetails).toContainText("Claude registration unavailable — Claude's plugin commands read this profile's sign-in credentials");
  await realDetails.getByText('Xaibo MCP details', { exact: true }).click();
  await realDetails.scrollIntoViewIfNeeded();
  await shot(page, 'mcp-optin-claude-real');
  expect(errors).toEqual([]);
  await xaibo.quit(run);
});
