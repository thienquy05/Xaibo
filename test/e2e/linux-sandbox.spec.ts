// XAIBO-PROD-792 (V1D-T04c; L04a-F2, decision F): the packaged Linux build with the real Electron. Its data dir is
// ${XDG_CONFIG_HOME:-~/.config}/Xaibo, 0700, both ways; the renderer runs in its own pid namespace (Chromium's namespace sandbox is
// on); a command line or environment that turns the sandbox off is refused before anything is written, and so is the AppImage's
// AppRun on a host where user namespaces fail (electron-builder's AppRun then adds --no-sandbox). Linux only: scripts/linux/run.sh e2e.
// Raw launches outside fixtures.ts (the container runs --network none); XAIBO-PROD-793 (V1D-T05a, R1-2): each runs under trace-launch.sh
// and its trace must hold its evidence and no attempt. The --appimage-extract run is the AppImage runtime unpacking itself, not a launch.
import { _electron, expect, test } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkLinux } from '../../scripts/pty-helper.ts';
import { PACKAGED, RELEASE } from './release.ts';
import { TRACE_LAUNCH, traceEnv, traceProblems } from './trace.ts';

test.skip(process.platform !== 'linux', 'Linux packaged build only');

const REFUSAL = 'xaibo: refusing to start without the Chromium sandbox (Linux needs unprivileged user namespaces)\n';
const homes: string[] = [];
const home = () => { const h = mkdtempSync(path.join(tmpdir(), 'xaibo-lsb-')); homes.push(h); return h; };
test.afterAll(() => { for (const h of homes) rmSync(h, { recursive: true, force: true }); }); // implementation review N5
const traces: string[] = [];
/** `e` for a traced launch of `program` (trace-launch.sh), its trace in a folder of its own. */
const traced = (e: Record<string, string>, program: string) => { const t = path.join(home(), 'trace.txt'); traces.push(t); return { ...e, ...traceEnv(t, program) }; };
// review M2: a signal on strace (spawnSync timeout, Playwright's kill) means it was killed and its tail may be lost
const noAttempts = (stopped = false) => { for (const t of traces.splice(0)) { const { evidence, findings } = traceProblems(t, { stopped }); expect({ evidence, findings }).toEqual({ evidence: [], findings: [] }); } };
function env(h: string, extra: Record<string, string> = {}): Record<string, string> {
  const e: Record<string, string> = { HOME: h, PATH: '/usr/bin:/bin', ...extra };
  for (const k of ['DISPLAY', 'XAUTHORITY'] as const) { const v = process.env[k]; if (v) e[k] = v; } // xvfb-run's display
  return e;
}
const nsDepth = (pid: number) => (/^NSpid:\s+(.*)$/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? '').trim().split(/\s+/).length;
const mode = (p: string) => statSync(p).mode & 0o777;

for (const xdg of [false, true]) {
  test(`data dir under ${xdg ? 'XDG_CONFIG_HOME' : '~/.config'}, 0700; the renderer in its own namespace`, async () => {
    const h = home();
    const config = xdg ? path.join(h, 'xdg') : path.join(h, '.config');
    const app = await _electron.launch({ executablePath: TRACE_LAUNCH, env: traced(env(h, xdg ? { XDG_CONFIG_HOME: config } : {}), PACKAGED), chromiumSandbox: true, timeout: 30_000 });
    const proc = app.process(); // gone after close
    try {
      await app.firstWindow();
      expect(await app.evaluate(({ app: a }) => a.getPath('appData'))).toBe(config);
      expect(mode(path.join(config, 'Xaibo'))).toBe(0o700);
      const tab = (await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ type: m.type, pid: m.pid })))).find((m) => m.type === 'Tab');
      expect(tab, 'a renderer').toBeTruthy();
      // review r1 9: app.process() is strace; main's own pid comes from main
      expect(nsDepth(tab!.pid), 'renderer pid namespace below main').toBeGreaterThan(nsDepth(await app.evaluate(() => process.pid)));
    } finally { await app.close(); }
    noAttempts(proc.signalCode !== null);
  });
}

test('a command line or environment that turns the sandbox off is refused before anything is written', () => {
  const got: { name: string; status: number | null; signal: string | null; refused: boolean; written: boolean; tail: string }[] = [];
  for (const [args, extra] of [[['--no-sandbox'], {}], [['-no-sandbox'], {}], [['--no-sandbox=0'], {}], [['--disable-namespace-sandbox'], {}], [['--single-process'], {}],
    [['--disable-features=NetworkServiceSandbox'], {}], [[], { ELECTRON_DISABLE_SANDBOX: '1' }]] as const) {
    const h = home();
    const r = spawnSync(TRACE_LAUNCH, [...args], { env: traced(env(h, extra), PACKAGED), encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' }); // review M3: strace blocks SIGTERM
    const name = `${args.join(' ')} ${Object.keys(extra).join(' ')}`;
    got.push({ name, status: r.status, signal: r.signal, refused: r.stderr.includes(REFUSAL), written: existsSync(path.join(h, '.config')), tail: r.status === 1 ? '' : r.stderr.slice(-600) });
  }
  // --disable-namespace-sandbox: Chromium stops first (measured): it falls back to the setuid helper, which is not installed setuid
  // traced (trace-launch.sh): a signal death arrives as exit 128+n
  const stopped = (g: (typeof got)[number]) => (g.status === 1 && g.refused) || ((g.status ?? 0) > 128 && g.tail.includes("Rather than run without sandboxing I'm aborting now"));
  for (const g of got) expect([g.name, stopped(g), g.written]).toEqual([g.name, true, false]); // design review R6: nothing written
  noAttempts();
});

test('the AppImage: AppRun on a host without user namespaces is refused; with them it starts sandboxed', async () => {
  const image = readdirSync(RELEASE).filter((f) => f.endsWith('.AppImage'));
  expect(image).toHaveLength(1);
  const dir = home();
  // no FUSE in the container: extract (the static runtime needs none for this), then run its AppRun as the AppImage would
  expect(spawnSync(path.join(RELEASE, image[0]!), ['--appimage-extract'], { cwd: dir, stdio: 'ignore', timeout: 120_000 }).status).toBe(0);
  const root = path.join(dir, 'squashfs-root');
  const appRun = path.join(root, 'AppRun');
  expect(checkLinux(path.join(root, 'resources', 'app.asar.unpacked', 'node_modules', 'node-pty')).problems).toEqual([]);
  expect([existsSync(path.join(root, 'unshare')), existsSync(path.join(root, 'usr', 'sbin', 'unshare'))], 'AppRun puts APPDIR first on PATH').toEqual([false, false]);
  const fake = path.join(dir, 'fake');
  mkdirSync(fake);
  writeFileSync(path.join(fake, 'unshare'), '#!/bin/sh\nexit 1\n');
  chmodSync(path.join(fake, 'unshare'), 0o755); // AppRun's probe "unshare -Ur true" fails, as under Ubuntu's AppArmor restriction
  const h = home();
  const r = spawnSync(TRACE_LAUNCH, [], { env: traced(env(h, { PATH: `${fake}:/usr/bin:/bin` }), appRun), encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
  expect(r.signal, 'strace not killed').toBeNull();
  expect([r.status, r.stderr.includes(REFUSAL)]).toEqual([1, true]);
  expect(existsSync(path.join(h, '.config'))).toBe(false);
  const app = await _electron.launch({ executablePath: TRACE_LAUNCH, env: traced(env(home()), appRun), chromiumSandbox: true, timeout: 30_000 });
  const proc = app.process(); // gone after close
  try { await app.firstWindow(); } finally { await app.close(); }
  noAttempts(proc.signalCode !== null);
});
