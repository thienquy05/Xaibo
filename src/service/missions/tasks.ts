// XAIBO-PROD-633 (V1M-T02; plan v1-M, design .handoff/v1m-t02-design.md and its security review): the bounded, versioned
// tasks.json schema. Hard failures (size, encoding, JSON, duplicate keys, version, shape) return no document; semantic problems
// (ids, deps, DAG, acceptance coverage, claims, checks, control characters, private identifiers) are returned for correction and
// lock approval. Problems name ids, codes or pattern ids, never content. Overlapping claims across tasks are not a problem: they
// serialize at dispatch (T06). Research tasks validate and stay visible but never dispatch.
import { Ajv2020 } from 'ajv/dist/2020.js';
import { PATTERNS } from '../../shared/secret-patterns.ts';
import { CEILINGS } from './ceilings.ts';

export const TASKS_SCHEMA = 1;
export const MAX_TASKS_BYTES = CEILINGS.tasksBytes.max;
export const ROLES = ['code', 'test', 'research', 'review'] as const;
export type Role = typeof ROLES[number];
export interface Check { executable: string; args: string[]; cwd: string; timeoutSec: number }
export interface Task {
  id: string; title: string; role: Role; tier: 'small' | 'large'; deps: string[]; claims: string[]; acceptance: string[];
  /** Routing suggestions only: never override policy or routing (FR-62). */
  agent: string; tags: string[]; checks: Check[];
}
export interface Question { id: string; text: string; blocking: boolean; default?: string }
export interface TasksDoc { schemaVersion: 1; acceptance: { id: string; text: string }[]; questions: Question[]; tasks: Task[] }
export interface Problem { code: string; at?: string }

const ID = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' };
const TEXT = { type: 'string', minLength: 1, maxLength: 2000 };
const PATH = { type: 'string', maxLength: 1024 }; // path rules are semantic problems, so the owner sees which claim
const ids = (max: number) => ({ type: 'array', maxItems: max, items: ID });
const obj = (required: string[], properties: Record<string, unknown>) => ({ type: 'object', additionalProperties: false, required, properties });
const SCHEMA = obj(['schemaVersion', 'acceptance', 'questions', 'tasks'], {
  schemaVersion: { type: 'integer' },
  acceptance: { type: 'array', minItems: 1, maxItems: 200, items: obj(['id', 'text'], { id: ID, text: TEXT }) },
  questions: { type: 'array', maxItems: 100, items: obj(['id', 'text', 'blocking'], { id: ID, text: TEXT, blocking: { type: 'boolean' }, default: TEXT }) },
  tasks: { type: 'array', minItems: 1, maxItems: CEILINGS.tasks.max, items: obj(['id', 'title', 'role', 'tier', 'deps', 'claims', 'acceptance', 'agent', 'tags', 'checks'], {
    id: ID, title: TEXT, role: { enum: ROLES }, tier: { enum: ['small', 'large'] }, deps: ids(64), claims: { type: 'array', maxItems: 64, items: PATH },
    acceptance: ids(64), agent: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,63}$' },
    tags: { type: 'array', maxItems: 16, items: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,31}$' } },
    checks: { type: 'array', maxItems: 16, items: obj(['executable', 'args', 'cwd', 'timeoutSec'], {
      executable: { type: 'string', maxLength: 1024 }, args: { type: 'array', maxItems: 64, items: { type: 'string', maxLength: 1024 } },
      cwd: PATH, timeoutSec: { type: 'integer', minimum: 1, maximum: 7200 } }) },
  }) },
});
const check = new Ajv2020({ allErrors: false, strict: true }).compile(SCHEMA);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const CONTROL = /[\p{Cc}\p{Cf}]/u;
const CONTROL_TEXT = /[^\P{Cc}\n\t]|\p{Cf}/u; // newline and tab allowed in text and defaults only
const GLOB = /[*?[\]{}!]/;
const BARE = /^[A-Za-z0-9._+-]{1,128}$/;
export const fold = (s: string) => s.normalize('NFC').toLowerCase();
/** V1M-T06 (XAIBO-PROD-637): a canonical claim key, NFC + case-folded; an area keeps its trailing "/". */
export const claimKey = (p: string) => fold(p);
/** V1M-T06 review M3: two keys overlap when equal or when one is the other plus "/" and more (file "a" vs area "a/" too);
 *  never a plain prefix ("src" vs "src2/") and never a wildcard. */
export function claimConflict(a: string, b: string): boolean {
  const x = a.endsWith('/') ? a.slice(0, -1) : a, y = b.endsWith('/') ? b.slice(0, -1) : b;
  return x === y || x.startsWith(y + '/') || y.startsWith(x + '/');
}

/** A repo-relative POSIX path (a trailing "/" marks a directory area when areas are allowed). */
export function pathProblem(p: string, area = true): 'escape' | 'ambiguous' | null {
  if (p === '' || p.includes('\0') || p.startsWith('/') || p.startsWith('~') || p.includes('\\')) return 'escape';
  const body = area && p.endsWith('/') ? p.slice(0, -1) : p;
  const segs = body.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return 'escape';
  if (GLOB.test(p) || CONTROL.test(p) || p !== p.normalize('NFC') || segs.some((s) => s.toLowerCase() === '.git')) return 'ambiguous';
  return null;
}
const clean = (p: string) => fold(p.endsWith('/') ? p.slice(0, -1) : p);
/** p is root or below it, NFC + case-folded (a trailing "/" on either is ignored). */
export const inside = (p: string, root: string) => { const a = clean(p), r = clean(root); return a === r || a.startsWith(`${r}/`); };

/** Duplicate object keys (JSON.parse silently keeps the last one, so a diff and the parsed document could disagree). Runs on
 *  text JSON.parse already accepted. */
function duplicateKey(s: string): boolean {
  const stack: { keys: Set<string> | null; key: boolean }[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      let j = i + 1;
      while (s[j] !== '"') j += s[j] === '\\' ? 2 : 1;
      const top = stack.at(-1);
      if (top?.keys && top.key) {
        const k = JSON.parse(s.slice(i, j + 1)) as string;
        if (top.keys.has(k)) return true;
        top.keys.add(k);
        top.key = false;
      }
      i = j;
    } else if (c === '{') stack.push({ keys: new Set(), key: true });
    else if (c === '[') stack.push({ keys: null, key: false });
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',') { const top = stack.at(-1); if (top?.keys) top.key = true; }
  }
  return false;
}

export const dispatchable = (t: Task) => t.role !== 'research';

/** A structured check's cwd, executable and characters; shared with policy required checks (V1M-T03 security review L12). */
export function checkProblems(k: Check, missionRoot?: string): ('check-cwd' | 'check-executable' | 'control-char')[] {
  const out: ('check-cwd' | 'check-executable' | 'control-char')[] = [];
  if (k.cwd !== '.' && (pathProblem(k.cwd, false) || (missionRoot && inside(k.cwd, missionRoot)))) out.push('check-cwd');
  const e = k.executable;
  const okExe = e.includes('/') ? !pathProblem(e, false) && !e.endsWith('/') : BARE.test(e) && /[^.]/.test(e);
  if (!okExe) out.push('check-executable');
  if ([e, k.cwd, ...k.args].some((s) => CONTROL.test(s))) out.push('control-char');
  return out;
}

export function validateTasks(bytes: Uint8Array, o: { missionRoot?: string } = {}): { doc?: TasksDoc; problems: Problem[] } {
  const hard = (code: string) => ({ problems: [{ code }] });
  if (bytes.length > MAX_TASKS_BYTES) return hard('too-large');
  let text: string;
  try { text = decoder.decode(bytes); } catch { return hard('encoding'); }
  if (text.startsWith('\u{feff}')) return hard('encoding');
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return hard('json'); }
  if (duplicateKey(text)) return hard('duplicate-key');
  if (raw && typeof raw === 'object' && typeof (raw as { schemaVersion?: unknown }).schemaVersion === 'number' && (raw as { schemaVersion: number }).schemaVersion !== TASKS_SCHEMA) return hard('schema-version');
  if (!check(raw)) return hard('schema');
  const doc = raw as unknown as TasksDoc;

  const seen = new Set<string>();
  const problems: Problem[] = [];
  const add = (code: string, at?: string) => { const k = `${code}\0${at}`; if (!seen.has(k)) { seen.add(k); problems.push(at === undefined ? { code } : { code, at }); } };
  const unique = (list: { id: string }[]) => { const s = new Set<string>(); for (const { id } of list) { if (s.has(fold(id))) add('duplicate-id', id); s.add(fold(id)); } };
  unique(doc.acceptance); unique(doc.questions); unique(doc.tasks);

  // Control/format characters and private identifiers over every parsed string (security review findings 4 and 9).
  const strings = (x: unknown, key: string, at: string) => {
    if (typeof x === 'string') {
      for (const [id, re] of PATTERNS) if (re.test(x)) add('sensitive', id);
      if (key !== 'claims' && ((key === 'text' || key === 'default') ? CONTROL_TEXT : CONTROL).test(x)) add('control-char', at);
    } else if (Array.isArray(x)) for (const v of x) strings(v, key, at);
    else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) strings(v, k, at);
  };
  for (const e of [...doc.acceptance, ...doc.questions, ...doc.tasks]) strings(e, '', e.id);

  const byId = new Map(doc.tasks.map((t) => [t.id, t]));
  const acs = new Set(doc.acceptance.map((a) => a.id));
  const covered = new Set<string>();
  for (const t of doc.tasks) {
    for (const d of t.deps) { if (d === t.id) add('self-dep', t.id); else if (!byId.has(d)) add('missing-dep', t.id); }
    for (const a of t.acceptance) { if (!acs.has(a)) add('unknown-acceptance', t.id); else if (dispatchable(t)) covered.add(a); }
    const keys = new Set<string>();
    for (const c of t.claims) {
      const p = pathProblem(c);
      if (p) { add(`claim-${p}`, t.id); continue; }
      if (keys.has(clean(c))) add('claim-ambiguous', t.id);
      keys.add(clean(c));
      if (o.missionRoot && (inside(c, o.missionRoot) || inside(o.missionRoot, c))) add('claim-forbidden', t.id); // MIS1: never its own inputs
    }
    if ((t.role === 'code' || t.role === 'test') && t.claims.length === 0) add('claim-missing', t.id);
    if ((t.role === 'review' || t.role === 'research') && t.claims.length) add('claim-forbidden', t.id);
    if (dispatchable(t) && t.checks.length === 0) add('check-missing', t.id);
    for (const k of t.checks) for (const c of checkProblems(k, o.missionRoot)) add(c, t.id);
  }
  for (const a of doc.acceptance) if (!covered.has(a.id)) add('uncovered-acceptance', a.id);

  // Kahn over the valid edges; whatever stays has a cycle.
  const indeg = new Map(doc.tasks.map((t) => [t.id, 0]));
  const next = new Map<string, string[]>(doc.tasks.map((t) => [t.id, []]));
  for (const t of doc.tasks) for (const d of new Set(t.deps)) if (d !== t.id && byId.has(d)) { indeg.set(t.id, indeg.get(t.id)! + 1); next.get(d)!.push(t.id); }
  const queue = [...indeg].filter(([, n]) => n === 0).map(([id]) => id);
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) for (const n of next.get(id)!) { indeg.set(n, indeg.get(n)! - 1); if (indeg.get(n) === 0) queue.push(n); }
  for (const [id, n] of indeg) if (n > 0) add('cycle', id);
  return { doc, problems };
}
