// XAIBO-PROD-689 (V1A-T03b; design §6.15.1, §6.15.2; T03a review M6; T03b design review M1-M4, L14): the terminal panel of an open session.
// xterm 6 DOM renderer with addon-fit and addon-unicode11 (D-A-02); output is terminal text only: no links, clipboard, window ops or palette
// changes from the program. All logic (replay, input gate, SGR, words) is in terminal-model.ts; this file wires xterm and React to it.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import '@xterm/xterm/css/xterm.css';
import { Icon } from '../status/StatusBadge.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { visible } from '../text.ts';
import { bufferText, createAnnouncer, dragHeight, roomFor, TERM_INITIAL, TERM_MIN, terminalLine, termHeightKey } from './terminal-a11y.ts';
import { createTerminalController, isLeaveChord, oscColourSet, ownershipText, parsePtyList, pickTerminal, parsePtyMessage, parseReplay, processText, sanitizePaste, xtermTheme, type PtyApi, type PtyInfo, type PtyMessage, type TerminalController } from './terminal-model.ts';

const HELP = 'Command+Escape leaves terminal input';
const OSC_COLOURS = [4, 10, 11, 12, 104, 110, 111, 112];
type Reply = { ok?: boolean; replay?: unknown; terminals?: unknown; result?: unknown } | null;
const call = async (request: object): Promise<Reply> => { try { return (await window.xaibo?.pty?.(request) ?? null) as Reply; } catch { return null; } };
const api: PtyApi = {
  attach: async (handle) => { const r = await call({ op: 'attach', handle }); return r?.ok ? parseReplay(r.replay) : null; },
  write: (handle, data) => call({ op: 'write', handle, data }),
  resize: (handle, cols, rows) => call({ op: 'resize', handle, cols, rows }),
  ack: (handle, n) => { void call({ op: 'ack', handle, n }); },
};
/** Main's terminal messages, validated; returns the unsubscribe. */
const listen = (fn: (m: PtyMessage) => void) => window.xaibo?.onPty?.((raw) => { const m = parsePtyMessage(raw); if (m) fn(m); }) ?? (() => {});

/** The first terminal main lists that matches, kept current on every change. */
function useTerminal(match: (t: PtyInfo) => boolean, dep: unknown): PtyInfo | null {
  const [info, setInfo] = useState<PtyInfo | null>(null);
  useEffect(() => {
    let live = true;
    const read = async () => { const r = await call({ op: 'list' }); if (live) setInfo(pickTerminal(parsePtyList(r?.ok ? r.terminals : null), match)); };
    void read();
    const off = listen((m) => { if ('changed' in m) void read(); });
    return () => { live = false; off(); };
  }, [dep]);
  return info;
}
/** The terminal main bound to this session row, if any (T07's embedded launch binding; E2E also uses the test route). */
export const useSessionTerminal = (row: number): PtyInfo | null => useTerminal((t) => t.session === row, row);
/** T07 review H1: every terminal main lists (a running embedded terminal whose launch row is gone stays reachable). */
export function useTerminalList(): PtyInfo[] {
  const [list, setList] = useState<PtyInfo[]>([]);
  useEffect(() => {
    let live = true;
    const read = async () => { const r = await call({ op: 'list' }); if (live) setList(parsePtyList(r?.ok ? r.terminals : null)); };
    void read();
    const off = listen((m) => { if ('changed' in m) void read(); });
    return () => { live = false; off(); };
  }, []);
  return list;
}
/** XAIBO-PROD-699: the embedded terminal of a provisional launch row (unbound until session evidence arrives). */
export const useLaunchTerminal = (key: string | null): PtyInfo | null => useTerminal((t) => key !== null && t.launch === key, key);

/** Design §6.15.1 heading and output; Hide collapses to the heading row and never stops the PTY. XAIBO-PROD-690: the Resize terminal
 *  separator and Accessible output (§6.15.2). */
export function TerminalPanel({ info, focusHeading, onFocused, inert }: { info: PtyInfo; focusHeading?: boolean; onFocused?: () => void; inert?: boolean }) {
  const [hidden, setHidden] = useState(false);
  const [inputOpen, setInputOpen] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [note, setNote] = useState('');
  const [ending, setEnding] = useState(false);
  const [height, setHeight] = useState(TERM_INITIAL);
  const [accessible, setAccessible] = useState(false);
  const [shown, setShown] = useState('');
  const [message, setMessage] = useState('');
  const [paused, setPaused] = useState(false);
  const [draft, setDraft] = useState('');
  const enterRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const plainRef = useRef<HTMLPreElement>(null);
  const termRef = useRef<{ focus(): void; send(data: string): void; snapshot(): string } | null>(null);
  const restore = useRef<'toggle' | null>(null);
  const announcer = useRef(createAnnouncer()).current;
  const accessibleRef = useRef(accessible);
  accessibleRef.current = accessible;
  const running = info.running && !info.exit;
  useEffect(() => { if (focusHeading) { headRef.current?.focus(); onFocused?.(); } }, [focusHeading]); // Show terminal from another section
  useEffect(() => { if (restore.current === 'toggle') { restore.current = null; toggleRef.current?.focus(); } }, [hidden]);
  const end = async () => {
    if (!running || ending) return;
    setEnding(true);
    const r = await call({ op: 'end', handle: info.handle });
    setEnding(false);
    if (r?.ok && r.result === 'failed') setNote('Terminal not ended — processes may remain');
    else if (!r?.ok) setNote('Terminal not ended — try again');
    else setNote('');
  };
  const onWrite = () => {
    if (!accessibleRef.current) return;
    announcer.output();
    setMessage(announcer.message());
  };
  const readLatest = () => {
    setShown(termRef.current?.snapshot() ?? '');
    announcer.read();
    setMessage('');
    requestAnimationFrame(() => { const el = plainRef.current; if (el) el.scrollTop = el.scrollHeight; }); // focus stays on the button
  };
  /** §6.15.1: the room End may take keeps 80 px of transcript body. */
  const room = () => roomFor(height, document.getElementById('session-section-body')?.clientHeight ?? 0);
  // code review 3: the separator's maximum follows the transcript body's size (End itself always measures fresh)
  const [roomNow, setRoomNow] = useState(TERM_INITIAL);
  useEffect(() => {
    const body = document.getElementById('session-section-body');
    const update = () => setRoomNow(roomFor(height, body?.clientHeight ?? 0));
    update();
    if (!body) return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(body);
    return () => ro.disconnect();
  }, [height]);
  const drag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return; // code review 6: the primary button only, and no text selection while dragging
    e.preventDefault();
    const el = e.currentTarget;
    const y0 = e.clientY; const h0 = height; const max = room();
    el.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => setHeight(dragHeight(h0, y0, m.clientY, max));
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const send = () => { if (!inputOpen || !draft) return; termRef.current?.send(terminalLine(draft)); setDraft(''); }; // code review 1: sanitized like a paste
  const leave = (e: ReactKeyboardEvent) => { if (isLeaveChord({ ...e, type: 'keydown' })) { e.preventDefault(); enterRef.current?.focus(); } };
  return (
    <section className="x-term" aria-labelledby="x-term-heading" inert={inert}>
      {hidden ? null : (
        <div className="x-term-sep" role="separator" aria-orientation="horizontal" aria-label="Resize terminal" tabIndex={0}
          aria-valuenow={height} aria-valuemin={TERM_MIN} aria-valuemax={Math.max(height, roomNow)} aria-valuetext={`${height} pixels`} title="Resize terminal"
          onKeyDown={(e) => { const next = termHeightKey(height, e.key, room()); if (next !== null) { e.preventDefault(); setHeight(next); } }} onPointerDown={drag} />
      )}
      <div className="x-term-head">
        <h2 id="x-term-heading" ref={headRef} tabIndex={-1}>Terminal</h2>
        <span className="x-term-title" id="x-term-title">{visible(info.title)}</span>
        <span className="x-term-fact" data-field="terminal-ownership">{ownershipText(info.authority, info.running && !info.exit)}</span>
        <span className="x-term-fact" data-field="terminal-process">{processText(info.running, info.exit)}</span>
        <span className="x-term-tools">
          {hidden ? null : (
            <>
              <IconButton ref={enterRef} icon="terminal" label="Enter terminal" className="x-term-btn" aria-describedby="x-term-help"
                aria-disabled={!inputOpen || undefined} onClick={() => { if (inputOpen) { if (accessible) inputRef.current?.focus(); else termRef.current?.focus(); } }} />
              <IconButton icon="accessibility" label="Accessible output" className="x-term-btn" aria-pressed={accessible}
                onClick={() => { if (!accessible) setShown(termRef.current?.snapshot() ?? ''); announcer.read(); setMessage(''); setAccessible(!accessible); }} /* code review 5: nothing stale left in the status */ />
            </>
          )}
          <IconButton ref={toggleRef} icon={hidden ? 'panel-open' : 'panel-close'} label={hidden ? 'Show terminal' : 'Hide terminal'} className="x-term-btn"
            aria-expanded={!hidden} onClick={() => { restore.current = 'toggle'; setHidden((h) => !h); }} />
          <button type="button" className="x-btn x-btn-quiet x-term-btn x-term-end" aria-label="End terminal" title="End terminal" aria-disabled={!running || ending || undefined}
            onClick={() => void end()}><Icon id="stop" />End</button>
        </span>
        {hidden ? null : <span className="x-term-help" id="x-term-help">{HELP}</span>}
        <span className="x-action-note" aria-live="polite">{note}</span>
      </div>
      {hidden ? null : (
        <>
          {truncated ? <p className="x-term-truncated">Earlier output truncated</p> : null}
          {accessible ? (
            <div className="x-term-a11y">
              <div className="x-term-a11y-tools">
                <button type="button" className="x-btn x-btn-quiet x-term-btn" onClick={readLatest}>Read latest output</button>
                <button type="button" className="x-btn x-btn-quiet x-term-btn" aria-pressed={paused}
                  onClick={() => { announcer.pause(!paused); setPaused(!paused); setMessage(announcer.message()); }}>Pause announcements</button>
              </div>
              <pre className="x-term-plain" ref={plainRef} role="region" aria-label="Terminal output" tabIndex={0} style={{ height }}>{shown}</pre>
              <div className="x-term-send">
                <label htmlFor="x-term-input">Terminal input</label>
                <input id="x-term-input" ref={inputRef} type="text" value={draft} autoComplete="off" spellCheck={false} aria-describedby="x-term-help x-term-title"
                  readOnly={!inputOpen} aria-disabled={!inputOpen || undefined} onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { leave(e); if (e.key === 'Enter') { e.preventDefault(); send(); } }} />
                <button type="button" className="x-btn x-btn-quiet x-term-btn" aria-disabled={!inputOpen || !draft || undefined} onClick={send}>Send to terminal</button>
              </div>
            </div>
          ) : null}
          <TerminalView info={info} termRef={termRef} enterRef={enterRef} height={height} hiddenView={accessible} onWrite={onWrite}
            onState={(c) => { setInputOpen(c.state().inputOpen); setTruncated(c.state().truncated); }} />
        </>
      )}
      <p className="x-sr-only" aria-live="polite" data-field="terminal-announce">{message}</p>
    </section>
  );
}

function TerminalView({ info, termRef, enterRef, onState, onWrite, height, hiddenView }: { info: PtyInfo; termRef: { current: { focus(): void; send(data: string): void; snapshot(): string } | null };
  enterRef: { current: HTMLButtonElement | null }; onState: (c: TerminalController) => void; onWrite: () => void; height: number; hiddenView: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const ctl = useRef<TerminalController | null>(null);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
  const onWriteRef = useRef(onWrite);
  onWriteRef.current = onWrite;
  const [unicode, setUnicode] = useState('');
  useEffect(() => {
    const el = host.current!;
    const css = getComputedStyle(document.documentElement);
    const term = new Terminal({
      scrollback: 5_000, allowProposedApi: true /* term.unicode only */, windowOptions: {}, linkHandler: { activate: () => {} } /* links stay inert text */,
      drawBoldTextInBrightColors: false, fontWeightBold: '600', cursorBlink: false, cursorStyle: 'block', logLevel: 'off',
      fontFamily: css.getPropertyValue('--x-font-mono').trim() || 'monospace', fontSize: 14, lineHeight: 22 / 14,
      theme: xtermTheme((n) => css.getPropertyValue(n).trim()),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    setUnicode(term.unicode.activeVersion);
    for (const id of OSC_COLOURS) term.parser.registerOscHandler(id, (data) => oscColourSet(id, data));
    term.open(el);
    if (term.textarea) term.textarea.tabIndex = -1; // input focus is opt-in through Enter terminal, never a Tab stop of its own (§6.15.1)
    const c = createTerminalController({
      handle: info.handle, api, onChange: () => onStateRef.current(c),
      term: { get cols() { return term.cols; }, get rows() { return term.rows; }, write: (d, done, live) => term.write(d, () => { done(); if (live) onWriteRef.current(); }), resize: (cols, rows) => term.resize(cols, rows), fit: () => { try { fit.fit(); } catch { /* hidden */ } } },
    });
    ctl.current = c;
    const snapshot = () => { // XAIBO-PROD-690: Accessible output reads the interpreted buffer (accurate for full-screen TUIs too)
      const b = term.buffer.active;
      const rows: { text: string; wrapped: boolean }[] = [];
      for (let i = 0; i < b.length; i++) { const l = b.getLine(i); if (l) rows.push({ text: l.translateToString(true), wrapped: l.isWrapped }); }
      return bufferText(rows);
    };
    termRef.current = { focus: () => term.focus(), send: (d) => c.input(d, true), snapshot };
    c.setInfo(info);
    // code review 2: data xterm produces inside a key event or our paste is the owner's (held during a re-attach); the rest, query
    // replies included, is never held. ponytail: IME text committed after compositionend arrives outside that window and is dropped
    // during a re-attach (only then); hold it too if owners report lost composed input
    let owner = false;
    const subs = [
      term.onData((d) => c.input(d, owner)), // gated in the controller (M6, authority, exit)
      term.onResize(({ cols, rows }) => c.resize(cols, rows)),
    ];
    term.attachCustomKeyEventHandler((e) => {
      if (isLeaveChord(e)) { e.preventDefault(); enterRef.current?.focus(); return false; }
      // fix re-review 1: a microtask, not a timer: xterm parses queued writes in timer slices, whose query replies are not the owner's
      owner = true; queueMicrotask(() => { owner = false; });
      return true;
    });
    // review M1: the owner's paste loses ESC/CSI before xterm wraps it in bracketed paste
    const paste = (e: ClipboardEvent) => { e.preventDefault(); e.stopImmediatePropagation(); const t = e.clipboardData?.getData('text/plain') ?? ''; if (t) { owner = true; term.paste(sanitizePaste(t)); owner = false; } };
    el.addEventListener('paste', paste, true);
    const stopKeys = (e: KeyboardEvent) => e.stopPropagation(); // Xaibo shortcuts never take agent keystrokes
    el.addEventListener('keydown', stopKeys);
    const ro = new ResizeObserver(() => { if (c.fitAllowed() && el.clientWidth > 0 && el.clientHeight > 0) { try { fit.fit(); } catch { /* hidden */ } } });
    ro.observe(el);
    const off = listen((m) => c.onMessage(m));
    void c.attach();
    return () => { off(); ro.disconnect(); el.removeEventListener('paste', paste, true); el.removeEventListener('keydown', stopKeys); for (const s of subs) s.dispose(); c.dispose(); termRef.current = null; ctl.current = null; term.dispose(); };
    // a new handle is a new terminal; info changes go through setInfo below
  }, [info.handle]);
  useEffect(() => { ctl.current?.setInfo(info); }, [info.running, info.authority, info.cols, info.rows, info.exit]);
  return <div className="x-term-out" ref={host} data-unicode={unicode} hidden={hiddenView} style={{ height }} />;
}



