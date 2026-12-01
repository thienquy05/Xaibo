// S18-T6/T7 (plan v1-M "S18 spike plan", D-M-02): ingestion correlation and terminal-state reading for one supervised attempt.
// Ownership comes from what Xaibo launched, never from what a record claims: a source counts only inside the attempt's disposable
// profile, bound to the session id Xaibo pre-allocated (Claude --session-id) or read from the launched process's own stdout (Codex
// thread.started), with the attempt's worktree as cwd. A Stop hook or a result record never means the process stopped or the work is
// verified; a zero exit is not success. Usage is never invented: Claude per message id (last update wins), Codex cumulative (last
// wins, never summed), one source only. Spike code, never imported by src/.
import path from 'node:path';

export interface Attempt { profileHome: string; worktree: string; session: string | null }
export type SourceKind = 'hooks' | 'claude-transcript' | 'codex-rollout' | 'stream';
/** path null: the launched process's own stdout (owned by construction). */
export interface Source { kind: SourceKind; path: string | null; text: string }
type Rec = Record<string, unknown>;
export interface Owned { kind: SourceKind; t: string | null; name: string; rec: Rec }
export interface Usage { source: 'claude-messages' | 'codex-rollout-cumulative' | 'codex-stream-turns'; components: Record<string, number> }
export interface Ingest { cwdBound: boolean; owned: Owned[]; rejected: { kind: SourceKind; reason: string }[]; duplicates: number; reordered: boolean; gaps: string[]; stopBeforeChildren: boolean; usage: Usage | 'unavailable' }

const inside = (p: string, dir: string) => { const r = path.relative(path.resolve(dir), path.resolve(p)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const obj = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const nums = (u: Rec, keys: string[]) => Object.fromEntries(keys.filter((k) => typeof u[k] === 'number').map((k) => [k, u[k] as number]));
const CLAUDE_USAGE = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'];
const CODEX_USAGE = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens']; // subsets, never added up

/** The thread id from the first thread.started event on the launched process's stdout (Codex exec --json). */
export function boundThread(stdout: string): string | null {
  for (const l of stdout.split('\n')) { try { const e = obj(JSON.parse(l)); if (e['type'] === 'thread.started' && typeof e['thread_id'] === 'string') return e['thread_id']; } catch { /* not JSON */ } }
  return null;
}

function lines(text: string, gaps: Set<string>): { rec: Rec; raw: string }[] {
  const parts = text.split('\n');
  const last = parts.pop()!;
  if (last.trim()) gaps.add('truncated-line'); // a trailing line without its newline is pending, never parsed
  return parts.filter((l) => l.trim()).flatMap((raw) => { try { return [{ rec: obj(JSON.parse(raw)), raw }]; } catch { gaps.add('malformed-line'); return []; } });
}

export function correlate(a: Attempt, sources: Source[]): Ingest {
  const gaps = new Set<string>(), rejected: Ingest['rejected'] = [], owned: Owned[] = [], seen = new Set<string>();
  let duplicates = 0, reordered = false;
  for (const s of sources) {
    const recs = lines(s.text, gaps);
    if (s.kind !== 'stream') {
      const why = a.session === null ? 'unbound-attempt' : s.path === null || !inside(s.path, a.profileHome) ? 'outside-profile'
        : s.kind === 'claude-transcript' && path.basename(s.path) !== `${a.session}.jsonl` ? 'foreign-session-file'
        : s.kind === 'codex-rollout' && !path.basename(s.path).endsWith(`-${a.session}.jsonl`) ? 'foreign-session-file' : null;
      if (why) { rejected.push({ kind: s.kind, reason: why }); continue; }
      if (s.kind === 'codex-rollout') {
        const meta = obj(recs.find((r) => r.rec['type'] === 'session_meta')?.rec['payload']);
        if (meta['id'] !== a.session || meta['cwd'] !== a.worktree) { rejected.push({ kind: s.kind, reason: 'foreign-session-meta' }); continue; }
      }
    }
    const mine: Owned[] = [];
    for (const { rec, raw } of recs) {
      const sid = rec['session_id'] ?? rec['sessionId'];
      // review M4: a hook carries its own binding (session id and cwd); one without it is never adopted
      if (s.kind === 'hooks' && (sid === undefined || typeof rec['cwd'] !== 'string')) { rejected.push({ kind: s.kind, reason: 'unbound-record' }); continue; }
      if (s.kind !== 'stream' && sid !== undefined && sid !== a.session) { rejected.push({ kind: s.kind, reason: 'foreign-session' }); continue; }
      if (typeof rec['cwd'] === 'string' && rec['cwd'] !== a.worktree) { rejected.push({ kind: s.kind, reason: 'foreign-cwd' }); continue; }
      // ponytail: an exact repeat of a line is a redelivery; two legitimately identical lines would collapse (records carry ids/times)
      if (seen.has(s.kind + raw)) { duplicates++; continue; }
      seen.add(s.kind + raw);
      const t = typeof rec['timestamp'] === 'string' ? rec['timestamp'] : null;
      mine.push({ kind: s.kind, t, name: String(rec['hook_event_name'] ?? rec['type'] ?? '?'), rec });
    }
    if (mine.length && mine.every((o) => o.t !== null)) { // hooks carry no time: arrival order is all there is
      const sorted = [...mine].sort((x, y) => (x.t! < y.t! ? -1 : x.t! > y.t! ? 1 : 0));
      if (sorted.some((o, i) => o !== mine[i])) reordered = true;
      mine.splice(0, mine.length, ...sorted);
    }
    owned.push(...mine);
  }
  const hooks = owned.filter((o) => o.kind === 'hooks').map((o) => o.name);
  if (hooks.length && !hooks.includes('Stop')) gaps.add('no-stop-hook');
  const end = hooks.indexOf('SessionEnd');
  if (end >= 0 && end < hooks.length - 1) gaps.add('hook-after-session-end'); // delayed delivery
  const stop = hooks.indexOf('Stop');
  const cwdBound = owned.some((o) => o.kind !== 'stream' && (o.rec['cwd'] === a.worktree || obj(o.rec['payload'])['cwd'] === a.worktree));
  return { cwdBound, owned, rejected, duplicates, reordered, gaps: [...gaps].sort(), stopBeforeChildren: stop >= 0 && hooks.lastIndexOf('SubagentStop') > stop, usage: usage(owned) };
}

function usage(owned: Owned[]): Usage | 'unavailable' {
  const byId = new Map<string, Rec>();
  for (const o of owned) if (o.kind === 'claude-transcript' && o.name === 'assistant') { const m = obj(o.rec['message']); if (typeof m['id'] === 'string' && m['usage']) byId.set(m['id'], obj(m['usage'])); }
  const add = (list: Record<string, number>[]) => list.reduce<Record<string, number>>((s, u) => { for (const [k, v] of Object.entries(u)) s[k] = (s[k] ?? 0) + v; return s; }, {});
  if (byId.size) return { source: 'claude-messages', components: add([...byId.values()].map((u) => nums(u, CLAUDE_USAGE))) };
  const cum = owned.filter((o) => o.kind === 'codex-rollout' && o.name === 'event_msg' && obj(o.rec['payload'])['type'] === 'token_count').map((o) => obj(obj(obj(o.rec['payload'])['info'])['total_token_usage']));
  if (cum.length) return { source: 'codex-rollout-cumulative', components: nums(cum.at(-1)!, CODEX_USAGE) };
  // ponytail: per-turn stream usage is summed as per-turn (UNVERIFIED on 0.160.0 until T6 compares it with the rollout)
  const turns = owned.filter((o) => o.kind === 'stream' && o.name === 'turn.completed' && o.rec['usage']).map((o) => nums(obj(o.rec['usage']), CODEX_USAGE));
  return turns.length ? { source: 'codex-stream-turns', components: add(turns) } : 'unavailable';
}

export type Terminal = 'unknown' | 'interrupted' | 'limit-wall' | 'stop-failure' | 'ended-unverified' | 'limit-budget' | 'limit-turns' | 'error' | 'crashed';
// Claude result subtypes; the budget name is confirmed or corrected by the T7 live case. Anything else reads unknown (pauses).
const CLAUDE_RESULT: Record<string, Terminal> = { success: 'ended-unverified', error_max_turns: 'limit-turns', error_max_budget_usd: 'limit-budget', error_during_execution: 'error' };

/** The terminal state from the supervisor's view first, then the native result. Never "succeeded": completion is the verifier's. */
export function terminal(o: { exit: { code: number | null; signal: string | null } | null; supervisorStop: 'none' | 'confirmed' | 'failed'; wallTime?: boolean; stdout: string }): { state: Terminal; native: string | null } {
  if (o.supervisorStop === 'failed') return { state: 'stop-failure', native: null };
  if (o.supervisorStop === 'confirmed') return { state: o.wallTime ? 'limit-wall' : 'interrupted', native: null }; // the external time bound vs an owner/scheduler stop
  if (!o.exit) return { state: 'unknown', native: null };
  let native: string | null = null, state: Terminal | null = null;
  for (const l of o.stdout.split('\n')) {
    let e: Rec; try { e = obj(JSON.parse(l)); } catch { continue; }
    if (e['type'] === 'result') { native = String(e['subtype'] ?? '?'); state = Object.hasOwn(CLAUDE_RESULT, native) ? CLAUDE_RESULT[native]! : 'unknown';
      if (e['is_error'] === true && (state === 'ended-unverified' || state === 'unknown')) { native += ' (is_error)'; state = 'error'; } } // a provider stop under a success subtype (S18 8b); limit results carry is_error too and keep their state (7a)
    if (e['type'] === 'turn.completed') { native = 'turn.completed'; state = 'ended-unverified'; }
    if (e['type'] === 'turn.failed' || e['type'] === 'error') { native = String(e['type']); state = 'error'; }
  }
  const bad = o.exit.code !== 0 || o.exit.signal !== null;
  if (state === 'ended-unverified' && bad) return { state: 'crashed', native }; // a success record followed by a bad exit is not a clean end
  if (state) return { state, native };
  return { state: o.exit.code === 0 && !o.exit.signal ? 'unknown' : 'crashed', native: null }; // a zero exit alone proves nothing
}

/** External token threshold where no native budget exists (Codex 0.160.0): cumulative readings, a grace for missing accounting. */
export function accountant(maxTokens: number, graceMs: number) {
  let total = 0, lastUsageAt = -Infinity, turnEndAt: number | null = null;
  return {
    usage(cumulative: number, t: number) { total = Math.max(total, cumulative); lastUsageAt = t; }, // late readings still count (overshoot is reported)
    turnEnd(t: number) { turnEndAt = t; },
    check(t: number): 'ok' | 'stop-over-budget' | 'pause-accounting-missing' {
      if (total >= maxTokens) return 'stop-over-budget';
      if (turnEndAt !== null && lastUsageAt < turnEndAt && t - turnEndAt > graceMs) return 'pause-accounting-missing';
      return 'ok';
    },
    get total() { return total; },
  };
}
