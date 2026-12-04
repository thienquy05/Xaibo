// XAIBO-PROD-658 (V1M-T16c; design §6.14.6, .handoff/v1m-t16c-design.md v2): Settings -> Autonomy as a draft of strings. The service's
// parsePolicy stays the authority for ranges and rules: the renderer only rejects what cannot be a number (design review 4) or would lose
// data silently (duplicate routing tags, design review 5), and maps the service's problems back onto its fields (design review 3).
export type PresetName = 'cautious' | 'balanced' | 'overnight';
export const PRESET_NAMES: PresetName[] = ['cautious', 'balanced', 'overnight'];
type Pair = { turns: number; minutes: number };
export interface PolicyLike {
  schema: 1; preset: PresetName; workers: number; wallMinutes: number; tokens: number | null; costUsd: number | null; graceSec: number;
  small: { lines: number; files: number }; retries: number; rounds: number; attempt: Pair; integrator: Pair; merge: 'pr-only' | 'small-auto';
  providerTransport: boolean; agents: string[]; sensitivePaths: string[]; requiredChecks: { executable: string; args: string[]; cwd: string; timeoutSec: number }[];
  routing: Record<string, string>;
}
export type Presets = Record<PresetName, Omit<PolicyLike, 'tokens' | 'costUsd'>>;
export interface CheckRow { executable: string; args: string; cwd: string; timeout: string }
export interface RouteRow { tag: string; agent: string }
export interface Draft {
  preset: PresetName; tokens: string; costUsd: string; workers: string; wallMinutes: string; graceSec: string; smallLines: string; smallFiles: string;
  retries: string; rounds: string; attemptTurns: string; attemptMinutes: string; integratorTurns: string; integratorMinutes: string;
  merge: 'pr-only' | 'small-auto'; providerTransport: boolean; agents: string[]; sensitivePaths: string; checks: CheckRow[]; routing: RouteRow[];
}
/** D-M-03: only Claude Code is qualified; the others stay visible, unchecked and disabled with their reason (design review 9). */
export const AGENTS: { id: string; label: string; reason: string | null }[] = [
  { id: 'claude-code', label: 'Claude Code', reason: null },
  { id: 'codex', label: 'Codex', reason: 'Disabled: its provider-hosted tools are not controlled (D-M-03)' },
  { id: 'agy', label: 'agy', reason: 'Excluded (D-M-03)' },
];
const QUALIFIED = new Set(['claude-code']);
export const MAX_ROWS = 16;
/** Draft keys of the plain number fields, their service field ids and labels (the ids are what parsePolicy names in 'at'). */
export const NUMBERS: [key: keyof Draft, id: string, label: string][] = [
  ['workers', 'workers', 'Workers'], ['wallMinutes', 'wallMinutes', 'Wall time (minutes)'], ['graceSec', 'graceSec', 'Spend grace (seconds)'],
  ['smallLines', 'small.lines', 'Small change: lines'], ['smallFiles', 'small.files', 'Small change: files'], ['retries', 'retries', 'Retries per task'],
  ['rounds', 'rounds', 'Review rounds'], ['attemptTurns', 'attempt.turns', 'Attempt turns'], ['attemptMinutes', 'attempt.minutes', 'Attempt minutes'],
  ['integratorTurns', 'integrator.turns', 'Integrator turns'], ['integratorMinutes', 'integrator.minutes', 'Integrator minutes'],
];
// code review L4: merge and provider transport have no error element; their problems go to the section line
const GROUPS = ['agents', 'sensitivePaths', 'requiredChecks', 'routing'];
const FIELD_IDS = new Set(['tokens', 'costUsd', ...NUMBERS.map((n) => n[1]), ...GROUPS]);

type O = Record<string, unknown>;
const obj = (x: unknown): x is O => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x);
const pair = (x: unknown) => obj(x) && num(x.turns) && num(x.minutes);
const strs = (x: unknown): x is string[] => Array.isArray(x) && x.length <= 256 && x.every((s) => typeof s === 'string');
const policyOk = (p: unknown, thresholds: boolean): boolean => obj(p) && PRESET_NAMES.includes(p.preset as PresetName)
  && ['workers', 'wallMinutes', 'graceSec', 'retries', 'rounds'].every((k) => num(p[k])) && (!thresholds || ['tokens', 'costUsd'].every((k) => num(p[k])))
  && obj(p.small) && num(p.small.lines) && num(p.small.files) && pair(p.attempt) && pair(p.integrator) && (p.merge === 'pr-only' || p.merge === 'small-auto')
  && typeof p.providerTransport === 'boolean' && strs(p.agents) && strs(p.sensitivePaths) && obj(p.routing) && Object.values(p.routing).every((a) => typeof a === 'string')
  && Array.isArray(p.requiredChecks) && p.requiredChecks.length <= 64
  && p.requiredChecks.every((c) => obj(c) && typeof c.executable === 'string' && typeof c.cwd === 'string' && strs(c.args) && num(c.timeoutSec));
/** main's autonomy reply: { ok, policy: Policy | null, presets }; anything malformed is unavailable (null). */
export function parseAutonomy(r: unknown): { policy: PolicyLike | null; presets: Presets } | null {
  const v = obj(r) && r.status === 'ok' && obj(r.value) && r.value.ok === true ? r.value : null;
  if (!v || !obj(v.presets) || !PRESET_NAMES.every((n) => policyOk((v.presets as O)[n], false))) return null;
  if (v.policy !== null && !policyOk(v.policy, true)) return null;
  return { policy: v.policy as PolicyLike | null, presets: v.presets as unknown as Presets };
}

const s = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));
/** Not configured: Balanced with empty thresholds (design: presets supply no token or dollar budget). */
export function draftOf(p: PolicyLike | null, presets: Presets): Draft {
  const b: PolicyLike = p ?? { ...presets.balanced, tokens: null, costUsd: null };
  return { preset: b.preset, tokens: s(b.tokens), costUsd: s(b.costUsd), workers: s(b.workers), wallMinutes: s(b.wallMinutes), graceSec: s(b.graceSec),
    smallLines: s(b.small.lines), smallFiles: s(b.small.files), retries: s(b.retries), rounds: s(b.rounds), attemptTurns: s(b.attempt.turns),
    attemptMinutes: s(b.attempt.minutes), integratorTurns: s(b.integrator.turns), integratorMinutes: s(b.integrator.minutes), merge: b.merge,
    providerTransport: b.providerTransport, agents: b.agents.filter((a) => QUALIFIED.has(a)), sensitivePaths: b.sensitivePaths.join('\n'),
    checks: b.requiredChecks.map((c) => ({ executable: c.executable, args: c.args.join('\n'), cwd: c.cwd, timeout: String(c.timeoutSec) })),
    // security review L1: a stored route to a disabled agent reads (and saves) as Claude Code, so the screen matches what is saved
    routing: Object.entries(b.routing).map(([tag, agent]) => ({ tag, agent: QUALIFIED.has(agent) ? agent : 'claude-code' })) };
}
/** DD3-08: the presets differ only in workers, wall time and merge; every other Advanced value and both thresholds are kept. */
export const pickPreset = (d: Draft, name: PresetName, presets: Presets): Draft =>
  ({ ...d, preset: name, workers: String(presets[name].workers), wallMinutes: String(presets[name].wallMinutes), merge: presets[name].merge });

/** A full policy for setAutonomy, or field errors (ids as the service names them; rows as check.<i>.<field> and route.<i>.tag). */
export function toPolicy(d: Draft): { ok: true; policy: PolicyLike } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const n = (id: string, v: string) => {
    const t = v.trim();
    if (!t) { errors[id] = 'Required.'; return 0; }
    const x = Number(t);
    if (!Number.isFinite(x)) { errors[id] = id === 'tokens' ? 'Enter a whole number, digits only.' : 'Enter a number.'; return 0; }
    return x;
  };
  const tokens = n('tokens', d.tokens), costUsd = n('costUsd', d.costUsd);
  const v = Object.fromEntries(NUMBERS.map(([k, id]) => [id, n(id, d[k] as string)])) as Record<string, number>;
  const requiredChecks = d.checks.map((c, i) => {
    if (!c.executable.trim()) errors[`check.${i}.executable`] = 'Required.';
    if (!c.cwd.trim()) errors[`check.${i}.cwd`] = 'Required.';
    const args = c.args.split('\n');
    if (args.at(-1) === '') args.pop(); // ponytail: only a trailing empty line is dropped; an empty argument in the middle is kept
    return { executable: c.executable.trim(), args, cwd: c.cwd.trim(), timeoutSec: n(`check.${i}.timeout`, c.timeout) };
  });
  const routing: Record<string, string> = {};
  d.routing.forEach((r, i) => {
    const tag = r.tag.trim();
    if (!tag) errors[`route.${i}.tag`] = 'Required.';
    else if (Object.hasOwn(routing, tag)) errors.routing = 'Each tag once.';
    else routing[tag] = QUALIFIED.has(r.agent) ? r.agent : 'claude-code';
  });
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, policy: { schema: 1, preset: d.preset, workers: v.workers!, wallMinutes: v.wallMinutes!, tokens, costUsd, graceSec: v.graceSec!,
    small: { lines: v['small.lines']!, files: v['small.files']! }, retries: v.retries!, rounds: v.rounds!,
    attempt: { turns: v['attempt.turns']!, minutes: v['attempt.minutes']! }, integrator: { turns: v['integrator.turns']!, minutes: v['integrator.minutes']! },
    merge: d.merge, providerTransport: d.providerTransport, agents: d.agents.filter((a) => QUALIFIED.has(a)),
    // ponytail: empty lines are dropped (an empty path is never valid)
    sensitivePaths: d.sensitivePaths.split('\n').map((x) => x.trim()).filter(Boolean), requiredChecks, routing } };
}

/** The service's problems on their fields; a pair group lands on its first field; anything unmatched goes to one section line. */
export function problemsToErrors(problems: { code: string; at?: string }[]): { fields: Record<string, string>; section: string | null } {
  const fields: Record<string, string> = {}, rest: string[] = [];
  for (const p of problems) {
    const at = p.at === 'small' || p.at === 'attempt' || p.at === 'integrator' ? p.at + (p.at === 'small' ? '.lines' : '.turns') : p.at;
    if (at && FIELD_IDS.has(at)) fields[at] ??= p.code === 'limit-missing' ? 'Required.' : 'Not valid.';
    else rest.push(p.code + (p.at ? ' ' + p.at : ''));
  }
  return { fields, section: rest.length ? `Couldn't save (${rest.join('; ')}).` : null };
}

const hours = (m: number) => (m % 60 === 0 ? `${m / 60} h` : `${m} min`);
const NAMES: Record<PresetName, string> = { cautious: 'Cautious', balanced: 'Balanced', overnight: 'Overnight' };
/** XAIBO-PROD-695 (design §6.6 DD5): the draft differs from the last loaded or saved one ('' = nothing saved yet). */
export const autonomyDirty = (d: Draft, saved: string): boolean => JSON.stringify(d) !== saved;
export const presetLine = (name: PresetName, p: { workers: number; wallMinutes: number; merge: string }) =>
  `${NAMES[name]} · ${p.workers} worker${p.workers === 1 ? '' : 's'} · ${hours(p.wallMinutes)} · ${p.merge === 'pr-only' ? 'PR only' : 'Small merges'}`;
