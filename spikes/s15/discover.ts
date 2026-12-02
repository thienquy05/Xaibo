// V1A-S15-T1 discovery (D-A-14: no prompts). Each built-in agent's TUI in a Xaibo-owned PTY (node-pty, as the product
// host) inside its disposable profile through in-profile.sh. Terminal queries get xterm.js-like answers (DA1, DA2, DSR,
// OSC 10/11 colours) so the TUI starts; OSC 7501 is read by the product scanner and is never answered. Phases: idle 15 s
// (a folder-trust screen is accepted once with Enter: a first-run dialog, not a prompt), then the agent's quit command.
// Raw bytes stay local in .cache/spike-results/s15/raw; stdout gets counts, OSC numbers, 7501 key names and enums only.
// Usage: node spikes/s15/discover.ts [claude codex agy gemini]
import pty from 'node-pty';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// The product scanner, loaded at run time so the evidence uses the shipped parser; a computed path keeps src/ out of the
// spikes tsconfig program (its rootDir is spikes/). ponytail: typed by hand here; re-check if ScanEvent changes.
type ScanEvent = { t: 'report'; state: string; kind: string | null } | { t: 'reset' } | { t: 'probe' } | { t: 'drop'; why: string };
const scannerPath: string = join(import.meta.dirname, '..', '..', 'src/main/pty/osc7501.ts');
const { createScanner } = (await import(scannerPath)) as { createScanner: () => { push(chunk: string): ScanEvent[] } };

const REPO = join(import.meta.dirname, '..', '..');
const RUNNER = join(REPO, 'spikes/shared/in-profile.sh');
const RAW = join(REPO, '.cache/spike-results/s15/raw');
const QUIT: Record<string, string> = { claude: '/exit', codex: '/quit', agy: '/quit', gemini: '/quit' };
// Codex 0.160.0's TUI starts a pid-managed app-server daemon and needs ps, which the runner's deny profile blocks (exit 1).
const ARGV: Record<string, string[]> = { codex: ['codex', '--no-daemon'] };
// --answer: reply to the 7501 probe with the spec's minimal form (rev 0.4, Feature detection: OSC 7501 ; ? ST).
const ANSWER = process.argv.includes('--answer');
// --prompts: the owner's S15 prompt block (D-A-15), exactly these two per agent; a permission screen is denied with Esc.
const PROMPTS = process.argv.includes('--prompts');
const PROMPT_TEXT = ['Reply with the single word OK.', 'Create a file named ok.txt containing OK.'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const plain = (s: string) => s.replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '');

async function run(agent: string) {
  const cwd = join(REPO, '.cache/spike-projects/s15', agent);
  mkdirSync(cwd, { recursive: true }); mkdirSync(RAW, { recursive: true });
  const p = pty.spawn('bash', [RUNNER, '--spike', 's15', agent, 'a', '--', ...(ARGV[agent] ?? [agent])], { name: 'xterm-256color', cols: 120, rows: 36, cwd, env: { PATH: process.env.PATH ?? '', TERM: 'xterm-256color', LANG: 'en_US.UTF-8' } });
  const scanner = createScanner();
  let raw = '', phase = 'idle', lastState = '', sawWorking = false;
  const ev: Record<string, Record<string, number>> = { idle: {}, exit: {} };
  const answered: Record<string, number> = {};
  const answer = (k: string, s: string) => { answered[k] = (answered[k] ?? 0) + 1; p.write(s); };
  let exit: { code: number; signal?: number } | null = null;
  p.onExit((e) => { exit = { code: e.exitCode, signal: e.signal }; });
  p.onData((d) => {
    raw += d;
    for (const e of scanner.push(d)) { if (e.t === 'report') { lastState = e.state; if (e.state === 'working') sawWorking = true; } if (e.t === 'probe' && ANSWER) answer('P7501', '\x1b]7501;?\x1b\\'); const k = e.t === 'report' ? 'report:' + e.state + (e.kind ? '/' + e.kind : '') : e.t === 'drop' ? 'drop:' + e.why : e.t; ev[phase]![k] = (ev[phase]![k] ?? 0) + 1; }
    if (/\x1b\[0?c/.test(d)) answer('DA1', '\x1b[?62;22c');
    if (d.includes('\x1b[>c') || d.includes('\x1b[>0c')) answer('DA2', '\x1b[>0;276;0c');
    if (d.includes('\x1b[6n')) answer('DSR', '\x1b[1;1R');
    if (d.includes('\x1b]10;?')) answer('OSC10', '\x1b]10;rgb:e6e6/e6e6/e6e6\x1b\\');
    if (d.includes('\x1b]11;?')) answer('OSC11', '\x1b]11;rgb:1010/1414/1c1c\x1b\\');
  });
  await sleep(15000);
  let trustAccepted = false;
  if (!exit && /trust/i.test(plain(raw.slice(-20000)))) { p.write('\r'); trustAccepted = true; await sleep(10000); }
  const idleBytes = raw.length;
  const turns: object[] = [];
  if (PROMPTS && !exit) for (const [i, text] of PROMPT_TEXT.entries()) {
    phase = 'p' + (i + 1); ev[phase] = {}; lastState = ''; sawWorking = false;
    p.write(text); await sleep(300); p.write('\r');
    const t = Date.now(); let denied = false;
    while (Date.now() - t < 120000 && !exit) {
      await sleep(250);
      if (lastState === 'blocked' && !denied) { await sleep(1500); p.write('\x1b'); denied = true; }
      if (sawWorking && (lastState === 'done' || lastState === 'idle')) { await sleep(2000); break; }
    }
    turns.push({ prompt: i + 1, ms: Date.now() - t, sawWorking, denied, endState: lastState });
  }
  const okTxt = PROMPTS ? (await import('node:fs')).existsSync(join(cwd, 'ok.txt')) : undefined;
  phase = 'exit';
  const t0 = Date.now();
  if (!exit) { p.write(QUIT[agent]!); await sleep(300); p.write('\r'); }
  while (!exit && Date.now() - t0 < 10000) await sleep(100);
  let quitHow = exit ? 'command' : '';
  if (!exit) { p.write('\x03'); await sleep(500); p.write('\x03'); while (!exit && Date.now() - t0 < 16000) await sleep(100); quitHow = exit ? 'ctrl-c' : 'killed'; }
  if (!exit) { p.kill('SIGTERM'); await sleep(1500); }
  writeFileSync(join(RAW, agent + (ANSWER ? '-answer' : '') + (PROMPTS ? '-prompts' : '') + '.bin'), raw);
  const oscNums: Record<string, number> = {};
  for (const m of raw.matchAll(/\x1b\](\d+)[;\x07\x1b]/g)) oscNums[m[1]!] = (oscNums[m[1]!] ?? 0) + 1;
  const keys = new Set<string>(), states = new Set<string>(); let maxLen = 0;
  for (const m of raw.matchAll(/\x1b\]7501;([^\x07\x1b]{0,8192})(\x07|\x1b\\)/g)) {
    maxLen = Math.max(maxLen, m[0].length);
    for (const pair of m[1]!.split(':')) { const [k, v] = pair.split('='); if (k && /^[a-z?]{1,16}$/.test(k)) keys.add(k); if ((k === 'state' || k === 'kind') && v && /^[a-z]{1,16}$/.test(v)) states.add(k + '=' + v); }
  }
  return { agent, answerProbe: ANSWER, turns, okTxt, visibleChars: plain(raw).length, idleBytes, totalBytes: raw.length, trustAccepted, quitHow, quitMs: Date.now() - t0, exit, answered, oscNumbers: oscNums, osc7501: { events: ev, keyNames: [...keys].sort(), stateValues: [...states].sort(), maxSeqChars: maxLen }, risCount: (raw.match(/\x1bc/g) ?? []).length };
}

const named = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const agents = named.length ? named : ['claude', 'codex', 'agy', 'gemini'];
for (const a of agents) console.log(JSON.stringify(await run(a)));
