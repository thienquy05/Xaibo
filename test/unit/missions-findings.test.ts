// XAIBO-PROD-663 (V1M-T17a3; design .handoff/v1m-t17a3-design.md v2): the R1-R5 detector over the author's stream-json. Synthetic events.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFindingDetector } from '../../src/service/missions/findings.ts';

const S = '00000000-0000-4000-8000-0000000000f1';
let n = 0;
const use = (name: string, input: Record<string, unknown>, o: { session?: string; parent?: string | null } = {}) => {
  const id = 'tu' + (++n);
  return { id, line: JSON.stringify({ type: 'assistant', session_id: o.session ?? S, parent_tool_use_id: o.parent ?? null, message: { id: 'm' + n, content: [{ type: 'tool_use', id, name, input }] } }) };
};
const res = (id: string, content: string, isError = false, session = S) => JSON.stringify({ type: 'user', session_id: session, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content }] } });
const kit = () => { const clock = { t: 0 }; return { clock, d: createFindingDetector({ session: S, now: () => clock.t }) }; };
const call = (d: ReturnType<typeof createFindingDetector>, name: string, input: Record<string, unknown>, out: string, err = false) => {
  const u = use(name, input);
  const a = d.line(u.line);
  const b = d.line(res(u.id, out, err));
  return a ?? b;
};

test('R2: the same call and result four times in a row is reported once', () => {
  const { d } = kit();
  const got = [1, 2, 3, 4, 5].map(() => call(d, 'Read', { file_path: 'src/a.ts' }, 'same'));
  assert.deepEqual(got, [null, null, null, 'R2', null]);
});

test('R3: the same error three times in a row', () => {
  const { d } = kit();
  const got = [1, 2, 3].map((i) => call(d, 'Edit', { file_path: 'src/a.ts', old_string: 'x' + i }, 'no match', true));
  assert.deepEqual(got, [null, null, 'R3']);
});

test('R4: a two-call cycle repeated three times', () => {
  const { d } = kit();
  const got: (string | null)[] = [];
  for (let i = 0; i < 3; i++) { got.push(call(d, 'Read', { file_path: 'a' }, 'A')); got.push(call(d, 'Read', { file_path: 'b' }, 'B')); }
  assert.equal(got.filter(Boolean).join(), 'R4');
});

test('a broken pattern reports nothing', () => {
  const { d } = kit();
  const got = [['a', 'A'], ['a', 'A'], ['a', 'A'], ['b', 'B'], ['a', 'A'], ['c', 'C']].map(([f, o]) => call(d, 'Read', { file_path: f }, o!));
  assert.deepEqual(got.filter(Boolean), []);
});

test('R1 only while no call is in flight; a long call is R5, never R1 (review L7)', () => {
  const a = kit();
  a.d.line(res(use('Read', {}).id, 'x'));
  a.clock.t = 300_000;
  assert.equal(a.d.tick(), 'R1');
  assert.equal(a.d.tick(), null, 'once');
  const b = kit();
  b.d.line(use('Read', { file_path: 'big' }).line);
  b.clock.t = 300_000;
  assert.equal(b.d.tick(), null, 'a call in flight is not inactivity');
  b.clock.t = 600_000;
  assert.equal(b.d.tick(), 'R5');
});

test('other sessions, child events and results without a pending call never count (review L9)', () => {
  const { d } = kit();
  const got: (string | null)[] = [];
  for (let i = 0; i < 5; i++) {
    const u = use('Read', { file_path: 'a' }, { session: '00000000-0000-4000-8000-0000000000f2' });
    got.push(d.line(u.line), d.line(res(u.id, 'same', false, '00000000-0000-4000-8000-0000000000f2')));
    const c = use('Read', { file_path: 'a' }, { parent: 'tu-parent' });
    got.push(d.line(c.line));
    got.push(d.line(res('never-used-' + i, 'same')));
  }
  assert.deepEqual(got.filter(Boolean), []);
});

test('pending calls are bounded (XAIBO-PROD-666: the first call past the bound is R5 at once); junk lines are ignored', () => {
  const { d, clock } = kit();
  const got = Array.from({ length: 200 }, (_, i) => d.line(use('Read', { file_path: 'f' + i }).line));
  assert.deepEqual(got.map((r, i) => (r ? i + ':' + r : null)).filter(Boolean), ['64:R5']);
  assert.equal(d.line('not json'), null);
  clock.t = 600_000;
  assert.equal(d.tick(), null, 'R5 once per attempt');
});

test('code review L5: calls beyond the pending bound never become pending, so they cannot count toward R2 (XAIBO-PROD-666: the first is R5)', () => {
  const { d } = kit();
  for (let i = 0; i < 64; i++) d.line(use('Read', { file_path: 'open' + i }).line);
  const got = [1, 2, 3, 4].map(() => call(d, 'Read', { file_path: 'a' }, 'same'));
  assert.deepEqual(got.filter(Boolean), ['R5'], 'never R2');
});
