// XAIBO-PROD-690 (V1A-T03c; design §6.15.1, §6.15.2; D-A-06): the terminal panel's accessible output and resize logic, free of React so
// node:test covers it.
import { visibleBlock } from '../text.ts';
import { sanitizePaste } from './terminal-model.ts';

export const TERM_INITIAL = 160;
export const TERM_MIN = 80;
const TERM_STEP = 16; // XAIBO-PROD-719 (cleanup B #23): file-local, as are TRANSCRIPT_MIN and clampHeight
const TRANSCRIPT_MIN = 80; // End keeps this much transcript body
export const ANNOUNCE = 'New terminal output available';

const clampHeight = (h: number, max: number) => Math.max(TERM_MIN, Math.min(h, max));
/** Focused separator keys (§6.15.1): Up/Down by 16 px, Home to the minimum, End to the room left; null for any other key. */
export function termHeightKey(h: number, key: string, max: number): number | null {
  switch (key) {
    case 'ArrowUp': return clampHeight(h + TERM_STEP, max);
    case 'ArrowDown': return clampHeight(h - TERM_STEP, max);
    case 'Home': return TERM_MIN;
    case 'End': return clampHeight(max, max);
    default: return null;
  }
}
/** The most End may take: the transcript body's slack over 80 px; when the pane already scrolls (a squeezed body) never less than the
 *  initial height, so End never shrinks the terminal. */
export const roomFor = (h: number, body: number) => Math.max(TERM_INITIAL, h + Math.max(0, body - TRANSCRIPT_MIN));
/** Pointer drag on the separator above the terminal: moving up grows it. */
export const dragHeight = (h0: number, y0: number, y: number, max: number) => clampHeight(h0 + (y0 - y), max);

/** Accessible output text from xterm's buffer rows (escapes already interpreted, the same 5,000-line scrollback as the terminal view):
 *  wrapped rows join their line, trailing blank rows go, controls and bidi marks show visibly (§6.3). */
export function bufferText(rows: { text: string; wrapped: boolean }[]): string {
  const lines: string[] = [];
  for (const r of rows) {
    if (r.wrapped && lines.length) lines[lines.length - 1] += r.text;
    else lines.push(r.text);
  }
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map((l) => visibleBlock(l)).join('\n');
}

/** Send to terminal: the field's text, sanitized like a paste (ESC and C1 CSI removed), then Enter. Bytes to the PTY, not a prompt. */
export const terminalLine = (draft: string) => `${sanitizePaste(draft)}\r`;

/** One polite announcement until read (§6.15.2); Pause silences it without losing that there is something new. */
export function createAnnouncer() {
  let unread = false;
  let paused = false;
  return {
    output() { unread = true; },
    read() { unread = false; },
    pause(on: boolean) { paused = on; },
    message: () => (unread && !paused ? ANNOUNCE : ''),
    unread: () => unread,
    paused: () => paused,
  };
}
