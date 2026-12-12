// V1C-T09 record G (T09b/T09c; design §6.17.1-6.17.5; Q1, Q4): the Xaibo MCP opt-in in the packaged app over the real service and the
// packaged helpers, on a disposable Codex 0.160.0 profile under the run's TMPDIR (a manual root; MCP_VERIFIED.codex ships 0.160.0). Two
// synthetic Codex rollouts in two plain project folders. Test 1: the Optional sources "Xaibo MCP" row is offered; the opt-in sheet with one
// project → Allow access → main's native confirmation (kind mcp, stubbed, captured) → config.toml holds the [mcp_servers.xaibo] block with
// the deployed xaibo-mcp and "--registration <uuid>", no file under either project folder changed, and the grant holds the chosen scope;
// the exact registered command (run under the audit profile) answers initialize / tools/list / tools/call sessions within the grant; the
// grant editor widens only through main's confirmation (kind mcp-grant: Cancel changes nothing, then Save grants), narrows directly;
// Revoke denies the registered command's next call; Preview removal → Remove puts config.toml back byte for byte and the grant is gone.
// Test 2 (Q4): an interrupt request from the opted-in registration shows "Interrupt requested" on that registration's row; Review opens
// main's warning (Cancel) and the agent hears "cancelled". Synthetic ids and paths only.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { parse as parseToml } from 'smol-toml';
import { treeHashes } from './audit.ts';
import { expect, REPO, shot, test } from './fixtures.ts';
import type { Xaibo } from './fixtures.ts';
import { loadScenario, writeFakeCodex } from '../fixtures/fake-codex-appserver.ts';
import { loadGrant } from '../../src/mcp/grants.ts';
import { liveClient, type ControlAnswer } from '../../src/mcp/live.ts';
import { updateGrant } from '../../src/service/mcp-grants.ts';
import { liveKey } from '../../src/shared/hook-protocol.ts';

type Box = { title?: string; message: string; detail?: string; buttons: string[]; defaultId: number; cancelId: number };
/** main's message boxes: each answer in turn, after the click guard; every box recorded (as mcp-control.spec.ts). */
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

const FIXTURE = path.join(REPO, 'test', 'fixtures', 'synthetic', 'codex', '0.160.0', 'simple-turn');
const ROLLOUT = readdirSync(FIXTURE).find((f) => f.startsWith('rollout-'))!;
const FIXTURE_ID = /([0-9a-f-]{36})\.jsonl$/.exec(ROLLOUT)![1]!;
/** The simple-turn rollout as session `id` in `cwd`, written under `codexHome`/sessions. */
function rollout(codexHome: string, id: string, cwd: string) {
  const out = path.join(codexHome, 'sessions', '2026', '01', '01');
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, ROLLOUT.replace(FIXTURE_ID, id)), readFileSync(path.join(FIXTURE, ROLLOUT), 'utf8').replaceAll(FIXTURE_ID, id).replaceAll('/tmp/xaibo-fixture/alpha', cwd));
}
const count = (dataDir: string, sql: string, ...args: string[]) => {
  try { const db = new DatabaseSync(path.join(dataDir, 'xaibo.db'), { readOnly: true }); try { return Number(Object.values(db.prepare(sql).get(...args) ?? {})[0]); } finally { db.close(); } } catch { return -1; }
};
/** A first run creates the store; then a disposable Codex profile folder (a manual root) under the run's TMPDIR is recorded. */
async function codexProfile(xaibo: { launch: (o: { dataDir: string; env?: Record<string, string> }) => Promise<unknown>; window: (r: never) => Promise<Page>; quit: (r: never) => Promise<unknown> },
  root: string, name: string, id: string, env?: Record<string, string>) {
  const tmp = path.join(root, 'tmp');
  chmodSync(tmp, 0o700); // the service's disposable root must be private for its config evidence to be read
  const dataDir = path.join(root, `data-${name}`);
  mkdirSync(dataDir, { mode: 0o700 });
  const first = await xaibo.launch({ dataDir, ...(env ? { env } : {}) });
  await xaibo.window(first as never);
  await expect.poll(() => count(dataDir, 'SELECT count(*) FROM profiles'), { timeout: 30_000 }).toBeGreaterThan(0);
  await xaibo.quit(first as never);
  mkdirSync(path.join(tmp, 'profiles'), { mode: 0o700, recursive: true });
  const dir = path.join(tmp, 'profiles', name);
  mkdirSync(dir, { mode: 0o700 });
  const codexHome = realpathSync(dir);
  const db = new DatabaseSync(path.join(dataDir, 'xaibo.db'));
  try {
    db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, 'codex', ?, 'manual')").run(id, codexHome);
    const kv = db.prepare("SELECT value FROM kv WHERE key = 'agent.codex.roots'").get() as { value: string } | undefined;
    db.prepare("INSERT OR REPLACE INTO kv (key, value) VALUES ('agent.codex.roots', ?)").run(JSON.stringify([...(kv ? JSON.parse(kv.value) as string[] : []), codexHome]));
  } finally { db.close(); }
  return { dataDir, codexHome };
}
/** Agent Map → Agents → the profile's integration pane. */
async function openPane(page: Page, name: string): Promise<Locator> {
  await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Agent Map' }).click();
  await page.getByRole('group', { name: 'Agent Map view' }).getByRole('button', { name: 'Agents' }).click();
  await page.getByRole('button', { name: new RegExp(`^Codex · .*${name}$`) }).click();
  const pane = page.getByRole('region', { name: 'Integration: Codex' });
  await expect(pane.getByRole('heading', { level: 2 })).toBeFocused();
  return pane;
}
type Grants = { registrations: { id: string; revision: number; client: { agent: string; profile: string }; sessions: { profiles: unknown[]; projects: unknown[] } | null; usage: string[]; control: boolean }[] };
const grants = (dataDir: string): Grants => (existsSync(path.join(dataDir, 'mcp-grants.json')) ? JSON.parse(readFileSync(path.join(dataDir, 'mcp-grants.json'), 'utf8')) as Grants : { registrations: [] });
/** The registered block of config.toml. */
const block = (codexHome: string) => (parseToml(readFileSync(path.join(codexHome, 'config.toml'), 'utf8')) as { mcp_servers?: { xaibo?: { command: string; args: string[] } } }).mcp_servers?.xaibo;
/** Every file and folder under a project folder, with content hashes. */
const tree = (dir: string) => JSON.stringify([readdirSync(dir, { recursive: true }).map(String).sort(), treeHashes(dir)]);

/** The exact registered command (config.toml's command and args), under the E2E audit profile, as an MCP client would start it:
 *  initialize, initialized, tools/list, tools/call sessions; stdin closes after the call's answer. */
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

const P = '00000000-0000-4000-8000-0000000f0901';
const SA = '00000000-0000-4000-8000-0000000f0a01', SB = '00000000-0000-4000-8000-0000000f0a02';

test('Xaibo MCP: opt-in, no project write, the registered command answers within the grant, widen/narrow/revoke, removal byte-identical', async ({ xaibo }) => {
  test.setTimeout(240_000);
  const root = path.dirname(xaibo.home);
  const bin = path.join(root, 'bin-mcp');
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho "codex-cli 0.160.0"\n');
  chmodSync(path.join(bin, 'codex'), 0o755);
  const env = { PATH: bin + ':/usr/bin:/bin' };
  const { dataDir, codexHome } = await codexProfile(xaibo, root, 'codex-m', P, env);
  const original = 'model = "o3"\n\n[tui]\nx = 1\n';
  writeFileSync(path.join(codexHome, 'config.toml'), original);
  const projects = path.join(root, 'projects');
  const [alpha, beta] = ['mcp-alpha', 'mcp-beta'].map((n) => { mkdirSync(path.join(projects, n), { recursive: true }); writeFileSync(path.join(projects, n, 'README.md'), 'synthetic\n'); return realpathSync(path.join(projects, n)); }) as [string, string];
  rollout(codexHome, SA, alpha);
  rollout(codexHome, SB, beta);
  const trees = () => [tree(alpha), tree(beta)];
  const treesBefore = trees();

  const run = await xaibo.launch({ dataDir, env });
  const page = await xaibo.window(run);
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await run.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
  await expect.poll(() => count(dataDir, 'SELECT count(*) FROM sessions WHERE profile_id = ?', P), { timeout: 30_000 }).toBe(2);
  let pane = await openPane(page, 'codex-m');
  const row = () => pane.getByRole('table').getByRole('row', { name: /Xaibo MCP/ });

  // 1. offered (Q1: 0.160.0 is verified), never "Not verified"
  await expect(row()).toContainText('Off', { timeout: 20_000 });
  await expect(row()).toContainText('Read selected history.');
  await expect(row()).not.toContainText('Not verified');
  await pane.getByRole('button', { name: 'Preview Xaibo MCP' }).click();
  const sheet = page.getByRole('dialog', { name: 'Let Codex read Xaibo history?' });
  await expect(sheet).toBeVisible();
  const box = (name: RegExp) => sheet.getByRole('checkbox', { name });
  await expect(box(/mcp-alpha/)).toBeVisible({ timeout: 20_000 });
  await expect(box(/mcp-beta/)).toBeVisible();
  // R-c-5: Why grouped sits beside the checkbox's label: opening it leaves the checkbox unchanged; the label still toggles it
  const alphaRow = sheet.locator('div.x-radio', { has: page.getByRole('checkbox', { name: /mcp-alpha/ }) }); // a has-locator is relative to the row
  await alphaRow.getByText('Why grouped').click();
  await expect(alphaRow.locator('details.x-mcp-why')).toHaveAttribute('open', '');
  await expect(box(/mcp-alpha/)).not.toBeChecked();
  await alphaRow.locator('label').click();
  await expect(box(/mcp-alpha/)).toBeChecked();
  await alphaRow.locator('label').click();
  await expect(box(/mcp-alpha/)).not.toBeChecked();
  await box(/mcp-alpha/).check();
  await expect(sheet).toContainText('1 selected');
  await sheet.getByText('Details', { exact: true }).click();
  await expect(sheet.locator('pre')).toContainText('/mcp_servers/xaibo', { timeout: 20_000 }); // the live configuration preview
  await shot(page, 'mcp-optin-sheet');
  await answer(run.app!, [1]);
  await sheet.getByRole('button', { name: 'Allow access' }).click();
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  await expect(pane).toContainText('Xaibo MCP enabled. Reload the agent to use the updated tools.');
  const [optIn] = await boxes(run.app!);
  expect(optIn).toBeDefined();
  expect([optIn!.title, optIn!.buttons, optIn!.defaultId, optIn!.cancelId]).toEqual(['Allow Xaibo MCP access', ['Cancel', 'Allow access'], 0, 0]);
  expect(optIn!.message).toMatch(/^Let this agent read Xaibo history with this access\?/);
  expect(optIn!.detail).toContain(path.join(codexHome, 'config.toml'));
  expect(optIn!.detail).toContain(path.join(dataDir, 'integrations', 'bin', 'xaibo-mcp'));
  expect(optIn!.detail).toContain(alpha);
  expect(optIn!.detail).not.toContain(beta);

  // the marker block, appended; the grant has the chosen scope; no project file changed (and no .mcp.json)
  const reg = block(codexHome);
  expect(reg?.command).toBe(path.join(dataDir, 'integrations', 'bin', 'xaibo-mcp'));
  expect(reg?.args).toHaveLength(2);
  expect(reg?.args[0]).toBe('--registration');
  const id = reg!.args[1]!;
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  const text = readFileSync(path.join(codexHome, 'config.toml'), 'utf8');
  expect(text.startsWith(original)).toBe(true);
  expect(text).toContain('[mcp_servers.xaibo]');
  const g1 = grants(dataDir).registrations.find((g) => g.id === id)!;
  expect(g1.client).toEqual({ agent: 'codex', profile: P });
  expect([g1.sessions, g1.usage, g1.control]).toEqual([{ profiles: [{ agent: 'codex', profile: P }], projects: [{ kind: 'cwd', path: alpha }] }, [], false]);
  expect(trees()).toEqual(treesBefore);
  expect([alpha, beta, REPO].some((d) => existsSync(path.join(d, '.mcp.json')))).toBe(false);
  await expect(row()).toContainText('On', { timeout: 20_000 });

  // 2. the exact registered command answers within the grant
  const call = async () => {
    const r = await exchange(xaibo.audited, reg!.command, reg!.args, alpha, xaibo.home);
    expect([r.code, r.signal]).toEqual([0, null]);
    expect(r.frames.find((f) => f.id === 2)?.result?.tools?.some((t) => t.name === 'sessions')).toBe(true);
    return r.frames.find((f) => f.id === 3)!;
  };
  const cwds = async () => {
    const f = await call();
    expect(f.result?.isError).toBeUndefined();
    const items = (JSON.parse(f.result!.content![0]!.text) as { items: { cwd: string; profile: string }[] }).items;
    return items.map((i) => i.cwd).sort();
  };
  expect(await cwds()).toEqual([alpha]);

  // 3. grant editor: widening needs main's confirmation (Cancel changes nothing), then applies; narrowing saves directly
  const editor = page.getByRole('dialog', { name: 'Change Codex access?' });
  const edit = async () => {
    await pane.getByRole('button', { name: 'Edit Xaibo MCP access' }).click();
    await expect(editor).toBeVisible({ timeout: 20_000 });
    await expect(editor.getByRole('checkbox', { name: /mcp-beta/ })).toBeVisible({ timeout: 20_000 });
  };
  await edit();
  await expect(editor.getByRole('checkbox', { name: /mcp-alpha/ })).toBeChecked();
  await editor.getByRole('checkbox', { name: /mcp-beta/ }).check();
  await shot(page, 'mcp-editor');
  await answer(run.app!, [0]);
  await editor.getByRole('button', { name: 'Save grants' }).click();
  await expect(editor).toContainText('Nothing was changed. Your edits are kept.', { timeout: 20_000 });
  const [cancelled] = await boxes(run.app!);
  expect([cancelled!.title, cancelled!.buttons, cancelled!.defaultId, cancelled!.cancelId]).toEqual(['Change Xaibo MCP access', ['Cancel', 'Save grants'], 0, 0]);
  expect(cancelled!.detail).toContain(beta);
  expect(grants(dataDir).registrations.find((g) => g.id === id)).toEqual(g1);
  await answer(run.app!, [1]);
  await editor.getByRole('button', { name: 'Save grants' }).click();
  await expect(editor).toBeHidden({ timeout: 20_000 });
  await expect(pane).toContainText('Grants saved.');
  expect((await boxes(run.app!)).length).toBe(1);
  const g2 = grants(dataDir).registrations.find((g) => g.id === id)!;
  expect(g2.revision).toBeGreaterThan(g1.revision);
  expect(g2.sessions?.projects).toEqual(expect.arrayContaining([{ kind: 'cwd', path: alpha }, { kind: 'cwd', path: beta }]));
  expect(g2.sessions?.projects).toHaveLength(2);
  expect(await cwds()).toEqual([alpha, beta].sort());

  await answer(run.app!, []);
  await edit();
  await editor.getByRole('checkbox', { name: /mcp-beta/ }).uncheck();
  await editor.getByRole('button', { name: 'Save grants' }).click();
  await expect(editor).toBeHidden({ timeout: 20_000 });
  await expect(pane).toContainText('Grants saved.');
  expect(await boxes(run.app!)).toEqual([]); // narrowing: no confirmation
  const g3 = grants(dataDir).registrations.find((g) => g.id === id)!;
  expect(g3.sessions?.projects).toEqual([{ kind: 'cwd', path: alpha }]);
  expect(await cwds()).toEqual([alpha]);
  expect(trees()).toEqual(treesBefore);

  // Revoke in the row's Details: the registered command's next call is denied
  await pane.getByText('Xaibo MCP details', { exact: true }).click();
  await pane.getByRole('button', { name: 'Revoke', exact: true }).click();
  await expect(pane).toContainText('Access revoked. Already returned content cannot be recalled.', { timeout: 20_000 });
  expect(grants(dataDir).registrations.some((g) => g.id === id)).toBe(false);
  const denied = await call();
  expect(denied.result?.isError).toBe(true);
  expect(denied.result?.content?.[0]?.text).toBe('Xaibo access not granted');
  await expect(row()).toContainText('Needs attention', { timeout: 20_000 });

  // 4. Preview removal → diff dialog → Remove: config.toml byte-identical to its pre-opt-in bytes; the grant is gone
  await pane.getByRole('button', { name: 'Back to map' }).click();
  pane = await openPane(page, 'codex-m');
  await pane.getByRole('button', { name: 'Preview removal of Xaibo MCP' }).click();
  const dialog = page.getByRole('dialog', { name: 'Remove Xaibo MCP' });
  await expect(dialog).toContainText('Access is revoked first; new calls are denied.', { timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Remove Xaibo MCP' }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  expect(readFileSync(path.join(codexHome, 'config.toml'), 'utf8')).toBe(original);
  expect(grants(dataDir).registrations).toEqual([]);
  await expect(row()).toContainText('Off', { timeout: 20_000 });
  expect(trees()).toEqual(treesBefore);
  expect(errors).toEqual([]);
  await xaibo.quit(run);
});

// Q4 (record G; design §6.17.4 as amended): the requesting registration's row. As mcp-control.spec.ts: the fake app-server's thread has a
// stored row, Launch → Agent protocol starts the owned channel and a prompt starts a turn. The Codex profile opts in through the sheet
// (the owned folder, Allow interrupts); the test then lets that registration read the owned session's profile (a direct grant write, as
// mcp-control.spec.ts) and is its MCP client (src/mcp/live.ts, the code xaibo-mcp runs).
const Q = '00000000-0000-4000-8000-0000000f0902';
test('Xaibo MCP: an interrupt request shows Interrupt requested on the requesting registration row; Review → Cancel', async ({ xaibo }) => {
  test.setTimeout(240_000);
  const sc = loadScenario('approval');
  writeFakeCodex(path.join(xaibo.home, 'bin'));
  const cwd = path.join(xaibo.home, 'owned mcp');
  mkdirSync(cwd);
  writeFileSync(path.join(cwd, 'scenario.json'), JSON.stringify(sc));
  xaibo.touchStore(() => rollout(path.join(xaibo.home, '.codex'), sc.ids.thread, cwd));
  const root = path.dirname(xaibo.home);
  const { dataDir, codexHome } = await codexProfile(xaibo, root, 'codex-i', Q);
  writeFileSync(path.join(codexHome, 'config.toml'), 'model = "o3"\n');
  const r = await xaibo.launch({ dataDir, unaudited: true }); // as owned-controls.spec.ts: setuid /bin/ps cannot run under sandbox-exec
  const page = await xaibo.window(r);
  await r.app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1280, 800));
  await answer(r.app!, [1]); // the launch grant
  await page.getByRole('link', { name: 'Session' }).click();
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const launch = page.getByRole('dialog', { name: 'Launch an agent' });
  await expect(launch.getByRole('combobox', { name: 'Agent' })).toHaveValue('claude', { timeout: 20_000 });
  await launch.getByRole('combobox', { name: 'Agent' }).selectOption('codex');
  await launch.getByRole('textbox', { name: 'Working directory' }).fill(cwd);
  await launch.getByRole('radio', { name: 'Agent protocol' }).check();
  await expect(launch.getByRole('region', { name: 'Command preview' })).toContainText("'app-server'", { timeout: 20_000 });
  await launch.getByRole('button', { name: 'Launch with agent protocol' }).click();
  const own = page.getByRole('region', { name: 'Owned controls' });
  await expect(own).toBeVisible({ timeout: 30_000 });
  await own.getByRole('textbox', { name: 'Prompt' }).fill('Synthetic listing request');
  await own.getByRole('button', { name: 'Send prompt' }).click();
  await expect(own.locator('article', { hasText: 'Permission requested' }).first()).toBeVisible({ timeout: 15_000 }); // the turn runs
  const db = new DatabaseSync(path.join(dataDir, 'xaibo.db'), { readOnly: true });
  let session: { id: number; profile_id: string; cwd: string } | undefined;
  await expect.poll(() => (session = db.prepare('SELECT id, profile_id, cwd FROM sessions WHERE agent = ? AND native_session_id = ?').get('codex', sc.ids.thread) as typeof session) !== undefined,
    { timeout: 30_000 }).toBe(true);
  db.close();

  // opt in from the Codex profile's sheet: the owned folder and Allow interrupts
  const pane = await openPane(page, 'codex-i');
  const row = () => pane.getByRole('table').getByRole('row', { name: /Xaibo MCP/ });
  await pane.getByRole('button', { name: 'Preview Xaibo MCP' }).click();
  const sheet = page.getByRole('dialog', { name: 'Let Codex read Xaibo history?' });
  await answer(r.app!, [1]);
  // V1C-T09f: the renderer clock (installed before the first selection change, so every debounce timer is on it) holds the 300 ms preview
  // debounce pending, so Allow certainly starts inside it; the clock then runs while main's confirmation is open (the stub answers after
  // 900 ms of real time). Before the fix the pending preview fired there and evicted the preview being applied: "Couldn't enable Xaibo MCP
  // (preview-invalid)".
  await sheet.getByRole('checkbox', { name: /owned mcp/ }).first().waitFor({ timeout: 20_000 });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000)); // paused: nothing on the fake clock fires until runFor
  await sheet.getByRole('checkbox', { name: /owned mcp/ }).first().check();
  await sheet.getByRole('switch', { name: 'Allow interrupts' }).check(); // the preview stays pending on the fake clock
  await sheet.getByRole('button', { name: 'Allow access' }).click();
  await page.clock.runFor(1_000);
  await page.clock.resume();
  await expect(sheet.getByText(/preview-invalid/)).toHaveCount(0);
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  await expect(row()).toContainText('On · Interrupts on', { timeout: 20_000 });
  const reg = block(codexHome)!.args[1]!;
  const g = grants(dataDir).registrations.find((x) => x.id === reg)!;
  expect(g.control).toBe(true);
  updateGrant(dataDir, reg, g.revision, { sessions: { profiles: [{ agent: 'codex', profile: Q }, { agent: 'codex', profile: session!.profile_id }], projects: [{ kind: 'cwd', path: session!.cwd }] }, usage: [], control: true });

  // the request waits on the requesting registration's row; Review → main's warning → Cancel: the agent hears cancelled
  await answer(r.app!, [0]);
  const asked: Promise<ControlAnswer> = liveClient(dataDir).control(loadGrant(dataDir, reg)!, { id: session!.id, k: liveKey('codex', session!.profile_id, sc.ids.thread) });
  await expect(row()).toContainText('Interrupt requested', { timeout: 15_000 });
  await expect(row()).toContainText('1 request waiting for review');
  await shot(page, 'mcp-interrupt-row');
  await pane.getByRole('button', { name: 'Review interrupt request' }).click();
  expect(await asked).toEqual({ kind: 'done', outcome: 'cancelled' });
  await expect(pane).toContainText('Interrupt not sent.');
  const [warn] = await boxes(r.app!);
  expect([warn!.message, warn!.buttons]).toEqual(['Interrupt this turn?', ['Cancel', 'Interrupt']]);
  expect(warn!.detail).toContain(`Registration ${reg}`);
  await expect(row()).toContainText('On · Interrupts on', { timeout: 15_000 });
  await answer(r.app!, [1]); // the Quit warning (the owned channel is live)
  await xaibo.quit(r);
});
