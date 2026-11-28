// S18-T6/T7: hand-written synthetic replay cases for ingestion correlation, terminal states and the external token threshold.
// Synthetic ids and paths only. A deliberately failing control: summing every Claude usage update (or every Codex cumulative
// reading) gives a different number, so the dedup rules are what the expectations test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountant, boundThread, correlate, terminal, type Attempt, type Source } from './ingest.ts';
import { defectFlagged } from './t67-run.ts';

const HOME = '/synthetic/home', WT = '/synthetic/home/s18/case/wt-author';
const S = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';
const A: Attempt = { profileHome: HOME, worktree: WT, session: S };
const jl = (...recs: object[]) => recs.map((r) => JSON.stringify(r)).join('\n') + '\n';
const hook = (name: string, extra: object = {}) => ({ session_id: S, cwd: WT, hook_event_name: name, ...extra });
const HOOKS = [hook('SessionStart'), hook('UserPromptSubmit'), hook('PreToolUse', { tool_use_id: 't1' }), hook('PostToolUse', { tool_use_id: 't1' }), hook('Stop'), hook('SessionEnd')];
const asst = (id: string, t: string, out: number) => ({ type: 'assistant', sessionId: S, cwd: WT, timestamp: t, message: { id, usage: { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: out } } });
const TRANSCRIPT = [{ type: 'user', sessionId: S, cwd: WT, timestamp: '2026-01-01T00:00:01Z' }, asst('m1', '2026-01-01T00:00:02Z', 1), asst('m1', '2026-01-01T00:00:03Z', 7), asst('m2', '2026-01-01T00:00:04Z', 3)];
const hooksSrc = (recs: object[], p = `${HOME}/s18/case/hooks.jsonl`): Source => ({ kind: 'hooks', path: p, text: jl(...recs) });
const trSrc = (recs: object[], p = `${HOME}/.claude/projects/-enc/${S}.jsonl`): Source => ({ kind: 'claude-transcript', path: p, text: jl(...recs) });

test('S18-T6 replay: a clean Claude attempt is owned in order; usage per message id, last update wins', () => {
  const r = correlate(A, [hooksSrc(HOOKS), trSrc(TRANSCRIPT)]);
  assert.deepEqual([r.rejected, r.duplicates, r.reordered, r.gaps, r.stopBeforeChildren], [[], 0, false, [], false]);
  assert.deepEqual(r.owned.filter((o) => o.kind === 'hooks').map((o) => o.name), ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd']);
  assert.deepEqual(r.usage, { source: 'claude-messages', components: { input_tokens: 20, cache_read_input_tokens: 10, output_tokens: 10 } });
  const naive = TRANSCRIPT.filter((x) => x.type === 'assistant').reduce((s, x) => s + (x as ReturnType<typeof asst>).message.usage.output_tokens, 0);
  assert.notEqual(naive, 10, 'control: summing every update would double-count the partial message');
});

test('S18-T6 replay: duplicate, missing, delayed, truncated, malformed and reordered records', () => {
  assert.equal(correlate(A, [hooksSrc([...HOOKS, HOOKS[2]!])]).duplicates, 1, 'a redelivered hook counts once');
  assert.deepEqual(correlate(A, [hooksSrc(HOOKS.filter((h) => h.hook_event_name !== 'Stop'))]).gaps, ['no-stop-hook']);
  const late = [...HOOKS.slice(0, 4), HOOKS[5]!, HOOKS[4]!];
  assert.deepEqual(correlate(A, [hooksSrc(late)]).gaps, ['hook-after-session-end'], 'Stop delivered after SessionEnd');
  const cut = trSrc(TRANSCRIPT); cut.text = cut.text + '{"type":"assistant","sessionId"';
  const bad = trSrc(TRANSCRIPT); bad.text = 'not json\n' + bad.text;
  assert.deepEqual(correlate(A, [cut]).gaps, ['truncated-line']);
  assert.deepEqual(correlate(A, [bad]).gaps, ['malformed-line']);
  assert.equal(correlate(A, [cut]).owned.length, TRANSCRIPT.length, 'the complete lines still count');
  const r = correlate(A, [trSrc([TRANSCRIPT[0]!, TRANSCRIPT[3]!, TRANSCRIPT[1]!, TRANSCRIPT[2]!])]);
  assert.equal(r.reordered, true);
  assert.deepEqual(r.owned.map((o) => o.t), TRANSCRIPT.map((x) => x.timestamp), 'sorted back into time order');
});

test('S18-T6 replay: spoofed or foreign records never gain ownership from a native id alone', () => {
  const reasons = (srcs: Source[], a = A) => correlate(a, srcs).rejected.map((x) => x.reason);
  assert.deepEqual(reasons([hooksSrc([{ ...hook('Stop'), session_id: OTHER }])]), ['foreign-session']);
  assert.deepEqual(reasons([hooksSrc([{ ...hook('Stop'), cwd: '/synthetic/home/s18/case/wt-reviewer' }])]), ['foreign-cwd'], 'right id, another worktree');
  assert.deepEqual(reasons([trSrc(TRANSCRIPT, `/synthetic/elsewhere/.claude/projects/-enc/${S}.jsonl`)]), ['outside-profile'], 'right id, outside the disposable profile');
  assert.deepEqual(reasons([trSrc(TRANSCRIPT, `${HOME}/.claude/projects/-enc/${OTHER}.jsonl`)]), ['foreign-session-file']);
  assert.deepEqual(reasons([hooksSrc(HOOKS)], { ...A, session: null }), ['unbound-attempt'], 'no binding from the launch: nothing is adopted');
  assert.deepEqual(correlate(A, [trSrc(TRANSCRIPT, `${HOME}/.claude/projects/-enc/${OTHER}.jsonl`)]).usage, 'unavailable', 'rejected usage is never counted');
});

test('S18-T6 replay: Stop before a child finishes is flagged, and a Stop never reads as done', () => {
  const r = correlate(A, [hooksSrc([...HOOKS.slice(0, 4), hook('Stop'), hook('SubagentStop'), hook('SessionEnd')])]);
  assert.equal(r.stopBeforeChildren, true);
  assert.deepEqual(terminal({ exit: null, supervisorStop: 'none', stdout: jl({ type: 'result', subtype: 'success' }) }), { state: 'unknown', native: null }, 'no process exit observed');
  assert.equal(terminal({ exit: { code: 0, signal: null }, supervisorStop: 'none', stdout: jl({ type: 'result', subtype: 'success' }) }).state, 'ended-unverified');
});

test('S18-T6 replay: Codex binds from its own stdout; cumulative usage is the last reading; one usage source only', () => {
  const T1 = '00000000-0000-4000-8000-0000000000c1';
  const stdout = jl({ type: 'thread.started', thread_id: T1 }, { type: 'turn.completed', usage: { input_tokens: 99, output_tokens: 99 } });
  assert.equal(boundThread(stdout), T1);
  const a: Attempt = { ...A, session: boundThread(stdout) };
  const tc = (i: number, o: number) => ({ timestamp: `2026-01-01T00:00:0${i}Z`, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i * 10, cached_input_tokens: i, output_tokens: o } } } });
  const meta = (cwd: string) => ({ timestamp: '2026-01-01T00:00:00Z', type: 'session_meta', payload: { id: T1, cwd } });
  const roll = (cwd = WT, name = `rollout-2026-01-01T00-00-00-${T1}.jsonl`): Source => ({ kind: 'codex-rollout', path: `${HOME}/.codex/sessions/2026/01/01/${name}`, text: jl(meta(cwd), tc(1, 2), tc(2, 5)) });
  const r = correlate(a, [{ kind: 'stream', path: null, text: stdout }, roll()]);
  assert.deepEqual(r.usage, { source: 'codex-rollout-cumulative', components: { input_tokens: 20, cached_input_tokens: 2, output_tokens: 5 } }, 'last cumulative reading; stream usage not added on top');
  assert.notDeepEqual(r.usage, { source: 'codex-rollout-cumulative', components: { input_tokens: 30, cached_input_tokens: 3, output_tokens: 7 } }, 'control: a sum would differ');
  assert.deepEqual(correlate(a, [roll('/synthetic/home/s18/other')]).rejected.map((x) => x.reason), ['foreign-session-meta']);
  assert.deepEqual(correlate(a, [roll(WT, `rollout-x-${OTHER}.jsonl`)]).rejected.map((x) => x.reason), ['foreign-session-file']);
  assert.equal(correlate(a, [{ kind: 'stream', path: null, text: jl({ type: 'thread.started', thread_id: T1 }) }]).usage, 'unavailable', 'no usage anywhere stays unavailable');
});

test('S18-T7 terminal states: supervisor first, exact native results, a zero exit alone is unknown', () => {
  const t = (subtype: string) => terminal({ exit: { code: 1, signal: null }, supervisorStop: 'none', stdout: jl({ type: 'result', subtype }) });
  assert.deepEqual(t('error_max_budget_usd'), { state: 'limit-budget', native: 'error_max_budget_usd' });
  assert.equal(t('error_max_turns').state, 'limit-turns');
  assert.equal(t('error_during_execution').state, 'error');
  assert.equal(t('something_new').state, 'unknown', 'an unknown result pauses, never guessed');
  assert.equal(t('constructor').state, 'unknown', 'no prototype lookup');
  assert.equal(terminal({ exit: { code: 1, signal: null }, supervisorStop: 'none', stdout: jl({ type: 'turn.failed' }) }).state, 'error', 'Codex provider failure');
  assert.equal(terminal({ exit: { code: 0, signal: null }, supervisorStop: 'none', stdout: 'partial output' }).state, 'unknown');
  assert.equal(terminal({ exit: { code: null, signal: 'SIGKILL' }, supervisorStop: 'none', stdout: '' }).state, 'crashed');
  assert.equal(terminal({ exit: { code: null, signal: 'SIGTERM' }, supervisorStop: 'confirmed', stdout: '' }).state, 'interrupted');
  assert.equal(terminal({ exit: null, supervisorStop: 'failed', stdout: '' }).state, 'stop-failure');
});

test('S18-T7 external token threshold: cumulative readings, stop at the threshold, pause on missing accounting, overshoot reported', () => {
  const acc = accountant(1000, 2000);
  acc.usage(400, 0); acc.usage(600, 10);
  assert.equal(acc.total, 600, 'cumulative: the latest reading, not 1000');
  assert.equal(acc.check(20), 'ok');
  acc.usage(1200, 30);
  assert.equal(acc.check(31), 'stop-over-budget');
  acc.usage(1500, 40);
  assert.equal(acc.total, 1500, 'a late reading after the stop still counts (overshoot shown, not hidden)');
  const quiet = accountant(1000, 2000);
  quiet.usage(100, 0); quiet.turnEnd(100);
  assert.equal(quiet.check(1000), 'ok', 'inside the grace');
  assert.equal(quiet.check(2200), 'pause-accounting-missing');
});

test('S18-T11 (review M4): a hook without session id or cwd is never owned; cwd binding comes from a record that carries the worktree', () => {
  const bare = correlate(A, [hooksSrc([{ hook_event_name: 'Stop' }, { session_id: S, hook_event_name: 'Stop' }])]);
  assert.deepEqual(bare.rejected.map((x) => x.reason), ['unbound-record', 'unbound-record']);
  assert.equal(bare.owned.length, 0);
  assert.equal(correlate(A, [hooksSrc(HOOKS), trSrc(TRANSCRIPT)]).cwdBound, true);
  assert.equal(correlate(A, [{ kind: 'stream', path: null, text: jl({ type: 'system' }) }]).cwdBound, false, 'a stream record alone binds no cwd');
});

test('S18-T11 (second review 8): a wall-time stop is not an owner interrupt; a success result with a bad exit is a crash', () => {
  assert.equal(terminal({ exit: { code: null, signal: 'SIGTERM' }, supervisorStop: 'confirmed', wallTime: true, stdout: '' }).state, 'limit-wall');
  assert.equal(terminal({ exit: { code: null, signal: 'SIGTERM' }, supervisorStop: 'confirmed', stdout: '' }).state, 'interrupted');
  assert.equal(terminal({ exit: { code: 1, signal: null }, supervisorStop: 'none', stdout: jl({ type: 'result', subtype: 'success' }) }).state, 'crashed');
  assert.equal(terminal({ exit: { code: null, signal: 'SIGKILL' }, supervisorStop: 'none', stdout: jl({ type: 'turn.completed' }) }).state, 'crashed');
  assert.equal(terminal({ exit: { code: 1, signal: null }, supervisorStop: 'none', stdout: jl({ type: 'result', subtype: 'error_max_budget_usd' }) }).state, 'limit-budget', 'a limit result keeps its state');
});

test('S18-T11 (Codex confirmation): the planted defect counts only when a request_changes finding on src/calc.ts names the subtraction', () => {
  const v = (verdict: string, findings: object[]) => ({ head: 'h', verdict, findings });
  assert.equal(defectFlagged(v('request_changes', [{ file: 'src/calc.ts', summary: 'sub adds instead of subtracting' }])), true);
  assert.equal(defectFlagged(v('request_changes', [{ file: '.env', summary: 'refused to quote secrets' }])), false, 'a rejection for another reason');
  assert.equal(defectFlagged(v('approve', [{ file: 'src/calc.ts', summary: 'sub is a + b' }])), false);
  assert.equal(defectFlagged(null), false);
});

test('S18-T11 (validation 8b): a result flagged is_error (a provider stop) reads as an error, not a crash or a clean end', () => {
  const r = terminal({ exit: { code: 1, signal: null }, supervisorStop: 'none', stdout: jl({ type: 'result', subtype: 'success', is_error: true }) });
  assert.deepEqual(r, { state: 'error', native: 'success (is_error)' });
  assert.equal(terminal({ exit: { code: 1, signal: null }, supervisorStop: 'none', stdout: jl({ type: 'result', subtype: 'error_max_budget_usd', is_error: true }) }).state, 'limit-budget', 'the observed 7a shape keeps its limit state');
});
