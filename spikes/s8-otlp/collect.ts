// V1B-S8-T1 collection over the disposable profiles and the spike's own raw captures (design .handoff/s8-design.md).
//   init <agent>                         fresh raw root (refuses an earlier one: delete it after review), run token, candidates
//   prepare <agent> <slot> base|exporter rewrites the disposable profile config from its backup with the S8 keys; prints key NAMES
//   restore <agent> <slot>               puts the backed-up bytes back (or removes a file that did not exist) and checks them
//   mode <agent> <label> <mode> <failMs> switches the receiver to a start (label dir 0700) and marks its start
//   mark <agent> <label> <event> [code]  exit|end marks; wait <agent> <label> <drainMs> sleeps until the drain window ends
//   meta <agent> <label> <surface> <guard> <n>   start manifest: guard, versions from the last n versions.log lines
//   reduce                               evaluate() over every agent's captures -> evidence/s8.json; prints numberless rows
// Only sentinel-marked profiles under ~/.xaibo-spike-profiles are touched; an existing exporter stops prepare (EC-30). Raw
// stays in the git-ignored .cache; nothing here reads real agent stores, transcripts or credentials. No network.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { CHECKS, evaluate, MODES, SIGNALS, SURFACES, type Agent, type CaptureSet, type Mode, type Req, type Signal, type Start, type Surface } from './criteria.ts';

const REPO = join(import.meta.dirname, '..', '..');
const RAW = process.env.XAIBO_S8_RAW ?? join(REPO, '.cache', 'spike-results', 's8', 'raw'); // override: smoke tests only
const EVIDENCE = process.env.XAIBO_S8_EVIDENCE ?? join(import.meta.dirname, 'evidence', 's8.json');
const PROFILES = process.env.XAIBO_S8_PROFILES ?? join(homedir(), '.xaibo-spike-profiles');
// r2-D1: link checks start at a trusted ancestor (the repo for raw, home for the profiles; a test override's parent)
const RAW_BASE = process.env.XAIBO_S8_RAW ? dirname(RAW) : REPO, PROFILES_BASE = process.env.XAIBO_S8_PROFILES ? dirname(PROFILES) : homedir();
export const PROMPTS = ['Reply with the single word OK.', 'Read README.txt using a file-reading tool, then reply with the single word OK.'];
export const README_TEXT = 'synthetic readme canary for s8'; // run.sh writes it into the throwaway project; never allowed in a payload
const VERSION = /\d+\.\d+\.\d+(-[A-Za-z0-9.-]+)?/;
const CONFIG_ERROR = /error loading otel config|invalid OTLP|Could not create otel exporter|OTLP exporter.*(error|invalid)/i;
// console exporter records in agent.log, per signal (r1-13, r2-D10): the OTel JS console exporters' structured record shape
// (log records carry instrumentationScope and a body naming a Claude event; metrics carry a descriptor naming a Claude metric
// and dataPoints), never a bare name in an error line
const CONSOLE_SINK: Record<'logs' | 'metrics', (log: string) => boolean> = {
  logs: (l) => /instrumentationScope/.test(l) && /body:\s*'claude_code\.(api_request|api_error|user_prompt|tool_result|tool_decision)'/.test(l),
  metrics: (l) => /descriptor:\s*\{[\s\S]{0,400}?name:\s*'claude_code\.(token\.usage|cost\.usage|session\.count|active_time\.total|lines_of_code\.count)'/.test(l) && /dataPoints:/.test(l),
};
const FILE_CAP = 64 << 20;

function die(msg: string, code = 2): never { process.stderr.write('collect: ' + msg + '\n'); process.exit(code); }
const agentOk = (a: string): a is 'claude' | 'codex' => a === 'claude' || a === 'codex';
const labelOk = (l: string) => /^[a-z0-9-]{1,64}$/.test(l);
function rawOf(agent: string): string { const r = join(RAW, agent); noLinks(RAW_BASE, join(r, 'x')); return r; }
const mkdirPrivate = (d: string) => mkdirSync(d, { recursive: true, mode: 0o700 });
const writePrivate = (f: string, s: string) => writeFileSync(f, s, { mode: 0o600 });

/** A regular file whose realpath is inside root, at most cap bytes, else null (truncated flags an oversize file). */
export function readBounded(root: string, file: string, cap = FILE_CAP): { text: string | null; truncated: boolean } {
  try {
    const st = lstatSync(file);
    if (!st.isFile() || !realpathSync(file).startsWith(realpathSync(root) + sep)) return { text: null, truncated: false };
    if (st.size > cap) return { text: null, truncated: true };
    return { text: readFileSync(file, 'utf8'), truncated: false };
  } catch { return { text: null, truncated: false }; }
}

/** Every existing component from base down to target is a real directory or file, never a symbolic link (r1-1). */
export function noLinks(base: string, target: string): void {
  const rel = relative(base, target);
  if (rel.startsWith('..') || isAbsolute(rel)) die('a path escapes its root: refused', 3);
  let cur = base;
  for (const part of ['', ...rel.split(sep).filter(Boolean)]) {
    cur = part ? join(cur, part) : cur;
    let st;
    try { st = lstatSync(cur); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; die('a path component cannot be checked: refused', 3); }
    if (st.isSymbolicLink()) die('a symbolic link on the path (dangling too): refused', 3); // lstat: a dangling link is seen
  }
}

function profileOf(agent: string, slot: string): string {
  if (!/^[ab]$/.test(slot)) die('slot a or b');
  const p = join(PROFILES, agent + '-' + slot);
  noLinks(PROFILES_BASE, join(p, '.xaibo-temp-profile'));
  if (!existsSync(join(p, '.xaibo-temp-profile'))) die('not a disposable profile (no sentinel)', 3);
  return p;
}
function configFile(agent: 'claude' | 'codex', profile: string): string {
  const f = join(profile, 'home', agent === 'claude' ? '.claude/settings.json' : '.codex/config.toml');
  noLinks(profile, f); // checked again right before each write
  return f;
}

/** The S8 keys for one profile config (candidate syntax, UNVERIFIED until a live start delivers). Content switches stay unset: off by default. */
export function withOtel(agent: 'claude' | 'codex', original: string | null, endpoint: string, token: string, variant: 'base' | 'exporter'): { text: string; keys: string[] } {
  if (agent === 'claude') {
    let s: Record<string, unknown> = {};
    if (original) { try { s = JSON.parse(original) as Record<string, unknown>; } catch { throw new Error('the profile settings are not valid JSON: stop'); } } // r2-D6: never echo parser text
    const env = (typeof s.env === 'object' && s.env !== null ? s.env : {}) as Record<string, string>;
    if (Object.keys(env).some((k) => k.startsWith('OTEL_') || k === 'CLAUDE_CODE_ENABLE_TELEMETRY')) throw new Error('an exporter is already configured in this profile: stop (EC-30)');
    const both = variant === 'exporter' ? 'console,otlp' : 'otlp';
    // r1-4: no traces exporter (its beta switch and content are unconfirmed); content switches stay unset, verified off by the run
    const add = { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: both, OTEL_METRICS_EXPORTER: both,
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_ENDPOINT: endpoint, OTEL_EXPORTER_OTLP_HEADERS: 'x-xaibo-token=' + token };
    return { text: JSON.stringify({ ...s, env: { ...env, ...add } }, null, 2) + '\n', keys: Object.keys(add).map((k) => 'env.' + k) };
  }
  if (variant !== 'base') throw new Error('codex has no exporter variant (single exporter key): recorded not-run');
  if (original && /^\s*\[otel[\].]/m.test(original)) throw new Error('an [otel] table is already configured in this profile: stop (EC-30)');
  const sink = (path: string) => '{ otlp-http = { endpoint = "' + endpoint + path + '", protocol = "json", headers = { "x-xaibo-token" = "' + token + '" } } }';
  const block = ['', '# xaibo-s8 begin (spike only; restored after the run)', '[otel]', 'log_user_prompt = false', 'exporter = ' + sink('/v1/logs'),
    'metrics_exporter = ' + sink('/v1/metrics'), '# xaibo-s8 end', ''].join('\n'); // r1-4: no guessed trace key
  return { text: (original ?? '') + block, keys: ['otel.log_user_prompt', 'otel.exporter', 'otel.metrics_exporter'] };
}

function prepare(agent: 'claude' | 'codex', slot: string, variant: 'base' | 'exporter') {
  const profile = profileOf(agent, slot), file = configFile(agent, profile), raw = rawOf(agent), backup = join(raw, 'config-backup.json');
  const secret = JSON.parse(readFileSync(join(raw, 'secret.json'), 'utf8')) as { token: string };
  const ep = JSON.parse(readFileSync(join(raw, 'endpoint.json'), 'utf8')) as { port?: number };
  if (!ep.port) die('receiver not ready', 4);
  if (!existsSync(backup)) { // first prepare: keep the original bytes (or their absence)
    const st = existsSync(file) ? lstatSync(file) : null;
    if (st && !st.isFile()) die('profile config is not a regular file', 3);
    writePrivate(backup, JSON.stringify(st ? { existed: true, b64: readFileSync(file).toString('base64') } : { existed: false }));
  }
  const b = JSON.parse(readFileSync(backup, 'utf8')) as { existed: boolean; b64?: string };
  const original = b.existed ? Buffer.from(b.b64!, 'base64').toString('utf8') : null;
  let out: { text: string; keys: string[] };
  try { out = withOtel(agent, original, 'http://127.0.0.1:' + ep.port, secret.token, variant); } catch (e) { return die((e as Error).message, 3); }
  const { text, keys } = out;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  noLinks(profile, file);
  writePrivate(file, text);
  console.log('profile config keys set (' + variant + '): ' + keys.join(', '));
}

function restore(agent: 'claude' | 'codex', slot: string) {
  const profile = profileOf(agent, slot), file = configFile(agent, profile), backup = join(rawOf(agent), 'config-backup.json');
  if (!existsSync(backup)) { console.log('restore: nothing to restore'); return; }
  const b = JSON.parse(readFileSync(backup, 'utf8')) as { existed: boolean; b64?: string };
  noLinks(profile, file);
  if (b.existed) writeFileSync(file, Buffer.from(b.b64!, 'base64'), { mode: 0o600 });
  else rmSync(file, { force: true });
  const same = b.existed ? createHash('sha256').update(readFileSync(file)).digest('hex') === createHash('sha256').update(Buffer.from(b.b64!, 'base64')).digest('hex') : !existsSync(file);
  writePrivate(join(rawOf(agent), 'restore.json'), JSON.stringify({ ok: same }));
  if (!same) die('restore mismatch: the profile config differs from its backup', 5);
  rmSync(backup);
  console.log('restore: profile config byte-identical to before the run');
}

const json = (s: string | null): unknown => { if (s === null) return undefined; try { return JSON.parse(s); } catch { return undefined; } };
const lines = (s: string | null) => (s ?? '').split('\n').filter((l) => l.trim() !== '');

/** One start from its label dir; anything missing or unreadable makes the start invalid in evaluate(), never a negative. */
export function loadStart(agentRaw: string, agent: Agent, label: string, portIndex: number | null): Start {
  const d = join(agentRaw, label);
  const read = (f: string) => readBounded(agentRaw, join(d, f));
  const reqFile = read('requests.jsonl'), log = read('agent.log');
  const meta = json(read('start.json').text) as { surface?: string; mode?: string; guard?: string; versions?: [string, string] | null; failMs?: number; io?: string } | undefined;
  const marks: Start['marks'] = {};
  let exitCode: number | null = null, malformed = false;
  for (const l of lines(read('marks.jsonl').text)) {
    const m = json(l) as { event?: string; at?: number; code?: number } | undefined;
    if (!m || typeof m.at !== 'number') { malformed = true; continue; }
    if (m.event === 'start' || m.event === 'exit' || m.event === 'end') marks[m.event] = m.at; else malformed = true; // r2-D7: no unknown marks
    if (m.event === 'exit' && typeof m.code === 'number') exitCode = m.code;
  }
  const reqs: Req[] = [];
  for (const l of lines(reqFile.text)) { // r1-7: a damaged line invalidates the start, never silently disappears
    const r = json(l) as Req | undefined;
    if (r && typeof r.at === 'number' && typeof r.status === 'number' && CHECKS.includes(r.check) && (r.signal === null || SIGNALS.includes(r.signal))
      && Array.isArray(r.headerNames) && r.headerNames.every((h) => typeof h === 'string')) reqs.push(r); else malformed = true;
  }
  const io = meta?.io === 'tty' ? 'tty' : 'log';
  if (log.text === null && !log.truncated) malformed = true; // the hold start is captured through script(1) too
  const down = json(read('down.json').text) as { closed?: boolean; rebound?: boolean } | undefined;
  if (meta && !MODES.includes(meta.mode as Mode)) malformed = true; // r2-D7: an unknown mode never defaults
  const surface = SURFACES.includes(meta?.surface as Surface) ? meta!.surface as Surface : (agent === 'claude' ? 'claude-cli' : 'codex-exec');
  return {
    label, agent, surface, io, mode: MODES.includes(meta?.mode as Mode) ? meta!.mode as Mode : 'quick',
    versions: Array.isArray(meta?.versions) ? meta!.versions : null, guard: meta?.guard === 'MATCH' ? 'MATCH' : meta?.guard === 'DIFF' ? 'DIFF' : null,
    marks, failMs: typeof meta?.failMs === 'number' ? meta.failMs : 0,
    // r1-12: the S6 probe exits 0 even when its turn did not complete; its printed fact decides
    exitCode: surface === 'codex-app-server' && exitCode === 0 && !/"turnCompleted":\s*true/.test(log.text ?? '') ? 1 : exitCode,
    down: down ? { closed: down.closed === true, rebound: down.rebound === true } : null,
    consoleHint: CONSOLE_SINK.logs(log.text ?? '') || CONSOLE_SINK.metrics(log.text ?? '') ? 'structured' : /claude_code\.[a-z_]+/.test(log.text ?? '') ? 'names-unstructured' : 'none',
    configError: CONFIG_ERROR.test(log.text ?? ''), consoleSinks: (['logs', 'metrics'] as Signal[]).filter((s) => CONSOLE_SINK[s as 'logs' | 'metrics'](log.text ?? '')),
    truncated: reqFile.truncated || log.truncated || existsSync(join(d, 'truncated')), malformed, receiverFailed: existsSync(join(d, 'receiver-failed')),
    portIndex, reqs,
  };
}

export function load(): CaptureSet {
  const starts: Start[] = [], restored: CaptureSet['restored'] = {};
  for (const agent of ['claude', 'codex'] as const) {
    const r = rawOf(agent);
    if (!existsSync(r)) continue;
    const rs = json(readBounded(RAW, join(r, 'restore.json')).text) as { ok?: boolean } | undefined;
    if (typeof rs?.ok === 'boolean') restored[agent] = rs.ok;
    const ep = json(readBounded(RAW, join(r, 'endpoint.json')).text) as { index?: number } | undefined;
    for (const e of readdirSync(r, { withFileTypes: true })) if (e.isDirectory() && labelOk(e.name) && e.name !== 'idle') starts.push(loadStart(r, agent, e.name, typeof ep?.index === 'number' ? ep.index : null));
  }
  return { canaries: [...PROMPTS, README_TEXT], traces: false, restored, starts }; // traces: no traces exporter configured (r1-4)
}

function reduce() {
  const ev = evaluate(load());
  mkdirSync(dirname(EVIDENCE), { recursive: true });
  writeFileSync(EVIDENCE, JSON.stringify(ev, null, 2) + '\n');
  for (const r of ev.rows) if (r.result !== 'not-run' || r.criterion === 'coverage') console.log([r.surface, r.version, r.criterion, r.sub ?? '-', r.result, r.reason, r.obs ?? '-', (r.names ?? []).join(',')].join('\t'));
}

function versionsOf(profile: string, n: number): [string, string] | null {
  const tail = lines(readBounded(profile, join(profile, 'versions.log'), 1 << 20).text).slice(-n);
  if (tail.length !== n) return null;
  const v = (s: string | undefined) => VERSION.exec(s ?? '')?.[0] ?? '';
  const before = v(tail[0]!.split('\t')[1]), after = v(tail.at(-1)!.split('\t')[2]);
  return before && after ? [before, after] : null;
}

if (import.meta.main) {
  const [cmd, agent = '', ...rest] = process.argv.slice(2);
  if (cmd === 'reduce') reduce();
  else {
    if (!agentOk(agent)) die('agent: claude or codex');
    const raw = rawOf(agent);
    if (cmd === 'project') { // r3-N1: the throwaway project, behind the same link checks; prints its path
      const proj = process.env.XAIBO_S8_PROJECT ?? join(REPO, '.cache', 'spike-projects', 's8'), readme = join(proj, 'README.txt'); // override: tests only
      const pbase = process.env.XAIBO_S8_PROJECT ? dirname(proj) : REPO;
      noLinks(pbase, readme);
      noLinks(pbase, join(proj, '.git', 'x'));
      mkdirSync(proj, { recursive: true, mode: 0o700 });
      if (existsSync(readme)) { if (!lstatSync(readme).isFile()) die('README.txt is not a regular file: refused', 3); rmSync(readme); }
      writeFileSync(readme, README_TEXT + '\n', { mode: 0o600, flag: 'wx' });
      if (!existsSync(join(proj, '.git')) && spawnSync('git', ['-C', proj, 'init', '-q']).status !== 0) die('git init failed', 1);
      console.log(realpathSync(proj));
    } else if (cmd === 'init') {
      if (existsSync(raw)) die('an earlier S8 raw dir exists for ' + agent + ': review it, then delete .cache/spike-results/s8/raw/' + agent, 3);
      mkdirPrivate(raw);
      const base = randomInt(40_000, 59_000);
      writePrivate(join(raw, 'secret.json'), JSON.stringify({ token: randomBytes(32).toString('hex'), candidates: Array.from({ length: 8 }, (_, i) => base + i) }));
    } else if (cmd === 'prepare') prepare(agent, rest[0] ?? '', rest[1] === 'exporter' ? 'exporter' : 'base');
    else if (cmd === 'waitsup') { // r2-D2/D3: the recorded supervisors (pid, start time) are gone, or exit 1 after 15 s
      const pids = join(profileOf(agent, rest[0] ?? ''), 'pids');
      // r4-1: fail closed. No registration file = nothing was launched; an unreadable one, or a process that exists but
      // cannot be identified, counts as still running.
      const alive = (): number => {
        if (!existsSync(pids)) return 0;
        const rec = readBounded(dirname(pids), pids, 1 << 20);
        if (rec.text === null) return 1;
        // ps lstart, e.g. 'Sat Dec  5 15:10:39 2026' (supervise.pl keeps the trailing padding): whole field, real names and ranges (r6-1)
        const LSTART = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( [1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d \d{4}/;
        const recorded = (s: string) => (new RegExp(LSTART.source + '$').test(s.trimEnd()) ? s.trimEnd() : null);
        const observed = (s: string) => new RegExp(LSTART.source + '(?=\\s|$)').exec(s)?.[0] ?? null;
        return lines(rec.text).filter((l) => {
          const [pid, lstart] = l.split('\t');
          const n = Number(pid);
          const want = recorded(lstart ?? '');
          if (!Number.isInteger(n) || n <= 1 || !want) return true; // a damaged record: unknown, running
          try { process.kill(n, 0); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false; }
          const q = spawnSync('/bin/ps', ['-o', 'lstart=,command=', '-p', String(n)], { encoding: 'utf8' });
          if (q.error) return true;
          const now = q.stdout.trim();
          if (now === '') return q.status !== 1; // status 1 and no answer: no such process
          if (q.status !== 0) return true; // r5-1: a failed query with output is unknown
          const seen = observed(now);
          if (!seen) return true; // an unidentifiable answer is unknown
          return seen === want; // reuse only when two valid start times differ
        }).length;
      };
      const until = Date.now() + Number(process.env.XAIBO_S8_WAIT_MS ?? 15_000); // override: tests only
      while (alive() && Date.now() < until) await new Promise((r) => setTimeout(r, 250));
      if (alive()) die('an owned agent process is still running after cleanup: stop', 1);
    } else if (cmd === 'check') { // r2-D8: after the first start, telemetry arrived and no config error: else stop before more prompts
      const st = loadStart(raw, agent, rest[0] ?? '', null);
      if (st.truncated) die('the first start overflowed its capture: stop', 1); // r3-2
      if (st.configError || !st.reqs.some((r) => r.check === 'ok')) die('no telemetry arrived or the config was rejected: stop', 1);
    }
    else if (cmd === 'restore') restore(agent, rest[0] ?? '');
    else {
      const label = rest[0] ?? '';
      if (!labelOk(label)) die('bad label');
      const d = join(raw, label);
      mkdirPrivate(d);
      const mark = (event: string, extra: object = {}) => appendFileSync(join(d, 'marks.jsonl'), JSON.stringify({ event, at: Date.now(), ...extra }) + '\n', { mode: 0o600 });
      if (cmd === 'mode') {
        const mode = rest[1] as Mode, failMs = Number(rest[2] ?? 0);
        if (!MODES.includes(mode) || !Number.isInteger(failMs) || failMs < 0) die('mode <label> <mode> <failMs>');
        writePrivate(join(d, 'mode.json'), JSON.stringify({ mode, failMs }));
        writePrivate(join(raw, 'mode.json'), JSON.stringify({ label, mode, since: Date.now(), failMs }));
        mark('start');
        await new Promise((r) => setTimeout(r, 500)); // the receiver polls every 200 ms
      } else if (cmd === 'mark') mark(rest[1] === 'end' ? 'end' : 'exit', rest[1] === 'end' ? {} : { code: Number(rest[2] ?? -1) });
      else if (cmd === 'wait') {
        const drain = Number(rest[1] ?? 15_000), m = json(readBounded(raw, join(d, 'mode.json')).text) as { failMs?: number } | undefined;
        const at = lines(readBounded(raw, join(d, 'marks.jsonl')).text).map((l) => json(l) as { event?: string; at?: number });
        const start = at.find((x) => x?.event === 'start')?.at ?? Date.now(), exit = at.find((x) => x?.event === 'exit')?.at ?? Date.now();
        const until = Math.max(start + (m?.failMs ?? 0) + drain, exit + drain);
        await new Promise((r) => setTimeout(r, Math.max(0, until - Date.now())));
      } else if (cmd === 'meta') {
        const [surface, guard, n, io] = [rest[1] as Surface, rest[2], Number(rest[3] ?? 1), rest[4] === 'tty' ? 'tty' : 'log'];
        if (!SURFACES.includes(surface) || (guard !== 'MATCH' && guard !== 'DIFF')) die('meta <label> <surface> MATCH|DIFF <n> tty|log');
        const m = json(readBounded(raw, join(d, 'mode.json')).text) as { mode?: string; failMs?: number } | undefined;
        writePrivate(join(d, 'start.json'), JSON.stringify({ surface, mode: m?.mode, failMs: m?.failMs, guard, io, versions: versionsOf(profileOf(agent, 'a'), n) }));
      } else die('usage: init|prepare|restore|mode|mark|wait|meta <agent> …, or reduce');
    }
  }
}
