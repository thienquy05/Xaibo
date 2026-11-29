// XAIBO-PROD-652 (V1M-T15g; design .handoff/v1m-t15g-design.md v2 D, security review H4/M7/M8/L12/L15): the verifier in main. Inputs come
// from the service in pages; the bound check digests are rebuilt from the installed config with the run-wide ids and must equal the
// grant's before any lease; the three canaries always run; the evidence principal is the check lease's own user, refused outside the
// grant; the preflight refuses without a valid containment record, the canaries or the bound digest. Synthetic folders and fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMainVerifier } from '../../src/main/missions/loop.ts';
import { verifierReady } from '../../src/main/missions/checks.ts';
import { checkIds, checkPair, infraDigest, runCheckDigest } from '../../src/service/missions/checks.ts';
import { CONTROLS } from '../../src/service/missions/containment.ts';
import { gitBlobId } from '../../src/service/missions/snapshot.ts';
import { tempDir } from '../helpers/tmp.ts';
import { CHECK_PROFILE, SANDBOX_EXEC } from '../../src/main/missions/setup.ts';

const CHECK = { executable: 'true', args: [], cwd: '.', timeoutSec: 60 };
const ID = checkIds(CHECK).cmd;
const PAIR = checkPair(CHECK, '/usr/bin/true', '1'.repeat(64));
const CUR = { profileSha: 'a'.repeat(64), sandboxExecSha: 'b'.repeat(64), launcherSha: 'd'.repeat(64), macosBuild: '27C55' };
const REC = { ...CUR, at: 1, positive: true, controls: CONTROLS.map((name) => ({ name, denied: true, inverseAllowed: true })) };
const CANARY_LINES = ['check-cmd\tcanary-run\tc-ls\t.\t.', 'check-cmd\tcanary-write\tc-mktemp\t.\t/private/tmp/xaibo-canary.XXXXXXXX', 'check-cmd\tcanary-read\tc-ls\t.\t/Users'];
const CONFIG = ['sandbox-exec\t' + SANDBOX_EXEC + '\t' + 'b'.repeat(64), 'check-profile\t' + CHECK_PROFILE + '\t' + 'a'.repeat(64), ...CANARY_LINES, PAIR.exe, PAIR.cmd].join('\n');
const DIGEST = runCheckDigest(infraDigest(CONFIG), [PAIR]);
const BASE = 'a'.repeat(40);

function world(o: { checkDigest?: string; leaseUser?: string } = {}) {
  const dir = tempDir('xvm-');
  const data = join(dir, 'data'), root = join(dir, 'mroot'), wt = join(root, 'wt-1');
  mkdirSync(join(data, 'missions'), { recursive: true });
  mkdirSync(join(root, 'snapshots'), { recursive: true, mode: 0o700 });
  mkdirSync(join(wt, 'src'), { recursive: true });
  writeFileSync(join(data, 'missions', 'containment.json'), JSON.stringify(REC));
  writeFileSync(join(wt, '.git'), 'gitdir: /elsewhere\n');
  writeFileSync(join(wt, 'src', 'a.ts'), 'a2\n');
  writeFileSync(join(wt, 'src', 'b.ts'), 'b\n');
  const entries = [{ mode: '100644', oid: gitBlobId(Buffer.from('a\n'), 'sha1'), path: 'src/a.ts' }, { mode: '100644', oid: gitBlobId(Buffer.from('b\n'), 'sha1'), path: 'src/b.ts' }];
  const calls: string[] = [];
  const recorded: { attemptId: string; digest: string; body: string }[] = [];
  const port = {
    verifyInputs: async (c: { cursor: number }) => ({ ok: true, worktree: wt, base: BASE, head: BASE, oidFormat: 'sha1', writePaths: ['src/a.ts'], checks: [{ id: ID, timeoutSec: 60 }],
      checkDigest: o.checkDigest ?? DIGEST, checkPrincipals: ['xaibo-check-1'], entries: entries.slice(c.cursor, c.cursor + 1), next: c.cursor + 1 < entries.length ? c.cursor + 1 : null }),
    checkPlan: async () => ({ ok: true, ids: [ID], checkDigest: o.checkDigest ?? DIGEST, managed: 'none' }),
    attempt: async () => ({ state: 'ended' }),
    authorize: async () => { calls.push('authorize'); return { ok: true }; },
    recordCheckEvidence: async (c: { attemptId: string; digest: string; body: string }) => { recorded.push(c); return { ok: true, value: 'ev1' }; },
  };
  const supervisor = {
    acquire: async () => { calls.push('acquire'); return { ok: true as const, lease: { id: 'K' + calls.length, user: o.leaseUser ?? 'xaibo-check-1' } }; },
    launchCheck: (_id: string, c: { op: string; cmd?: string; onLine: (l: string) => void; onExit: (code: number | null, s: null) => void }) => {
      calls.push(c.op + ':' + (c.cmd ?? ''));
      setTimeout(() => { if (c.op === 'check' && (c.cmd === 'canary-write' || c.cmd === 'canary-read')) { c.onLine('ls: /Users: Operation not permitted'); c.onExit(1, null); } else c.onExit(0, null); }, 1);
      return { ok: true as const, value: {} };
    },
    stop: async () => ({ ok: true as const, value: { stopped: true, survivors: [] as string[] } }),
    blocked: () => false,
  };
  const verifier = createMainVerifier({ port: port as never, supervisor: supervisor as never, dataDir: data, root, readConfig: () => CONFIG, containment: async () => CUR,
    ownerUid: process.getuid!(), uidOf: async () => process.getuid!() });
  return { verifier, calls, recorded, root };
}
const go = (w: ReturnType<typeof world>) => w.verifier({ runId: 'r-1', attemptId: 'att-1', author: 'xaibo-author-1', authorStop: { stopped: true, survivors: [] } });

test('clean path: inputs over two pages, the three canaries then the check, authority before each, evidence with the check lease user as principal', async () => {
  const w = world();
  const r = await go(w) as { ok: boolean; evidenceId?: string; snapshot?: { dir: string }; baseTree?: unknown[]; checkInputsTouched?: string[] };
  assert.equal(r.ok, true);
  assert.equal(r.evidenceId, 'ev1');
  assert.ok(r.snapshot?.dir.startsWith(join(w.root, 'snapshots')), 'T15h: the frozen snapshot travels to the review');
  assert.equal(r.baseTree?.length, 2);
  assert.deepEqual(r.checkInputsTouched, []);
  assert.deepEqual(w.calls.filter((c) => c.startsWith('check:')), ['check:canary-run', 'check:canary-write', 'check:canary-read', 'check:' + ID]);
  assert.ok(w.calls.includes('authorize'), 'M8: the full authority check gates the checks');
  const b = JSON.parse(w.recorded[0]!.body) as { canaries: string[]; principal: string; head: string; base: string };
  assert.deepEqual(b.canaries, ['canary-run', 'canary-write', 'canary-read']);
  assert.equal(b.principal, 'xaibo-check-1');
  assert.equal(b.head, BASE);
});

test('H4: a run-wide bound digest that differs from the grant refuses contract-changed before any lease', async () => {
  const w = world({ checkDigest: '0'.repeat(64) });
  assert.deepEqual(await go(w), { ok: false, reason: 'contract-changed' });
  assert.equal(w.calls.includes('acquire'), false);
});

test('L12/L15: a check lease user outside the grant runs nothing, records nothing, and the frozen snapshot is removed', async () => {
  const w = world({ leaseUser: 'xaibo-check-9' });
  const r = await go(w);
  assert.equal(r.ok, false);
  assert.equal(w.recorded.length, 0);
  assert.equal(w.calls.some((c) => c.startsWith('check:')), false);
  assert.deepEqual(readdirSync(join(w.root, 'snapshots')), []);
});

test('M7 preflight: a valid record, the three canary lines and a matching run digest pass; anything else names the reason', () => {
  const plan = { ids: [ID], checkDigest: DIGEST };
  assert.equal(verifierReady({ record: REC, current: CUR, config: CONFIG, plan }), null);
  assert.equal(verifierReady({ record: null, current: CUR, config: CONFIG, plan }), 'containment');
  assert.equal(verifierReady({ record: REC, current: null, config: CONFIG, plan }), 'containment');
  assert.equal(verifierReady({ record: REC, current: { ...CUR, macosBuild: 'X1' }, config: CONFIG, plan }), 'containment');
  assert.equal(verifierReady({ record: REC, current: CUR, config: null, plan }), 'config');
  // T15i review M3: the config's sandbox-exec and check-profile lines name the pinned paths with the record's hashes
  const other = CONFIG.replace('check-profile\t' + CHECK_PROFILE, 'check-profile\t/x/other.sb');
  assert.equal(verifierReady({ record: REC, current: CUR, config: other, plan: { ids: [ID], checkDigest: runCheckDigest(infraDigest(other), [PAIR]) } }), 'containment');
  // T15i security review L3: exactly one line per key (the launcher takes the last one); code review L5: a wrong sandbox-exec hash
  for (const bad of [CONFIG + '\nsandbox-exec\t/other\t' + 'b'.repeat(64), CONFIG.replace('sandbox-exec\t' + SANDBOX_EXEC + '\t' + 'b'.repeat(64), 'sandbox-exec\t' + SANDBOX_EXEC + '\t' + '0'.repeat(64))])
    assert.equal(verifierReady({ record: REC, current: CUR, config: bad, plan: { ids: [ID], checkDigest: runCheckDigest(infraDigest(bad), [PAIR]) } }), 'containment');
  assert.equal(verifierReady({ record: REC, current: CUR, config: CONFIG.replace(CANARY_LINES[1]!, ''), plan: { ids: [ID], checkDigest: runCheckDigest(infraDigest(CONFIG.replace(CANARY_LINES[1]!, '')), [PAIR]) } }), 'canaries');
  assert.equal(verifierReady({ record: REC, current: CUR, config: CONFIG, plan: { ids: [ID], checkDigest: '0'.repeat(64) } }), 'contract-changed');
  assert.equal(verifierReady({ record: REC, current: CUR, config: CONFIG, plan: { ids: ['m' + 'f'.repeat(16)], checkDigest: DIGEST } }), 'contract-changed');
});
