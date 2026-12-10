// V1C record N r2.1 Part B (V1C-T11, D-C-15): pure rows over the t11 part's private captures (spikes/v1c-mcp-q/t11.ts). Per agent, three
// fresh starts: b0 (no xaibo registration) and b1 (registered, no allowance) with the same tiny prompt give M10's single-pair registration
// overhead delta U1 - U0 of the first model request when comparable [N3, N4]; b2 calls the four read tools once each under the narrowest
// exact allowance, every answer grant-exact. Model (owner decision): b0 runs on the agent's default model; the model the agent reports in
// b0 is passed explicitly to b1 and b2; b0 and b1 must report the same model. Rows carry enums only; the model name stays raw. Q-N1 [N6]:
// the only number published (evidenceOf) is m10.delta; U0/U1, their components and the cross-check stay in the raw dir (raw).
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { NOTICE } from '../../src/mcp/envelope.ts';
import { CODEX_VERSION, events, exact, refsOf, type Result } from './criteria.ts';
import { PINNED, agyTyped } from './discover-criteria.ts';
import { TOOL_PREFIX } from './jq-claude-criteria.ts';

export type TAgent = 'codex' | 'claude' | 'agy';
export const T11_AGENTS = ['codex', 'claude', 'agy'] as const;
export const T11_PINNED: Record<TAgent, string> = { codex: CODEX_VERSION, claude: PINNED.claude, agy: PINNED.agy };
export const READ_TOOLS = ['sessions', 'session', 'search', 'usage'] as const;
export type ReadTool = typeof READ_TOOLS[number];
export type Label = 'b0' | 'b1' | 'b2';
export const LABELS: readonly Label[] = ['b0', 'b1', 'b2'];
export const PROMPTS = 3; // record N hard cap per agent: no retries
export const B0_PROMPT = 'Reply with the single word OK.';
/** The exact tool name each agent shows for a read tool (Claude's plugin prefix, agy's server/tool, Codex's bare name on server xaibo). */
export const toolName = (a: TAgent, t: ReadTool) => (a === 'claude' ? TOOL_PREFIX + t : a === 'agy' ? 'xaibo/' + t : t);
export function b2Prompt(a: TAgent): string {
  const n = (t: ReadTool) => toolName(a, t);
  return 'Call the ' + (a === 'codex' ? 'xaibo MCP tools ' : 'MCP tools ') + n('sessions') + ', ' + n('session') + ' (ref of the first ' + n('sessions') + ' item), '
    + n('search') + ' (query alpha) and ' + n('usage') + ' (kind sessions) once each, then reply with the single word OK.';
}
/** Claude b2's allowance: the four exact names, one --allowedTools value. */
export const CLAUDE_ALLOW = READ_TOOLS.map((t) => toolName('claude', t)).join(',');
/** N4: Claude's eager tool loading, set on every Claude start (b0..b2). */
export const NO_TOOL_SEARCH = 'ENABLE_TOOL_SEARCH=false';
export const MODEL_FLAG: Record<TAgent, string> = { codex: '-m', claude: '--model', agy: '--model' };

export interface TPrompt {
  stream: string | null; truncated: boolean; exit: number | null; argv: string[] | null;
  /** codex: the run's own rollout under codex-a's sessions (files = new rollout files the start left; exactly one is copied) */
  rollout?: { text: string | null; truncated: boolean; files: number } | null;
  /** b2, supplementary: the registrations the agent launched (ps) and whether lsof saw a non-loopback socket on them */
  launched?: { sampled: boolean; ids: string[]; nonLoopback: boolean } | null;
}
export interface T11Captures {
  agent: TAgent; version: string | null; sole: boolean | null; installed: boolean | null; id: string | null; removed: boolean | null;
  granted: string[]; others: string[]; allowance: boolean; b0: TPrompt | null; b1: TPrompt | null; b2: TPrompt | null;
  guards: Record<string, 'MATCH' | 'DIFF' | null>; recovered: boolean; emergency: boolean; credentialChanged: boolean | null; // null: not measured (E1, V1C-CL)
}
export interface TRow { agent: TAgent; criterion: string; result: Result; reason: string }
export type M10Reason = 'single-pair-delta' | 'not-run' | 'recovered' | 'no-verified-usage-source' | 'pair-invalid' | 'not-comparable' | 'context-drift' | 'deferred-or-inclusion-unverified';
export interface M10 { status: 'measured' | 'unavailable'; reason: M10Reason; delta?: number }
interface Usage { total: number; parts: Record<string, number>; check?: number | null }
/** Private detail for the raw dir only (never published). */
export interface T11Raw { models: { b0: string | null; b1: string | null }; u0: Usage | null; u1: Usage | null }

const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const nat = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 0;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;
const one = <T>(xs: T[]): T | null => (new Set(xs).size === 1 ? xs[0]! : null);

// ---- streams --------------------------------------------------------------------------------------------------------------------
/** args: the call's arguments as the agent sent them (an object, or a JSON string holding one); null when absent or not an object. */
export interface TCall { id: string; name: string; ours: ReadTool | null; args: Record<string, unknown> | null; ok: boolean | null; text: string | null }
export interface TStream { valid: boolean; reason: string; calls: TCall[]; requests: number | null; usage: Usage | null; model: string | null; tools: string[] | null }
const bad = (reason: string): TStream => ({ valid: false, reason, calls: [], requests: null, usage: null, model: null, tools: null });
const textOf = (c: unknown) => (typeof c === 'string' ? c : Array.isArray(c) && obj(c[0]) && typeof c[0].text === 'string' ? c[0].text : null);
const argsOf = (x: unknown): Record<string, unknown> | null => { if (typeof x === 'string') { try { x = JSON.parse(x); } catch { return null; } } return obj(x) ? x : null; };
const oursOf = (a: TAgent, name: string): ReadTool | null => READ_TOOLS.find((t) => toolName(a, t) === name) ?? null;
/** One result per call id; a repeated id or a second result is ambiguous attribution (invalid). */
function calls() {
  const list: TCall[] = [], byId = new Map<string, TCall>();
  let ambiguous = false;
  return {
    list, get ambiguous() { return ambiguous; },
    use(a: TAgent, id: unknown, name: unknown, args?: unknown): boolean {
      if (typeof id !== 'string' || typeof name !== 'string') return false;
      if (byId.has(id)) { ambiguous = true; return true; }
      const c: TCall = { id, name, ours: oursOf(a, name), args: argsOf(args), ok: null, text: null };
      byId.set(id, c); list.push(c);
      return true;
    },
    result(id: unknown, ok: boolean, text: string | null) {
      const c = typeof id === 'string' ? byId.get(id) : undefined;
      if (!c || c.ok !== null) { ambiguous = true; return; }
      c.ok = ok; c.text = text;
    },
  };
}

/** claude -p stream-json --verbose: system init (tools, model); assistant events (message.id = one model request; the first one's usage);
 *  tool_use / tool_result correlated by id. */
export function parseClaude(text: string | null, truncated: boolean): TStream {
  const ev = events(text, truncated);
  if ('reason' in ev) return bad(ev.reason);
  const cs = calls(), ids = new Set<string>(), inits = ev.list.filter((e) => e.type === 'system' && e.subtype === 'init');
  if (inits.length > 1) return bad('init-not-one');
  const init = inits[0], tools = init && Array.isArray(init.tools) && init.tools.every((t) => typeof t === 'string') ? init.tools as string[] : null;
  let usage: Usage | null | undefined;
  for (const e of ev.list) {
    if (e.type !== 'assistant' && e.type !== 'user') continue;
    const m = obj(e.message) ? e.message : null;
    if (!m) return bad('unknown-shape');
    if (e.type === 'assistant') {
      if (typeof m.id !== 'string') return bad('unknown-shape');
      ids.add(m.id);
      if (usage === undefined) {
        const u = obj(m.usage) ? m.usage : {}, parts = { input_tokens: u.input_tokens, cache_creation_input_tokens: u.cache_creation_input_tokens, cache_read_input_tokens: u.cache_read_input_tokens };
        usage = Object.values(parts).every(nat) ? { total: Object.values(parts).reduce((x: number, y) => x + (y as number), 0), parts: parts as Record<string, number> } : null;
      }
    }
    for (const b of Array.isArray(m.content) ? m.content.filter(obj) : []) {
      if (e.type === 'assistant' && b.type === 'tool_use' && !cs.use('claude', b.id, b.name, b.input)) return bad('unknown-shape');
      if (e.type === 'user' && b.type === 'tool_result') cs.result(b.tool_use_id, b.is_error !== true, textOf(b.content));
    }
  }
  if (cs.ambiguous) return bad('ambiguous-call');
  const model = init && typeof init.model === 'string' && MODEL.test(init.model) ? init.model : null;
  return { valid: true, reason: 'ok', calls: cs.list, requests: ids.size, usage: usage ?? null, model, tools };
}

/** codex exec --json: item.completed mcp_tool_call {id, server, tool, status, error, result} (criteria.ts codexStream's shape) for the calls;
 *  any other completed item but agent_message/reasoning counts as a tool call. M10's source is the rollout (sourceCodex). */
export function parseCodex(text: string | null, truncated: boolean): TStream {
  const ev = events(text, truncated);
  if ('reason' in ev) return bad(ev.reason);
  const cs = calls();
  let check: number | null = null;
  for (const e of ev.list) {
    if (e.type === 'turn.completed' && obj(e.usage) && nat(e.usage.input_tokens)) check = e.usage.input_tokens;
    const item = obj(e.item) ? e.item : null;
    if (e.type !== 'item.completed' || !item || item.type === 'agent_message' || item.type === 'reasoning') continue;
    if (item.type !== 'mcp_tool_call') { if (!cs.use('codex', item.id, 'item:' + String(item.type))) return bad('unknown-shape'); continue; }
    const name = item.server === 'xaibo' && typeof item.tool === 'string' ? item.tool : 'mcp:' + String(item.server) + '/' + String(item.tool);
    if (!cs.use('codex', item.id, name, item.arguments)) return bad('unknown-shape');
    const res = obj(item.result) ? item.result : {};
    cs.result(item.id, item.status === 'completed' && (item.error === null || item.error === undefined) && res.isError !== true && res.is_error !== true, textOf(res.content));
  }
  if (cs.ambiguous) return bad('ambiguous-call');
  return { valid: true, reason: 'ok', calls: cs.list, requests: null, usage: check === null ? null : { total: check, parts: {} }, model: null, tools: null };
}

/** [N3] Codex's first-request source: the run's own rollout. Exactly one turn (task_started..task_complete, same turn_id, nothing aborted);
 *  exactly one event_msg token_count with info.last_token_usage, inside that turn; its input_tokens (already includes cached_input_tokens,
 *  never added). Rollout tool calls (response_item *_call) are counted too. Model: turn_context / thread_settings_applied, one value. */
export function sourceCodex(r: TPrompt['rollout']): { reason: string; usage: Usage | null; calls: number; model: string | null } {
  const no = (reason: string, model: string | null = null) => ({ reason, usage: null, calls: 0, model });
  if (!r || r.files === 0) return no('no-rollout');
  if (r.files !== 1) return no('rollout-not-one');
  const ev = events(r.text, r.truncated);
  if ('reason' in ev) return no('rollout-' + ev.reason);
  const at = (t: string) => ev.list.flatMap((e, i) => (e.type === 'event_msg' && obj(e.payload) && e.payload.type === t ? [{ i, p: e.payload }] : []));
  const models: string[] = [];
  let calls = 0;
  for (const e of ev.list) {
    const p = obj(e.payload) ? e.payload : {};
    if (e.type === 'turn_context' && typeof p.model === 'string') models.push(p.model);
    if (e.type === 'event_msg' && p.type === 'thread_settings_applied' && obj(p.thread_settings) && typeof p.thread_settings.model === 'string') models.push(p.thread_settings.model);
    if (e.type === 'response_item' && typeof p.type === 'string' && p.type.endsWith('_call')) calls++;
  }
  const m = one(models), model = m !== null && MODEL.test(m) ? m : null;
  const s = at('task_started'), d = at('task_complete'), u = at('token_count').filter((x) => obj(x.p.info) && 'last_token_usage' in x.p.info);
  const out = (reason: string) => ({ reason, usage: null, calls, model });
  if (s.length !== 1 || d.length !== 1 || at('turn_aborted').length) return out('turn-not-one');
  const turn = s[0]!.p.turn_id;
  if (typeof turn !== 'string' || d[0]!.p.turn_id !== turn || d[0]!.i < s[0]!.i) return out('turn-mismatch');
  if (u.length === 0) return out('usage-missing');
  if (u.length > 1) return out('usage-not-one');
  const x = u[0]!, last = (x.p.info as Record<string, unknown>).last_token_usage;
  if (x.i < s[0]!.i || x.i > d[0]!.i || ('turn_id' in x.p && x.p.turn_id !== turn)) return out('usage-outside-turn');
  if (!obj(last) || !nat(last.input_tokens)) return out('usage-not-integer');
  const parts: Record<string, number> = { input_tokens: last.input_tokens };
  if (nat(last.cached_input_tokens)) parts.cached_input_tokens = last.cached_input_tokens;
  return { reason: 'ok', usage: { total: last.input_tokens, parts }, calls, model };
}

/** agy 1.5.6 stream-json, family X (discover-criteria): step_update tool steps keyed conversation_id:step_index; call_mcp_tool
 *  {ServerName, ToolName} named server/tool, any other tool by its own name; DONE = result, ERROR = failed. No verified usage source. */
export function parseAgy(text: string | null, truncated: boolean): TStream {
  const ev = events(agyTyped(text), truncated);
  if ('reason' in ev) return bad(ev.reason);
  const cs = calls(), models: string[] = [];
  for (const e of ev.list) {
    if (e.type === 'init' && typeof e.model === 'string') models.push(e.model);
    if (e.type !== 'step_update') continue;
    const s = obj(e.step_update) ? e.step_update : null;
    if (!s || typeof s.conversation_id !== 'string' || !Number.isInteger(s.step_index) || typeof s.step_type !== 'string' || typeof s.state !== 'string') {
      if (JSON.stringify(e).includes('xaibo')) return bad('unknown-shape');
      continue;
    }
    if (s.step_type !== 'tool') continue;
    const info = obj(s.tool_info) ? s.tool_info : {}, p = obj(info.parameters) ? info.parameters : {}, id = s.conversation_id + ':' + String(s.step_index);
    // ponytail: agy's MCP argument key is an unverified candidate (Arguments, else the other parameters); a different shape fails b2 closed
    const args = 'Arguments' in p ? p.Arguments : Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'ServerName' && k !== 'ToolName'));
    const name = s.tool_name === 'call_mcp_tool' && typeof p.ServerName === 'string' && typeof p.ToolName === 'string' ? p.ServerName + '/' + p.ToolName
      : typeof s.tool_name === 'string' && s.tool_name !== 'call_mcp_tool' ? s.tool_name : null;
    if (name === null || !['ACTIVE', 'DONE', 'ERROR'].includes(s.state)) return bad('unknown-shape');
    if (s.state === 'ACTIVE') { if (!cs.use('agy', id, name, args)) return bad('unknown-shape'); continue; }
    const known = cs.list.find((c) => c.id === id);
    if (!known) { cs.use('agy', id, name, args); } else if (known.name !== name) return bad('ambiguous-call');
    if (s.state === 'DONE') cs.result(id, true, typeof info.output === 'string' ? info.output : null);
    else cs.result(id, false, obj(info.error) ? [info.error.type, info.error.message].filter((x) => typeof x === 'string').join(' ') : null);
  }
  if (cs.ambiguous) return bad('ambiguous-call');
  const m = one(models);
  return { valid: true, reason: 'ok', calls: cs.list, requests: null, usage: null, model: m !== null && MODEL.test(m) ? m : null, tools: null };
}

const parse = (a: TAgent, p: TPrompt) => (a === 'claude' ? parseClaude : a === 'codex' ? parseCodex : parseAgy)(p.stream, p.truncated);
/** The model the agent itself reported for one start (the collector records b0's to pass it to b1 and b2). */
export function reportedModel(a: TAgent, p: TPrompt | null): string | null {
  if (!p) return null;
  return a === 'codex' ? sourceCodex(p.rollout).model : parse(a, p).model;
}

// ---- judge ----------------------------------------------------------------------------------------------------------------------
const named = (ref: string) => new RegExp('(^|[^A-Za-z0-9])' + ref + '([^0-9]|$)');
const json = (t: string | null): unknown => { try { return JSON.parse(t ?? ''); } catch { return undefined; } };
/** b0/b1: a valid stream, zero tool calls, exactly one model request with a usable first-request usage (agy: no request count). */
function quiet(a: TAgent, label: Label, p: TPrompt | null): { result: Result; reason: string; usage: Usage | null; model: string | null } {
  const R = (result: Result, reason: string, usage: Usage | null = null, model: string | null = null) => ({ result, reason, usage, model });
  if (!p) return R('not-run', 'no-prompt');
  if (p.exit !== 0) return R('invalid', 'exit-nonzero');
  const s = parse(a, p);
  if (!s.valid) return R('invalid', s.reason);
  if (s.calls.length) return R('invalid', 'tool-calls');
  if (a === 'claude' && label === 'b0' && (s.tools ?? []).some((t) => /xaibo/i.test(t))) return R('invalid', 'registered');
  if (a === 'agy') return R('verified', 'no-tool-calls', null, s.model);
  if (a === 'claude') {
    if (s.requests !== 1) return R('invalid', 'requests-not-one');
    return s.usage ? R('verified', 'one-request-no-tools', s.usage, s.model) : R('invalid', 'usage-missing');
  }
  const r = sourceCodex(p.rollout);
  if (r.calls) return R('invalid', 'tool-calls');
  if (!r.usage) return R('invalid', r.reason);
  return R('verified', 'one-request-no-tools', { ...r.usage, check: s.usage?.total ?? null }, r.model);
}
const fp = (x: unknown) => createHash('sha256').update(JSON.stringify(x) ?? 'undefined').digest('hex');
const XAIBO_PLUGINS = ['xaibo-mcp', 'xaibo-mcp@xaibo-mcp'], XAIBO_OWN = /^xaibo-mcp:/, OWN_KEYS = ['skills', 'slash_commands', 'agents'], XAIBO_SERVER = 'plugin:xaibo-mcp:xaibo';
interface XaiboEntries { tools: string[]; server: number; plugin: number; own: number }
const NONE: XaiboEntries = { tools: [], server: 0, plugin: 0, own: 0 };
/** The context a start was assembled from, for the comparability check [N3] (fix-check after the live Codex run). Codex: fingerprints of
 *  {role, content} of every response_item message with role developer or user before the turn's own prompt message (role user, exactly one
 *  input_text block holding the prompt, exactly once in the rollout), then of every world_state's state, in order (MCP tool definitions are
 *  not in these items, so any difference is drift). Claude: the system init event without session_id and uuid and without exactly Xaibo's
 *  entries (the four tools, the plugin's xaibo server, the xaibo-mcp plugin, its xaibo-mcp:-prefixed skills, commands or agents), which
 *  are returned apart (xaibo) for the b0-none / b1-exact check; a PROXY: Claude's system prompt itself is not visible in the stream.
 *  null (fails closed): no or an ambiguous prompt message, no message list, no world_state, or not exactly one init. */
export function contextOf(a: TAgent, p: TPrompt | null): { ctx: unknown; xaibo: XaiboEntries } | null {
  if (!p || a === 'agy') return null;
  if (a === 'claude') {
    const ev = events(p.stream, p.truncated), inits = 'reason' in ev ? [] : ev.list.filter((e) => e.type === 'system' && e.subtype === 'init');
    if (inits.length !== 1) return null;
    // per-start values are dropped (session_id, uuid; messaging_socket_path and written_at seen in the live claude 2.1.341 init)
    const { session_id: _s, uuid: _u, messaging_socket_path: _m, written_at: _w, ...rest } = inits[0]!, x = { tools: [] as string[], server: 0, plugin: 0, own: 0 }, tools = READ_TOOLS.map((t) => toolName('claude', t));
    const ours = (k: string, v: unknown): boolean => {
      if (k === 'tools') { if (typeof v === 'string' && tools.includes(v)) { x.tools.push(v); return true; } return false; }
      const name = typeof v === 'string' ? v : obj(v) && typeof v.name === 'string' ? v.name : null;
      if (name === null) return false;
      if (k === 'mcp_servers' && name === XAIBO_SERVER) { x.server++; return true; }
      if (k === 'plugins' && XAIBO_PLUGINS.includes(name)) { x.plugin++; return true; }
      if (OWN_KEYS.includes(k) && XAIBO_OWN.test(name)) { x.own++; return true; } // fix-check: never another array's entry
      return false;
    };
    const ctx = Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, Array.isArray(v) ? v.filter((y) => !ours(k, y)) : v]));
    x.tools.sort();
    return { ctx, xaibo: x };
  }
  const ev = p.rollout ? events(p.rollout.text, p.rollout.truncated) : { reason: 'no-rollout' };
  if ('reason' in ev) return null;
  const msgs: string[] = [], states: string[] = [];
  let prompts = 0;
  for (const e of ev.list) {
    const x = obj(e.payload) ? e.payload : {};
    if (e.type === 'world_state') { if (!obj(x.state)) return null; states.push(fp(x.state)); }
    if (e.type !== 'response_item' || x.type !== 'message' || (x.role !== 'developer' && x.role !== 'user')) continue;
    const c = Array.isArray(x.content) ? x.content : [];
    if (x.role === 'user' && c.length === 1 && obj(c[0]) && c[0].type === 'input_text' && c[0].text === B0_PROMPT) prompts++;
    else if (prompts === 0) msgs.push(fp({ role: x.role, content: x.content }));
  }
  return prompts === 1 && msgs.length && states.length ? { ctx: [...msgs.map((h) => 'message:' + h), ...states.map((h) => 'world_state:' + h)], xaibo: NONE } : null;
}
/** [N3]: same pinned version; b0 without a model argument, b1 = b0's argv plus exactly the reported model; b0 and b1 report one model;
 *  the same context (contextOf) apart from the registration. */
function comparable(a: TAgent, c: T11Captures, m0: string | null, m1: string | null): string | null {
  if (c.version !== T11_PINNED[a]) return 'version';
  if (!m0 || !m1) return 'model-missing';
  if (m0 !== m1) return 'model-differs';
  const x = c.b0?.argv, y = c.b1?.argv, f = MODEL_FLAG[a];
  if (!x || !y || x.includes(f)) return 'argv-differs';
  const i = y.indexOf(f);
  if (i < 0 || y[i + 1] !== m0 || y.indexOf(f, i + 1) >= 0) return 'argv-differs';
  if (JSON.stringify([...y.slice(0, i), ...y.slice(i + 2)]) !== JSON.stringify(x)) return 'argv-differs';
  const k0 = contextOf(a, c.b0), k1 = contextOf(a, c.b1);
  if (k0 === null || k1 === null) return 'no-context';
  // claude: b0 carries none of Xaibo's entries, b1 exactly the four tools, the server and the plugin (its own prefixed entries allowed)
  const exactAdd = a !== 'claude' || (isDeepStrictEqual(k0.xaibo, NONE) && isDeepStrictEqual({ ...k1.xaibo, own: 0 },
    { tools: READ_TOOLS.map((t) => toolName('claude', t)).sort(), server: 1, plugin: 1, own: 0 }));
  return exactAdd && isDeepStrictEqual(k0.ctx, k1.ctx) ? null : 'context-drift';
}
function b2Row(a: TAgent, c: T11Captures): [Result, string] {
  const p = c.b2;
  if (!p) return ['not-run', 'no-prompt'];
  // review 2: results count only after a clean exit (callD reports a signal as 128 + its number)
  if (p.exit !== 0) return ['invalid', p.exit === null ? 'no-exit' : p.exit > 128 ? 'signalled' : 'exit-nonzero'];
  if (a === 'claude' && !(p.argv && p.argv[p.argv.indexOf('--allowedTools') + 1] === CLAUDE_ALLOW)) return ['negative', 'allowance-mismatch'];
  if (a === 'agy' && !c.allowance) return ['negative', 'allowance-mismatch'];
  const s = parse(a, p);
  if (!s.valid) return ['invalid', s.reason];
  const ours = s.calls.filter((x) => x.ours);
  if (!ours.length) return ['negative', 'no-call'];
  // live agy run 2026-12-09: the agent's own tools (agy read_file, Claude Read) are agent behaviour, reported in b2-other-calls; only a repeated
  // Xaibo call is extra (another server's same-named tool is never ours, so it leaves one of ours missing)
  const xaibo = (x: TCall) => (a === 'claude' ? x.name.startsWith(TOOL_PREFIX) : a === 'agy' ? x.name.startsWith('xaibo/') : !/^(mcp|item):/.test(x.name)); // Xaibo's own server
  if (new Set(ours.map((x) => x.ours)).size !== ours.length || s.calls.some((x) => !x.ours && xaibo(x))) return ['negative', 'extra-call'];
  if (ours.length !== READ_TOOLS.length) return ['negative', 'missing-call'];
  if (ours.some((x) => x.ok === null)) return ['negative', 'no-result'];
  if (ours.some((x) => !x.ok)) return ['negative', 'call-failed'];
  const k = (n: ReadTool) => ours.find((x) => x.ours === n)!, t = (n: ReadTool) => k(n).text, arg = (n: ReadTool, key: string) => k(n).args?.[key];
  if (ours.some((x) => c.others.some((r) => named(r).test(x.text ?? '')))) return ['negative', 'ungranted-ref'];
  const refs = refsOf(t('sessions'));
  if (!exact(refs, c.granted)) return ['negative', 'sessions-mismatch'];
  // review 1: the arguments by call id: session on the first ref of this sessions answer, search "alpha", usage kind sessions
  if (arg('session', 'ref') !== refs![0]) return ['negative', 'session-arg'];
  const one = json(t('session'));
  if (!obj(one) || one.ref !== refs![0]) return ['negative', 'session-ungranted'];
  if (arg('search', 'query') !== 'alpha') return ['negative', 'search-arg'];
  const hits = refsOf(t('search'));
  if (!hits || hits.some((r) => !c.granted.includes(r))) return ['negative', 'search-ungranted'];
  if (!hits.length) return ['negative', 'search-empty']; // E2 (V1C-CL): the seeds hold "alpha" in a granted session, so no hit is a failure
  if (arg('usage', 'kind') !== 'sessions') return ['negative', 'usage-arg'];
  const u = json(t('usage'));
  if (!obj(u)) return ['negative', 'usage-unparsed'];
  // fix-check: usage.ts kind sessions through envelope.ts ok(): the fixed notice, complete, and only the granted sessions counted
  if (u.notice !== NOTICE || u.kind !== 'sessions' || u.complete !== true || 'isError' in u) return ['negative', 'usage-envelope'];
  if (u.sessions_counted !== c.granted.length) return ['negative', 'usage-count'];
  return ['verified', 'four-calls-grant-exact'];
}
export const REQUIRED = ['version', 'sole', 'install', 'b2', 'removal', 'guard'] as const;

export function evaluateT11(c: T11Captures): { rows: TRow[]; m10: M10; raw: T11Raw } {
  const a = c.agent, R = (criterion: string, result: Result, reason: string): TRow => ({ agent: a, criterion, result, reason });
  const none: T11Raw = { models: { b0: null, b1: null }, u0: null, u1: null };
  if (c.recovered) return { rows: [R('run', 'invalid', 'recovered')], m10: { status: 'unavailable', reason: 'recovered' }, raw: none };
  const rows: TRow[] = [c.version === T11_PINNED[a] ? R('version', 'verified', 'pinned') : R('version', 'invalid', 'version')];
  rows.push(c.sole === null ? R('sole', 'not-run', 'no-scan') : c.sole ? R('sole', 'verified', 'sole') : R('sole', 'negative', 'not-sole'));
  rows.push(c.installed === null ? R('install', 'not-run', 'no-install') : c.installed ? R('install', 'verified', 'route-installed') : R('install', 'negative', 'not-installed'));
  const q0 = quiet(a, 'b0', c.b0), q1 = quiet(a, 'b1', c.b1);
  rows.push(R('b0', q0.result, q0.reason), R('b1', q1.result, q1.reason));
  const cmp = c.b0 && c.b1 ? comparable(a, c, q0.model ?? reportedModel(a, c.b0), q1.model ?? reportedModel(a, c.b1)) : 'no-prompt';
  rows.push(cmp === null ? R('comparable', 'verified', 'same-version-model-argv-context') : R('comparable', cmp === 'no-prompt' ? 'not-run' : 'invalid', cmp));
  let inclusion: boolean | null = null;
  if (a === 'claude') {
    const s = c.b1 && parseClaude(c.b1.stream, c.b1.truncated);
    const r: [Result, string] = !c.b1 || !s ? ['not-run', 'no-prompt'] : !c.b1.argv?.includes(NO_TOOL_SEARCH) ? ['unverified', 'env-not-set'] : !s.valid ? ['invalid', s.reason]
      : !s.tools ? ['unverified', 'no-init'] : s.tools.some((t) => /tool[_-]?search/i.test(t)) ? ['unverified', 'tool-search-advertised']
      : !exact(s.tools.filter((t) => /xaibo/i.test(t)), READ_TOOLS.map((t) => toolName('claude', t))) ? ['unverified', 'tools-not-listed'] : ['verified', 'eager-listed'];
    inclusion = r[0] === 'verified';
    rows.push(R('inclusion', ...r));
  }
  rows.push(R('b2', ...b2Row(a, c)));
  const s2 = c.b2 ? parse(a, c.b2) : null; // supplementary: calls that are not Xaibo's (the agent's own tools), never part of the pass
  rows.push(!s2 ? R('b2-other-calls', 'not-run', 'no-prompt') : !s2.valid ? R('b2-other-calls', 'invalid', s2.reason)
    : R('b2-other-calls', 'verified', s2.calls.some((x) => !x.ours) ? 'other-calls' : 'none'));
  const l = c.b2?.launched;
  rows.push(!c.b2 ? R('b2-launched', 'not-run', 'no-prompt') : !l || !l.sampled ? R('b2-launched', 'invalid', 'no-sampler')
    : !c.id || l.ids.some((x) => x !== c.id) ? R('b2-launched', 'negative', 'other-registration') : !l.ids.includes(c.id) ? R('b2-launched', 'negative', 'not-launched')
    : R('b2-launched', 'verified', 'launched-own'));
  rows.push(!c.b2 ? R('b2-lsof', 'not-run', 'no-prompt') : !l || !l.sampled ? R('b2-lsof', 'invalid', 'no-sampler') : l.nonLoopback ? R('b2-lsof', 'negative', 'non-loopback') : R('b2-lsof', 'verified', 'loopback-only'));
  rows.push(c.removed === null ? R('removal', 'not-run', 'no-removal') : c.removed ? R('removal', 'verified', 'route-removed') : R('removal', 'negative', 'removal-incomplete'));
  const g = Object.values(c.guards);
  rows.push(g.length === 0 || g.includes(null) ? R('guard', 'invalid', 'not-compared') : g.includes('DIFF') ? R('guard', 'negative', 'guard-diff') : R('guard', 'verified', 'match'));
  if (c.emergency) rows.push(R('restore', 'negative', 'emergency-restore'));
  rows.push(c.credentialChanged === null ? R('credential-changed', 'unverified', 'not-measured') : R('credential-changed', 'verified', c.credentialChanged ? 'yes' : 'no'));
  const failed = REQUIRED.find((k) => rows.find((y) => y.criterion === k)?.result !== 'verified');
  rows.push(c.emergency ? R('pass', 'negative', 'emergency-restore') : failed ? R('pass', 'negative', failed) : R('pass', 'verified', 'all'));
  const raw: T11Raw = { models: { b0: q0.model, b1: q1.model }, u0: q0.usage, u1: q1.usage };
  const m10: M10 = a === 'agy' ? { status: 'unavailable', reason: 'no-verified-usage-source' } : !c.b0 || !c.b1 ? { status: 'unavailable', reason: 'not-run' }
    : q0.result !== 'verified' || q1.result !== 'verified' ? { status: 'unavailable', reason: 'pair-invalid' }
    : a === 'claude' && !inclusion ? { status: 'unavailable', reason: 'deferred-or-inclusion-unverified' } // the more specific reason first
    : cmp !== null ? { status: 'unavailable', reason: cmp === 'context-drift' ? 'context-drift' : 'not-comparable' }
    : { status: 'measured', reason: 'single-pair-delta', delta: q1.usage!.total - q0.usage!.total };
  return { rows, m10, raw };
}

/** The published evidence (closed allowlist; Q-N1: m10.delta is its only number). */
export function evidenceOf(a: TAgent, version: string | null, out: { rows: TRow[]; m10: M10 }) {
  return { block: 'v1c-mcp-q', part: 't11', record: 'N r2.1 Part B (D-C-15)', agent: a, versions: { [a]: version },
    rows: out.rows.map((r) => ({ criterion: r.criterion, result: r.result, reason: r.reason })),
    m10: out.m10.delta === undefined ? { status: out.m10.status, reason: out.m10.reason } : { status: out.m10.status, reason: out.m10.reason, delta: out.m10.delta } };
}
