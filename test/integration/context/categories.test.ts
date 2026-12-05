// XAIBO-PROD-724 (V1B-T08a; EC-98, EC-100 regression): a category job on a near-cap Codex session_meta (the worker parses
// ~7 MiB of raw JSON) never holds the service loop: a 5 ms timer stands in for dispatch, as in usage-under-fault.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerCategories } from '../../../src/service/usage/categories.ts';
import { monthlyStore, session } from '../../helpers/monthly.ts';

const LAG_BOUND_MS = 250; // M1's hook-to-paint budget, as usage-under-fault.test.ts
const TEXT_BYTES = 7 * 1024 * 1024;

test('EC-100: a categories job on ~7 MiB of base instructions keeps loop lateness under the bound', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'xcat-lag-')), 'xaibo.db');
  const db = await monthlyStore(file);
  const sid = session(db, { profile: 'p2', sid: 'cx-lag' });
  db.prepare(`INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind, source_seq, received_ts, raw)
    VALUES (?, 1, 'rollout', 'confirmed', 'm', 'session', 1, 1, ?)`).run(sid, JSON.stringify({ type: 'session_meta', payload: { cli_version: '0.160.0', base_instructions: { text: 'é'.repeat(TEXT_BYTES / 2) } } }));
  db.prepare(`INSERT INTO context_snapshots (session_id, schema_version, source, generation, model_id, used_tokens, window_tokens, window_basis, percentage, source_locator, as_of, observed_at)
    VALUES (?, 1, 'rollout', 0, NULL, 4000000, 8000000, 'reported', 50, 'x', 1, 1)`).run(sid);
  db.prepare("INSERT INTO turns (session_id, schema_version, source, native_turn_id, started_at, model_id) VALUES (?, 1, 'rollout', 't1', 1, 'gpt-y')").run(sid);
  const lates: number[] = [];
  let expect = performance.now() + 5;
  const timer = setInterval(() => { const now = performance.now(); lates.push(now - expect); expect = now + 5; }, 5);
  try {
    const r = await answerCategories(file, { v: 1, type: 'categories', id: 1, session: sid });
    const seen = lates.length;
    assert.ok(seen >= 2, `the loop ticked ${seen} times during the job (work runs off the service loop)`);
    for (const end = Date.now() + 2000; lates.length < seen + 3 && Date.now() < end;) await new Promise((res) => setTimeout(res, 5));
    assert.equal(r.failed, undefined);
    assert.equal(r.rows.find((x) => x.id === 'systemPrompt')?.tokens, TEXT_BYTES / 4);
    assert.ok(lates.length >= 3, 'the timer sampled the loop');
    const worst = Math.max(0, ...lates);
    assert.ok(worst < LAG_BOUND_MS, `the loop was held ${Math.round(worst)} ms during the job`);
  } finally { clearInterval(timer); }
});
