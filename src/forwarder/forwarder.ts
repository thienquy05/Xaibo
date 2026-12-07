// Hook forwarder (P3-T03, S3 runtime B; EC-11, EC-12, EC-63, EC-64; M7). Run by the shim as
// `xaibo-forwarder hook <agent> <profile_key>` with XAIBO_DATA_DIR set; the hook payload arrives on stdin. Contract: never
// writes stdout or stderr, always exits 0, within its own deadline. One self-contained file with builtins only, because
// a SEA runs a single script: it keeps its own minimal copy of protocol v1 framing (src/shared/hook-protocol.ts), and
// the end-to-end test against the real socket server guards drift. Trust (security review 379): the token is sent only
// through a run/ dir and socket of our own uid with private modes; spool records are written only into a private spool/
// of our own, as one newline-framed append each; the token is never spooled.
// Report mode (P3-T13c, PRD §5.10; security review 888) is the xaibo-report helper: `xaibo-forwarder report <registration>
// <token-file>` with one report v1 event on stdin (<= 256 KiB). The token comes from a private 0600 file of our own and is
// checked against the registration's stored hash before anything leaves; a missing delivery_id is assigned once, a given
// one kept; the frame is sent with the registration hello, and on a transient failure the exact frame (never the token)
// is spooled for the service's replay. A permanent failure exits 2 with one code-only stderr line and leaves nothing;
// stdout stays empty; the whole run is bounded (2 s). Same-uid spool forgery is the hook spool's trust domain (accepted).
// Notify mode (XAIBO-PROD-737, V1B-T06b) is the Codex notify wrapper behind the xaibo-notify shim; see notifyMain below.
import { spawn } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { accessSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, statSync, unlinkSync, writeSync, type Stats } from 'node:fs';
import net from 'node:net';
import { constants as osConstants } from 'node:os';
import path from 'node:path';
import sea from 'node:sea';
import { Writable } from 'node:stream';
import { isDeepStrictEqual } from 'node:util';

const t0 = performance.now();
// Notify mode installs none of the hook/report deadline, crash handlers or output suppression below (setup record "Notify runtime").
const NOTIFY = process.argv[2] === 'notify';
const REPORT = process.argv[2] === 'report';
// S3: 100 ms total minus the SEA's startup p95. ponytail: a timer cannot fire during a blocking syscall, so a stalled
// disk can still overrun; a kill watchdog in the shim would cost a process spawn per hook (not adopted, review 379 #10).
const DEADLINE_MS = REPORT ? 2_000 : 60;
const STDIN_CAP = 256 * 1024; // also the report frame cap (MAX_REPORT_FRAME)
const STDIN_MS = REPORT ? 1_000 : 25;
const SPOOL_RESERVE_MS = 10;
const SPOOL_CAP = 50 * (1 << 20);
const OVERFLOW_CAP = 1 << 20;
const OVERFLOW_LINE_MAX = 128;
const MAX_SPOOL_ENTRIES = 1000;
const MAX_TOKEN = 256;
const MAX_ACK = 4096; // an ack is a small JSON object
const AGENT = /^[a-z0-9][a-z0-9-]{0,31}$/;
const PROFILE = /^[A-Za-z0-9._-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REGISTRATIONS_MAX = 1 << 20;
// Rejections retrying cannot fix: the helper exits 2 and spools nothing. Everything else is transient and spooled.
const PERMANENT = new Set(['auth', 'malformed', 'unsupported-version', 'oversize', 'hello']);

let finished = false;
let unsettled: (() => void) | null = null; // spools the delivery if the deadline hits before an ack or spool
let onDeadline: (() => void) | null = null; // hook mode: arms `unsettled` from the stdin read so far (truncated)
let exitCode = 0;
const finish = () => {
  if (finished) return;
  finished = true;
  // stdin not ended yet: a missed hook still leaves a spooled envelope (EC-46); a throw here must not stop the exit
  if (!unsettled) try { onDeadline?.(); } catch { /* exit anyway */ }
  if (unsettled) { const s = unsettled; unsettled = null; s(); }
  process.exit(exitCode);
};
/** Report mode: one fixed code on stderr, exit 2, nothing spooled. */
const fail = (code: string) => {
  if (finished) return;
  unsettled = null;
  exitCode = 2;
  try { writeSync(2, `xaibo-report: ${code}\n`); } catch { /* stderr closed */ }
  finish();
};
// Every timer runs `fn` two loop turns late: after a stall a timer can be due before poll reads stdin already in the pipe
// (EC-46), and libuv ends a pipe read on a short read, so the data comes in one poll and its EOF in the next. ponytail:
// a payload larger than the pipe buffer can need more turns; under a stall the hook then spools it truncated via
// onDeadline (evidence, not lost) and a report fails 'stdin' (exit 2, never silent).
const late = (fn: () => void) => () => setImmediate(() => setImmediate(fn));
// Report mode: an error before the event is ready to spool is reported (exit 2), never a silent 0 (review M1).
const crash = () => (REPORT && !unsettled ? fail('internal') : finish());
if (!NOTIFY) {
  // Report mode: a deadline before the event is armed is reported (exit 2), never a silent 0 with nothing sent (G3i-1).
  setTimeout(late(() => (REPORT && !unsettled ? fail('stdin') : finish())), DEADLINE_MS);
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
  // hook output reaches the model; a report producer gets only the one code line written by fail()
  for (const s of REPORT ? [process.stdout] : [process.stdout, process.stderr]) s.write = (() => true) as typeof s.write;
}

interface Envelope {
  v: 1; delivery_id: string; agent: string; profile_key: string; event: string; session_id: string | null;
  cwd: string | null; received_ts: number; payload: Record<string, unknown> | null; truncated?: true; malformed?: true;
}

const dataDir = process.env['XAIBO_DATA_DIR'] ?? '';
const uid = process.getuid?.();
const own = (st: Stats) => uid === undefined || st.uid === uid;
const str = (x: unknown, max: number) => (typeof x === 'string' && x.length > 0 && x.length <= max ? x : null);
const elapsed = () => performance.now() - t0;

function lstat(p: string): Stats | null {
  try { return lstatSync(p); } catch { return null; }
}
const privateDir = (p: string) => { const st = lstat(p); return !!st && st.isDirectory() && own(st) && (st.mode & 0o077) === 0; };

function frame(msg: object): Buffer {
  const body = Buffer.from(JSON.stringify(msg));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

function readToken(file: string): string | null {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || !own(st) || (st.mode & 0o077) !== 0 || st.size > MAX_TOKEN) return null;
    const buf = Buffer.alloc(MAX_TOKEN);
    const n = readSync(fd, buf, 0, MAX_TOKEN, 0);
    return str(buf.subarray(0, n).toString('utf8').replace(/\r?\n$/, ''), MAX_TOKEN); // a producer's `echo token > file`
  } finally {
    closeSync(fd);
  }
}

/** A private spool dir of our own, created if missing; anything else (symlink, foreign owner, file) is refused. */
function spoolDir(): string | null {
  const dir = path.join(dataDir, 'spool');
  try { mkdirSync(dir, { mode: 0o700 }); } catch { /* exists, or the data dir is gone: checked below */ }
  const st = lstat(dir);
  if (!st || !st.isDirectory() || !own(st)) return null;
  if (st.mode & 0o077) chmodSync(dir, 0o700);
  return dir;
}

/** Appends one buffer to a regular, single-link file of our own; true once fully written. */
function append(file: string, data: Buffer): boolean {
  const fd = openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const st = fstatSync(fd);
    // a short write leaves a torn line; replay skips it. nlink 0: a replay already took and removed it (handled below)
    if (!(st.isFile() && own(st) && st.nlink <= 1 && writeSync(fd, data) === data.length)) return false;
    // XAIBO-PROD-745/746 (GB-5, GB-6): a replay takes a file by renaming it before it reads it, so a write that lands before the
    // take is read, and one after it may never be. When the plain name no longer holds the inode we wrote to (taken, removed or
    // replaced), the record is published on its own; a record read twice is deduped by its delivery id.
    const now = lstat(file);
    return (!!now && now.ino === st.ino && now.dev === st.dev) || publish(file, data);
  } finally {
    closeSync(fd);
  }
}

/** XAIBO-PROD-747 (GB-7): the record in a staging file of its own (a name replay ignores), then renamed to the taken form replay
 *  reads directly (<date>.replay-<uuid>.jsonl, overflow.taken-<uuid>.log). Nothing writes it after the rename, so no take can
 *  race it. ponytail: a forwarder killed between create and rename leaves a .stage file nothing reads or counts. */
function publish(file: string, data: Buffer): boolean {
  const dir = path.dirname(file), day = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(path.basename(file));
  const stage = path.join(dir, `.stage-${randomUUID()}`);
  const fd = openSync(stage, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let ok = false;
  try { ok = writeSync(fd, data) === data.length; } finally { closeSync(fd); }
  if (!ok) { unlinkSync(stage); return false; }
  renameSync(stage, path.join(dir, day ? `${day[1]}.replay-${randomUUID()}.jsonl` : `overflow.taken-${randomUUID()}.log`));
  return true;
}

/** Spools one record; `gap` names it in the overflow line (agent, session, event only). True only once it is appended. */
function spool(e: object, gap: Gap): boolean {
  unsettled = null;
  try {
    const dir = spoolDir();
    if (!dir) return false; // never write through an untrusted spool
    const names = readdirSync(dir);
    let used = names.length > MAX_SPOOL_ENTRIES ? Infinity : 0;
    for (const n of names) {
      if (used === Infinity || !n.endsWith('.jsonl')) continue;
      const st = lstat(path.join(dir, n));
      if (st?.isFile()) used += st.size;
    }
    // Leading and trailing newlines isolate a torn record from its neighbours. Each file is per day (D-P3-04), so the
    // exact cap above costs O(days). ponytail: concurrent forwarders can overshoot the cap by N x 256 KiB.
    const record = Buffer.from(`\n${JSON.stringify(e)}\n`);
    if (used + record.length > SPOOL_CAP) { overflow(dir, gap); return false; }
    return append(path.join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`), record);
  } catch { return false; } // the hook must never fail; the gap shows in coverage
}

/** EC-12: a short line naming the gap (never cwd or content); a line that would cross the cap only sets a flag. */
interface Gap { agent: string; session_id: string | null; event: string }
function overflow(dir: string, e: Gap) {
  // Bounded in serialized UTF-8 bytes, newline included; the last fallback fits (agent <= 32 ASCII, fixed event).
  const line = (session: string | null, event: string) => Buffer.from(`${JSON.stringify({ ts: Date.now(), agent: e.agent, session_id: session, event })}\n`);
  let rec = line(e.session_id, e.event);
  if (rec.length > OVERFLOW_LINE_MAX) rec = line(null, e.event);
  if (rec.length > OVERFLOW_LINE_MAX) rec = line(null, 'unknown');
  const log = path.join(dir, 'overflow.log');
  if ((lstat(log)?.size ?? 0) + rec.length > OVERFLOW_CAP) {
    try { closeSync(openSync(path.join(dir, 'overflow.saturated'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)); } catch { /* already flagged */ }
    return;
  }
  append(log, rec);
}

function parseAck(body: Buffer): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(body.toString('utf8'));
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null; // treated as no ack
  }
}

/** Our own socket under a private run/ dir, else null (never connect through anything else). */
function socketPath(): string | null {
  const run = path.join(dataDir, 'run');
  const sock = path.join(run, 'xaibo.sock');
  const st = privateDir(run) ? lstat(sock) : null;
  return st?.isSocket() && own(st) ? sock : null;
}

/** Sends hello + msg and hands the first ack (or null: error, timeout, no budget) to `done`, exactly once. */
function exchange(sock: string, hello: object, msg: object, done: (ack: Record<string, unknown> | null) => void, budget = DEADLINE_MS - elapsed() - SPOOL_RESERVE_MS) {
  if (budget <= 0) { done(null); return; }
  const c = net.connect(sock);
  let settled = false;
  const end = (ack: Record<string, unknown> | null) => { if (settled) return; settled = true; clearTimeout(timer); c.destroy(); done(ack); };
  const timer = setTimeout(() => end(null), budget);
  let buf = Buffer.alloc(0);
  c.on('error', () => end(null));
  c.on('close', () => end(null));
  c.on('connect', () => { c.write(Buffer.concat([frame(hello), frame(msg)])); });
  c.on('data', (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    if (buf.length < 4) return;
    const n = buf.readUInt32BE(0);
    if (n === 0 || n > MAX_ACK) { end(null); return; } // SEC2: bounded framing, never buffer a hostile length (G3b-1)
    if (buf.length < 4 + n) return;
    end(parseAck(buf.subarray(4, 4 + n)));
  });
}

function send(e: Envelope) {
  const sock = socketPath();
  const token = sock ? readToken(path.join(dataDir, 'run', 'token')) : null;
  if (!sock || !token) { spool(e, e); finish(); return; }
  exchange(sock, { v: 1, token }, e, (ack) => {
    if (ack?.['delivery_id'] !== e.delivery_id || ack?.['status'] !== 'accepted') spool(e, e);
    unsettled = null;
    finish();
  });
}

function envelope(agent: string, profile: string, id: string, bytes: Buffer, total: number, ended: boolean): Envelope {
  const truncated = total > STDIN_CAP || !ended;
  let payload: Record<string, unknown> | null = null;
  let malformed = false;
  if (!truncated) {
    try {
      const v: unknown = JSON.parse(bytes.toString('utf8'));
      if (v && typeof v === 'object' && !Array.isArray(v)) payload = v as Record<string, unknown>;
      else malformed = true;
    } catch { malformed = true; }
  }
  const p = payload ?? {};
  return {
    v: 1, delivery_id: id, agent, profile_key: profile,
    event: str(p['hook_event_name'] ?? p['hookEventName'], 128) ?? 'unknown', // Claude/Codex snake_case, agy camelCase
    session_id: str(p['session_id'] ?? p['conversationId'], 256), cwd: str(p['cwd'], 4096),
    received_ts: Date.now(), payload, ...(truncated ? { truncated: true } : {}), ...(malformed ? { malformed: true } : {}),
  };
}

/** The registration's agent and token hash from <dataDir>/registrations.json (our own regular file), else null. */
function registration(id: string): { agent: string; hash: Buffer } | null {
  let fd: number;
  try { fd = openSync(path.join(dataDir, 'registrations.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || !own(st) || st.size > REGISTRATIONS_MAX) return null;
    const buf = Buffer.alloc(st.size);
    for (let n = 0; n < buf.length;) { const got = readSync(fd, buf, n, buf.length - n, null); if (!got) break; n += got; }
    const list: unknown = JSON.parse(buf.toString('utf8'));
    const r = Array.isArray(list) ? (list as Record<string, unknown>[]).find((x) => x && typeof x === 'object' && x['id'] === id) : undefined;
    const hash = r?.['token_sha256'];
    return r && typeof r['agent'] === 'string' && AGENT.test(r['agent']) && typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash)
      ? { agent: r['agent'], hash: Buffer.from(hash, 'hex') } : null;
  } catch { return null; } finally { closeSync(fd); }
}

/** Report mode: validate, then send or spool one report v1 event (see the header). */
function report(regArg: string, tokenFile: string, input: Buffer) {
  const token = readToken(tokenFile);
  if (!token) { fail('token'); return; }
  const reg = registration(regArg);
  const got = createHash('sha256').update(token).digest();
  if (!timingSafeEqual(got, reg?.hash ?? Buffer.alloc(32)) || !reg) { fail('auth'); return; }
  let ev: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(input.toString('utf8'));
    if (!v || typeof v !== 'object' || Array.isArray(v)) { fail('malformed'); return; }
    ev = v as Record<string, unknown>;
  } catch { fail('malformed'); return; }
  if (!Object.hasOwn(ev, 'delivery_id')) ev = { ...ev, delivery_id: randomUUID() }; // once, before the first send or spool
  const id = ev['delivery_id'];
  if (typeof id !== 'string' || !id.length || id.length > 128 || !id.isWellFormed()) { fail('invalid-delivery_id'); return; }
  if (Buffer.byteLength(JSON.stringify(ev)) > STDIN_CAP) { fail('oversize'); return; }
  const record = { v: 1, kind: 'report', registration: regArg, received_ts: Date.now(), frame: ev };
  const gap = { agent: reg.agent, session_id: str(ev['session_id'], 256), event: str(ev['event'], 128) ?? 'unknown' };
  // a spool that cannot take it is reported, never a false "spooled" (review M2)
  unsettled = () => { if (!spool(record, gap)) { exitCode = 2; try { writeSync(2, 'xaibo-report: spool\n'); } catch { /* stderr closed */ } } };
  const sock = socketPath();
  if (!sock) { finish(); return; } // spooled by finish
  exchange(sock, { v: 1, registration: regArg, token }, ev, (ack) => {
    const code = typeof ack?.['code'] === 'string' ? ack['code'] : '';
    // a null id is only a connection-level rejection; an acceptance names our delivery (review L3)
    if (ack?.['delivery_id'] === id && ack['status'] === 'accepted') { unsettled = null; finish(); return; }
    const ours = ack?.['delivery_id'] === id || ack?.['delivery_id'] === null;
    if (ours && ack?.['status'] === 'rejected' && (PERMANENT.has(code) || code.startsWith('invalid-'))) { fail(/^[a-z0-9_-]{1,64}$/.test(code) ? code : 'rejected'); return; }
    finish(); // transient: spooled by finish
  });
}

function main() {
  const [mode, agentArg = '', profileArg = ''] = process.argv.slice(2);
  if (mode === 'report') {
    if (!path.isAbsolute(dataDir) || !UUID.test(agentArg) || !profileArg || process.argv.length !== 5) { fail('usage'); return; }
    const parts: Buffer[] = [];
    let size = 0;
    let read = false; // set at end: a deferred stdin timeout then never cuts a send in flight
    const timer = setTimeout(late(() => { if (!read) fail('stdin'); }), STDIN_MS); // pending data and end run first
    process.stdin.on('data', (b: Buffer) => {
      size += b.length;
      if (size > STDIN_CAP) { clearTimeout(timer); process.stdin.destroy(); fail('oversize'); return; }
      parts.push(b);
    });
    process.stdin.on('end', () => { read = true; clearTimeout(timer); if (!finished) report(agentArg, profileArg, Buffer.concat(parts, size)); });
    process.stdin.on('error', () => { clearTimeout(timer); fail('stdin'); });
    return;
  }
  if (!path.isAbsolute(dataDir) || mode !== 'hook') { finish(); return; }
  const agent = AGENT.test(agentArg) ? agentArg : 'unknown';
  const profile = PROFILE.test(profileArg) ? profileArg : 'unknown';
  const id = randomUUID(); // before the first send or spool, so a replay dedups against the same id
  const chunks: Buffer[] = [];
  let kept = 0;
  let total = 0;
  let done = false;
  const complete = (ended: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(readTimer);
    process.stdin.destroy();
    const e = envelope(agent, profile, id, Buffer.concat(chunks, kept), total, ended);
    unsettled = () => spool(e, e);
    if (!finished) send(e); // from finish: spool only, never a send that could hold the exit
  };
  // late: a slow start can make this timer due before stdin's data and EOF are read; poll runs first (EC-46)
  const readTimer = setTimeout(late(() => complete(false)), STDIN_MS);
  process.stdin.on('data', (b: Buffer) => {
    total += b.length;
    if (kept < STDIN_CAP) { const part = b.subarray(0, STDIN_CAP - kept); chunks.push(part); kept += part.length; }
    if (total > STDIN_CAP) complete(false);
  });
  process.stdin.on('end', () => complete(true));
  process.stdin.on('error', () => complete(false));
  onDeadline = () => complete(false);
}

// --- notify mode ----------------------------------------------------------------------------------------------------
// XAIBO-PROD-737 (V1B-T06b; EC-29; plan v1-B setup record "Notify runtime"; design .handoff/v1b-t06-design.md r1 §3, §6, §7).
// `xaibo-forwarder notify <profile key> <trailing args>`, exec'd by the xaibo-notify shim (XAIBO_DATA_DIR from the shim's location)
// as the root notify of a Codex profile; Codex appends the notification JSON. Ported from the reviewed statusLine tee runtime
// (statusline-tee.ts): the data dir and integrations/ must be our own dirs and integrations/ private, and a SEA must sit in that data
// dir's bin; the original notifier is the `old` of the codex-notify manifest entry (applied or pending) whose owned /notify value is
// exactly our argv, else of the newest matching record in notify-retired.json (a removal while Codex still runs the wrapper), and
// never anything from the notification. It is spawned without a shell, argv order kept and every trailing argument appended once,
// stdio and environment inherited (minus XAIBO_DATA_DIR, O-T06-2), never killed or time-limited by Xaibo; SIGTERM/SIGINT/SIGHUP are
// forwarded and its exit code mirrored, or its signal re-raised, else 128 + n. Spawn failure exits 127 (not found) or 126. An original
// that resolves to the notify shim or this forwarder (path, symlink or PATH) is never run (T06a review L4). ponytail: a script that
// itself invokes the shim still recurses; that is the owner's own configuration, as with any self-calling notifier.
// Capture, in parallel and optional: the last argument as a JSON object (<= 256 KiB) with a string type gives one minimal envelope
// (agent codex, event notify; type, thread-id, turn-id, cwd only, never input-messages or last-assistant-message) sent once over the
// private socket within 50 ms, never spooled; every failure is silent. process.stdout/stderr are never created (tee review H1).
const NOTIFY_SEND_MS = 50;
const NOTIFY_MANIFEST_MAX = 4 << 20; // as the FR-32 engine's file cap
const NOTIFY_RETIRED_MAX = 1 << 20; // RETIRED_BYTES in transaction.ts
const FORWARD = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** As toml-notify's notify value check: 1..64 strings of 1..4096 characters. */
const isArgv = (v: unknown): v is string[] => Array.isArray(v) && v.length >= 1 && v.length <= 64
  && v.every((s) => typeof s === 'string' && s.length >= 1 && s.length <= 4096 && !s.includes('\0'));
const ownDir = (p: string, priv: boolean) => { const st = lstat(p); return !!st && st.isDirectory() && own(st) && (!priv || (st.mode & 0o077) === 0); };
/** The same file by device and inode: symlinks, case variants (case-insensitive APFS) and hard links alike (review M1, L3). */
const sameFile = (a: string, b: string) => { try { const x = statSync(a), y = statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return false; } };
/** A well-formed string (no lone surrogates, as the tee's str) of at most `max` characters; else null (review nit 6). */
const wstr = (x: unknown, max: number) => { const s = str(x, max); return s !== null && s.isWellFormed() ? s : null; };

/** A regular private file of our own, read without following links or blocking on a FIFO; else null (the tee's readPrivate). */
function readPrivate(file: string, max: number): Buffer | null {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || !own(st) || (st.mode & 0o077) !== 0 || st.size > max) return null;
    const buf = Buffer.alloc(st.size + 1);
    let n = 0;
    for (let r = 1; r > 0 && n < buf.length; n += r) r = readSync(fd, buf, n, buf.length - n, null);
    return n > st.size ? null : buf.subarray(0, n); // grew while read: not a whole file
  } catch { return null; } finally { closeSync(fd); }
}

function trustedDataDir(): boolean {
  if (!path.isAbsolute(dataDir) || !ownDir(dataDir, false) || !ownDir(path.join(dataDir, 'integrations'), true)) return false;
  try { return !sea.isSea() || realpathSync(path.dirname(process.execPath)) === realpathSync(path.join(dataDir, 'integrations', 'bin')); } catch { return false; }
}

function notifyOriginal(key: string): string[] | null {
  const argv = [path.join(dataDir, 'integrations', 'bin', 'xaibo-notify'), key]; // notifyArgv (integrations/notify.ts)
  // review M1: Xaibo wrote the argv with its logical data dir, the shim gives the physical one (a symlinked temp
  // dir or home): the same key and the same shim file is ours too
  const ours = (v: unknown) => isDeepStrictEqual(v, argv)
    || (Array.isArray(v) && v.length === 2 && v[1] === key && typeof v[0] === 'string' && path.isAbsolute(v[0]) && sameFile(v[0], argv[0]!));
  const read = (name: string, max: number): unknown => {
    const b = readPrivate(path.join(dataDir, 'integrations', name), max);
    try { return b && JSON.parse(b.toString('utf8')); } catch { return null; }
  };
  const m = read('manifest.json', NOTIFY_MANIFEST_MAX);
  for (const e of isObj(m) && m['v'] === 1 && Array.isArray(m['entries']) ? m['entries'] as unknown[] : []) {
    // pending too: apply records it before the rename (the tee's review M2)
    if (!isObj(e) || e['route'] !== 'codex-notify' || (e['state'] !== 'applied' && e['state'] !== 'pending') || !Array.isArray(e['owned'])) continue;
    const o = (e['owned'] as unknown[]).find((x) => isObj(x) && x['pointer'] === '/notify' && ours(x['value']));
    if (isObj(o)) return isArgv(o['old']) ? o['old'] : null; // no old: an absent notify was replaced
  }
  const retired = read('notify-retired.json', NOTIFY_RETIRED_MAX);
  const r = Array.isArray(retired) ? (retired as unknown[]).findLast((x) => isObj(x) && ours(x['argv'])) : undefined;
  return isObj(r) && isArgv(r['original']) ? r['original'] : null;
}

/** True when argv[0], found as execvp finds it (a name without a slash: the first executable file on PATH), is our shim or forwarder
 *  (same device and inode: a symlink, case variant or hard link too, review L3). */
function selfChained(file: string): boolean {
  const bin = path.join(dataDir, 'integrations', 'bin');
  const dirs = file.includes('/') ? [''] : (process.env['PATH'] ?? '/usr/bin:/bin').split(':');
  for (const d of dirs) {
    const p = file.includes('/') ? path.resolve(file) : path.resolve(d || '.', file);
    try { if (!statSync(p).isFile()) continue; accessSync(p, constants.X_OK); } catch { continue; }
    return sameFile(p, path.join(bin, 'xaibo-notify')) || sameFile(p, path.join(bin, 'xaibo-forwarder'));
  }
  return false;
}

function notifyCapture(key: string, arg: string | undefined): Promise<void> {
  if (arg === undefined || Buffer.byteLength(arg) > STDIN_CAP) return Promise.resolve();
  let n: unknown;
  try { n = JSON.parse(arg); } catch { return Promise.resolve(); }
  const type = isObj(n) ? wstr(n['type'], 128) : null;
  const sock = type ? socketPath() : null;
  const token = sock ? readToken(path.join(dataDir, 'run', 'token')) : null;
  if (!isObj(n) || !type || !sock || !token) return Promise.resolve();
  const session = wstr(n['thread-id'], 256), cwd = wstr(n['cwd'], 4096);
  const payload = { hook_event_name: 'notify', type, session_id: session, turn_id: wstr(n['turn-id'], 256), cwd };
  const e = { v: 1, delivery_id: randomUUID(), agent: 'codex', profile_key: key, event: 'notify', session_id: session, cwd, received_ts: Date.now(), payload };
  return new Promise((done) => { exchange(sock, { v: 1, token }, e, () => done(), NOTIFY_SEND_MS); });
}

function notifyMain() {
  // Before anything can touch them (tee review H1): fd 1 and 2 belong to the original.
  const sink = new Writable({ write: (_c, _e, cb) => cb() });
  for (const name of ['stdout', 'stderr']) Object.defineProperty(process, name, { configurable: true, get: () => sink });
  let child: ReturnType<typeof spawn> | null = null;
  process.on('uncaughtException', () => { if (!child) process.exit(0); }); // never printed; a running original is still mirrored
  process.on('unhandledRejection', () => {});
  for (const s of FORWARD) process.on(s, () => { if (child) child.kill(s); else process.exit(128 + osConstants.signals[s]); });

  const [key = '', ...rest] = process.argv.slice(3);
  const ok = PROFILE.test(key) && trustedDataDir();
  let captured = Promise.resolve();
  // review L2: a throwing read (EIO on run/token) must not reach uncaughtException before the original runs
  try { if (ok) captured = notifyCapture(key, rest.at(-1)); } catch { /* capture is optional */ }
  const original = ok ? notifyOriginal(key) : null;
  // the capture settles within its own 50 ms; the timer keeps the loop alive until the exit below
  const leave = (then: () => void) => { void Promise.race([captured, new Promise((r) => setTimeout(r, NOTIFY_SEND_MS))]).then(then); };
  if (!original || selfChained(original[0]!)) { leave(() => process.exit(0)); return; }

  const env = { ...process.env };
  delete env['XAIBO_DATA_DIR'];
  try {
    child = spawn(original[0]!, [...original.slice(1), ...rest], { stdio: 'inherit', env });
  } catch { leave(() => process.exit(126)); return; }
  // could not start (ENOENT: not found; anything else, as a shell's 126, cannot execute); a failed kill of a running one is no reason to leave
  child.on('error', (err: NodeJS.ErrnoException) => { if (child!.pid === undefined) leave(() => process.exit(err.code === 'ENOENT' ? 127 : 126)); });
  child.on('exit', (code, signal) => leave(() => {
    if (!signal) process.exit(code ?? 0);
    for (const s of FORWARD) process.removeAllListeners(s);
    // SIGUSR1 would start the inspector and Node ignores SIGPIPE: those take the 128 + n fallback directly
    if (signal !== 'SIGUSR1' && signal !== 'SIGPIPE') process.kill(process.pid, signal);
    setTimeout(() => process.exit(128 + osConstants.signals[signal]), 50);
  }));
}

if (NOTIFY) notifyMain(); else main();
