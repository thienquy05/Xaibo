// XAIBO-PROD-633 (V1M-T02; plan v1-M, design .handoff/v1m-t02-design.md and its security review): tasks.json validation.
// Hard failures (size, encoding, JSON, duplicate keys, schema, version) return no document; semantic problems (ids, deps, cycle,
// acceptance coverage, claims, checks, control characters, private identifiers) lock approval. Synthetic content only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dispatchable, MAX_TASKS_BYTES, validateTasks, type Problem } from '../../src/service/missions/tasks.ts';
import { canaries } from '../helpers/canary.ts';

type Doc = Record<string, any>;
const task = (o: Doc = {}): Doc => ({ id: 'T1', title: 'Build nav', role: 'code', tier: 'small', deps: [], claims: ['src/nav.ts'], acceptance: ['AC-1'],
  agent: 'claude-code', tags: ['ui'], checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }], ...o });
const base = (tasks: Doc[] = [task()], o: Doc = {}): Doc => ({ schemaVersion: 1, acceptance: [{ id: 'AC-1', text: 'Nav works' }], questions: [], tasks, ...o });
const v = (doc: Doc | string | Uint8Array, missionRoot?: string) =>
  validateTasks(doc instanceof Uint8Array ? doc : Buffer.from(typeof doc === 'string' ? doc : JSON.stringify(doc)), missionRoot ? { missionRoot } : undefined);
const codes = (r: { problems: Problem[] }) => r.problems.map((p) => p.code);
const has = (r: { problems: Problem[] }, code: string, at?: string) =>
  assert.ok(r.problems.some((p) => p.code === code && (at === undefined || p.at === at)), `expected ${code}${at ? ` at ${at}` : ''}, got ${JSON.stringify(r.problems)}`);
const hard = (r: { doc?: unknown; problems: Problem[] }, code: string) => { assert.equal(r.doc, undefined); assert.deepEqual(codes(r), [code]); };
const BS = String.fromCharCode(92);

test('a valid document has no problems and keeps its tasks in order', () => {
  const r = v(base([task(), task({ id: 'T2', deps: ['T1'], claims: ['src/menu/'] })]));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.doc!.tasks.map((t) => t.id), ['T1', 'T2']);
});

test('hard failures: too large, BOM, invalid UTF-8, JSON, duplicate key, schema, future version (ceiling tasks, ceiling tasksBytes)', () => {
  hard(v(new Uint8Array(MAX_TASKS_BYTES + 1).fill(0x20)), 'too-large');
  hard(v('\u{feff}' + JSON.stringify(base())), 'encoding');
  hard(v(new Uint8Array([0x7b, 0xff, 0x7d])), 'encoding');
  hard(v('{'), 'json');
  hard(v(JSON.stringify(base()).replace('"role":"code"', '"role":"review","role":"code"')), 'duplicate-key');
  hard(v(base(undefined, { extra: true })), 'schema');
  hard(v(base([task({ shell: 'make all' })])), 'schema');
  hard(v(base([task({ role: 'integrator' })])), 'schema');
  hard(v(base([task({ checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 0 }] })])), 'schema');
  hard(v(base(Array.from({ length: 257 }, (_, i) => task({ id: `T${i}` })))), 'schema'); // Q37: at most 256 tasks
  assert.deepEqual(v(base(Array.from({ length: 256 }, (_, i) => task({ id: `T${i}` })))).problems, []);
  hard(v(base(undefined, { schemaVersion: 2 })), 'schema-version');
});

test('ids are unique case-folded per namespace; deps exist, are not self and form a DAG', () => {
  has(v(base([task(), task({ id: 't1' })])), 'duplicate-id', 't1');
  has(v(base(undefined, { acceptance: [{ id: 'AC-1', text: 'a' }, { id: 'ac-1', text: 'b' }] })), 'duplicate-id', 'ac-1');
  has(v(base([task({ deps: ['T9'] })])), 'missing-dep', 'T1');
  has(v(base([task({ deps: ['T1'] })])), 'self-dep', 'T1');
  const c = v(base([task({ deps: ['T2'] }), task({ id: 'T2', deps: ['T1'], claims: ['src/b.ts'] })]));
  has(c, 'cycle', 'T1');
  has(c, 'cycle', 'T2');
});

test('acceptance: unknown references and criteria no code/test/review task covers (research does not count)', () => {
  has(v(base([task({ acceptance: ['AC-9'] })])), 'unknown-acceptance', 'T1');
  const r = v(base([task(), task({ id: 'R1', role: 'research', claims: [], checks: [], acceptance: ['AC-2'] })],
    { acceptance: [{ id: 'AC-1', text: 'a' }, { id: 'AC-2', text: 'b' }] }));
  has(r, 'uncovered-acceptance', 'AC-2');
  assert.ok(!r.problems.some((p) => p.at === 'AC-1'));
});

test('claims: escaping and ambiguous paths are refused; code/test need claims; review/research may not claim', () => {
  for (const c of ['/etc/x', '../x', 'a/../../x', 'a' + BS + 'b', '~/x', 'a//b', './a', '', 'a/./b', 'a\u{0}b']) has(v(base([task({ claims: [c] })])), 'claim-escape', 'T1');
  for (const c of ['src/*.ts', 'src/[ab].ts', 'src/{a,b}', '.git/config', 'x/.GIT/y', 'e\u{301}.ts']) has(v(base([task({ claims: [c] })])), 'claim-ambiguous', 'T1');
  has(v(base([task({ claims: ['src/A.ts', 'src/a.ts'] })])), 'claim-ambiguous', 'T1');
  has(v(base([task({ claims: ['src/x', 'src/x/'] })])), 'claim-ambiguous', 'T1');
  has(v(base([task({ claims: [] })])), 'claim-missing', 'T1');
  has(v(base([task({ role: 'test', claims: [] })])), 'claim-missing', 'T1');
  has(v(base([task({ role: 'review', claims: ['src/a.ts'] })])), 'claim-forbidden', 'T1');
});

test('claims and check cwd may not reach into or above the mission root', () => {
  const root = 'docs/missions/m1';
  has(v(base([task({ claims: ['docs/missions/m1/tasks.json'] })]), root), 'claim-forbidden', 'T1');
  has(v(base([task({ claims: ['docs/missions/m1/'] })]), root), 'claim-forbidden', 'T1');
  has(v(base([task({ claims: ['docs/'] })]), root), 'claim-forbidden', 'T1');
  has(v(base([task({ checks: [{ executable: 'npm', args: [], cwd: 'docs/missions/m1', timeoutSec: 60 }] })]), root), 'check-cwd', 'T1');
  assert.deepEqual(v(base([task({ claims: ['docs/missions/m10/x.md'] })]), root).problems, []);
});

test('overlapping claims across tasks serialize later: not a validation problem', () => {
  assert.deepEqual(v(base([task({ claims: ['src/'] }), task({ id: 'T2', claims: ['src/a.ts'] })])).problems, []);
});

test('checks: nonempty for code/test/review, repo-relative cwd, bare or repo-relative executable', () => {
  has(v(base([task({ checks: [] })])), 'check-missing', 'T1');
  has(v(base([task({ role: 'review', claims: [], checks: [] })])), 'check-missing', 'T1');
  for (const cwd of ['../', '/tmp', 'a/../..']) has(v(base([task({ checks: [{ executable: 'npm', args: [], cwd, timeoutSec: 60 }] })])), 'check-cwd', 'T1');
  for (const executable of ['/usr/bin/make', '..', '.', 'scripts/../x', 'a b']) {
    has(v(base([task({ checks: [{ executable, args: [], cwd: '.', timeoutSec: 60 }] })])), 'check-executable', 'T1');
  }
  assert.deepEqual(v(base([task({ checks: [{ executable: 'scripts/run.sh', args: ['--ci'], cwd: 'pkg', timeoutSec: 60 }] })])).problems, []);
});

test('research tasks validate, stay visible and are never dispatchable', () => {
  const r = v(base([task(), task({ id: 'R1', role: 'research', claims: [], checks: [], acceptance: [] })]));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.doc!.tasks.map(dispatchable), [true, false]);
});

test('control and format characters are refused (bidi in a claim, zero-width in a title)', () => {
  has(v(base([task({ claims: ['src/\u{202e}nav.ts'] })])), 'claim-ambiguous', 'T1');
  has(v(base([task({ title: 'Build\u{200b}nav' })])), 'control-char', 'T1');
  has(v(base([task({ checks: [{ executable: 'npm', args: ['a\u{7}'], cwd: '.', timeoutSec: 60 }] })])), 'control-char', 'T1');
  assert.deepEqual(v(base(undefined, { acceptance: [{ id: 'AC-1', text: 'line one\n\tline two' }] })).problems, []);
});

test('private identifiers in parsed strings are refused even when JSON-escaped', () => {
  const c = canaries();
  const at = c.email.indexOf('@');
  const escaped = JSON.stringify(base([task({ title: 'MAILX' })])).replace('MAILX', c.email.slice(0, at) + BS + 'u0040' + c.email.slice(at + 1));
  has(v(escaped), 'sensitive', 'email');
  has(v(base([task({ title: c['secret-github'] })])), 'sensitive', 'secret-github');
});
