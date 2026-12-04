// XAIBO-PROD-704 (V1A-T11; code review M-2): the service merge of terminal facets through boot(): a facet without engine evidence
// adds no status (allowlist empty, review H2), a session with engine evidence keeps its lifecycle and carries the facet, and only an
// accepted message re-broadcasts that session. Synthetic store in a temp folder; no agents detected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boot } from '../../src/service/boot.ts';
import { loadCatalog } from '../../src/service/catalog/validate.ts';
import { openStore } from '../../src/service/store/db.ts';
import type { ServiceCommand } from '../../src/shared/ipc.ts';

const SID = '00000000-0000-4000-8000-0000000f1401';
const BARE = '00000000-0000-4000-8000-0000000f1402';
const NOW = Date.parse('2026-01-02T00:00:00.000Z');
type Cmd = Extract<ServiceCommand, { type: 'terminalStatus' }>;
const cmd = (sid: string, o: Partial<Cmd> = {}): Cmd => ({ v: 1, type: 'terminalStatus', agent: 'claude', profile: 'p1', sid, gen: 1, seq: 1, state: 'blocked', kind: 'permission', at: NOW, ...o });

test('boot: a facet alone adds no status; evidence keeps its lifecycle and carries the facet; only accepted messages re-broadcast', async () => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'xtb-')));
  const dataDir = join(base, 'data');
  mkdirSync(dataDir);
  mkdirSync(join(base, 'home'));
  const pre = await openStore({ file: join(dataDir, 'xaibo.db'), backupDir: join(dataDir, 'backups') });
  pre.db.prepare("INSERT INTO status_evidence (agent, profile_id, native_session_id, dedup, ts, rank, seq, confidence, ev) VALUES ('claude', 'p1', ?, 'd:1', ?, 0, 1, 'confirmed', ?)")
    .run(SID, NOW, JSON.stringify([{ k: 'turn.start', typed: true }]));
  pre.db.close();
  const ticks: string[][] = [];
  const svc = await boot({ dataDir, home: join(base, 'home'), catalog: { ...loadCatalog(), agents: [] }, now: () => NOW + 500, onTick: (k) => { ticks.push(k); } });
  try {
    const before = svc.status('claude', SID, 'p1');
    assert.equal(before?.lifecycle, 'busy');
    svc.terminal(cmd(SID));
    svc.terminal(cmd(BARE));
    assert.deepEqual(ticks, [[`claude\0p1\0${SID}`], [`claude\0p1\0${BARE}`]], 'each accepted message re-broadcasts its session');
    svc.terminal(cmd(SID));
    assert.equal(ticks.length, 2, 'a replayed message changes nothing');
    const after = svc.status('claude', SID, 'p1')!;
    const { terminal, ...rest } = after;
    assert.deepEqual(rest, before, 'the engine lifecycle stands');
    assert.deepEqual(terminal, { state: 'blocked', kind: 'permission', at: NOW });
    assert.equal(svc.status('claude', BARE, 'p1'), null, 'no evidence and no allowlisted version: no status');
  } finally { svc.stop(); }
});
