// C1 (D-M-53): a database from before the report and retention migrations (036) upgrades through 037-040 with every mission row kept,
// no retention age or expiry, the purge still refused before expiry, and the daily retention passes then expire the run. Synthetic only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { loadMigrations, openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { retainMissions } from '../../src/service/missions/report.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';

const DAY = 86_400_000;
const G = 'c'.repeat(64);
const REPO = 'repo:synthetic';
let seq = 0;
const cmd = () => 'm37-' + (++seq);
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const columns = (db: DatabaseSync, t: string, schema = 'main') => (db.prepare(`PRAGMA ${schema}.table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
const one = (db: DatabaseSync, sql: string, ...args: (string | number)[]) => Object.values(db.prepare(sql).get(...args) ?? {})[0];

// Every mission row, read through the 036 column lists so 037-040's added columns do not hide a change.
const dump = (db: DatabaseSync, cols: Record<string, string[]>) =>
  Object.fromEntries(Object.entries(cols).map(([t, c]) => [t, db.prepare(`SELECT ${c.join(', ')} FROM ${t} ORDER BY rowid`).all().map((r) => ({ ...r }))]));

test('036 -> 040: a stopped run, its evidence body and an integration check body are kept; no retention age or expiry; no purge before expiry; daily passes then expire the run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xmig37-'));
  const clock = { t: 1_800_000_000_000 };
  // The store writes the latest schema, so the rows are made in a current database and the 036 columns copied into a 036 one.
  const cur = await openStore({ file: join(dir, 'cur.db'), backupDir: join(dir, 'cur-backups') });
  const m = createMissionStore({ db: cur.db, writer: new Writer(cur.db), readOnly: cur.readOnly, now: () => clock.t });
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode('inputs') })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey: REPO, root: 'docs/m1', taskIds: ['T1'], inputsDigest })).value;
  approveWithGrant(m, { runId, inputsDigest, cmd, repoKey: REPO });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'ready', actor: 'service' }));
  ok(m.claim({ commandId: cmd(), runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const a = ok(m.recordIntent({ commandId: cmd(), runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: '/opt/fixture-home/wt', contractDigest: G })).value.attemptId;
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'running', actor: 'service' }));
  const session = ['aaaaaaaa', '0000', '4000', '8000', '000000000001'].join('-');
  ok(m.transitionAttempt({ ...bindFirst(m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session }));
  ok(m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  ok(m.transitionTask({ commandId: cmd(), runId, taskId: 'T1', to: 'awaiting-evidence', actor: 'service' }));
  const check = ok(m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: '1'.repeat(64) }) })).value;
  m.requestStop(runId, 'owner');
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'stopped', actor: 'service' }));
  cur.db.close();

  const opts = { file: join(dir, 'xaibo.db'), backupDir: join(dir, 'backups') };
  const old = await openStore({ ...opts, migrations: loadMigrations().filter((x) => x.version <= 36) });
  assert.equal(one(old.db, 'PRAGMA user_version'), 36);
  old.db.exec(`ATTACH DATABASE '${join(dir, 'cur.db')}' AS cur`);
  const tables = (old.db.prepare("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name LIKE 'mission%' ORDER BY rowid").all() as { name: string }[]).map((r) => r.name);
  const cols: Record<string, string[]> = {};
  for (const t of tables) {
    cols[t] = columns(old.db, t);
    const shared = cols[t]!.filter((c) => columns(old.db, t, 'cur').includes(c)).join(', ');
    old.db.exec(`INSERT INTO main.${t} (${shared}) SELECT ${shared} FROM cur.${t}`);
  }
  old.db.exec('DETACH DATABASE cur');
  const checkBody = JSON.stringify({ checkId: 'k1', ok: true, body: 'synthetic check output' });
  old.db.prepare(`INSERT INTO mission_integrations (id, run_id, repo_key, target, target_head, ref, state, chain_head, snapshot_digest, check_body, reason, created_at, updated_at)
    VALUES ('i1', ?, ?, 'mission/m1', ?, 'mission/m1/_integration', 'failed', ?, ?, ?, 'interrupted', ?, ?)`).run(runId, REPO, 'a'.repeat(40), 'b'.repeat(40), '2'.repeat(64), checkBody, clock.t, clock.t);
  const before = dump(old.db, cols);
  assert.equal(one(old.db, "SELECT state FROM mission_runs WHERE id = ?", runId), 'stopped');
  assert.equal(one(old.db, 'SELECT count(*) FROM mission_evidence WHERE body IS NOT NULL'), 1);
  old.db.close();

  const s = await openStore(opts);
  assert.equal(s.readOnly, false);
  assert.equal(one(s.db, 'PRAGMA user_version'), loadMigrations().at(-1)!.version, '037-040 and every later migration applied');
  assert.deepEqual(readdirSync(opts.backupDir), ['xaibo-v36.db'], 'the recovery path backed up the 036 database first');
  assert.deepEqual(dump(s.db, cols), before, 'every mission row kept');
  assert.deepEqual({ ...s.db.prepare('SELECT expired_at AS e, retention_aged_ms AS a FROM mission_runs WHERE id = ?').get(runId) }, { e: null, a: null }, 'no expiry, no retention age');
  assert.throws(() => s.db.prepare('UPDATE mission_evidence SET body = NULL WHERE id = ?').run(check), /only invalidates/, 'no evidence purge before expiry');
  assert.throws(() => s.db.prepare("UPDATE mission_integrations SET check_body = NULL WHERE id = 'i1'").run(), /never changes/, 'no check body purge before expiry');
  assert.throws(() => s.db.prepare('UPDATE mission_runs SET expired_at = ? WHERE id = ?').run(clock.t + 400 * DAY, runId), /retention/, 'no expiry without retention age');

  const m2 = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const expired: string[] = [];
  for (let d = 0; d <= 45; d++) {
    if (d) clock.t += DAY;
    const r = retainMissions({ store: m2, dataDir: dir, now: clock.t });
    assert.equal(r.failed, false);
    if (d < 45) assert.deepEqual(r.expired, [], 'day ' + d);
    expired.push(...r.expired);
  }
  assert.deepEqual(expired, [runId], 'expired on day 45');
  assert.equal(m2.expiredAt(runId), clock.t);
  assert.equal(one(s.db, 'SELECT body FROM mission_evidence WHERE id = ?', check), null, 'the evidence body is purged');
  assert.equal(one(s.db, "SELECT check_body FROM mission_integrations WHERE id = 'i1'"), null, 'the check body is purged');
  assert.equal(one(s.db, "SELECT state FROM mission_integrations WHERE id = 'i1'"), 'failed');
});
