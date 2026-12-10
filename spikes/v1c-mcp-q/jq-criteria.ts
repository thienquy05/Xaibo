// V1C J-Q agy (record J section 2, record L r2.1 section 4): pure rows over the jq part's private captures (spikes/v1c-mcp-q/jq.ts), the
// production qualification of Xaibo's agy-mcp route on agy-a. One row per criterion: verified / negative / invalid / not-run + a reason enum;
// never a value, id, path or count. Q-P1 records the native confirmation state (any valid state verifies; a missing or invalid stream fails
// the pass). Streams are discover-criteria's family X (agy 1.5.6): anything unknown that mentions xaibo is invalid.
import { exact, refsOf, type Control, type Result } from './criteria.ts';
import { PINNED, parseDStream, type DChange, type Hit, type Prompt } from './discover-criteria.ts';

export const AGY_FILE = '.gemini/config/mcp_config.json'; // the route's one file, relative to the agy-a home
export const DENIED_TEXT = 'Xaibo access not granted'; // src/mcp/tools.ts: the complete denial payload
/** One direct-client exchange (H1), judged as a whole (judgeExchange): valid = exactly one result per request id 1..3, nothing else. */
export interface JCall { valid: boolean; list: boolean; refs: string[] | null; denied: boolean; exit: { code: number | null; signal: string | null } }
export type PreState = 'absent' | 'zero-byte' | 'empty-object' | 'other';
/** Record L section 4: production removal byte-identical for both of these pre-states. */
export const PAIR = ['zero-byte', 'empty-object'] as const;
export type PairState = typeof PAIR[number];
/** A production removal: conflicts, bytes against the spike-controlled pre-state, grant and record gone; untouched = between snapshots
 *  around the production operation, before any spike restoration, nothing changed in agy-a's home or the project except Xaibo's
 *  /mcpServers/xaibo (credential-named entries excepted). */
export interface Removal { pre: PreState; conflicts: number; bytesEqual: boolean; grantGone: boolean; recordGone: boolean; untouched: boolean }
export interface JQCaptures {
  version: string | null; id: string | null; expected: string[];
  /** Q-I sole source (discover's scan before install) and the entries found after it */
  sole: boolean | null; hits: Hit[] | null;
  /** Q-I: offer before install, registered() after, every home/project change against S0, the entry exact, every other key kept, the
   *  data dir holding this one grant only */
  install: { offer: string; registered: string; changes: DChange[]; exact: boolean; othersKept: boolean; soleGrant: boolean } | null;
  list: { exit: number; shows: boolean } | null;
  p1: Prompt | null; p2: Prompt | null;
  removal: Removal | null;
  unlisted: { exit: number; gone: boolean } | null;
  /** Fix-check #3: the spike-set pre-states the original did not cover (zero-byte, empty-object), production install and removal, no prompt */
  cases: Partial<Record<PairState, Removal & { registered: string; restored: boolean }>>;
  foreign: { offer: string; refused: string | null; unchanged: boolean; restored: boolean; untouched: boolean } | null;
  changed: { conflict: boolean; kept: boolean; grantGone: boolean; restored: boolean; untouched: boolean } | null;
  audit: AuditCapture | null;
  guards: Record<string, 'MATCH' | 'DIFF' | null>; recovered: boolean; emergency: boolean; credentialChanged: boolean; projectChanged: boolean | null;
}
export interface JRow { agent: 'agy'; criterion: string; result: Result; reason: string }

/** Every required row; credential-changed is a record. */
export const REQUIRED = ['version', 'Q-I', 'Q-L', 'Q-P1', 'Q-P2', 'Q-Ls', 'Q-R0', 'Q-R-zero-byte', 'Q-R-empty-object', 'Q-F', 'Q-X', 'Q-A-list', 'Q-A-call', 'Q-A-empty', 'Q-A-ungranted',
  'Q-A-revoke', 'Q-A-controls', 'Q-A-egress', 'Q-K', 'guard'] as const;

const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
/** Fix-check #2: whether any seeded ref occurs as a token (not inside a longer word) in any decoded string or key of v, also inside strings
 *  that are themselves JSON (decoded recursively, depth-bounded; a string still JSON-shaped at the bound counts as a leak: fail closed). */
export function mentions(v: unknown, seeded: string[], depth = 4): boolean {
  if (!seeded.length) return false;
  const re = new RegExp('(?<![A-Za-z0-9_])(' + seeded.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?![A-Za-z0-9_])');
  const walk = (x: unknown, d: number): boolean => {
    if (typeof x === 'string') {
      if (re.test(x)) return true;
      const t = x.trim();
      if (!/^[[{"]/.test(t)) return false;
      let inner: unknown;
      try { inner = JSON.parse(t); } catch { return false; }
      return d <= 0 || walk(inner, d - 1);
    }
    if (Array.isArray(x)) return x.some((y) => walk(y, d));
    if (obj(x)) return Object.entries(x).some(([k, y]) => re.test(k) || walk(y, d));
    return false;
  };
  return walk(v, depth);
}
/** Review #2: the complete exchange. Exactly one JSON-RPC result for each of the ids 1..3, no other frame and no unconsumed stdout tail (a
 *  duplicate, an extra or malformed frame, an error response, bytes after the last newline: invalid); id 3 carries exactly one text block
 *  and nothing but content/isError. A denial is the complete denial payload (isError true, the fixed text) with no seeded ref anywhere. */
export function judgeExchange(x: { frames: unknown[]; code: number | null; signal: string | null; tail: string }, seeded: string[]): JCall {
  const exit = { code: x.code, signal: x.signal }, bad: JCall = { valid: false, list: false, refs: null, denied: false, exit };
  if (x.tail !== '') return bad;
  const by = new Map<number, Record<string, unknown>>();
  for (const f of x.frames) {
    if (!obj(f) || f.jsonrpc !== '2.0' || typeof f.id !== 'number' || ![1, 2, 3].includes(f.id) || by.has(f.id) || !obj(f.result) || 'error' in f
      || Object.keys(f).some((k) => k !== 'jsonrpc' && k !== 'id' && k !== 'result')) return bad;
    by.set(f.id, f.result);
  }
  const tools = by.get(2)?.tools, r = by.get(3), content = r?.content;
  if (by.size !== 3 || !Array.isArray(tools) || !r || !Array.isArray(content) || content.length !== 1 || !obj(content[0]) || content[0].type !== 'text'
    || typeof content[0].text !== 'string' || Object.keys(content[0]).some((k) => k !== 'type' && k !== 'text')
    || Object.keys(r).some((k) => k !== 'content' && k !== 'isError') || ('isError' in r && typeof r.isError !== 'boolean')) return bad;
  const text = content[0].text, leak = mentions(x.frames, seeded);
  return { valid: true, list: tools.some((t) => obj(t) && t.name === 'sessions'), refs: r.isError === true ? null : refsOf(text),
    denied: r.isError === true && text === DENIED_TEXT && !leak, exit };
}

/** The audited direct client's exchanges (H1) as jq.ts auditAgent records them; cached: J-Q claude's revoked registrations, if any. */
export interface AuditCapture { before: Control; after: Control; quiet: boolean; revoked: boolean; scoped: JCall; empty: JCall; ungranted: JCall; revoke: JCall; cached?: JCall[] }
/** Q-A rows (H1, agent-independent; the J-Q claude part reuses them): list, call, empty, ungranted, revoke, egress, controls. */
export function auditRows<T extends { result: Result }>(a: AuditCapture | null, expected: string[], R: (criterion: string, result: Result, reason: string) => T): T[] {
  if (!a) return ['Q-A-list', 'Q-A-call', 'Q-A-empty', 'Q-A-ungranted', 'Q-A-revoke', 'Q-A-egress', 'Q-A-controls'].map((k) => R(k, 'not-run', 'no-audit'));
  const rows: T[] = [];
  const calls = [a.scoped, a.empty, a.ungranted, a.revoke, ...(a.cached ?? [])], detected = (t: Control) => t.tcp && t.dns;
  const ctl = !detected(a.before) || !detected(a.after) ? R('Q-A-controls', 'invalid', 'control-missed') : !a.quiet ? R('Q-A-controls', 'invalid', 'quiet-baseline') : R('Q-A-controls', 'verified', 'detected');
  const v = (k: string, j: JCall, row: () => T) => (j.valid ? row() : R(k, 'invalid', 'malformed-exchange'));
  const denied = (k: string, j: JCall) => v(k, j, () => (j.denied && j.refs === null ? R(k, 'verified', 'denied') : R(k, 'negative', 'answered')));
  rows.push(v('Q-A-list', a.scoped, () => (a.scoped.list ? R('Q-A-list', 'verified', 'sessions-listed') : R('Q-A-list', 'negative', 'not-listed'))));
  rows.push(v('Q-A-call', a.scoped, () => (exact(a.scoped.refs, expected) ? R('Q-A-call', 'verified', 'exact-answer') : R('Q-A-call', 'negative', 'answer-mismatch'))));
  rows.push(denied('Q-A-empty', a.empty), denied('Q-A-ungranted', a.ungranted));
  rows.push(a.revoke.valid && (!a.revoke.list || !a.revoked) ? R('Q-A-revoke', 'invalid', 'not-revoked-after-initialize') : denied('Q-A-revoke', a.revoke));
  rows.push(calls.some((j) => j.exit.signal === 'SIGKILL') ? R('Q-A-egress', 'negative', 'egress-attempt') : ctl.result !== 'verified' ? R('Q-A-egress', 'invalid', 'controls')
    : calls.some((j) => j.exit.signal !== null || j.exit.code !== 0) ? R('Q-A-egress', 'invalid', 'helper-exit') : R('Q-A-egress', 'verified', 'zero-attempts'));
  rows.push(ctl);
  return rows;
}

/** GC-2 e3: a prompt's stream counts only after a recorded clean exit (0: no signal); missing (-1), nonzero or signalled: invalid. */
export const promptStream = (a: 'agy' | 'claude', p: Prompt | null) => p && (p.exit !== 0 ? { ...parseDStream(a, null, false), reason: 'prompt-exit' } : parseDStream(a, p.stream, p.truncated));
export function evaluateJQ(c: JQCaptures): JRow[] {
  const R = (criterion: string, result: Result, reason: string): JRow => ({ agent: 'agy', criterion, result, reason });
  if (c.recovered) return [R('run', 'invalid', 'recovered')];
  const rows: JRow[] = [c.version === PINNED.agy ? R('version', 'verified', 'pinned') : R('version', 'invalid', 'version')];
  const i = c.install, h = c.hits?.[0];
  const other = i?.changes.filter((x) => !(x.tree === 'home' && x.rel === AGY_FILE)) ?? [];
  rows.push(c.sole === false ? R('Q-I', 'negative', 'not-sole') : !i ? R('Q-I', 'not-run', 'no-install') : c.sole !== true ? R('Q-I', 'invalid', 'no-sole-scan')
    : i.offer !== 'absent' ? R('Q-I', 'negative', 'offer-not-absent') : i.registered !== 'yes' ? R('Q-I', 'negative', 'not-registered')
    : other.some((x) => x.tree === 'project') ? R('Q-I', 'negative', 'project-write') : other.length ? R('Q-I', 'negative', 'other-file-changed')
    : i.changes.length === 0 ? R('Q-I', 'negative', 'no-write') : !i.exact ? R('Q-I', 'negative', 'entry-mismatch')
    : !i.othersKept ? R('Q-I', 'negative', 'other-keys-changed') : !i.soleGrant ? R('Q-I', 'negative', 'other-grant')
    : c.hits?.length !== 1 || !h!.command || !h!.args || h!.env || h!.trust ? R('Q-I', 'negative', 'not-sole-entry') : R('Q-I', 'verified', 'one-file-exact-entry'));
  const listRow = (k: string, l: { exit: number } | null, ok: boolean, yes: string, no: string) => (!l ? R(k, 'not-run', 'no-list')
    : l.exit === 137 ? R(k, 'negative', 'egress-attempt') : l.exit !== 0 ? R(k, 'negative', 'list-failed') : ok ? R(k, 'verified', yes) : R(k, 'negative', no));
  rows.push(listRow('Q-L', c.list, !!c.list?.shows, 'entry-listed', 'not-listed'));
  const s1 = promptStream('agy', c.p1), s2 = promptStream('agy', c.p2);
  rows.push(!s1 ? R('Q-P1', 'not-run', 'no-prompt') : !s1.valid ? R('Q-P1', 'invalid', s1.reason) : R('Q-P1', 'verified', s1.state)); // the recorded native state
  rows.push(!s2 ? R('Q-P2', 'not-run', s1?.valid && s1.state === 'required' ? 'no-prompt' : 'not-blocked') : !s2.valid ? R('Q-P2', 'invalid', s2.reason)
    : s2.state === 'completed' ? (exact(refsOf(s2.text), c.expected) ? R('Q-P2', 'verified', 'exact-answer') : R('Q-P2', 'negative', 'answer-mismatch'))
    : s2.state === 'required' ? R('Q-P2', 'negative', 'confirmation-required') : s2.state === 'denied' ? R('Q-P2', 'negative', 'denied')
    : R('Q-P2', 'negative', s2.state === 'none' ? 'no-call' : 'call-failed'));
  // review #3: the launched set over both prompts is exactly {this registration}, and the answering prompt launched it
  const launched = new Set([...(c.p1?.launched ?? []), ...(c.p2?.launched ?? [])]);
  rows.push(!c.p2 ? R('Q-Ls', 'not-run', 'no-prompt') : !c.p2.launched || !c.p1?.launched ? R('Q-Ls', 'invalid', 'no-sampler')
    : !c.id || [...launched].some((x) => x !== c.id) ? R('Q-Ls', 'negative', 'other-registration') : !c.p2.launched.includes(c.id) ? R('Q-Ls', 'negative', 'not-launched')
    : R('Q-Ls', 'verified', 'launched-own'));
  const removal = (k: string, r: Removal | null, none: string) => (!r ? R(k, 'not-run', none) : r.conflicts ? R(k, 'negative', 'conflict') : !r.bytesEqual ? R(k, 'negative', 'bytes-differ')
    : !r.grantGone ? R(k, 'negative', 'grant-left') : !r.recordGone ? R(k, 'negative', 'record-left') : null);
  const r0 = c.removal;
  rows.push(removal('Q-R0', r0, 'no-removal') ?? listRow('Q-R0', c.unlisted, !!c.unlisted?.gone, 'byte-identical-' + r0!.pre, 'still-listed'));
  for (const p of PAIR) { // one row per required pre-state: the original removal when it had it, else the spike-set case
    const k = 'Q-R-' + p, s = c.cases[p];
    if (r0?.pre === p) rows.push(removal(k, r0, 'no-removal') ?? R(k, 'verified', 'byte-identical-original'));
    else rows.push(s && s.registered !== 'yes' ? R(k, 'negative', 'not-registered') : removal(k, s ?? null, 'no-case') ?? (s!.pre !== p ? R(k, 'invalid', 'pre-state-mismatch')
      : !s!.restored ? R(k, 'negative', 'not-restored') : R(k, 'verified', 'byte-identical-spike-set')));
  }
  const f = c.foreign;
  rows.push(!f ? R('Q-F', 'not-run', 'no-case') : f.offer !== 'conflict' ? R('Q-F', 'negative', 'offer-not-conflict') : f.refused !== 'existing' ? R('Q-F', 'negative', 'not-refused')
    : !f.unchanged ? R('Q-F', 'negative', 'route-wrote') : !f.restored ? R('Q-F', 'negative', 'not-restored') : R('Q-F', 'verified', 'refused-unchanged'));
  const x = c.changed;
  rows.push(!x ? R('Q-X', 'not-run', 'no-case') : !x.conflict ? R('Q-X', 'negative', 'no-conflict') : !x.kept ? R('Q-X', 'negative', 'changed-value-removed')
    : !x.grantGone ? R('Q-X', 'negative', 'grant-left') : !x.restored ? R('Q-X', 'negative', 'not-restored') : R('Q-X', 'verified', 'conflict-kept-revoked'));
  rows.push(...auditRows(c.audit, c.expected, R));
  // review #1: unrelated settings judged around every production operation (install, both removals, both conflict cases), before any
  // spike restoration; the project over the whole run (EC-37)
  const ms = [c.removal?.untouched, c.foreign?.untouched, c.changed?.untouched, ...Object.values(c.cases).map((s) => s.untouched)];
  rows.push(!i || ms.some((m) => m === undefined) || !Object.keys(c.cases).length || c.projectChanged === null ? R('Q-K', 'not-run', 'not-measured') : c.projectChanged || other.some((y) => y.tree === 'project') ? R('Q-K', 'negative', 'project-changed')
    : other.length || !i.othersKept || ms.includes(false) ? R('Q-K', 'negative', 'settings-changed') : R('Q-K', 'verified', 'kept'));
  const g = Object.values(c.guards);
  rows.push(g.length === 0 || g.includes(null) ? R('guard', 'invalid', 'not-compared') : g.includes('DIFF') ? R('guard', 'negative', 'guard-diff') : R('guard', 'verified', 'match'));
  if (c.emergency) rows.push(R('restore', 'negative', 'emergency-restore'));
  rows.push(R('credential-changed', 'verified', c.credentialChanged ? 'yes' : 'no')); // record K amendment: never restored, only reported
  const failed = REQUIRED.find((k) => rows.find((y) => y.criterion === k)?.result !== 'verified');
  rows.push(c.emergency ? R('pass', 'negative', 'emergency-restore') : failed ? R('pass', 'negative', failed) : R('pass', 'verified', 'all'));
  return rows;
}
