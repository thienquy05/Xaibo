// S2 spike renderer: one xterm for the active PTY; window.s2 exposes read-only hooks for the checklist.
/* global Terminal, FitAddon, Unicode11Addon */
'use strict';
const s2 = { ready: false, active: 0, cols: 0, rows: 0, exits: [], csp: [], lastSeq: new Map() };
window.s2 = s2;
document.addEventListener('securitypolicyviolation', (e) => s2.csp.push(`${e.violatedDirective} ${e.blockedURI}`));
const term = new Terminal({ scrollback: 5000, fontFamily: 'Menlo, monospace', fontSize: 13, allowProposedApi: true }); // spike: read term.unicode only
const fit = new FitAddon.FitAddon();
term.loadAddon(fit);
term.loadAddon(new Unicode11Addon.Unicode11Addon()); // owner-approved 2026-12-01 (D-A-02): wcwidth-style emoji widths
term.unicode.activeVersion = '11';
term.open(document.getElementById('t'));
fit.fit();
s2.cols = term.cols; s2.rows = term.rows;
s2.unicode = { active: term.unicode.activeVersion, versions: term.unicode.versions };
s2.text = () => { const b = term.buffer.active; const out = []; for (let i = 0; i < b.length; i++) out.push(b.getLine(i).translateToString(true)); return out.join('\n'); };
s2.width = (ch) => {
  const b = term.buffer.active;
  for (let y = 0; y < b.length; y++) { const l = b.getLine(y); for (let x = 0; x < l.length; x++) { const c = l.getCell(x); if (c && c.getChars() === ch) return c.getWidth(); } }
  return null;
};
s2.layout = () => {
  const rows = [...document.querySelectorAll('.xterm-rows > div')];
  const cellHeight = term._core._renderService.dimensions.css.cell.height;
  return { rows: term.rows, cellHeight, rowHeights: [...new Set(rows.map((r) => r.getBoundingClientRect().height))] };
};
window.pty.onData((m) => {
  if (m.id !== s2.active) return;
  if (m.seq <= (s2.lastSeq.get(m.id) || 0)) return; // already in the replay
  s2.lastSeq.set(m.id, m.seq);
  term.write(m.data);
});
window.pty.onExit((m) => { s2.exits.push({ id: m.id, exitCode: m.exitCode }); if (m.id === s2.active) term.write('\r\n[process exited ' + m.exitCode + ']\r\n'); });
term.onData((d) => { if (s2.active) window.pty.input(s2.active, d); });
term.onResize(({ cols, rows }) => { s2.cols = cols; s2.rows = rows; if (s2.active) window.pty.resize(s2.active, cols, rows); });
new ResizeObserver(() => fit.fit()).observe(document.getElementById('t'));
(async () => {
  const lives = await window.pty.attach();
  if (lives.length) {
    const l = lives[0];
    s2.active = l.id;
    s2.lastSeq.set(l.id, l.seq);
    if (l.truncated) term.write('[earlier output truncated]\r\n');
    term.write(l.data);
    window.pty.resize(l.id, term.cols, term.rows);
  } else {
    s2.active = await window.pty.spawn(term.cols, term.rows);
  }
  s2.ready = true;
})();
