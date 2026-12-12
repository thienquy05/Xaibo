// V1A-S2-T1 checklist (S2 PTY spike): drives the packaged spike app with Playwright's _electron and asserts each S2
// criterion: native load and spawn, input, Unicode in and out, resize, Ctrl-C, child exit, window close and reopen with the
// PTY surviving, Quit warning (cancel and confirm) and no orphans after Quit; CSP behaviour of xterm's DOM renderer.
// Run unsandboxed after `sh spikes/s2-pty/build.sh`: node --test spikes/s2-pty/s2.unsandboxed-test.ts
// Spike only: synthetic /bin/sh in a temp HOME, no agent, no network.
import { _electron } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

declare global {
  interface Window {
    s2: { ready: boolean; active: number; cols: number; rows: number; exits: { id: number; exitCode: number }[]; csp: string[];
      text(): string; width(ch: string): number | null; layout(): { rows: number; cellHeight: number; rowHeights: number[] } };
    pty: { spawn(c: number, r: number): Promise<number>; input(id: number, d: string): void };
  }
}

const ROOT = join(import.meta.dirname, '..', '..');
// V1D-T04c: S2 on Linux runs the unpacked dir under xvfb with the Chromium sandbox on (Playwright adds --no-sandbox on Linux otherwise)
const LINUX = process.platform === 'linux';
const BIN = LINUX ? join(ROOT, 'dist/spike-s2', process.arch === 'x64' ? 'linux-unpacked' : `linux-${process.arch}-unpacked`, 'xaibos2')
  : join(ROOT, 'dist/spike-s2/mac-arm64/XaiboS2.app/Contents/MacOS/XaiboS2');
const NAME = LINUX ? 'xaibos2' : 'XaiboS2';
const STEP_MS = 15_000;
const lines: Record<string, unknown>[] = [];
let app: ElectronApplication;
let page: Page;
let dataDir: string;
let exited: Promise<void>;
const apps: ElectronApplication[] = []; // every launch, killed in after() even when a hook throws
const consoleLines: string[] = [];

function env(html?: string): Record<string, string> {
  const e: Record<string, string> = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: dataDir, TMPDIR: dataDir, XAIBO_DATA_DIR: dataDir };
  if (html) e.S2_HTML = html;
  if (LINUX) for (const k of ['DISPLAY', 'XAUTHORITY'] as const) { const v = process.env[k]; if (v) e[k] = v; }
  return e;
}
async function launch(html?: string) {
  const a = await _electron.launch({ executablePath: BIN, env: env(html), timeout: 30_000, chromiumSandbox: true });
  apps.push(a);
  let buf = '';
  a.process().stdout?.on('data', (d: Buffer) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { try { lines.push(JSON.parse(buf.slice(0, i))); } catch { /* not ours */ } }
  });
  const p = await a.firstWindow();
  p.on('console', (m) => consoleLines.push(`${m.type()}: ${m.text()}`.slice(0, 300)));
  p.on('pageerror', (e) => consoleLines.push(`pageerror: ${e.message}`.slice(0, 300)));
  await p.waitForFunction(() => window.s2?.ready, null, { timeout: STEP_MS });
  return { a, p, exit: new Promise<void>((res) => a.process().once('exit', () => res())) };
}
async function until<T>(f: () => Promise<T> | T, ok: (v: T) => boolean, what: string, ms = STEP_MS): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(50);
  }
}
const text = () => page.evaluate(() => window.s2.text());
const waitText = (re: RegExp, what: string, ms?: number) =>
  until(text, (t) => re.test(t), what, ms).catch(async (e: Error) => { throw new Error(`${e.message}; screen tail: ${JSON.stringify((await text()).trimEnd().slice(-400))}`); });
async function run(cmd: string) { await page.keyboard.type(cmd); await page.keyboard.press('Enter'); }
const line = (k: string) => lines.filter((l) => k in l);
// V1D-T04c: from main's own record: on Linux the first spawn (at page load) can write its stdout line before Playwright hands stdout over
const spawns = () => app.evaluate(() => (globalThis as unknown as { s2: { spawns: { ptySpawn: number; pid: number; tty: string }[] } }).s2.spawns);
function alive(pid: number): boolean { try { execFileSync('/bin/ps', ['-p', String(pid)], { stdio: 'ignore' }); return true; } catch { return false; } }
function onTty(tty: string): number[] {
  const out = execFileSync('/bin/ps', ['-A', '-o', 'pid=,tty='], { encoding: 'utf8' });
  return out.split('\n').map((l) => l.trim().split(/\s+/)).filter((c) => c[1] === tty.replace('/dev/', '')).map((c) => Number(c[0]));
}

before(async () => {
  assert.ok(existsSync(BIN), `packaged spike app missing: ${BIN} (run sh spikes/s2-pty/build.sh)`);
  dataDir = mkdtempSync(join(tmpdir(), 'xaibo-s2-'));
  ({ a: app, p: page, exit: exited } = await launch());
  await page.click('#t');
});
after(async () => {
  for (const a of apps) { try { if (a.process().exitCode === null) a.process().kill('SIGKILL'); } catch { /* gone */ } }
  console.log('app lines', JSON.stringify(lines).slice(0, 2000));
  const csp = consoleLines.filter((l) => l.includes('Content Security Policy')).length;
  console.log('renderer console', csp, 'CSP lines;', JSON.stringify(consoleLines.filter((l) => !l.includes('Content Security Policy'))).slice(0, 2000));
  if (dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('S2-1 native module loads in the packaged app and the PTY spawns /bin/sh', async () => {
  const s = await until(spawns, (l) => l.length > 0, 'ptySpawn');
  assert.ok(Number(s[0]!.pid) > 0);
  await waitText(/\$ $/m, 'prompt');
});

test('S2-2 input reaches the shell and output comes back', async () => {
  await run('echo s2-in-$((6*7))');
  await waitText(/^s2-in-42$/m, 'echo output');
});

test('S2-3 Unicode: CJK and emoji output, CJK wide cells, Unicode input', async () => {
  await run("printf '\\344\\270\\255\\346\\226\\207 \\360\\237\\230\\200\\n'");
  await waitText(/^中文 😀$/mu, 'unicode output');
  assert.equal(await page.evaluate(() => window.s2.width('中')), 2);
  console.log('unicode', JSON.stringify(await page.evaluate(() => (window.s2 as unknown as { unicode: unknown }).unicode)));
  await page.keyboard.insertText('echo 汉字✓');
  await page.keyboard.press('Enter');
  await until(text, (t) => (t.match(/汉字✓/g) ?? []).length >= 2, 'unicode input echoed');
});

test('S2-3b emoji occupies two cells (wcwidth), as shells and agents assume', async () => {
  // Fails on xterm 6.0.0 alone: it ships only the Unicode 6 width table (emoji = 1 cell); the Unicode 11 table is a separate addon.
  assert.equal(await page.evaluate(() => window.s2.width('😀')), 2);
});

test('S2-4 resize: the PTY size follows the window', async () => {
  const before = await page.evaluate(() => [window.s2.cols, window.s2.rows]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(640, 400));
  const [cols, rows] = await until(() => page.evaluate(() => [window.s2.cols, window.s2.rows]), (v) => v[0] !== before[0] && v[1] !== before[1], 'resize');
  await run('stty size');
  await waitText(new RegExp(`^${rows} ${cols}$`, 'm'), `stty size ${rows} ${cols}`).catch(async (e: Error) => {
    await sleep(1_000); // diagnostic only: does the size arrive late?
    await run('stty size');
    await sleep(500);
    console.log('S2-4 diagnostic: after 1.5 s', JSON.stringify((await text()).trimEnd().slice(-60)), 'window', JSON.stringify([cols, rows]));
    throw e;
  });
});

test('S2-5 Ctrl-C interrupts the foreground program', async () => {
  const t0 = Date.now();
  await run('sleep 30');
  await sleep(500);
  await page.keyboard.press('Control+C');
  await run('echo rc=$?');
  await waitText(/^rc=130$/m, 'interrupt status');
  assert.ok(Date.now() - t0 < 10_000, 'sleep was interrupted, not waited out');
});

test('S2-6 child exit is reported with its code', async () => {
  const id = await page.evaluate(() => window.pty.spawn(80, 24));
  await sleep(300);
  await page.evaluate((i) => window.pty.input(i, 'exit 3\r'), id);
  const e = await until(() => page.evaluate(() => window.s2.exits), (x) => x.some((v) => v.id === id), 'exit event');
  assert.equal(e.find((v) => v.id === id)!.exitCode, 3);
});

test('S2-7 window close and reopen: the PTY survives and output continues', async () => {
  const pid = Number((await spawns())[0]!.pid);
  await run('i=0; while [ $i -lt 60 ]; do i=$((i+1)); echo tick-$i; sleep 0.1; done; echo loop-done');
  await waitText(/^tick-5$/m, 'ticks before close');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  await until(() => line('windowClosed'), (l) => l.length > 0, 'window closed');
  await sleep(1500);
  assert.ok(alive(pid), 'shell alive with no window');
  const next = app.waitForEvent('window');
  await app.evaluate(() => (globalThis as unknown as { s2: { open(): void } }).s2.open());
  page = await next;
  await page.waitForFunction(() => window.s2?.ready, null, { timeout: STEP_MS });
  const t = await waitText(/^loop-done$/m, 'loop finished after reopen');
  assert.match(t, /^tick-5$/m, 'replay shows output from before the close');
  assert.match(t, /^tick-60$/m, 'output produced while closed is shown');
  assert.equal((await spawns()).length, 2, 'reopen attached, it did not spawn a new shell (2 = S2-1 + S2-6)');
  await page.click('#t');
  await page.evaluate(() => window.pty.input(window.s2.active, 'echo ipc-after-reopen\r'));
  await waitText(/^ipc-after-reopen$/m, 'IPC input after reopen');
  await run('echo keys-after-reopen');
  await waitText(/^keys-after-reopen$/m, 'keyboard input after reopen');
});

test('S2-8 Quit warns while a PTY is live; Cancel keeps everything running', async () => {
  // separate commands: bash-as-sh history expansion reads "$!;" as an event ("!: event not found")
  await run('sleep 1000 &');
  await run('echo bg1=$!');
  await run('nohup sleep 1001 >/dev/null 2>&1 &');
  await run('echo bg2=$!');
  await waitText(/^bg2=\d+$/m, 'background pids');
  await app.evaluate(() => { (globalThis as unknown as { s2: { confirm: unknown } }).s2.confirm = async () => false; });
  await app.evaluate(({ app: a }) => a.quit());
  await until(() => line('quitCancelled'), (l) => l.length > 0, 'quit cancelled');
  assert.equal(line('quitWarning').length, 1);
  await run('echo still-alive');
  await waitText(/^still-alive$/m, 'shell alive after cancel');
});

test('S2-9 confirmed Quit ends every PTY process, background and HUP-ignoring jobs included: no orphans', async () => {
  const t = await text();
  const bg = [/^bg1=(\d+)$/m, /^bg2=(\d+)$/m].map((re) => Number(re.exec(t)![1]));
  const spawn = (await spawns())[0]!;
  const shell = Number(spawn.pid);
  const tty = String(spawn.tty);
  assert.ok([shell, ...bg].every(alive), 'targets alive before Quit');
  await app.evaluate(() => { (globalThis as unknown as { s2: { confirm: unknown } }).s2.confirm = async () => true; });
  await app.evaluate(({ app: a }) => a.quit()).catch(() => null);
  await Promise.race([exited, sleep(STEP_MS).then(() => { throw new Error('app did not exit'); })]);
  assert.equal(line('quitWarning').length, 2);
  await sleep(500);
  for (const p of [shell, ...bg]) assert.ok(!alive(p), `pid ${p} gone`);
  assert.deepEqual(onTty(tty), [], 'nothing left on the PTY');
  let left = '';
  try { left = execFileSync('/usr/bin/pgrep', ['-f', NAME], { encoding: 'utf8' }); } catch { /* none */ }
  assert.equal(left.trim(), '', 'no app processes left');
  const td = line('teardown')[0];
  console.log('teardown', JSON.stringify(td));
});

test('S2-10 CSP: xterm DOM renderer under the product CSP vs the candidate', async () => {
  const results: Record<string, unknown> = {};
  for (const html of ['index.html', 'index-style-inline.html']) {
    const { a, p, exit } = await launch(html);
    const r = await p.evaluate(() => ({ csp: window.s2.csp, layout: window.s2.layout() }));
    results[html] = r;
    await a.evaluate(() => { (globalThis as unknown as { s2: { confirm: unknown } }).s2.confirm = async () => true; });
    await a.evaluate(({ app: x }) => x.quit()).catch(() => null);
    await exit;
  }
  console.log('csp', JSON.stringify(results));
  const prod = results['index.html'] as { csp: string[]; layout: { cellHeight: number; rowHeights: number[] } };
  const cand = results['index-style-inline.html'] as typeof prod;
  assert.deepEqual(cand.csp, [], 'candidate CSP: no violations');
  assert.ok(cand.layout.rowHeights.every((h) => Math.abs(h - cand.layout.cellHeight) < 1), 'candidate CSP: rows at the cell height');
  assert.ok(prod.csp.length > 0 || prod.layout.rowHeights.every((h) => Math.abs(h - prod.layout.cellHeight) < 1), 'product CSP result recorded');
});
