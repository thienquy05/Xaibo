// V1C-T05a (XAIBO-PROD-753, run 392; plan V1C-T05, record C r4, V1C-T04 record B "Carried"): the sessions and session tools through
// the public tool interface over a migrated synthetic store: grant and visibility (ungranted, moved, Trash, purging, suppressed),
// filters that only narrow, opaque refs (missing and ungranted answer alike), paging with a strictly advancing bound cursor, and the
// session views. Caps and text handling: caps.test.ts.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { closeAll, grantOf, mcpStore, R1, R2, refsOf, scopeOf, toolsOn } from './helpers.ts';

async function world() {
  const s = await mcpStore();
  const work = s.project('Work'), other = s.project('Other');
  const ids = {
    a: s.session({ title: 'alpha' }),                       // granted repo, claude p1
    b: s.session({ profile: 'p2', title: 'beta' }),          // granted repo, codex p2
    c: s.session({ profile: 'p3' }),                         // ungranted profile of a granted agent
    moved: s.session({}),                                    // moved out into an ungranted project
    into: s.session({ repo: R2, cwd: '/tmp/xaibo-fixture/r2' }), // ungranted repo, moved into the granted project
    trash: s.session({}), sup: s.session({}), r2: s.session({ repo: R2, cwd: '/tmp/xaibo-fixture/r2' }),
  };
  s.overlay(ids.moved, 'project_id', other.id);
  s.overlay(ids.into, 'project_id', work.id);
  s.overlay(ids.trash, 'trashed_at', 5);
  s.suppress(ids.sup);
  const scope = scopeOf([{ kind: 'repo', key: R1 }, { kind: 'project', uid: work.uid }]);
  return { s, ids, scope, work };
}
const ref = (id: number) => `s${id}`;
after(closeAll);

describe('sessions', () => {
  test('lists only granted, visible sessions; empty grant scope says so', async () => {
    const { s, ids, scope } = await world();
    const t = toolsOn(s.file, grantOf(scope));
    const r = t.call('sessions');
    assert.equal(r.r.isError, undefined);
    assert.deepEqual(new Set(refsOf(r.json)), new Set([ids.a, ids.b, ids.into].map(ref)));
    assert.equal(typeof r.json!.as_of, 'number');
    assert.deepEqual(r.json!.live, { available: false, reason: 'Live state unavailable' });
    const item = (r.json!.items as Record<string, unknown>[]).find((i) => i.ref === ref(ids.a))!;
    for (const k of ['ref', 'agent', 'profile', 'native_id', 'title', 'cwd', 'project', 'model', 'started_at', 'last_activity', 'tokens', 'tokens_complete', 'native', 'lifecycle', 'health']) {
      assert.ok(Object.hasOwn(item, k), k);
    }
    assert.equal(item.title, 'alpha');
    assert.deepEqual([item.lifecycle, item.health], [null, null]);
    const empty = toolsOn(s.file, grantOf(scopeOf([{ kind: 'cwd', path: '/tmp/xaibo-fixture/none' }]))).call('sessions');
    assert.deepEqual([empty.json!.items, empty.json!.note], [[], 'No sessions in this grant']);
  });

  test('filters narrow; widening, empty or malformed filters are refused; unknown arguments are invalid', async () => {
    const { s, ids, scope } = await world();
    const t = toolsOn(s.file, grantOf(scope));
    assert.deepEqual(refsOf(t.call('sessions', { agents: ['codex'] }).json), [ref(ids.b)]);
    for (const f of [{ agents: ['gemini'] }, { agents: [] }, { profiles: [{ agent: 'claude', profile: 'p3' }] }, { projects: [{ kind: 'repo', key: R2 }] },
      { agents: 'claude' }, { projects: [{ kind: 'folder' }] }]) {
      assert.equal(t.call('sessions', f).text, 'Outside this grant', JSON.stringify(f));
    }
    for (const a of [{ nope: 1 }, { since: 'x' }, { until: -1.5 }, { cursor: 7 }]) assert.equal(t.call('sessions', a).text, 'Invalid arguments', JSON.stringify(a));
  });

  test('pages of at most 20 with a strictly advancing cursor; together exactly the granted set', async () => {
    const s = await mcpStore();
    const want = new Set<string>();
    for (let i = 0; i < 45; i++) want.add(ref(s.session({ at: i % 3 === 0 ? null : 1000 + (i % 7) }))); // ties and unknown activity
    const t = toolsOn(s.file, grantOf(scopeOf([{ kind: 'repo', key: R1 }])));
    const seen: string[] = [];
    let cursor: string | undefined, pages = 0;
    do {
      const r = t.call('sessions', cursor ? { cursor } : {});
      const items = refsOf(r.json);
      assert.ok(items.length > 0 && items.length <= 20);
      seen.push(...items);
      cursor = r.json!.next as string | undefined;
      pages++;
    } while (cursor && pages < 10);
    assert.equal(cursor, undefined);
    assert.equal(seen.length, new Set(seen).size, 'no duplicates');
    assert.deepEqual(new Set(seen), want);
  });

  test('a cursor is bound to its tool and arguments; garbage is refused', async () => {
    const s = await mcpStore();
    for (let i = 0; i < 25; i++) s.session({});
    const t = toolsOn(s.file, grantOf(scopeOf([{ kind: 'repo', key: R1 }])));
    const next = t.call('sessions').json!.next as string;
    assert.equal(typeof next, 'string');
    assert.ok(next.length <= 512);
    assert.equal(t.call('sessions', { cursor: next, agents: ['claude'] }).text, 'Invalid arguments');
    assert.equal(t.call('session', { ref: 's1', view: 'messages', cursor: next }).text, 'Invalid arguments');
    for (const c of ['', 'x', '!!!', Buffer.from('{"v":1}').toString('base64url'), next.slice(0, -2)]) assert.equal(t.call('sessions', { cursor: c }).text, 'Invalid arguments', c);
  });
});

describe('session: tool calls as the app shows them', () => {
  test('a call linked to another session, a subagent result or a superseded event is not shown; its time never leaks', async () => {
    const { s, ids, scope } = await world();
    const own = s.event(ids.a, 'own args'), other = s.event(ids.c, 'other session args'), sub = s.event(ids.a, 'sub result'), old = s.event(ids.a, 'old args');
    s.db.prepare('UPDATE events SET source_ts = 777777 WHERE id = ?').run(other);
    s.db.prepare("UPDATE events SET subagent_native_id = 'sub-1' WHERE id = ?").run(sub);
    s.db.prepare("UPDATE events SET revision_status = 'superseded' WHERE id = ?").run(old);
    const call = s.db.prepare("INSERT INTO tool_calls (session_id, schema_version, sources, native_call_id, tool, args_event_id, result_event_id) VALUES (?, 1, '[]', ?, ?, ?, ?)");
    call.run(ids.a, 'k1', 'Kept', own, null);
    call.run(ids.a, 'k2', 'CrossSession', other, null);
    call.run(ids.a, 'k3', 'SubagentResult', own, sub);
    call.run(ids.a, 'k4', 'Superseded', old, null);
    const t = toolsOn(s.file, grantOf(scope));
    const items = t.call('session', { ref: ref(ids.a), view: 'tools' }).json!.items as Record<string, unknown>[];
    assert.deepEqual(items.map((i) => i.tool), ['Kept']);
    assert.ok(!JSON.stringify(items).includes('777777'));
  });
});

describe('session', () => {
  test('a ref outside the grant answers exactly like a missing one', async () => {
    const { s, ids, scope } = await world();
    const t = toolsOn(s.file, grantOf(scope));
    const missing = t.call('session', { ref: 's999999' });
    for (const id of [ids.c, ids.moved, ids.trash, ids.sup, ids.r2]) {
      const r = t.call('session', { ref: ref(id) });
      assert.deepEqual([r.text, r.r.isError], [missing.text, missing.r.isError], `ref ${id}`);
    }
    assert.equal(missing.text, 'Session not found');
    for (const bad of ['1', 'sx', 's-1', 's1.5', 'u1', '', 's' + '9'.repeat(30)]) assert.equal(t.call('session', { ref: bad }).text, 'Invalid arguments', bad);
    assert.equal(t.call('session', {}).text, 'Invalid arguments');
    assert.equal(t.call('session', { ref: ref(ids.a), view: 'raw' }).text, 'Invalid arguments');
    assert.equal(t.call('session', { ref: ref(ids.a), view: null }).text, 'Invalid arguments');
  });

  test('refs round-trip from the list; the summary carries the item, coverage, context and a pending cost', async () => {
    const { s, ids, scope } = await world();
    const t = toolsOn(s.file, grantOf(scope));
    for (const r of refsOf(t.call('sessions').json)) assert.equal(t.call('session', { ref: r }).json!.ref, r);
    const sum = t.call('session', { ref: ref(ids.a) }).json!;
    assert.equal(sum.view, 'summary');
    assert.ok(Array.isArray(sum.coverage));
    assert.ok(Object.hasOwn(sum, 'context'));
    assert.equal((sum.cost as { estimated: boolean }).estimated, true); // V1C-T05c: the money object (usage-metadata.test.ts)
    assert.equal(Object.hasOwn(sum, 'cost_reason'), false);
    assert.equal(sum.truncated, false);
    assert.equal(Object.hasOwn(sum, 'omitted'), false);
  });

  test('messages, turns, tools and usage page forward; only visible main-transcript messages', async () => {
    const { s, ids, scope } = await world();
    for (let i = 0; i < 30; i++) s.event(ids.a, `message ${i}`);
    s.event(ids.a, 'chunk text', { kind: 'content-chunk' });
    s.event(ids.a, 'otlp text', { source: 'otlp' });
    s.db.prepare("UPDATE events SET injected = 1 WHERE content = 'message 3'").run();
    for (let i = 0; i < 3; i++) s.db.prepare("INSERT INTO turns (session_id, schema_version, source, native_turn_id, started_at, ended_at, outcome, model_id) VALUES (?, 1, 'transcript', ?, 1, 2, 'ok', 'model-x')").run(ids.a, `t${i}`);
    const args = s.event(ids.a, 'args'), result = s.event(ids.a, 'result');
    s.db.prepare('UPDATE events SET source_ts = ? WHERE id = ?').run(100, args);
    s.db.prepare('UPDATE events SET source_ts = ? WHERE id = ?').run(160, result);
    s.db.prepare("INSERT INTO tool_calls (session_id, schema_version, sources, native_call_id, tool, args_event_id, result_event_id) VALUES (?, 1, '[]', 'c1', 'Read', ?, ?)").run(ids.a, args, result);
    s.db.prepare("INSERT INTO usage (session_id, schema_version, source, identity, scope, model_id, uncached_input, output, cache_read, cache_write, source_ts) VALUES (?, 1, 'transcript', 'u1', 'message', 'model-x', 10, 5, 2, 1, 9)").run(ids.a);
    const t = toolsOn(s.file, grantOf(scope));
    const texts: string[] = [];
    let cursor: string | undefined;
    do {
      const r = t.call('session', { ref: ref(ids.a), view: 'messages', ...(cursor ? { cursor } : {}) });
      texts.push(...(r.json!.items as { text: string }[]).map((i) => i.text));
      cursor = r.json!.next as string | undefined;
    } while (cursor);
    assert.deepEqual(texts, [...Array.from({ length: 30 }, (_, i) => `message ${i}`).filter((x) => x !== 'message 3'), 'args', 'result']);
    assert.equal((t.call('session', { ref: ref(ids.a), view: 'turns' }).json!.items as unknown[]).length, 3);
    assert.deepEqual((t.call('session', { ref: ref(ids.a), view: 'tools' }).json!.items as Record<string, unknown>[]).map((i) => [i.tool, i.at, i.duration_ms, i.has_result]), [['Read', 100, 60, true]]);
    const u = (t.call('session', { ref: ref(ids.a), view: 'usage' }).json!.items as Record<string, unknown>[])[0]!;
    assert.deepEqual([u.model, u.input, u.output, u.cache_read, u.cache_write], ['model-x', 10, 5, 2, 1]);
  });

  test('a moved session follows the effective project on the next call', async () => {
    const { s, ids, scope, work } = await world();
    const t = toolsOn(s.file, grantOf(scope));
    assert.equal(t.call('session', { ref: ref(ids.moved) }).text, 'Session not found');
    s.overlay(ids.moved, 'project_id', work.id);
    assert.equal(t.call('session', { ref: ref(ids.moved) }).json!.ref, ref(ids.moved));
  });
});
