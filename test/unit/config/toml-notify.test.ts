// XAIBO-PROD-736 (V1B-T06a; EC-29, setup record "TOML transactions"; design .handoff/v1b-t06-design.md r1 §6): the Codex root notify text edit.
// Layout: absent, one supported root array-of-strings assignment (single- or multi-line, quoted key allowed), or unsupported. The edit inserts
// a marker block before the first real table header (absent) or keeps the original assignment span under its own prefix and inserts the block
// after it (supported); never re-serialises; the parsed result differs only at notify and the text inverse gives the original bytes. The
// structural revert keeps unrelated edits and refuses an edited block or a changed original. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse as parseRaw } from 'smol-toml';
import { ConfigError } from '../../../src/service/config/transaction.ts';
import { codexNotifyEdit, codexNotifyLayout, codexNotifyRevert, NOTIFY_BEGIN, NOTIFY_END, NOTIFY_KEPT } from '../../../src/service/config/toml-notify.ts';
import { codexOtelEdit, codexOtelRevert, OTEL_BEGIN } from '../../../src/service/config/toml-otel.ts';

const parse = (t: string) => structuredClone(parseRaw(t)) as Record<string, unknown>;
const ARGV = ['/tmp/xaibo-data/integrations/bin/xaibo-notify', 'p-notify-1'];
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ConfigError ? e.code : 'other'; } return 'none'; };
const roundTrip = (src: string, argv = ARGV) => {
  const e = codexNotifyEdit(src, argv);
  assert.deepEqual(parse(e.after), { ...parse(src), notify: argv }, 'only notify changes');
  assert.equal(codexNotifyRevert(e.after, e), src, 'the text inverse is the original bytes');
  return e;
};

test('layout: absent, supported root assignments, and every unsupported form', () => {
  assert.equal(codexNotifyLayout(''), 'absent');
  assert.equal(codexNotifyLayout('model = "o3"\n# notify = ["x"]\n[tui]\nnotify = ["y"]\n'), 'absent', 'a comment or a table key is not the root notify');
  assert.equal(codexNotifyLayout('notify = ["/usr/local/bin/notifier", "--flag"]\n'), 'supported');
  assert.equal(codexNotifyLayout('"notify" = ["a"]\nmodel = "o3"\n'), 'supported');
  assert.equal(codexNotifyLayout('model = "o3"\nnotify = [\n  "a", # first\n  "b",\n]\n[tui]\n'), 'supported');
  for (const t of ['notify = "a"\n', 'notify = []\n', 'notify = ["a", 1]\n', 'notify.cmd = "a"\n', 'notify = { cmd = "a" }\n', '[notify]\ncmd = "a"\n'])
    assert.equal(codexNotifyLayout(t), 'unsupported', JSON.stringify(t));
  assert.equal(code(() => codexNotifyLayout('\u{feff}notify = ["a"]\n')), 'bom');
  assert.equal(code(() => codexNotifyLayout('notify = [\n')), 'invalid-toml');
});

test('absent: the block goes before the first real table header, never inside a multiline string; empty, tableless and CRLF files', () => {
  const e = roundTrip('model = "o3"\n\n[tui]\nx = 1\n');
  assert.ok(e.after.indexOf(NOTIFY_BEGIN) < e.after.indexOf('[tui]'));
  assert.deepEqual(e.owned, [{ pointer: '/notify', value: ARGV }]);
  const tricky = roundTrip('banner = """\n[not a table]\n"""\n[tui]\nx = 1\n');
  assert.ok(tricky.after.indexOf(NOTIFY_BEGIN) > tricky.after.indexOf('[not a table]') && tricky.after.indexOf(NOTIFY_BEGIN) < tricky.after.lastIndexOf('[tui]'));
  roundTrip('');
  roundTrip('model = "o3"');
  const crlf = roundTrip('model = "o3"\r\n[tui]\r\nx = 1\r\n');
  assert.ok(crlf.block.endsWith(NOTIFY_END + '\r\n'));
});

test('supported: the original span is kept under its own prefix, the block follows it, the original argv is the owned old value', () => {
  const src = 'model = "o3"\nnotify = [\n  "/usr/local/bin/notifier",\n  "--flag", # mine\n]\n\n[tui]\nx = 1\n';
  const e = roundTrip(src);
  assert.deepEqual(e.owned, [{ pointer: '/notify', value: ARGV, old: ['/usr/local/bin/notifier', '--flag'] }]);
  assert.deepEqual(e.kept, ['notify = [\n', '  "/usr/local/bin/notifier",\n', '  "--flag", # mine\n', ']\n']);
  assert.ok(e.after.includes(NOTIFY_KEPT + '  "--flag", # mine\n'));
  assert.ok(e.after.indexOf(NOTIFY_BEGIN) > e.after.indexOf(NOTIFY_KEPT + ']'));
  roundTrip('"notify" = ["a b", "$(x)"]\n');
});

test('wrapper argv is quoted safely; control characters refuse', () => {
  roundTrip('model = "o3"\n', ['/tmp/da"ta\\dir/integrations/bin/xaibo-notify', 'p-1']);
  assert.equal(code(() => codexNotifyEdit('', ['/tmp/x\nnotify', 'p'])), 'ops');
  assert.equal(code(() => codexNotifyEdit('', [])), 'ops');
  assert.equal(code(() => codexNotifyEdit('notify = 1\n', ARGV)), 'layout');
});

test('structural revert: unrelated edits survive; an edited block or a changed original is a conflict (null)', () => {
  const src = 'model = "o3"\nnotify = ["/usr/local/bin/notifier"]\n[tui]\nx = 1\n';
  const e = codexNotifyEdit(src, ARGV);
  const edited = e.after.replace('x = 1', 'x = 2\ny = 3');
  assert.equal(codexNotifyRevert(edited, e), src.replace('x = 1', 'x = 2\ny = 3'), 'the owner edit stays');
  assert.equal(codexNotifyRevert(e.after.replace('p-notify-1', 'p-other'), e), null, 'edited block');
  assert.equal(codexNotifyRevert(e.after.replace(NOTIFY_KEPT + 'notify = ["/usr/local/bin/notifier"]', NOTIFY_KEPT + 'notify = ["/usr/local/bin/other"]'), e), null, 'changed original');
  assert.equal(codexNotifyRevert(e.after + e.block, e), null, 'a duplicated block');
});

test('diff review H1: with an otel block first, the notify block never splits it; both reverts work in either order', () => {
  for (const src of ['', 'model = "o3"\n', 'model = "o3"\n[tui]\nx = 1\n']) {
    const otel = codexOtelEdit(src, { port: 39318, token: 'tok-AAAA' });
    const n = codexNotifyEdit(otel.after, ARGV);
    assert.ok(n.after.includes(otel.block), 'the otel block stays contiguous');
    assert.ok(n.after.indexOf(NOTIFY_BEGIN) < n.after.indexOf(OTEL_BEGIN) || n.after.indexOf(NOTIFY_BEGIN) > n.after.indexOf(otel.block) + otel.block.length);
    const otelFirst = codexOtelRevert(n.after, otel);
    assert.ok(otelFirst !== null, JSON.stringify(src));
    assert.equal(codexNotifyRevert(otelFirst!, n), src, 'otel out, then notify out');
    const notifyFirst = codexNotifyRevert(n.after, n);
    assert.equal(notifyFirst, otel.after);
    assert.equal(codexOtelRevert(notifyFirst!, otel), src, 'notify out, then otel out');
  }
});

test('diff review L6: a notify line inside an earlier multiline string never makes the layout look supported when the edit would refuse', () => {
  const t = 'banner = """\nnotify = ["fake"]\n"""\nnotify = ["fake"]\n';
  assert.equal(codexNotifyLayout(t), code(() => codexNotifyEdit(t, ARGV)) === 'none' ? 'supported' : 'unsupported');
});
