// XAIBO-PROD-689 (V1A-T03b; design §6.15.1, §6.15.2; T03a review M6; T03b design review M1-M4, M6, L9, L10, L12): the terminal panel's
// logic, free of xterm and React so node:test covers it. TerminalPanel.tsx wires xterm to the controller.
import { isObj } from '../../shared/ipc.ts';

export type Exit = { code: number; signal: number | null };
/** lost (T07 review M1): control was held, then the service was lost; input stays off. */
export type Authority = 'unbound' | 'controlled' | 'lost';
/** launch: the provisional row key of an embedded launch (XAIBO-PROD-699), or null. */
export interface PtyInfo { handle: string; title: string; session: number | null; authority: Authority; running: boolean; exit: Exit | null; cols: number; rows: number; launch: string | null }
export interface Replay { seq: number; data: string; truncated: boolean; exit: Exit | null; cols: number; rows: number }
export type PtyMessage = { handle: string; seq: number; data: string } | { handle: string; exit: Exit } | { handle: string; behind: true } | { changed: true };
export interface PtyApi {
  attach(handle: string): Promise<Replay | null>;
  write(handle: string, data: string): Promise<unknown>;
  resize(handle: string, cols: number, rows: number): Promise<unknown>;
  ack(handle: string, n: number): void;
}
export interface TermLike { readonly cols: number; readonly rows: number; write(data: string, done: () => void, live?: boolean): void; resize(cols: number, rows: number): void; fit?(): void }

const MAX_HANDLE = 64;
const MAX_DATA = 1 << 20;
const MAX_DIM = 1_000;
const HOLD_MAX = 64; // review L9: a held partial escape sequence is flushed as-is past this
const REATTACH_MS = 1_000; // review M3: at most one re-attach a second
const BUFFER_MAX = 2 << 20; // live chunks held while an attach is in flight
const OWNER_MAX = 4_096; // code review 2: owner keystrokes held while a re-attach replays
const RIS = '\x1bc';
// ponytail: 150 ms is a heuristic gap so a Node TUI handles SIGWINCH between the nudge and the restore; tune if a TUI misses it
const NUDGE_MS = 150; // code review 1: an in-band hard reset, queued behind earlier writes and resetting the parser too

// --- SGR normalization (§6.15.1): the reduced terminal palette, readable on terminal-bg ---
const TINT = ['48', '5', '16']; // theme extendedAnsi[0] is terminal-tint
/** A stateful filter for one output stream: rewrites only CSI ... m; a sequence split across chunks is held until complete. */
export function createSgrFilter(): (chunk: string) => string {
  let held = '';
  let bg = false;
  let inv = false;
  const rewrite = (params: string): string | null => {
    if (params === '') { bg = false; inv = false; return ''; }
    const t = params.split(';');
    const out: string[] = [];
    const fg = (...codes: string[]) => { out.push(...(bg || inv ? ['39'] : codes)); };
    const setBg = () => { if (inv) out.push('49'); else { bg = true; out.push(...TINT, '39'); } };
    for (let i = 0; i < t.length; i++) {
      const tok = t[i]!;
      if (tok.includes(':')) { // colon sub-parameters: one token
        const head = tok.slice(0, tok.indexOf(':'));
        if (head === '38') out.push('39');
        else if (head === '48') setBg();
        else if (head !== '58') out.push(tok);
        continue;
      }
      const n = Number(tok || '0');
      if (n === 38 || n === 48 || n === 58) {
        const mode = t[i + 1];
        const idx = mode === '5' ? Number(t[i + 2]) : Number.NaN;
        i += mode === '5' ? 2 : mode === '2' ? 4 : 0;
        if (n === 38) { if (Number.isInteger(idx) && idx >= 0 && idx < 16) fg('38', '5', String(idx)); else out.push('39'); }
        else if (n === 48) setBg();
        continue;
      }
      if (n === 0) { bg = false; inv = false; out.push(tok || '0'); }
      else if ((n >= 30 && n <= 37) || (n >= 90 && n <= 97)) fg(tok);
      else if ((n >= 40 && n <= 47) || (n >= 100 && n <= 107)) setBg();
      else if (n === 49) { bg = false; out.push('49'); }
      else if (n === 7) { inv = true; out.push('7', '39', '49'); }
      else if (n === 27) { inv = false; out.push('27'); }
      else if (n === 2 || n === 5 || n === 6 || n === 8 || n === 59) { /* dim, blink, conceal, underline colour: dropped */ }
      else out.push(tok);
    }
    return out.length ? out.join(';') : null;
  };
  let skipping = false; // an over-long sequence is dropped up to its final byte (code review 4)
  return (chunk) => {
    const s = held + chunk;
    held = '';
    let out = '';
    let i = 0;
    if (skipping) { // C0 controls still run where they stand; DEL is ignored, as xterm does (fix re-review 4)
      for (; i < s.length; i++) {
        const ch = s.charCodeAt(i);
        if ((ch >= 0x20 && ch <= 0x3f) || ch === 0x7f) continue;
        if (ch < 0x20 && ch !== 0x1b && ch !== 0x18 && ch !== 0x1a) { out += s[i]; continue; }
        break;
      }
      if (i >= s.length) return out;
      const f = s.charCodeAt(i);
      if (f >= 0x40 && f <= 0x7e) i++;
      skipping = false;
    }
    while (i < s.length) {
      let e = -1;
      for (let k = i; k < s.length; k++) { const ch = s.charCodeAt(k); if (ch === 0x1b || ch === 0x9b) { e = k; break; } }
      if (e < 0) { out += s.slice(i); break; }
      out += s.slice(i, e);
      let p: number;
      if (s.charCodeAt(e) === 0x9b) p = e + 1; // C1 CSI: xterm parses it as ESC [ (code review 4)
      else {
        if (e + 1 >= s.length) { held = s.slice(e); break; }
        if (s[e + 1] !== '[') { out += '\x1b'; i = e + 1; continue; }
        p = e + 2;
      }
      let j = p;
      let params = '';
      let c0 = ''; // C0 controls inside the parameters: xterm executes them where they stand, so they run before the sequence
      while (j < s.length) {
        const ch = s.charCodeAt(j);
        if (ch >= 0x30 && ch <= 0x3f) params += s[j];
        else if (ch < 0x20 && ch !== 0x1b && ch !== 0x18 && ch !== 0x1a) c0 += s[j];
        else if (ch !== 0x7f) break; // DEL is ignored inside a sequence (fix re-review 2)
        j++;
      }
      const pEnd = j;
      while (j < s.length && ((s.charCodeAt(j) >= 0x20 && s.charCodeAt(j) <= 0x2f) || s.charCodeAt(j) === 0x7f)) j++; // intermediate bytes
      if (j >= s.length) {
        if (s.length - e > HOLD_MAX) { out += c0; skipping = true; } else held = s.slice(e);
        break;
      }
      const fin = s.charCodeAt(j);
      if (fin < 0x40 || fin > 0x7e) { out += s.slice(e, j); i = j; continue; } // ESC, CAN or SUB abort it: xterm drops it
      if (s[j] === 'm' && pEnd === j && /^[0-9;:]*$/.test(params)) {
        const r = rewrite(params);
        out += c0;
        if (r !== null) out += `\x1b[${r}m`;
      } else out += s.slice(e, j + 1);
      i = j + 1;
    }
    return out;
  };
}

/** Review M1: pasted text loses ESC and C1 CSI, so it cannot close bracketed paste and run as typed keys. */
export const sanitizePaste = (text: string) => text.replace(/[\x1b\x9b]/g, '');

/** Review M2: OSC 4/10/11/12 colour sets and their resets are swallowed (the palette is the design's); plain queries are not. */
export function oscColourSet(id: number, data: string): boolean {
  if (id === 104 || id === 110 || id === 111 || id === 112) return true;
  const parts = data.split(';');
  if (id === 4) return parts.some((p, i) => i % 2 === 1 && p !== '?');
  if (id === 10 || id === 11 || id === 12) return parts.some((p) => p !== '?');
  return false;
}

// --- words and keys ---
/** XAIBO-PROD-699 (design §6.15.2): control lasts only while the terminal runs; an exited one says so (Control unavailable — reason). */
export const ownershipText = (a: Authority, live = true) => (a === 'unbound' ? 'Ownership unavailable — awaiting session evidence' : !live ? 'Control unavailable — terminal exited'
  : a === 'lost' ? 'Control unavailable — connection lost' : 'Controlled here');
/** XAIBO-PROD-699: the terminal to show among matches: a running one first (an embedded resume after the first exited), else the newest. */
export function pickTerminal(list: readonly PtyInfo[], match: (t: PtyInfo) => boolean): PtyInfo | null {
  const all = list.filter(match);
  return all.find((t) => t.running && !t.exit) ?? all.at(-1) ?? null;
}
export function exitText(exit: Exit): string { // XAIBO-PROD-719 (cleanup B #23): processText handles no exit
  if (exit.signal) return `Terminal exited · signal ${exit.signal}`;
  return Number.isFinite(exit.code) ? `Terminal exited · code ${exit.code}` : 'Terminal exited · exit detail unavailable';
}
/** Process state for the heading: running, exited without published detail yet (code review 7), or the exit. */
export const processText = (running: boolean, exit: Exit | null) => (exit ? exitText(exit) : running ? 'Terminal running' : 'Terminal exiting');
/** Command+Escape leaves terminal input (§6.15.2); every other key, plain Escape and Tab included, stays with the agent. */
export const isLeaveChord = (e: { type: string; key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean }) =>
  e.type === 'keydown' && e.key === 'Escape' && e.metaKey && !e.ctrlKey && !e.altKey;

/** ANSI 0-15 per §6.15.1 (both banks identical), tint at index 16 for every background. */
export function xtermTheme(get: (name: string) => string) {
  const v = (n: string) => get(`--x-terminal-${n}`);
  const bank = { black: v('muted'), red: v('red'), green: v('green'), yellow: v('yellow'), blue: v('blue'), magenta: v('red'), cyan: v('cyan'), white: v('fg') };
  return {
    ...bank, brightBlack: bank.black, brightRed: bank.red, brightGreen: bank.green, brightYellow: bank.yellow, brightBlue: bank.blue, brightMagenta: bank.magenta,
    brightCyan: bank.cyan, brightWhite: bank.white, background: v('bg'), foreground: v('fg'), cursor: v('blue'), cursorAccent: v('bg'),
    selectionBackground: v('tint'), selectionForeground: v('fg'), extendedAnsi: [v('tint')],
  };
}

// --- validation of main's messages (nothing about the payload is logged) ---
const handleOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_HANDLE;
const intIn = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const exitOf = (v: unknown): Exit | null | undefined => {
  if (v === null) return null;
  if (!isObj(v) || typeof v.code !== 'number' || !(v.signal === null || intIn(v.signal, 0, 255))) return undefined;
  return { code: v.code, signal: v.signal as number | null };
};
export function parsePtyMessage(m: unknown): PtyMessage | null {
  if (!isObj(m)) return null;
  if (m.changed === true) return { changed: true };
  if (!handleOk(m.handle)) return null;
  if ('seq' in m) return intIn(m.seq, 1, Number.MAX_SAFE_INTEGER) && typeof m.data === 'string' && m.data.length <= MAX_DATA ? { handle: m.handle, seq: m.seq, data: m.data } : null;
  if ('exit' in m) { const exit = exitOf(m.exit); return exit ? { handle: m.handle, exit } : null; }
  if (m.behind === true) return { handle: m.handle, behind: true };
  return null;
}
export function parsePtyList(v: unknown): PtyInfo[] {
  if (!Array.isArray(v)) return [];
  const out: PtyInfo[] = [];
  for (const t of v.slice(0, 64)) {
    if (!isObj(t) || !handleOk(t.handle) || typeof t.title !== 'string' || t.title.length > 200 || !(t.session === null || intIn(t.session, 1, Number.MAX_SAFE_INTEGER))
      || (t.authority !== 'controlled' && t.authority !== 'unbound' && t.authority !== 'lost') || typeof t.running !== 'boolean' || !intIn(t.cols, 1, MAX_DIM) || !intIn(t.rows, 1, MAX_DIM)) continue;
    const exit = exitOf(t.exit);
    if (exit === undefined) continue;
    const launch = t.launch === undefined || t.launch === null ? null : typeof t.launch === 'string' && /^[0-9a-f-]{36}$/.test(t.launch) ? t.launch : undefined; // XAIBO-PROD-699
    if (launch === undefined) continue;
    out.push({ handle: t.handle, title: t.title, session: t.session as number | null, authority: t.authority, running: t.running, exit, cols: t.cols, rows: t.rows, launch });
  }
  return out;
}
export function parseReplay(v: unknown): Replay | null {
  if (!isObj(v) || !intIn(v.seq, 0, Number.MAX_SAFE_INTEGER) || typeof v.data !== 'string' || typeof v.truncated !== 'boolean' || !intIn(v.cols, 1, MAX_DIM) || !intIn(v.rows, 1, MAX_DIM)) return null;
  const exit = exitOf(v.exit);
  return exit === undefined ? null : { seq: v.seq, data: v.data, truncated: v.truncated, exit, cols: v.cols, rows: v.rows };
}

// --- the controller: replay, live sequencing, the input gate (M6), credit, re-attach ---
export function createTerminalController(o: { handle: string; api: PtyApi; term: TermLike; now?: () => number; setTimer?: (fn: () => void, ms: number) => void; onChange?: () => void }) {
  const now = o.now ?? Date.now;
  const setTimer = o.setTimer ?? ((fn: () => void, ms: number) => { setTimeout(fn, ms); });
  let info: { running: boolean; authority: Authority } = { running: false, authority: 'unbound' };
  let size = { cols: 0, rows: 0 };
  let filter = createSgrFilter();
  let buffering = true;
  let buf: { seq: number; data: string }[] = [];
  let bufChars = 0;
  let overflow = false;
  let last = 0;
  let replayed = false;
  let attached = false;
  let truncated = false;
  let exit: Exit | null = null;
  let disposed = false;
  let pending = 0;
  let lastAttach = Number.NEGATIVE_INFINITY;
  let scheduled = false;
  let drainThen = false;
  let gen = 0;
  let ownerQueue = '';
  let resizeTok = 0; // a later resize cancels a pending nudge restore

  const open = () => replayed && attached && !disposed && !exit && info.running && info.authority === 'controlled';
  const changed = () => { if (!disposed) o.onChange?.(); };
  /** Review M4: while input is closed the grid keeps the PTY's own size (no fit, no resize to main). */
  const keepSize = () => { if (attached && !open() && size.cols > 0 && size.rows > 0) o.term.resize(size.cols, size.rows); };
  const schedule = () => {
    if (scheduled || disposed) return;
    scheduled = true;
    setTimer(() => { if (disposed) return; if (pending > 0) drainThen = true; else void attach(); }, Math.max(0, lastAttach + REATTACH_MS - now()));
  };
  const live = (m: { seq: number; data: string }) => {
    if (m.seq <= last) return; // already in the replay or a duplicate
    if (m.seq !== last + 1) { schedule(); return; } // a gap: re-attach from the ring
    last = m.seq;
    pending++;
    const g = gen;
    const n = m.data.length; // review M6: credit counts what main sent, before the filter
    o.term.write(filter(m.data), () => {
      if (g !== gen || disposed) return;
      pending--;
      o.api.ack(o.handle, n);
      drained();
    }, true); // live output (T03c code review 4: only this is announced as new)
  };
  const drained = () => { if (pending === 0 && drainThen) { drainThen = false; void attach(); } };
  /** Review L12, code review 3: fit, and when the size did not change nudge it by a row so the kernel sends SIGWINCH and a TUI redraws. */
  const redraw = () => {
    const c0 = o.term.cols;
    const r0 = o.term.rows;
    o.term.fit?.();
    if (o.term.cols !== c0 || o.term.rows !== r0) return; // xterm's onResize already sent the new size
    if (r0 <= 1) { void o.api.resize(o.handle, c0, r0); return; }
    void o.api.resize(o.handle, c0, r0 - 1);
    const tok = ++resizeTok;
    const g = gen;
    setTimer(() => { if (g === gen && tok === resizeTok && open()) void o.api.resize(o.handle, c0, r0); }, NUDGE_MS); // fix re-review 3
  };
  async function attach(): Promise<void> {
    if (disposed) return;
    const g = ++gen;
    replayed = false; attached = false; buffering = true; buf = []; bufChars = 0; overflow = false; pending = 0; scheduled = false; drainThen = false;
    filter = createSgrFilter();
    lastAttach = now();
    changed(); // code review 2: input is closed from here until the replay is written
    const r = await o.api.attach(o.handle);
    if (g !== gen || disposed || !r) return; // a missing terminal keeps input closed
    attached = true; buffering = false; truncated = r.truncated; last = r.seq;
    exit ??= r.exit; // review L10: exited is permanent
    size = { cols: r.cols, rows: r.rows };
    keepSize();
    // M6: nothing typed and no query reply produced while the replay is parsed reaches main: the gate opens in this callback
    pending++; // code review 1: a re-attach waits for this replay too
    o.term.write(RIS + filter(r.data), () => {
      if (g !== gen || disposed) return;
      pending--;
      replayed = true;
      if (open()) {
        if (ownerQueue) { void o.api.write(o.handle, ownerQueue); ownerQueue = ''; }
        redraw();
      } else { ownerQueue = ''; keepSize(); }
      changed();
      drained();
    });
    changed();
    const queued = buf;
    buf = [];
    if (overflow) { schedule(); return; }
    for (const m of queued) live(m);
  }
  return {
    attach,
    setInfo(i: { running: boolean; authority: Authority; cols?: number; rows?: number }) {
      info = { running: i.running, authority: i.authority };
      if (i.cols && i.rows) size = { cols: i.cols, rows: i.rows };
      if (open()) o.term.fit?.(); else keepSize();
      changed();
    },
    onMessage(m: PtyMessage) {
      if (disposed || !('handle' in m) || m.handle !== o.handle) return;
      if ('exit' in m) { exit ??= m.exit; keepSize(); changed(); return; }
      if ('behind' in m) { schedule(); return; }
      if (buffering) {
        if (overflow) return;
        bufChars += m.data.length;
        if (bufChars > BUFFER_MAX) { overflow = true; buf = []; return; }
        buf.push(m);
        return;
      }
      live(m);
    },
    /** Owner input (keys, paste) arriving while a replay is written to a controlled, running terminal is held, bounded, and sent after
     *  it (code review 2); anything else, xterm's query replies included, only ever goes out while input is open (M6). */
    input(data: string, owner = false) {
      if (open()) { void o.api.write(o.handle, data); return; }
      if (owner && !disposed && !exit && !replayed && info.running && info.authority === 'controlled' && ownerQueue.length + data.length <= OWNER_MAX) ownerQueue += data;
    },
    resize(cols: number, rows: number) {
      if (!open() || !Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return;
      size = { cols, rows };
      resizeTok++;
      void o.api.resize(o.handle, cols, rows);
    },
    /** Fit to the panel only while input is open; otherwise the grid keeps the PTY size. */
    fitAllowed: () => open(),
    state: () => ({ replayed, attached, inputOpen: open(), truncated, exit }),
    dispose() { disposed = true; gen++; ownerQueue = ''; },
  };
}
export type TerminalController = ReturnType<typeof createTerminalController>;

