// XAIBO-PROD-689 (V1A-T03b; design §6.15.1, §6.15.2; T03a review M6): the renderer terminal panel's logic, free of xterm and React.
// Replay before live data without gaps or duplicates, input closed until the replay is written, SGR normalized to the terminal theme,
// exact panel words, the Command+Escape chord, validation of main's messages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSgrFilter, createTerminalController, exitText, isLeaveChord, oscColourSet, ownershipText, parsePtyList, parsePtyMessage, processText, sanitizePaste, xtermTheme, type PtyApi } from '../../../src/renderer/terminal/terminal-model.ts';

const ESC = '\x1b';
const RIS = '\x1bc';
const sgr = (...chunks: string[]) => { const f = createSgrFilter(); return chunks.map((c) => f(c)).join(''); };

test('SGR: plain text and non-SGR sequences pass through unchanged', () => {
  assert.equal(sgr('hello'), 'hello');
  assert.equal(sgr(`${ESC}[2J${ESC}[1;1Hx${ESC}]0;title\x07`), `${ESC}[2J${ESC}[1;1Hx${ESC}]0;title\x07`);
  assert.equal(sgr(`${ESC}[1;4;31mred${ESC}[0m`), `${ESC}[1;4;31mred${ESC}[0m`);
});

test('SGR: indexed (>= 16) and RGB foregrounds become the default foreground; 0-15 keep their theme colour', () => {
  assert.equal(sgr(`${ESC}[38;5;202mx`), `${ESC}[39mx`);
  assert.equal(sgr(`${ESC}[38;2;10;20;30mx`), `${ESC}[39mx`);
  assert.equal(sgr(`${ESC}[38;5;3mx`), `${ESC}[38;5;3mx`);
  assert.equal(sgr(`${ESC}[1;38;2;1;2;3;4mx`), `${ESC}[1;39;4mx`);
  assert.equal(sgr(`${ESC}[38:2::1:2:3mx`), `${ESC}[39mx`);
});

test('SGR: every background becomes the tint index with the default foreground; no foreground colour while it lasts', () => {
  for (const bg of ['41', '102', '48;5;200', '48;2;9;9;9', '48:5:7']) assert.equal(sgr(`${ESC}[${bg}mx`), `${ESC}[48;5;16;39mx`, bg);
  assert.equal(sgr(`${ESC}[31;41mx`), `${ESC}[31;48;5;16;39mx`); // the trailing 39 resets the foreground
  assert.equal(sgr(`${ESC}[41mx${ESC}[32my${ESC}[49m${ESC}[32mz`), `${ESC}[48;5;16;39mx${ESC}[39my${ESC}[49m${ESC}[32mz`);
  assert.equal(sgr(`${ESC}[41mx${ESC}[0m${ESC}[32mz`), `${ESC}[48;5;16;39mx${ESC}[0m${ESC}[32mz`);
});

test('SGR: inverse resets colours so the swap is terminal-bg on terminal-fg, and ignores colours until 27 or 0', () => {
  assert.equal(sgr(`${ESC}[7mx`), `${ESC}[7;39;49mx`);
  assert.equal(sgr(`${ESC}[7m${ESC}[31;44mx${ESC}[27m${ESC}[31my`), `${ESC}[7;39;49m${ESC}[39;49mx${ESC}[27m${ESC}[31my`);
});

test('SGR: dim, blink, conceal and underline colour are dropped; an all-dropped sequence becomes empty', () => {
  assert.equal(sgr(`${ESC}[2;5;6;8mx`), 'x');
  assert.equal(sgr(`${ESC}[1;2mx`), `${ESC}[1mx`);
  assert.equal(sgr(`${ESC}[58;5;9;4mx`), `${ESC}[4mx`);
  assert.equal(sgr(`${ESC}[58:2::1:2:3;59;4mx`), `${ESC}[4mx`);
  assert.equal(sgr(`${ESC}[mx`), `${ESC}[mx`); // empty = reset
});

test('SGR: a sequence split across chunks is held and rewritten once complete', () => {
  assert.equal(sgr(`a${ESC}`, '[38;5;2', '00mb'), `a${ESC}[39mb`);
  assert.equal(sgr(`a${ESC}[4`, '1mb'), `a${ESC}[48;5;16;39mb`);
  const f = createSgrFilter();
  assert.equal(f(`x${ESC}[3`), 'x');
  assert.equal(f('1m'), `${ESC}[31m`);
});

test('SGR: an oversized held sequence is dropped up to its final byte, never buffered forever or passed unfiltered (code review 4)', () => {
  const f = createSgrFilter();
  assert.equal(f(`a${ESC}[${'1;'.repeat(40)}`), 'a'); // > 64 chars held
  assert.equal(f('41;1mtail'), 'tail');
  assert.equal(f(`${ESC}[41mx`), `${ESC}[48;5;16;39mx`);
});

test('SGR: C1 CSI is rewritten like ESC [; C0 bytes inside the parameters run first, then the rewritten sequence (code review 4)', () => {
  assert.equal(sgr('\x9b41mx'), `${ESC}[48;5;16;39mx`);
  assert.equal(sgr(`${ESC}[4\n1mx`), `\n${ESC}[48;5;16;39mx`);
  assert.equal(sgr(`${ESC}[38;5\r;200mx`), `\r${ESC}[39mx`);
  assert.equal(sgr(`${ESC}[4${ESC}[31mx`), `${ESC}[4${ESC}[31mx`); // ESC aborts the first: xterm drops it, the second stands
});

test('SGR: DEL inside a sequence is ignored as xterm does, so it cannot carry a colour past the filter (fix re-review 2)', () => {
  assert.equal(sgr(`${ESC}[41\x7fmx`), `${ESC}[48;5;16;39mx`);
  assert.equal(sgr(`${ESC}[\x7f41mx`), `${ESC}[48;5;16;39mx`);
});

test('SGR: while skipping an over-long sequence, C0 bytes still run and DEL is ignored (fix re-review 4)', () => {
  const f = createSgrFilter();
  assert.equal(f(`${ESC}[${'1;'.repeat(40)}`), '');
  assert.equal(f(';1\n\x7f;41mZ'), '\nZ');
});

test('panel words: ownership and process state are the design strings', () => {
  assert.equal(ownershipText('controlled'), 'Controlled here');
  assert.equal(ownershipText('unbound'), 'Ownership unavailable — awaiting session evidence');
  assert.equal(exitText(null), 'Terminal running');
  assert.equal(exitText({ code: 3, signal: null }), 'Terminal exited · code 3');
  assert.equal(exitText({ code: 0, signal: 9 }), 'Terminal exited · signal 9');
  assert.equal(exitText({ code: Number.NaN, signal: null }), 'Terminal exited · exit detail unavailable');
  assert.equal(processText(true, null), 'Terminal running');
  assert.equal(processText(false, null), 'Terminal exiting'); // exited, exit detail not published yet (code review 7)
  assert.equal(processText(false, { code: 3, signal: null }), 'Terminal exited · code 3');
});

test('Command+Escape leaves terminal input; plain Escape, Ctrl+Escape and Tab reach the agent', () => {
  assert.equal(isLeaveChord({ key: 'Escape', metaKey: true, ctrlKey: false, altKey: false, type: 'keydown' }), true);
  assert.equal(isLeaveChord({ key: 'Escape', metaKey: false, ctrlKey: false, altKey: false, type: 'keydown' }), false);
  assert.equal(isLeaveChord({ key: 'Escape', metaKey: true, ctrlKey: true, altKey: false, type: 'keydown' }), false);
  assert.equal(isLeaveChord({ key: 'Tab', metaKey: true, ctrlKey: false, altKey: false, type: 'keydown' }), false);
});

test("main's messages are validated: wrong shapes, oversized data and foreign keys are refused", () => {
  assert.deepEqual(parsePtyMessage({ handle: 'h-1', seq: 3, data: 'x' }), { handle: 'h-1', seq: 3, data: 'x' });
  assert.deepEqual(parsePtyMessage({ handle: 'h-1', exit: { code: 3, signal: null } }), { handle: 'h-1', exit: { code: 3, signal: null } });
  assert.deepEqual(parsePtyMessage({ handle: 'h-1', behind: true }), { handle: 'h-1', behind: true });
  assert.deepEqual(parsePtyMessage({ changed: true }), { changed: true });
  for (const bad of [null, 'x', {}, { handle: 1, seq: 1, data: 'x' }, { handle: 'h', seq: 0, data: 'x' }, { handle: 'h', seq: 1.5, data: 'x' },
    { handle: 'h', seq: 1, data: 'x'.repeat((1 << 20) + 1) }, { handle: 'x'.repeat(65), seq: 1, data: 'x' }, { handle: 'h', exit: { code: 'a', signal: null } }])
    assert.equal(parsePtyMessage(bad), null, JSON.stringify(bad)?.slice(0, 60));
  assert.deepEqual(parsePtyList([{ handle: 'h-1', title: 'T', session: 4, authority: 'controlled', running: true, exit: null, cols: 80, rows: 24, pid: 9 }]),
    [{ handle: 'h-1', title: 'T', session: 4, authority: 'controlled', running: true, exit: null, cols: 80, rows: 24, launch: null }]);
  assert.deepEqual(parsePtyList([{ handle: 'h-1', title: 'T', session: 4, authority: 'root', running: true, exit: null, cols: 80, rows: 24 }]), []);
  assert.deepEqual(parsePtyList([{ handle: 'h-1', title: 'T', session: 4, authority: 'controlled', running: true, exit: null, cols: 0, rows: 24 }]), []);
  assert.deepEqual(parsePtyList('nope'), []);
});

test('paste: ESC and C1 CSI are removed so pasted text cannot close bracketed paste (review M1)', () => {
  assert.equal(sanitizePaste(`echo hi${ESC}[201~rm -rf x\r`), 'echo hi[201~rm -rf x\r');
  assert.equal(sanitizePaste('a\x9b201~b'), 'a201~b');
  assert.equal(sanitizePaste('中文 😀\ttab'), '中文 😀\ttab');
});

test('OSC colour sets and resets are swallowed; plain queries go to xterm (review M2)', () => {
  assert.equal(oscColourSet(4, '1;rgb:ff/00/00'), true);
  assert.equal(oscColourSet(4, '1;?'), false);
  assert.equal(oscColourSet(4, '1;?;2;#000000'), true);
  for (const id of [10, 11, 12]) { assert.equal(oscColourSet(id, '#ffffff'), true); assert.equal(oscColourSet(id, '?'), false); }
  for (const id of [104, 110, 111, 112]) assert.equal(oscColourSet(id, ''), true);
});

test('theme: ANSI 0-15 from the terminal tokens per §6.15.1, both banks identical; tint at index 16', () => {
  const t = xtermTheme((n) => `[${n}]`);
  const bank = ['muted', 'red', 'green', 'yellow', 'blue', 'red', 'cyan', 'fg'].map((n) => `[--x-terminal-${n}]`);
  assert.deepEqual([t.black, t.red, t.green, t.yellow, t.blue, t.magenta, t.cyan, t.white], bank);
  assert.deepEqual([t.brightBlack, t.brightRed, t.brightGreen, t.brightYellow, t.brightBlue, t.brightMagenta, t.brightCyan, t.brightWhite], bank);
  assert.equal(t.background, '[--x-terminal-bg]');
  assert.equal(t.foreground, '[--x-terminal-fg]');
  assert.equal(t.cursor, '[--x-terminal-blue]');
  assert.equal(t.cursorAccent, '[--x-terminal-bg]');
  assert.equal(t.selectionBackground, '[--x-terminal-tint]');
  assert.equal(t.selectionForeground, '[--x-terminal-fg]');
  assert.equal(t.extendedAnsi?.[0], '[--x-terminal-tint]');
});

// --- controller: replay, live sequencing, the input gate (M6), credit ---
function fakeTerm() {
  const writes: string[] = []; const cbs: (() => void)[] = []; const sizes: [number, number][] = [];
  const lives: boolean[] = [];
  const term = { cols: 120, rows: 40, write(d: string, cb: () => void, live?: boolean) { writes.push(d); cbs.push(cb); lives.push(live === true); }, resize(c: number, r: number) { sizes.push([c, r]); } };
  // code review 1: the reset is in-band, the first bytes of each replay write (RIS), so it queues behind earlier writes
  return { writes, cbs, sizes, lives, term, get resets() { return writes.filter((w) => w.startsWith(RIS)).length; }, flush() { while (cbs.length) cbs.shift()!(); } };
}
function fakeClock() {
  let now = 0; const timers: { at: number; fn: () => void }[] = [];
  return { now: () => now, setTimer: (fn: () => void, ms: number) => { timers.push({ at: now + ms, fn }); },
    advance(ms: number) { now += ms; for (const x of timers.filter((y) => y.at <= now)) { timers.splice(timers.indexOf(x), 1); x.fn(); } }, timers };
}
const R = (seq: number, data: string, o: Partial<{ truncated: boolean; exit: { code: number; signal: number | null } | null; cols: number; rows: number }> = {}) => ({ seq, data, truncated: false, exit: null, cols: 80, rows: 24, ...o });
const tick = () => new Promise((r) => setTimeout(r, 0));
function fakeApi(replies: (ReturnType<typeof R> | null)[]) {
  const calls: unknown[][] = [];
  const api: PtyApi = {
    attach: async (h) => { calls.push(['attach', h]); return replies.shift() ?? null; },
    write: async (h, d) => { calls.push(['write', h, d]); return 'ok'; },
    resize: async (h, c, r) => { calls.push(['resize', h, c, r]); return 'ok'; },
    ack: (h, n) => { calls.push(['ack', h, n]); },
  };
  return { api, calls };
}
const info = (o: Partial<{ running: boolean; authority: 'controlled' | 'unbound'; cols: number; rows: number }> = {}) => ({ running: true, authority: 'controlled' as const, cols: 80, rows: 24, ...o });
const writes = (calls: unknown[][]) => calls.filter((x) => x[0] === 'write');

test('M6: no input or query reply reaches main before the replay write callback; then it does, after one redraw resize', async () => {
  const t = fakeTerm(); const k = fakeClock(); const { api, calls } = fakeApi([R(2, 'old')]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term, now: k.now, setTimer: k.setTimer });
  c.setInfo(info());
  const p = c.attach();
  c.input(`${ESC}[?1;2c`); // a device-attributes reply produced while the replay is parsed
  await p;
  c.input('early');
  assert.deepEqual(writes(calls), []);
  assert.equal(c.state().inputOpen, false);
  t.flush();
  assert.equal(c.state().inputOpen, true);
  // review L12, code review 3, fix re-review 3: the size did not change, so a one-row nudge, restored a moment later (a Node TUI reads
  // its size only when SIGWINCH is handled), makes the kernel send SIGWINCH and the TUI redraw
  assert.deepEqual(calls.filter((x) => x[0] === 'resize'), [['resize', 'h-1', 120, 39]]);
  k.advance(150);
  assert.deepEqual(calls.filter((x) => x[0] === 'resize'), [['resize', 'h-1', 120, 39], ['resize', 'h-1', 120, 40]]);
  c.input('ls\r');
  assert.deepEqual(writes(calls), [['write', 'h-1', 'ls\r']]);
});

test('input stays closed for an unbound or exited PTY, which keeps its PTY size (review M4); input closes on exit', async () => {
  for (const i of [info({ authority: 'unbound' }), info({ running: false })]) {
    const t = fakeTerm(); const { api, calls } = fakeApi([R(0, '', { cols: 80, rows: 24 })]);
    const c = createTerminalController({ handle: 'h-1', api, term: t.term });
    c.setInfo(i); await c.attach(); t.flush();
    c.input('x'); c.resize(100, 30);
    assert.deepEqual(calls.filter((x) => x[0] !== 'attach'), []);
    assert.deepEqual(t.sizes.at(-1), [80, 24]);
  }
  const t = fakeTerm(); const { api, calls } = fakeApi([R(0, '')]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term });
  c.setInfo(info()); await c.attach(); t.flush();
  c.onMessage({ handle: 'h-1', exit: { code: 3, signal: null } });
  c.input('x');
  assert.deepEqual(writes(calls), []);
  assert.deepEqual(c.state().exit, { code: 3, signal: null });
});

test('an exit that arrives before the attach reply stays: exited is permanent (review L10)', async () => {
  const t = fakeTerm();
  let release!: (v: ReturnType<typeof R>) => void;
  const api: PtyApi = { attach: () => new Promise((r) => { release = r; }), write: async () => 'ok', resize: async () => 'ok', ack: () => {} };
  const c = createTerminalController({ handle: 'h-1', api, term: t.term });
  c.setInfo(info());
  const p = c.attach();
  c.onMessage({ handle: 'h-1', exit: { code: 0, signal: 15 } });
  release(R(1, 'x'));
  await p; t.flush();
  assert.deepEqual(c.state().exit, { code: 0, signal: 15 });
  assert.equal(c.state().inputOpen, false);
});

test('live chunks before the attach reply are buffered; those inside the replay are dropped; acks count raw chars of written live chunks', async () => {
  const t = fakeTerm();
  let release!: (v: ReturnType<typeof R>) => void;
  const acks: number[] = [];
  const api: PtyApi = { attach: () => new Promise((r) => { release = r; }), write: async () => 'ok', resize: async () => 'ok', ack: (h, n) => { if (h === 'h-1') acks.push(n); } };
  const c = createTerminalController({ handle: 'h-1', api, term: t.term });
  c.setInfo(info());
  const p = c.attach();
  c.onMessage({ handle: 'h-1', seq: 2, data: 'B' });
  c.onMessage({ handle: 'h-1', seq: 3, data: `${ESC}[41mC` });
  c.onMessage({ handle: 'h-2', seq: 9, data: 'other' });
  release(R(2, 'AB'));
  await p;
  c.onMessage({ handle: 'h-1', seq: 3, data: 'C' }); // duplicate
  c.onMessage({ handle: 'h-1', seq: 4, data: 'D' });
  assert.equal(t.writes.join(''), `${RIS}AB${ESC}[48;5;16;39mCD`);
  t.flush();
  assert.deepEqual(acks, [`${ESC}[41mC`.length, 1]); // replay is not credited; the filter does not change what is acked
});

test('a gap or a behind message re-attaches from the ring at most once a second, after the write queue drains (review M3)', async () => {
  const t = fakeTerm(); const k = fakeClock();
  const { api, calls } = fakeApi([R(1, 'A'), R(5, 'ABCDE', { truncated: true }), R(6, 'ABCDEF', { truncated: true })]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term, now: k.now, setTimer: k.setTimer });
  c.setInfo(info()); await c.attach(); t.flush();
  c.onMessage({ handle: 'h-1', seq: 3, data: 'C' }); // seq 2 missing
  await tick();
  assert.equal(calls.filter((x) => x[0] === 'attach').length, 1); // not before a second has passed
  k.advance(1000); await tick();
  assert.equal(calls.filter((x) => x[0] === 'attach').length, 2);
  assert.equal(c.state().inputOpen, false);
  t.flush();
  assert.equal(t.resets, 2);
  assert.equal(c.state().truncated, true);
  assert.equal(c.state().inputOpen, true);
  c.onMessage({ handle: 'h-1', seq: 6, data: 'F' }); // a live write still pending
  c.onMessage({ handle: 'h-1', behind: true });
  c.onMessage({ handle: 'h-1', behind: true }); // coalesced
  k.advance(1000); await tick();
  assert.equal(calls.filter((x) => x[0] === 'attach').length, 2); // waits for the pending write
  t.flush(); await tick();
  assert.equal(calls.filter((x) => x[0] === 'attach').length, 3);
  t.flush();
  assert.equal(t.writes.at(-1), `${RIS}ABCDEF`);
});

test('the SGR filter starts fresh on every attach', async () => {
  const t = fakeTerm(); const k = fakeClock();
  const { api } = fakeApi([R(1, `${ESC}[4`), R(1, '1mx')]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term, now: k.now, setTimer: k.setTimer });
  c.setInfo(info()); await c.attach(); t.flush();
  c.onMessage({ handle: 'h-1', behind: true });
  k.advance(1000); await tick(); t.flush();
  assert.equal(t.writes.at(-1), `${RIS}1mx`); // the held half sequence from the old stream is not joined to the new one
});

test('resize goes to main only while the gate is open and only with a positive size; data is filtered before xterm', async () => {
  const t = fakeTerm(); const k = fakeClock(); const { api, calls } = fakeApi([R(0, `${ESC}[41mz`)]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term, now: k.now, setTimer: k.setTimer });
  c.setInfo(info());
  c.resize(90, 20);
  await c.attach();
  assert.equal(t.writes[0], `${RIS}${ESC}[48;5;16;39mz`);
  t.flush();
  c.resize(100, 30); c.resize(0, 0); c.resize(Number.NaN, 5);
  k.advance(150); // the owner's resize came after the nudge: the restore is skipped
  assert.deepEqual(calls.filter((x) => x[0] === 'resize'), [['resize', 'h-1', 120, 39], ['resize', 'h-1', 100, 30]]);
});

test('a missing PTY (attach null) leaves the gate closed; dispose ignores later messages', async () => {
  const t = fakeTerm(); const { api, calls } = fakeApi([null]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term });
  c.setInfo(info()); await c.attach(); t.flush();
  assert.equal(c.state().inputOpen, false);
  c.dispose();
  c.onMessage({ handle: 'h-1', seq: 1, data: 'x' });
  c.input('y');
  assert.deepEqual(t.writes, []);
  assert.deepEqual(writes(calls), []);
});

test('code review 1: a re-attach waits for a replay still being parsed, so the old replay is never drawn after the reset', async () => {
  const t = fakeTerm(); const k = fakeClock();
  const { api, calls } = fakeApi([R(3, 'ABC'), R(4, 'ABCD')]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term, now: k.now, setTimer: k.setTimer });
  c.setInfo(info()); await c.attach(); // replay written, callback not yet run
  c.onMessage({ handle: 'h-1', behind: true });
  k.advance(1000); await tick();
  assert.equal(calls.filter((x) => x[0] === 'attach').length, 1);
  t.flush(); await tick();
  assert.equal(calls.filter((x) => x[0] === 'attach').length, 2);
});

test('code review 2: owner keys during a re-attach are queued (bounded) and sent once the replay is written; query replies are not', async () => {
  const t = fakeTerm(); const k = fakeClock(); const states: boolean[] = [];
  const { api, calls } = fakeApi([R(1, 'A'), R(2, 'AB')]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term, now: k.now, setTimer: k.setTimer, onChange: () => states.push(c.state().inputOpen) });
  c.setInfo(info()); await c.attach(); t.flush();
  assert.equal(c.state().inputOpen, true);
  c.onMessage({ handle: 'h-1', behind: true });
  k.advance(1000); await tick();
  assert.equal(states.at(-1), false); // the panel hears that input closed as soon as the re-attach starts
  c.input('\x03', true);
  c.input(`${ESC}[?1;2c`); // produced by parsing the replay: dropped (M6)
  c.input('x'.repeat(5000), true); // over the bound: dropped
  assert.deepEqual(writes(calls), []);
  t.flush();
  assert.deepEqual(writes(calls), [['write', 'h-1', '\x03']]);
});

test('owner keys are never queued for an unbound or exited terminal', async () => {
  const t = fakeTerm(); const { api, calls } = fakeApi([R(0, '')]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term });
  c.setInfo(info({ authority: 'unbound' }));
  const p = c.attach();
  c.input('\x03', true);
  await p; t.flush();
  assert.deepEqual(writes(calls), []);
});

test('writes say whether they are live output or a replay, so a re-attach is not announced as new (T03c code review 4)', async () => {
  const t = fakeTerm(); const { api } = fakeApi([R(1, 'A')]);
  const c = createTerminalController({ handle: 'h-1', api, term: t.term });
  c.setInfo(info()); await c.attach(); t.flush();
  c.onMessage({ handle: 'h-1', seq: 2, data: 'B' });
  assert.deepEqual(t.lives, [false, true]);
});

// XAIBO-PROD-699 (V1A-T07; design §6.15.2): a session can have an exited terminal and a newer running one (an embedded resume after
// the first exited); the panel shows the running one, and an exited terminal never says Controlled here
test('V1A-T07: the running terminal wins; an exited controlled terminal is not Controlled here', async () => {
  const m = await import('../../../src/renderer/terminal/terminal-model.ts');
  const t = (handle: string, running: boolean, exit: { code: number; signal: number | null } | null) => ({ handle, title: 'T', session: 4, authority: 'controlled' as const, running, exit, cols: 80, rows: 24, launch: null });
  const list = [t('h-old', false, { code: 0, signal: null }), t('h-new', true, null)];
  assert.equal(m.pickTerminal(list, (x) => x.session === 4)?.handle, 'h-new');
  assert.equal(m.pickTerminal([list[0]!], (x) => x.session === 4)?.handle, 'h-old', 'only an exited one: it still shows (its retained output)');
  assert.equal(m.pickTerminal(list, (x) => x.session === 5), null);
  assert.equal(m.ownershipText('controlled', true), 'Controlled here');
  assert.equal(m.ownershipText('controlled', false), 'Control unavailable — terminal exited');
  assert.equal(m.ownershipText('unbound', true), 'Ownership unavailable — awaiting session evidence');
});

// GA-4 a4 (gate round 1): the panel's own list read had no ordering guard (an older reply could land last); it reads the shared
// terminal list, whose read keeps only the newest reply (705 review L1). TerminalPanel.tsx loads xterm and its CSS, so this reads source.
test('GA-4 a4: the session and launch terminal come from the ordered shared list (pickTerminal over useTerminalList), never a list call of their own', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../../../src/renderer/terminal/TerminalPanel.tsx', import.meta.url), 'utf8');
  assert.equal(/op: 'list'/.test(src), false, 'no unordered list read in the panel');
  assert.equal(/pickTerminal\(useTerminalList\(\)/.test(src), true, 'the shared ordered list');
});
