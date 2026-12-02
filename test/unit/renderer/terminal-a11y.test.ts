// XAIBO-PROD-690 (V1A-T03c; design §6.15.1, §6.15.2; D-A-06): the terminal panel's accessible output and resize logic, free of React.
// Accessible output reads xterm's own buffer (escapes already interpreted, same 5,000-line scrollback): wrapped rows joined, controls and
// bidi marks shown visibly. One polite announcement until read, pausable. Separator heights and the room End may take.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANNOUNCE, bufferText, createAnnouncer, dragHeight, roomFor, TERM_INITIAL, TERM_MIN, terminalLine, termHeightKey } from '../../../src/renderer/terminal/terminal-a11y.ts';

const BS = String.fromCharCode(92); // a literal backslash

test('buffer text: wrapped rows join their line, trailing blank rows go, bidi marks and stray controls show visibly (§6.3)', () => {
  assert.equal(bufferText([{ text: 'sh-3.2$ printf one', wrapped: false }, { text: ' two', wrapped: true }, { text: 'one two', wrapped: false }, { text: '', wrapped: false }, { text: '', wrapped: false }]),
    'sh-3.2$ printf one two\none two');
  assert.equal(bufferText([{ text: 'x' + String.fromCharCode(0x202e) + 'y', wrapped: false }, { text: 'a' + String.fromCharCode(0x85) + 'b\tc', wrapped: false }]), `x${BS}u202Ey\na${BS}x85b\tc`);
  assert.equal(bufferText([]), '');
  assert.equal(bufferText([{ text: '', wrapped: false }, { text: 'after a blank', wrapped: false }]), '\nafter a blank');
});

test('announcer: one polite message until read; Pause silences it; nothing before output', () => {
  const a = createAnnouncer();
  assert.equal(a.message(), '');
  a.output();
  assert.equal(a.message(), ANNOUNCE);
  assert.equal(ANNOUNCE, 'New terminal output available');
  a.output();
  assert.equal(a.message(), ANNOUNCE);
  a.read();
  assert.equal(a.message(), '');
  assert.equal(a.unread(), false);
  a.pause(true);
  a.output();
  assert.equal(a.message(), '');
  assert.equal(a.unread(), true); // Read latest output still has something new
  a.pause(false);
  assert.equal(a.paused(), false);
});

test('separator: Up/Down by 16 px, Home to 80 px, End to the room left with 80 px of transcript; clamped; other keys ignored', () => {
  assert.equal(TERM_INITIAL, 160);
  assert.equal(TERM_MIN, 80);
  assert.equal(termHeightKey(160, 'ArrowUp', 400), 176);
  assert.equal(termHeightKey(160, 'ArrowDown', 400), 144);
  assert.equal(termHeightKey(160, 'Home', 400), 80);
  assert.equal(termHeightKey(160, 'End', 400), 400);
  assert.equal(termHeightKey(392, 'ArrowUp', 400), 400);
  assert.equal(termHeightKey(88, 'ArrowDown', 400), 80);
  assert.equal(termHeightKey(160, 'ArrowUp', 40), 80); // no room: the minimum stands
  assert.equal(termHeightKey(160, 'Tab', 400), null);
  assert.equal(termHeightKey(160, 'Enter', 400), null);
});

test('separator drag: moving up grows the terminal, down shrinks it, clamped to [80, max]', () => {
  assert.equal(dragHeight(160, 500, 450, 400), 210);
  assert.equal(dragHeight(160, 500, 560, 400), 100);
  assert.equal(dragHeight(160, 500, 0, 400), 400);
  assert.equal(dragHeight(160, 500, 900, 400), 80);
});

test('room for End: the slack over 80 px of transcript body, never below the initial 160 px when the pane already scrolls', () => {
  assert.equal(roomFor(160, 400), 480);
  assert.equal(roomFor(200, 80), 200);
  assert.equal(roomFor(80, 128), 160); // a squeezed transcript body (its 8rem minimum, the pane scrolls): End does not shrink the terminal
  assert.equal(roomFor(300, 50), 300);
});

test('Send to terminal: the line loses ESC and C1 CSI like a paste (review M1, code review 1) and ends with Enter', () => {
  assert.equal(terminalLine('echo a\x1b[201~b'), 'echo a[201~b\r');
  assert.equal(terminalLine('x\x9by'), 'xy\r');
  assert.equal(terminalLine('中文'), '中文\r');
});
