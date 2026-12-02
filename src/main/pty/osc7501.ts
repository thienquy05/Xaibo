// XAIBO-PROD-704 (V1A-T11; S-40, FR-55, EC-112; design .handoff v1a-t11 with review fixes H2, M1, M3, L1-L6; D-A-10): terminal
// program status in main. PTY output is untrusted: only this module parses it, and only closed enums, two integers and main's clock
// leave it. Strict grammar (Program Status spec rev 0.4 framing; FR-55 wins where they differ): ESC ] 7501 ; key=value(:key=value)*
// ended by BEL or ESC \. Anything outside the grammar is dropped, never guessed. No write path: probes are never answered (S15).
// The session comes only from main's bind(), never from the sequence. No Electron import.
import type { ServiceCommand } from '../../shared/ipc.ts';

export type TermState = 'idle' | 'working' | 'done' | 'blocked' | 'error' | 'unknown';
export type TermKind = 'permission' | 'question' | 'auth';
export type DropWhy = 'oversize' | 'malformed' | 'aborted' | 'child';
export type ScanEvent = { t: 'report'; state: TermState; kind: TermKind | null } | { t: 'reset' } | { t: 'probe' } | { t: 'drop'; why: DropWhy };

const ESC = '\x1b', BEL = '\x07', CAN = '\x18', SUB = '\x1a';
const MAX_SEQ = 4096; // characters from ESC ] through the terminator (non-ASCII in a body is malformed, so characters = bytes)
const HEAD = 7; // ESC ] 7501 ;
const MAX_PAIRS = 16;
const STATES: readonly string[] = ['idle', 'working', 'done', 'blocked', 'error'];
const KINDS: readonly string[] = ['permission', 'question', 'auth'];
const PAIR = /^([a-z]{1,16})=([A-Za-z0-9_.,+/=-]*)$/;

function parseBody(body: string): ScanEvent {
  if (body === '?' || body.startsWith('?:')) return { t: 'probe' };
  const pairs = body.split(':');
  if (!body || pairs.length > MAX_PAIRS) return { t: 'drop', why: 'malformed' };
  const kv = new Map<string, string>();
  for (const p of pairs) { const m = PAIR.exec(p); if (m) kv.set(m[1]!, m[2]!); } // a malformed pair is skipped; the last repeat wins
  if (kv.has('id')) return { t: 'drop', why: 'child' }; // root record only (a child clear never resets)
  const s = kv.get('state');
  if (s === 'clear') return { t: 'reset' };
  const state = (s !== undefined && STATES.includes(s) ? s : 'unknown') as TermState;
  const k = kv.get('kind');
  return { t: 'report', state, kind: state === 'blocked' && k !== undefined && KINDS.includes(k) ? k as TermKind : null };
}

/** The incremental scanner: pure, never throws, state kept across push() calls, so any split of a stream gives the whole-stream result.
 *  DCS/SOS/PM/APC payloads are skipped; an ESC inside any string ends it and is read again as a new escape, as xterm.js does
 *  (code review M-1: an unterminated payload never hides a later reset or report). */
export function createScanner() {
  // g ground, e after ESC, n OSC number, b 7501 body, o another OSC, x DCS/SOS/PM/APC; esc: an ESC seen inside n/b/o/x
  let st: 'g' | 'e' | 'n' | 'b' | 'o' | 'x' = 'g';
  let esc = false, num = '', body = '', bad = false, over = false;
  return {
    push(chunk: string): ScanEvent[] {
      const out: ScanEvent[] = [];
      const end7501 = (termLen: number) => {
        if (over || HEAD + body.length + termLen > MAX_SEQ) out.push({ t: 'drop', why: 'oversize' });
        else out.push(bad ? { t: 'drop', why: 'malformed' } : parseBody(body));
        st = 'g'; body = ''; bad = false; over = false;
      };
      for (let i = 0; i < chunk.length; i++) {
        if (st === 'g') { const j = chunk.indexOf(ESC, i); if (j < 0) break; i = j; st = 'e'; continue; }
        const c = chunk[i]!;
        if (c === CAN || c === SUB) { if (st === 'b') out.push({ t: 'drop', why: over ? 'oversize' : 'aborted' }); st = 'g'; esc = false; body = ''; bad = false; over = false; continue; }
        if (st === 'e') {
          if (c === ']') { st = 'n'; num = ''; }
          else if (c === 'P' || c === 'X' || c === '^' || c === '_') st = 'x';
          else if (c === 'c') { out.push({ t: 'reset' }); st = 'g'; }
          else if (c !== ESC) st = 'g';
          continue;
        }
        if (esc) {
          esc = false;
          if (c === '\\') { if (st === 'b') end7501(2); else if (st === 'n' && num === '7501') { out.push({ t: 'drop', why: 'malformed' }); st = 'g'; } else st = 'g'; continue; }
          if (st === 'b') { out.push({ t: 'drop', why: over ? 'oversize' : 'aborted' }); body = ''; bad = false; over = false; }
          st = 'e'; i--; continue; // the ESC starts a new escape (as in xterm.js, also inside DCS/APC): read this character again after it
        }
        if (c === ESC) { esc = true; continue; }
        if (st === 'x') continue;
        if (c === BEL) {
          if (st === 'b') end7501(1); else if (st === 'n' && num === '7501') { out.push({ t: 'drop', why: 'malformed' }); st = 'g'; } else st = 'g';
          continue;
        }
        if (st === 'o') continue;
        if (st === 'n') {
          if (c === ';') { st = num === '7501' ? 'b' : 'o'; body = ''; }
          else if (c >= '0' && c <= '9' && num.length < 5) num += c;
          else st = 'o';
          continue;
        }
        // st === 'b': bounded, never buffered past the limit
        if (over) continue;
        if (HEAD + body.length + 1 + 1 > MAX_SEQ) { over = true; body = ''; continue; }
        const code = c.charCodeAt(0);
        if (code < 0x20 || code > 0x7e) bad = true;
        body += c;
      }
      return out;
    },
  };
}

export const MAX_FAULTS = 3;
const GAP_MS = 250;
type Key = { agent: string; profile: string; sid: string };
type Last = { state: TermState; kind: TermKind | null; at: number };
interface Rec { scan: { push(chunk: string): ScanEvent[] }; faults: number; seq: number; last: Last | null; bound: (Key & { gen: number }) | null; sent: Last | null; sentAt: number; timer: ReturnType<typeof setTimeout> | null }
export type TermStatusCommand = Extract<ServiceCommand, { type: 'terminalStatus' }>;

/** Per-handle terminal status (main only; no IPC route reaches bind/unbind). Sends only for a bound handle: latest wins, at most one
 *  message per handle per 250 ms; a clear (exit, RIS, state=clear, unbind, scanner fault) goes at once and cancels anything pending. */
export function createTermStatus(d: { send(m: TermStatusCommand): void; now(): number; scanner?: () => { push(chunk: string): ScanEvent[] } }) {
  const make = d.scanner ?? createScanner;
  const recs = new Map<string, Rec>();
  let gens = 0;
  const counters = { osc7501Reports: 0, osc7501Dropped: { oversize: 0, malformed: 0, aborted: 0, child: 0 } };
  const send = (r: Rec, x: Last | null) => {
    r.sentAt = d.now();
    d.send({ v: 1, type: 'terminalStatus', agent: r.bound!.agent, profile: r.bound!.profile, sid: r.bound!.sid, gen: r.bound!.gen, seq: ++r.seq,
      state: x?.state ?? null, kind: x?.kind ?? null, at: x?.at ?? r.sentAt });
  };
  const flush = (r: Rec) => {
    r.timer = null;
    if (!r.bound || !r.last || (r.sent?.state === r.last.state && r.sent.kind === r.last.kind)) return;
    r.sent = r.last;
    send(r, r.last);
  };
  const schedule = (r: Rec) => {
    if (r.timer || !r.bound) return;
    const wait = r.sentAt + GAP_MS - d.now();
    if (wait <= 0) flush(r); else r.timer = setTimeout(() => flush(r), wait);
  };
  /** Withdraw what the bound key was sent (at once, cancelling anything pending); last is kept. */
  const release = (r: Rec) => {
    if (r.timer) clearTimeout(r.timer);
    r.timer = null;
    if (r.bound && r.sent) { r.sent = null; send(r, null); }
  };
  const clear = (r: Rec) => { release(r); r.last = null; };
  const rebind = (r: Rec, key: Key) => {
    release(r); // the old key is cleared first (review M3)
    r.bound = { agent: key.agent, profile: key.profile, sid: key.sid, gen: ++gens };
    schedule(r);
  };
  return {
    /** The host calls this at spawn: only an opened handle is ever scanned or bound (review M1). */
    open(handle: string) { recs.set(handle, { scan: make(), faults: 0, seq: 0, last: null, bound: null, sent: null, sentAt: -Infinity, timer: null }); },
    /** Original PTY output only (never a replay); null = the program exited: clear at once and forget the handle. */
    ingress(handle: string, chunk: string | null) {
      const r = recs.get(handle);
      if (!r) return;
      if (chunk === null) { clear(r); recs.delete(handle); return; }
      if (r.faults >= MAX_FAULTS) return;
      let evs: ScanEvent[];
      try { evs = r.scan.push(chunk); } catch { r.faults++; r.scan = make(); clear(r); return; } // review L1: bounded recovery
      let changed = false;
      for (const e of evs) {
        if (e.t === 'drop') counters.osc7501Dropped[e.why]++;
        else if (e.t === 'reset') { changed = false; clear(r); }
        else if (e.t === 'report') {
          counters.osc7501Reports++;
          if (r.last?.state !== e.state || r.last.kind !== e.kind) { r.last = { state: e.state, kind: e.kind, at: d.now() }; changed = true; }
        }
      }
      if (changed) schedule(r);
    },
    /** Main binds a PTY to the session it runs (reliable binding only); refused for an unknown or exited handle (review M3). */
    bind(handle: string, key: Key): boolean {
      const r = recs.get(handle);
      if (!r) return false;
      rebind(r, key);
      return true;
    },
    unbind(handle: string) { const r = recs.get(handle); if (r) { release(r); r.bound = null; } },
    /** Review L4: the service restarted: every bound handle `keep` accepts re-sends its latest under a new generation; the others
     *  (control lost, code review L-1) are cleared and unbound. */
    resend(keep: (handle: string) => boolean = () => true) {
      for (const [h, r] of recs) {
        if (!r.bound) continue;
        if (keep(h)) { r.sent = null; rebind(r, r.bound); } else { release(r); r.bound = null; }
      }
    },
    counters: () => ({ osc7501Reports: counters.osc7501Reports, osc7501Dropped: { ...counters.osc7501Dropped } }),
  };
}

type Waiting = { handle: string; key: Key };
/** Code review M-2: an embedded launch's PTY binds its terminal status only once the bridge made it Controlled here, whichever comes
 *  first (registration or the service binding). ponytail: at most `max` launches wait, oldest dropped (the host runs at most 8 PTYs). */
export function createTermBinder(d: { term: { bind(handle: string, key: Key): boolean }; controlled(handle: string): boolean; max?: number }) {
  const max = d.max ?? 32;
  const waiting = new Map<string, Waiting>();
  const bound = (launch: string) => {
    const w = waiting.get(launch);
    if (!w || !d.controlled(w.handle)) return;
    waiting.delete(launch);
    d.term.bind(w.handle, w.key);
  };
  return {
    add(launch: string, handle: string, key: Key) {
      waiting.set(launch, { handle, key });
      while (waiting.size > max) waiting.delete(waiting.keys().next().value!);
      bound(launch);
    },
    bound,
  };
}
