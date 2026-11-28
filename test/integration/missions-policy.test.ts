// XAIBO-PROD-634 (V1M-T03; plan v1-M, design .handoff/v1m-t03-design.md and its security review): Settings -> Autonomy persistence
// and live policy changes. The ceiling round-trips through the writer; a garbled or future value reads as not configured; a global
// tightening narrows an approved run at once while a later loosening never widens it; network-off and permission revocation disable
// dispatch; an unreadable ceiling mid-run disallows dispatch; the policy snapshot is content-addressed and immutable. Synthetic only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { autonomyOf, effectiveNow, parsePolicy, policyBytes, PRESETS, setAutonomy, type Admission, type Policy } from '../../src/service/missions/policy.ts';
import { tempDir } from '../helpers/tmp.ts';

const ADMIT: Admission = { authorSlots: 1, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
const pol = (o: Record<string, unknown> = {}): Policy => (parsePolicy({ ...PRESETS.balanced, tokens: 120_000, costUsd: 30, ...o }) as { policy: Policy }).policy;
async function setup() {
  const dir = realpathSync(tempDir('xp-'));
  const s = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'backups') });
  return { db: s.db, writer: new Writer(s.db), m: createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly }) };
}
const now = (approved: unknown, global: Policy | null, admission = ADMIT) => {
  const r = effectiveNow({ approved, global, admission });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<typeof r, { ok: true }>;
};

test('Settings -> Autonomy: not configured until saved; a valid ceiling round-trips; invalid ones are refused unwritten', async () => {
  const { db, writer } = await setup();
  assert.equal(autonomyOf(db), null);
  const bad = setAutonomy(writer, { ...PRESETS.balanced });
  assert.equal(bad.ok, false, 'thresholds are owner-entered, never defaulted');
  assert.equal(autonomyOf(db), null);
  assert.equal(setAutonomy(writer, pol({ wallMinutes: 90 })).ok, true);
  assert.equal(autonomyOf(db)?.wallMinutes, 90);
});

test('a garbled or future-schema stored ceiling reads as not configured (fail closed)', async () => {
  const { db, writer } = await setup();
  const put = (v: string) => writer.transact((d) => { d.prepare("INSERT INTO kv (key, value) VALUES ('missions.autonomy', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(v); });
  put('{not json');
  assert.equal(autonomyOf(db), null);
  put(JSON.stringify({ ...pol(), schema: 2 }));
  assert.equal(autonomyOf(db), null);
  put(JSON.stringify({ ...pol(), workers: Number.MAX_SAFE_INTEGER }));
  assert.equal(autonomyOf(db), null);
});

test('global tightening applies to an approved run at once; a later loosening never widens it', () => {
  const approved = pol({ workers: 2, wallMinutes: 120, costUsd: 30 });
  const tight = now(approved, pol({ wallMinutes: 30, costUsd: 10 }));
  assert.deepEqual([tight.policy.wallMinutes, tight.policy.costUsd], [30, 10]);
  const loose = now(approved, pol({ wallMinutes: 1440, costUsd: 1000, tokens: 9_000_000 }));
  assert.deepEqual([loose.policy.wallMinutes, loose.policy.costUsd, loose.policy.tokens], [120, 30, 120_000]);
  assert.equal(loose.policy.merge, 'pr-only');
});

test('network-off and permission revocation disable dispatch at once; routes to a revoked agent are disabled', () => {
  const approved = pol({ routing: { docs: 'claude-code' } });
  assert.deepEqual(now(approved, pol({ providerTransport: false })).dispatch, { allowed: false, reasons: ['network-off'] });
  const revoked = now(approved, pol(), { ...ADMIT, verified: [] });
  assert.equal(revoked.dispatch.allowed, false);
  assert.deepEqual(revoked.policy.routing, {});
  assert.ok(revoked.disabled.some((d) => d.what === 'route:docs'));
});

test('a route kept only when the approved run and the current ceiling agree', () => {
  const approved = pol({ routing: { docs: 'claude-code', ui: 'claude-code' } });
  const cur = now(approved, pol({ routing: { docs: 'claude-code' } }));
  assert.deepEqual(cur.policy.routing, { docs: 'claude-code' });
});

test('an unreadable ceiling mid-run disallows dispatch; it never falls back to the approved policy alone (review M9)', () => {
  const r = now(pol(), null);
  assert.deepEqual(r.dispatch, { allowed: false, reasons: ['settings-unavailable'] });
  assert.equal(effectiveNow({ approved: { ...pol(), wallMinutes: Number.NaN }, global: pol(), admission: ADMIT }).ok, false, 'approved is always re-parsed');
});

test('the policy snapshot is canonical, content-addressed and immutable', async () => {
  const { m } = await setup();
  const p = pol();
  const bytes = policyBytes(p);
  assert.deepEqual(policyBytes(JSON.parse(JSON.stringify(p))), bytes, 'canonical');
  const r = m.putSnapshot({ commandId: 'pol-1', kind: 'policy', content: bytes });
  assert.equal(r.ok, true);
  assert.equal((r as { value: string }).value, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(parsePolicy(JSON.parse(Buffer.from(m.getSnapshot((r as { value: string }).value) as Uint8Array).toString('utf8'))), { ok: true, policy: p });
});
