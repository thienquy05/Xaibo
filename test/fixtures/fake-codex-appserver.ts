// XAIBO V1A-T05 (EC-68, S-22; design .handoff/v1a-t05-design.md): a scripted fake `codex app-server` (Codex 0.160.0, stdio, one JSON
// object per line). Scenarios are synthetic JSON under synthetic/appserver/0.160.0/ (shapes from the pinned generate-ts output);
// base.json holds the initialize, thread/start and turn replies, each scenario the messages a trigger sends: a client request
// method (after its reply), a client notification ("initialized") or "reply:<id>" (the client answered a server request).
// Step directives: {$sleep: ms}, {$exit: code}, {$flood: bytes}, {$oversize: bytes}, {$stream: bytes} (no newline), {$child: true}. Placeholders ($THREAD,
// $TURN, $COMMAND, $REASON, $QUESTION, $CANARY) are filled by loadScenario; canaries are generated at test time, never committed.
// Two modes: in-process (fakeSpawn: a hold()-shaped transport for unit tests, no process) and a process (run as a script from a
// granted `codex` wrapper, writeFakeCodex): it reads scenario.json from its cwd and records, in that cwd, every received line
// (fake-appserver.log), its argv (fake-appserver.argv), its environment key names only (fake-appserver.env) and the pid of a
// background child it was told to leave (fake-appserver.child). It exits on stdin EOF, like the real server, without ending
// that child. Synthetic temp folders only; it never reads an agent store.
// D-A-15 Part C (XAIBO-PROD-707): thread/resume answers with the requested thread id and thread/fork with FORK (forkedFromId the
// source), both with the cwd the fake runs in; a scenario's resume/fork replaces that reply whole (mismatch cases). The process
// wrapper answers `--version` itself (writeFakeCodex's version; exactVersion runs it in /) and the process fake records its pid.
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

type Json = Record<string, unknown>;
export interface Scenario {
  ids: { thread: string; turn: string };
  initialize: Json; thread: Json; threadStart: Json; turn: Json;
  /** A JSON-RPC error the fake answers a client method with instead of its result. */
  errors?: Record<string, Json>;
  steps: Record<string, Json[]>;
  /** D-A-15 C: replaces the derived thread/resume or thread/fork result whole. */
  resume?: Json; fork?: Json;
  /** V1A-T08 (perf --only owned): the process fake appends `<Date.now()> <method>` to fake-appserver.sent before writing each message. */
  timestamps?: boolean;
}
/** D-A-15 C: the id the fake gives a forked thread. */
export const FORK = '00000000-0000-4000-8000-0000000f0e01';
export const FAKE_APPSERVER = fileURLToPath(import.meta.url);
const FX = new URL('./synthetic/appserver/0.160.0/', import.meta.url);
export const DEFAULTS: Record<string, string> = { COMMAND: 'ls -la', REASON: 'List the folder', QUESTION: 'Paste the token', CANARY: 'fixture-canary' };
/** Method names of the pinned schema (ServerNotification, ServerRequest, ClientRequest). */
export const METHODS = JSON.parse(readFileSync(new URL('methods.json', FX), 'utf8')) as { notifications: string[]; serverRequests: string[]; clientRequests: string[] };

/** base.json plus one scenario, placeholders filled (values JSON-escaped); `over` replaces top-level base keys (e.g. threadStart). */
export function loadScenario(name: string, subst: Record<string, string> = {}, over: Partial<Scenario> = {}): Scenario {
  const raw = (f: string) => readFileSync(new URL(f, FX), 'utf8');
  const ids = (JSON.parse(raw('base.json')) as Scenario).ids;
  const vals: Record<string, string> = { THREAD: ids.thread, TURN: ids.turn, ...DEFAULTS, ...subst };
  const fill = (t: string) => t.replace(/\$([A-Z]+)/g, (m, k: string) => (Object.hasOwn(vals, k) ? JSON.stringify(vals[k]).slice(1, -1) : m));
  const base = JSON.parse(fill(raw('base.json'))) as Scenario, s = JSON.parse(fill(raw(`${name}.json`))) as Partial<Scenario>;
  return { ...base, errors: s.errors ?? {}, steps: s.steps ?? {}, ...over, ids: { thread: vals.THREAD!, turn: vals.TURN! } };
}

export interface FakeIo { out(line: string): void; exit(code: number): void; child?(): void; sleep(ms: number): Promise<void>; /** bytes with no newline (process mode) */ raw?(s: string): void }
export interface FakeServer {
  /** One line from the client. */
  input(line: string): void;
  /** Sends any message now (unit tests script edge cases with it). */
  send(msg: Json): void;
  /** Every parsed client message, in order. */
  received: Json[];
}

/** cwd: the folder the fake runs in (resume and fork report it as the thread's cwd). */
export function fakeServer(s: Scenario, io: FakeIo, cwd: string | null = null): FakeServer {
  const received: Json[] = [];
  let chain = Promise.resolve(), stopped = false;
  const send = (m: Json) => { if (!stopped) io.out(JSON.stringify(m)); };
  const run = (trigger: string) => {
    const steps = s.steps[trigger] ?? [];
    chain = chain.then(async () => {
      for (const st of steps) {
        if (stopped) return;
        if (typeof st.$sleep === 'number') await io.sleep(st.$sleep);
        else if (typeof st.$exit === 'number') { stopped = true; io.exit(st.$exit); return; }
        else if (typeof st.$flood === 'number') {
          const line = JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: s.ids.thread, turnId: s.ids.turn, itemId: 'item-flood', delta: 'x'.repeat(4000) } });
          for (let n = 0; n < st.$flood; n += line.length + 1) io.out(line);
        } else if (typeof st.$oversize === 'number') {
          send({ id: 'big-1', method: 'item/commandExecution/requestApproval', params: { kind: 'command', threadId: s.ids.thread, turnId: s.ids.turn, itemId: 'item-big', startedAtMs: 1767225602000, environmentId: null, command: 'x'.repeat(st.$oversize) } });
        } else if (typeof st.$stream === 'number') { // review L-1: one line that never ends
          for (let n = 0; n < st.$stream; n += 65_536) io.raw?.('x'.repeat(65_536));
        } else if (st.$child === true) io.child?.();
        else send(st);
      }
    });
  };
  const at = cwd === null ? {} : { cwd };
  const result = (method: string, p: Json): unknown => {
    const source = typeof p.threadId === 'string' ? p.threadId : null;
    switch (method) {
      case 'initialize': return s.initialize;
      case 'thread/start': return { thread: s.thread, ...s.threadStart };
      case 'thread/resume': return s.resume ?? { thread: { ...s.thread, id: source, sessionId: source, ...at }, ...s.threadStart, ...at };
      case 'thread/fork': return s.fork ?? { thread: { ...s.thread, id: FORK, sessionId: FORK, forkedFromId: source, ...at }, ...s.threadStart, ...at };
      case 'turn/start': return { turn: s.turn };
      case 'turn/interrupt': return {};
      case 'thread/loaded/list': return { data: [s.ids.thread], nextCursor: null };
      default: return undefined;
    }
  };
  return {
    received,
    send,
    input(line) {
      let m: Json;
      try { m = JSON.parse(line) as Json; } catch { return; }
      if (typeof m !== 'object' || m === null) return;
      received.push(m);
      const method = typeof m.method === 'string' ? m.method : null;
      if (method !== null && m.id !== undefined) {
        const err = s.errors?.[method], r = result(method, typeof m.params === 'object' && m.params !== null ? m.params as Json : {});
        if (err) send({ id: m.id, error: err });
        else if (r === undefined) send({ id: m.id, error: { code: -32601, message: 'Method not found' } });
        else {
          send({ id: m.id, result: r });
          if (method === 'thread/start') send({ method: 'thread/started', params: { thread: s.thread } });
        }
        run(method);
      } else if (method !== null) run(method);
      else if (m.id !== undefined) run(`reply:${String(m.id)}`);
    },
  };
}

/** hold()'s HoldOptions and Held, as the fake transport sees them (Held.kill: review M1). */
export interface FakeHoldOptions { env: Record<string, string | undefined>; cwd?: string; maxLine?: number; onLine(line: string): void; onOverflow?(): void; onExit(code: number | null, signal: NodeJS.Signals | null): void }
export interface FakeHeld { pid?: number; write(s: string): boolean; end(): void; kill(signal: NodeJS.Signals): boolean }

/** In-process transport for unit tests: spawn() has hold()'s signature; nothing is executed. Each spawn is its own process with
 *  its own server (`s` may give a scenario per spawn index). `write` can make writes fail; `stuck` keeps a process alive
 *  through stdin EOF and signals (a process that never goes away; signals are still recorded). */
export function fakeSpawn(s: Scenario | ((i: number) => Scenario), o: { pid?: (i: number) => number; write?: () => boolean; stuck?: boolean } = {}) {
  const calls = { spawned: [] as { file: string; args: string[]; env: Record<string, string | undefined>; cwd: string | undefined; maxLine: number | undefined }[], ended: 0, killed: [] as NodeJS.Signals[] };
  const procs: { server: FakeServer; exit(code: number | null, signal: NodeJS.Signals | null): void; exited: boolean }[] = [];
  const spawnFn = (file: string, args: readonly string[], op: FakeHoldOptions): FakeHeld => {
    const i = calls.spawned.length;
    calls.spawned.push({ file, args: [...args], env: op.env, cwd: op.cwd, maxLine: op.maxLine });
    const max = op.maxLine ?? 64 * 1024;
    const p = {
      exited: false,
      exit(code: number | null, signal: NodeJS.Signals | null) { if (p.exited) return; p.exited = true; setImmediate(() => op.onExit(code, signal)); },
      server: null as unknown as FakeServer,
    };
    p.server = fakeServer(typeof s === 'function' ? s(i) : s, {
      out: (line) => setImmediate(() => { if (p.exited) return; if (line.length > max && op.onOverflow) op.onOverflow(); else op.onLine(line.slice(0, max)); }),
      exit: (code) => p.exit(code, null),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    }, op.cwd ?? null);
    procs.push(p);
    return {
      pid: o.pid ? o.pid(i) : 4242 + i,
      write(line) {
        if (p.exited || (o.write && !o.write())) return false;
        for (const l of line.split('\n')) if (l) setImmediate(() => p.server.input(l));
        return true;
      },
      end() { calls.ended++; if (!o.stuck) p.exit(0, null); }, // the real server exits on stdin EOF
      kill(signal) { calls.killed.push(signal); if (!o.stuck) p.exit(null, signal); return true; },
    };
  };
  return {
    spawn: spawnFn,
    calls,
    /** The server of spawn `i` (the latest by default). */
    server: (i = procs.length - 1) => procs[i]!.server,
    /** Process `i` (the latest by default) dies on its own. */
    crash: (code = 1, i = procs.length - 1) => procs[i]!.exit(code, null),
    exited: (i = procs.length - 1) => procs[i]!.exited,
  };
}

// The Node that runs the process fake: under test:electron process.execPath is Electron (as in fake-claude.ts).
const NODE = process.versions['electron'] ? (process.env['npm_node_execpath'] || process.env['NODE'] || process.execPath) : process.execPath;
const sh = (x: string) => `'${x.replaceAll("'", "'\\''")}'`;
/** Writes <binDir>/codex: a /bin/sh wrapper that runs this file as the app-server (a regular executable named codex); `--version`
 *  prints `codex-cli <version>` and exits (D-A-15 C-M1: what exactVersion reads from these bytes). */
export function writeFakeCodex(binDir: string, version = '0.160.0'): string {
  const exe = join(binDir, 'codex');
  writeFileSync(exe, `#!/bin/sh\nif [ "$1" = --version ]; then echo ${sh(`codex-cli ${version}`)}; exit 0; fi\nELECTRON_RUN_AS_NODE=1 exec ${sh(NODE)} ${sh(FAKE_APPSERVER)} "$@"\n`, { mode: 0o755 });
  return exe;
}

if (import.meta.main) {
  const dir = process.cwd(), rec = (f: string) => join(dir, f);
  writeFileSync(rec('fake-appserver.env'), JSON.stringify(Object.keys(process.env).sort()));
  writeFileSync(rec('fake-appserver.argv'), JSON.stringify(process.argv.slice(2)));
  writeFileSync(rec('fake-appserver.pid'), String(process.pid));
  const s = JSON.parse(readFileSync(rec('scenario.json'), 'utf8')) as Scenario;
  const server = fakeServer(s, {
    out: (line) => {
      if (s.timestamps) appendFileSync(rec('fake-appserver.sent'), `${Date.now()} ${/"method":"([^"]+)"/.exec(line)?.[1] ?? '-'}\n`); // V1A-T08: taken before the write (an upper bound on M1)
      process.stdout.write(`${line}\n`);
    },
    raw: (s) => { process.stdout.write(s); },
    exit: (code) => { process.stdout.write('', () => process.exit(code)); },
    child: () => { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); writeFileSync(rec('fake-appserver.child'), String(c.pid)); },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  }, dir);
  createInterface({ input: process.stdin })
    .on('line', (l) => { appendFileSync(rec('fake-appserver.log'), `${l}\n`); server.input(l); })
    .on('close', () => { process.stdout.write('', () => process.exit(0)); });
}
