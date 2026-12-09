// V1C-J-C1 (record L r2.1, D-C-13; XAIBO-PROD-767): the agy-mcp structural JSON route in the FR-32 engine: a 0-byte file plans as {}
// for this route only, an existing /mcpServers/xaibo is refused, the manifest entry is validated, the grant is revoked first, and the
// structural inverse puts absent / 0-byte / {} pre-states back. Synthetic temp dirs only; nothing outside them is read or written.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, ConfigError, plan, readManifest, revert, type Bounds, type ManifestEntry, type Op } from '../../../src/service/config/transaction.ts';
import { createGrant } from '../../../src/service/mcp-grants.ts';
import { readGrants } from '../../../src/mcp/grants.ts';
import { mcpCommand } from '../../../src/service/integrations/mcp.ts';

function sandbox() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'xagymcp-')));
  const root = join(base, 'home', '.gemini', 'config');
  const dataDir = join(base, 'data');
  mkdirSync(root, { recursive: true });
  mkdirSync(dataDir);
  const bounds: Bounds = { root, denied: [join(base, 'denied')] };
  return { root, dataDir, bounds, target: join(root, 'mcp_config.json') };
}
type Box = ReturnType<typeof sandbox>;
const code = (fn: () => unknown) => {
  try { fn(); } catch (e) { assert.ok(e instanceof ConfigError, String(e)); return e.code; }
  return assert.fail('expected a ConfigError');
};
const ops = (b: Box, id: string): Op[] => [{ op: 'set', pointer: '/mcpServers/xaibo', value: { command: mcpCommand(b.dataDir), args: ['--registration', id] } }];
const grant = (b: Box) => createGrant(b.dataDir, { client: { agent: 'agy', profile: 'p1' } }).id;
const install = (b: Box) => { const id = grant(b); return { id, entry: apply(plan(b.target, 'agy-mcp', ops(b, id), b.bounds), { dataDir: b.dataDir, bounds: b.bounds, registration: id }) }; };
const granted = (b: Box, id: string) => (readGrants(b.dataDir) ?? []).some((g) => g.id === id);

test('agy-mcp round trips are byte-identical for absent, 0-byte, {} and populated files; the grant is revoked', () => {
  const pre: Array<string | null> = [null, '', '{}\n', '{\r\n    "theme": "dark",\r\n    "mcpServers": {\r\n        "other": {\r\n            "command": "/bin/true"\r\n        }\r\n    }\r\n}\r\n'];
  for (const p of pre) {
    const b = sandbox();
    if (p !== null) writeFileSync(b.target, p);
    const { id, entry } = install(b);
    const doc = JSON.parse(readFileSync(b.target, 'utf8'));
    assert.deepEqual(doc.mcpServers.xaibo, { command: mcpCommand(b.dataDir), args: ['--registration', id] });
    assert.deepEqual(revert(entry, { dataDir: b.dataDir, bounds: b.bounds }).conflicts, []);
    if (p === null) assert.equal(existsSync(b.target), false);
    else assert.equal(readFileSync(b.target, 'utf8'), p, JSON.stringify(p));
    assert.deepEqual(readManifest(b.dataDir), []);
    assert.equal(granted(b, id), false);
  }
});

test('agy-mcp: a formatting-only rewrite unlinks a created file and restores a 0-byte file; unrelated additions stay', () => {
  const rewrite = (b: Box, extra: Record<string, unknown> = {}) => {
    const doc = JSON.parse(readFileSync(b.target, 'utf8'));
    writeFileSync(b.target, JSON.stringify({ ...doc, ...extra }, null, 8));
  };
  let b = sandbox();
  let r = install(b);
  rewrite(b);
  revert(r.entry, { dataDir: b.dataDir, bounds: b.bounds });
  assert.equal(existsSync(b.target), false);
  b = sandbox();
  writeFileSync(b.target, '');
  r = install(b);
  rewrite(b);
  revert(r.entry, { dataDir: b.dataDir, bounds: b.bounds });
  assert.equal(readFileSync(b.target).length, 0);
  for (const p of [null, '']) {
    b = sandbox();
    if (p !== null) writeFileSync(b.target, p);
    r = install(b);
    rewrite(b, { y: 2 });
    revert(r.entry, { dataDir: b.dataDir, bounds: b.bounds });
    assert.deepEqual(JSON.parse(readFileSync(b.target, 'utf8')), { y: 2 });
  }
});

test('agy-mcp: an existing xaibo entry is refused; whitespace stays invalid-json; 0 bytes stays invalid-json on other routes', () => {
  let b = sandbox();
  writeFileSync(b.target, JSON.stringify({ mcpServers: { xaibo: { command: '/bin/true' } } }));
  assert.equal(code(() => plan(b.target, 'agy-mcp', ops(b, '00000000-0000-4000-8000-000000000001'), b.bounds)), 'existing');
  b = sandbox();
  writeFileSync(b.target, ' \n');
  assert.equal(code(() => plan(b.target, 'agy-mcp', ops(b, '00000000-0000-4000-8000-000000000001'), b.bounds)), 'invalid-json');
  b = sandbox();
  const hooks = join(b.root, 'hooks.json');
  writeFileSync(hooks, '');
  assert.equal(code(() => plan(hooks, 'agy-hooks', [{ op: 'set', pointer: '/xaibo', value: { Stop: [] } }], b.bounds)), 'invalid-json');
});

test('agy-mcp: a changed owned value is a conflict on removal, nothing of it deleted, the grant revoked first', () => {
  const b = sandbox();
  writeFileSync(b.target, '');
  const { id, entry } = install(b);
  const doc = JSON.parse(readFileSync(b.target, 'utf8'));
  doc.mcpServers.xaibo.args = ['--registration', '00000000-0000-4000-8000-0000000000ff'];
  writeFileSync(b.target, JSON.stringify(doc));
  const r = revert(entry, { dataDir: b.dataDir, bounds: b.bounds });
  assert.deepEqual(r.conflicts, [{ pointer: '/mcpServers/xaibo' }]);
  assert.deepEqual(JSON.parse(readFileSync(b.target, 'utf8')).mcpServers.xaibo.args[1], '00000000-0000-4000-8000-0000000000ff');
  assert.equal(granted(b, id), false);
});

test('agy-mcp: a revocation that does not persist writes nothing and keeps the entry', { skip: process.getuid?.() === 0 }, () => {
  const b = sandbox();
  const { entry } = install(b);
  const after = readFileSync(b.target);
  const grants = join(b.dataDir, 'mcp-grants.json');
  chmodSync(grants, 0o000);
  try {
    assert.equal(code(() => revert(entry, { dataDir: b.dataDir, bounds: b.bounds })), 'grant');
  } finally { chmodSync(grants, 0o600); }
  assert.deepEqual(readFileSync(b.target), after);
  assert.equal(readManifest(b.dataDir).length, 1);
});

test('agy-mcp: malformed manifest entries are refused before anything is reverted', () => {
  const b = sandbox();
  const { entry } = install(b);
  const after = readFileSync(b.target);
  const bad: Array<(e: ManifestEntry) => ManifestEntry> = [
    (e) => ({ ...e, owned: [...e.owned, { pointer: '/x', value: 1 }] }),
    (e) => ({ ...e, owned: [{ ...e.owned[0]!, old: { command: '/bin/true' } }] }),
    (e) => ({ ...e, owned: [{ ...e.owned[0]!, pointer: '/mcpServers/other' }] }),
    (e) => ({ ...e, owned: [{ ...e.owned[0]!, value: { command: mcpCommand(b.dataDir), args: ['--registration', '00000000-0000-4000-8000-0000000000ff'] } }] }),
    (e) => ({ ...e, owned: [{ ...e.owned[0]!, value: { command: mcpCommand(b.dataDir), args: ['--registration', e.registration], env: {} } }] }),
    (e) => ({ ...e, owned: [{ ...e.owned[0]!, value: { command: 'relative/xaibo-mcp', args: ['--registration', e.registration] } }] }),
    (e) => ({ ...e, created: ['/other'] }),
    (e) => ({ ...e, created: ['/mcpServers', '/mcpServers/xaibo'] }),
    (e) => ({ ...e, text: { block: '', prefix: '', kept: [] } }),
    (e) => { const { registration: _r, ...rest } = e; return rest as ManifestEntry; },
  ];
  for (const f of bad) assert.equal(code(() => revert(f(entry), { dataDir: b.dataDir, bounds: b.bounds })), 'manifest');
  assert.deepEqual(readFileSync(b.target), after);
  assert.equal(readManifest(b.dataDir).length, 1);
});

test('agy-mcp plan pins the ops, the value and the target shape; mcpServers must be an object', () => {
  const b = sandbox();
  const id = '00000000-0000-4000-8000-000000000001';
  const good = ops(b, id)[0]!;
  const bad: Op[][] = [
    [good, good],
    [{ ...good, pointer: '/mcpServers/other' }],
    [{ ...good, op: 'append' }],
    [{ ...good, value: { command: mcpCommand(b.dataDir), args: ['--registration', id], env: {} } }],
    [{ ...good, value: { command: 'relative/xaibo-mcp', args: ['--registration', id] } }],
    [{ ...good, value: { command: mcpCommand(b.dataDir), args: ['--registration', 'nope'] } }],
  ];
  for (const o of bad) assert.equal(code(() => plan(b.target, 'agy-mcp', o, b.bounds)), 'ops');
  assert.equal(code(() => plan(join(b.root, 'other.json'), 'agy-mcp', ops(b, id), b.bounds)), 'outside-root');
  const p = plan(b.target, 'agy-mcp', ops(b, id), b.bounds);
  assert.deepEqual([p.created, p.owned.map((o) => 'old' in o)], [['/mcpServers'], [false]]);
  writeFileSync(b.target, JSON.stringify({ mcpServers: [] }));
  assert.equal(code(() => plan(b.target, 'agy-mcp', ops(b, id), b.bounds)), 'pointer');
});

test('agy-mcp: links, a FIFO, a linked config folder and an oversized file are refused with nothing written', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  let b = sandbox();
  writeFileSync(join(b.root, 'real.json'), '{}');
  symlinkSync(join(b.root, 'real.json'), b.target);
  assert.equal(code(() => plan(b.target, 'agy-mcp', ops(b, id), b.bounds)), 'symlink');
  b = sandbox();
  assert.equal(spawnSync('/usr/bin/mkfifo', [b.target]).status, 0);
  assert.equal(code(() => plan(b.target, 'agy-mcp', ops(b, id), b.bounds)), 'not-regular');
  b = sandbox();
  writeFileSync(b.target, JSON.stringify({ pad: 'x'.repeat(5 << 20) }));
  assert.equal(code(() => plan(b.target, 'agy-mcp', ops(b, id), b.bounds)), 'too-large');
  b = sandbox();
  const other = join(b.root, '..', 'elsewhere');
  mkdirSync(other);
  const linked = join(b.root, '..', 'linked');
  symlinkSync(other, linked);
  const wide: Bounds = { root: join(b.root, '..'), denied: [] };
  assert.notEqual(code(() => plan(join(linked, 'mcp_config.json'), 'agy-mcp', ops(b, id), wide)), undefined);
  assert.equal(existsSync(join(other, 'mcp_config.json')), false);
  assert.deepEqual(readManifest(b.dataDir), []);
});

test('agy-mcp apply validates the entry before the pending write; a change between preview and apply is refused', () => {
  let b = sandbox();
  const id = grant(b);
  const p = plan(b.target, 'agy-mcp', ops(b, id), b.bounds);
  assert.equal(code(() => apply(p, { dataDir: b.dataDir, bounds: b.bounds, registration: '00000000-0000-4000-8000-0000000000ff' })), 'manifest');
  assert.deepEqual([existsSync(b.target), readManifest(b.dataDir)], [false, []]);
  for (const between of [JSON.stringify({ mcpServers: { xaibo: { command: '/bin/true' } } }), '{}']) {
    b = sandbox();
    writeFileSync(b.target, '');
    const id2 = grant(b);
    const p2 = plan(b.target, 'agy-mcp', ops(b, id2), b.bounds);
    writeFileSync(b.target, between);
    assert.equal(code(() => apply(p2, { dataDir: b.dataDir, bounds: b.bounds, registration: id2 })), 'changed');
    assert.deepEqual([readFileSync(b.target, 'utf8'), readManifest(b.dataDir)], [between, []]);
  }
});

test('agy-mcp revert: a file emptied outside Xaibo forgets the record and writes nothing; a missing 0-byte backup falls back to {}; {} pre-states are written, never unlinked', () => {
  let b = sandbox();
  let r = install(b);
  writeFileSync(b.target, '');
  assert.deepEqual(revert(r.entry, { dataDir: b.dataDir, bounds: b.bounds }).conflicts, []);
  assert.deepEqual([readFileSync(b.target).length, readManifest(b.dataDir)], [0, []]);
  b = sandbox();
  writeFileSync(b.target, '');
  r = install(b);
  rmSync(join(b.dataDir, 'integrations', 'backups', r.entry.backup!));
  writeFileSync(b.target, JSON.stringify(JSON.parse(readFileSync(b.target, 'utf8')), null, 8));
  revert(r.entry, { dataDir: b.dataDir, bounds: b.bounds });
  assert.deepEqual(JSON.parse(readFileSync(b.target, 'utf8')), {});
  for (const pre of ['{}', '{"mcpServers":{}}']) {
    b = sandbox();
    writeFileSync(b.target, pre);
    r = install(b);
    writeFileSync(b.target, JSON.stringify(JSON.parse(readFileSync(b.target, 'utf8')), null, 8));
    revert(r.entry, { dataDir: b.dataDir, bounds: b.bounds });
    assert.deepEqual(JSON.parse(readFileSync(b.target, 'utf8')), JSON.parse(pre));
  }
});

test('agy-mcp: a malformed entry with a valid registration still has its grant revoked before the refusal', () => {
  const b = sandbox();
  const { id, entry } = install(b);
  assert.equal(code(() => revert({ ...entry, created: ['/other'] }, { dataDir: b.dataDir, bounds: b.bounds })), 'manifest');
  assert.equal(granted(b, id), false);
  for (const f of [(e: ManifestEntry) => ({ ...e, preMode: 0o600 }), (e: ManifestEntry) => ({ ...e, phase: 'install' as const }), (e: ManifestEntry) => ({ ...e, profileKey: 'p1' }),
    (e: ManifestEntry) => ({ ...e, existed: true }), (e: ManifestEntry) => ({ ...e, target: join(b.root, 'other.json') })]) {
    assert.equal(code(() => revert(f(entry), { dataDir: b.dataDir, bounds: b.bounds })), 'manifest');
  }
});
