// V1A-T11 (S-40, FR-55, EC-112; design .handoff v1a-t11 incl. review fixes H2, L2, L6): the incremental OSC 7501 scanner in main.
// PTY output is untrusted; the scanner only turns self-emitted root reports into closed enums and drops everything else. Strict
// grammar (Program Status spec rev 0.4 framing; FR-55 wins where they differ): ESC ] 7501 ; key=value(:key=value)* then BEL or
// ESC \. Synthetic sequences only. Pure and incremental: any split of the stream gives the whole-stream result.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createScanner, type ScanEvent } from '../../../src/main/pty/osc7501.ts';

const ESC = '\x1b', BEL = '\x07', ST = '\x1b\\';
const osc = (body: string, end = BEL) => `${ESC}]${body}${end}`;
const r7501 = (body: string, end = BEL) => osc(`7501;${body}`, end);
const scan = (...chunks: string[]): ScanEvent[] => { const s = createScanner(); return chunks.flatMap((c) => s.push(c)); };
const report = (state: string, kind: string | null = null) => ({ t: 'report', state, kind }) as ScanEvent;
const drop = (why: 'oversize' | 'malformed' | 'aborted' | 'child') => ({ t: 'drop', why }) as ScanEvent;
const RESET = { t: 'reset' } as ScanEvent;
const PROBE = { t: 'probe', exact: true } as ScanEvent; // D-A-15 review A-H1: only the exact body "?" is answerable

test('ST and BEL both end a report', () => {
  assert.deepEqual(scan(r7501('state=working')), [report('working')]);
  assert.deepEqual(scan(r7501('state=idle', ST)), [report('idle')]);
});

// text and SGR, reports, OSC 0 title, OSC 8 hyperlink, a large OSC 52, DCS and APC payloads holding a 7501 lookalike, RIS
const MIXED = [
  'hello ', `${ESC}[1;31m`, 'red', `${ESC}[0m`,
  r7501('state=working'),
  ' text ', osc('0;window title'), osc('8;;https://example.invalid/x', ST), 'link', osc('8;;', ST),
  osc('52;c;' + 'QUFB'.repeat(1000)),
  `${ESC}P1$r`, r7501('state=error'), 'q', ST,
  `${ESC}_`, r7501('state=done'), ST,
  r7501('state=blocked:kind=permission', ST),
  `${ESC}c`,
  r7501('state=idle'), '\r\n',
].join('');
// code review M-1: as in xterm.js, an ESC inside a DCS/APC payload ends it and starts a new escape, so a 7501 after it is a real report
const MIXED_EVENTS = [report('working'), report('error'), report('done'), report('blocked', 'permission'), RESET, report('idle')];

test('every split position of a mixed stream gives the whole-stream result; an ESC inside DCS/APC starts a new escape', () => {
  assert.deepEqual(scan(MIXED), MIXED_EVENTS);
  for (let i = 0; i <= MIXED.length; i++) assert.deepEqual(scan(MIXED.slice(0, i), MIXED.slice(i)), MIXED_EVENTS, `split at ${i}`);
  assert.deepEqual(scan(...MIXED), MIXED_EVENTS, 'one character per push');
});

test('a 4096-character sequence is accepted; 4097 is dropped as oversize and the next report still parses', () => {
  for (const end of [BEL, ST]) {
    const base = r7501('state=working:x=', end).length;
    const at = r7501('state=working:x=' + 'a'.repeat(4096 - base), end);
    assert.equal(at.length, 4096);
    assert.deepEqual(scan(at), [report('working')], 'counted from ESC ] through the terminator');
    const over = r7501('state=working:x=' + 'a'.repeat(4097 - base), end);
    assert.deepEqual(scan(over, r7501('state=idle')), [drop('oversize'), report('idle')]);
  }
  assert.deepEqual(scan(`${ESC}]7501;state=working:x=` + 'a'.repeat(1 << 20), r7501('state=idle')).at(-1), report('idle'), 'unterminated 1 MiB: bounded, recovers');
});

test('an unterminated report is aborted by a new ESC, which is read again as a new escape', () => {
  assert.deepEqual(scan(`${ESC}]7501;state=working`, r7501('state=idle')), [drop('aborted'), report('idle')]);
  assert.deepEqual(scan(`${ESC}]7501;state=working${ESC}c`), [drop('aborted'), RESET]);
});

test('code review M-1: an unterminated DCS, SOS, PM or APC never hides a later reset or report', () => {
  for (const open of ['P', 'X', '^', '_']) {
    assert.deepEqual(scan(`${ESC}${open}junk`, `${ESC}c`, r7501('state=idle')), [RESET, report('idle')], open);
    assert.deepEqual(scan(`${ESC}${open}junk${ST}`, r7501('state=working')), [report('working')], `${open} ended by ST`);
  }
});

test('CAN and SUB abort a report', () => {
  for (const c of ['\x18', '\x1a']) {
    assert.deepEqual(scan(`${ESC}]7501;state=working${c}`, r7501('state=idle')), [drop('aborted'), report('idle')], JSON.stringify(c));
    assert.deepEqual(scan(`${ESC}]7501;state=wor${c}king${BEL}`), [drop('aborted')], 'the rest after the abort is text');
  }
});

test('a malformed pair is skipped and the rest kept', () => {
  assert.deepEqual(scan(r7501('noequals:state=blocked:=v:UPPER=x:kind=permission:k=a!b:' + 'k'.repeat(17) + '=v')), [report('blocked', 'permission')]);
});

test('unknown keys are ignored (none selects a session); a repeated key: the last wins', () => {
  assert.deepEqual(scan(r7501('foo=bar:sid=00000000-0000-4000-8000-0000000f1199:pid=1:app=x:state=working')), [report('working')]);
  assert.deepEqual(scan(r7501('state=working:state=idle')), [report('idle')]);
  assert.deepEqual(scan(r7501('state=blocked:kind=question:kind=auth')), [report('blocked', 'auth')]);
});

test('a missing or unrecognised state is unknown, never a guess', () => {
  for (const body of ['kind=permission', 'state=sleeping', 'state=Working', 'state=', 'progress=50'])
    assert.deepEqual(scan(r7501(body)), [report('unknown')], body);
});

test('kind only with blocked; an unknown kind is null', () => {
  assert.deepEqual(scan(r7501('state=working:kind=permission')), [report('working')]);
  assert.deepEqual(scan(r7501('state=blocked:kind=other')), [report('blocked')]);
  assert.deepEqual(scan(r7501('state=blocked')), [report('blocked')]);
  for (const kind of ['permission', 'question', 'auth']) assert.deepEqual(scan(r7501(`state=blocked:kind=${kind}`)), [report('blocked', kind)]);
});

test('a report with id is a child record and dropped; a child clear never resets (review L6)', () => {
  assert.deepEqual(scan(r7501('state=working:id=1')), [drop('child')]);
  assert.deepEqual(scan(r7501('state=clear:id=7')), [drop('child')]);
});

test('state=clear without id is a reset', () => {
  assert.deepEqual(scan(r7501('state=clear')), [RESET]);
});

test('probe forms are probes, never reports', () => {
  assert.deepEqual(scan(r7501('?')), [PROBE]);
  assert.deepEqual(scan(r7501('?', ST)), [PROBE]);
  assert.deepEqual(scan(r7501('?:states=idle,working')), [{ t: 'probe', exact: false } as ScanEvent], 'a probe, but not the exact form D-A-15 answers');
});

test('a control character or non-ASCII in the body is malformed', () => {
  for (const body of ['state=wo\x01rking', 'state=working\t', 'state=w\xf6rking', 'state=working:msg=\xe9'])
    assert.deepEqual(scan(r7501(body)), [drop('malformed')], JSON.stringify(body));
});

test('only OSC number exactly 7501: 07501, 75010 and 750 are skipped', () => {
  for (const n of ['07501', '75010', '750']) assert.deepEqual(scan(osc(`${n};state=working`), r7501('state=idle')), [report('idle')], n);
});

test('16 pairs are accepted; more are dropped', () => {
  const pairs = (n: number) => ['state=working', ...Array.from({ length: n - 1 }, () => 'x=1')].join(':');
  assert.deepEqual(scan(r7501(pairs(16))), [report('working')]);
  const over = scan(r7501(pairs(17)));
  assert.equal(over.length, 1);
  assert.equal(over[0]!.t, 'drop');
});

test('DECSTR is not a reset; RIS is', () => {
  assert.deepEqual(scan(`${ESC}[!p`), []);
  assert.deepEqual(scan(`${ESC}c`), [RESET]);
});

test('an empty body or a missing ; is malformed (review L6)', () => {
  assert.deepEqual(scan(osc('7501')), [drop('malformed')]);
  assert.deepEqual(scan(osc('7501;')), [drop('malformed')]);
});

test('C1 framing (U+009D ... U+009C) is not parsed; U+009C inside an ESC ] body is malformed (review L2)', () => {
  assert.deepEqual(scan('\x9d7501;state=working\x9c'), []);
  assert.deepEqual(scan(`${ESC}]7501;state=working\x9c${BEL}`), [drop('malformed')]);
});

test('the scanner never throws and recovers on arbitrary input', () => {
  let x = 7;
  const rnd = () => (x = (x * 1103515245 + 12345) % 2147483648);
  const alphabet = [ESC, ']', '7501;', 'state=', 'working', ':', '=', BEL, '\\', '\x18', 'P', '_', 'c', '\x9c', 'a'];
  const s = createScanner();
  for (let i = 0; i < 2000; i++) {
    const chunk = Array.from({ length: rnd() % 64 }, () => alphabet[rnd() % alphabet.length]).join('');
    assert.doesNotThrow(() => s.push(chunk));
  }
  assert.deepEqual(s.push(ST + '\x18' + r7501('state=idle')).at(-1), report('idle'), 'recovers after noise');
});
