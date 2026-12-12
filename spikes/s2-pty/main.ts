// S2 PTY spike (V1A-S2-T1): node-pty in main, xterm in the renderer, packaged by electron-builder. Spike only: never
// imported by src/. Synthetic /bin/sh in a temp HOME with a fresh minimal environment (no inherited variables). Status lines
// go to stdout as JSON for the checklist (s2.unsandboxed-test.ts).
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import pty from 'node-pty';
import type { IPty } from 'node-pty';

const REPLAY_MAX = 1024 * 1024; // V1A-T00 default: at most 1 MiB of replay per PTY, memory only
const KILL_AFTER_MS = 2_000; // V1A-T00 default: HUP, then KILL after 2 s
const INPUT_MAX = 64 * 1024;
const say = (o: object) => process.stdout.write(`${JSON.stringify(o)}\n`);

const dataDir = process.env.XAIBO_DATA_DIR;
if (!dataDir || !path.isAbsolute(dataDir)) { say({ refused: 'XAIBO_DATA_DIR must be an absolute path' }); process.exit(1); }
app.setPath('userData', dataDir);
app.setPath('sessionData', dataDir);
const home = path.join(dataDir, 'home');
mkdirSync(home, { recursive: true });
const ENV = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, TERM: 'xterm-256color', LANG: 'en_US.UTF-8', PS1: '$ ' };
const here = import.meta.dirname;
const html = process.env.S2_HTML === 'index-style-inline.html' ? 'index-style-inline.html' : 'index.html';

interface Live { p: IPty; tty: string; seq: number; ring: string[]; bytes: number; truncated: boolean }
const live = new Map<number, Live>();
let nextId = 1;
let win: BrowserWindow | null = null;
const send = (ch: string, m: object) => { if (win && !win.isDestroyed()) win.webContents.send(ch, m); };
const dim = (n: unknown, max: number) => (Number.isInteger(n) && (n as number) >= 1 ? Math.min(n as number, max) : null);
const ours = (e: IpcMainEvent | IpcMainInvokeEvent) => !!win && e.sender === win.webContents;

function spawnShell(cols: number, rows: number): number {
  const id = nextId++;
  const p = pty.spawn('/bin/sh', ['-i'], { name: 'xterm-256color', cols, rows, cwd: home, env: ENV });
  const l: Live = { p, tty: (p as unknown as { ptsName?: string }).ptsName ?? '', seq: 0, ring: [], bytes: 0, truncated: false };
  live.set(id, l);
  p.onData((d) => {
    l.seq++;
    l.ring.push(d);
    l.bytes += Buffer.byteLength(d);
    while (l.bytes > REPLAY_MAX && l.ring.length > 1) { l.bytes -= Buffer.byteLength(l.ring.shift()!); l.truncated = true; }
    send('s2:data', { id, seq: l.seq, data: d });
  });
  p.onExit(({ exitCode, signal }) => { live.delete(id); say({ ptyExit: id, exitCode, signal }); send('s2:exit', { id, exitCode, signal }); });
  const s = { ptySpawn: id, pid: p.pid, tty: l.tty };
  g.s2.spawns.push(s); // V1D-T04c: also for the checklist via app.evaluate (the first spawn's stdout line can precede Playwright's reader)
  say(s);
  return id;
}

ipcMain.handle('s2:spawn', (e, c: unknown, r: unknown) => {
  const cols = dim(c, 500), rows = dim(r, 200);
  return ours(e) && cols && rows ? spawnShell(cols, rows) : null;
});
ipcMain.handle('s2:attach', (e) => (ours(e) ? [...live].map(([id, l]) => ({ id, seq: l.seq, data: l.ring.join(''), truncated: l.truncated })) : []));
ipcMain.on('s2:input', (e, id: unknown, d: unknown) => {
  if (ours(e) && typeof id === 'number' && typeof d === 'string' && d.length <= INPUT_MAX) live.get(id)?.p.write(d);
});
ipcMain.on('s2:resize', (e, id: unknown, c: unknown, r: unknown) => {
  const cols = dim(c, 500), rows = dim(r, 200);
  if (ours(e) && typeof id === 'number' && cols && rows) live.get(id)?.p.resize(cols, rows);
});

function open() {
  if (win && !win.isDestroyed()) { win.show(); return; }
  win = new BrowserWindow({ width: 900, height: 600, webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void win.loadFile(path.join(here, '..', '..', '..', 's2-pty', html));
  win.on('closed', () => { win = null; say({ windowClosed: true }); });
}

// Teardown: every process on each PTY's terminal plus every descendant of its shell, identified by pid + start time so a
// reused pid is never signalled. HUP first (the shell's group and each target), KILL survivors after KILL_AFTER_MS.
type Proc = { ppid: number; tty: string; start: string };
function procs(): Map<number, Proc> {
  const out = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,tty=,lstart='], { encoding: 'utf8' });
  const m = new Map<number, Proc>();
  for (const row of out.split('\n')) {
    const c = row.trim().split(/\s+/);
    if (c.length >= 4) m.set(Number(c[0]), { ppid: Number(c[1]), tty: c[2]!, start: c.slice(3).join(' ') });
  }
  return m;
}
function targets(all: Map<number, Proc>): Map<number, string> {
  const t = new Map<number, string>();
  for (const l of live.values()) {
    const tty = l.tty.replace('/dev/', '');
    for (const [pid, p] of all) if (tty && p.tty === tty) t.set(pid, p.start);
    const stack = [l.p.pid];
    while (stack.length) {
      const pid = stack.pop()!;
      const p = all.get(pid);
      if (p && !t.has(pid)) t.set(pid, p.start);
      for (const [c, q] of all) if (q.ppid === pid && !t.has(c)) { t.set(c, q.start); stack.push(c); }
    }
  }
  return t;
}
const same = (all: Map<number, Proc>, pid: number, start: string) => all.get(pid)?.start === start;
function signal(pid: number, sig: NodeJS.Signals) { try { process.kill(pid, sig); return true; } catch { return false; } }
async function teardown() {
  const t = targets(procs());
  for (const l of live.values()) signal(-l.p.pid, 'SIGHUP');
  for (const pid of t.keys()) signal(pid, 'SIGHUP');
  const end = Date.now() + KILL_AFTER_MS;
  let left = [...t].filter(([pid, s]) => same(procs(), pid, s));
  while (left.length && Date.now() < end) { await sleep(50); const all = procs(); left = left.filter(([pid, s]) => same(all, pid, s)); }
  const all = procs();
  const killed = left.filter(([pid, s]) => same(all, pid, s) && signal(pid, 'SIGKILL')).map(([pid]) => pid);
  say({ teardown: { targets: t.size, hupSurvivors: left.length, killed: killed.length } });
}

let quitting = false;
let done = false;
let warnings = 0;
const g = globalThis as unknown as { s2: { open(): void; confirm: null | ((n: number) => Promise<boolean>); spawns: object[] } };
g.s2 = { open, confirm: null, spawns: [] };
const ask = async (n: number) => (await dialog.showMessageBox({ type: 'warning', message: `${n} terminal session(s) still running`, detail: 'Quitting ends them.', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1 })).response === 0;
app.on('before-quit', (e) => {
  if (done) return;
  e.preventDefault();
  if (quitting) return;
  quitting = true;
  if (!live.size) { done = true; app.quit(); return; }
  warnings++;
  say({ quitWarning: warnings, live: live.size });
  void (g.s2.confirm ?? ask)(live.size).then(async (ok) => {
    if (!ok) { quitting = false; say({ quitCancelled: true }); return; }
    await teardown();
    done = true;
    app.quit();
  });
});
app.on('window-all-closed', () => { /* PTYs live in main: keep running */ });
app.on('activate', open);
void app.whenReady().then(open);
