// V1C-T05b (XAIBO-PROD-754, run 393; PRD FR-40 search, record C r4, security review S5-2/S5-3/S5-4, Codex C2-1): the search tool
// through the public interface: only granted, visible main-transcript matches; hidden matches change neither the results, their
// order nor the cursor; FTS stays the outer loop (no temp b-tree); per-match hits newest first; snippets sanitized; a masked value
// can not be confirmed; pages within 8192 bytes progress to the end.
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { readDb } from '../../../src/mcp/db.ts';
import { grantWhere, narrow } from '../../../src/mcp/grants.ts';
import { searchStatement } from '../../../src/mcp/tools/search.ts';
import { closeAll, grantOf, mcpStore, R1, R2, scopeOf, toolsOn } from './helpers.ts';

after(closeAll);
const CAP = 8192;
const AT = String.fromCodePoint(64);
type Hit = { ref: string; at: number | null; snippet: string };
const hitsOf = (j: Record<string, unknown> | null) => (j?.items ?? []) as Hit[];

async function world(hidden: boolean) {
  const s = await mcpStore();
  const other = s.project('Other');
  const a = s.session({}), b = s.session({ profile: 'p2' });
  s.event(a, 'alpha needle one');
  s.event(b, 'beta needle two');
  s.event(a, 'gamma needle three');
  if (hidden) { // inserted after the visible rows, so the visible event ids are the same in both worlds
    const ungrantedProfile = s.session({ profile: 'p3' }), moved = s.session({}), trashed = s.session({}), suppressed = s.session({}), r2 = s.session({ repo: R2 });
    s.overlay(moved, 'project_id', other.id);
    s.overlay(trashed, 'trashed_at', 5);
    s.suppress(suppressed);
    for (const sid of [ungrantedProfile, moved, trashed, suppressed, r2]) for (let i = 0; i < 30; i++) s.event(sid, `hidden needle ${i}`);
    s.event(a, 'needle in a chunk', { kind: 'content-chunk' });
    s.event(a, 'needle from otlp', { source: 'otlp' });
    const sub = s.event(a, 'needle in a subagent');
    s.db.prepare("UPDATE events SET subagent_native_id = 'sub-1' WHERE id = ?").run(sub);
    const inj = s.event(a, 'needle injected');
    s.db.prepare('UPDATE events SET injected = 1 WHERE id = ?').run(inj);
  }
  return { s, a, b, grant: grantOf(scopeOf([{ kind: 'repo', key: R1 }])) };
}
const strip = (j: Record<string, unknown> | null) => { const { as_of: _a, ...rest } = j ?? {}; return rest; };

describe('search', () => {
  test('only granted, visible main-transcript matches, newest first; hidden matches change neither results, order nor cursor', async () => {
    const plain = await world(false), noisy = await world(true);
    const call = (w: typeof plain, args: Record<string, unknown>) => toolsOn(w.s.file, w.grant).call('search', args);
    const p = call(plain, { query: 'needle' }), n = call(noisy, { query: 'needle' });
    assert.deepEqual(hitsOf(p.json).map((h) => h.snippet), ['gamma needle three', 'beta needle two', 'alpha needle one']);
    assert.deepEqual(strip(n.json), strip(p.json));
    assert.deepEqual(hitsOf(p.json).map((h) => h.ref), [`s${plain.a}`, `s${plain.b}`, `s${plain.a}`]);
  });

  test('pages of at most 20, within 8192 bytes, newest first, to the end; the cursor is bound to the query', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    for (let i = 0; i < 47; i++) s.event(sid, `needle ${i} ` + 'word '.repeat(80));
    const t = toolsOn(s.file, grantOf(scopeOf([{ kind: 'repo', key: R1 }])));
    const seen: number[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const r = t.call('search', { query: 'needle', ...(cursor ? { cursor } : {}) });
      assert.ok(r.bytes <= CAP, String(r.bytes));
      const page = hitsOf(r.json);
      assert.ok(page.length > 0 && page.length <= 20);
      seen.push(...page.map((h) => Number(/needle (\d+)/.exec(h.snippet)![1])));
      cursor = r.json!.next as string | undefined;
      if (!cursor) break;
      assert.equal(t.call('search', { query: 'other', cursor }).text, 'Invalid arguments');
    }
    assert.equal(cursor, undefined);
    assert.deepEqual(seen, Array.from({ length: 47 }, (_, i) => 46 - i));
  });

  test('a masked value can not be confirmed; snippets are sanitized whole', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    s.event(sid, 'config password=hunter2xyz set');
    s.event(sid, `mail to someone${AT}corp-mail.dev today`);
    s.event(sid, 'x'.repeat(150) + ' needle ' + 'sk-ant-' + 'S'.repeat(40) + ' tail');
    const t = toolsOn(s.file, grantOf(scopeOf([{ kind: 'repo', key: R1 }])));
    assert.deepEqual(hitsOf(t.call('search', { query: 'hunter2xyz' }).json), []);
    assert.deepEqual(hitsOf(t.call('search', { query: 'someone' }).json), []);
    assert.deepEqual(hitsOf(t.call('search', { query: 'password hunter2xyz' }).json), []);
    const pw = hitsOf(t.call('search', { query: 'password' }).json);
    assert.equal(pw.length, 1);
    assert.ok(!pw[0]!.snippet.includes('hunter2xyz'));
    const nd = hitsOf(t.call('search', { query: 'needle' }).json)[0]!;
    assert.ok([...nd.snippet].length <= 200 && !/S{5}/.test(nd.snippet) && !nd.snippet.includes('sk-ant'), nd.snippet);
  });

  test('FTS stays the outer loop: the plan has no temp b-tree', async () => {
    const s = await mcpStore();
    s.session({});
    const db = readDb(s.file);
    const scope = narrow(grantOf(scopeOf([{ kind: 'repo', key: R1 }])), {});
    assert.ok(typeof scope === 'object');
    const r = db.read((h) => {
      const st = searchStatement(grantWhere(h, scope), true);
      return (h.prepare(`EXPLAIN QUERY PLAN ${st}`).all('"needle"', ...grantWhere(h, scope).args, 5) as { detail: string }[]).map((x) => x.detail);
    });
    db.close();
    assert.equal(r.ok, true);
    const plan = (r as { value: string[] }).value;
    assert.ok(!plan.some((d) => /TEMP B-TREE/.test(d)), plan.join(' | '));
    assert.match(plan[0]!, /^SCAN m VIRTUAL TABLE/); // event_fts (alias m) is the outer loop
  });

  test('arguments: query required (1..256 characters, something to find); filters narrow; unknown keys invalid', async () => {
    const { s, b, grant } = await world(false);
    const t = toolsOn(s.file, grant);
    for (const a of [{}, { query: '' }, { query: '   ' }, { query: 7 }, { query: 'x', nope: 1 }, { query: 'x', cursor: 'garbage' }]) assert.equal(t.call('search', a).text, 'Invalid arguments', JSON.stringify(a));
    assert.deepEqual(hitsOf(t.call('search', { query: 'needle', agents: ['codex'] }).json).map((h) => h.ref), [`s${b}`]);
    assert.equal(t.call('search', { query: 'needle', agents: ['gemini'] }).text, 'Outside this grant');
  });
});

describe('search: masked values and continuation [T05b reviews]', () => {
  const grant = grantOf(scopeOf([{ kind: 'repo', key: R1 }]));
  const ch = (n: number) => String.fromCodePoint(n);
  test('a masked value does not survive through a longer word containing it (whole tokens, as FTS)', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    s.event(sid, 'login password=admin ok; see administrator docs');
    s.event(sid, 'password=redacted'); // the raw value is masked; only the label [REDACTED] is left, which never counts
    const t = toolsOn(s.file, grant);
    assert.deepEqual(hitsOf(t.call('search', { query: 'admin' }).json), []);
    assert.deepEqual(hitsOf(t.call('search', { query: 'redacted' }).json), []);
    assert.equal(hitsOf(t.call('search', { query: 'administrator' }).json).length, 1);
  });

  test('the query is 1..256 characters', async () => {
    const s = await mcpStore();
    s.session({});
    const t = toolsOn(s.file, grant);
    assert.equal(t.call('search', { query: 'a'.repeat(257) }).text, 'Invalid arguments');
    assert.deepEqual(hitsOf(t.call('search', { query: 'a'.repeat(256) }).json), []);
  });

  test('masked hits are skipped and the page refills from older matches', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    for (let i = 0; i < 5; i++) s.event(sid, `plain needlemask note ${i}`);
    for (let i = 0; i < 150; i++) s.event(sid, 'password=needlemask');
    const r = toolsOn(s.file, grant).call('search', { query: 'needlemask' });
    assert.deepEqual(hitsOf(r.json).map((h) => h.snippet), [4, 3, 2, 1, 0].map((i) => `plain needlemask note ${i}`));
    assert.equal(r.json!.next, undefined);
  });

  test('the examination bound ends a page early with a cursor that advances to the older matches', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    for (let i = 0; i < 3; i++) s.event(sid, `plain needlemask note ${i}`);
    for (let i = 0; i < 2050; i++) s.event(sid, 'password=needlemask');
    const t = toolsOn(s.file, grant);
    const p1 = t.call('search', { query: 'needlemask' });
    assert.deepEqual(hitsOf(p1.json), []);
    assert.equal(typeof p1.json!.next, 'string');
    const p2 = t.call('search', { query: 'needlemask', cursor: p1.json!.next });
    assert.deepEqual(hitsOf(p2.json).map((h) => h.snippet), [2, 1, 0].map((i) => `plain needlemask note ${i}`));
    assert.equal(p2.json!.next, undefined);
  });

  test('a size-truncated page continues from its last hit even when the bound also stopped the scan', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    for (let i = 0; i < 2000; i++) s.event(sid, 'password=needlemask');
    for (let i = 0; i < 10; i++) s.event(sid, `needlemask ${i} ` + ch(1).repeat(400)); // newest; each snippet ~1.2 KB of escapes
    const t = toolsOn(s.file, grant);
    const got: string[] = [];
    let cursor: string | undefined, pages = 0;
    do {
      const r = t.call('search', { query: 'needlemask', ...(cursor ? { cursor } : {}) });
      assert.ok(r.bytes <= CAP, String(r.bytes));
      got.push(...hitsOf(r.json).map((h) => /needlemask (\d+)/.exec(h.snippet)![1]!));
      cursor = r.json!.next as string | undefined;
      pages++;
    } while (cursor && pages < 10);
    assert.ok(pages >= 2);
    assert.deepEqual(got, ['9', '8', '7', '6', '5', '4', '3', '2', '1', '0']);
  });

  test('hidden matches change no page of a cursored result', async () => {
    const pages = async (hidden: boolean) => {
      const s = await mcpStore();
      const other = s.project('Other');
      const a = s.session({});
      for (let i = 0; i < 25; i++) s.event(a, `needle visible ${i}`);
      if (hidden) {
        const moved = s.session({}), p3 = s.session({ profile: 'p3' });
        s.overlay(moved, 'project_id', other.id);
        for (const sid of [moved, p3]) for (let i = 0; i < 40; i++) s.event(sid, `needle hidden ${i}`);
      }
      const t = toolsOn(s.file, grant);
      const out = [];
      let cursor: string | undefined;
      do {
        const r = t.call('search', { query: 'needle', ...(cursor ? { cursor } : {}) });
        out.push(strip(r.json));
        cursor = r.json!.next as string | undefined;
      } while (cursor);
      return out;
    };
    const plain = await pages(false), noisy = await pages(true);
    assert.equal(plain.length, 2);
    assert.deepEqual(noisy, plain);
  });
});
