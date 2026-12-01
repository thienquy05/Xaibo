// XAIBO-PROD-648 (V1M-T15c; design .handoff/v1m-t15c-design.md v2 D and review 4/9): bounded read projections for the Missions UI.
// Every read is paged with a hard cap, totals come from the service (never a sum of loaded pages), unknown runs are unavailable, the
// audit never carries journal detail, artifacts come only from the approved snapshot in slices that never split a character, and a
// maximal run stays under the mission value bound. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { createIntake } from '../../src/service/missions/artifacts.ts';
import { createViews, PAGE, SLICE } from '../../src/service/missions/views.ts';
import { MISSION_VALUE_MAX } from '../../src/shared/ipc.ts';
import { tempDir } from '../helpers/tmp.ts';
import { approveWithGrant } from '../helpers/mission-grant.ts';
import { storedGrant } from '../../src/service/missions/grant.ts';

let seq = 0;
const cmd = () => 'vw-' + (++seq);
const ok = <T extends { ok: boolean }>(r: T, what = ''): Extract<T, { ok: true }> => { assert.equal(r.ok, true, what + ': ' + JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const task = (id: string, deps: string[] = []) => ({ id, title: 'Task ' + id, role: 'code', tier: 'small', deps, claims: ['src/' + id + '.ts'], acceptance: ['AC-1'],
  agent: 'claude-code', tags: [], checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }] });

async function world() {
  const dir = realpathSync(tempDir('xvw-'));
  const s = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'backups') });
  const clock = { t: 1_800_000_000_000 };
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t++ });
  return { dir, m, views: createViews({ store: m }) };
}
async function drafted(w: Awaited<ReturnType<typeof world>>, prd = '# PRD\n\nNavigation polish.\n', list = [task('T3'), task('T1', ['T3']), task('T2', ['T1'])]) {
  const wt = join(w.dir, 'repo-' + (++seq));
  mkdirSync(join(wt, '.git', 'objects'), { recursive: true });
  mkdirSync(join(wt, '.git', 'refs'));
  writeFileSync(join(wt, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const intake = createIntake({ store: w.m, worktree: wt, slug: 'nav', denied: [join(w.dir, 'agent-store')], profile: 'claude-code' });
  const tasks = JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions: [], tasks: list });
  const p = ok(intake.prepare({ prd, plan: '# Plan\n', tasks }), 'prepare');
  ok(intake.write(p.consent) as { ok: boolean }, 'write');
  return ok(intake.approve({ reviewedDigest: ok(intake.review()).reviewedDigest, commandId: cmd() }), 'inputs').runId;
}

test('list: newest first by insertion, capped pages, a progressing cursor and a total independent of the page (review 9)', async () => {
  const w = await world();
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) ids.push(ok(w.m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/missions/m' + i, taskIds: ['T1'] })).value.runId);
  const p1 = ok(w.views.list({ cursor: null, limit: 3 }));
  assert.equal(p1.total, 7);
  assert.deepEqual(p1.items.map((r: { runId: string }) => r.runId), ids.slice(4).reverse());
  assert.equal(p1.items[0].slug, 'm6');
  assert.equal(p1.items[0].state, 'draft');
  const p2 = ok(w.views.list({ cursor: p1.next, limit: 3 }));
  const p3 = ok(w.views.list({ cursor: p2.next, limit: 3 }));
  assert.deepEqual([...p1.items, ...p2.items, ...p3.items].map((r: { runId: string }) => r.runId), [...ids].reverse());
  assert.equal(p3.next, null);
  assert.equal(p2.total, 7);
  assert.equal(ok(w.views.list({ cursor: null, limit: 500 })).items.length, 7, 'limit is clamped, not refused');
  assert.equal(w.views.list({ cursor: null, limit: 500 }).ok, true);
});

test('view and tasks: unknown runs are unavailable; tasks come in approved-document order with evidence marks; actions follow the run state', async () => {
  const w = await world();
  assert.deepEqual(w.views.view('nope'), { ok: false, code: 'unavailable' });
  assert.deepEqual(w.views.tasks({ runId: 'nope', cursor: 0, limit: 10 }), { ok: false, code: 'unavailable' });
  const runId = await drafted(w);
  const v = ok(w.views.view(runId));
  assert.equal(v.slug, 'nav');
  assert.equal(v.state, 'draft');
  assert.deepEqual(v.actions, { approve: true, stop: true, resume: false });
  assert.deepEqual(v.summary.needsYou, 0);
  const t = ok(w.views.tasks({ runId, cursor: 0, limit: 2 }));
  assert.equal(t.total, 3);
  assert.deepEqual(t.items.map((x: { id: string }) => x.id), ['T3', 'T1']);
  assert.deepEqual(t.items[1], { id: 'T1', role: 'code', tier: 'small', state: 'pending', deps: ['T3'], evidence: 'unavailable' });
  const t2 = ok(w.views.tasks({ runId, cursor: t.next!, limit: 2 }));
  assert.deepEqual(t2.items.map((x: { id: string }) => x.id), ['T2']);
  assert.equal(t2.next, null);
});

test('XAIBO-PROD-687 view: a run with no launches has token coverage unavailable', async () => {
  const w = await world();
  const runId = await drafted(w);
  assert.equal((ok(w.views.view(runId)).summary.spend as { tokenCoverage?: string }).tokenCoverage, 'unavailable');
});

test('tasks: every dependency the tasks schema allows reaches the view, no cut (D-M-33 item 5)', async () => {
  const w = await world();
  const deps = Array.from({ length: 40 }, (_, i) => 'D' + i);
  const runId = await drafted(w, undefined, [...deps.map((d) => task(d)), task('T1', deps)]);
  const t = ok(w.views.tasks({ runId, cursor: 40, limit: 10 }));
  assert.deepEqual(t.items[0].deps, deps);
});

test('V1M-T17f4a (code review 4): a worst-case tasks page (a full page of tasks with 64 deps of 64-character ids) stays under the mission value bound', () => {
  const id = (i: number) => ('T' + i).padEnd(64, 'x');
  const page = { ok: true, total: 256, next: PAGE, items: Array.from({ length: PAGE }, (_, i) => ({ id: id(i), role: 'code', tier: 'small', state: 'awaiting-evidence', deps: Array.from({ length: 64 }, (_, j) => id(1000 + j)), evidence: 'unavailable' })) };
  assert.ok(bytes(page) < MISSION_VALUE_MAX, String(bytes(page)));
});

test('V1M-T17f6: list items carry endsAt (the earlier of the grant expiry and start + wall time) only while a run may hold authority; the view counts leftover branches', async () => {
  const w = await world();
  const runId = await drafted(w);
  const endsAt = () => ok(w.views.list({ cursor: null, limit: 5 })).items.find((i: { runId: string }) => i.runId === runId)!.endsAt;
  assert.equal(endsAt(), null, 'a draft has no grant');
  const run = w.m.run(runId) as { inputsDigest: string };
  approveWithGrant(w.m, { runId, inputsDigest: run.inputsDigest, cmd, now: 1_800_000_000_000 });
  const g = storedGrant(w.m, runId)!.grant;
  assert.equal(endsAt(), g.expiresAt, 'approved, not started: the grant expiry');
  ok(w.m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  assert.equal(endsAt(), Math.min(g.expiresAt, w.m.runStartedAt(runId)! + g.limits.wallMinutes * 60_000), 'running: whichever ends first');
  ok(w.m.transitionRun({ commandId: cmd(), runId, to: 'paused', actor: 'service', reason: 'restart' }));
  assert.equal(endsAt(), Math.min(g.expiresAt, w.m.runStartedAt(runId)! + g.limits.wallMinutes * 60_000), 'code review 7: paused, the wall time keeps counting');
  const blind = createViews({ store: Object.create(w.m, { runStartedAt: { value: () => null } }) as typeof w.m });
  assert.equal(ok(blind.list({ cursor: null, limit: 5 })).items.find((i: { runId: string }) => i.runId === runId)!.endsAt, null, 'code review 1: an unreadable start never shows the longer grant expiry');
  w.m.requestStop(runId, 'owner');
  ok(w.m.transitionRun({ commandId: cmd(), runId, to: 'stopped', actor: 'service' }));
  assert.equal(endsAt(), null, 'a stopped run holds no authority');
  assert.equal(ok(w.views.view(runId)).details.branches, 0);
  // code review 7: the grant expiry comes first
  const r2 = await drafted(w);
  approveWithGrant(w.m, { runId: r2, inputsDigest: (w.m.run(r2) as { inputsDigest: string }).inputsDigest, cmd, now: 1_800_000_000_000, grant: { expiresAt: 1_800_000_000_000 + 30 * 60_000 } });
  ok(w.m.transitionRun({ commandId: cmd(), runId: r2, to: 'running', actor: 'service' }));
  assert.equal(ok(w.views.list({ cursor: null, limit: 5 })).items.find((i: { runId: string }) => i.runId === r2)!.endsAt, 1_800_000_000_000 + 30 * 60_000);
});

test('audit: chronological pages after a sequence, no journal detail, a progressing cursor', async () => {
  const w = await world();
  const runId = await drafted(w);
  ok(w.m.recordQuestion({ commandId: cmd(), runId, taskId: 'T1', category: 'secrets', text: 'synthetic question text' }));
  const a = ok(w.views.audit({ runId, after: null, limit: 1 }));
  assert.equal(a.items.length, 1);
  for (const e of a.items) assert.deepEqual(Object.keys(e).sort(), ['actor', 'at', 'from', 'kind', 'seq', 'subject', 'to']);
  const all = [...a.items];
  let next = a.next;
  while (next !== null) { const p = ok(w.views.audit({ runId, after: next, limit: 1 })); all.push(...p.items); next = p.next; }
  assert.ok(all.length >= 2);
  assert.ok(all.every((e, i) => i === 0 || e.seq > all[i - 1]!.seq));
  assert.ok(!JSON.stringify(all).includes('synthetic question text'));
});

test('artifact: only approved snapshot text, slices of at most SLICE that never split a surrogate pair, a bounded name set', async () => {
  const w = await world();
  const prd = 'a'.repeat(SLICE - 1) + '\u{1F600}' + 'b'.repeat(10);
  const runId = await drafted(w, prd);
  const s1 = ok(w.views.artifact({ runId, name: 'prd', offset: 0 }));
  assert.equal(s1.text, 'a'.repeat(SLICE - 1));
  assert.equal(s1.total, prd.length);
  const s2 = ok(w.views.artifact({ runId, name: 'prd', offset: s1.next! }));
  assert.equal(s2.text, '\u{1F600}' + 'b'.repeat(10));
  assert.equal(s2.next, null);
  assert.equal(w.views.artifact({ runId, name: 'report' as 'prd', offset: 0 }).ok, false);
  assert.equal(w.views.artifact({ runId, name: 'prd', offset: -1 }).ok, false);
});

test('a maximal run stays under the mission value bound: needs capped with a total (review 4)', async () => {
  const w = await world();
  const ids = Array.from({ length: 256 }, (_, i) => 'T' + String(i).padStart(3, '0') + '-' + 'x'.repeat(120));
  const runId = ok(w.m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/missions/big', taskIds: ids })).value.runId;
  for (const id of ids) ok(w.m.recordQuestion({ commandId: cmd(), runId, taskId: id, category: 'secrets', text: 'q' }));
  const v = ok(w.views.view(runId));
  assert.equal(v.needs.length, 50);
  assert.equal(v.needsTotal, 256);
  assert.deepEqual(v.details, { escalations: 256, packages: 0, branches: 0 }, 're-review 1: counts come from count reads');
  assert.equal(v.summary.needsYou, 256);
  assert.ok(bytes(v) < MISSION_VALUE_MAX, String(bytes(v)));
  const l = ok(w.views.list({ cursor: null, limit: 50 }));
  assert.ok(bytes(l) < MISSION_VALUE_MAX);
  const a = ok(w.views.audit({ runId, after: null, limit: 50 }));
  assert.ok(bytes(a) < MISSION_VALUE_MAX && a.items.length === 50);
});
