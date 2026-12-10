// V1C-T05a (XAIBO-PROD-753, run 392; plan V1C-T05 EC-34, record C r4 section 1, security review S5-1/S5-7): every MCP result is at
// most 8192 bytes after sanitize and serialization, with truncated + a strictly advancing cursor; stored text is sanitized whole
// (up to 256 KiB, larger omitted without being loaded) before any cut; sanitize() runs in bounded time on long runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, test } from 'node:test';
import { sanitize } from '../../../src/shared/sanitize.ts';
import { capped, ok, page } from '../../../src/mcp/envelope.ts';
import { closeAll, grantOf, mcpStore, R1, refsOf, scopeOf, toolsOn } from './helpers.ts';

const CAP = 8192;
const OMITTED = '[omitted: too large]';
const grant = grantOf(scopeOf([{ kind: 'repo', key: R1 }]));
const ch = (n: number) => String.fromCodePoint(n);
// credential-shaped inputs are assembled at run time, so no source line looks like a real address or URL credential
const AT = String.fromCodePoint(64);
const MAIL = `a${AT}b.dev`;
after(closeAll);

function drain(call: (cursor?: string) => ReturnType<ReturnType<typeof toolsOn>['call']>) {
  const pages = [];
  let cursor: string | undefined;
  for (let i = 0; i < 200; i++) {
    const r = call(cursor);
    assert.ok(r.bytes <= CAP, `page ${i}: ${r.bytes} bytes`);
    pages.push(r);
    const next = r.json?.next as string | undefined;
    if (!next) return pages;
    assert.notEqual(next, cursor, 'the cursor advances');
    cursor = next;
  }
  throw new Error('no end');
}

// Each run is timed in a child process killed after 5 s: a synchronous regex cannot be interrupted in-process, so a regression
// fails fast instead of hanging the suite.
const SANITIZE = pathToFileURL(path.join(import.meta.dirname, '..', '..', '..', 'src', 'shared', 'sanitize.ts')).href;
describe('sanitize() runs in bounded time [S5-1]', () => {
  for (const [name, unit, n] of [['a run', 'a', 262144], ['a dotted run', 'a.', 131072], ['a colon run', 'a:', 131072],
    ['a key-like run', 'tokenpassword', 20000], ['an @ run', 'a@', 131072], ['an apikey run', 'apikey', 43690], ['a password run', 'password', 32768]] as const) {
    test(name, () => {
      // timed inside the child (startup excluded): a linear pass over 256 KiB stays far below 400 ms; a kill at 5 s catches a hang
      const code = `const { sanitize } = await import(${JSON.stringify(SANITIZE)}); const t = performance.now(); sanitize(${JSON.stringify(unit)}.repeat(${n}) + '=', '/tmp/xaibo-fixture/home'); process.stdout.write(String(performance.now() - t));`;
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { timeout: 5000, encoding: 'utf8' });
      assert.deepEqual([r.status, r.signal, r.stderr], [0, null, ''], `${name}: killed after 5 s or failed`);
      assert.ok(Number(r.stdout) < 400, `${name}: ${Math.round(Number(r.stdout))} ms`);
    });
  }
  test('masking still works on ordinary credentials', () => {
    const out = sanitize(`mail a.b${AT}corp.invalid-tld.dev key sk-ant-` + 'A'.repeat(30) + ` https://u:pw${AT}host.dev password="hunter2"`, '/tmp/xaibo-fixture/home');
    for (const leak of [`a.b${AT}corp`, 'AAAAAAAAAA', `u:pw${AT}`, 'hunter2']) assert.ok(!out.includes(leak), leak);
    // the bounded key-name runs still cover long names, and a secret inside a non-secret value is still found
    for (const s of [`password_${'x'.repeat(70)}=hunter2hunter2`, 'x=password=hunter2', 'x="y password=hunter2"', 'APIKEY=hunter2']) {
      assert.ok(!sanitize(s, '/tmp/xaibo-fixture/home').includes('hunter2'), s);
    }
    assert.equal(sanitize('input_tokens=5 a=b', '/tmp/xaibo-fixture/home'), 'input_tokens=5 a=b');
  });
});

describe('messages: text handling and caps', () => {
  test('a 200 MB stored item is omitted without being loaded; the page stays within the cap', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    s.event(sid, null, { sqlContent: 'hex(zeroblob(100000000))' }); // 200 MB of text, made inside SQLite
    s.event(sid, 'after');
    const t = toolsOn(s.file, grant);
    const r = t.call('session', { ref: `s${sid}`, view: 'messages' });
    assert.ok(r.bytes <= CAP);
    assert.deepEqual((r.json!.items as { text: string }[]).map((i) => i.text), [OMITTED, 'after']);
  });

  test('20 maximal multibyte items: truncated pages, every page <= 8192, all items reached once', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    for (let i = 0; i < 20; i++) s.event(sid, `${i} ` + (ch(0x1f600) + ch(0xe9)).repeat(40000)); // ~ 240 KiB each
    const t = toolsOn(s.file, grant);
    const pages = drain((cursor) => t.call('session', { ref: `s${sid}`, view: 'messages', ...(cursor ? { cursor } : {}) }));
    const texts = pages.flatMap((p) => (p.json!.items as { text: string }[]).map((i) => i.text));
    assert.equal(texts.length, 20);
    assert.ok(pages.some((p) => p.json!.truncated === true));
    for (const [i, x] of texts.entries()) { assert.ok(x.startsWith(`${i} `)); assert.ok([...x].length <= 500); assert.ok(x.endsWith(ch(0x2026))); }
  });

  test('sanitize runs before the cut: a secret straddling the 500-character cut never leaks; masks that lengthen text stay cut', async () => {
    const s = await mcpStore();
    const sid = s.session({});
    s.event(sid, 'x'.repeat(490) + ' sk-ant-' + 'S'.repeat(40) + ' tail');
    s.event(sid, `${MAIL} `.repeat(200));
    const t = toolsOn(s.file, grant);
    const [a, b] = (t.call('session', { ref: `s${sid}`, view: 'messages' }).json!.items as { text: string }[]).map((i) => i.text);
    assert.ok(!a!.includes('sk-ant') && !/S{5}/.test(a!), a);
    assert.ok([...b!].length <= 500 && !b!.includes(MAIL));
  });
});

describe('sessions and summary: caps on escape-heavy fields [S5-7]', () => {
  test('items whose JSON escapes blow up still pack within the cap; a first item that cannot fit is returned minimal and passed', async () => {
    const s = await mcpStore();
    for (let i = 0; i < 25; i++) s.session({ title: ch(1).repeat(600), cwd: `/tmp/xaibo-fixture/${ch(2).repeat(400)}${i}`, model: ch(3).repeat(400), native: `n${i}${ch(4).repeat(300)}` });
    const t = toolsOn(s.file, grant);
    const pages = drain((cursor) => t.call('sessions', cursor ? { cursor } : {}));
    const refs = pages.flatMap((p) => refsOf(p.json));
    assert.equal(refs.length, 25);
    assert.equal(new Set(refs).size, 25);
    for (const r of refs) {
      const sum = t.call('session', { ref: r });
      assert.ok(sum.bytes <= CAP, `summary ${r}: ${sum.bytes}`);
      assert.equal(sum.json!.ref, r);
      // shape kept: the flag and the omitted paths are reported, project stays an object
      assert.equal(typeof sum.json!.truncated, 'boolean');
      if (sum.json!.truncated) assert.ok(Array.isArray(sum.json!.omitted) && (sum.json!.omitted as string[]).length > 0);
      assert.equal(typeof sum.json!.project, 'object');
    }
  });

  test('error results are within the cap too', async () => {
    const s = await mcpStore();
    const t = toolsOn(s.file, grant);
    for (const a of [{ ref: 's1' }, { ref: 'x'.repeat(5000) }, { nope: 'y'.repeat(5000) }]) assert.ok(t.call('session', a).bytes <= CAP);
  });
});

describe('page(): the candidate is measured as the final result [R-ab2-1, EC-34]', () => {
  test('a full page whose truncated:true candidate is exactly 8192 bytes is never replaced by "result too large" (truncated:false is one byte longer)', () => {
    // 21 rows: all 20 taken items fit, one more exists, so the final result is truncated:false with a next cursor
    const rows = Array.from({ length: 21 }, (_, i) => i);
    const next = (r: number) => `c${r}`;
    const lens = rows.map(() => 300);
    const items = (n: number) => rows.slice(0, n).map((r) => ({ t: 'x'.repeat(lens[r]!) }));
    const candidate = () => Buffer.byteLength(JSON.stringify(ok({ items: items(20), truncated: true, next: next(19) })));
    lens[19]! += CAP - candidate(); // one ASCII character is one byte
    assert.equal(candidate(), CAP, 'the 20-item candidate measured with truncated:true is exactly at the cap');
    assert.equal(Buffer.byteLength(JSON.stringify(ok({ items: items(20), truncated: false, next: next(19) }))), CAP + 1, 'the same page with truncated:false is one byte over');
    const r = capped(page({}, rows, { item: (x) => ({ t: 'x'.repeat(lens[x]!) }), minimal: () => ({ t: '' }), next }));
    assert.equal(r.isError, undefined, r.content[0]!.text.slice(0, 80));
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= CAP);
    const j = JSON.parse(r.content[0]!.text) as { items: unknown[]; next?: string; truncated: boolean };
    assert.deepEqual([j.items.length, j.truncated, j.next], [19, true, 'c18'], 'the page still carries its items and a cursor');
  });
});
