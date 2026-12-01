// XAIBO-PROD-634 (V1M-T03; plan v1-M, design .handoff/v1m-t03-design.md and its security review): the effective mission policy.
// Every limit is finite and required; the owner enters the token and ~$ stop thresholds (no default). The effective policy is the
// intersection of the global ceiling (Settings -> Autonomy), a mission override that may only narrow (widening is refused, never
// clamped), the D-M-03 qualified capabilities and the admitted execution principals (verified allow-list). Merge is PR only in v1-M
// (Q39 unmet). A global tightening narrows an approved run at once; a later loosening never widens it. Results are re-validated
// before they are returned. Pure functions plus the kv-backed ceiling; T11 grants and dispatches, T13 escalates.
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { isObj } from '../../shared/ipc.ts';
import type { Writer } from '../store/writer.ts';
import { checkProblems, fold, inside, pathProblem, type Check, type Task } from './tasks.ts';

export const POLICY_SCHEMA = 1;
export type PresetName = 'cautious' | 'balanced' | 'overnight';
export interface Pair { turns: number; minutes: number }
export interface Policy {
  schema: 1; preset: PresetName; workers: number; wallMinutes: number; tokens: number; costUsd: number; graceSec: number;
  small: { lines: number; files: number }; retries: number; rounds: number; attempt: Pair; integrator: Pair;
  merge: 'pr-only' | 'small-auto'; providerTransport: boolean; agents: string[]; sensitivePaths: string[]; requiredChecks: Check[];
  routing: Record<string, string>;
}
export interface Problem { code: string; at?: string }
export interface Admission { authorSlots: number; reviewerPrincipal: boolean; checkPrincipal: boolean; verified: string[] }
type Parsed<T> = { ok: true; policy: T } | { ok: false; problems: Problem[] };

/** D-M-03: what S18 qualified, on these pins only. Everything else is disabled with its reason and has no fallback. */
export const CAPABILITIES: Record<'claude-code' | 'codex' | 'agy', { family: string; pin: string | null; author: 'qualified' | 'disabled'; reviewer: 'qualified' | 'disabled'; note: string }> = {
  'claude-code': { family: 'anthropic', pin: '2.1.332', author: 'qualified', reviewer: 'qualified',
    note: 'author: worktree-bounded reads, Edit/Write on claimed files, no commands; reviewer: Read/Glob/Grep, exact-head verdict' },
  codex: { family: 'openai', pin: '0.160.0', author: 'disabled', reviewer: 'disabled', note: 'provider-hosted tools ran with command network off (D-M-03)' },
  agy: { family: 'google', pin: null, author: 'disabled', reviewer: 'disabled', note: 'excluded (D-M-03)' },
};
export const DISABLED: readonly { what: string; reason: string }[] = [
  { what: 'codex', reason: 'unattended Codex disabled: provider-hosted tools uncontrolled (D-M-03)' },
  { what: 'agy', reason: 'agy excluded (D-M-03)' },
  { what: 'research', reason: 'no qualified research contract (D-M-03)' },
  { what: 'lead', reason: 'unattended lead disabled until V1M-T19 qualifies one' },
  { what: 'integrator', reason: 'no qualified conflict-resolution contract; conflicts park for the owner' },
  { what: 'web', reason: 'hosted web disabled for every role (D-M-03)' },
  { what: 'mcp', reason: 'MCP disabled for every role (D-M-03)' },
  { what: 'plugins', reason: 'plugins disabled for every role (D-M-03)' },
  { what: 'publication', reason: 'no host transport in v1-M; PR preparation is local (D-M-04)' },
  { what: 'author-commands', reason: 'checks run only in the external verifier (D-M-03)' },
];

const COMMON = { schema: 1 as const, graceSec: 60, small: { lines: 200, files: 5 }, retries: 1, rounds: 2, attempt: { turns: 30, minutes: 30 },
  integrator: { turns: 15, minutes: 15 }, providerTransport: true, agents: ['claude-code'], sensitivePaths: [] as string[], requiredChecks: [] as Check[], routing: {} as Record<string, string> };
/** Q35..Q38. tokens and costUsd are deliberately absent: the owner enters them before the first consent. */
export const PRESETS: Record<PresetName, Omit<Policy, 'tokens' | 'costUsd'>> = {
  cautious: { ...COMMON, preset: 'cautious', workers: 1, wallMinutes: 60, merge: 'pr-only' },
  balanced: { ...COMMON, preset: 'balanced', workers: 2, wallMinutes: 120, merge: 'small-auto' },
  overnight: { ...COMMON, preset: 'overnight', workers: 2, wallMinutes: 480, merge: 'small-auto' },
};
export const INITIAL_PRESET: PresetName = 'balanced';

const NUM: Record<string, [min: number, max: number, int: boolean]> = {
  workers: [1, 8, true], wallMinutes: [1, 1440, true], tokens: [1, 1e10, true], costUsd: [0.01, 100_000, false], graceSec: [1, 600, true],
  retries: [0, 5, true], rounds: [1, 5, true],
};
const PAIRS: Record<string, Record<string, [number, number]>> = {
  small: { lines: [1, 10_000], files: [1, 1000] }, attempt: { turns: [1, 200], minutes: [1, 240] }, integrator: { turns: [1, 200], minutes: [1, 240] },
};
const KEYS = ['schema', 'preset', ...Object.keys(NUM), ...Object.keys(PAIRS), 'merge', 'providerTransport', 'agents', 'sensitivePaths', 'requiredChecks', 'routing'];
const TAG = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** re-review L1: every() skips holes, so arrays must be dense. */
const dense = (a: unknown[]) => Object.keys(a).length === a.length;
const agentOk = (a: unknown): a is string => typeof a === 'string' && Object.hasOwn(CAPABILITIES, a);
const numOk = (v: unknown, [min, max, int]: [number, number, boolean]) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!int || Number.isInteger(v));
const checkOk = (k: unknown): k is Check => isObj(k) && Object.keys(k).every((x) => ['executable', 'args', 'cwd', 'timeoutSec'].includes(x))
  && typeof k.executable === 'string' && k.executable.length <= 1024 && typeof k.cwd === 'string' && k.cwd.length <= 1024
  && Array.isArray(k.args) && k.args.length <= 64 && dense(k.args) && k.args.every((a) => typeof a === 'string' && a.length <= 1024)
  && numOk(k.timeoutSec, [1, 7200, true]) && checkProblems(k as unknown as Check).length === 0;

function parse(input: unknown, partial: boolean): Parsed<Record<string, unknown>> {
  // code review M1: one copy, read once (getters run once, functions throw); everything below validates and returns that copy
  let x: unknown;
  try { x = structuredClone(input); } catch { return { ok: false, problems: [{ code: 'invalid' }] }; }
  if (!isObj(x)) return { ok: false, problems: [{ code: 'invalid' }] };
  const problems: Problem[] = [];
  const bad = (at: string, code = 'invalid') => problems.push({ code, at });
  for (const k of Object.keys(x)) if (!KEYS.includes(k) || (partial && (k === 'schema' || k === 'preset'))) bad(k, 'unknown-field');
  const has = (k: string) => Object.hasOwn(x, k);
  const need = (k: string) => { if (!partial && !has(k)) bad(k, k === 'tokens' || k === 'costUsd' ? 'limit-missing' : 'invalid'); return has(k); };
  if (!partial) {
    if (x.schema !== POLICY_SCHEMA) bad('schema');
    if (!Object.hasOwn(PRESETS, x.preset as string)) bad('preset');
  }
  for (const [k, spec] of Object.entries(NUM)) if (need(k) && !numOk(x[k], spec)) bad(k);
  for (const [k, fields] of Object.entries(PAIRS)) {
    if (!need(k)) continue;
    const v = x[k];
    if (!isObj(v) || Object.keys(v).length !== 2 || !Object.keys(fields).every((f) => Object.hasOwn(v, f))) { bad(k); continue; }
    for (const [f, [min, max]] of Object.entries(fields)) if (!numOk(v[f], [min, max, true])) bad(`${k}.${f}`);
  }
  if (need('merge') && x.merge !== 'pr-only' && x.merge !== 'small-auto') bad('merge');
  if (need('providerTransport') && typeof x.providerTransport !== 'boolean') bad('providerTransport');
  if (need('agents') && !(Array.isArray(x.agents) && x.agents.length <= 8 && dense(x.agents) && x.agents.every(agentOk) && new Set(x.agents).size === x.agents.length)) bad('agents');
  if (need('sensitivePaths') && !(Array.isArray(x.sensitivePaths) && x.sensitivePaths.length <= 64 && dense(x.sensitivePaths) && x.sensitivePaths.every((p) => typeof p === 'string' && p.length <= 1024 && !pathProblem(p)))) bad('sensitivePaths');
  if (need('requiredChecks') && !(Array.isArray(x.requiredChecks) && x.requiredChecks.length <= 16 && dense(x.requiredChecks) && x.requiredChecks.every(checkOk))) bad('requiredChecks');
  if (need('routing') && !(isObj(x.routing) && Object.keys(x.routing).length <= 16 && Object.entries(x.routing).every(([t, a]) => TAG.test(t) && agentOk(a)))) bad('routing');
  if (problems.length) return { ok: false, problems };
  return { ok: true, policy: Object.fromEntries(KEYS.filter(has).map((k) => [k, x[k]])) };
}
export const parsePolicy = (x: unknown) => parse(x, false) as Parsed<Policy>;
/** A mission override: the same validators, any subset of fields except schema and preset (security review H1). */
export const parsePartialPolicy = (x: unknown) => parse(x, true) as Parsed<Partial<Policy>>;

function widening(g: Policy, m: Partial<Policy>): Problem[] {
  const out: Problem[] = [];
  for (const k of Object.keys(NUM) as (keyof Policy)[]) if (m[k] !== undefined && (m[k] as number) > (g[k] as number)) out.push({ code: 'widening', at: k });
  for (const k of Object.keys(PAIRS) as ('small' | 'attempt' | 'integrator')[]) {
    const v = m[k] as Record<string, number> | undefined;
    if (v) for (const f of Object.keys(PAIRS[k]!)) if (v[f]! > (g[k] as unknown as Record<string, number>)[f]!) out.push({ code: 'widening', at: `${k}.${f}` });
  }
  if (m.merge === 'small-auto' && g.merge === 'pr-only') out.push({ code: 'widening', at: 'merge' });
  if (m.providerTransport === true && !g.providerTransport) out.push({ code: 'widening', at: 'providerTransport' });
  if (m.agents?.some((a) => !g.agents.includes(a))) out.push({ code: 'widening', at: 'agents' });
  if (m.routing && Object.values(m.routing).some((a) => !g.agents.includes(a))) out.push({ code: 'widening', at: 'routing' });
  return out;
}

const union = <T>(a: T[], b: T[] | undefined) => [...a, ...(b ?? []).filter((x) => !a.some((y) => isDeepStrictEqual(x, y)))];

/** Field-wise narrowest of a full policy and a (partial) one. routing: an override replaces it (targets already checked); for two
 *  full policies (approved run vs current ceiling) a route survives only when both agree (security review M8). */
function intersect(a: Policy, b: Partial<Policy>, agree: boolean): { policy: Policy; dropped: string[] } {
  const p = JSON.parse(JSON.stringify(a)) as Policy;
  for (const k of Object.keys(NUM) as (keyof Policy)[]) if (b[k] !== undefined) (p as unknown as Record<string, number>)[k] = Math.min(p[k] as number, b[k] as number);
  for (const k of Object.keys(PAIRS) as ('small' | 'attempt' | 'integrator')[]) {
    const v = b[k] as Record<string, number> | undefined;
    if (v) for (const f of Object.keys(PAIRS[k]!)) (p[k] as unknown as Record<string, number>)[f] = Math.min((p[k] as unknown as Record<string, number>)[f]!, v[f]!);
  }
  if (b.merge === 'pr-only') p.merge = 'pr-only';
  if (b.providerTransport === false) p.providerTransport = false;
  if (b.agents) p.agents = p.agents.filter((x) => b.agents!.includes(x));
  p.sensitivePaths = union(p.sensitivePaths, b.sensitivePaths);
  p.requiredChecks = union(p.requiredChecks, b.requiredChecks);
  const dropped: string[] = [];
  if (agree && b.routing) {
    p.routing = Object.fromEntries(Object.entries(p.routing).filter(([t, x]) => { const same = b.routing![t] === x; if (!same) dropped.push(t); return same; }));
  } else if (b.routing) p.routing = { ...b.routing };
  return { policy: p, dropped };
}

export interface Effective {
  ok: true; policy: Policy; narrowed: { field: string; from: unknown; to: unknown; reason: string }[]; disabled: { what: string; reason: string }[];
  dispatch: { allowed: boolean; reasons: string[] };
}

function finish(p: Policy, admission: Admission, dropped: string[], extra: string[] = []): Effective | { ok: false; problems: Problem[] } {
  const ad = {
    authorSlots: Number.isSafeInteger(admission?.authorSlots) && admission.authorSlots >= 0 ? admission.authorSlots : 0,
    reviewerPrincipal: admission?.reviewerPrincipal === true, checkPrincipal: admission?.checkPrincipal === true,
    verified: Array.isArray(admission?.verified) ? admission.verified.filter((v) => typeof v === 'string') : [],
  };
  const narrowed: Effective['narrowed'] = [];
  const disabled: Effective['disabled'] = [...DISABLED, ...dropped.map((t) => ({ what: `route:${t}`, reason: 'the approved route and the current ceiling disagree' }))];
  if (p.merge === 'small-auto') { narrowed.push({ field: 'merge', from: 'small-auto', to: 'pr-only', reason: 'q39-unmet' }); p.merge = 'pr-only'; } // review H4: constant
  p.agents = p.agents.filter((a) => {
    const cap = CAPABILITIES[a as keyof typeof CAPABILITIES];
    const keep = cap?.author === 'qualified' && ad.verified.includes(a);
    if (!keep) narrowed.push({ field: 'agents', from: a, to: null, reason: cap?.author !== 'qualified' ? 'not-qualified' : 'not-verified' });
    return keep;
  });
  p.routing = Object.fromEntries(Object.entries(p.routing).filter(([t, a]) => {
    if (p.agents.includes(a)) return true;
    disabled.push({ what: `route:${t}`, reason: `agent ${a} is not effective` });
    return false;
  }));
  // code review L7: additive lists past their caps are their own refusal, not a vague invalid
  const over = [['sensitivePaths', 64], ['requiredChecks', 16]].filter(([k, max]) => (p[k as 'sensitivePaths'] as unknown[]).length > (max as number));
  if (over.length) return { ok: false, problems: over.map(([k]) => ({ code: 'limit-exceeded', at: k as string })) };
  if (p.workers > ad.authorSlots) { narrowed.push({ field: 'workers', from: p.workers, to: ad.authorSlots, reason: 'author-slots' }); p.workers = ad.authorSlots; }
  const reasons = [...extra];
  if (!p.providerTransport) reasons.push('network-off');
  if (ad.authorSlots === 0) reasons.push('no-author-slot');
  if (!ad.reviewerPrincipal) reasons.push('no-reviewer-principal');
  if (!ad.checkPrincipal) reasons.push('no-check-principal');
  if (p.agents.length === 0) reasons.push('no-author-agent');
  if (!p.agents.some((a) => CAPABILITIES[a as keyof typeof CAPABILITIES]?.reviewer === 'qualified')) reasons.push('no-reviewer-agent');
  // Output check (review H1): the result is itself a valid policy (workers 0 only when dispatch is disallowed).
  const check = parsePolicy({ ...p, workers: Math.max(p.workers, 1) });
  if (!check.ok) return check;
  return { ok: true, policy: p, narrowed, disabled, dispatch: { allowed: reasons.length === 0, reasons } };
}

/** The policy a new approval would grant: ceiling ∩ narrowing override ∩ capabilities ∩ admission. */
export function effective(o: { global: Policy | null; mission?: unknown; admission: Admission }): Effective | { ok: false; problems: Problem[] } {
  if (!o.global) return { ok: false, problems: [{ code: 'not-configured' }] };
  const g = parsePolicy(o.global);
  if (!g.ok) return g;
  let m: Partial<Policy> = {};
  if (o.mission !== undefined) {
    const pm = parsePartialPolicy(o.mission);
    if (!pm.ok) return pm;
    const w = widening(g.policy, pm.policy);
    if (w.length) return { ok: false, problems: w };
    m = pm.policy;
  }
  const { policy, dropped } = intersect(g.policy, m, false);
  return finish(policy, o.admission, dropped);
}

/** What an approved run may do right now: its approved policy ∩ the current ceiling (tightening at once, loosening never). An
 *  unreadable ceiling disallows dispatch (review M9). The approved policy is always re-parsed. */
export function effectiveNow(o: { approved: unknown; global: Policy | null; admission: Admission }): Effective | { ok: false; problems: Problem[] } {
  const a = parsePolicy(o.approved);
  if (!a.ok) return a;
  const g = o.global ? parsePolicy(o.global) : null;
  if (!g?.ok) return finish(a.policy, o.admission, [], ['settings-unavailable']);
  const { policy, dropped } = intersect(a.policy, g.policy, true);
  return finish(policy, o.admission, dropped);
}

/** Routing (review M8): the first task tag with a route decides; a route to an agent that is not effective disables the task; the
 *  untrusted tasks.json suggestion counts only when it names an effective agent. */
export function agentFor(task: Pick<Task, 'tags' | 'agent'>, p: Policy): { agent: string } | { disabled: string } {
  for (const tag of task.tags) {
    if (!Object.hasOwn(p.routing, tag)) continue; // code review L2: own routes only
    const a = p.routing[tag]!;
    return p.agents.includes(a) ? { agent: a } : { disabled: `route ${tag} targets an agent that is not effective` };
  }
  return p.agents.includes(task.agent) ? { agent: task.agent } : { disabled: 'suggested agent is not effective' };
}

/** Task checks plus every policy-required check (additive; a task can never drop one). ponytail (review L14): order is task first;
 *  T10 runs required checks first or each on a clean tree. */
export const effectiveChecks = (task: Pick<Task, 'checks'>, p: Policy): Check[] => union(task.checks, p.requiredChecks);

const DIR_SEGS = new Set(['.github', '.gitlab', '.circleci', '.buildkite', '.githooks', '.husky', '.devcontainer', '.vscode', 'requirements']);
const NAMES = new Set(['.gitattributes', '.gitmodules', '.gitlab-ci.yml', 'azure-pipelines.yml', 'jenkinsfile', 'dockerfile', 'security.md', '.npmrc',
  '.yarnrc.yml', '.pnpmfile.cjs', 'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'cargo.toml',
  'cargo.lock', 'go.mod', 'go.sum', 'pyproject.toml', 'setup.py', 'uv.lock', 'pipfile', 'pipfile.lock', 'poetry.lock', 'gemfile', 'gemfile.lock',
  'composer.json', 'composer.lock', 'pom.xml', 'bun.lock', '.yarnrc', 'conftest.py', 'pytest.ini', 'tox.ini', 'setup.cfg', '.pre-commit-config.yaml',
  'makefile', 'gnumakefile', 'justfile', '.babelrc', 'noxfile.py', 'cypress.json']);
/** Test-runner and container configs (code review L5). */
const NAME_PREFIX = /^(?:\.env|build\.gradle|dockerfile|\.mocharc|(?:jest|vitest|vite|mocha|karma|playwright|cypress|ava|babel)\.config\.|karma\.conf\.|vitest\.workspace\.|containerfile|(?:docker-)?compose\.ya?ml$)/;
const TEST_SEGS = new Set(['test', 'tests', '__tests__', 'spec', 'specs']);

/** Mandatory classes at any depth, case-folded (review M7), plus the policy's own paths and the mission root. */
function sensitive(p: string, policy: Policy, missionRoot: string): boolean {
  const segs = fold(p).split('/');
  const base = segs.at(-1)!;
  if (segs.slice(0, -1).some((s) => DIR_SEGS.has(s)) || NAMES.has(base) || NAME_PREFIX.test(base)
    || (base.startsWith('requirements') && base.endsWith('.txt'))) return true;
  if (policy.sensitivePaths.some((s) => inside(p, s))) return true;
  if (policy.requiredChecks.some((k) => k.executable.includes('/') && inside(p, k.executable))) return true; // re-review L3: the check's own script // code review L3: with or without "/", the subtree
  return inside(p, missionRoot);
}
function isTest(p: string): boolean {
  const segs = fold(p).split('/');
  const base = segs.at(-1)!;
  return segs.slice(0, -1).some((s) => TEST_SEGS.has(s)) || /\.(test|spec)\.[^.]+/.test(base) || /_(test|spec)\.[^.]+$/.test(base) || /^test_.+\.py$/.test(base);
}

export interface ChangeFile { path: string; oldPath?: string | null; added: number | null; deleted: number | null; mode: string | null; oldMode: string | null; binary?: boolean; removed?: boolean }
const REGULAR = new Set(['100644', '100755']);

/** Small only when every input is present and nothing triggers (Q36). Monotonic: a declared large stays large. */
export function tierFor(i: { files: ChangeFile[]; declared: 'small' | 'large'; securityCheck: 'pass' | 'fail' | 'not-required' }, policy: Policy, missionRoot: string): { tier: 'small' | 'large'; reasons: string[] } {
  const reasons = new Set<string>();
  if (!i || !Array.isArray(i.files)) return { tier: 'large', reasons: ['unmeasurable'] };
  if (i.declared !== 'small') reasons.add('declared');
  if (i.securityCheck === 'fail') reasons.add('security');
  else if (i.securityCheck !== 'pass' && i.securityCheck !== 'not-required') reasons.add('unmeasurable');
  let lines = 0;
  for (const f of i.files) {
    const paths = [f?.path, ...(f?.oldPath === undefined || f?.oldPath === null ? [] : [f.oldPath])];
    if (paths.some((p) => typeof p !== 'string' || pathProblem(p, false))) { reasons.add('unmeasurable'); continue; }
    if (f.binary === true) reasons.add('binary');
    if (Number.isSafeInteger(f.added) && Number.isSafeInteger(f.deleted) && f.added! >= 0 && f.deleted! >= 0) lines += f.added! + f.deleted!;
    else reasons.add('unmeasurable');
    if (f.mode === undefined || f.oldMode === undefined || (f.mode === null && f.oldMode === null)) reasons.add('unmeasurable'); // code review L4
    else if ((f.mode !== null && !REGULAR.has(f.mode)) || (f.oldMode !== null && !REGULAR.has(f.oldMode)) || (f.mode !== null && f.oldMode !== null && f.mode !== f.oldMode)) reasons.add('mode');
    if (paths.some((p) => sensitive(p, policy, missionRoot))) reasons.add('sensitive');
    // ponytail (code review L6): only deletions, removals and renames count; an added skip or early return in a test stays small
    // here and is the reviewer contract's to catch (T10/T12).
    const renamedAway = typeof f.oldPath === 'string' && isTest(f.oldPath) && !isTest(f.path);
    if (paths.some(isTest) && (f.removed === true || (f.deleted ?? 1) > 0 || renamedAway)) reasons.add('test-weakened');
  }
  if (lines > policy.small.lines) reasons.add('lines');
  if (i.files.length > policy.small.files) reasons.add('files');
  return { tier: reasons.size ? 'large' : 'small', reasons: [...reasons] };
}

export const canon = (x: unknown): unknown => (Array.isArray(x) ? x.map(canon) : isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
/** Canonical bytes for the policy snapshot (putSnapshot 'policy') that T11 binds into the grant. */
export const policyBytes = (p: Policy): Uint8Array => new TextEncoder().encode(JSON.stringify(canon(p)));

const KEY = 'missions.autonomy';
/** The Settings -> Autonomy ceiling; null when not configured, unparseable or a future schema (fail closed, like retentionOf). */
export function autonomyOf(db: DatabaseSync): Policy | null {
  const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(KEY) as { value: string } | undefined;
  if (!r) return null;
  try { const p = parsePolicy(JSON.parse(r.value)); return p.ok ? p.policy : null; } catch { return null; }
}
export function setAutonomy(writer: Writer, x: unknown): Parsed<Policy> {
  const p = parsePolicy(x);
  if (!p.ok) return p;
  const value = new TextDecoder().decode(policyBytes(p.policy));
  writer.transact((d) => { d.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEY, value); });
  return p;
}
