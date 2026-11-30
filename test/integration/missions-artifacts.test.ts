// XAIBO-PROD-633 (V1M-T02; plan v1-M, design .handoff/v1m-t02-design.md and its security review): owner-led intake, the five
// mission artifacts and immutable approval inputs. Preview and consent bind the exact root, paths and contents; writes never follow
// symlinks, never overwrite foreign files and never touch denied (native-store, data dir) roots; secrets and private identifiers
// are rejected; blocking questions and defaults lock approval; approval snapshots the reviewed inputs immutably; external edits
// to inputs pause the run while outputs grant nothing. Synthetic repository (a .git directory, no git process); synthetic content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore, type MissionStore } from '../../src/service/missions/journal.ts';
import { ARTIFACTS, approvedInputs, consentDigest, createIntake, previewRoot, verifyInputs, writeArtifacts } from '../../src/service/missions/artifacts.ts';
import { canaries } from '../helpers/canary.ts';
import { tempDir } from '../helpers/tmp.ts';

import { putGrant } from '../helpers/mission-grant.ts';
let seq = 0;
const cmd = () => `cmd-${++seq}`;
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const code = (r: { ok: boolean; code?: string }) => (r.ok ? 'ok' : r.code);
const ok = <T extends { ok: boolean }>(r: T, what = ''): Extract<T, { ok: true }> => { assert.equal(r.ok, true, `${what}: ${JSON.stringify(r)}`); return r as Extract<T, { ok: true }>; };

type Doc = Record<string, any>;
const task = (o: Doc = {}): Doc => ({ id: 'T1', title: 'Build nav', role: 'code', tier: 'small', deps: [], claims: ['src/nav.ts'], acceptance: ['AC-1'],
  agent: 'claude-code', tags: ['ui'], checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }], ...o });
const tasksJson = (o: Doc = {}) => JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions: [], tasks: [task()], ...o }, null, 2);
const draft = (o: { prd?: string; plan?: string; tasks?: string } = {}) => ({ prd: '# PRD\n\nNavigation polish.\n', plan: '# Plan\n\nOne task.\n', tasks: tasksJson(), ...o });

function repo() {
  const dir = realpathSync(tempDir('xa-'));
  const wt = join(dir, 'repo');
  mkdirSync(join(wt, '.git', 'objects'), { recursive: true });
  mkdirSync(join(wt, '.git', 'refs'));
  writeFileSync(join(wt, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const outside = join(dir, 'outside');
  mkdirSync(outside);
  const denied = [join(dir, 'agent-store'), join(dir, 'data')];
  return { dir, wt, outside, denied };
}
async function store(dir: string): Promise<MissionStore> {
  const s = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'backups') });
  let t = 1_000;
  return createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => t++ });
}
const root = (wt: string, slug = 'm1') => join(wt, 'docs', 'missions', slug);
const tmpLeft = (d: string) => (existsSync(d) ? readdirSync(d).filter((n) => n.endsWith('.tmp')) : []);

async function intakeAt(o: { tasks?: string; slug?: string } = {}) {
  const r = repo();
  const m = await store(r.dir);
  const intake = createIntake({ store: m, worktree: r.wt, slug: o.slug ?? 'm1', denied: r.denied, profile: 'claude-code' });
  return { ...r, m, intake };
}
async function written(o: { tasks?: string } = {}) {
  const s = await intakeAt(o);
  const p = ok(s.intake.prepare(draft(o.tasks ? { tasks: o.tasks } : {})), 'prepare');
  ok(s.intake.write(p.consent), 'write');
  return s;
}

test('preview: default root docs/missions/<slug>, the five paths, all absent, a stable digest', () => {
  const r = repo();
  const p = ok(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied }));
  assert.equal(p.preview.root, 'docs/missions/m1');
  assert.deepEqual(Object.keys(p.preview.paths), [...ARTIFACTS]);
  assert.equal(p.preview.paths['tasks.json'], 'docs/missions/m1/tasks.json');
  assert.ok(Object.values(p.preview.state).every((s) => s === null));
  assert.match(p.preview.digest, /^[0-9a-f]{64}$/);
  assert.equal(ok(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied })).preview.digest, p.preview.digest);
});

test('preview refusals: not a repository, no denied list, bad slug or root, dot segments', () => {
  const r = repo();
  assert.equal(code(previewRoot({ worktree: r.outside, slug: 'm1', denied: r.denied })), 'not-repository');
  assert.equal(code(previewRoot({ worktree: join(r.wt, '.git'), slug: 'm1', denied: r.denied })), 'not-repository');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: null })), 'denied-unavailable');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: [] })), 'denied-unavailable', 'code review N7: an empty list is no list');
  for (const slug of ['', 'M1', '../x', 'a/b', 'x'.repeat(65)]) assert.equal(code(previewRoot({ worktree: r.wt, slug, denied: r.denied })), 'invalid', slug);
  for (const rt of ['/abs', '../up', 'docs/../..', 'docs/missions/m1/', '.claude/commands', 'docs/.hidden/m1', 'a/.git/b', 'docs/*']) {
    assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', root: rt, denied: r.denied })), 'invalid-root', rt);
  }
});

test('native-store and data-dir roots are refused, including case aliases and roots that contain them', () => {
  const r = repo();
  const store1 = join(r.wt, 'docs', 'agent-home');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', root: 'docs/agent-home/m1', denied: [store1] })), 'native-store');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', root: 'docs/AGENT-home/m1', denied: [store1] })), 'native-store');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: [join(root(r.wt), 'inner')] })), 'native-store');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: [r.wt] })), 'native-store');
});

test('symlinked or non-directory components and foreign files are refused and left untouched', () => {
  const r = repo();
  symlinkSync(r.outside, join(r.wt, 'docs'));
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied })), 'symlink');
  rmSync(join(r.wt, 'docs'));
  writeFileSync(join(r.wt, 'docs'), 'a file');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied })), 'not-directory');
  rmSync(join(r.wt, 'docs'));
  mkdirSync(root(r.wt), { recursive: true });
  writeFileSync(join(root(r.wt), 'plan.md'), 'foreign plan');
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied })), 'occupied');
  rmSync(join(root(r.wt), 'plan.md'));
  symlinkSync(join(r.outside, 'x'), join(root(r.wt), 'report.md'));
  assert.equal(code(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied })), 'occupied');
  assert.deepEqual(readdirSync(r.outside), []);
});

test('consent binds the paths and the exact contents; a stale or other consent writes nothing', async () => {
  const r = repo();
  const p = ok(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied })).preview;
  const contents = { 'prd.md': 'a\n', 'plan.md': 'b\n', 'tasks.json': tasksJson(), 'decisions.md': 'd\n', 'report.md': 'r\n' };
  const consent = consentDigest(p, contents);
  assert.notEqual(consent, p.digest);
  assert.equal(code(writeArtifacts({ preview: p, consent: p.digest, contents, denied: r.denied })), 'changed', 'paths-only consent');
  assert.equal(code(writeArtifacts({ preview: p, consent, contents: { ...contents, 'plan.md': 'other\n' }, denied: r.denied })), 'changed', 'other content');
  assert.equal(existsSync(join(r.wt, 'docs')), false);
  const w = ok(writeArtifacts({ preview: p, consent, contents, denied: r.denied }));
  for (const n of ARTIFACTS) {
    assert.equal(readFileSync(join(root(r.wt), n), 'utf8'), contents[n]);
    assert.equal(w.written[n], sha(contents[n]));
  }
  assert.deepEqual(tmpLeft(root(r.wt)), []);
});

test('the root replaced by a symlink between preview and write: refused, nothing written outside', async () => {
  const s = await intakeAt();
  mkdirSync(join(s.wt, 'docs'));
  const p = ok(s.intake.prepare(draft()));
  renameSync(join(s.wt, 'docs'), join(s.dir, 'docs-old'));
  symlinkSync(s.outside, join(s.wt, 'docs'));
  assert.ok(['changed', 'symlink'].includes(code(s.intake.write(p.consent))!));
  assert.deepEqual(readdirSync(s.outside), []);
});

test('partial write keeps ownership of what was written; a fresh consent completes it; no temp files remain', async () => {
  const s = await intakeAt();
  let fail = true;
  const intake = createIntake({ store: s.m, worktree: s.wt, slug: 'm1', denied: s.denied, profile: 'claude-code',
    beforeStep: (stage, name) => { if (fail && stage === 'write' && name === 'tasks.json') throw new Error('disk gone'); } });
  const p1 = ok(intake.prepare(draft()));
  const w1 = intake.write(p1.consent);
  assert.equal(code(w1), 'write-failed');
  assert.deepEqual(Object.keys((w1 as { written: object }).written).sort(), ['plan.md', 'prd.md']);
  assert.deepEqual(tmpLeft(root(s.wt)), []);
  fail = false;
  assert.equal(code(intake.write(p1.consent)), 'changed', 'the state changed: the owner consents again');
  const p2 = ok(intake.prepare(draft()));
  ok(intake.write(p2.consent), 'retry');
  for (const n of ARTIFACTS) assert.ok(existsSync(join(root(s.wt), n)), n);
});

test('code review M1: a root, slug or profile that fails the rules refuses every intake method, not only writes', async () => {
  const r = repo();
  const m = await store(r.dir);
  const other = join(r.dir, 'other');
  mkdirSync(other);
  for (const n of ['prd.md', 'plan.md']) writeFileSync(join(other, n), '# x\n');
  writeFileSync(join(other, 'tasks.json'), tasksJson());
  const cases: [Record<string, string>, string][] = [[{ root: '../other' }, 'invalid-root'], [{ slug: 'BAD SLUG' }, 'invalid'], [{ profile: 'Not A Profile' }, 'invalid']];
  for (const [o, want] of cases) {
    const intake = createIntake({ store: m, worktree: r.wt, slug: 'm1', denied: r.denied, profile: 'claude-code', ...o });
    assert.equal(code(intake.review()), want, JSON.stringify(o));
    assert.equal(code(intake.approve({ reviewedDigest: 'f'.repeat(64), commandId: cmd() })), want);
    assert.equal(code(intake.answer('Q1', 'x')), want);
    assert.equal(code(intake.acceptDefault('Q1')), want);
    assert.equal(code(intake.prepare(draft())), want);
    assert.equal(code(intake.preview()), want, 're-review nit: preview refuses too');
  }
});

test('re-review nit: a snapshot naming an escaping root is unavailable and paused; nothing outside is read', () => {
  const r = repo();
  const snap = Buffer.from(JSON.stringify({ schema: 1, profile: 'claude-code', repoKey: 'repo:synthetic', worktree: r.wt, slug: 'm1', root: '../outside',
    prd: '# x', plan: '# y', tasks: tasksJson(), digests: { prd: 'a'.repeat(64), plan: 'a'.repeat(64), tasks: 'a'.repeat(64) }, decisions: [] }));
  const moves: string[] = [];
  const stub = { run: () => ({ state: 'running', pauseReason: null, grantDigest: null, inputsDigest: sha(snap) }), getSnapshot: () => new Uint8Array(snap),
    transitionRun: (c: { to: string }) => { moves.push(c.to); return { ok: true }; } } as unknown as MissionStore;
  assert.equal(code(verifyInputs({ store: stub, runId: 'r1', denied: r.denied })), 'unavailable');
  assert.deepEqual(moves, ['paused']);
});

test('code review N8: a link failure other than EEXIST leaves no target and no temp', async () => {
  const s = await intakeAt();
  const intake = createIntake({ store: s.m, worktree: s.wt, slug: 'm1', denied: s.denied, profile: 'claude-code',
    beforeStep: (stage, name) => { if (stage === 'link' && name === 'prd.md') throw new Error('io'); } });
  const p = ok(intake.prepare(draft()));
  assert.equal(code(intake.write(p.consent)), 'write-failed');
  assert.equal(existsSync(join(root(s.wt), 'prd.md')), false);
  assert.deepEqual(tmpLeft(root(s.wt)), []);
});

test('a file appearing at the target before the link is never overwritten and no temp remains', async () => {
  const s = await intakeAt();
  const intake = createIntake({ store: s.m, worktree: s.wt, slug: 'm1', denied: s.denied, profile: 'claude-code',
    beforeStep: (stage, name) => { if (stage === 'link' && name === 'prd.md') writeFileSync(join(root(s.wt), 'prd.md'), 'foreign'); } });
  const p = ok(intake.prepare(draft()));
  assert.equal(code(intake.write(p.consent)), 'occupied');
  assert.equal(readFileSync(join(root(s.wt), 'prd.md'), 'utf8'), 'foreign');
  assert.deepEqual(tmpLeft(root(s.wt)), []);
});

test('canary: mission-artifacts', async () => {
  const s = await intakeAt();
  const extra = { uuid: ['9f8e7d6c', '5b4a', '4c3d', '8e2f', '1a0b9c8d7e6f'].join('-'), 'loopback-port': 'localhost:' + String(40000 + 123) };
  for (const [id, canary] of Object.entries({ ...canaries(), ...extra })) {
    for (const field of ['prd', 'plan'] as const) {
      const r = s.intake.prepare(draft({ [field]: `# Notes\n\n${canary}\n` }));
      assert.equal(code(r), 'sensitive', `${id} in ${field}`);
      assert.ok(!JSON.stringify(r).includes(canary), 'the result never echoes content');
    }
    const t = s.intake.prepare(draft({ tasks: tasksJson({ tasks: [task({ title: canary.slice(0, 1000) })] }) }));
    assert.equal(code(t), 'sensitive', `${id} in tasks.json`);
  }
  assert.equal(code(s.intake.prepare(draft({ prd: 'zero' + String.fromCharCode(0x200b) + 'width' }))), 'control-char');
  assert.equal(existsSync(join(s.wt, 'docs')), false, 'nothing written');
});

test('blocking questions and every default lock approval until answered or individually accepted', async () => {
  const questions = [{ id: 'Q1', text: 'Which nav?', blocking: true, default: 'Top bar' }, { id: 'Q2', text: 'Scope?', blocking: true },
    { id: 'Q3', text: 'Icons?', blocking: false, default: 'None' }, { id: 'Q4', text: 'Later?', blocking: false }];
  const s = await written({ tasks: tasksJson({ questions }) });
  const locks = (r: ReturnType<typeof s.intake.review>) => (ok(r) as { locks: { code: string; at?: string }[] }).locks.map((l) => `${l.code}:${l.at}`).sort();
  assert.deepEqual(locks(s.intake.review()), ['unanswered:Q2', 'unresolved-default:Q1', 'unresolved-default:Q3']);
  assert.equal(code(s.intake.acceptDefault('Q2')), 'no-default');
  assert.equal(code(s.intake.acceptDefault('Q9')), 'not-found');
  ok(s.intake.acceptDefault('Q1'));
  ok(s.intake.answer('Q2', 'Header only'));
  ok(s.intake.acceptDefault('Q3'));
  assert.equal(code(s.intake.answer('Q4', canaries().email)), 'sensitive');
  assert.deepEqual(locks(s.intake.review()), []);
  const file = join(root(s.wt), 'tasks.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('Top bar', 'Side bar'));
  assert.deepEqual(locks(s.intake.review()), ['unresolved-default:Q1'], 'an edited default needs a new acceptance');
});

test('validation problems lock approval; an edit between review and approval is refused as changed', async () => {
  const s = await written({ tasks: tasksJson({ tasks: [task({ deps: ['T9'] })] }) });
  const r1 = ok(s.intake.review()) as { reviewedDigest: string; locks: { code: string }[] };
  assert.ok(r1.locks.some((l) => l.code === 'missing-dep'));
  assert.equal(code(s.intake.approve({ reviewedDigest: r1.reviewedDigest, commandId: cmd() })), 'locked');
  const s2 = await written();
  const r2 = ok(s2.intake.review()) as { reviewedDigest: string };
  writeFileSync(join(root(s2.wt), 'prd.md'), '# PRD\n\nChanged after review.\n');
  assert.equal(code(s2.intake.approve({ reviewedDigest: r2.reviewedDigest, commandId: cmd() })), 'changed');
});

test('approval snapshots the exact reviewed inputs immutably and creates the draft run bound to them', async () => {
  const s = await written({ tasks: tasksJson({ questions: [{ id: 'Q1', text: 'Which nav?', blocking: true, default: 'Top bar' }] }) });
  ok(s.intake.acceptDefault('Q1'));
  const rv = ok(s.intake.review()) as { reviewedDigest: string; tasks: { id: string; dispatchable: boolean }[]; texts: Record<string, string> };
  assert.deepEqual(rv.tasks.map((t) => [t.id, t.dispatchable]), [['T1', true]]);
  assert.equal(rv.texts.prd, readFileSync(join(root(s.wt), 'prd.md'), 'utf8'), 'code review L3: review shows exactly what is approved');
  assert.equal(rv.texts.tasks, readFileSync(join(root(s.wt), 'tasks.json'), 'utf8'));
  const commandId = cmd();
  const a = ok(s.intake.approve({ reviewedDigest: rv.reviewedDigest, commandId })) as { runId: string; inputsDigest: string; decisions: string };
  assert.equal(a.inputsDigest, rv.reviewedDigest);
  const run = s.m.run(a.runId) as { state: string; inputsDigest: string };
  assert.equal(run.state, 'draft');
  assert.equal(run.inputsDigest, a.inputsDigest);
  const snap = s.m.getSnapshot(a.inputsDigest);
  assert.ok(snap instanceof Uint8Array);
  assert.equal(sha(snap), a.inputsDigest);
  assert.equal(a.decisions, 'written');
  assert.match(readFileSync(join(root(s.wt), 'decisions.md'), 'utf8'), /Default accepted/);
  const again = ok(s.intake.approve({ reviewedDigest: rv.reviewedDigest, commandId })) as { runId: string };
  assert.equal(again.runId, a.runId, 'idempotent');
});

test('draft -> approved needs the run inputs digest in the owner approval', async () => {
  const s = await written();
  const rv = ok(s.intake.review()) as { reviewedDigest: string };
  const { runId, inputsDigest } = ok(s.intake.approve({ reviewedDigest: rv.reviewedDigest, commandId: cmd() })) as { runId: string; inputsDigest: string };
  const G = putGrant(s.m, { runId, inputsDigest, cmd }).grantDigest;
  assert.equal(code(s.m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: G } })), 'invalid');
  assert.equal(code(s.m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: G, inputsDigest: 'd'.repeat(64) } })), 'conflict');
  ok(s.m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: G, inputsDigest } }));
  const { runId: bare } = ok(s.m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/missions/m2', taskIds: ['T1'] })).value;
  assert.equal(code(s.m.ownerTransitionRun({ commandId: cmd(), runId: bare, to: 'approved', approval: { approvalId: cmd(), grantDigest: G, inputsDigest } })), 'invalid', 'no inputs on the run');
  assert.equal(code(s.m.createRun({ commandId: cmd(), repoKey: 'repo:synthetic', root: 'docs/missions/m3', taskIds: ['T1'], inputsDigest: 'e'.repeat(64) })), 'invalid', 'no such snapshot');
});

test('external edits to approved inputs pause the run; the snapshot stays the authority; outputs grant nothing', async () => {
  const s = await written();
  const rv = ok(s.intake.review()) as { reviewedDigest: string };
  const { runId, inputsDigest } = ok(s.intake.approve({ reviewedDigest: rv.reviewedDigest, commandId: cmd() })) as { runId: string; inputsDigest: string };
  assert.equal(code(verifyInputs({ store: s.m, runId, denied: s.denied })), 'ok');
  const plan = join(root(s.wt), 'plan.md');
  const original = readFileSync(plan, 'utf8');
  writeFileSync(plan, '# Plan\n\nEdited.\n');
  const d = verifyInputs({ store: s.m, runId, denied: s.denied });
  assert.equal(code(d), 'changed');
  assert.equal((s.m.run(runId) as { state: string }).state, 'draft', 'no draft -> paused edge');
  writeFileSync(plan, original);
  const G = putGrant(s.m, { runId, inputsDigest, cmd }).grantDigest;
  ok(s.m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: G, inputsDigest } }));
  ok(s.m.transitionRun({ commandId: cmd(), runId, to: 'running', actor: 'service' }));
  writeFileSync(join(root(s.wt), 'decisions.md'), 'edited output');
  writeFileSync(join(root(s.wt), 'report.md'), 'edited output');
  assert.equal(code(verifyInputs({ store: s.m, runId, denied: s.denied })), 'ok', 'outputs are not inputs');
  for (let i = 0; i < 2; i++) {
    writeFileSync(plan, `# Plan\n\nEdited ${i}.\n`);
    const c = verifyInputs({ store: s.m, runId, denied: s.denied }) as { ok: false; code: string; artifacts: string[] };
    assert.deepEqual([c.code, c.artifacts], ['changed', ['plan.md']]);
    const run = s.m.run(runId) as { state: string; pauseReason: string };
    assert.deepEqual([run.state, run.pauseReason], ['paused', 'inputs-changed'], `pass ${i}`);
    const inputs = approvedInputs({ store: s.m, runId });
    assert.notEqual(inputs, 'unavailable');
    assert.equal((inputs as { plan: string }).plan, original, 'dispatch reads the approved snapshot, never disk');
    writeFileSync(plan, original);
    ok(s.m.ownerTransitionRun({ commandId: cmd(), runId, to: 'running', approval: { approvalId: cmd(), grantDigest: G } }));
  }
});

test('code review L2 and N8: an uncheckable root pauses as unavailable, never as changed; a refused pause is unavailable', async () => {
  const s = await written();
  const rv = ok(s.intake.review()) as { reviewedDigest: string };
  const { runId, inputsDigest } = ok(s.intake.approve({ reviewedDigest: rv.reviewedDigest, commandId: cmd() })) as { runId: string; inputsDigest: string };
  ok(s.m.ownerTransitionRun({ commandId: cmd(), runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: putGrant(s.m, { runId, inputsDigest, cmd }).grantDigest, inputsDigest } }));
  assert.equal(code(verifyInputs({ store: s.m, runId, denied: null })), 'unavailable');
  assert.deepEqual([(s.m.run(runId) as { state: string; pauseReason: string }).state, (s.m.run(runId) as { pauseReason: string }).pauseReason], ['paused', 'inputs-changed']);
  const s2 = await written();
  const rv2 = ok(s2.intake.review()) as { reviewedDigest: string };
  const a2 = ok(s2.intake.approve({ reviewedDigest: rv2.reviewedDigest, commandId: cmd() })) as { runId: string; inputsDigest: string };
  ok(s2.m.ownerTransitionRun({ commandId: cmd(), runId: a2.runId, to: 'approved', approval: { approvalId: cmd(), grantDigest: putGrant(s2.m, { runId: a2.runId, inputsDigest: a2.inputsDigest, cmd }).grantDigest, inputsDigest: a2.inputsDigest } }));
  writeFileSync(join(root(s2.wt), 'plan.md'), '# Plan\n\nEdited.\n');
  s2.m.halt('journal-failed');
  assert.equal(code(verifyInputs({ store: s2.m, runId: a2.runId, denied: s2.denied })), 'unavailable', 'the pause could not be journaled');
});

test('reads never block on a FIFO and never follow a hard link out of the root', async () => {
  const s = await written();
  const plan = join(root(s.wt), 'plan.md');
  rmSync(plan);
  execFileSync('mkfifo', [plan]);
  assert.equal(code(s.intake.review()), 'not-regular');
  rmSync(plan);
  writeFileSync(join(s.outside, 'x.md'), '# outside\n');
  linkSync(join(s.outside, 'x.md'), plan);
  assert.equal(code(s.intake.review()), 'not-regular');
});

test('XAIBO-PROD-666 ceiling artifactBytes, ceiling inputBytes: an artifact over 256 KiB, or inputs over 256 KiB together, are refused before any write', () => {
  const r = repo();
  const p = ok(previewRoot({ worktree: r.wt, slug: 'm1', denied: r.denied })).preview;
  const base = { 'prd.md': 'a\n', 'plan.md': 'b\n', 'tasks.json': tasksJson(), 'decisions.md': 'd\n', 'report.md': 'r\n' };
  const big = { ...base, 'decisions.md': 'x'.repeat(256 * 1024 + 1) };
  assert.equal(code(writeArtifacts({ preview: p, consent: consentDigest(p, big), contents: big, denied: r.denied })), 'too-large', 'one artifact');
  const together = { ...base, 'prd.md': 'x'.repeat(130 * 1024), 'plan.md': 'y'.repeat(130 * 1024) };
  assert.equal(code(writeArtifacts({ preview: p, consent: consentDigest(p, together), contents: together, denied: r.denied })), 'too-large', 'the inputs together');
  assert.equal(existsSync(join(r.wt, 'docs')), false, 'nothing written');
});
