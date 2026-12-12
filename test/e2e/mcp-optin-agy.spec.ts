// V1C-J-R/J-F (XAIBO-PROD-770; record L r2.1; design §6.17.1-6.17.3): the Xaibo MCP opt-in for agy 1.5.6 in the packaged app over the real
// service and the packaged helpers. agy is offered only for its default profile (<home>/.gemini/antigravity-cli, here the run's synthetic
// HOME, a real-class root), so every apply goes through main's native confirmation. Two synthetic agy conversations (the 1.5.6 basic brain
// fixture) in two plain project folders, their workspaces from a synthetic history.jsonl. The Optional sources "Xaibo MCP" row is Off
// with Preview and says agy's own permission check applies; the opt-in sheet with one project → Allow access → main's confirmation
// (kind mcp, stubbed, captured: /mcpServers/xaibo, never /mcp_servers/) → mcp_config.json holds exactly the xaibo server (hooks.json,
// settings.json and the project folders unchanged), the grant is agy's with the chosen scope; the registered command (under the audit
// profile) answers initialize / tools/list / tools/call sessions within the grant; Revoke denies its next call; Preview removal → Remove
// (main's real-profile confirmation) puts mcp_config.json back to 0 bytes and the grant is gone. Synthetic ids and paths only.
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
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

const BRAIN = path.join(REPO, 'test', 'fixtures', 'synthetic', 'agy', '1.5.6', 'basic', 'brain');
const CONVERSATION = path.join(BRAIN, readdirSync(BRAIN)[0]!);
const query = <T>(dataDir: string, sql: string, ...args: string[]): T[] => {
  try { const db = new DatabaseSync(path.join(dataDir, 'xaibo.db'), { readOnly: true }); try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); } } catch { return []; }
};
/** Agent Map → Agents → the agy default profile's integration pane. */
async function openPane(page: Page): Promise<Locator> {
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Agent Map' }).click();
  await page.getByRole('group', { name: 'Agent Map view' }).getByRole('button', { name: 'Agents' }).click();
  await page.getByRole('button', { name: /^Antigravity CLI · Default profile/ }).click();
  const pane = page.getByRole('region', { name: 'Integration: Antigravity CLI' });
  await expect(pane.getByRole('heading', { level: 2 })).toBeFocused();
  return pane;
}
type Grants = { registrations: { id: string; revision: number; client: { agent: string; profile: string }; sessions: { profiles: unknown[]; projects: unknown[] } | null; usage: string[]; control: boolean }[] };
const grants = (dataDir: string): Grants => (existsSync(path.join(dataDir, 'mcp-grants.json')) ? JSON.parse(readFileSync(path.join(dataDir, 'mcp-grants.json'), 'utf8')) as Grants : { registrations: [] });
/** Every file and folder under a project folder, with content hashes. */
const tree = (dir: string) => JSON.stringify([readdirSync(dir, { recursive: true }).map(String).sort(), treeHashes(dir)]);

/** The exact registered command (mcp_config.json's command and args), under the E2E audit profile, as an MCP client would start it:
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

const SA = '00000000-0000-4000-8000-0000000f0b01', SB = '00000000-0000-4000-8000-0000000f0b02';
const NOTE = "agy's own permission check";

test('Xaibo MCP (agy 1.5.6): opt-in on the default profile, mcp_config.json only, the registered command answers within the grant, revoke, removal to 0 bytes', async ({ xaibo }) => {
  test.setTimeout(240_000);
  const root = path.dirname(xaibo.home);
  // agy 1.5.6 on PATH (the fixture's bin comes first): detection parses the first x.y.z of --version
  writeFileSync(path.join(xaibo.home, 'bin', 'agy'), '#!/bin/sh\necho "1.5.6"\n');
  chmodSync(path.join(xaibo.home, 'bin', 'agy'), 0o755);
  const projects = path.join(root, 'projects');
  const [alpha, beta] = ['mcp-alpha', 'mcp-beta'].map((n) => { mkdirSync(path.join(projects, n), { recursive: true }); writeFileSync(path.join(projects, n, 'README.md'), 'synthetic\n'); return realpathSync(path.join(projects, n)); }) as [string, string];
  const home = realpathSync(xaibo.home);
  const gemini = path.join(home, '.gemini'), agyRoot = path.join(gemini, 'antigravity-cli'), cfg = path.join(gemini, 'config');
  const mcpFile = path.join(cfg, 'mcp_config.json'), hooksFile = path.join(cfg, 'hooks.json'), settingsFile = path.join(agyRoot, 'settings.json');
  xaibo.touchStore(() => {
    mkdirSync(path.join(agyRoot, 'brain'), { recursive: true, mode: 0o700 });
    mkdirSync(cfg, { recursive: true, mode: 0o700 });
    for (const d of [gemini, agyRoot, cfg]) chmodSync(d, 0o700); // every folder from the file up to .gemini private (real-profile bounds)
    for (const id of [SA, SB]) cpSync(CONVERSATION, path.join(agyRoot, 'brain', id), { recursive: true });
    writeFileSync(path.join(agyRoot, 'history.jsonl'), [[SA, alpha], [SB, beta]].map(([id, ws], i) =>
      JSON.stringify({ display: 'synthetic prompt', timestamp: 1767225600000 + i * 1000, workspace: ws, conversationId: id })).join('\n') + '\n');
    writeFileSync(settingsFile, '{"colorScheme":"dark"}\n');
    writeFileSync(hooksFile, '{"x":1}\n');
    writeFileSync(mcpFile, ''); // agy's own empty file
  });
  const geminiTree = () => { const t = treeHashes(gemini); delete t[path.relative(gemini, mcpFile)]; return JSON.stringify(t); };
  const geminiBefore = geminiTree();
  const trees = () => [tree(alpha), tree(beta)];
  const treesBefore = trees();

  const run = await xaibo.launch();
  const { dataDir } = run;
  const page = await xaibo.window(run);
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
  // the app's own discovery records the HOME-based root as the default-origin agy profile
  let P = '';
  await expect.poll(() => (P = query<{ id: string }>(dataDir, "SELECT id FROM profiles WHERE agent = 'agy' AND origin = 'default' AND root = ?", agyRoot)[0]?.id ?? ''), { timeout: 30_000 }).not.toBe('');
  await expect.poll(() => query<{ cwd: string }>(dataDir, 'SELECT cwd FROM sessions WHERE profile_id = ?', P).map((s) => s.cwd).sort(), { timeout: 30_000 }).toEqual([alpha, beta]);
  let pane = await openPane(page);
  const row = () => pane.getByRole('table').getByRole('row', { name: /Xaibo MCP/ });
  const details = () => pane.locator('details', { hasText: 'Xaibo MCP details' });

  // 1. offered (agy 1.5.6 is verified for the default profile), with agy's own permission check stated
  await expect(row()).toContainText('Off', { timeout: 20_000 });
  await expect(row()).not.toContainText('Not verified');
  await expect(row()).not.toContainText('Unavailable');
  await expect(details()).toContainText(NOTE);
  await details().scrollIntoViewIfNeeded();
  await shot(page, 'mcp-optin-agy-row-off');
  await pane.getByRole('button', { name: 'Preview Xaibo MCP' }).click();
  const sheet = page.getByRole('dialog', { name: 'Let Antigravity CLI read Xaibo history?' });
  await expect(sheet).toBeVisible();
  const box = (name: RegExp) => sheet.getByRole('checkbox', { name });
  await expect(box(/mcp-alpha/)).toBeVisible({ timeout: 20_000 });
  await expect(box(/mcp-beta/)).toBeVisible();
  await box(/mcp-alpha/).check();
  await expect(sheet).toContainText('1 selected');
  await sheet.getByText('Details', { exact: true }).click();
  await expect(sheet.locator('pre')).toContainText('/mcpServers/xaibo', { timeout: 20_000 }); // the live configuration preview
  await expect(sheet.locator('pre')).not.toContainText('/mcp_servers/');
  await shot(page, 'mcp-optin-agy-sheet');
  await answer(run.app!, [1]);
  await sheet.getByRole('button', { name: 'Allow access' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  await expect(pane).toContainText('Xaibo MCP enabled. Reload the agent to use the updated tools.');
  const optInBoxes = await boxes(run.app!);
  expect(optInBoxes).toHaveLength(1);
  const optIn = optInBoxes[0]!;
  expect([optIn.title, optIn.buttons, optIn.defaultId, optIn.cancelId]).toEqual(['Allow Xaibo MCP access', ['Cancel', 'Allow access'], 0, 0]);
  expect(optIn.message).toMatch(/^Let this agent read Xaibo history with this access\?/);
  expect(optIn.detail).toContain(mcpFile);
  expect(optIn.detail).toContain('/mcpServers/xaibo');
  expect(optIn.detail).not.toContain('/mcp_servers/');
  expect(optIn.detail).toContain(path.join(dataDir, 'integrations', 'bin', 'xaibo-mcp'));
  expect(optIn.detail).toContain(alpha);
  expect(optIn.detail).not.toContain(beta);

  // mcp_config.json holds exactly the xaibo server; nothing else under .gemini and no project file changed; the grant is agy's
  const doc = JSON.parse(readFileSync(mcpFile, 'utf8')) as { mcpServers: { xaibo: { command: string; args: string[] } } };
  const reg = doc.mcpServers?.xaibo;
  const id = reg?.args?.[1] ?? '';
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  expect(doc).toEqual({ mcpServers: { xaibo: { command: path.join(dataDir, 'integrations', 'bin', 'xaibo-mcp'), args: ['--registration', id] } } });
  expect(geminiTree()).toBe(geminiBefore);
  expect([readFileSync(hooksFile, 'utf8'), readFileSync(settingsFile, 'utf8')]).toEqual(['{"x":1}\n', '{"colorScheme":"dark"}\n']);
  expect(trees()).toEqual(treesBefore);
  expect([alpha, beta, REPO, home].some((d) => existsSync(path.join(d, '.mcp.json')))).toBe(false);
  const g1 = grants(dataDir).registrations.find((g) => g.id === id)!;
  expect(g1.client).toEqual({ agent: 'agy', profile: P });
  expect([g1.sessions, g1.usage, g1.control]).toEqual([{ profiles: [{ agent: 'agy', profile: P }], projects: [{ kind: 'cwd', path: alpha }] }, [], false]);
  await expect(row()).toContainText('On', { timeout: 20_000 });
  await expect(details()).toContainText(NOTE);

  // 2. the exact registered command answers within the grant
  const call = async () => {
    const r = await exchange(xaibo.audited, reg!.command, reg!.args, alpha, xaibo.home);
    expect([r.code, r.signal]).toEqual([0, null]);
    expect(r.frames.find((f) => f.id === 2)?.result?.tools?.some((t) => t.name === 'sessions')).toBe(true);
    return r.frames.find((f) => f.id === 3)!;
  };
  const first = await call();
  expect(first.result?.isError).toBeUndefined();
  expect((JSON.parse(first.result!.content![0]!.text) as { items: { cwd: string }[] }).items.map((i) => i.cwd).sort()).toEqual([alpha]);

  // 3. Revoke in the row's Details: the registered command's next call is denied
  await pane.getByText('Xaibo MCP details', { exact: true }).click();
  await pane.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(pane).toContainText('Access revoked. Already returned content cannot be recalled.', { timeout: 20_000 });
  expect(grants(dataDir).registrations.some((g) => g.id === id)).toBe(false);
  const denied = await call();
  expect(denied.result?.isError).toBe(true);
  expect(denied.result?.content?.[0]?.text).toBe('Xaibo access not granted');
  await expect(row()).toContainText('Needs attention', { timeout: 20_000 });

  // 4. Preview removal → Remove → main's real-profile confirmation: mcp_config.json back to 0 bytes; the grant is gone
  await pane.getByRole('button', { name: 'Back to map' }).click();
  pane = await openPane(page);
  await pane.getByRole('button', { name: 'Preview removal of Xaibo MCP' }).click();
  const dialog = page.getByRole('dialog', { name: 'Remove Xaibo MCP' });
  await expect(dialog).toContainText('Access is revoked first; new calls are denied.', { timeout: 20_000 });
  await answer(run.app!, [1]);
  await dialog.getByRole('button', { name: 'Remove Xaibo MCP' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  const [removal] = await boxes(run.app!);
  expect([removal?.title, removal?.buttons]).toEqual(['Disconnect a real profile', ['Cancel', 'Disconnect']]);
  expect(removal!.detail).toContain(mcpFile);
  expect(readFileSync(mcpFile).length).toBe(0);
  expect(grants(dataDir).registrations).toEqual([]);
  await expect(row()).toContainText('Off', { timeout: 20_000 });
  expect(geminiTree()).toBe(geminiBefore);
  expect(trees()).toEqual(treesBefore);
  expect(errors).toEqual([]);
  await xaibo.quit(run);
});
