// V1C-T05c (XAIBO-PROD-755, run 394; PRD FR-40 usage, record C sections 3-5, V1C-T04 record B usage scopes): the usage tool's three
// kinds through the public interface: session pages (granted sessions only, pages of at most 200 that sum to the whole), the
// granted verified usage scopes, and their history (missing, ungranted and unverified scopes answer alike); account history needs
// the separate usage grant, which reads no sessions.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { closeAll, grantOf, mcpStore, R1, R2, scopeOf, toolsOn, type Store } from './helpers.ts';

after(closeAll);
const sessionsGrant = grantOf(scopeOf([{ kind: 'repo', key: R1 }]));
function scopeRow(s: Store, key: string, verified: number, profile = 'p2') {
  return Number(s.db.prepare("INSERT INTO usage_scopes (scope_key, profile_id, agent, epoch, verified) VALUES (?, ?, 'codex', 'e', ?)").run(key, profile, verified).lastInsertRowid);
}
function sample(s: Store, scopeId: number, stream: string, measuredAt: number, pct: number) {
  s.db.prepare(`INSERT INTO usage_history (schema_version, usage_scope_id, limit_id, kind, minute, used_percent, window_minutes, resets_at, as_of, first_observed_at, observed_at, measured_at, source, source_locator)
    VALUES (1, ?, ?, 'sample', ?, ?, 300, ?, ?, ?, ?, ?, 'synthetic', 'synthetic')`).run(scopeId, stream, measuredAt, pct, measuredAt + 1000, measuredAt, measuredAt, measuredAt, measuredAt);
}

describe('usage', () => {
  test('kind is required; unknown kinds and arguments are invalid', async () => {
    const s = await mcpStore();
    const t = toolsOn(s.file, sessionsGrant);
    for (const a of [{}, { kind: 'all' }, { kind: 'sessions', stream: 'x' }, { kind: 'history' }, { kind: 'scopes', since: 1 }]) assert.equal(t.call('usage', a).text, 'Invalid arguments', JSON.stringify(a));
  });

  test('session pages of at most 200 cover every granted session once and sum to the whole', async () => {
    const s = await mcpStore();
    for (let i = 0; i < 450; i++) {
      const sid = s.session({});
      s.db.prepare("INSERT INTO cost_estimates (session_id, schema_version, source, covered_scope, amount_usd, basis, coverage, as_of) VALUES (?, 1, 't', 'u1', 0.01, 'token_table', '{\"coverage\":\"full\"}', 1)").run(sid);
      s.db.prepare("INSERT INTO usage (session_id, schema_version, source, identity, scope, uncached_input, output, cache_read, cache_write) VALUES (?, 1, 't', 'u1', 'message', 10, 2, 1, 0)").run(sid);
    }
    const hidden = s.session({ repo: R2 });
    s.db.prepare("INSERT INTO cost_estimates (session_id, schema_version, source, covered_scope, amount_usd, basis, coverage, as_of) VALUES (?, 1, 't', 'u1', 99, 'token_table', '{\"coverage\":\"full\"}', 1)").run(hidden);
    const t = toolsOn(s.file, sessionsGrant);
    let cursor: string | undefined, total = 0, input = 0;
    const counted: number[] = [], complete: boolean[] = [];
    do {
      const r = t.call('usage', { kind: 'sessions', ...(cursor ? { cursor } : {}) });
      assert.ok(r.bytes <= 8192);
      counted.push(r.json!.sessions_counted as number);
      complete.push(r.json!.complete as boolean);
      total += (r.json!.cost as { amount_usd: number }).amount_usd;
      input += (r.json!.tokens as { input: number }).input;
      cursor = r.json!.next as string | undefined;
    } while (cursor);
    assert.deepEqual([counted, complete], [[200, 200, 50], [false, false, true]]);
    assert.ok(Math.abs(total - 4.5) < 1e-9, String(total));
    assert.equal(input, 4500);
  });

  test('a session ref narrows to that session; outside the grant it answers like a missing one', async () => {
    const s = await mcpStore();
    const a = s.session({}), hidden = s.session({ repo: R2 });
    const t = toolsOn(s.file, sessionsGrant);
    assert.equal(t.call('usage', { kind: 'sessions', ref: `s${a}` }).json!.sessions_counted, 1);
    assert.equal(t.call('usage', { kind: 'sessions', ref: `s${hidden}` }).text, 'Session not found');
    assert.equal(t.call('usage', { kind: 'sessions', ref: 's999999' }).text, 'Session not found');
  });

  test('account usage needs the usage grant: scopes and history only for granted, verified scopes', async () => {
    const s = await mcpStore();
    const granted = scopeRow(s, 'k-granted', 1), other = scopeRow(s, 'k-other', 1), unverified = scopeRow(s, 'k-unverified', 0);
    for (const id of [granted, other, unverified]) { sample(s, id, 'five_hour', 1000, 10); sample(s, id, 'five_hour', 2000, 20); sample(s, id, 'seven_day', 1500, 5); }
    assert.equal(toolsOn(s.file, sessionsGrant).call('usage', { kind: 'scopes' }).text, 'Xaibo access not granted');
    const usageOnly = grantOf(null, ['k-granted', 'k-unverified']);
    const t = toolsOn(s.file, usageOnly);
    assert.equal(t.call('usage', { kind: 'sessions' }).text, 'Xaibo access not granted', 'a usage grant reads no sessions');
    const sc = t.call('usage', { kind: 'scopes' }).json!.items as { ref: string; streams: { stream: string; used_percent: number; measured_at: number }[] }[];
    assert.deepEqual(sc.map((x) => x.ref), [`u${granted}`]);
    assert.deepEqual(sc[0]!.streams.map((x) => [x.stream, x.used_percent, x.measured_at]), [['five_hour', 20, 2000], ['seven_day', 5, 1500]]);
    const h = t.call('usage', { kind: 'history', scope: `u${granted}`, stream: 'five_hour' }).json!;
    assert.deepEqual((h.items as { measured_at: number; used_percent: number }[]).map((x) => [x.measured_at, x.used_percent]), [[1000, 10], [2000, 20]]);
    const notFound = t.call('usage', { kind: 'history', scope: 'u999999', stream: 'five_hour' }).text;
    assert.equal(notFound, 'Usage scope not found');
    for (const id of [other, unverified]) assert.equal(t.call('usage', { kind: 'history', scope: `u${id}`, stream: 'five_hour' }).text, notFound);
    for (const bad of ['1', 's1', 'u', 'ux']) assert.equal(t.call('usage', { kind: 'history', scope: bad, stream: 'five_hour' }).text, 'Invalid arguments', bad);
  });

  test('history pages forward by time', async () => {
    const s = await mcpStore();
    const id = scopeRow(s, 'k', 1);
    for (let i = 0; i < 45; i++) sample(s, id, 'five_hour', 10_000 + i * 60_000, i);
    const t = toolsOn(s.file, grantOf(null, ['k']));
    const seen: number[] = [];
    let cursor: string | undefined;
    do {
      const r = t.call('usage', { kind: 'history', scope: `u${id}`, stream: 'five_hour', ...(cursor ? { cursor } : {}) });
      seen.push(...(r.json!.items as { used_percent: number }[]).map((x) => x.used_percent));
      cursor = r.json!.next as string | undefined;
    } while (cursor);
    assert.deepEqual(seen, Array.from({ length: 45 }, (_, i) => i));
    const w = t.call('usage', { kind: 'history', scope: `u${id}`, stream: 'five_hour', since: 10_000 + 10 * 60_000, until: 10_000 + 12 * 60_000 }).json!;
    assert.deepEqual((w.items as { used_percent: number }[]).map((x) => x.used_percent), [10, 11]);
  });
});

describe('usage: review cases [T05c]', () => {
  const ch = (n: number) => String.fromCodePoint(n);
  test('tokens: no observation is null, not 0; a missing Claude cache write makes the total incomplete', async () => {
    const s = await mcpStore();
    const none = s.session({}), gap = s.session({});
    s.db.prepare("INSERT INTO usage (session_id, schema_version, source, identity, scope, uncached_input, output, cache_read, cache_write, completeness) VALUES (?, 1, 't', 'u1', 'message', 10, 2, 1, NULL, '{\"cacheWrite\":\"missing\"}')").run(gap);
    const t = toolsOn(s.file, sessionsGrant);
    assert.deepEqual(t.call('usage', { kind: 'sessions', ref: `s${none}` }).json!.tokens, { input: null, output: null, cache_read: null, cache_write: null, complete: false });
    assert.deepEqual(t.call('usage', { kind: 'sessions', ref: `s${gap}` }).json!.tokens, { input: 10, output: 2, cache_read: 1, cache_write: null, complete: false });
  });

  test('escape-heavy money metadata stays within the cap through session and usage, lists bounded with more flags', async () => {
    const s = await mcpStore();
    const sid = s.session({ title: ch(1).repeat(600), cwd: `/tmp/xaibo-fixture/${ch(2).repeat(400)}`, model: ch(3).repeat(400) });
    for (let i = 0; i < 6; i++) {
      const rev = Number(s.db.prepare("INSERT INTO price_revisions (schema_version, source, revision, prices_as_of, content_hash, body, accepted_at) VALUES (1, 'bundled', ?, ?, ?, '{}', 1)")
        .run(ch(5).repeat(80) + i, ch(6).repeat(80), `hx${i}`).lastInsertRowid);
      for (let j = 0; j < 5; j++) {
        s.db.prepare(`INSERT INTO cost_estimates (session_id, schema_version, source, covered_scope, amount_usd, basis, coverage, price_revision_id, unavailable_reason, as_of)
          VALUES (?, 1, 't', ?, ?, 'token_table', ?, ?, ?, 5)`).run(sid, `r${i}-${j}`, j === 0 ? null : 0.01,
          JSON.stringify({ coverage: 'partial', gaps: [ch(7).repeat(80) + i + j, ch(8).repeat(80) + j + i] }), rev, ch(9).repeat(80) + i + j);
      }
    }
    const t = toolsOn(s.file, sessionsGrant);
    const sum = t.call('session', { ref: `s${sid}` });
    const use = t.call('usage', { kind: 'sessions' });
    for (const r of [sum, use]) assert.ok(r.bytes <= 8192, String(r.bytes));
    for (const m of [sum.json!.cost, use.json!.cost] as Record<string, unknown>[]) {
      assert.equal(m.estimated, true);
      assert.ok(m.gaps_more === true || m.reasons_more === true || m.revisions_more === true);
      assert.ok(Buffer.byteLength(JSON.stringify(m)) <= 2048);
    }
  });

  test('aggregates count only granted, visible sessions; filters only narrow', async () => {
    const s = await mcpStore();
    const other = s.project('Other');
    const add = (sid: number, usd: number) => s.db.prepare("INSERT INTO cost_estimates (session_id, schema_version, source, covered_scope, amount_usd, basis, coverage, as_of) VALUES (?, 1, 't', 'u1', ?, 'token_table', '{\"coverage\":\"full\"}', 5)").run(sid, usd);
    const a = s.session({}), b = s.session({ profile: 'p2' });
    add(a, 0.1); add(b, 0.2);
    const p3 = s.session({ profile: 'p3' }), moved = s.session({}), trash = s.session({}), sup = s.session({}), purging = s.session({}), r2 = s.session({ repo: R2 });
    add(p3, 1); add(moved, 2); add(trash, 4); add(sup, 8); add(purging, 16); add(r2, 32);
    s.overlay(moved, 'project_id', other.id);
    s.overlay(trash, 'trashed_at', 5);
    s.suppress(sup);
    s.db.prepare("INSERT INTO suppressions (agent, profile_id, native_session_id, reason, at, cleared_at, purge_phase) SELECT agent, profile_id, native_session_id, 'retention', 1, 2, 'rows' FROM sessions WHERE id = ?").run(purging);
    const t = toolsOn(s.file, sessionsGrant);
    const total = (args: Record<string, unknown> = {}) => (t.call('usage', { kind: 'sessions', ...args }).json!.cost as { amount_usd: number }).amount_usd;
    assert.ok(Math.abs(total() - 0.3) < 1e-9, String(total()));
    assert.ok(Math.abs(total({ agents: ['codex'] }) - 0.2) < 1e-9);
    assert.equal(t.call('usage', { kind: 'sessions' }).json!.sessions_counted, 2);
    for (const f of [{ agents: ['gemini'] }, { profiles: [{ agent: 'claude', profile: 'p3' }] }, { projects: [{ kind: 'repo', key: R2 }] }, { agents: 'claude' }, { agents: [] }]) {
      assert.equal(t.call('usage', { kind: 'sessions', ...f }).text, 'Outside this grant', JSON.stringify(f));
    }
    for (const id of [p3, moved, trash, sup, purging, r2]) assert.equal(t.call('usage', { kind: 'sessions', ref: `s${id}` }).text, 'Session not found', String(id));
  });
});

describe('usage: the grant kind is checked before the store is opened [R-ab2-2]', () => {
  test('an ungranted kind answers access-denied, never data unavailable, even with a missing store', async () => {
    const s = await mcpStore();
    const missing = s.dir + '/absent/xaibo.db'; // nothing there: any store access answers "Xaibo data unavailable"
    const usageOnly = toolsOn(missing, grantOf(null, ['k']));
    assert.equal(usageOnly.call('usage', { kind: 'sessions' }).text, 'Xaibo access not granted', 'a usage grant calling kind sessions');
    const sessionsOnly = toolsOn(missing, grantOf(scopeOf([{ kind: 'repo', key: R1 }]), []));
    assert.equal(sessionsOnly.call('usage', { kind: 'scopes' }).text, 'Xaibo access not granted', 'a session grant calling kind scopes');
    assert.equal(sessionsOnly.call('usage', { kind: 'history', scope: 'u1', stream: 'five_hour' }).text, 'Xaibo access not granted', 'a session grant calling kind history');
    assert.equal(usageOnly.call('usage', { kind: 'scopes' }).text, 'Xaibo data unavailable', 'a granted kind still reaches the (missing) store');
  });
});
