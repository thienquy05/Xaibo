// V1B-S8-T1 (design .handoff/s8-design.md, Codex; Claude review R1-R4; Codex first review r1 fixes): the pure S8
// criteria. evaluate() turns parsed captures (receiver records, start manifests, marks) into one row per criterion per
// agent surface, plus payload schemas. No I/O, env, spawn or clock. Evidence carries names and key paths only: attribute
// KEYS, event/metric names that pass nameOk (review R2: a namespace-like shape that cannot carry an email, uuid, hex id,
// number or prompt; a log body counts as an event name only when dotted, r1-6), JSON types, enums and exact versions;
// never a value, id, timestamp, count, port, path or cost. Any invalid start of a mode makes that mode's rows invalid
// (r1-8); agent behaviour is UNVERIFIED until a valid live start shows it.
export const SIGNALS = ['logs', 'metrics', 'traces'] as const;
export type Signal = (typeof SIGNALS)[number];
export const MODES = ['hold', 'quick', 'fail503', 'fail400', 'down', 'exporter'] as const;
export type Mode = (typeof MODES)[number];
export type Agent = 'claude' | 'codex' | 'gemini' | 'agy';
export const SURFACES = ['claude-cli', 'codex-exec', 'codex-app-server', 'codex-ide', 'gemini-cli', 'agy'] as const;
export type Surface = (typeof SURFACES)[number];
export const CHECKS = ['ok', 'method', 'path', 'origin', 'host', 'token', 'media', 'too-large', 'malformed', 'envelope', 'busy', 'deadline', 'mode-503', 'mode-400'] as const;
export type Check = (typeof CHECKS)[number];
export type Result = 'verified' | 'negative' | 'not-run' | 'invalid';
export type Reason = 'observed' | 'absent-in-window' | 'config-rejected' | 'mismatch' | 'deferred' | 'surface-not-run' | 'not-observed' | 'not-configured'
  | 'billing-provenance-unverified' | 'guard-diff' | 'version-changed' | 'collection-empty' | 'malformed-capture' | 'collection-truncated' | 'receiver-failed'
  | 'deadline' | 'unsupported-shape' | 'content-detected';

/** One receiver record: receipt time (ms, the receiver's clock), signal by path, response, check outcome, header NAMES. */
export interface Req { at: number; signal: Signal | null; status: number; check: Check; headerNames: string[]; body?: unknown }
export interface Start {
  label: string; agent: Agent; surface: Surface; mode: Mode; io: 'tty' | 'log';
  versions: [string, string] | null; guard: 'MATCH' | 'DIFF' | null;
  marks: { start?: number; exit?: number; end?: number }; exitCode: number | null; failMs: number;
  /** down mode: the receiver recorded closing and rebinding its port */
  down: { closed: boolean; rebound: boolean } | null;
  /** exporter diagnostics from agent.log (booleans only): Claude metric/event names present at all, and in a structured record */
  consoleHint?: 'none' | 'names-unstructured' | 'structured';
  configError: boolean; consoleSinks: Signal[]; truncated: boolean; malformed: boolean; receiverFailed: boolean; portIndex: number | null; reqs: Req[];
}
/** canaries: synthetic content (prompts, the README text) that must never appear in a payload; traces: a traces exporter was configured. */
export interface CaptureSet { canaries: string[]; traces: boolean; restored: Partial<Record<Agent, boolean>>; starts: Start[] }
export interface Row { criterion: string; agent: Agent; version: string; surface: Surface; sub: string | null; result: Result; reason: Reason; obs: string | null; names?: string[] }
export interface Evidence { rows: Row[]; schemas: Record<string, Record<Signal, string[]>> }

const AGENT_OF: Record<Surface, Agent> = { 'claude-cli': 'claude', 'codex-exec': 'codex', 'codex-app-server': 'codex', 'codex-ide': 'codex', 'gemini-cli': 'gemini', agy: 'agy' };
const VERSION = /^\d+\.\d+\.\d+(-[A-Za-z0-9.-]+)?$/;
// Candidate correlation keys per agent (PRD §5.5 for Claude; Codex has no PRD list: discovery is the attribute-keys rows).
const CORRELATION: Partial<Record<Agent, string[]>> = { claude: ['session.id', 'prompt.id', 'event.sequence', 'app.entrypoint'], codex: ['conversation.id', 'session.id', 'thread.id', 'turn.id'] };
// Attribute keys that carry content when present with a real value (prompts, responses, tool arguments/results).
const CONTENT_KEYS = /^(prompt|response|completion|content|output|input|message|text|body|arguments|tool_input|tool_output|tool_parameters|tool_result|user_prompt|assistant_response|prompt_text)$|(^|_)(text|content)$/i; // gate B r1 e2: prompt_text, *_text, *_content (not prompt_length)
const REDACTED = /^(<REDACTED>|redacted|)$/i;
const SUCCESS: Mode[] = ['hold', 'quick', 'exporter'];
const PATHS_MAX = 400, NAMES_MAX = 200, DEADLINE_EXIT = 142; // 142 = 128 + SIGALRM: run.sh's start deadline

const notId = (s: string) => !/\d{4,}/.test(s) && !/^[0-9a-f]{12,}$/i.test(s);
/** A name that may enter evidence: namespace-like, no digit run (ids, counts, ports), not a long hex token. */
export const nameOk = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,63}$/.test(s) && notId(s);
const keyOk = (k: string) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && notId(k);
const eventName = (s: unknown): s is string => nameOk(s) && /^[a-z][a-z0-9_.]*$/.test(s); // event names are lowercase snake/dotted
const dotted = (s: unknown): s is string => eventName(s) && /^[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(s);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Structural key paths with leaf JSON types; arrays as [], keys outside keyOk as <dynamic>. */
export function keyPaths(v: unknown, prefix = '', out = new Set<string>()): string[] {
  if (Array.isArray(v)) { for (const x of v.slice(0, 64)) keyPaths(x, prefix + '[]', out); if (!v.length) out.add(prefix + '[]:empty'); }
  else if (isObj(v)) for (const [k, x] of Object.entries(v).slice(0, 64)) keyPaths(x, (prefix ? prefix + '.' : '') + (keyOk(k) ? k : '<dynamic>'), out);
  else out.add(prefix + ':' + (v === null ? 'null' : typeof v));
  return [...out].sort().slice(0, PATHS_MAX);
}

export const ENVELOPE: Record<Signal, [string, string, string]> = { logs: ['resourceLogs', 'scopeLogs', 'logRecords'], metrics: ['resourceMetrics', 'scopeMetrics', 'metrics'], traces: ['resourceSpans', 'scopeSpans', 'spans'] };
/** The signal's nested envelope: arrays of objects where present (an empty collection is legal OTLP). */
export function envelopeOk(body: unknown, sig: Signal): boolean {
  const [r, s, rec] = ENVELOPE[sig];
  if (!isObj(body) || !Array.isArray(body[r])) return false;
  return (body[r] as unknown[]).every((x) => isObj(x) && (x[s] === undefined || (Array.isArray(x[s]) && (x[s] as unknown[]).every((y) =>
    isObj(y) && (y[rec] === undefined || (Array.isArray(y[rec]) && (y[rec] as unknown[]).every(isObj)))))));
}
const records = (body: unknown, sig: Signal): Obj[] => {
  const [r, s, rec] = ENVELOPE[sig];
  return arr(isObj(body) ? body[r] : undefined).filter(isObj).flatMap((x) => arr(x[s]).filter(isObj).flatMap((y) => arr(y[rec]).filter(isObj)));
};
/** r2-D7: a record this spike understands: a log with a body or attributes, a named metric, a named span. */
const supported = (rec: Obj, sig: Signal) => (sig === 'logs' ? rec.body !== undefined || Array.isArray(rec.attributes) : typeof rec.name === 'string' && rec.name.length > 0);
const resources = (body: unknown, sig: Signal): Obj[] => arr(isObj(body) ? body[ENVELOPE[sig][0]] : undefined).filter(isObj).map((x) => (isObj(x.resource) ? x.resource : {}));
const schemaUrls = (body: unknown, sig: Signal): string[] => {
  const [r, s] = ENVELOPE[sig];
  return arr(isObj(body) ? body[r] : undefined).filter(isObj).flatMap((x) => [x.schemaUrl, ...arr(x[s]).filter(isObj).map((y) => y.schemaUrl)]).filter((u): u is string => typeof u === 'string');
};
const attrs = (o: Obj): Obj[] => arr(o.attributes).filter(isObj);
const attrKeys = (o: Obj): string[] => attrs(o).map((a) => a.key).filter(nameOk);
const strValue = (v: unknown): unknown => (isObj(v) ? v.stringValue : undefined);
const valueType = (v: unknown): string => (isObj(v) ? Object.keys(v).find((k) => /^(string|int|double|bool|array|kvlist|bytes)Value$/.test(k)) ?? 'unknown' : 'unknown');
const metricPoints = (m: Obj): Obj[] => Object.values(m).filter(isObj).flatMap((d) => arr(d.dataPoints).filter(isObj));
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (isObj(v)) for (const x of Object.values(v)) strings(x, out);
  return out;
}
const uniq = (xs: string[]) => [...new Set(xs)].sort().slice(0, NAMES_MAX);
const bucket = (ms: number) => (ms < 5_000 ? 'under-5s' : ms <= 60_000 ? '5-to-60s' : 'over-60s');

function invalidReason(s: Start): Reason | null {
  if (s.guard !== 'MATCH') return 'guard-diff';
  if (s.exitCode === 124 || !s.versions || s.versions[0] !== s.versions[1] || !VERSION.test(s.versions[0])) return 'version-changed';
  if (s.exitCode === DEADLINE_EXIT) return 'deadline';
  if (s.truncated) return 'collection-truncated';
  if (s.malformed || s.marks.start === undefined || s.marks.exit === undefined || s.marks.end === undefined) return 'malformed-capture';
  if (s.receiverFailed || (s.mode === 'down' && !(s.down?.closed && s.down.rebound))) return 'receiver-failed';
  // r2-D8: a success-mode start that delivered nothing (and reported no config error) is an empty capture on its own
  if ((s.mode === 'hold' || s.mode === 'quick') && !s.configError && !s.reqs.some((r) => r.check === 'ok')) return 'collection-empty'; // exporter: zero OTLP is its otlp-missing result
  return null;
}

function surfaceRows(surface: Surface, starts: Start[], set: CaptureSet): { rows: Row[]; schema: Record<Signal, string[]> | null } {
  const agent = AGENT_OF[surface];
  const valid = starts.filter((s) => invalidReason(s) === null);
  const versions = new Set(valid.map((s) => s.versions![0]));
  const version = versions.size === 1 ? [...versions][0]! : 'unavailable';
  const rows: Row[] = [];
  const add = (criterion: string, sub: string | null, result: Result, reason: Reason, obs: string | null = null, names?: string[]) =>
    rows.push({ criterion, agent, version, surface, sub, result, reason, obs, ...(names ? { names } : {}) });
  const SUBS: [string, (string | null)[]][] = [['coverage', [null]], ['version', [null]], ['config', [null]], ['signal', [...SIGNALS]], ['token', [null]], ['host', [null]], ['origin', [null]],
    ['media', [null]], ['body-bound', [null]], ['envelope', [...SIGNALS]], ['event-names', [null]], ['metric-names', [null]], ['attribute-keys', [...SIGNALS]],
    ['correlation', CORRELATION[agent] ?? []], ['first-receipt', [...SIGNALS]], ['batch-gap', [...SIGNALS]], ['near-exit-receipt', [...SIGNALS]], ['failure', ['fail503', 'fail400', 'down']],
    ['exporter', ['logs', 'metrics']], ['restore', [null]], ['cost', [null]], ['billing', [null]], ['content-off', ['prompt', 'response', 'tool']], ['endpoint', [null]], ['generic-genai', [null]]];
  const all = (result: Result, reason: Reason) => { for (const [c, subs] of SUBS) for (const sub of subs) add(c, sub, result, reason); return { rows, schema: null }; };
  if (!starts.length) return all('not-run', agent === 'gemini' || agent === 'agy' ? 'deferred' : 'surface-not-run');
  if (!valid.length) return all('invalid', invalidReason(starts[0]!)!);
  if (versions.size > 1) return all('invalid', 'version-changed'); // never pool two pinned versions

  /** A mode's valid starts, or why the mode cannot be judged: an invalid start of it, or none. */
  const ofMode = (modes: Mode[]): Start[] | [Result, Reason] => {
    const bad = starts.find((s) => modes.includes(s.mode) && invalidReason(s) !== null);
    if (bad) return ['invalid', invalidReason(bad)!];
    const v = valid.filter((s) => modes.includes(s.mode));
    return v.length ? v : ['not-run', 'surface-not-run'];
  };
  const isRows = (x: Start[] | [Result, Reason]): x is Start[] => !x.length || typeof x[0] !== 'string';
  const success = valid.filter((s) => SUCCESS.includes(s.mode));
  const reqs = valid.flatMap((s) => s.reqs);
  const okReqs = (ss: Start[]) => ss.flatMap((s) => s.reqs.filter((r) => r.check === 'ok'));
  const bodies = (sig: Signal) => reqs.filter((r) => r.signal === sig && r.body !== undefined && (r.check === 'ok' || r.check.startsWith('mode-'))).map((r) => r.body);
  // the base config is judged without the exporter variant, whose own config error stays on the exporter rows (r2-D8)
  const baseStarts = valid.filter((s) => s.mode !== 'exporter');
  const base = success.filter((s) => s.mode !== 'exporter').length ? success.filter((s) => s.mode !== 'exporter') : baseStarts;
  const cfg: [Result, Reason] = baseStarts.some((s) => s.configError) ? ['negative', 'config-rejected'] : !okReqs(base.length ? base : valid).length ? ['invalid', 'collection-empty'] : ['verified', 'observed'];
  add('coverage', null, 'verified', 'observed');
  add('version', null, 'verified', 'observed', version);
  add('config', null, cfg[0], cfg[1]);
  if (cfg[0] !== 'verified') { for (const [c, subs] of SUBS.slice(3)) for (const sub of subs) add(c, sub, cfg[0], cfg[1]); return { rows, schema: null }; }
  const traceOff = (c: string, sig: string | null) => (sig === 'traces' && !set.traces ? (add(c, sig, 'not-run', 'not-configured'), true) : false);

  for (const sig of SIGNALS) if (!traceOff('signal', sig)) okReqs(valid).some((r) => r.signal === sig) ? add('signal', sig, 'verified', 'observed') : add('signal', sig, 'negative', 'absent-in-window');
  for (const c of ['token', 'host', 'origin', 'media'] as const) reqs.some((r) => r.check === c) ? add(c, null, 'negative', 'mismatch') : add(c, null, 'verified', 'observed');
  reqs.some((r) => r.check === 'too-large') ? add('body-bound', null, 'negative', 'mismatch', 'oversize') : add('body-bound', null, 'verified', 'observed', 'within-limit');
  for (const sig of SIGNALS) {
    if (traceOff('envelope', sig)) continue;
    if (reqs.some((r) => r.signal === sig && r.check === 'envelope')) add('envelope', sig, 'negative', 'unsupported-shape');
    else bodies(sig).some((b) => records(b, sig).some((rec) => supported(rec, sig))) ? add('envelope', sig, 'verified', 'observed') : add('envelope', sig, 'not-run', 'not-observed');
  }
  const logRecs = bodies('logs').flatMap((b) => records(b, 'logs'));
  const events = uniq([...logRecs.flatMap((r) => [strValue(r.body), ...attrs(r).filter((a) => a.key === 'event.name').map((a) => strValue(a.value))]).filter(dotted),
    ...logRecs.flatMap((r) => attrs(r).filter((a) => a.key === 'event.name').map((a) => strValue(a.value))).filter(eventName),
    ...bodies('traces').flatMap((b) => records(b, 'traces')).map((s) => s.name).filter(eventName)]);
  events.length ? add('event-names', null, 'verified', 'observed', null, events) : add('event-names', null, 'negative', 'not-observed');
  const metricNames = uniq(bodies('metrics').flatMap((b) => records(b, 'metrics')).map((m) => m.name).filter(nameOk));
  metricNames.length ? add('metric-names', null, 'verified', 'observed', null, metricNames) : add('metric-names', null, 'negative', 'not-observed');
  const keysBy: Record<Signal, string[]> = { logs: [], metrics: [], traces: [] };
  for (const sig of SIGNALS) {
    keysBy[sig] = uniq(bodies(sig).flatMap((b) => [...resources(b, sig).flatMap(attrKeys), ...records(b, sig).flatMap((r) => (sig === 'metrics' ? metricPoints(r).flatMap(attrKeys) : attrKeys(r)))]));
    if (traceOff('attribute-keys', sig)) continue;
    keysBy[sig].length ? add('attribute-keys', sig, 'verified', 'observed', null, keysBy[sig]) : add('attribute-keys', sig, 'not-run', 'not-observed');
  }
  for (const k of CORRELATION[agent] ?? []) { // r2-D11: a key is usable only with a non-empty string or an integer value
    const vals = logRecs.flatMap((r) => attrs(r).filter((a) => a.key === k).map((a) => a.value));
    const usable = (v: unknown) => isObj(v) && ((typeof v.stringValue === 'string' && v.stringValue.length > 0) || (v.intValue !== undefined && /^-?\d+$/.test(String(v.intValue))));
    const types = uniq(vals.map(valueType));
    !vals.length ? add('correlation', k, 'negative', 'not-observed') : vals.every(usable) ? add('correlation', k, 'verified', 'observed', types.join('|')) : add('correlation', k, 'negative', 'unsupported-shape', types.join('|'));
  }
  const succ = ofMode(SUCCESS);
  for (const sig of SIGNALS) {
    if (traceOff('first-receipt', sig) || traceOff('batch-gap', sig)) { if (sig === 'traces' && !set.traces) add('batch-gap', sig, 'not-run', 'not-configured'); continue; }
    if (!isRows(succ)) { add('first-receipt', sig, succ[0], succ[1]); add('batch-gap', sig, succ[0], succ[1]); continue; }
    const firsts = succ.flatMap((s) => { const t = s.reqs.filter((r) => r.check === 'ok' && r.signal === sig).map((r) => r.at - s.marks.start!); return t.length ? [Math.min(...t)] : []; });
    firsts.length ? add('first-receipt', sig, 'verified', 'observed', bucket(Math.min(...firsts))) : add('first-receipt', sig, 'negative', 'absent-in-window', 'not-observed');
    const gaps = succ.filter((s) => s.mode === 'hold').flatMap((s) => { const t = s.reqs.filter((r) => r.check === 'ok' && r.signal === sig).map((r) => r.at).sort((a, b) => a - b); return t.slice(1).map((x, i) => x - t[i]!); });
    gaps.length ? add('batch-gap', sig, 'verified', 'observed', 'max-' + bucket(Math.max(...gaps))) : add('batch-gap', sig, 'negative', 'not-observed');
  }
  const quick = ofMode(['quick']);
  for (const sig of SIGNALS) {
    if (traceOff('near-exit-receipt', sig)) continue;
    if (!isRows(quick)) { add('near-exit-receipt', sig, quick[0], quick[1]); continue; }
    // r2-D9: a timing observation only (a receipt in the last 5 s before the wrapper returned); it never proves an exit flush
    const near = quick.some((s) => s.reqs.some((r) => r.check === 'ok' && r.signal === sig && r.at <= s.marks.exit! && r.at >= s.marks.exit! - 5_000));
    const any = quick.some((s) => s.reqs.some((r) => r.check === 'ok' && r.signal === sig));
    add('near-exit-receipt', sig, any ? 'verified' : 'negative', any ? 'observed' : 'absent-in-window', near ? 'near-exit' : any ? 'earlier-only' : 'none');
  }
  for (const mode of ['fail503', 'fail400', 'down'] as const) {
    const f = ofMode([mode]);
    if (!isRows(f)) { add('failure', mode, f[0], f[1]); continue; }
    const obs = f.map((s) => {
      const done = s.exitCode === 0 ? 'completed' : 'not-completed', recovery = s.marks.start! + s.failMs;
      if (mode === 'down') return (s.reqs.some((r) => r.check === 'ok' && r.at >= recovery) ? 'delivered-after-recovery' : 'none-after-recovery') + '+' + done;
      const rejected = s.reqs.filter((r) => r.check === 'mode-' + mode.slice(4)), later = s.reqs.filter((r) => r.check === 'ok');
      const sent = new Set(rejected.map((r) => JSON.stringify(r.body)));
      const delivery = !rejected.length ? 'no-attempt-observed' : later.some((r) => sent.has(JSON.stringify(r.body))) ? 'resent' : later.length ? 'later-batches-only' : 'none-after-rejection';
      return delivery + '+' + done;
    });
    const tried = mode === 'down' || obs.some((o) => !o.startsWith('no-attempt'));
    add('failure', mode, tried ? 'verified' : 'negative', tried ? 'observed' : 'not-observed', uniq(obs).join('|'));
  }
  const ex = ofMode(['exporter']);
  for (const sig of ['logs', 'metrics'] as const) {
    if (!isRows(ex)) { add('exporter', sig, ex[0], ex[1]); continue; }
    if (ex.some((s) => s.configError)) { add('exporter', sig, 'negative', 'config-rejected'); continue; }
    const otlp = okReqs(ex).some((r) => r.signal === sig), sink = ex.some((s) => s.consoleSinks.includes(sig));
    const hint = ex.map((s) => s.consoleHint ?? 'none').sort().at(-1); // diagnostics: why a console sink was not recognized
    const obs = (otlp && sink ? 'coexist' : sink ? 'otlp-missing' : otlp ? 'console-missing' : 'neither') + '+console-text-' + hint;
    add('exporter', sig, obs.startsWith('coexist') ? 'verified' : 'negative', obs.startsWith('coexist') ? 'observed' : 'mismatch', obs);
  }
  const restored = set.restored[agent];
  restored === undefined ? add('restore', null, 'not-run', 'not-observed') : restored ? add('restore', null, 'verified', 'observed') : add('restore', null, 'negative', 'mismatch');
  const costNames = uniq([...SIGNALS.flatMap((s) => keysBy[s]), ...metricNames].filter((n) => /cost/i.test(n)));
  costNames.length ? add('cost', null, 'verified', 'observed', 'agent-estimate', costNames) : add('cost', null, 'negative', 'not-observed');
  add('billing', null, 'negative', 'billing-provenance-unverified', 'unavailable'); // D-13: a field name or estimate never proves a bill
  const needles = set.canaries.map((p) => p.trim()).filter((p) => p.length >= 8);
  const all3 = SIGNALS.flatMap((s) => bodies(s));
  // r2-D4: a content key with any real value (string, bytes, nested kvlist/array), on resources, records or metric points
  // r3-3: any AnyValue scalar counts (string, bytes, int, double, bool) at any depth; only empty/redacted strings do not
  const real = (v: unknown): boolean => Array.isArray(v) ? v.some(real) : isObj(v) ? Object.entries(v).some(([k, x]) =>
    (/^(bytes|int|double|bool)Value$/.test(k) && x !== null && x !== undefined) || (k === 'stringValue' && typeof x === 'string' && !REDACTED.test(x)) || (typeof x === 'object' && real(x))) : false;
  const holders = (b: unknown, s: Signal): Obj[] => [...resources(b, s), ...records(b, s), ...(s === 'metrics' ? records(b, s).flatMap(metricPoints) : [])];
  const canary = all3.some((b) => strings(b).some((t) => needles.some((n) => t.includes(n))));
  // diagnostics (names only): which content keys carried a real value
  const contentKeys = uniq(SIGNALS.flatMap((s) => bodies(s).flatMap((b) => holders(b, s).flatMap((o) => attrs(o).filter((a) => typeof a.key === 'string' && CONTENT_KEYS.test(a.key) && real(a.value)).map((a) => a.key as string)))).filter(nameOk));
  const leaked = canary || contentKeys.length > 0;
  const leakNames = [...contentKeys, ...(canary ? ['canary-text'] : [])];
  // a log body that is not a dotted event name is an opaque string: not understood, so content-off cannot be verified
  const opaque = logRecs.some((r) => r.body !== undefined && !dotted(strValue(r.body)));
  // r3-3: each path verified only when an event of that path was exercised (by its observed event name) and understood
  const PATH: Record<string, RegExp> = { prompt: /prompt/, response: /api_request|response|completion/, tool: /tool/ };
  for (const p of ['prompt', 'response', 'tool']) {
    leaked ? add('content-off', p, 'negative', 'content-detected', null, leakNames) : opaque ? add('content-off', p, 'negative', 'unsupported-shape')
      : events.some((e) => PATH[p]!.test(e)) ? add('content-off', p, 'verified', 'observed') : add('content-off', p, 'not-run', 'not-observed');
  }
  const idx = valid.map((s) => s.portIndex);
  idx.every((i) => i !== null) ? add('endpoint', null, 'verified', 'observed', idx.every((i) => i === 0) ? 'first-candidate' : 'later-candidate') : add('endpoint', null, 'not-run', 'not-observed');
  const genai = uniq(SIGNALS.flatMap((s) => keysBy[s]).filter((k) => k.startsWith('gen_ai.')));
  const conv = uniq(SIGNALS.flatMap((s) => bodies(s).flatMap((b) => schemaUrls(b, s))).map((u) => /opentelemetry\.io\/schemas\/(\d+\.\d+\.\d+)$/.exec(u)?.[1] ?? '').filter(Boolean));
  genai.length && conv.length ? add('generic-genai', null, 'verified', 'observed', conv.join('|'), genai)
    : add('generic-genai', null, 'not-run', 'not-observed', null, genai.length ? genai : undefined);
  const schema = Object.fromEntries(SIGNALS.map((s) => [s, uniq(bodies(s).flatMap((b) => keyPaths(b))).slice(0, PATHS_MAX)])) as Record<Signal, string[]>;
  return { rows, schema };
}

export function evaluate(set: CaptureSet): Evidence {
  const out: Evidence = { rows: [], schemas: {} };
  for (const surface of SURFACES) {
    const r = surfaceRows(surface, set.starts.filter((s) => s.surface === surface), set);
    out.rows.push(...r.rows);
    if (r.schema) out.schemas[surface] = r.schema;
  }
  return out;
}
