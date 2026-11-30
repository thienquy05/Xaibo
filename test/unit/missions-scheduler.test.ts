// XAIBO-PROD-637 (V1M-T06; design .handoff/v1m-t06-design.md and its review): the scheduler's pure parts. Deterministic order
// (minimum index among ready tasks over the approved DAG, not queue order), canonical claim keys and their ancestry conflicts,
// protected agent/CI/git control paths, attempt labels and bounded briefs that carry data, never authority. Synthetic documents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attemptLabel, buildBrief, claimKey, conflicts, isProtected, MAX_BRIEF, topoOrder } from '../../src/service/missions/scheduler.ts';
import type { Task, TasksDoc } from '../../src/service/missions/tasks.ts';

const task = (id: string, o: Partial<Task> = {}): Task => ({ id, title: 'Task ' + id, role: 'code', tier: 'small', deps: [], claims: ['src/' + id + '.ts'], acceptance: ['A1'],
  agent: 'claude-code', tags: ['x'], checks: [{ executable: '/usr/bin/true', args: [], cwd: '.', timeoutSec: 60 }], ...o });
const doc = (tasks: Task[]): TasksDoc => ({ schemaVersion: 1, acceptance: [{ id: 'A1', text: 'works as described' }, { id: 'A2', text: 'other' }], questions: [], tasks });

test('topological order takes the lowest-index ready task each step (review L1), not queue order', () => {
  assert.deepEqual(topoOrder(doc([task('A'), task('B', { deps: ['A'] }), task('C')])), ['A', 'B', 'C'], 'a FIFO queue would give A, C, B');
  assert.deepEqual(topoOrder(doc([task('X', { deps: ['Z'] }), task('Y'), task('Z')])), ['Y', 'Z', 'X']);
  assert.deepEqual(topoOrder(doc([task('A'), task('B')])), ['A', 'B']);
});

test('claim keys: NFC and case-folded; an area keeps its slash; conflicts by ancestry both ways, never by prefix or wildcard (review M3)', () => {
  assert.equal(claimKey('Src/A.ts'), 'src/a.ts');
  assert.equal(claimKey('src/'), 'src/');
  assert.equal(claimKey('Café.md'), 'café.md');
  for (const [a, b] of [['src/', 'src/a.ts'], ['src/a.ts', 'src/'], ['src', 'src/'], ['src', 'src/x.ts'], ['src/a.ts', 'src/a.ts'], ['src/', 'src/sub/']]) assert.ok(conflicts(claimKey(a), claimKey(b)), a + ' vs ' + b);
  for (const [a, b] of [['src/', 'src2/'], ['src', 'src2/x.ts'], ['a_b.ts', 'axb.ts'], ['a%.ts', 'ab.ts'], ['src/a.ts', 'src/b.ts']]) assert.ok(!conflicts(claimKey(a), claimKey(b)), a + ' vs ' + b);
});

test('protected agent, CI and git control paths: a claim inside one, or an area containing one, is protected (review M5)', () => {
  for (const p of ['AGENTS.override.md', '.cursorrules', 'CODEOWNERS', '.claude/settings.json', '.github/workflows/ci.yml', 'CLAUDE.md', 'AGENTS.md', '.mcp.json', '.gitattributes', '.gitmodules', '.gitignore', '.codex/config.toml', 'sub/CLAUDE.md', 'sub/.claude/x'])
    assert.ok(isProtected(claimKey(p)), p);
  assert.ok(isProtected(claimKey('.github/')) && isProtected(claimKey('x/.claude/')), 'an area that is a control folder');
  assert.ok(!isProtected(claimKey('sub/')), 'any other area is checked per expanded file');
  for (const p of ['src/a.ts', 'docs/claude-notes.md', 'github.md']) assert.ok(!isProtected(claimKey(p)), p);
});

test('attempt labels put the attempt number first, so no task id can collide (review M2)', () => {
  assert.equal(attemptLabel(1, 'T1'), '1-T1');
  assert.equal(attemptLabel(2, 't1-r2'), '2-t1-r2');
});

test('the brief is bounded data: the task, its own acceptance texts, exact write paths, deps, limits and fixed self-checks; no suggestions (review L4; ceiling briefBytes)', () => {
  const d = doc([task('T0'), task('T1', { deps: ['T0'], acceptance: ['A1'] })]);
  const r = buildBrief({ doc: d, task: d.tasks[1]!, writePaths: ['src/T1.ts'], limits: { turns: 30, minutes: 30 } });
  assert.ok(r.ok);
  const b = JSON.parse(r.brief);
  assert.deepEqual(Object.keys(b).sort(), ['acceptance', 'deps', 'limits', 'schema', 'selfCheck', 'task', 'writePaths']);
  assert.deepEqual(b.task, { id: 'T1', title: 'Task T1', role: 'code', tier: 'small' });
  assert.deepEqual(b.acceptance, [{ id: 'A1', text: 'works as described' }]);
  assert.deepEqual(b.writePaths, ['src/T1.ts']);
  assert.deepEqual(b.deps, [{ id: 'T0', title: 'Task T0' }]);
  assert.deepEqual(b.limits, { turns: 30, minutes: 30 });
  assert.ok(b.selfCheck.length >= 3 && b.selfCheck.every((s: unknown) => typeof s === 'string'));
  assert.ok(!r.brief.includes('claude-code') && !r.brief.includes('"tags"'), 'routing suggestions never reach the author');
  const big = doc([task('T1', { acceptance: Array.from({ length: 30 }, (_, i) => 'B' + i) })]);
  big.acceptance = Array.from({ length: 30 }, (_, i) => ({ id: 'B' + i, text: 'y'.repeat(2000) }));
  assert.deepEqual(buildBrief({ doc: big, task: big.tasks[0]!, writePaths: [], limits: { turns: 1, minutes: 1 } }), { ok: false, code: 'brief-too-large' });
  assert.equal(MAX_BRIEF, 32 * 1024);
});
