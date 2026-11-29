// XAIBO-PROD-649 (V1M-T15d; design .handoff/v1m-t15d-design.md v2 and its security review): intake/draft operations. The owner's
// repository comes from main's native picker (never the renderer); the owner-written docs are reviewed (locate + readSafe), questions
// answered and defaults accepted one at a time, and exactly the reviewed inputs become one draft run per intake. One intake at a time;
// reviews are cached and every page or slice stays under the mission value bound. A draft grants nothing. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from '../../src/service/store/db.ts';
import { Writer } from '../../src/service/store/writer.ts';
import { createMissionStore } from '../../src/service/missions/journal.ts';
import { createIntakes } from '../../src/service/missions/intakes.ts';
import { SLICE } from '../../src/service/missions/views.ts';
import { MISSION_VALUE_MAX } from '../../src/shared/ipc.ts';
import { tempDir } from '../helpers/tmp.ts';

let seq = 0;
const ok = <T extends { ok: boolean }>(r: T, what = ''): Extract<T, { ok: true }> => { assert.equal(r.ok, true, what + ': ' + JSON.stringify(r)); return r as Extract<T, { ok: true }>; };
const code = (r: unknown) => (r as { code?: string }).code;
const bytes = (v: unknown) => JSON.stringify(v).length;
const task = (id: string) => ({ id, title: 'Task ' + id, role: 'code', tier: 'small', deps: [], claims: ['src/' + id + '.ts'], acceptance: ['AC-1'], agent: 'claude-code', tags: [],
  checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }] });
const QS = [{ id: 'q1', text: 'Tabs or spaces?', blocking: true }, { id: 'q2', text: 'Sentence case?', blocking: false, default: 'yes' }, { id: 'q3', text: 'Keep the old menu?', blocking: true }];
const tasksJson = (questions: unknown[] = QS) => JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions, tasks: [task('T1')] });

async function world(o: { prd?: string; questions?: unknown[]; slug?: string } = {}) {
  const dir = realpathSync(tempDir('xin-'));
  const s = await openStore({ file: join(dir, 'xaibo.db'), backupDir: join(dir, 'backups') });
  const m = createMissionStore({ db: s.db, writer: new Writer(s.db), readOnly: s.readOnly, now: () => 1_800_000_000_000 + (++seq) });
  const denied = { list: [join(dir, 'agent-store'), join(dir, 'data')] as string[] | null };
  const repo = (slug = o.slug ?? 'nav') => {
    const wt = join(dir, 'repo-' + (++seq));
    mkdirSync(join(wt, '.git', 'objects'), { recursive: true });
    mkdirSync(join(wt, '.git', 'refs'));
    writeFileSync(join(wt, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    const root = join(wt, 'docs', 'missions', slug);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'prd.md'), o.prd ?? '# PRD\n\nNavigation polish.\n');
    writeFileSync(join(root, 'plan.md'), '# Plan\n\nOne task.\n');
    writeFileSync(join(root, 'tasks.json'), tasksJson(o.questions));
    return { wt, root };
  };
  const intakes = createIntakes({ store: m, denied: () => denied.list, newId: () => '00000000-0000-4000-8000-' + String(++seq).padStart(12, '0') });
  return { dir, m, denied, repo, intakes };
}

test('open: refuses a bad or too-long slug, unknown denied roots and a folder that is not a repository top; owner-written docs open with a reviewed digest (review 1, 9)', async () => {
  const w = await world();
  const r = w.repo();
  assert.equal(code(w.intakes.open({ worktree: r.wt, slug: 'Bad Slug' })), 'invalid');
  assert.equal(code(w.intakes.open({ worktree: r.wt, slug: 'a'.repeat(59) })), 'slug-too-long');
  assert.equal(code(w.intakes.open({ worktree: join(r.wt, 'docs'), slug: 'nav' })), 'not-repository');
  w.denied.list = null;
  assert.equal(code(w.intakes.open({ worktree: r.wt, slug: 'nav' })), 'denied-unavailable');
  w.denied.list = [join(w.dir, 'agent-store')];
  const o = ok(w.intakes.open({ worktree: r.wt, slug: 'nav' }));
  assert.match(o.intakeId, /^[0-9a-f-]{36}$/);
  assert.match(o.reviewedDigest, /^[0-9a-f]{64}$/);
  assert.equal(o.slug, 'nav');
  assert.equal(typeof o.repoKey, 'string');
});

test('review locks unanswered blocking questions and unaccepted defaults; questions carry flags only; answers and defaults clear them one at a time', async () => {
  const w = await world();
  const { intakeId } = ok(w.intakes.open({ worktree: w.repo().wt, slug: 'nav' }));
  const r1 = ok(w.intakes.review(intakeId));
  assert.deepEqual(r1.locks.map((l: { code: string; at?: string }) => l.code + ':' + l.at).sort(), ['unanswered:q1', 'unanswered:q3', 'unresolved-default:q2']);
  assert.deepEqual(r1.questions[1], { id: 'q2', blocking: false, hasDefault: true, decided: null });
  assert.ok(!JSON.stringify(r1.questions).includes('Tabs or spaces'), 'review 3: texts only through intakeQuestions');
  ok(w.intakes.answer({ intakeId, questionId: 'q1', text: 'Spaces' }));
  ok(w.intakes.acceptDefault({ intakeId, questionId: 'q2' }));
  ok(w.intakes.answer({ intakeId, questionId: 'q3', text: 'No' }));
  const r2 = ok(w.intakes.review(intakeId));
  assert.deepEqual(r2.locks, []);
  assert.deepEqual(r2.questions.map((q: { decided: string | null }) => q.decided), ['answer', 'default', 'answer']);
  assert.notEqual(r2.reviewedDigest, r1.reviewedDigest);
  const page = ok(w.intakes.questions({ intakeId, cursor: 0 }));
  assert.deepEqual(page.items[0], { id: 'q1', text: 'Tabs or spaces?', blocking: true, default: null, decided: 'answer', decision: 'Spaces' });
});

test('approve: locked refuses with the locks; then exactly one draft run per intake, the intake closes, a retry is not-found and the draft stays listed (review 2, 7, 8)', async () => {
  const w = await world();
  const { intakeId } = ok(w.intakes.open({ worktree: w.repo().wt, slug: 'nav' }));
  const locked = w.intakes.approve(intakeId) as { code?: string; locks?: unknown[] };
  assert.equal(locked.code, 'locked');
  assert.equal(locked.locks?.length, 3);
  ok(w.intakes.answer({ intakeId, questionId: 'q1', text: 'Spaces' }));
  ok(w.intakes.acceptDefault({ intakeId, questionId: 'q2' }));
  ok(w.intakes.answer({ intakeId, questionId: 'q3', text: 'No' }));
  ok(w.intakes.review(intakeId));
  const a = ok(w.intakes.approve(intakeId));
  assert.deepEqual(Object.keys(a).sort(), ['ok', 'runId'], 'review 10: no decisions field');
  assert.equal((w.m.run(a.runId) as { state: string }).state, 'draft');
  assert.equal(code(w.intakes.approve(intakeId)), 'not-found');
  assert.equal(code(w.intakes.review(intakeId)), 'not-found');
  assert.ok(w.m.runIds(['draft']).includes(a.runId));
});

test('approve binds the reviewed inputs: an edit after the last review is changed; one intake at a time: a new open replaces the old one (review 2, 7)', async () => {
  const w = await world({ questions: [] });
  const r = w.repo();
  const { intakeId } = ok(w.intakes.open({ worktree: r.wt, slug: 'nav' }));
  writeFileSync(join(r.root, 'plan.md'), '# Plan\n\nchanged after review\n');
  assert.equal(code(w.intakes.approve(intakeId)), 'changed');
  const second = ok(w.intakes.open({ worktree: w.repo().wt, slug: 'nav' }));
  assert.equal(code(w.intakes.review(intakeId)), 'not-found', 'the first intake was replaced');
  ok(w.intakes.review(second.intakeId));
  ok(w.intakes.close(second.intakeId));
  assert.equal(code(w.intakes.review(second.intakeId)), 'not-found');
});

test('decision texts over the consent budget lock consent-oversize at intake (review 5)', async () => {
  const w = await world();
  const { intakeId } = ok(w.intakes.open({ worktree: w.repo().wt, slug: 'nav' }));
  ok(w.intakes.answer({ intakeId, questionId: 'q1', text: 'a'.repeat(1500) }));
  ok(w.intakes.acceptDefault({ intakeId, questionId: 'q2' }));
  ok(w.intakes.answer({ intakeId, questionId: 'q3', text: 'b'.repeat(1500) }));
  assert.ok(ok(w.intakes.review(intakeId)).locks.some((l: { code: string }) => l.code === 'consent-oversize'));
});

test('texts and question pages come from the cached review, bounded: slices of SLICE that never split a surrogate; 25 questions per page under the value bound (review 3, 4)', async () => {
  const prd = 'a'.repeat(SLICE - 1) + String.fromCodePoint(0x1f600) + 'tail';
  const many = Array.from({ length: 50 }, (_, i) => ({ id: 'q' + i, text: '"'.repeat(2000), blocking: false, default: '\\'.repeat(10) }));
  const w = await world({ prd, questions: many });
  const r = w.repo();
  const { intakeId, reviewedDigest } = ok(w.intakes.open({ worktree: r.wt, slug: 'nav' }));
  writeFileSync(join(r.root, 'prd.md'), 'changed on disk');
  const s1 = ok(w.intakes.text({ intakeId, name: 'prd', offset: 0 }));
  assert.equal(s1.reviewedDigest, reviewedDigest);
  assert.equal(s1.text, 'a'.repeat(SLICE - 1), 'served from the cache, not the changed file');
  const s2 = ok(w.intakes.text({ intakeId, name: 'prd', offset: s1.next! }));
  assert.equal(s2.text, String.fromCodePoint(0x1f600) + 'tail');
  assert.equal(s2.next, null);
  const p1 = ok(w.intakes.questions({ intakeId, cursor: 0 }));
  assert.equal(p1.items.length, 25);
  assert.equal(p1.total, 50);
  assert.ok(bytes(p1) < MISSION_VALUE_MAX, String(bytes(p1)));
  const p2 = ok(w.intakes.questions({ intakeId, cursor: p1.next! }));
  assert.equal(p2.items.length, 25);
  assert.equal(p2.next, null);
  assert.ok(bytes(ok(w.intakes.review(intakeId))) < MISSION_VALUE_MAX);
});

test('code review 1: question pages fill by a character budget, so full-length defaults, 2000-character answers and control-character text still page under the value bound and cover every question', async () => {
  const ctl = String.fromCharCode(1).repeat(2000);
  // sized to stay a valid tasks.json (< 256 KiB) while one fixed 25-item page would exceed the value bound
  const many = Array.from({ length: 24 }, (_, i) => ({ id: 'q' + i, text: i % 6 === 1 ? ctl : '"'.repeat(2000), blocking: true, default: '\\'.repeat(2000) }));
  const w = await world({ questions: many });
  const { intakeId } = ok(w.intakes.open({ worktree: w.repo().wt, slug: 'nav' }));
  for (let i = 0; i < 24; i += 2) ok(w.intakes.answer({ intakeId, questionId: 'q' + i, text: '"'.repeat(2000) }));
  ok(w.intakes.acceptDefault({ intakeId, questionId: 'q3' })); // re-review nit: a default decision is not repeated on the page
  ok(w.intakes.review(intakeId));
  const seen: string[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const p: { items: { id: string }[]; next: number | null } = ok(w.intakes.questions({ intakeId, cursor })) as never;
    assert.ok(bytes(p) < MISSION_VALUE_MAX, String(bytes(p)));
    assert.ok(p.items.length >= 1);
    seen.push(...p.items.map((x: { id: string }) => x.id));
    cursor = p.next;
  }
  assert.deepEqual(seen, many.map((q) => q.id));
});

test('code review 6: approving an owner-written intake never writes into the repository; an answer after the last review is changed', async () => {
  const w = await world();
  const r = w.repo();
  const { intakeId } = ok(w.intakes.open({ worktree: r.wt, slug: 'nav' }));
  ok(w.intakes.answer({ intakeId, questionId: 'q1', text: 'Spaces' }));
  ok(w.intakes.acceptDefault({ intakeId, questionId: 'q2' }));
  ok(w.intakes.answer({ intakeId, questionId: 'q3', text: 'No' }));
  ok(w.intakes.review(intakeId));
  ok(w.intakes.answer({ intakeId, questionId: 'q3', text: 'Yes, keep it' }));
  assert.equal(code(w.intakes.approve(intakeId)), 'changed');
  ok(w.intakes.review(intakeId));
  ok(w.intakes.approve(intakeId));
  assert.deepEqual(readdirSync(r.root).sort(), ['plan.md', 'prd.md', 'tasks.json'], 'no decisions.md or report.md written');
});

test('EC-121: a malformed tasks.json, a task with no checks and a dependency cycle each lock approval end to end: review shows the lock, approve refuses, no draft run', async () => {
  const doc = (tasks: unknown[]) => JSON.stringify({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions: [], tasks });
  const cases: [string, string][] = [
    ['json', '{"schemaVersion": 1, "tasks": ['],
    ['check-missing', doc([{ ...task('T1'), checks: [] }])],
    ['cycle', doc([{ ...task('T1'), deps: ['T2'] }, { ...task('T2'), deps: ['T1'] }])],
  ];
  for (const [want, body] of cases) {
    const w = await world({ questions: [] });
    const r = w.repo();
    writeFileSync(join(r.root, 'tasks.json'), body);
    const { intakeId } = ok(w.intakes.open({ worktree: r.wt, slug: 'nav' }), want);
    const rv = ok(w.intakes.review(intakeId), want);
    assert.ok(rv.locks.some((l: { code: string }) => l.code === want), want + ': ' + JSON.stringify(rv.locks));
    const a = w.intakes.approve(intakeId) as { code?: string; locks?: { code: string }[] };
    assert.equal(a.code, 'locked', want);
    assert.ok(a.locks?.some((l) => l.code === want), want + ': the refusal carries the reason');
    assert.deepEqual(w.m.runIds(['draft']), [], want + ': no draft run');
  }
});
