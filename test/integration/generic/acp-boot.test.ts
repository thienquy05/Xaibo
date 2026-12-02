// XAIBO-PROD-701 (V1A-T06 security review M-1; review M3, M4, OQ-5): the service recognises its own Agent protocol channel's session
// after a restart. A real boot() intake binds a session from main's acp command; the session's row is then stored (as the agent's
// own files would make it); the service stops and boots again on the same data folder; main's rebind (a new generation with its
// session start) binds again, so the channel is never torn down as a collision. A session stored only by observation still refuses
// (M4 is never weakened). Synthetic store in a temp folder; no agents detected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot } from '../../../src/service/boot.ts';
import { loadCatalog } from '../../../src/service/catalog/validate.ts';
import { openStore } from '../../../src/service/store/db.ts';
import type { ServiceCommand } from '../../../src/shared/ipc.ts';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');
const OWN = 'sess-acp-0001', OBSERVED = 'sess-obs-0001';
type Cmd = Extract<ServiceCommand, { type: 'acp' }>;
let seq = 0;
const start = (session: string, generation: string): Cmd => ({
  v: 1, type: 'acp', agent: 'fakeacp', profile: 'p1', session, generation, history: false,
  events: [{ v: 1, delivery_id: `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`, session_id: session, producer_id: 'acp', producer_seq: seq, event: 'session.start', source_ts: '2026-01-02T00:00:00.000Z', payload: {} }],
});

test('review M-1: after a restart the service rebinds its own channel session; a session stored only by observation still refuses', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'xacpb-')));
  const dataDir = join(base, 'data'), home = join(base, 'home');
  mkdirSync(dataDir);
  mkdirSync(home);
  const options = { dataDir, home, catalog: { ...loadCatalog(), agents: [] }, now: () => NOW };
  const first = await boot(options);
  try {
    assert.equal(first.acp(start(OWN, 'gen-a')), 'bound', 'a new channel session binds');
  } finally { first.stop(); }
  // the agent's own files are ingested meanwhile: both sessions now have stored rows
  const pre = await openStore({ file: join(dataDir, 'xaibo.db'), backupDir: join(dataDir, 'backups') });
  pre.db.prepare("INSERT OR IGNORE INTO profiles (id, agent, root, origin) VALUES ('p1', 'fakeacp', '/tmp/xaibo-fixture/root', 'default')").run();
  for (const sid of [OWN, OBSERVED]) pre.db.prepare("INSERT INTO sessions (agent, profile_id, native_session_id) VALUES ('fakeacp', 'p1', ?)").run(sid);
  pre.db.close();
  const second = await boot(options);
  try {
    assert.equal(second.acp(start(OWN, 'gen-b')), 'bound', 'the restarted service recognises the session its channel recorded');
    assert.equal(second.acp(start(OBSERVED, 'gen-c')), 'refused', 'review M4: an observed session is never controlled here');
  } finally { second.stop(); }
});

// XAIBO-PROD-708 code review L4 (.handoff/v1a-708-review.md): Load and Resume ship, so a purge removes the session's acp mark in the
// same transaction as its row; a purged session the agent's files bring back is known only by observation (no Load/Resume, no bind).
test('review L4: purging a session removes its acp mark; re-observed after the purge it is not acp-eligible and never binds', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'xacpb-')));
  const dataDir = join(base, 'data'), home = join(base, 'home');
  mkdirSync(dataDir);
  mkdirSync(home);
  const options = { dataDir, home, catalog: { ...loadCatalog(), agents: [] }, now: () => NOW };
  const first = await boot(options);
  try { assert.equal(first.acp(start(OWN, 'gen-a')), 'bound'); } finally { first.stop(); }
  const pre = await openStore({ file: join(dataDir, 'xaibo.db'), backupDir: join(dataDir, 'backups') });
  pre.db.prepare("INSERT OR IGNORE INTO profiles (id, agent, root, origin) VALUES ('p1', 'fakeacp', '/tmp/xaibo-fixture/root', 'default')").run();
  pre.db.prepare("INSERT INTO sessions (agent, profile_id, native_session_id) VALUES ('fakeacp', 'p1', ?)").run(OWN);
  pre.db.close();
  const second = await boot(options);
  try {
    const db = second.store.db;
    assert.equal(second.acpMarked('fakeacp', 'p1', OWN), true, 'marked by its channel');
    const { id } = db.prepare('SELECT id FROM sessions WHERE native_session_id = ?').get(OWN) as { id: number };
    assert.equal(await second.purge(id), 'purged');
    assert.equal(db.prepare("SELECT count(*) AS n FROM kv WHERE key LIKE 'acp-session:%'").get()!['n'], 0, 'the mark went with the session');
    db.prepare("INSERT INTO sessions (agent, profile_id, native_session_id) VALUES ('fakeacp', 'p1', ?)").run(OWN); // re-observed
    assert.equal(second.acpMarked('fakeacp', 'p1', OWN), false, 'known only by observation now');
    assert.equal(second.acp(start(OWN, 'gen-d')), 'refused', 'review M4: never bound over an observed session');
  } finally { second.stop(); }
});
