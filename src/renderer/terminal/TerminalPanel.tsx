// XAIBO-PROD-689 (V1A-T03b; design §6.15.1, §6.15.2; T03a review M6; T03b design review M1-M4, L14): the terminal panel of an open session.
// xterm 6 DOM renderer with addon-fit and addon-unicode11 (D-A-02); output is terminal text only: no links, clipboard, window ops or palette
// changes from the program. All logic (replay, input gate, SGR, words) is in terminal-model.ts; this file wires xterm and React to it.
import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import '@xterm/xterm/css/xterm.css';
import { Icon } from '../status/StatusBadge.tsx';
import { visible } from '../text.ts';
import { createTerminalController, isLeaveChord, oscColourSet, ownershipText, parsePtyList, parsePtyMessage, parseReplay, processText, sanitizePaste, xtermTheme, type PtyApi, type PtyInfo, type PtyMessage, type TerminalController } from './terminal-model.ts';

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

/** The terminal main bound to this session row, if any (T04/T07 produce the binding; E2E uses the test route). */
export function useSessionTerminal(row: number): PtyInfo | null {
  const [info, setInfo] = useState<PtyInfo | null>(null);
  useEffect(() => {
    let live = true;
    const read = async () => { const r = await call({ op: 'list' }); if (live) setInfo(parsePtyList(r?.ok ? r.terminals : null).find((t) => t.session === row) ?? null); };
    void read();
    const off = listen((m) => { if ('changed' in m) void read(); });
    return () => { live = false; off(); };
  }, [row]);
  return info;
}

/** Design §6.15.1 heading and output; Hide collapses to the heading row and never stops the PTY. */
export function TerminalPanel({ info, focusHeading, onFocused, inert }: { info: PtyInfo; focusHeading?: boolean; onFocused?: () => void; inert?: boolean }) {
  const [hidden, setHidden] = useState(false);
  const [inputOpen, setInputOpen] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [note, setNote] = useState('');
  const [ending, setEnding] = useState(false);
  const enterRef = useRef<HTMLButtonElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const termRef = useRef<{ focus(): void } | null>(null);
  const restore = useRef<'toggle' | null>(null);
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
  return (
    <section className="x-term" aria-labelledby="x-term-heading" inert={inert}>
      <div className="x-term-head">
        <h2 id="x-term-heading" ref={headRef} tabIndex={-1}>Terminal</h2>
        <span className="x-term-title">{visible(info.title)}</span>
        <span className="x-term-fact" data-field="terminal-ownership">{ownershipText(info.authority)}</span>
        <span className="x-term-fact" data-field="terminal-process">{processText(info.running, info.exit)}</span>
        <span className="x-term-tools">
          {hidden ? null : (
            <button type="button" ref={enterRef} className="x-btn x-btn-quiet x-icon-btn x-term-btn" aria-label="Enter terminal" title="Enter terminal" aria-describedby="x-term-help"
              aria-disabled={!inputOpen || undefined} onClick={() => { if (inputOpen) termRef.current?.focus(); }}><Icon id="external" /></button>
          )}
          <button type="button" ref={toggleRef} className="x-btn x-btn-quiet x-icon-btn x-term-btn" aria-label={hidden ? 'Show terminal' : 'Hide terminal'} title={hidden ? 'Show terminal' : 'Hide terminal'}
            aria-expanded={!hidden} onClick={() => { restore.current = 'toggle'; setHidden((h) => !h); }}><span className={hidden ? 'x-term-up' : 'x-term-down'}><Icon id="chevron" /></span></button>
          <button type="button" className="x-btn x-btn-quiet x-term-btn x-term-end" aria-label="End terminal" title="End terminal" aria-disabled={!running || ending || undefined}
            onClick={() => void end()}><Icon id="ended" />End</button>
        </span>
        {hidden ? null : <span className="x-term-help" id="x-term-help">{HELP}</span>}
        <span className="x-action-note" aria-live="polite">{note}</span>
      </div>
      {hidden ? null : (
        <>
          {truncated ? <p className="x-term-truncated">Earlier output truncated</p> : null}
          <TerminalView info={info} termRef={termRef} enterRef={enterRef} onState={(c) => { setInputOpen(c.state().inputOpen); setTruncated(c.state().truncated); }} />
        </>
      )}
    </section>
  );
}

function TerminalView({ info, termRef, enterRef, onState }: { info: PtyInfo; termRef: { current: { focus(): void } | null }; enterRef: { current: HTMLButtonElement | null }; onState: (c: TerminalController) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const ctl = useRef<TerminalController | null>(null);
  const onStateRef = useRef(onState);
  onStateRef.current = onState;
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
    const c = createTerminalController({
      handle: info.handle, api, onChange: () => onStateRef.current(c),
      term: { get cols() { return term.cols; }, get rows() { return term.rows; }, write: (d, done) => term.write(d, done), resize: (cols, rows) => term.resize(cols, rows), fit: () => { try { fit.fit(); } catch { /* hidden */ } } },
    });
    ctl.current = c;
    termRef.current = { focus: () => term.focus() };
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
  return <div className="x-term-out" ref={host} data-unicode={unicode} />;
}



