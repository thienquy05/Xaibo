// The one sanctioned child_process module (lint rule, P1-T01). Fixed argv, never a shell (except the constant wrappers below,
// which take nothing from callers but positional arguments), stdin closed, bounded time
// and output. The child gets its own process group, so a timeout or overflow kills its descendants too (a login
// shell's children would otherwise hold the pipe open). Callers get a result, never a throw. A child killed by a signal
// we did not send (e.g. the audit profile killing a network attempt, EC-60/M6) is logged as `child_killed`.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import type { Logger } from '../shared/log.ts';
import { rootOnly } from './fs-private.ts';

export interface RunOptions { timeoutMs: number; maxBytes: number; env?: NodeJS.ProcessEnv; log?: Logger; /** P6-T03 2b: a private dir for the plugin CLI */ cwd?: string;
  /** V1C-J-E0 (record M section 2; P6-T12 item 2 b): the child's whole process group is killed when this process dies or the call
   *  settles (descendants left behind at completion are stopped too). Requires an absolute file and an explicit env. */
  liveness?: true }

/** V1C-J-E0: a watcher in the child's own group waits on fd 3 (its other end is held only by this process; nothing is ever written) and
 *  kills that group by id at EOF; the program runs with fd 3 closed. Constant: the file and its args are positional parameters only.
 *  ponytail: a descendant that leaves the group (setsid) escapes, as it does the timeout kill. */
const LIVENESS = '(read _ <&3; kill -s KILL -- -$$) </dev/null >/dev/null 2>&1 & exec 3<&-; exec /usr/bin/env -u PWD -u SHLVL -u OLDPWD -u _ "$@"'; // the shell's own variables never reach the program
// XAIBO-PROD-792: fd 3 is closed by its own exec: bash 3.2 (macOS) keeps a copy at fd 10 for `exec cmd 3<&-` and the program inherited it
export interface RunResult { code: number | null; signal: NodeJS.Signals | null; stdout: Buffer; timedOut: boolean; overflow: boolean; error: boolean }

export const succeeded = (r: RunResult) => r.code === 0 && !r.timedOut && !r.overflow && !r.error;
/** Ended by a signal that our own timeout or overflow kill did not send. */
export const externallyKilled = (r: RunResult) => r.signal !== null && !r.timedOut && !r.overflow;

/** XAIBO-PROD-612: a bounded synchronous run for a short probe a synchronous caller needs (the operation lock's ps start
 *  stamp): fixed argv, no shell, stdin closed, killed at the timeout; its stdout, or null on any failure (non-zero exit, signal,
 *  timeout, overflow, spawn error). ponytail: no process group, so only for commands that start no children (ps). */
export function runSync(file: string, args: readonly string[], o: { timeoutMs: number; maxBytes: number; env: NodeJS.ProcessEnv }): Buffer | null {
  const argv = childArgv(file, args);
  if (!argv) return null;
  const r = spawnSync(argv[0], argv[1], { shell: false, stdio: ['ignore', 'pipe', 'ignore'], env: o.env, timeout: o.timeoutMs, maxBuffer: o.maxBytes, killSignal: 'SIGKILL' });
  return r.error || r.status !== 0 || r.signal ? null : r.stdout;
}

/** XAIBO-PROD-636 (V1M-T05): a long-lived child with a stdin pipe, for the mission watcher and launches. Fixed argv, no shell,
 *  stderr ignored, stdout split into lines (a line longer than maxLine is cut there). Never throws: a spawn failure reports
 *  onExit(null, null). Writes after exit, or to a closed pipe, return false. */
/** V1M-T07 review M4: with onOverflow, a line longer than maxLine is reported and dropped whole (never passed on as fragments). */
export interface HoldOptions { env: NodeJS.ProcessEnv; cwd?: string; maxLine?: number; onLine(line: string): void; onOverflow?(): void; onExit(code: number | null, signal: NodeJS.Signals | null): void; /** V1M-T10 review L3: a trailing line without a newline at close (it is not delivered). */ onPartial?: () => void;
  /** XAIBO-PROD-701 (V1A-T06 review M5): writes are refused (false) while more than this many bytes wait for the child's stdin. */
  maxStdin?: number;
  /** XAIBO-PROD-701 (review L1): with it, stdout is decoded strictly; invalid UTF-8 is reported once and nothing after it is delivered. */
  onInvalidUtf8?(): void;
  /** V1A-T05 review L-1: every chunk's byte count as read, before splitting, including bytes a line over maxLine drops. */
  onBytes?(n: number): void; }
/** pid: the spawned process (sudo for mission launches); undefined when the spawn failed (V1M-T11 review L1). kill (XAIBO-PROD-701,
 *  review H2): signals the direct child through its own handle (safe from pid reuse until it is reaped); false once gone. */
export interface Held { write(s: string): boolean; end(): void; pid?: number; kill?(signal: NodeJS.Signals): boolean }
export function hold(file: string, args: readonly string[], o: HoldOptions): Held & Required<Pick<Held, 'kill'>> { // V1A-T05: always with kill
  let done = false;
  const exit = (code: number | null, signal: NodeJS.Signals | null) => { if (!done) { done = true; o.onExit(code, signal); } };
  let child: ChildProcess;
  try {
    const argv = childArgv(file, args);
    if (!argv) throw new Error('wrapper refused');
    child = spawn(argv[0], argv[1], { shell: false, stdio: ['pipe', 'pipe', 'ignore'], env: o.env, ...(o.cwd ? { cwd: o.cwd } : {}) });
  } catch {
    queueMicrotask(() => exit(null, null));
    return { write: () => false, end() { /* never started */ }, kill: () => false };
  }
  const max = o.maxLine ?? 64 * 1024;
  let buf = '';
  let dropping = false, invalid = false;
  const utf8 = o.onInvalidUtf8 ? new TextDecoder('utf-8', { fatal: true }) : null;
  if (!utf8) child.stdout!.setEncoding('utf8');
  child.stdout!.on('data', (chunk: string | Buffer) => {
    o.onBytes?.(typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length);
    if (invalid) return;
    let d: string;
    try { d = utf8 ? utf8.decode(chunk as Buffer, { stream: true }) : chunk as string; } catch { invalid = true; buf = ''; o.onInvalidUtf8!(); return; }
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (dropping) { dropping = false; continue; }
      if (line.length > max && o.onOverflow) { o.onOverflow(); continue; }
      o.onLine(line.slice(0, max));
    }
    if (buf.length > max) {
      if (o.onOverflow) { if (!dropping) o.onOverflow(); dropping = true; } else o.onLine(buf.slice(0, max));
      buf = '';
    }
  });
  child.stdin!.on('error', () => { /* EPIPE: the child is gone; its exit is reported */ });
  child.on('error', () => exit(null, null));
  child.on('close', (code, signal) => { if (buf && !dropping && !invalid) o.onPartial?.(); exit(code, signal); });
  return {
    ...(child.pid !== undefined ? { pid: child.pid } : {}),
    write: (s) => {
      if (done || !child.stdin!.writable) return false;
      if (o.maxStdin !== undefined && child.stdin!.writableLength + Buffer.byteLength(s) > o.maxStdin) return false; // never an unbounded queue
      child.stdin!.write(s);
      return true;
    },
    end: () => { if (child.stdin!.writable) child.stdin!.end(); },
    kill: (signal) => (done ? false : child.kill(signal)),
  };
}

export function run(file: string, args: readonly string[], o: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let overflow = false;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let child: ChildProcess | undefined;
    const release = () => { const p = child?.stdio[3]; if (p && !p.destroyed) p.destroy(); }; // V1C-J-E0: EOF for the watcher
    const finish = (code: number | null, error = false, signal: NodeJS.Signals | null = null) => {
      release();
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const r = { code, signal, stdout: Buffer.concat(chunks), timedOut, overflow, error };
      if (externallyKilled(r)) o.log?.log('child_killed', { error: signal! });
      resolve(r);
    };
    const killGroup = () => {
      try { process.kill(-child!.pid!, 'SIGKILL'); } catch { child!.kill('SIGKILL'); }
      child!.stdout?.destroy();
      finish(null); // do not wait for 'close': a descendant that left the group could hold the pipe
    };
    // security review J-E0 1: no PATH lookup, no inherited env; R-b1-2: env would read a file containing '=' as an assignment
    if (o.liveness && (!path.isAbsolute(file) || file.includes('=') || !o.env)) return finish(null, true);
    const argv = o.liveness ? livenessArgv(file, args) : childArgv(file, args);
    if (!argv) return finish(null, true);
    try {
      child = o.liveness
        ? spawn(argv[0], argv[1], { shell: false, detached: true, stdio: ['ignore', 'pipe', 'ignore', 'pipe'], env: o.env, ...(o.cwd ? { cwd: o.cwd } : {}) })
        : spawn(argv[0], argv[1], { shell: false, detached: true, stdio: ['ignore', 'pipe', 'ignore'], env: o.env ?? process.env, ...(o.cwd ? { cwd: o.cwd } : {}) });
    } catch { return finish(null, true); }
    child.stdio[3]?.on('error', () => { /* the watcher's end went away with its group */ });
    // the watcher holds the child end of fd 3 open, so 'close' would wait for it: release at exit (the watcher then stops leftovers)
    if (o.liveness) child.on('exit', release);
    timer = setTimeout(() => { timedOut = true; killGroup(); }, o.timeoutMs);
    child.stdout!.on('data', (d: Buffer) => {
      size += d.length;
      if (size > o.maxBytes) { overflow = true; killGroup(); } else chunks.push(d);
    });
    child.on('error', () => finish(null, true));
    child.on('close', (code, signal) => finish(code, false, signal));
  });
}

/** XAIBO-PROD-791 (V1D-T04b): every descriptor above keep closed. Constant: the file and its args are positional parameters only;
 *  names that are not plain numbers are skipped. Review H1, measured: under Electron on Linux a child inherits main's descriptors
 *  (13, 19, 20 in test:electron; 10, 15, 16 in XAIBO-PROD-792), and libuv closes none beyond stdio. Run by bash -p: dash redirects
 *  only descriptors 0-9, and -p ignores BASH_ENV, ENV, SHELLOPTS and inherited functions (bash is Essential on Debian/Ubuntu;
 *  no root-owned bash = a failed start). Review L3: no fd listing or a failed close = no start. */
const closeAbove = (keep: number) => '[ -e /dev/fd/0 ] || exit 126; for f in /dev/fd/*; do n=${f##*/}; case $n in ""|*[!0-9]*) continue ;; esac; [ "$n" -gt ' + keep + ' ] || continue; eval "exec $n>&-" || exit 126; done; ';
/** As LIVENESS: the shell's own variables never reach the program; '--' ends env's options (a file with '=' is refused before). */
const CLOSE_FDS = closeAbove(2) + 'exec /usr/bin/env -u PWD -u SHLVL -u OLDPWD -u _ -- "$@"';

/** XAIBO-PROD-792 (V1D-T04c; L01-F2, design review R1): the argv every child of this module (and the PTY host) is started with. On
 *  Linux the program runs behind CLOSE_FDS; null (no start) for a file containing '=' or when /bin/bash is not root-only. Elsewhere
 *  unchanged (measured: on macOS the packaged app's children see only 0-2). */
export function childArgv(file: string, args: readonly string[], platform: NodeJS.Platform = process.platform): [string, string[]] | null {
  if (platform !== 'linux') return [file, [...args]];
  if (file.includes('=') || !toolsRootOnly()) return null;
  return ['/bin/bash', ['-p', '-c', CLOSE_FDS, 'bash', file, ...args]];
}
/** XAIBO-PROD-792 (implementation review L1/L2): the programs both wrappers run; each must be root-only, by its real path (on
 *  merged-/usr systems /bin is a root-owned symlink to usr/bin, which rootOnly, by lstat, refuses as a component). */
export const WRAPPER_TOOLS = ['/bin/bash', '/usr/bin/env'] as const;
export const toolsRootOnly = (paths: readonly string[] = WRAPPER_TOOLS) => paths.every((p) => { try { return rootOnly(realpathSync(p)); } catch { return false; } });
/** XAIBO-PROD-792: the liveness wrapper; on Linux every descriptor above the watcher's fd 3 is closed first (null: no start, as childArgv). */
export function livenessArgv(file: string, args: readonly string[], platform: NodeJS.Platform = process.platform): [string, string[]] | null {
  if (platform !== 'linux') return ['/bin/sh', ['-c', LIVENESS, 'sh', file, ...args]];
  return toolsRootOnly() ? ['/bin/bash', ['-p', '-c', closeAbove(3) + LIVENESS, 'bash', file, ...args]] : null;
}
/** XAIBO-PROD-791 (V1D-T04b, review L5): starts a program meant to outlive this call and Xaibo (a terminal window): an absolute file,
 *  fixed argv, no stdio and no descriptor beyond it (CLOSE_FDS, the one constant shell), an explicit env (required: never this
 *  process's), its own session (detached), so neither our timeouts nor a group kill reach it. false on a spawn error, a non-zero exit or a signal before settleMs; true on exit 0 (a
 *  client/server terminal hands off and exits) or when still running at settleMs (a foreground terminal). Never kills the child;
 *  libuv still reaps it after unref. ponytail: a program that fails after settleMs reads as started (callers say so). */
export function detach(file: string, args: readonly string[], o: { env: NodeJS.ProcessEnv; settleMs: number }): Promise<boolean> {
  return new Promise((resolve) => {
    const argv = childArgv(file, args, 'linux'); // always the wrapper: a program that outlives Xaibo holds nothing of it
    if (!path.isAbsolute(file) || !o.env || !argv) return resolve(false);
    let child: ChildProcess;
    try { child = spawn(argv[0], argv[1], { shell: false, detached: true, stdio: 'ignore', env: o.env }); } catch { return resolve(false); }
    const onError = () => done(false), onExit = (code: number | null, signal: NodeJS.Signals | null) => done(code === 0 && signal === null);
    const done = (ok: boolean) => { clearTimeout(timer); child.off('error', onError).off('exit', onExit); child.on('error', () => { /* settled */ }); child.unref(); resolve(ok); };
    const timer = setTimeout(() => done(true), o.settleMs);
    child.once('error', onError);
    child.once('exit', onExit);
  });
}
