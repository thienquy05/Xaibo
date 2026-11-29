// XAIBO-PROD-645 (V1M-T14; design .handoff/v1m-t14-design.md v2 and its security review): the morning report from journal facts
// only, rendered sanitized; atomic checkpoints with persisted ownership, a private recoverable copy and explicit failures; 45-day
// retention that purges private evidence, never restores verification and never touches repo docs, worktrees or refs. Synthetic only.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { resolveRepository } from '../../src/service/history/repository.ts';
import { resolveGit } from '../../src/service/worktrees/engine.ts';
import { createReporter, renderReport, reportFacts, retainMissions } from '../../src/service/missions/report.ts';
import { acceptDefault } from '../../src/service/missions/escalation.ts';
import { renderDecisions } from '../../src/service/missions/artifacts.ts';
import { tempDir } from '../helpers/tmp.ts';
import { bindFirst } from '../helpers/mission-grant.ts';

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
  ok(m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: G, inputsDigest } }));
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
  x.clock.t += 44 * DAY;
  assert.deepEqual(retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t }).expired, []);
  x.clock.t += 2 * DAY;
  assert.deepEqual(retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t - 400 * DAY }).expired, [], 'a clock behind the journal skips');
  assert.deepEqual(retainMissions({ store: x.m, dataDir: x.data, now: x.clock.t }).expired, [x.runId]);
  assert.equal(x.m.evidenceValidity(a, 'check'), 'unavailable');
  assert.equal((x.s.db.prepare('SELECT body FROM mission_evidence WHERE id = ?').get(check) as { body: string | null }).body, null);
  const f = reportFacts(x.m, x.runId, { decisions: [] });
  assert.ok(!('unavailable' in f) && f.expired === true && f.tasks.every((t) => t.state === 'expired'));
  assert.equal(x.m.recordEvidence({ commandId: cmd(), attemptId: a, kind: 'check', digest: G, body: '{"snapshotDigest":"' + '2'.repeat(64) + '"}' }).ok, false, 'no new evidence for an expired run');
  assert.equal(readFileSync(join(x.repo, 'docs', 'm1', 'report.md'), 'utf8'), reportBefore, 'repo docs untouched');
  assert.equal((await x.reporter().retry({ runId: x.runId })).ok, false, 'no retry after expiry');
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
