// V1C-T06 (XAIBO-PROD-756, run 395; PRD EC-65, FR-42; plan V1C-T06 record D r3 sections 3, 5): MCP called while Xaibo is not running.
// No service: no run dir, or a stale socket file nobody listens on (ECONNREFUSED). Read tools still answer from the store with
// as_of; live state is unavailable ("Xaibo app not running" where a tool asks for it, "Live state not included" where it never
// does); control answers "Xaibo app not running" and does nothing. Nothing in the data dir or the store changes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { readDb } from '../../../src/mcp/db.ts';
import { loadGrant } from '../../../src/mcp/grants.ts';
import { liveClient, NOT_INCLUDED, NOT_RUNNING } from '../../../src/mcp/live.ts';
import { mcpTools } from '../../../src/mcp/tools.ts';
import { createGrant, updateGrant } from '../../../src/service/mcp-grants.ts';
import { CONTROL_TEXT } from '../../../src/mcp/tools/control.ts';
import { closeAll, mcpStore, R1 } from '../../unit/mcp/helpers.ts';

after(closeAll);

// The Claude sandbox denies bind() on Unix sockets; the stale-socket case runs in the unsandboxed suite (socket-security.test.ts).
const probe = await new Promise<string>((resolve) => {
  const p = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), 'xo-'))), 'probe.sock');
  const s = net.createServer().once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error')).listen(p, () => s.close(() => resolve('ok')));
});
const skipBind = probe === 'EPERM' ? 'Unix socket bind is denied here (Claude sandbox); runs in the unsandboxed suite' : false;

async function offline() {
  const s = await mcpStore('xo-');
  const a = s.session({ title: 'offline history' }), b = s.session();
  s.event(a, 'hello from the past');
  s.db.prepare("INSERT INTO usage_scopes (scope_key, profile_id, agent, epoch, verified) VALUES ('scope-a', 'p1', 'claude', 'e', 1)").run();
  const id = createGrant(s.dir, { client: { agent: 'claude', profile: 'p1' } }).id;
  updateGrant(s.dir, id, 1, { sessions: { profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'repo', key: R1 }] }, usage: ['scope-a'], control: true });
  const db = readDb(s.file);
  const t = mcpTools({ db, grant: () => loadGrant(s.dir, id), live: liveClient(s.dir) });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await t.call(name, args))!;
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(r.content[0]!.text) as Record<string, unknown>; } catch { /* fixed text */ }
    return { r, text: r.content[0]!.text, json };
  };
  // the data dir as files and bytes (the WAL index may be touched by any reader: names only for -shm/-wal)
  const snapshot = () => readdirSync(s.dir, { recursive: true }).map(String).sort().map((f) => {
    const p = path.join(s.dir, f);
    const st = lstatSync(p);
    return st.isFile() && !/-(shm|wal)$/.test(f) ? `${f} ${createHash('sha256').update(readFileSync(p)).digest('hex')}` : f;
  });
  return { s, a, b, call, snapshot, close: () => db.close() };
}

async function expectOffline(o: Awaited<ReturnType<typeof offline>>) {
  const before = o.snapshot();
  const list = await o.call('sessions');
  assert.equal(list.r.isError, undefined, list.text);
  assert.equal(typeof list.json!.as_of, 'number');
  assert.deepEqual(list.json!.live, { available: false, reason: NOT_RUNNING });
  const items = list.json!.items as { ref: string; lifecycle: unknown; health: unknown }[];
  assert.equal(items.length, 2, 'stored history still answers');
  for (const it of items) assert.deepEqual([it.lifecycle, it.health], [null, null]);
  const summary = await o.call('session', { ref: `s${o.a}` });
  assert.equal(typeof summary.json!.as_of, 'number');
  assert.deepEqual(summary.json!.live, { available: false, reason: NOT_RUNNING });
  assert.deepEqual([summary.json!.lifecycle, summary.json!.health], [null, null]);
  for (const view of ['messages', 'turns', 'tools', 'usage']) {
    const v = await o.call('session', { ref: `s${o.a}`, view });
    assert.equal(typeof v.json!.as_of, 'number', view);
    assert.deepEqual(v.json!.live, { available: false, reason: NOT_INCLUDED }, view);
  }
  const found = await o.call('search', { query: 'hello' });
  assert.equal(typeof found.json!.as_of, 'number');
  assert.deepEqual(found.json!.live, { available: false, reason: NOT_INCLUDED });
  assert.equal((found.json!.items as unknown[]).length, 1);
  for (const kind of ['sessions', 'scopes']) {
    const u = await o.call('usage', { kind });
    assert.equal(u.r.isError, undefined, `${kind}: ${u.text}`);
    assert.equal(typeof u.json!.as_of, 'number', kind);
    assert.deepEqual(u.json!.live, { available: false, reason: NOT_INCLUDED }, kind);
  }
  const h = await o.call('usage', { kind: 'history', scope: `u${String(o.s.db.prepare("SELECT id FROM usage_scopes WHERE scope_key = 'scope-a'").get()!.id)}`, stream: 'five_hour' });
  assert.equal(typeof h.json!.as_of, 'number', h.text);
  assert.deepEqual(h.json!.live, { available: false, reason: NOT_INCLUDED });
  const control = await o.call('control', { version: 1, action: 'interrupt', ref: `s${o.a}` }); // V1C-T08a: a valid request, so it reaches the connection
  assert.equal(control.r.isError, true);
  assert.equal(control.text, CONTROL_TEXT.down, 'EC-65: control answers app not running, nothing interrupted');
  assert.ok(control.text.startsWith(NOT_RUNNING));
  assert.deepEqual(o.snapshot(), before, 'no file created or changed in the data dir');
}

test('EC-65: no run dir: history with as_of, live unavailable, control app not running, nothing changed', async () => {
  const o = await offline();
  try {
    assert.equal(existsSync(path.join(o.s.dir, 'run')), false);
    await expectOffline(o);
    assert.equal(existsSync(path.join(o.s.dir, 'run')), false, 'the MCP never creates the run dir');
  } finally { o.close(); }
});

test('EC-65: a stale socket nobody listens on (ECONNREFUSED) reads as app not running', { skip: skipBind }, async () => {
  const o = await offline();
  try {
    const run = path.join(o.s.dir, 'run');
    mkdirSync(run, { mode: 0o700 });
    const sock = path.join(run, 'xaibo.sock');
    // a listener killed without cleanup leaves its socket file behind, as a crashed service does
    const k = spawnSync(process.execPath, ['-e', `require('net').createServer().listen(${JSON.stringify(sock)}, () => process.kill(process.pid, 'SIGKILL'))`]);
    assert.equal(k.signal, 'SIGKILL');
    assert.equal(lstatSync(sock).isSocket(), true);
    await expectOffline(o);
  } finally { o.close(); }
});
