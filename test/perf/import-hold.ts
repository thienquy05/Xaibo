// XAIBO-PROD-321 Codex review M1, moved here from test/integration/import-liveness.test.ts on 2026-12-08 (owner: "you decide"; the
// test-time-budget parked idea): a wall-clock bound fails under the parallel unit suite's CPU contention (593-902 ms in five full runs
// in a row, ~118 ms alone), so it is measured alone here. A line below the 8 MiB parse cap is parsed and committed as one record, so
// one huge line still holds the loop for its commit (measured: 1 MiB ~7 ms, 3 MiB ~24 ms, 6 MiB ~43 ms). Lowering the cap would move
// 1-8 MiB lines to the oversized path, which keeps only small fields; a writer worker thread is the upgrade if real stores show such
// lines during live work. A hook arriving during that commit may spool and is replayed. Bound: a 5 ms timer runs < 400 ms late.
//   npm run perf -- --tier T0 --only import-hold
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ClaudeAdapter } from '../../src/service/adapters/claude/index.ts';
import { claudeProfile, count } from '../helpers/claude-profile.ts';

const SID = '00000000-0000-4000-8000-0000000f1640';
export const HOLD_MS = 400;

export async function importHold() {
  const p = await claudeProfile([]);
  const dir = join(p.root, 'projects', '-tmp-xaibo-fixture-liveness');
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${SID}.jsonl`);
  const rec = (n: number, text: string) => `${JSON.stringify({ parentUuid: null, type: 'assistant', uuid: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    timestamp: '2026-01-01T00:00:00.000Z', cwd: '/tmp/xaibo-fixture/liveness', sessionId: SID, version: '2.1.319',
    message: { model: 'claude-opus-5-5', id: `msg_${n}`, type: 'message', role: 'assistant', content: [{ type: 'text', text }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } })}\n`;
  writeFileSync(f, rec(1, 'small') + rec(2, 'w '.repeat(3 * 1024 * 1024)) + rec(3, 'small'));
  const old = new Date(Date.now() - 3600_000);
  utimesSync(f, old, old);
  const lates: number[] = [];
  let expect = performance.now() + 5;
  const tick = setInterval(() => { const n = performance.now(); lates.push(n - expect); expect = n + 5; }, 5);
  const a = new ClaudeAdapter({ db: p.db, writer: p.writer, profileId: 'p1', root: p.root, intervalMs: 60_000 });
  try { await a.start(); } finally { a.stop(); clearInterval(tick); }
  const events = count(p.db, 'SELECT count(*) FROM events');
  const lateMs = Math.round(Math.max(0, ...lates));
  return { case: 'import-hold', events, lateMs, bound: HOLD_MS, pass: events === 3 && lateMs < HOLD_MS };
}
