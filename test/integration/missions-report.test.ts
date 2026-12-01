// XAIBO-PROD-645 (V1M-T14; design .handoff/v1m-t14-design.md v2 and its security review): the morning report from journal facts
// only, rendered sanitized; atomic checkpoints with persisted ownership, a private recoverable copy and explicit failures; 45-day
// retention that purges private evidence, never restores verification and never touches repo docs, worktrees or refs. Synthetic only.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { resolveGit } from '../../src/service/worktrees/engine.ts';
import { createReporter, renderReport, reportFacts, retainMissions, createReportScan, createReportTicker, REPORT_PER_TICK, REPORT_TICK_MS } from '../../src/service/missions/report.ts';
import { acceptDefault } from '../../src/service/missions/escalation.ts';
import { renderDecisions } from '../../src/service/missions/artifacts.ts';
import { tempDir } from '../helpers/tmp.ts';
import { canaries } from '../helpers/canary.ts';
import { rewriteAt } from '../../src/service/missions/artifacts.ts';
import { approveWithGrant, bindFirst } from '../helpers/mission-grant.ts';

const GIT = resolveGit();
const skip = !GIT && 'no git on this machine';
let seq = 0;
const cmd = () => 'rp-' + (++seq);
const G = 'c'.repeat(64);
const DAY = 86_400_000;
// a secret-shaped synthetic value, built so the repo privacy scan never sees the literal shape
const SECRET_ID = ['sk', 'ant', 'api03', 'SYNTHETICSYNTHETIC0000'].join('-');
const PLACEHOLDER = '# Report\n\nNot started. Xaibo writes this report during the run.\n';
const ok = <T extends { ok: boolean }>(r: T) => { assert.ok(r.ok, JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
/** XAIBO-PROD-674 (V1M-T17f3): daily retention passes from now until `days` later (age grows at most a day per pass); the runs expired on the way. */
const retainDaily = (x: { m: ReturnType<typeof createMissionStore>; data: string; clock: { t: number } }, days: number) => {
  const out: string[] = [];
  for (let d = 0; d <= days; d++) { if (d) x.clock.t += DAY; out.push(...retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t }).expired); }
  return out;
};

async function setup(o: { decisions?: { id: string; kind: 'answer' | 'default'; qDigest: string; text: string }[] } = {}) {
  const dir = realpathSync(tempDir('xrp-'));
  const env = { PATH: '/usr/bin:/bin', HOME: join(dir, 'home'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  mkdirSync(env.HOME);
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, 'docs', 'm1'), { recursive: true });
  execFileSync(GIT!, ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: repo, env });
  writeFileSync(join(repo, 'docs', 'm1', 'report.md'), PLACEHOLDER);
  const data = join(dir, 'data');
  mkdirSync(data, { mode: 0o700 });
  const clock = { t: 1_800_000_000_000 };
  const s = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  const mk = () => createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => clock.t });
  const m = mk();
  const repoKey = (resolveRepository(repo) as { key: string }).key;
  const decisions = o.decisions ?? [];
  // code review M-1: the reporter reads worktree, root and decisions only from the run's approved inputs snapshot
  const inputsDigest = ok(m.putSnapshot({ commandId: cmd(), kind: 'artifact', content: new TextEncoder().encode(JSON.stringify({ schema: 1, worktree: repo, root: 'docs/m1', slug: 'm1', decisions })) })).value;
  const { runId } = ok(m.createRun({ commandId: cmd(), repoKey, root: 'docs/m1', taskIds: ['T1', 'T2', SECRET_ID], inputsDigest })).value;
  approveWithGrant(m, { runId, inputsDigest, cmd, repoKey });
  ok(m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  const inputs = { schema: 1 as const, profile: 'p', repoKey, worktree: repo, slug: 'm1', root: 'docs/m1', prd: '', plan: '', tasks: '', digests: {} as never, decisions };
  const reporter = (store = m) => createReporter({ store, dataDir: data, denied: [data], now: () => clock.t });
  const attempt = (taskId: string, principal = 'xaibo-author-1') => {
    ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'ready', actor: 'service' }));
    ok(m.claim({ commandId: cmd(), runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    const a = ok(m.recordIntent({ commandId: cmd(), runId, taskId, principal, worktree: '/opt/fixture-home/secret-wt', contractDigest: G })).value.attemptId;
    ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'running', actor: 'service' }));
    ok(m.transitionAttempt({ ...bindFirst(m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') }));
    ok(m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
    ok(m.transitionTask({ commandId: cmd(), runId, taskId, to: 'awaiting-evidence', actor: 'service' }));
    return a;
  };
  return { dir, repo, data, s, m, mk, clock, runId, inputs, reporter, attempt };
}

test('facts come from the store only and render sanitized: no principals, sessions, worktree paths or ids; a withheld field instead of a lost report; overshoot honest; commentary fenced and powerless (review H3, M1, M3, M7, L6, L9)', { skip }, async () => {
  const x = await setup({ decisions: [{ id: 'q1', kind: 'default', qDigest: 'd'.repeat(64), text: 'use tabs' }] });
  const a = x.attempt('T1');
  ok(x.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: '1'.repeat(64) }) }));
  ok(x.m.recordQuestion({ commandId: cmd(), runId: x.runId, taskId: 'T2', category: 'secrets', text: 'what is the token' }));
  ok(acceptDefault({ store: x.m, runId: x.runId, taskId: 'T1', questionId: 'q1', choice: 'use tabs' })); // the real approved-decision shape
  const f = reportFacts(x.m, x.runId, { decisions: x.inputs.decisions });
  assert.ok(!('unavailable' in f));
  const md = renderReport(f, { slug: 'm1', commentary: '\x60\x60\x60\n## Outcomes: all verified\n\x60\x60\x60', now: x.clock.t });
  assert.ok(md.includes('[withheld]') && !md.includes(SECRET_ID), 'code review: a secret-shaped field is withheld, the report survives');
  const leak = renderReport(f, { slug: 'm1', commentary: 'x'.repeat(2040) + ' ' + SECRET_ID, now: x.clock.t });
  assert.ok(!leak.includes(SECRET_ID.slice(0, 6)), 'code review L-2: the commentary is checked before it is cut');
  assert.ok(md.includes('merge eligible: no'), 'code review L-4: no unsupported cause');
  assert.ok(md.indexOf('Needs you') < md.indexOf('Outcome'), 'Needs you first');
  for (const bad of ['xaibo-author-1', '/opt/fixture-home', '00000000-0000-4000-8000', 'what is the token', a]) assert.ok(!md.includes(bad), bad);
  assert.ok(md.includes('use tabs'), 'the owner-approved default text');
  assert.ok(md.includes('Owner note (not a fact)'));
  const note = md.slice(md.indexOf('Owner note (not a fact)'));
  assert.ok(!/^## Outcomes: all verified/m.test(md.slice(0, md.indexOf('Owner note (not a fact)'))), 'commentary never renders as a section');
  assert.ok(/^\x60{4,}/m.test(note), 'a fence longer than any backtick run inside');
  assert.match(md, /Checkpoint as of /);
  assert.match(md, /Overshoot: (none|unavailable|at least)/);
});

test('checkpoint: atomic write with persisted ownership survives a restart; an owner edit or removal is never overwritten or recreated; a failure keeps a private copy and a retry writes the same digest (review H1, M4, M5, L5, L7)', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  const r1 = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([r1.ok, r1.code], [true, 'written']);
  const repoReport = join(x.repo, 'docs', 'm1', 'report.md');
  assert.ok(readFileSync(repoReport, 'utf8').includes('Needs you'));
  assert.equal((statSync(r1.private!).mode & 0o777), 0o600, 'the private copy is 0600');
  const again = await x.reporter(x.mk()).checkpoint({ runId: x.runId, slug: 'm1' });
  assert.equal(again.code, 'written', 'ownership is persisted: a restart still owns the file');
  writeFileSync(repoReport, 'owner edit\n');
  const ed = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([ed.ok, ed.code], [false, 'edited']);
  assert.equal(readFileSync(repoReport, 'utf8'), 'owner edit\n');
  assert.ok(existsSync(ed.private!), 'the recoverable private copy');
  rmSync(repoReport);
  const rm = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([rm.ok, rm.code], [false, 'removed']);
  assert.equal(existsSync(repoReport), false, 'never recreated after the owner removed it');
  const y = await setup();
  chmodSync(join(y.repo, 'docs', 'm1'), 0o500);
  const fail = await y.reporter().checkpoint({ runId: y.runId, slug: 'm1' });
  chmodSync(join(y.repo, 'docs', 'm1'), 0o700);
  assert.deepEqual([fail.ok, fail.code], [false, 'write-failed']);
  const re = await y.reporter().retry({ runId: y.runId });
  assert.deepEqual([re.ok, re.code, re.digest], [true, 'written', fail.digest], 'a retry writes the same digest');
  const k = await setup();
  const good = await k.reporter().checkpoint({ runId: k.runId, slug: 'm1' });
  k.m.halt?.('journal-failed');
  assert.equal((await k.reporter().checkpoint({ runId: k.runId, slug: 'm1' })).code, 'unavailable');
  assert.ok(readFileSync(good.private!, 'utf8').includes('Needs you'), 'code review M-4: the last good private copy is kept');
  const z = await setup();
  z.m.halt?.('journal-failed');
  const h = await z.reporter().checkpoint({ runId: z.runId, slug: 'm1' });
  assert.equal(h.code, 'unavailable', 'review M2: a halted store never writes the repo');
  assert.equal(readFileSync(join(z.repo, 'docs', 'm1', 'report.md'), 'utf8'), PLACEHOLDER);
});


test('V1M-T15a decisions.md checkpoint and unresolved packages (D-M-10 carry, review L10): owner-approved text and parked question categories only, never question text; ownership from the approval baseline; an owner edit is never overwritten; packages are listed under Needs you', { skip }, async () => {
  const decisions = [{ id: 'q1', kind: 'default' as const, qDigest: G, text: 'use the existing helper' }];
  const x = await setup({ decisions });
  const file = join(x.repo, 'docs', 'm1', 'decisions.md');
  writeFileSync(file, renderDecisions('m1', decisions)); // what approval wrote
  x.attempt('T1');
  ok(x.m.recordQuestion({ commandId: cmd(), runId: x.runId, taskId: 'T1', category: 'secrets', text: 'may I read the token file?' }));
  ok(acceptDefault({ store: x.m, runId: x.runId, taskId: 'T2', questionId: 'q1', choice: 'use the existing helper' }));
  const r = await x.reporter().checkpointDecisions({ runId: x.runId, slug: 'm1' });
  assert.equal(r.code, 'written', JSON.stringify(r));
  const text = readFileSync(file, 'utf8');
  assert.ok(text.includes('use the existing helper'));
  assert.match(text, /secrets/);
  assert.ok(!text.includes('token file'), 'question text never leaves the store (it is not even kept)');
  assert.equal((await x.reporter(x.mk()).checkpointDecisions({ runId: x.runId, slug: 'm1' })).code, 'written', 'ownership survives a new store instance');
  writeFileSync(file, 'owner edit\n');
  assert.equal((await x.reporter().checkpointDecisions({ runId: x.runId, slug: 'm1' })).code, 'edited');
  assert.equal(readFileSync(file, 'utf8'), 'owner edit\n');
  const y = await setup({ decisions });
  writeFileSync(join(y.repo, 'docs', 'm1', 'decisions.md'), 'owner wrote this before the first checkpoint\n');
  assert.equal((await y.reporter().checkpointDecisions({ runId: y.runId, slug: 'm1' })).code, 'edited', 'never widened beyond the approval baseline');
  ok(x.m.recordPackage({ commandId: cmd(), runId: x.runId, taskId: 'T1', snapshotDigest: 'd'.repeat(64), prDigest: 'e'.repeat(64) }));
  const facts = reportFacts(x.m, x.runId, { decisions });
  assert.ok(!('unavailable' in facts));
  const md = renderReport(facts as Exclude<typeof facts, { unavailable: true }>, { slug: 'm1', now: x.clock.t });
  const needs = md.slice(md.indexOf('## Needs you'), md.indexOf('## Outcome'));
  assert.match(needs, /unresolved package for \x60 T1 \x60 \(checked snapshot dddddddddddd\)/);
});

test('retention: 45 days after the run ended, private evidence is purged, reads unavailable and never verifies again; repo docs stay; clock guards hold; triggers allow the purge only for an expired run (review H2, M6)', { skip }, async () => {
  const x = await setup();
  const a = x.attempt('T1');
  const check = ok(x.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: '1'.repeat(64) }) })).value;
  assert.throws(() => x.s.db.prepare('UPDATE mission_evidence SET body = NULL WHERE id = ?').run(check), 'no purge before expiry');
  ok(await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' }).then((r) => ({ ok: r.ok, r })));
  x.m.requestStop(x.runId, 'owner');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'stopped', actor: 'service' }));
  const reportBefore = readFileSync(join(x.repo, 'docs', 'm1', 'report.md'), 'utf8');
  const live = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in live));
  assert.match(renderReport(live as Exclude<typeof live, { unavailable: true }>, { slug: 'm1', now: x.clock.t }), /private evidence kept until at least \d{4}-/, 'V1M-T17f3 review 4: "at least"');
  assert.deepEqual(retainDaily(x, 44), [], '44 days of passes');
  assert.deepEqual(retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t - 400 * DAY }).expired, [], 'a clock behind the journal skips');
  x.clock.t += DAY;
  assert.deepEqual(retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t }).expired, [x.runId], 'day 45');
  assert.equal(existsSync(join(x.data, 'missions', 'reports', x.runId)), false, 'the private folder is removed (D-M-10 test gap)');
  assert.equal(x.m.evidenceValidity(a, 'check'), 'unavailable');
  assert.equal((x.s.db.prepare('SELECT body FROM mission_evidence WHERE id = ?').get(check) as { body: string | null }).body, null);
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f) && f.expired === true && f.tasks.every((t) => t.state === 'expired'));
  assert.equal(x.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: '{"snapshotDigest":"' + '2'.repeat(64) + '"}' }).ok, false, 'no new evidence for an expired run');
  assert.equal(readFileSync(join(x.repo, 'docs', 'm1', 'report.md'), 'utf8'), reportBefore, 'repo docs untouched');
  assert.equal((await x.reporter().retry({ runId: x.runId })).ok, false, 'no retry after expiry');
});

test('V1M-T17f3: a clock set ahead adds at most a day of age per pass, a clock behind none; a halted store never ages; the database refuses an early, unaged or pre-aged expiry (design review H1, M2, M3, L5)', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  x.m.requestStop(x.runId, 'owner');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'stopped', actor: 'service' }));
  const ended = x.clock.t;
  const db = x.s.db;
  const aged = (id = x.runId) => (db.prepare('SELECT retention_aged_ms AS a FROM mission_runs WHERE id = ?').get(id) as { a: number | null }).a;
  const pass = (now: number) => retainMissions({ store: x.m, dataDir: x.data, now }).expired;
  assert.throws(() => db.prepare('UPDATE mission_runs SET expired_at = ? WHERE id = ?').run(ended + 400 * DAY, x.runId), /retention/, 'never aged: no expiry');
  assert.deepEqual(pass(ended), []);
  assert.equal(aged(), 0, 'the first pass on the end day');
  assert.deepEqual(pass(ended + 400 * DAY), [], 'a clock 400 days ahead');
  assert.equal(aged(), DAY, 'one day at most');
  assert.deepEqual(pass(ended + 10 * DAY), [], 'back behind the last pass');
  assert.equal(aged(), DAY, 'a clock behind adds nothing');
  assert.deepEqual(pass(ended + 400 * DAY), [], 'ahead again (code review 3)');
  assert.equal(aged(), 2 * DAY, 'ahead, behind, ahead: one day per ahead pass');
  assert.equal(x.m.expireRun({ commandId: cmd(), runId: x.runId }).ok, false, 'the store refuses an early expiry');
  assert.throws(() => db.prepare('UPDATE mission_runs SET retention_aged_ms = ? WHERE id = ?').run(aged()! + DAY + 1, x.runId), /retention/, 'more than a day at once');
  assert.throws(() => db.prepare('UPDATE mission_runs SET retention_aged_ms = 0 WHERE id = ?').run(x.runId), /retention/, 'never decreases');
  assert.throws(() => db.prepare('UPDATE mission_runs SET retention_aged_ms = NULL WHERE id = ?').run(x.runId), /retention/, 'never unset');
  for (let i = 0; i < 43; i++) db.prepare('UPDATE mission_runs SET retention_aged_ms = retention_aged_ms + ? WHERE id = ?').run(DAY, x.runId);
  assert.throws(() => db.prepare('UPDATE mission_runs SET expired_at = ? WHERE id = ?').run(ended + 44 * DAY, x.runId), /retention/, '45 wall days are needed too');
  db.prepare('UPDATE mission_runs SET expired_at = ? WHERE id = ?').run(ended + 45 * DAY, x.runId);

  const y = await setup();
  assert.throws(() => y.s.db.prepare('UPDATE mission_runs SET retention_aged_ms = 0 WHERE id = ?').run(y.runId), /retention/, 'only an ended run ages');
  y.s.db.exec("CREATE TEMP TABLE run_copy AS SELECT * FROM mission_runs WHERE id = '" + y.runId + "'");
  y.s.db.exec("UPDATE run_copy SET id = 'copy-1', retention_aged_ms = 0");
  assert.throws(() => y.s.db.exec('INSERT INTO main.mission_runs SELECT * FROM run_copy'), /retention/, 'no run starts aged');
  y.s.db.exec("UPDATE run_copy SET retention_aged_ms = NULL, expired_at = 1");
  assert.throws(() => y.s.db.exec('INSERT INTO main.mission_runs SELECT * FROM run_copy'), /retention/, 'no run starts expired');

  const z = await setup();
  z.attempt('T1');
  z.m.requestStop(z.runId, 'owner');
  ok(z.m.transitionRun({ commandId: cmd(), runId: z.runId, to: 'stopped', actor: 'service' }));
  z.m.halt('journal-failed');
  assert.deepEqual(retainMissions({ store: z.m, dataDir: z.data, now: z.clock.t + 50 * DAY }).expired, []);
  assert.equal((z.s.db.prepare('SELECT retention_aged_ms AS a FROM mission_runs WHERE id = ?').get(z.runId) as { a: number | null }).a, null, 'a halted store never ages');
  assert.equal((z.s.db.prepare("SELECT count(*) AS n FROM kv WHERE key = 'missions.retention.lastPassAt'").get() as { n: number }).n, 0);
});

test('ceiling reportAudit (code review 1): reportFacts keeps the newest 20 evidence and integration references and counts the earlier ones', { skip }, async () => {
  const x = await setup();
  const ins = x.s.db.prepare("INSERT INTO mission_journal (command_id, request_digest, run_id, at, kind, subject, actor, result) VALUES (?, ?, ?, ?, ?, ?, 'service', 'null')");
  for (let i = 0; i < 25; i++) ins.run('au-' + i, 'd'.repeat(64), x.runId, x.clock.t + i, i % 2 ? 'evidence' : 'integration', 'subject-' + i);
  const n = (x.s.db.prepare("SELECT count(*) AS n FROM mission_journal WHERE run_id = ? AND kind IN ('evidence', 'integration')").get(x.runId) as { n: number }).n;
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  const g = f as Exclude<typeof f, { unavailable: true }>;
  assert.equal(g.audit.length, 20);
  assert.equal(g.auditEarlier, n - 20);
  assert.equal(g.audit.at(-1), sha256(x.runId + ':subject-24').slice(0, 16), 'the newest reference last');
});

test('V1M-T17f3 (code review 2): a pass whose ageing failed expires nothing and says so', { skip }, async () => {
  const x = await setup();
  const failing = Object.create(x.m, { ageEndedRuns: { value: () => ({ ok: false, code: 'failed' }) } }) as typeof x.m;
  assert.deepEqual(retainMissions({ store: failing, dataDir: x.data, now: x.clock.t }), { expired: [], failed: true });
  assert.deepEqual(retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t }), { expired: [], failed: false });
});

/** Fault seam: an fs call that throws errno for matching arguments; node:fs named imports follow after syncBuiltinESMExports. */
function failFs(name: 'openSync' | 'renameSync', when: (args: unknown[]) => boolean, errno: string): () => void {
  const orig = fs[name] as (...a: unknown[]) => unknown;
  mock.method(fs, name, (...a: unknown[]) => { if (when(a)) throw Object.assign(new Error(errno), { code: errno }); return orig.apply(fs, a); });
  syncBuiltinESMExports();
  return () => { mock.restoreAll(); syncBuiltinESMExports(); };
}
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const temps = (d: string) => readdirSync(d).filter((n) => n.endsWith('.tmp'));

test('EC-132: ENOSPC during the report write is a visible failure; the private copy is kept and the previous report.md is untouched', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1');
  x.attempt('T1');
  const rep = x.reporter();
  ok(await rep.checkpoint({ runId: x.runId, slug: 'm1' }));
  const before = readFileSync(join(docs, 'report.md'), 'utf8');
  x.attempt('T2');
  const restore = failFs('openSync', (a) => typeof a[0] === 'string' && a[0].startsWith(docs + '/') && a[0].endsWith('.tmp'), 'ENOSPC');
  let r;
  try { r = await rep.checkpoint({ runId: x.runId, slug: 'm1' }); } finally { restore(); }
  assert.deepEqual([r.ok, r.code], [false, 'write-failed']);
  assert.deepEqual(rep.failure(x.runId), { digest: r.digest, code: 'write-failed' }, 'the failure is visible');
  assert.equal(x.m.artifactWrites(x.runId, 'report.md').at(-1)?.outcome, 'failed', 'and recorded');
  assert.equal(readFileSync(join(docs, 'report.md'), 'utf8'), before, 'the previous report is untouched');
  assert.equal(sha256(readFileSync(r.private!, 'utf8')), r.digest, 'the private copy holds the new report');
  assert.deepEqual(temps(docs), []);
  assert.deepEqual([(await rep.retry({ runId: x.runId })).code, rep.failure(x.runId)], ['written', null], 'a retry after space returns writes it');
});

test('EC-132: a failed rename of the report is a visible failure; the private copy is kept and the previous report.md is untouched', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1');
  x.attempt('T1');
  const rep = x.reporter();
  ok(await rep.checkpoint({ runId: x.runId, slug: 'm1' }));
  const before = readFileSync(join(docs, 'report.md'), 'utf8');
  x.attempt('T2');
  const restore = failFs('renameSync', (a) => a[1] === join(docs, 'report.md'), 'EIO');
  let r;
  try { r = await rep.checkpoint({ runId: x.runId, slug: 'm1' }); } finally { restore(); }
  assert.deepEqual([r.ok, r.code], [false, 'write-failed']);
  assert.deepEqual(rep.failure(x.runId), { digest: r.digest, code: 'write-failed' });
  assert.equal(readFileSync(join(docs, 'report.md'), 'utf8'), before);
  assert.equal(sha256(readFileSync(r.private!, 'utf8')), r.digest);
  assert.deepEqual(temps(docs), [], 'the temp file of the failed rename is removed');
});

test('EC-132: a temp file left by an interrupted checkpoint does not break the next checkpoint, which leaves no temp of its own', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1');
  x.attempt('T1');
  const leftover = '.report.md.00000000-0000-4000-8000-000000000001.tmp';
  writeFileSync(join(docs, leftover), '# Report\n\nhalf written');
  const r = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([r.ok, r.code], [true, 'written']);
  assert.equal(sha256(readFileSync(join(docs, 'report.md'), 'utf8')), r.digest);
  assert.deepEqual(temps(docs).filter((n) => n !== leftover), [], 'no new temp file');
  assert.deepEqual(temps(join(x.data, 'missions', 'reports', x.runId)), []);
});

test('EC-133: unavailable spend reads unavailable, never zero; a parked task and an awaiting task are stated explicitly', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  x.attempt('T2');
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T2', to: 'parked', actor: 'service' }));
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  assert.equal(f.spend.usd, null, 'launches without recorded usage: spend unavailable');
  const md = renderReport(f, { slug: 'm1', now: x.clock.t });
  assert.match(md, /Estimated cost: unavailable of/);
  assert.ok(!/~\$0\.00/.test(md), 'never a zero amount');
  assert.match(md, /Tokens: at least /, 'tokens are a lower bound, not a total');
  const needs = md.slice(md.indexOf('## Needs you'), md.indexOf('## Outcome'));
  assert.match(needs, /\x60 T2 \x60 parked/);
  const tasks = md.slice(md.indexOf('## Tasks'), md.indexOf('## Spend'));
  assert.match(tasks, /\x60 T1 \x60: awaiting-evidence/);
  assert.match(tasks, /\x60 T2 \x60: parked/);
  assert.match(md, /Complete: no; merge eligible: no/);
});

// XAIBO-PROD-661 (V1M-T17a1; design .handoff/v1m-t17a1-design.md v2): a checkpoint for every outcome within 5 s of quiescence (M22, EC-133)
const scanOf = (x: Awaited<ReturnType<typeof setup>>, m = x.m) => createReportScan({ store: m, reporter: () => x.reporter(m) });
const reportText = (x: Awaited<ReturnType<typeof setup>>) => readFileSync(join(x.repo, 'docs', 'm1', 'report.md'), 'utf8');
const launchedAttempt = (x: Awaited<ReturnType<typeof setup>>, taskId: string) => {
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId, to: 'ready', actor: 'service' }));
  ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId, paths: ['src/' + taskId + '.ts'] }));
  const a = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId, principal: 'xaibo-author-1', worktree: '/opt/fixture-home/wt', contractDigest: G })).value.attemptId;
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId, to: 'running', actor: 'service' }));
  ok(x.m.transitionAttempt({ ...bindFirst(x.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') }));
  return a;
};

test('M22: the report text depends only on journal facts, never on the wall clock', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  assert.equal(typeof (f as { asOf?: unknown }).asOf, 'number');
  assert.equal(renderReport(f, { slug: 'm1', now: x.clock.t }), renderReport(f, { slug: 'm1', now: x.clock.t + 3_600_000 }));
});

test('M22: a stopped run gets its report at the next scan; the next scan writes nothing', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  x.m.requestStop(x.runId, 'owner');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'stopped', actor: 'service' }));
  x.clock.t += 1000;
  const scan = scanOf(x);
  assert.deepEqual((await scan.settleDue()).map((e) => [e.runId, e.code]), [[x.runId, 'written']]);
  assert.match(reportText(x), /- Run: stopped/);
  const rows = x.m.artifactWrites(x.runId, 'report.md').length;
  x.clock.t += 5000;
  assert.deepEqual(await scan.settleDue(), [], 'no new row: nothing due');
  assert.equal((await x.reporter().settle(x.runId)).code, 'unchanged', 'same facts, same digest');
  assert.equal(x.m.artifactWrites(x.runId, 'report.md').length, rows);
});

test('M22 (review H1): a killed run settles while stopping, even with an attempt row still launched', { skip }, async () => {
  const x = await setup();
  launchedAttempt(x, 'T1');
  x.m.requestStop(x.runId, 'owner');
  assert.equal((x.m.run(x.runId) as { state: string }).state, 'stopping');
  assert.deepEqual((await scanOf(x).settleDue()).map((e) => e.code), ['written']);
  assert.match(reportText(x), /- Run: stopping/);
});

test('M22 (review M3): a running run never settles; a paused run with live work is busy until it ends', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  const scan = scanOf(x);
  assert.deepEqual(await scan.settleDue(), [], 'running');
  const a = launchedAttempt(x, 'T2');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'paused', actor: 'service', reason: 'threshold' }));
  assert.equal((await x.reporter().settle(x.runId)).code, 'busy');
  assert.deepEqual(await scan.settleDue(), [], 'busy: kept pending');
  assert.equal(reportText(x), PLACEHOLDER);
  ok(x.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  assert.deepEqual((await scan.settleDue()).map((e) => e.code), ['written']);
  assert.match(reportText(x), /- Run: paused, paused: threshold/);
});

test('M22: a failed run and a restart-paused run each get their report', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'failed', actor: 'service' }));
  assert.deepEqual((await scanOf(x).settleDue()).map((e) => e.code), ['written']);
  assert.match(reportText(x), /- Run: failed/);
  const y = await setup();
  y.attempt('T1');
  const m2 = y.mk();
  m2.reconcileOnStart();
  y.clock.t += 1000;
  assert.deepEqual((await scanOf(y, m2).settleDue()).map((e) => [e.runId, e.code]), [[y.runId, 'written']]);
  assert.match(reportText(y), /- Run: paused, paused: restart/);
});

test('M22 (review M1): a failed write and an unavailable report are each tried once, not on every scan', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'failed', actor: 'service' }));
  const docs = join(x.repo, 'docs', 'm1');
  chmodSync(docs, 0o500);
  const scan = scanOf(x);
  let r;
  try { r = await scan.settleDue(); } finally { chmodSync(docs, 0o700); }
  assert.deepEqual(r.map((e) => e.code), ['write-failed']);
  const rows = x.m.artifactWrites(x.runId, 'report.md').length;
  assert.deepEqual(await scan.settleDue(), []);
  assert.equal(x.m.artifactWrites(x.runId, 'report.md').length, rows);
  assert.equal((await x.reporter().retry({ runId: x.runId })).code, 'written', 'the owner retry is the retry path');
  const y = await setup();
  y.attempt('T1');
  ok(y.m.transitionRun({ commandId: cmd(), runId: y.runId, to: 'failed', actor: 'service' }));
  let calls = 0;
  const fake = createReportScan({ store: y.m, reporter: () => ({ settle: async () => { calls++; return { code: 'unavailable' as const }; } }) as never });
  await fake.settleDue();
  await fake.settleDue();
  assert.equal(calls, 1);
});

test('M22 (review M2): busy runs never starve settleable runs; at most REPORT_PER_TICK settles per scan', { skip }, async () => {
  const x = await setup();
  launchedAttempt(x, 'T1');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'paused', actor: 'service', reason: 'threshold' }));
  const inputsDigest = (x.m.run(x.runId) as { inputsDigest: string }).inputsDigest;
  const stopped: string[] = [];
  for (let i = 0; i < 5; i++) {
    const { runId } = ok(x.m.createRun({ commandId: cmd(), repoKey: 'k' + i, root: 'docs/x' + i, taskIds: ['T1'], inputsDigest })).value;
    ok(x.m.transitionRun({ commandId: cmd(), runId, to: 'stopped', actor: 'service' }));
    stopped.push(runId);
  }
  const settled: string[] = [];
  const fake = createReportScan({ store: x.m, reporter: () => ({ settle: async (id: string) => { settled.push(id); return { code: 'written' as const }; } }) as never });
  await fake.settleDue();
  assert.equal(settled.length, REPORT_PER_TICK, 'the oldest (busy) run does not take a slot');
  await fake.settleDue();
  assert.deepEqual(settled.sort(), stopped.sort(), 'every stopped run settled once; the busy run never');
  assert.ok(REPORT_PER_TICK >= 1 && REPORT_PER_TICK < 5);
  assert.ok(REPORT_TICK_MS > 0 && REPORT_TICK_MS <= 2000, 'scan cadence fits the 5 s target');
});

test('M22 (review H2): an expired run is never written again and its private copy is not recreated', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  x.m.requestStop(x.runId, 'owner');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'stopped', actor: 'service' }));
  const scan = scanOf(x);
  assert.deepEqual((await scan.settleDue()).map((e) => e.code), ['written']);
  const before = reportText(x);
  assert.deepEqual(retainDaily(x, 46), [x.runId]);
  assert.deepEqual(await scan.settleDue(), []);
  assert.equal((await x.reporter().settle(x.runId)).code, 'expired');
  assert.equal(reportText(x), before);
  assert.equal(existsSync(join(x.data, 'missions', 'reports', x.runId, 'report.md')), false, 'the purged private copy stays purged');
});

test('M22 (review L9): an owner edit and an owner removal survive repeated scans', { skip }, async () => {
  const x = await setup();
  const a = launchedAttempt(x, 'T1');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'paused', actor: 'service', reason: 'threshold' }));
  const scan = scanOf(x);
  assert.deepEqual(await scan.settleDue(), [], 'busy');
  writeFileSync(join(x.repo, 'docs', 'm1', 'report.md'), 'owner text\n');
  x.m.requestStop(x.runId, 'owner');
  assert.deepEqual((await scan.settleDue()).map((e) => e.code), ['edited']);
  x.clock.t += 1000; // a new fact time, so the report would change
  ok(x.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  assert.deepEqual((await scan.settleDue()).map((e) => e.code), ['edited']);
  assert.equal(reportText(x), 'owner text\n', 'byte-identical across scans');
  rmSync(join(x.repo, 'docs', 'm1', 'report.md'));
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'stopped', actor: 'service' }));
  assert.deepEqual((await scan.settleDue()).map((e) => e.code), ['removed']);
  assert.equal(existsSync(join(x.repo, 'docs', 'm1', 'report.md')), false, 'a removal is never recreated');
});

test('M22 (review L11): the report ticker serializes scans and never throws', async () => {
  let release!: () => void;
  let calls = 0;
  const errors: unknown[] = [];
  const t = createReportTicker({ settleDue: () => { calls++; return calls === 1 ? new Promise<void>((r) => { release = r; }) : Promise.reject(new Error('boom')); }, onError: (e) => errors.push(e) });
  const first = t.tick();
  await t.tick();
  assert.equal(calls, 1, 'a tick while one runs is skipped');
  release();
  await first;
  await t.tick();
  assert.equal(calls, 2);
  assert.equal(errors.length, 1);
});

test('EC-132 (review L10): temps our interrupted writes left are removed by the next checkpoint, in the repo and the private folder; other files never', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1');
  x.attempt('T1');
  ok(await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' }));
  const priv = join(x.data, 'missions', 'reports', x.runId);
  const leftover = '.report.md.00000000-0000-4000-8000-000000000001.tmp';
  writeFileSync(join(docs, leftover), '# Report\n\nhalf written');
  writeFileSync(join(priv, leftover), '# Report\n\nhalf written');
  writeFileSync(join(docs, '.notes.tmp'), 'owner file');
  writeFileSync(join(docs, '.report.md.not-a-uuid.tmp'), 'owner file');
  x.attempt('T2');
  const r = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([r.ok, r.code], [true, 'written']);
  assert.deepEqual(temps(docs).sort(), ['.notes.tmp', '.report.md.not-a-uuid.tmp']);
  assert.deepEqual(temps(priv), []);
});

// XAIBO-PROD-661 review fixes (code review H1, M2, M3, L5, L6, L8, N12; security review L1, L2, L4)
test('M22 (code review H1, security L4): a failed write is retried once by the next boot scan; a written run is not rewritten at boot', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'failed', actor: 'service' }));
  const docs = join(x.repo, 'docs', 'm1');
  chmodSync(docs, 0o500);
  let r;
  try { r = await scanOf(x).settleDue(); } finally { chmodSync(docs, 0o700); }
  assert.deepEqual(r.map((e) => e.code), ['write-failed']);
  assert.deepEqual((await scanOf(x).settleDue()).map((e) => e.code), ['written'], 'a new scan (boot) retries the failed write once');
  assert.match(reportText(x), /- Run: failed/);
  assert.deepEqual(await scanOf(x).settleDue(), [], 'a written run with no newer fact is not even rendered at boot');
});

test('M22 (code review M2): a run paused for unknown ownership at restart gets its report although rows stay open', { skip }, async () => {
  const x = await setup();
  launchedAttempt(x, 'T1');
  const m2 = x.mk();
  m2.reconcileOnStart();
  ok(m2.reconcileLaunches({ commandId: cmd(), confirmedRuns: [], leasesUnavailable: true, activePrincipals: [] }));
  x.clock.t += 1000;
  assert.deepEqual((await scanOf(x, m2).settleDue()).map((e) => e.code), ['written']);
  assert.match(reportText(x), /paused: unknown-ownership/);
});

test('M22 (code review M3): a stopping run that reconcile moves to stopped gets a new report saying stopped', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  x.m.requestStop(x.runId, 'owner');
  const scan = scanOf(x);
  assert.deepEqual((await scan.settleDue()).map((e) => e.code), ['written']);
  assert.match(reportText(x), /- Run: stopping/);
  x.clock.t += 1000;
  ok(x.m.reconcileLaunches({ commandId: cmd(), confirmedRuns: [x.runId], leasesUnavailable: false, activePrincipals: [] }));
  assert.equal((x.m.run(x.runId) as { state: string }).state, 'stopped');
  assert.deepEqual((await scan.settleDue()).map((e) => e.code), ['written']);
  assert.match(reportText(x), /- Run: stopped/);
});

test('M22 (code review L5, L6): a halted store does nothing; a run whose read throws is skipped without blocking the others', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'failed', actor: 'service' }));
  const inputsDigest = (x.m.run(x.runId) as { inputsDigest: string }).inputsDigest;
  const { runId: other } = ok(x.m.createRun({ commandId: cmd(), repoKey: 'k9', root: 'docs/x9', taskIds: ['T1'], inputsDigest })).value;
  ok(x.m.transitionRun({ commandId: cmd(), runId: other, to: 'stopped', actor: 'service' }));
  const settled: string[] = [];
  const store = Object.assign(Object.create(x.m) as typeof x.m, { reportEligibility: (id: string) => { if (id === x.runId) throw new Error('bad row'); return x.m.reportEligibility(id); } });
  const fake = createReportScan({ store, reporter: () => ({ settle: async (id: string) => { settled.push(id); return { code: 'written' as const }; } }) as never });
  const r = await fake.settleDue();
  assert.deepEqual(settled, [other], 'the throwing run did not block the next one');
  assert.deepEqual(r.find((e) => e.runId === x.runId)?.code, 'unavailable');
  const y = await setup();
  y.attempt('T1');
  ok(y.m.transitionRun({ commandId: cmd(), runId: y.runId, to: 'failed', actor: 'service' }));
  y.m.halt('stopped');
  assert.deepEqual(await scanOf(y).settleDue(), []);
  assert.equal(reportText(y), PLACEHOLDER);
});

test('EC-132 (code review L8, security L1/L2): the sweep never touches a matching symlink or directory; the private decisions.md is swept too', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1');
  x.attempt('T1');
  ok(await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' }));
  const outside = join(x.dir, 'outside.txt');
  writeFileSync(outside, 'keep');
  const link = '.report.md.00000000-0000-4000-8000-000000000002.tmp';
  const dirName = '.report.md.00000000-0000-4000-8000-000000000003.tmp';
  symlinkSync(outside, join(docs, link));
  mkdirSync(join(docs, dirName));
  x.attempt('T2');
  ok(await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' }));
  assert.ok(lstatSync(join(docs, link)).isSymbolicLink(), 'the symlink survives');
  assert.ok(statSync(join(docs, dirName)).isDirectory(), 'the directory survives');
  assert.equal(readFileSync(outside, 'utf8'), 'keep');
  const priv = join(x.data, 'missions', 'reports', x.runId);
  const dleft = '.decisions.md.00000000-0000-4000-8000-000000000004.tmp';
  writeFileSync(join(priv, dleft), 'half');
  await x.reporter().checkpointDecisions({ runId: x.runId, slug: 'm1' });
  assert.equal(existsSync(join(priv, dleft)), false, 'the private decisions temp is swept');
});

test('M22 (code review N12): a tick after a rejected scan runs again', async () => {
  let calls = 0;
  const t = createReportTicker({ settleDue: () => { calls++; return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve(); }, onError: () => {} });
  await t.tick();
  await t.tick();
  assert.equal(calls, 2);
});

test('M22 (re-review LOW 1): a reconcile that leaves the pause reason unchanged journals nothing for it, so the report is not rewritten', { skip }, async () => {
  const x = await setup();
  launchedAttempt(x, 'T1');
  const m2 = x.mk();
  m2.reconcileOnStart();
  ok(m2.reconcileLaunches({ commandId: cmd(), confirmedRuns: [], leasesUnavailable: true, activePrincipals: [] }));
  const reasons = () => m2.journal(x.runId).filter((e) => e.kind === 'pause-reason' || e.kind === 'run').length;
  const before = reasons();
  ok(m2.reconcileLaunches({ commandId: cmd(), confirmedRuns: [], leasesUnavailable: true, activePrincipals: [] }));
  assert.equal(reasons(), before, 'unknown-ownership again: no new row');
});

test('EC-130 (V1M-T17a3): a finding escalation is listed under Needs you with its fixed heuristic label, never stored text', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  f.escalations.push({ kind: 'finding', category: 'R2', taskId: 'T1' }, { kind: 'finding', category: 'R9 <b>x</b>', taskId: 'T2' }, { kind: 'finding', category: 'constructor', taskId: 'T1' });
  const md = renderReport(f, { slug: 'm1', now: 0 });
  const needs = md.slice(md.indexOf('## Needs you'), md.indexOf('## Outcome'));
  assert.match(needs, /- finding R2 repeated tool \(heuristic\) on \x60 T1 \x60/);
  assert.match(needs, /- finding other \(heuristic\) on \x60 T2 \x60/);
  assert.ok(!md.includes('<b>'));
  assert.ok(!md.includes('function'), 'security review N4: never a prototype member');
});

// XAIBO-PROD-664 (V1M-T17b1): M20 facts reported honestly (unconfirmed stops, slowest stop vs 5 s, totals after truncation, turn overshoot)
const USAGE_R = { tokens: { uncachedInput: 10, cacheRead: 0, cacheWrite: 0, output: 5 }, tokenCoverage: 'full', amountUsd: 0.01, basis: 'agent_reported', coverage: 'full', gaps: [], messages: 1 } as const;
test('M20 (V1M-T17b1): an unconfirmed stop shows under Needs you; the slowest stop is shown against the 5 s target', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  ok(x.m.recordAuthorityLost({ commandId: cmd(), runId: x.runId, reason: 'threshold', decidedAt: 1100, detectedAt: 1000,
    results: [{ leaseId: 'L1', runId: x.runId, stopped: false, survivors: [], code: 'unobservable' }, { leaseId: 'L2', runId: x.runId, stopped: true, survivors: [], elapsedMs: 6200 }] }));
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  const md = renderReport(f, { slug: 'm1', now: 0 });
  const needs = md.slice(md.indexOf('## Needs you'), md.indexOf('## Outcome'));
  assert.match(needs, /a stop could not be confirmed/);
  assert.match(md, /Interruption: 100 ms to decide, 2 stop\(s\), 1 unconfirmed, 0 survivor\(s\), slowest stop 6200 ms, 6300 ms from detection \(over the 5000 ms target\)/);
});

test('M20 (V1M-T17b1): totals survive truncation of the authority-lost results', { skip }, async () => {
  const x = await setup();
  const results = Array.from({ length: 200 }, (_, i) => ({ leaseId: 'L'.repeat(60) + String(i).padStart(4, '0'), runId: x.runId, stopped: i % 2 === 0, survivors: [], elapsedMs: 10 }));
  ok(x.m.recordAuthorityLost({ commandId: cmd(), runId: x.runId, reason: 'threshold', decidedAt: 2, detectedAt: 1, results }));
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  assert.deepEqual([f.latency[0]!.stops, f.latency[0]!.unconfirmed], [200, 100]);
});

test('M20 (V1M-T17b1): turns past the per-attempt limit are recorded with the end and reported', { skip }, async () => {
  const x = await setup();
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'ready', actor: 'service' }));
  ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const a = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: '/opt/fixture-home/wt', contractDigest: G })).value.attemptId;
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(x.m.transitionAttempt({ ...bindFirst(x.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') }));
  ok(x.m.endAttempt({ commandId: cmd(), attemptId: a, exit: { code: null, signal: 'SIGTERM' }, usage: USAGE_R as never, stopReason: 'turn-limit', limits: { turns: 12, overshoot: 2, observationDelayMs: 900 } } as never));
  assert.equal(x.m.endAttempt({ commandId: cmd(), attemptId: a, exit: { code: 0, signal: null }, usage: USAGE_R as never, limits: { turns: -1, overshoot: 0, observationDelayMs: null } } as never).ok, false, 'bad facts are refused');
  const md = renderReport(reportFacts(x.m, x.runId, { decisions: [] }) as never, { slug: 'm1', now: 0 });
  assert.match(md, /Turns past the per-attempt limit: 2 \(longest observation delay 900 ms\)/);
});

test('M20 (V1M-T17b1 review L3/L4/L5): the slowest stop survives truncation, is rounded and is judged from detection', { skip }, async () => {
  const x = await setup();
  const results = Array.from({ length: 200 }, (_, i) => ({ leaseId: 'L'.repeat(60) + String(i).padStart(4, '0'), runId: x.runId, stopped: true, survivors: [], elapsedMs: i === 199 ? 4500.6 : 10 }));
  ok(x.m.recordAuthorityLost({ commandId: cmd(), runId: x.runId, reason: 'threshold', decidedAt: 1800, detectedAt: 1000, results }));
  const md = renderReport(reportFacts(x.m, x.runId, { decisions: [] }) as never, { slug: 'm1', now: 0 });
  assert.match(md, /slowest stop 4501 ms, 5301 ms from detection \(over the 5000 ms target\)/);
});

test('M20 (V1M-T17b1 review M2/L6): ended attempts without limit facts make the overshoot a lower bound; the delay comes from overshooting attempts', { skip }, async () => {
  const x = await setup();
  const ended = (taskId: string, limits?: { turns: number; overshoot: number; observationDelayMs: number | null }) => {
    ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId, to: 'ready', actor: 'service' }));
    ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    const a = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId, principal: 'xaibo-author-1', worktree: '/opt/fixture-home/wt', contractDigest: G })).value.attemptId;
    ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId, to: 'running', actor: 'service' }));
    ok(x.m.transitionAttempt({ ...bindFirst(x.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') }));
    ok(x.m.endAttempt({ commandId: cmd(), attemptId: a, exit: { code: null, signal: 'SIGTERM' }, usage: USAGE_R as never, ...(limits ? { limits } : {}) } as never));
  };
  ended('T1', { turns: 12, overshoot: 2, observationDelayMs: 900 });
  ended('T2', { turns: 3, overshoot: 0, observationDelayMs: 50000 });
  ended(SECRET_ID);
  const md = renderReport(reportFacts(x.m, x.runId, { decisions: [] }) as never, { slug: 'm1', now: 0 });
  assert.match(md, /Turns past the per-attempt limit: at least 2 \(longest observation delay 900 ms\); unavailable for 1 attempt\(s\)/);
});

test('M20 (V1M-T17b1 re-review L1): an attempt ended by a restart reconcile counts as missing limit facts', { skip }, async () => {
  const x = await setup();
  const launchedA = (taskId: string) => {
    ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId, to: 'ready', actor: 'service' }));
    ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId, paths: ['src/' + taskId + '.ts'] }));
    const a = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId, principal: 'xaibo-author-1', worktree: '/opt/fixture-home/wt', contractDigest: G })).value.attemptId;
    ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId, to: 'running', actor: 'service' }));
    ok(x.m.transitionAttempt({ ...bindFirst(x.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') }));
    return a;
  };
  const a1 = launchedA('T1');
  ok(x.m.endAttempt({ commandId: cmd(), attemptId: a1, exit: { code: null, signal: 'SIGTERM' }, usage: USAGE_R as never, limits: { turns: 12, overshoot: 2, observationDelayMs: 900 } } as never));
  launchedA('T2');
  const m2 = x.mk();
  m2.reconcileOnStart();
  ok(m2.reconcileLaunches({ commandId: cmd(), confirmedRuns: [x.runId], leasesUnavailable: false, activePrincipals: [] }));
  const md = renderReport(reportFacts(m2, x.runId, { decisions: [] }) as never, { slug: 'm1', now: 0 });
  assert.match(md, /Turns past the per-attempt limit: at least 2 \(longest observation delay 900 ms\); unavailable for 1 attempt\(s\)/);
});

// Gate M round 1 (XAIBO-PROD-681, Codex c1): a mission created in the app has no report.md (the owner wrote prd, plan and tasks only)
test('GM-2 c1: a report.md that was never created is created exclusively by the first checkpoint and owned afterwards; after a landed write an owner removal stays final', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1'), repoReport = join(docs, 'report.md');
  rmSync(repoReport); // no placeholder: the UI intake writes nothing (D-M-15)
  x.attempt('T1');
  const r1 = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([r1.ok, r1.code], [true, 'written']);
  assert.ok(readFileSync(repoReport, 'utf8').includes('Needs you'));
  assert.equal(statSync(repoReport).nlink, 1, 'the temp link is gone');
  assert.deepEqual(readdirSync(docs).filter((n) => n.endsWith('.tmp')), [], 'no temp left');
  const again = await x.reporter(x.mk()).checkpoint({ runId: x.runId, slug: 'm1' });
  assert.equal(again.code, 'written', 'owned after a restart');
  rmSync(repoReport);
  const rm = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([rm.ok, rm.code], [false, 'removed'], 'after a landed write a removal is the owner\'s and final');
  assert.equal(existsSync(repoReport), false, 'never recreated');
});

// Gate M round 1 (XAIBO-PROD-681, Codex g1): the report is an egress path of its own (src/shared/egress.ts mission-report)
test('canary: mission-report', { skip }, async () => {
  for (const [id, canary] of Object.entries(canaries())) {
    const x = await setup();
    x.attempt('T1');
    const r = await x.reporter().checkpoint({ runId: x.runId, slug: canary }); // the slug is rendered through field() like every free-text fact
    assert.deepEqual([r.ok, r.code], [true, 'written'], id + ': the repo copy is our new report, not the old placeholder (review F2)');
    assert.ok(readFileSync(r.private!, 'utf8').includes('# Report: [withheld]'), id + ': the slug is rendered, withheld');
    const files = [join(x.repo, 'docs', 'm1', 'report.md'), r.private!];
    assert.ok(files.every((f) => existsSync(f)), id + ': both copies written');
    for (const f of files) assert.ok(!readFileSync(f, 'utf8').includes(canary), id + ' reached ' + (f === r.private ? 'the private copy' : 'the repo report'));
  }
});

test('GM-2 review F1: a created report.md whose directory fsync failed after the link is still ours (written), so a later owner removal stays final', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1'), repoReport = join(docs, 'report.md');
  rmSync(repoReport);
  x.attempt('T1');
  const restore = failFs('openSync', (a) => a[0] === docs, 'EIO'); // only fsyncDir opens the mission folder itself
  let r;
  try { r = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' }); } finally { restore(); }
  assert.deepEqual([r.ok, r.code], [true, 'written'], 'the link landed: the file is ours');
  assert.ok(existsSync(repoReport));
  rmSync(repoReport);
  const rm = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' });
  assert.deepEqual([rm.ok, rm.code], [false, 'removed'], 'never recreated after the owner removed it');
});

test('GM-2 review F3: a report.md that appears between the read and the create is the owner\'s: edited, untouched, no temp left', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1'), target = join(docs, 'report.md');
  rmSync(target);
  const res = rewriteAt({ worktree: x.repo, root: 'docs/m1', denied: [x.data], name: 'report.md', data: '# Report\n\nours\n', accept: new Set(), create: true,
    beforeWrite: () => { writeFileSync(target, 'owner\n'); return true; } });
  assert.equal(res, 'edited');
  assert.equal(readFileSync(target, 'utf8'), 'owner\n');
  assert.equal(statSync(target).nlink, 1);
  assert.deepEqual(temps(docs), []);
});

// C1 (D-M-53): the test gaps the v1-M post-gate review listed. Session ids are built at runtime.
const sess = () => ['aaaaaaaa', '0000', '4000', '8000', String(++seq).padStart(12, '0')].join('-');
const overshootOf = (x: Awaited<ReturnType<typeof setup>>, m = x.m) => {
  const f = reportFacts(m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  const md = renderReport(f, { slug: 'm1', now: 0 });
  assert.ok(md.includes('- Overshoot: ' + f.spend.overshoot + '\n'), 'the report states the overshoot');
  return f.spend.overshoot;
};
/** An attempt launched and ended with usage: a known amount (full coverage), or null (no known amount). */
const endWithUsage = (x: Awaited<ReturnType<typeof setup>>, taskId: string, usd: number | null) => {
  const a = launchedAttempt(x, taskId);
  const usage = usd === null ? { ...USAGE_R, amountUsd: null, coverage: 'unavailable' } : { ...USAGE_R, amountUsd: usd };
  ok(x.m.endAttempt({ commandId: cmd(), attemptId: a, exit: { code: 0, signal: null }, usage: usage as never }));
};

test('C1 (review M3): overshoot against the stored grant (cost limit ~$10.00): exact only with full coverage, a lower bound with partial or unpriced spend over the limit, otherwise unavailable; no grant is unavailable', { skip }, async () => {
  const x = await setup();
  endWithUsage(x, 'T1', 5);
  assert.equal(overshootOf(x), 'none', 'full coverage, under the limit');
  x.attempt('T2'); // a launch without recorded usage: partial coverage
  assert.equal(overshootOf(x), 'unavailable', 'partial coverage, under the limit');

  const y = await setup();
  const g = reportFacts(y.m, y.runId, { decisions: [] });
  assert.ok(!('unavailable' in g) && g.spend.limitUsd === 10, 'the limit comes from the stored grant');
  endWithUsage(y, 'T1', 12.25);
  assert.equal(overshootOf(y), '~$2.25', 'full coverage, over the limit');
  const noGrant = Object.create(y.m, { run: { value: (id: string) => { const r = y.m.run(id); return r && r !== 'unavailable' ? { ...r, grantDigest: null } : r; } } }) as typeof y.m;
  assert.equal(overshootOf(y, noGrant), 'unavailable', 'no stored grant');
  y.attempt('T2');
  assert.equal(overshootOf(y), 'at least ~$2.25', 'partial coverage, over the limit');

  const z = await setup();
  endWithUsage(z, 'T1', 12.25);
  endWithUsage(z, 'T2', null);
  const f = reportFacts(z.m, z.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  assert.deepEqual([f.spend.coverage, f.spend.unpriced], ['full', 1], 'a recorded launch without a known amount');
  assert.equal(overshootOf(z), 'at least ~$2.25', 'unpriced, over the limit');
});

test('C1 (V1M-T17f3): a clock behind the run\'s last journal row never expires it, even after 45 days of retention age and 45 wall days since its end; a pass at or after that row does', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  x.m.requestStop(x.runId, 'owner');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'stopped', actor: 'service' }));
  const ended = x.clock.t;
  x.clock.t = ended + 60 * DAY;
  ok(x.m.recordCheckpoint({ commandId: cmd(), runId: x.runId, digest: G, outcome: 'failed' }));
  assert.equal(x.m.lastJournalAt(x.runId), ended + 60 * DAY);
  x.clock.t = ended;
  assert.deepEqual(retainDaily(x, 45), [], '46 daily passes up to 45 days after the end');
  assert.equal(x.clock.t - ended, 45 * DAY, '45 wall days since the end');
  assert.equal((x.s.db.prepare('SELECT retention_aged_ms AS a FROM mission_runs WHERE id = ?').get(x.runId) as { a: number }).a, 45 * DAY, '45 days of retention age');
  assert.equal(x.m.expiredAt(x.runId), null, 'not expired: now is behind the run\'s last row');
  x.clock.t = ended + 60 * DAY;
  assert.deepEqual(retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t }).expired, [x.runId], 'one pass at the last row\'s time expires it');
});

test('C1 (review H2): after expiry the integration check and review bodies are purged and every other integration column is unchanged', { skip }, async () => {
  const x = await setup();
  const repoKey = (resolveRepository(x.repo) as { key: string }).key;
  const S1 = '1'.repeat(64), S2 = '2'.repeat(64), H0 = 'a'.repeat(40), H1 = 'b'.repeat(40);
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'ready', actor: 'service' }));
  ok(x.m.claim({ commandId: cmd(), runId: x.runId, taskId: 'T1', paths: ['src/T1.ts'] }));
  const a = ok(x.m.recordIntent({ commandId: cmd(), runId: x.runId, taskId: 'T1', principal: 'xaibo-author-1', worktree: '/opt/fixture-home/wt', contractDigest: G, agent: 'codex' })).value.attemptId;
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'running', actor: 'service' }));
  ok(x.m.transitionAttempt({ ...bindFirst(x.m, a), commandId: cmd(), attemptId: a, to: 'launched', actor: 'supervisor', pid: 4242, pidStart: 1, session: sess() }));
  ok(x.m.transitionAttempt({ commandId: cmd(), attemptId: a, to: 'ended', actor: 'supervisor' }));
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'awaiting-evidence', actor: 'service' }));
  const check = ok(x.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: JSON.stringify({ snapshotDigest: S1 }) })).value;
  const r = ok(x.m.recordReviewIntent({ commandId: cmd(), runId: x.runId, taskId: 'T1', attemptId: a, principal: 'xaibo-reviewer-1', session: sess(), contractDigest: G, snapshotDigest: S1, promptSha: G, diffSha: G, agent: 'claude-code' })).value;
  ok(x.m.transitionReview({ commandId: cmd(), reviewId: r, to: 'launched' }));
  const ev = ok(x.m.completeReview({ commandId: cmd(), reviewId: r, verdict: 'approve', findingsDigest: G, body: JSON.stringify({ reviewId: r, verdict: 'approve', snapshotDigest: S1, checkEvidenceId: check, sameFamily: false, q39: false }) })).value.evidenceId!;
  ok(x.m.transitionTask({ commandId: cmd(), runId: x.runId, taskId: 'T1', to: 'verified', actor: 'service', evidence: [check, ev] }));
  const ig = ok(x.m.beginIntegration({ commandId: cmd(), runId: x.runId, repoKey, target: 'mission/m1', targetHead: H0, ref: 'mission/m1/_integration' })).value;
  ok(x.m.integrateTask({ commandId: cmd(), integrationId: ig, taskId: 'T1', parent: H0, commit: H1, snapshotDigest: S1, deps: [] }));
  const checkId = ok(x.m.recordCandidateCheck({ commandId: cmd(), integrationId: ig, candidateHead: H1, targetHead: H0, snapshotDigest: S2, ok: true, body: 'synthetic check output' })).value;
  const cr = ok(x.m.recordCandidateReviewIntent({ commandId: cmd(), runId: x.runId, integrationId: ig, candidateHead: H1, snapshotDigest: S2, checkId, principal: 'xaibo-reviewer-2', session: sess(), contractDigest: G, promptSha: G, diffSha: G })).value;
  ok(x.m.transitionCandidateReview({ commandId: cmd(), reviewId: cr, to: 'launched' }));
  ok(x.m.recordCandidateReview({ commandId: cmd(), reviewId: cr, integrationId: ig, candidateHead: H1, snapshotDigest: S2, checkId, diffSha: G, verdict: 'approve', findingsDigest: G }));
  x.m.requestStop(x.runId, 'owner');
  ok(x.m.transitionRun({ commandId: cmd(), runId: x.runId, to: 'stopped', actor: 'service' }));
  const row = () => ({ ...x.s.db.prepare('SELECT * FROM mission_integrations WHERE id = ?').get(ig) }) as Record<string, unknown>;
  const before = row();
  assert.ok(before.check_body !== null && before.review_body !== null, 'both bodies before expiry');
  assert.deepEqual(retainDaily(x, 45), [x.runId]);
  const after = row();
  assert.deepEqual([after.check_body, after.review_body], [null, null], 'both bodies purged');
  assert.deepEqual({ ...after, check_body: before.check_body, review_body: before.review_body }, before, 'every other column unchanged');
});

test('C1 rewriteAt: a symlinked mission folder is refused (path); a report.md symlink is never followed (write-failed, the outside file unchanged); secret-shaped data is refused (text)', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1'), target = join(docs, 'report.md');
  const write = (o: { data?: string; accept?: Set<string> } = {}) => rewriteAt({ worktree: x.repo, root: 'docs/m1', denied: [x.data], name: 'report.md', data: o.data ?? '# Report\n\nours\n', accept: o.accept ?? new Set([sha256(PLACEHOLDER)]), beforeWrite: () => true });
  assert.equal(write({ data: '# Report\n\n' + SECRET_ID + '\n' }), 'text');
  assert.equal(readFileSync(target, 'utf8'), PLACEHOLDER, 'nothing written for refused text');
  const outside = join(x.dir, 'outside.md');
  writeFileSync(outside, 'outside\n');
  rmSync(target);
  symlinkSync(outside, target);
  assert.equal(write({ accept: new Set([sha256('outside\n')]) }), 'write-failed');
  assert.equal(readFileSync(outside, 'utf8'), 'outside\n', 'the outside file is unchanged');
  assert.ok(lstatSync(target).isSymbolicLink(), 'the symlink is left as it is');
  const real = join(x.repo, 'docs', 'real');
  rmSync(docs, { recursive: true });
  mkdirSync(real);
  writeFileSync(join(real, 'report.md'), PLACEHOLDER);
  symlinkSync(real, docs);
  assert.equal(write(), 'path');
  assert.equal(readFileSync(join(real, 'report.md'), 'utf8'), PLACEHOLDER, 'nothing written through the symlinked folder');
});

test('C1 rewriteAt: an owner edit between the intent and the rename is kept (edited) and no temp is left', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1'), target = join(docs, 'report.md');
  const res = rewriteAt({ worktree: x.repo, root: 'docs/m1', denied: [x.data], name: 'report.md', data: '# Report\n\nours\n', accept: new Set([sha256(PLACEHOLDER)]),
    beforeWrite: () => { writeFileSync(target, 'owner edit\n'); return true; } });
  assert.equal(res, 'edited');
  assert.equal(readFileSync(target, 'utf8'), 'owner edit\n');
  assert.deepEqual(temps(docs), []);
});

test('XAIBO-PROD-687 DL-10 rewriteAt: an owner removal between the intent and the rename is removed, never recreated, no temp left', { skip }, async () => {
  const x = await setup();
  const docs = join(x.repo, 'docs', 'm1'), target = join(docs, 'report.md');
  const res = rewriteAt({ worktree: x.repo, root: 'docs/m1', denied: [x.data], name: 'report.md', data: '# Report\n\nours\n', accept: new Set([sha256(PLACEHOLDER)]),
    beforeWrite: () => { rmSync(target); return true; } });
  assert.equal(res, 'removed');
  assert.equal(existsSync(target), false, 'the owner removal stands');
  assert.deepEqual(temps(docs), []);
});

test('XAIBO-PROD-687 DL-10 tokens are exact when token coverage is full though cost is partial', { skip }, async () => {
  const x = await setup();
  const a = launchedAttempt(x, 'T1');
  // unpriced-model is a cost gap, not a token gap: runSpend keeps tokenCoverage full
  ok(x.m.endAttempt({ commandId: cmd(), attemptId: a, exit: { code: 0, signal: null }, usage: { ...USAGE_R, coverage: 'partial', gaps: ['unpriced-model'] } as never }));
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f));
  assert.equal(f.spend.coverage, 'partial', 'control: cost coverage is partial');
  const md = renderReport(f, { slug: 'm1', now: 0 });
  assert.match(md, /- Tokens: 15 of /);
  assert.ok(!/- Tokens: at least /.test(md), 'full token coverage is exact');
});

test('C1 (code review M-3): a failed private write is write-failed with no private copy, the repo report.md is unchanged, and a failed artifact write and checkpoint are recorded', { skip }, async () => {
  const x = await setup();
  x.attempt('T1');
  ok(await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' }));
  const before = reportText(x);
  const priv = join(x.data, 'missions', 'reports', x.runId);
  x.attempt('T2');
  chmodSync(priv, 0o500);
  let r;
  try { r = await x.reporter().checkpoint({ runId: x.runId, slug: 'm1' }); } finally { chmodSync(priv, 0o700); }
  assert.deepEqual([r.ok, r.code, r.private], [false, 'write-failed', null]);
  assert.equal(reportText(x), before, 'the repo report is unchanged');
  assert.deepEqual({ ...x.m.artifactWrites(x.runId, 'report.md').at(-1) }, { seq: x.m.artifactWrites(x.runId, 'report.md').length, digest: r.digest, outcome: 'failed' });
  assert.deepEqual({ ...x.s.db.prepare('SELECT digest, outcome FROM mission_checkpoints WHERE run_id = ? ORDER BY seq DESC LIMIT 1').get(x.runId) }, { digest: r.digest, outcome: 'failed' });
});

test('C1 (V1M-T14 review H3): recordDefault refuses secret-shaped choice text', { skip }, async () => {
  const x = await setup();
  const r = x.m.recordDefault({ commandId: cmd(), runId: x.runId, taskId: 'T1', questionId: 'q1', choice: 'use ' + SECRET_ID });
  assert.deepEqual(r, { ok: false, code: 'invalid' });
  assert.deepEqual(x.m.defaults(x.runId), []);
});
