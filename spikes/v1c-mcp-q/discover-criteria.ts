// V1C record K r2.1 (J-D discovery, D-C-10): pure rows over the discover part's private captures (spikes/v1c-mcp-q/discover.ts). Facts
// only: one row per criterion and trial, verified / negative / unverified / not-run / invalid + a reason enum. Rows carry enums and shapes
// in a closed vocabulary (fileShape, dshape, toolShape: every other segment <dyn>), never a value, id, path, email, count or timestamp.
// Gemini and agy stream shapes are UNVERIFIED candidates: anything unknown that mentions xaibo is invalid, never verified.
import { CLAUDE_VERSION, events, exact, refsOf, type Control, type KeyDiff, type Result } from './criteria.ts';

export type DAgent = 'gemini' | 'agy' | 'claude';
export const PINNED: Record<DAgent, string> = { gemini: '0.46.0', agy: '1.5.6', claude: CLAUDE_VERSION };
export type DTree = 'home' | 'custom' | 'cli-home' | 'project' | 'data';
export interface DChange { tree: DTree; rel: string; kind: 'added' | 'deleted' | 'modified' }
export interface DOp { exit: number; changes: DChange[]; keys: { tree: DTree; rel: string; diff: KeyDiff | null }[] }
/** One mcpServers.xaibo entry found in a checked JSON file; path is its key path (raw only, shaped on export). */
export interface Hit { tree: DTree; rel: string; path: string; command: boolean; args: boolean; types: string[]; env: boolean; trust: boolean }
/** Step R: the reference write on a fresh profile (remove.changes are measured against the trial's S0). */
export interface RTrial { trial: string; add: DOp | null; remove: (DOp & { equalS0: boolean; /** xaibo entries left after the removal */ left: number }) | null; hits: Hit[]; /** other audited calls (Claude: marketplace add, uninstall) */ exits?: number[] }
export interface Prompt { stream: string | null; truncated: boolean; exit: number; launched: string[] | null }
/** Step L: one load trial (or the Gemini precedence probe) on the signed-in profile. refs: the exact answer of this trial's grant scope;
 *  probe: cands = candidate file shape -> the refs of its own distinct scope (the answer names the winner), ids = candidate -> registration
 *  (supplementary ps correlation only). */
export interface LTrial {
  trial: string; probe: boolean; sole: boolean | null; expected: { tree: DTree; rel: string } | null; id: string | null; refs: string[] | null;
  cands?: Record<string, string[]>; ids?: Record<string, string>;
  hits: Hit[] | null; list: { exit: number; shows: boolean } | null; p1: Prompt | null; p2: Prompt | null; ops: number[];
}
export interface Ctl { before: Control; after: Control; quiet: boolean }
export interface DCaptures {
  agent: DAgent; version: string | null; r: RTrial[]; l: LTrial[]; controls: { r: Ctl | null; l: Ctl | null };
  guards: Record<string, 'MATCH' | 'DIFF' | null>; recovered: boolean; emergency: boolean; credentialChanged: boolean; projectChanged: boolean | null;
}
export interface DRow { agent: DAgent; trial: string; criterion: string; result: Result; reason: string; file?: string; paths?: string[] }

const FSEG = new Set(['.gemini', 'settings.json', 'config', 'mcp_config.json', 'antigravity-cli', 'antigravity', '.claude', '.claude.json', 'settings.local.json',
  'plugins', 'cache', 'marketplaces', 'installed_plugins.json', 'known_marketplaces.json', 'xaibo', 'xaibo-mcp', '.claude-plugin', 'plugin.json',
  'marketplace.json', '.mcp.json', 'backups', 'tmp', 'mcp-grants.json', 'xaibo.db', 'integrations', 'cli-home', 'claude-market']);
const KSEG = new Set(['mcpServers', 'xaibo', 'command', 'args', 'type', 'env', 'projects', 'trust', 'enabledPlugins', 'xaibo-mcp@xaibo', 'plugins', 'source',
  'path', 'installLocation', 'lastUpdated', 'installPath', 'installedAt', 'scope', 'version', 'isLocal', 'cwd', 'timeout', 'url', 'httpUrl', 'headers',
  'includeTools', 'excludeTools', 'description', 'name', 'mcp', 'allowed', 'excluded', 'general', 'security', 'auth']);
const TSEG = new Set(['mcp', 'plugin', 'xaibo', 'xaibo-mcp', 'sessions']);
export const fileShape = (tree: DTree, rel: string) => tree + ':' + rel.split('/').map((s) => (FSEG.has(s) ? s : '<dyn>')).join('/');
export const dshape = (p: string) => p.split('/').map((s, i) => (i === 0 || KSEG.has(s) ? s : '<dyn>')).join('/');
const tokens = (name: string) => name.split(/(__|_|\.|:|\/)/);
export const toolShape = (name: string) => tokens(name).map((t, i) => (i % 2 || TSEG.has(t) ? t : '<dyn>')).join('');
const TKEYS = new Set(['command', 'args', 'type', 'env', 'trust', 'cwd', 'timeout', 'url', 'httpUrl', 'headers', 'includeTools', 'excludeTools', 'description']);
const JTYPES = new Set(['string', 'array', 'object', 'number', 'boolean', 'null']);
/** An entry key and its JSON type: known keys and types only (others <dyn>). */
const typeShape = (t: string) => { const i = t.lastIndexOf(':'), k = t.slice(0, i), v = t.slice(i + 1); return (TKEYS.has(k) ? k : '<dyn>') + ':' + (JTYPES.has(v) ? v : '<dyn>'); };
const TOOL = /^[A-Za-z0-9_.:\/-]{1,128}$/;
const ours = (name: string) => tokens(name).at(-1) === 'sessions';
export const namesServer = (name: string) => tokens(name).some((t, i) => i % 2 === 0 && t === 'xaibo');
const FILES = new Set(['.claude.json', 'settings.json', 'settings.local.json', 'known_marketplaces.json', 'installed_plugins.json', '.mcp.json', 'plugin.json', 'mcp_config.json']);
const base = (rel: string) => rel.split('/').at(-1) ?? '';
const fileEnum = (rel: string) => (FILES.has(base(rel)) ? base(rel) : 'other');
export const isBackup = (rel: string) => /backup|\.bak$/i.test(base(rel));
const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const uniq = (xs: string[]) => [...new Set(xs)];

export type State = 'completed' | 'required' | 'denied' | 'failed' | 'none';
export interface DParsed { valid: boolean; reason: string; name: string | null; state: State; text: string | null; listed: boolean }
const CONFIRM = /permission|approv|confirm|haven't granted|not granted/i, DENY = /denied|not allowed|disallowed|blocked|rejected/i;
const KNOWN_A = new Set(['system', 'assistant', 'user', 'result']), KNOWN_G = new Set(['init', 'message', 'tool_use', 'tool_result', 'error', 'result']);
/** Family X (agy 1.5.6, live, record K amendment): events carry `event` instead of `type`; a tool step is step_update {step_type: tool,
 *  tool_name, state ACTIVE|DONE|ERROR, tool_info {parameters, output | error}} keyed by conversation_id + step_index; an MCP call is
 *  call_mcp_tool {ServerName, ToolName}, named here ServerName/ToolName. */
const KNOWN_X = new Set(['init', 'step_update', 'result']);
const agyTyped = (text: string | null) => text === null ? null : text.split('\n').map((l) => {
  try { const e: unknown = JSON.parse(l); return obj(e) && typeof e.event === 'string' && !('type' in e) ? JSON.stringify({ ...e, type: e.event }) : l; } catch { return l; }
}).join('\n');
/** Family A (claude -p stream-json; an agy candidate): assistant tool_use / user tool_result / result.permission_denials / system init tools.
 *  Family G (gemini -o stream-json candidate; an agy candidate): top-level tool_use {tool_name, tool_id} / tool_result {tool_id, status}.
 *  Review #5: the name, the result and the confirmation all bind to ONE exact Xaibo call id; a second Xaibo call, a second result for it,
 *  a denial not tied to its id, or a sessions call that names no server is ambiguous attribution: invalid. */
export function parseDStream(agent: DAgent, text: string | null, truncated: boolean): DParsed {
  const bad = (reason: string): DParsed => ({ valid: false, reason, name: null, state: 'none', text: null, listed: false });
  const ev = events(agent === 'agy' ? agyTyped(text) : text, truncated);
  if ('reason' in ev) return bad(ev.reason);
  const famA = agent !== 'gemini', famG = agent !== 'claude', famX = agent === 'agy';
  const steps = new Map<string, string>(); // family X: a step's ACTIVE and its DONE/ERROR are one use of one fixed tool
  let id: string | null = null, name: string | null = null, listed = false, denial = false, ambiguous = false;
  let res: { ok: boolean; text: string | null } | null = null;
  const seen = new Set<string>(); // fix-check #3: a tool-use id may appear once across all tools
  const use = (n: unknown, i: unknown): boolean => {
    if (typeof n !== 'string' || !TOOL.test(n) || typeof i !== 'string') return false;
    if (seen.has(i)) ambiguous = true;
    seen.add(i);
    if (!ours(n)) return true;
    if (tokens(n).length === 1) { ambiguous = true; return true; } // a bare sessions tool: no server to attribute it to
    if (!namesServer(n)) return true; // another named server's tool: never ours
    if (id !== null && id !== i) ambiguous = true;
    id = i; name = n;
    return true;
  };
  const result = (i: unknown, r: { ok: boolean; text: string | null }) => { if (id === null || i !== id) return; if (res) ambiguous = true; res = r; };
  for (const e of ev.list) {
    const t = e.type as string;
    if (!(famA && KNOWN_A.has(t)) && !(famG && KNOWN_G.has(t)) && !(famX && KNOWN_X.has(t))) { if (JSON.stringify(e).includes('xaibo')) return bad('unknown-shape'); continue; }
    if (t === 'system' && Array.isArray(e.tools) && e.tools.some((x) => typeof x === 'string' && ours(x) && namesServer(x))) listed = true;
    if (t === 'result' && Array.isArray(e.permission_denials)) for (const d of e.permission_denials) {
      if (!obj(d) || typeof d.tool_name !== 'string' || !ours(d.tool_name) || !namesServer(d.tool_name)) continue;
      if (id !== null && d.tool_use_id === id) denial = true; else ambiguous = true;
    }
    if (t === 'assistant' || t === 'user') {
      for (const b of obj(e.message) && Array.isArray(e.message.content) ? e.message.content.filter(obj) : []) {
        if (t === 'assistant' && b.type === 'tool_use' && !use(b.name, b.id)) return bad('unknown-shape');
        if (t === 'user' && b.type === 'tool_result') {
          const c = b.content, txt = typeof c === 'string' ? c : Array.isArray(c) && obj(c[0]) && typeof c[0].text === 'string' ? c[0].text : null;
          result(b.tool_use_id, { ok: b.is_error !== true, text: txt });
        }
      }
    }
    if (t === 'step_update') { // review: the envelope is checked before any filtering; identity is exact and fixed per step
      const s = obj(e.step_update) ? e.step_update : null;
      const okEnv = s && typeof s.conversation_id === 'string' && Number.isInteger(s.step_index) && typeof s.step_type === 'string' && typeof s.state === 'string';
      if (!okEnv) { if (JSON.stringify(e).includes('xaibo')) return bad('unknown-shape'); continue; }
      if (s.step_type !== 'tool') continue;
      const info = obj(s.tool_info) ? s.tool_info : {}, p = obj(info.parameters) ? info.parameters : {};
      const i = (s.conversation_id as string) + ':' + String(s.step_index);
      // only call_mcp_tool {ServerName: "xaibo", ToolName: "sessions"} is ours; every other tool gets a fixed name that never matches
      const n = typeof s.tool_name !== 'string' ? null : s.tool_name !== 'call_mcp_tool' ? 'native'
        : typeof p.ServerName !== 'string' || typeof p.ToolName !== 'string' ? null : p.ServerName === 'xaibo' && p.ToolName === 'sessions' ? 'xaibo/sessions' : 'call_mcp_tool';
      if (n === null || (s.state !== 'ACTIVE' && s.state !== 'DONE' && s.state !== 'ERROR')) { if (JSON.stringify(e).includes('xaibo')) return bad('unknown-shape'); continue; }
      const known = steps.get(i);
      if (known === undefined) { if (!use(n, i)) return bad('unknown-shape'); steps.set(i, n); }
      else if (known !== n || s.state === 'ACTIVE') ambiguous = true; // a second ACTIVE, or a later update naming another tool
      if (s.state === 'DONE') result(i, { ok: true, text: typeof info.output === 'string' ? info.output : null });
      if (s.state === 'ERROR') result(i, { ok: false, text: obj(info.error) ? [info.error.type, info.error.message].filter((x) => typeof x === 'string').join(' ') : null });
    }
    if (t === 'tool_use' && !use(e.tool_name, e.tool_id)) return bad('unknown-shape');
    if (t === 'tool_result') {
      if (typeof e.tool_id !== 'string' || (e.status !== 'success' && e.status !== 'error')) return bad('unknown-shape');
      result(e.tool_id, e.status === 'success' ? { ok: true, text: typeof e.output === 'string' ? e.output : null }
        : { ok: false, text: obj(e.error) ? [e.error.type, e.error.message].filter((x) => typeof x === 'string').join(' ') : null });
    }
  }
  if (ambiguous) return bad('ambiguous-call');
  const r = res as { ok: boolean; text: string | null } | null;
  const state: State = r?.ok ? 'completed' : r ? (CONFIRM.test(r.text ?? '') ? 'required' : DENY.test(r.text ?? '') ? 'denied' : 'failed') : denial ? 'required' : 'none';
  return { valid: true, reason: 'ok', name, state, text: r?.ok ? r.text : null, listed };
}

export function evaluateDiscover(c: DCaptures): DRow[] {
  const R = (trial: string, criterion: string, result: Result, reason: string, extra: Partial<DRow> = {}): DRow => ({ agent: c.agent, trial, criterion, result, reason, ...extra });
  if (c.recovered) return [R('-', 'run', 'invalid', 'recovered')];
  const rows: DRow[] = [R('-', 'version', c.version === PINNED[c.agent] ? 'verified' : 'invalid', c.version === PINNED[c.agent] ? 'pinned' : 'version')];
  const shapes = (xs: DChange[]) => uniq(xs.map((x) => fileShape(x.tree, x.rel))).sort();
  for (const r of c.r) {
    const T = r.trial;
    if (!r.add) { rows.push(...['D-W', 'D-K', 'D-T', 'D-B'].map((k) => R(T, k, 'not-run', 'no-add'))); }
    else {
      const ch = r.add.changes, files = ch.filter((x) => !isBackup(x.rel));
      if (c.agent === 'claude') {
        const reg = uniq(ch.filter((x) => x.tree === 'home' && x.rel.startsWith('.claude/')).map((x) => x.rel.includes('/plugins/cache/') ? 'plugins-cache'
          : x.rel.includes('/plugins/marketplaces/') ? 'plugins-marketplaces' : fileEnum(x.rel)).filter((x) => x !== 'other')).sort();
        rows.push(ch.some((x) => x.tree === 'project') ? R(T, 'D-W', 'negative', 'project-write', { paths: shapes(ch) })
          : ch.some((x) => x.tree === 'cli-home') ? R(T, 'D-W', 'negative', 'cli-home-write', { paths: shapes(ch) })
          : ch.some((x) => x.tree === 'home' && !x.rel.startsWith('.claude/')) ? R(T, 'D-W', 'negative', 'outside-config', { paths: shapes(ch) })
          : files.length === 0 ? R(T, 'D-W', 'negative', 'no-write') : R(T, 'D-W', 'verified', 'recorded', { paths: shapes(files) }));
        rows.push(reg.length ? R(T, 'D-RF', 'verified', 'recorded', { paths: reg }) : R(T, 'D-RF', 'negative', 'no-registry-write'));
        rows.push(r.add.keys.some((k) => !k.diff) ? R(T, 'D-K', 'invalid', 'not-json')
          : R(T, 'D-K', 'verified', 'recorded', { paths: uniq(r.add.keys.flatMap((k) => [...k.diff!.added, ...k.diff!.removed, ...k.diff!.changed].map((p) => fileEnum(k.rel) + '#' + dshape(p)))) }));
      } else {
        rows.push(ch.some((x) => x.tree === 'project') ? R(T, 'D-W', 'negative', 'project-write', { paths: shapes(ch) }) : files.length === 0 ? R(T, 'D-W', 'negative', 'no-write')
          : files.length > 1 ? R(T, 'D-W', 'negative', 'multiple-files', { paths: shapes(files) }) : R(T, 'D-W', 'verified', 'one-file', { file: fileShape(files[0]!.tree, files[0]!.rel) }));
        const k = files.length === 1 ? r.add.keys.find((x) => x.tree === files[0]!.tree && x.rel === files[0]!.rel) : undefined;
        const d = k?.diff, paths = (ps: string[]) => uniq(ps.map(dshape));
        rows.push(files.length !== 1 ? R(T, 'D-K', 'not-run', 'no-single-file') : !d ? R(T, 'D-K', 'invalid', 'not-json')
          : d.removed.length || d.changed.length ? R(T, 'D-K', 'negative', 'other-keys-changed', { paths: paths([...d.removed, ...d.changed]) })
          : d.added.length && d.added.every((p) => p === '/mcpServers/xaibo' || p.startsWith('/mcpServers/xaibo/')) ? R(T, 'D-K', 'verified', 'only-entry-added', { paths: paths(d.added) })
          : R(T, 'D-K', 'negative', 'unexpected-keys', { paths: paths(d.added) }));
      }
      const h = r.hits[0], types = h ? uniq(h.types.map(typeShape)).sort() : [];
      rows.push(r.hits.length === 0 ? R(T, 'D-T', 'negative', 'no-entry') : r.hits.length > 1 ? R(T, 'D-T', 'negative', 'several-entries')
        : h!.env ? R(T, 'D-T', 'negative', 'env-present', { paths: types }) : h!.trust ? R(T, 'D-T', 'negative', 'trust-present', { paths: types })
        : !h!.command || !h!.args ? R(T, 'D-T', 'negative', 'command-mismatch', { paths: types }) : R(T, 'D-T', 'verified', 'no-env-no-trust', { paths: types }));
      const bk = ch.filter((x) => isBackup(x.rel) && x.kind === 'added');
      rows.push(bk.length ? R(T, 'D-B', 'verified', 'backup-created', { paths: shapes(bk) }) : R(T, 'D-B', 'verified', 'none'));
    }
    rows.push(!r.remove ? R(T, 'D-U', 'not-run', 'no-remove') : r.remove.equalS0 ? R(T, 'D-U', 'verified', 'byte-identical') : R(T, 'D-U', 'negative', 'residue', { paths: shapes(r.remove.changes) }));
  }
  /** Review #4: a parent exit cannot show that no descendant was killed. Zero attempts needs the controls detected, every audited call
   *  exiting 0 with its expected effect, AND whole-tree accounting of SIGKILLed descendants, which the supervisor does not record today:
   *  the best this row can be is unverified. Unknown or nonzero exits never verify; a 137 anywhere is an attempt. */
  const eRow = (phase: 'r' | 'l', ct: Ctl | null, exits: (number | null | undefined)[], effect: boolean) => (!ct || !ct.before.tcp || !ct.before.dns || !ct.after.tcp || !ct.after.dns ? R(phase, 'D-E', 'invalid', 'control-missed')
    : !ct.quiet ? R(phase, 'D-E', 'invalid', 'quiet-baseline') : exits.includes(137) ? R(phase, 'D-E', 'negative', 'egress-attempt')
    : exits.some((x) => x !== 0) ? R(phase, 'D-E', 'unverified', 'exit-nonzero') : !effect ? R(phase, 'D-E', 'unverified', 'effect-missing')
    : R(phase, 'D-E', 'unverified', 'no-descendant-accounting'));
  rows.push(eRow('r', c.controls.r, c.r.flatMap((r) => [r.add?.exit, r.remove?.exit, ...(r.exits ?? [])]),
    c.r.length > 0 && c.r.every((r) => r.hits.length === 1 && r.remove?.left === 0)));
  const parse = (p: Prompt | null) => (p ? parseDStream(c.agent, p.stream, p.truncated) : null);
  const load = (l: LTrial, p: Prompt | null, criterion: string): DRow => {
    const X = (result: Result, reason: string) => R(l.trial, criterion, result, reason);
    if (l.sole === false) return X('not-run', 'sole-source-refused');
    if (!l.hits) return X('not-run', 'no-registration');
    const h = l.hits[0];
    if (l.hits.length !== 1) return X('negative', 'not-sole');
    if (l.expected && (h!.tree !== l.expected.tree || h!.rel !== l.expected.rel)) return X('negative', 'unexpected-file');
    if (!h!.command || !h!.args) return X('negative', 'command-mismatch');
    if (h!.env || h!.trust) return X('negative', 'env-or-trust');
    const s = parse(p);
    if (!p || !s) return X('not-run', 'no-prompt');
    if (!s.valid) return X('invalid', s.reason);
    if (!l.refs) return X('invalid', 'no-scope');
    // review #6: the exact answer of this trial's own grant scope identifies the registration; ps is the supplementary D-Ls
    if (s.state === 'completed') return exact(refsOf(s.text), l.refs) ? X('verified', s.listed ? 'exact-answer' : 'h2') : X('negative', 'answer-mismatch');
    if (s.state === 'required' || s.state === 'denied') return X('unverified', s.state === 'required' ? 'confirmation-required' : 'denied');
    return s.state === 'none' ? X('negative', 'no-call') : X('negative', 'call-failed');
  };
  for (const l of c.l.filter((x) => !x.probe)) {
    const T = l.trial, s1 = parse(l.p1), s2 = parse(l.p2);
    rows.push(!l.list ? R(T, 'D-S', 'not-run', 'no-list') : l.list.exit === 137 ? R(T, 'D-S', 'negative', 'egress-attempt')
      : l.list.shows ? R(T, 'D-S', 'verified', 'entry-listed') : R(T, 'D-S', 'negative', 'not-listed'));
    rows.push(!s1 ? R(T, 'D-C', 'not-run', 'no-prompt') : !s1.valid ? R(T, 'D-C', 'invalid', s1.reason)
      : s1.state === 'failed' ? R(T, 'D-C', 'negative', 'call-failed') : s1.state === 'none' ? R(T, 'D-C', 'negative', 'no-call') : R(T, 'D-C', 'verified', s1.state));
    const name = s1?.name ?? s2?.name ?? null, launched = l.p1?.launched;
    rows.push(!name ? R(T, 'D-N', 'not-run', 'no-call') : R(T, 'D-N', 'verified', 'names-server', { paths: [toolShape(name)] })); // a parsed call always names xaibo
    rows.push(load(l, l.p1, 'D-L'));
    rows.push(!l.p1 ? R(T, 'D-Ls', 'not-run', 'no-prompt') : !launched ? R(T, 'D-Ls', 'invalid', 'no-sampler') : launched.some((x) => x !== l.id) ? R(T, 'D-Ls', 'negative', 'other-registration')
      : launched.length === 0 ? R(T, 'D-Ls', 'negative', 'not-launched') : R(T, 'D-Ls', 'verified', 'launched-own'));
    rows.push(l.p2 ? load(l, l.p2, 'D-L2') : s1?.state !== 'required' ? R(T, 'D-L2', 'not-run', 'not-needed') : R(T, 'D-L2', 'not-run', c.agent === 'agy' ? 'no-allow-flag' : 'budget'));
  }
  const loads = c.l.filter((l) => !l.probe);
  rows.push(eRow('l', c.controls.l, c.l.flatMap((l) => [...l.ops, ...(l.list ? [l.list.exit] : [])]), loads.length > 0 && loads.every((l) => l.hits?.length === 1 && !!l.list?.shows)));
  if (c.agent === 'gemini') {
    const pr = c.l.find((x) => x.probe), s = parse(pr?.p1 ?? null), launched = pr?.p1?.launched;
    const winner = s?.state === 'completed' ? Object.entries(pr?.cands ?? {}).find(([, refs]) => exact(refsOf(s.text), refs))?.[0] : undefined;
    rows.push(!pr ? R('probe', 'D-H', 'not-run', 'no-probe') : !s ? R('probe', 'D-H', 'not-run', 'no-prompt') : !s.valid ? R('probe', 'D-H', 'invalid', s.reason)
      : s.state === 'completed' ? (winner ? R('probe', 'D-H', 'verified', 'winner', { file: winner }) : R('probe', 'D-H', 'negative', 'answer-mismatch'))
      : s.state === 'required' || s.state === 'denied' ? R('probe', 'D-H', 'unverified', s.state === 'required' ? 'confirmation-required' : 'denied')
      : R('probe', 'D-H', 'negative', s.state === 'none' ? 'no-call' : 'call-failed'));
    if (pr?.p1) { // supplementary: which registrations the agent launched (ps), never the D-H decision
      const byId = new Map(Object.entries(pr.ids ?? {}).map(([f, i]) => [i, f]));
      rows.push(!launched ? R('probe', 'D-Hs', 'invalid', 'no-sampler') : launched.some((x) => !byId.has(x)) ? R('probe', 'D-Hs', 'invalid', 'unknown-registration')
        : launched.length === 0 ? R('probe', 'D-Hs', 'negative', 'none-launched') : new Set(launched).size > 1 ? R('probe', 'D-Hs', 'negative', 'several-launched')
        : R('probe', 'D-Hs', 'verified', 'one-launched', { file: byId.get(launched[0]!) }));
    }
    for (const layout of ['unset', 'custom']) rows.push(R(layout, 'D-H', 'unverified', 'layout-not-tested')); // step R facts only (no signed-in state there)
  }
  rows.push(c.projectChanged === null ? R('-', 'D-P', 'invalid', 'not-measured') : c.projectChanged ? R('-', 'D-P', 'negative', 'project-changed') : R('-', 'D-P', 'verified', 'unchanged'));
  const g = Object.values(c.guards);
  rows.push(g.length === 0 || g.includes(null) ? R('-', 'guard', 'invalid', 'not-compared') : g.includes('DIFF') ? R('-', 'guard', 'negative', 'guard-diff') : R('-', 'guard', 'verified', 'match'));
  if (c.emergency) rows.push(R('-', 'restore', 'negative', 'emergency-restore'));
  rows.push(R('-', 'credential-changed', 'verified', c.credentialChanged ? 'yes' : 'no')); // record K amendment: credential files are never restored, only reported
  return rows;
}
