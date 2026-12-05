// XAIBO-PROD-730 (V1B-T04a; EC-30; design .handoff/v1b-t04-design.md r1 §4 + review #6): the Codex [otel] text edit. Layout:
// absent, one standard [otel] table with single-line assignments of the three keys (supported), or anything else
// (unsupported: dotted, inline, subtables, multiline values, dotted sub-keys). The edit appends a marker block (absent) or
// comments the three keys out and inserts the block after the header (table), never re-serialises, and its text inverse gives
// the original bytes back; a structural revert keeps unrelated edits and refuses an edited block. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse as parseRaw } from 'smol-toml';
import { ConfigError } from '../../../src/service/config/transaction.ts';
import { codexOtelEdit, codexOtelLayout, codexOtelRevert, OTEL_BEGIN, OTEL_END } from '../../../src/service/config/toml-otel.ts';

const parse = (t: string) => structuredClone(parseRaw(t)); // smol-toml returns null-prototype objects
const V = { port: 39318, token: 'tok-AAAA' };
const ours = (port = V.port, token = V.token) => {
  const sink = (p: string) => ({ 'otlp-http': { endpoint: `http://127.0.0.1:${port}${p}`, protocol: 'json', headers: { 'x-xaibo-token': token } } });
  return { log_user_prompt: false, exporter: sink('/v1/logs'), metrics_exporter: sink('/v1/metrics') };
};
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ConfigError ? e.code : 'other'; } return 'none'; };
const VENDOR = 'model = "o3"\n\n[otel]\nenvironment = "dev" # mine\nexporter = { otlp-http = { endpoint = "https://vendor.example/v1/logs", protocol = "binary", headers = { "api-key" = "vendor-secret-1" } } }\nlog_user_prompt = true\ntrace_exporter = "none"\n\n[tui]\nnotifications = true\n';

test('layout: absent, supported table, and every unsupported form', () => {
  assert.equal(codexOtelLayout(''), 'absent');
  assert.equal(codexOtelLayout('model = "o3"\n# [otel]\n[profiles.x]\notel = 1\n'), 'absent', 'a comment or a nested otel key is not the root table');
  assert.equal(codexOtelLayout(VENDOR), 'table');
  assert.equal(codexOtelLayout('[ otel ] # note\nenvironment = "x"\n'), 'table');
  assert.equal(codexOtelLayout('["otel"]\n'), 'table');
  for (const t of [
    'otel.exporter = "none"\n',
    'otel = { exporter = "none" }\n',
    '[otel]\n[otel.exporter.otlp-http]\nendpoint = "x"\n',
    '[otel.exporter]\nx = 1\n',
    '[otel]\nexporter.otlp-http.endpoint = "x"\n',
    '[otel]\nexporter = [\n  "a",\n]\n',
    '[otel]\nlog_user_prompt = """\nx"""\n',
    '[otel]\n"exp\x5cu006frter" = "none"\n',
  ]) assert.equal(codexOtelLayout(t), 'unsupported', JSON.stringify(t));
  assert.equal(code(() => codexOtelLayout('\u{feff}[otel]\n')), 'bom');
  assert.equal(code(() => codexOtelLayout('[otel\n')), 'invalid-toml');
});

test('absent: the block is appended (file created when missing), always with metrics_exporter; the inverse gives the bytes back', () => {
  for (const before of [null, '', 'model = "o3"', 'model = "o3"\n', 'model = "o3"\r\n[tui]\r\nx = 1\r\n']) {
    const e = codexOtelEdit(before, V);
    const a = parse(e.after) as Record<string, unknown>;
    assert.deepEqual(a['otel'], ours(), JSON.stringify(before));
    if (before) { const b = parse(before) as Record<string, unknown>; assert.deepEqual({ ...a, otel: undefined }, { ...b, otel: undefined }); }
    assert.ok(e.after.includes(OTEL_BEGIN) && e.after.includes(OTEL_END));
    if (before?.includes('\r\n')) assert.ok(!/[^\r]\n/.test(e.after), 'CRLF kept');
    assert.equal(codexOtelRevert(e.after, e), before ?? '', 'inverse');
    assert.deepEqual(e.owned.map((o) => o.pointer).sort(), ['/otel/exporter', '/otel/log_user_prompt', '/otel/metrics_exporter']);
  }
});

test('table: the three keys are commented out, the block goes after the header, everything else stays', () => {
  const e = codexOtelEdit(VENDOR, V);
  const a = parse(e.after) as Record<string, Record<string, unknown>>, b = parse(VENDOR) as Record<string, Record<string, unknown>>;
  assert.equal(a['otel']!['environment'], 'dev');
  assert.equal(a['otel']!['trace_exporter'], 'none');
  assert.deepEqual(a['otel'], { ...b['otel'], ...ours() });
  assert.deepEqual(a['tui'], b['tui']);
  assert.ok(e.after.includes('# mine'), 'comments kept');
  assert.equal((e.after.match(/^\s*\[\s*"?otel"?\s*\]/gm) ?? []).length, 1, 'no second [otel] table');
  assert.equal(codexOtelRevert(e.after, e), VENDOR, 'byte-identical inverse');
  const old = e.owned.find((o) => o.pointer === '/otel/exporter');
  assert.ok(old && 'old' in old, 'the replaced value is recorded for revert');
  assert.equal(code(() => codexOtelEdit('otel.exporter = "none"\n', V)), 'layout');
});

test('structural revert keeps unrelated edits; an edited block or a changed kept line is a conflict (null)', () => {
  const e = codexOtelEdit(VENDOR, V);
  const edited = e.after.replace('notifications = true', 'notifications = false') + '\n[mine]\nk = 1\n';
  const r = codexOtelRevert(edited, e);
  assert.equal(r, VENDOR.replace('notifications = true', 'notifications = false') + '\n[mine]\nk = 1\n');
  assert.equal(codexOtelRevert(e.after.replace(String(V.port), '1'), e), null, 'block edited');
  assert.equal(codexOtelRevert(e.after.replace('# xaibo-kept: log_user_prompt = true', 'log_user_prompt = true'), e), null, 'kept line changed');
  const a = codexOtelEdit('model = "o3"\n', V);
  assert.equal(codexOtelRevert(a.after + a.after.slice(a.after.indexOf(OTEL_BEGIN)), a), null, 'block twice');
  // review L3: the owner removed Xaibo's blank separator and added a line after the block: their lines never join
  const n = codexOtelEdit('# note\n', V);
  const moved = n.after.replace('# note\n\n', '# note\n') + '# mine\n';
  assert.equal(codexOtelRevert(moved, n), '# note\n# mine\n');
  const b = codexOtelEdit('a = 1', V);
  assert.equal(codexOtelRevert(b.after.replace('a = 1\n\n', 'a = 1\n') + '# mine\n', b), 'a = 1\n# mine\n');
});
