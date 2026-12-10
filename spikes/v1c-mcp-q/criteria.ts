// V1C SG block record H (D-C-06, D-C-07): pure criteria over the block's private captures. One row per criterion: verified / negative /
// unverified / not-run / invalid + a reason enum. Rows carry enums, a file-name enum and key paths in the closed vocabulary only (shape()).
// Every agent behaviour is UNVERIFIED until a valid capture shows it; anything missing, malformed or truncated is invalid, never verified.
export type Result = 'verified' | 'negative' | 'unverified' | 'not-run' | 'invalid';
export interface Row { part: 'q' | 'c1'; criterion: string; result: Result; reason: string; file?: string; paths?: string[] }
export interface Control { tcp: boolean; dns: boolean } // true: the attempt was killed (detected)
type Guards = Record<string, 'MATCH' | 'DIFF' | null>;
export interface QCaptures {
  version: string | null; parse: { exit: number; match: boolean } | null;
  /** GC-2 e3: start P's recorded exit (null: not recorded); the stream counts only after a clean exit */
  stream: string | null; truncated: boolean; pexit: number | null; expected: string[];
  removal: { bytesEqual: boolean; grantGone: boolean } | null;
  lsof: { samples: number; nonLoopback: boolean } | null;
  audit: { before: Control; after: Control; quiet: boolean; exchangeValid: boolean; list: boolean; refs: string[] | null; exit: { code: number | null; signal: string | null } } | null;
  guards: Guards; recovered: boolean; emergency: boolean; projectChanged: boolean;
}
export interface Change { tree: 'profile' | 'cli-home' | 'project'; rel: string; kind: 'added' | 'deleted' | 'modified' }
export interface KeyDiff { added: string[]; removed: string[]; changed: string[] }
export interface Op { exit: number; changes: Change[]; keys?: KeyDiff | null }
export interface C1Captures {
  version: string | null; add: Op | null; remove: (Op & { equalS0: boolean; sameParse: boolean }) | null;
  foreign: Op | null; changed: Op | null; /** every other audited call (add2, optadd, optremove): C1-E only */ others?: Op[]; controls: { before: Control; after: Control; quiet: boolean } | null;
  optional: { stream: string | null; truncated: boolean } | null; expected: string[];
  guards: Guards; recovered: boolean; emergency: boolean;
}

export const CODEX_VERSION = '0.160.0', CLAUDE_VERSION = '2.1.341'; // owner 2026-12-09: the installed Claude auto-updated; pin moved from 2.1.340 (D-C-08, from 2.1.337) for the 2.1.341 J-Q + T11
const VOCAB = new Set(['mcpServers', 'xaibo', 'command', 'args', 'type', 'env', 'projects']);
/** A key path in the closed vocabulary: every other segment (paths, emails, ids, indices, foreign names) becomes <dyn>. */
export const shape = (p: string) => p.split('/').map((s, i) => (i === 0 || VOCAB.has(s) ? s : '<dyn>')).join('/');
const FILES = new Set(['.claude.json', 'settings.json', 'settings.local.json', '.mcp.json']);
const fileEnum = (rel: string) => { const b = rel.split('/').at(-1) ?? ''; return FILES.has(b) ? b : 'other'; };
const isBackup = (rel: string) => /backup|\.bak$/i.test(rel.split('/').at(-1) ?? '');
const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The refs of a sessions envelope, or null when it is not one (every item must carry a string ref). */
export function refsOf(text: string | null): string[] | null {
  let d: unknown;
  try { d = JSON.parse(text ?? ''); } catch { return null; }
  if (!obj(d) || !Array.isArray(d.items)) return null;
  const refs = d.items.map((i) => (obj(i) && typeof i.ref === 'string' ? i.ref : null));
  return refs.every((r) => r !== null) ? refs as string[] : null;
}
export const exact = (refs: string[] | null, expected: string[]) =>
  !!refs && expected.length > 0 && refs.length === expected.length && new Set(refs).size === refs.length && expected.every((e) => refs.includes(e));

export interface Call { ok: boolean; text: string | null }
export interface Parsed { valid: boolean; reason: string; call: Call | null; listed: boolean; approval: boolean }
export function events(text: string | null, truncated: boolean): { list: Record<string, unknown>[] } | { reason: string } {
  if (text === null) return { reason: 'no-stream' };
  if (truncated) return { reason: 'truncated' };
  const list: Record<string, unknown>[] = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    let e: unknown;
    try { e = JSON.parse(l); } catch { return { reason: 'stream-malformed' }; }
    if (!obj(e) || typeof e.type !== 'string') return { reason: 'stream-malformed' };
    list.push(e);
  }
  return { list };
}
const bad = (reason: string): Parsed => ({ valid: false, reason, call: null, listed: false, approval: false });

/** codex exec --json (candidate shapes, checked against the 0.160.0 binary's strings): item.completed / mcp_tool_call items. */
export function codexStream(text: string | null, truncated: boolean): Parsed {
  const ev = events(text, truncated);
  if ('reason' in ev) return bad(ev.reason);
  let call: Call | null = null, listed = false, approval = false;
  for (const e of ev.list) {
    const item = obj(e.item) ? e.item : null;
    const kinds = [e.type as string, typeof item?.type === 'string' ? item.type : ''];
    if (kinds.some((k) => k.includes('approval'))) approval = true;
    const lst = e.type === 'item.completed' && item?.type === 'mcp_list_tools' && item.status === 'completed' && (item.error === null || item.error === undefined) ? item : null; // review #8: one completed shape, before the call
    if (!call && lst && lst.server === 'xaibo' && Array.isArray(lst.tools) && lst.tools.some((t) => t === 'sessions' || (obj(t) && t.name === 'sessions'))) listed = true;
    if (e.type === 'item.completed' && item?.type === 'mcp_tool_call' && item.server === 'xaibo' && item.tool === 'sessions') {
      if (typeof item.status !== 'string' || !('error' in item) || !obj(item.result) && item.result !== null && item.result !== undefined) return bad('unknown-shape');
      const content = obj(item.result) && Array.isArray(item.result.content) ? item.result.content : [];
      const first = content[0];
      const res = obj(item.result) ? item.result : {};
      call = { ok: item.status === 'completed' && (item.error === null || item.error === undefined) && res.isError !== true && res.is_error !== true, text: obj(first) && typeof first.text === 'string' ? first.text : null };
    }
  }
  return { valid: true, reason: 'ok', call, listed, approval };
}

/** claude -p --output-format stream-json: an assistant tool_use for mcp__xaibo__sessions and the user tool_result answering it. */
export function claudeStream(text: string | null, truncated: boolean): Parsed {
  const ev = events(text, truncated);
  if ('reason' in ev) return bad(ev.reason);
  const blocks = (e: Record<string, unknown>) => (obj(e.message) && Array.isArray(e.message.content) ? e.message.content.filter(obj) : []);
  const ids = new Set<unknown>();
  let call: Call | null = null;
  for (const e of ev.list) for (const b of blocks(e)) {
    if (e.type === 'assistant' && b.type === 'tool_use' && b.name === 'mcp__xaibo__sessions') { ids.add(b.id); call ??= { ok: false, text: null }; }
    if (e.type === 'user' && b.type === 'tool_result' && ids.has(b.tool_use_id)) {
      const c = b.content, t = typeof c === 'string' ? c : Array.isArray(c) && obj(c[0]) && typeof c[0].text === 'string' ? c[0].text : null;
      call = { ok: b.is_error !== true, text: t };
    }
  }
  return { valid: true, reason: 'ok', call, listed: false, approval: false };
}

function callRow(part: Row['part'], criterion: string, p: Parsed, expected: string[]): Row {
  const r = (result: Result, reason: string): Row => ({ part, criterion, result, reason });
  if (!p.valid) return r('invalid', p.reason);
  if (p.approval) return r('negative', 'approval-required');
  if (!p.call) return r('negative', 'no-call');
  if (!p.call.ok) return r('negative', 'call-failed');
  return exact(refsOf(p.call.text), expected) ? r('verified', 'exact-answer') : r('negative', 'answer-mismatch');
}
const allDetected = (c: Control) => c.tcp && c.dns;
function guardRow(part: Row['part'], g: Guards): Row {
  const v = Object.values(g);
  return { part, criterion: 'guard', ...(v.length === 0 || v.includes(null) ? { result: 'invalid', reason: 'not-compared' } as const
    : v.includes('DIFF') ? { result: 'negative', reason: 'guard-diff' } as const : { result: 'verified', reason: 'match' } as const) };
}
const ok = (rows: Row[], c: string) => rows.find((r) => r.criterion === c)?.result === 'verified';

export function evaluateQ(c: QCaptures): Row[] {
  if (c.recovered) return [{ part: 'q', criterion: 'run', result: 'invalid', reason: 'recovered' }];
  const R = (criterion: string, result: Result, reason: string): Row => ({ part: 'q', criterion, result, reason });
  const rows: Row[] = [R('version', c.version === CODEX_VERSION ? 'verified' : 'invalid', c.version === CODEX_VERSION ? 'pinned' : 'version')];
  rows.push(!c.parse ? R('C-Q1', 'not-run', 'no-parse') : c.parse.exit !== 0 ? R('C-Q1', 'negative', 'parse-failed') : R('C-Q1', c.parse.match ? 'verified' : 'negative', c.parse.match ? 'block-accepted' : 'mismatch'));
  const s = c.pexit !== 0 ? bad('prompt-exit') : codexStream(c.stream, c.truncated);
  rows.push(!s.valid ? R('C-Q2', 'invalid', s.reason) : s.listed ? R('C-Q2', 'verified', 'list-event') : R('C-Q2', 'unverified', 'no-list-event'));
  rows.push(callRow('q', 'C-Q3', s, c.expected));
  rows.push(!c.audit ? R('C-Q2d', 'not-run', 'no-audit') : R('C-Q2d', c.audit.list ? 'verified' : 'negative', c.audit.list ? 'direct-client' : 'no-list'));
  rows.push(!c.lsof ? R('C-Q4s', 'not-run', 'no-sampler') : c.lsof.nonLoopback ? R('C-Q4s', 'negative', 'socket-seen') : c.lsof.samples === 0 ? R('C-Q4s', 'invalid', 'no-samples') : R('C-Q4s', 'verified', 'supplementary'));
  const a = c.audit;
  rows.push(!a ? R('C-Q4a', 'not-run', 'no-audit')
    : !allDetected(a.before) || !allDetected(a.after) ? R('C-Q4a', 'invalid', 'control-missed')
    : !a.quiet ? R('C-Q4a', 'invalid', 'quiet-baseline')
    : a.exit.signal === 'SIGKILL' ? R('C-Q4a', 'negative', 'egress-attempt')
    : a.exchangeValid !== true ? R('C-Q4a', 'invalid', 'malformed-exchange') // GC-2 e4
    : a.exit.signal !== null || a.exit.code !== 0 ? R('C-Q4a', 'invalid', 'helper-exit')
    : !exact(a.refs, c.expected) ? R('C-Q4a', 'invalid', 'answer-mismatch') : R('C-Q4a', 'verified', 'direct-client-audited'));
  rows.push(!c.removal ? R('C-Q5', 'invalid', 'not-measured') : R('C-Q5', c.removal.bytesEqual ? 'verified' : 'negative', c.removal.bytesEqual ? 'byte-identical' : 'bytes-differ'));
  rows.push(!c.removal ? R('C-Q6', 'invalid', 'not-measured') : R('C-Q6', c.removal.grantGone ? 'verified' : 'negative', c.removal.grantGone ? 'revoked' : 'grant-left'));
  rows.push(guardRow('q', c.guards));
  const failed = ['version', 'C-Q1', 'C-Q3', 'C-Q4a', 'C-Q5', 'C-Q6', 'guard'].find((k) => !ok(rows, k));
  const q2 = rows.find((r) => r.criterion === 'C-Q2')!;
  rows.push(c.emergency ? R('pass', 'negative', 'emergency-restore') : c.projectChanged ? R('pass', 'negative', 'project-changed')
    : failed ? R('pass', 'negative', failed) : q2.result === 'verified' ? R('pass', 'verified', 'all') : q2.result === 'unverified' ? R('pass', 'verified', 'h2') : R('pass', 'negative', 'C-Q2'));
  return rows;
}

export function evaluateC1(c: C1Captures): Row[] {
  if (c.recovered) return [{ part: 'c1', criterion: 'run', result: 'invalid', reason: 'recovered' }];
  const R = (criterion: string, result: Result, reason: string, extra: Partial<Row> = {}): Row => ({ part: 'c1', criterion, result, reason, ...extra });
  const paths = (ps: string[]) => [...new Set(ps.map(shape))];
  const rows: Row[] = [R('version', c.version === CLAUDE_VERSION ? 'verified' : 'invalid', c.version === CLAUDE_VERSION ? 'pinned' : 'version')];
  const add = c.add;
  if (!add) rows.push(R('C1-W', 'not-run', 'no-add'), R('C1-K', 'not-run', 'no-add'), R('C1-B', 'not-run', 'no-add'));
  else {
    const files = add.changes.filter((x) => !isBackup(x.rel));
    const elsewhere = add.changes.some((x) => x.tree !== 'profile' || fileEnum(x.rel) === '.mcp.json');
    rows.push(elsewhere ? R('C1-W', 'negative', 'repository-or-home-write') : files.length === 0 ? R('C1-W', 'negative', 'no-write')
      : files.length > 1 ? R('C1-W', 'negative', 'multiple-files') : !files[0]!.rel.startsWith('.claude/') ? R('C1-W', 'negative', 'outside-config', { file: fileEnum(files[0]!.rel) })
      : R('C1-W', 'verified', 'one-config-file', { file: fileEnum(files[0]!.rel) }));
    const k = add.keys;
    rows.push(!k ? R('C1-K', 'invalid', 'not-json') : k.removed.length || k.changed.length ? R('C1-K', 'negative', 'other-keys-changed', { paths: paths([...k.removed, ...k.changed]) })
      : k.added.length && k.added.every((p) => p === '/mcpServers/xaibo' || p.startsWith('/mcpServers/xaibo/')) ? R('C1-K', 'verified', 'only-entry-added', { paths: paths(k.added) })
      : R('C1-K', 'negative', 'unexpected-keys', { paths: paths(k.added) }));
    rows.push(R('C1-B', 'verified', add.changes.some((x) => isBackup(x.rel)) ? 'backup-created' : 'none'));
  }
  const rm = c.remove;
  rows.push(!rm ? R('C1-R', 'not-run', 'no-remove') : rm.equalS0 ? R('C1-R', 'verified', 'byte-identical')
    : rm.sameParse ? R('C1-R', 'negative', 'format-not-preserved') : R('C1-R', 'negative', 'residue', { paths: paths([...(rm.keys?.added ?? []), ...(rm.keys?.removed ?? []), ...(rm.keys?.changed ?? [])]) }));
  const ops = [add, rm, c.foreign, c.changed, ...(c.others ?? [])].filter((x): x is Op => !!x);
  const ct = c.controls;
  rows.push(!ct || !allDetected(ct.before) || !allDetected(ct.after) ? R('C1-E', 'invalid', 'control-missed') : !ct.quiet ? R('C1-E', 'invalid', 'quiet-baseline')
    : ops.some((o) => o.exit === 137) ? R('C1-E', 'negative', 'egress-attempt') : R('C1-E', 'verified', 'zero-attempts'));
  const refusal = (x: Op | null, id: string, accepted: string) => (!x ? R(id, 'not-run', 'no-case') : x.exit === 137 ? R(id, 'negative', 'egress-attempt') : x.exit >= 128 ? R(id, 'invalid', 'signal')
    : x.exit !== 0 && x.changes.length === 0 ? R(id, 'verified', 'refused-unchanged')
    : x.exit !== 0 ? R(id, 'negative', 'refused-but-changed') : R(id, 'negative', accepted));
  rows.push(refusal(c.foreign, 'C1-F', 'overwrites-foreign'), refusal(c.changed, 'C1-X', 'removes-changed-entry'));
  rows.push(!c.optional ? R('C1-A', 'not-run', 'skipped') : callRow('c1', 'C1-A', claudeStream(c.optional.stream, c.optional.truncated), c.expected));
  rows.push(guardRow('c1', c.guards));
  const failed = ['version', 'C1-W', 'C1-K', 'C1-R', 'C1-E', 'C1-F', 'C1-X', 'guard'].find((k) => !ok(rows, k));
  rows.push(c.emergency ? R('qualified', 'negative', 'emergency-restore') : failed ? R('qualified', 'negative', failed) : R('qualified', 'verified', 'cli-primitive-only'));
  return rows;
}
