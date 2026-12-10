// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 sections 1, 11 X2): the Codex [mcp_servers.xaibo] text edit for the codex-mcp route.
// Appended with no separator; a non-empty file without a final newline, or one already holding mcp_servers.xaibo, is refused; the
// command path passes one allowlist; every install/removal order with the otel and notify blocks gives the original bytes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'smol-toml';
import { codexMcpEdit, codexMcpLayout, codexMcpRevert, mcpCommandOk, REG_PLACEHOLDER } from '../../../src/service/config/toml-mcp.ts';
import { codexOtelEdit, codexOtelRevert } from '../../../src/service/config/toml-otel.ts';
import { codexNotifyEdit, codexNotifyRevert } from '../../../src/service/config/toml-notify.ts';
import { ConfigError } from '../../../src/service/config/transaction.ts';

const CMD = '/tmp/xaibo fixture/$data/integrations/bin/xaibo-mcp';
const REG = '00000000-0000-4000-8000-00000000a901';
const code = (f: () => unknown) => { try { f(); } catch (e) { return e instanceof ConfigError ? e.code : 'other'; } return null; };
const parsed = (t: string) => JSON.parse(JSON.stringify(parse(t))) as Record<string, unknown>;

test('absent: the block is appended with no separator and parses to exactly command + args', () => {
  for (const src of [null, '', 'model = "o3"\n', 'model = "o3"\n\n[mcp_servers.docs]\ncommand = "run"\n']) {
    const e = codexMcpEdit(src, { command: CMD, registration: REG });
    assert.equal(e.prefix, '');
    assert.equal(e.after, (src ?? '') + e.block);
    assert.ok(e.block.startsWith('# >>> xaibo mcp (managed by Xaibo; remove it from Xaibo) >>>\n') && e.block.endsWith('# <<< xaibo mcp <<<\n'));
    const d = parsed(e.after);
    assert.deepEqual((d['mcp_servers'] as Record<string, unknown>)['xaibo'], { command: CMD, args: ['--registration', REG] });
    if (src?.includes('docs')) assert.deepEqual((d['mcp_servers'] as Record<string, unknown>)['docs'], { command: 'run' }, 'other servers untouched');
    assert.deepEqual(e.owned, [{ pointer: '/mcp_servers/xaibo', value: { command: CMD, args: ['--registration', REG] } }]);
    assert.equal(codexMcpRevert(e.after, e), src ?? '');
    assert.ok(!/env|credential|token/i.test(e.block), 'no env, no credential');
  }
});

test('CRLF files get a CRLF block', () => {
  const src = 'a = 1\r\n[t]\r\nb = 2\r\n';
  const e = codexMcpEdit(src, { command: CMD, registration: REG });
  assert.ok(e.block.includes('\r\n') && !/[^\r]\n/.test(e.block));
  assert.equal(codexMcpRevert(e.after, e), src);
});

test('layout: existing mcp_servers.xaibo is a conflict, a missing final newline and inline mcp_servers are refused', () => {
  assert.equal(codexMcpLayout('[mcp_servers.xaibo]\ncommand = "other"\n'), 'conflict');
  assert.equal(code(() => codexMcpEdit('[mcp_servers.xaibo]\ncommand = "other"\n', { command: CMD, registration: REG })), 'existing');
  assert.equal(codexMcpLayout('model = "o3"'), 'unsupported');
  assert.equal(code(() => codexMcpEdit('model = "o3"', { command: CMD, registration: REG })), 'layout');
  assert.equal(code(() => codexMcpEdit('mcp_servers = { docs = { command = "run" } }\n', { command: CMD, registration: REG })), 'layout');
  assert.equal(codexMcpLayout('model = "o3"\n'), 'absent');
  assert.equal(codexMcpLayout(''), 'absent');
});

test('X1/X2: the registration is a UUID (or the preview placeholder) and the command passes the allowlist', () => {
  assert.equal(code(() => codexMcpEdit('', { command: CMD, registration: 'not-a-uuid' })), 'ops');
  assert.equal(code(() => codexMcpEdit('', { command: CMD, registration: REG + '"' })), 'ops');
  assert.equal(code(() => codexMcpEdit('', { command: CMD, registration: REG_PLACEHOLDER })), null);
  for (const ok of [CMD, '/a/b c/$x/xaibo-mcp', '/x/integrations/bin/xaibo-mcp']) assert.ok(mcpCommandOk(ok), ok);
  for (const bad of ['relative/xaibo-mcp', '/a"b/x', '/a\\b/x', "/a'b/x", '/a#b/x', '/a[b/x', '/a]b/x', '/a\nb/x', '/a' + String.fromCodePoint(0x85) + 'b/x', '/a' + String.fromCodePoint(0x2028) + 'b/x', '/a' + String.fromCodePoint(0x202e) + 'b/x', '/a' + String.fromCodePoint(0xe9) + 'b/x', '/' + 'a'.repeat(1024)]) {
    assert.ok(!mcpCommandOk(bad), JSON.stringify(bad));
    assert.equal(code(() => codexMcpEdit('', { command: bad, registration: REG })), 'ops', JSON.stringify(bad));
  }
});

test('revert: a changed block or an owner edit inside our table is a conflict (null); an owner table after it stays', () => {
  const e = codexMcpEdit('a = 1\n', { command: CMD, registration: REG });
  assert.equal(codexMcpRevert(e.after.replace('--registration', '--other'), e), null);
  assert.equal(codexMcpRevert(e.after + 'extra = 1\n', e), null, 'a key appended into [mcp_servers.xaibo]');
  assert.equal(codexMcpRevert(e.after + e.block, e), null, 'duplicated block');
  assert.equal(codexMcpRevert('a = 1\n', e), null, 'block gone');
  assert.equal(codexMcpRevert(e.after + '[x]\ny = 2\n', e), 'a = 1\n[x]\ny = 2\n', 'an owner table after the block stays');
});

// R5: every install and removal order of the mcp, otel and notify blocks gives the original bytes back
type Step = { name: string; edit: (t: string | null) => { after: string; rev: (cur: string) => string | null } };
const STEPS: Step[] = [
  { name: 'mcp', edit: (t) => { const e = codexMcpEdit(t, { command: CMD, registration: REG }); return { after: e.after, rev: (c) => codexMcpRevert(c, e) }; } },
  { name: 'otel', edit: (t) => { const e = codexOtelEdit(t, { port: 39318, token: 'tok_en' }); return { after: e.after, rev: (c) => codexOtelRevert(c, e) }; } },
  { name: 'notify', edit: (t) => { const e = codexNotifyEdit(t, ['/x/integrations/bin/xaibo-notify', '00000000-0000-4000-8000-00000000a902']); return { after: e.after, rev: (c) => codexNotifyRevert(c, e) }; } },
];
const perms = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));
test('R5: 36 install x removal orders over absent, empty, LF, CRLF and table files are byte-identical', () => {
  let n = 0;
  for (const src of [null, '', 'model = "o3"\n', 'a = 1\r\n[tui]\r\nb = 2\r\n', 'model = "o3"\n\n[mcp_servers.docs]\ncommand = "run"\n\n[tui]\nx = 1\n']) {
    for (const ins of perms(STEPS)) {
      let text: string | null = src;
      const revs = new Map<string, (c: string) => string | null>();
      for (const s of ins) { const r = s.edit(text); revs.set(s.name, r.rev); text = r.after; }
      for (const rm of perms(STEPS)) {
        let cur = text!;
        for (const s of rm) { const out = revs.get(s.name)!(cur); assert.notEqual(out, null, `${JSON.stringify(src)} ins ${ins.map((x) => x.name)} rm ${rm.map((x) => x.name)} at ${s.name}`); cur = out!; }
        assert.equal(cur, src ?? '', `${JSON.stringify(src)} ins ${ins.map((x) => x.name)} rm ${rm.map((x) => x.name)}`);
        n++;
      }
    }
  }
  assert.equal(n, 5 * 36);
});
