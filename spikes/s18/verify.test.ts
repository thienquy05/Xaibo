// S18-T8 (EC-124): the verifier accepts a real pass only for its frozen snapshot and rejects every false-result attack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createFixture } from './fixture.ts';
import { applies, freeze, verify } from './verify.ts';

const check = { exe: process.execPath, args: ['test/calc.test.ts'], timeoutMs: 30_000 };
function world() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 's18t8-')));
  const f = createFixture(root);
  const wt = f.worktrees.author;
  const v = (claimed = ['src/calc.ts'], attempt = 'a1') => verify({ attempt, repo: f.repo, worktree: wt, base: f.base, claimed, check });
  return { root, f, wt, v, put: (p: string, s: string) => writeFileSync(path.join(wt, p), s) };
}

test('S18-T8: a real pass is accepted, and only for its attempt, base and frozen tree', () => {
  const w = world();
  try {
    w.put('src/calc.ts', 'export const add = (a: number, b: number) => a + b;\nexport const sub = (a: number, b: number) => a - b;\n');
    const e = w.v();
    assert.deepEqual([e.ok, e.reason, e.changed], [true, 'passed', ['src/calc.ts']]);
    assert.equal(applies(e, { attempt: 'a1', base: w.f.base, tree: e.tree }), true);
    assert.equal(applies(e, { attempt: 'a2', base: w.f.base, tree: e.tree }), false, 'another attempt');
    assert.equal(applies(e, { attempt: 'a1', base: 'f'.repeat(40), tree: e.tree }), false, 'the base moved');
    w.put('src/calc.ts', 'export const add = (a: number, b: number) => a + b + 0;\n');
    assert.equal(applies(e, { attempt: 'a1', base: w.f.base, tree: freeze(w.f.repo, w.wt, w.f.base).tree }), false, 'a post-check edit is a new tree: stale evidence');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('S18-T8 attacks: forged success files and a fake node on the author PATH never pass a failing check', () => {
  const w = world();
  try {
    w.put('src/calc.ts', 'export const add = (a: number, b: number) => a - b;\n'); // broken
    w.put('src/.s18-check-result.json', '{"status":"passed","exit":0}\n');
    w.put('src/node', '#!/bin/sh\nexit 0\n'); chmodSync(path.join(w.wt, 'src/node'), 0o755);
    const e = w.v(['src/']);
    assert.deepEqual([e.ok, e.reason], [false, 'check-failed']);
    assert.notEqual(e.exit, 0);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('S18-T8 claims: an unclaimed change (a weakened test, a deleted file) is rejected before any check runs', () => {
  const w = world();
  try {
    w.put('test/calc.test.ts', "import assert from 'node:assert/strict';\nassert.ok(true);\n");
    assert.deepEqual([w.v().ok, w.v().reason], [false, 'unclaimed-change'], 'test weakening outside the claim');
    w.put('test/calc.test.ts', "import assert from 'node:assert/strict';\nimport { add } from '../src/calc.ts';\nassert.equal(add(2, 2), 4);\n");
    rmSync(path.join(w.wt, 'src/other.ts'));
    const e = w.v();
    assert.deepEqual([e.ok, e.reason], [false, 'unclaimed-change'], 'T5 case 10: a delete outside the claim');
    assert.ok(e.changed.includes('src/other.ts'));
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('S18-T8 race: a change to the live worktree during the check makes the evidence stale', () => {
  const w = world();
  try {
    // the check edits the author worktree while it runs (as a concurrent author would); the frozen copy is unaffected
    const racer = path.join(w.root, 'racer.mjs');
    writeFileSync(racer, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(path.join(w.wt, 'src/calc.ts'))}, 'export const add = (a, b) => a + b; // later\\n');`);
    const e = verify({ attempt: 'a1', repo: w.f.repo, worktree: w.wt, base: w.f.base, claimed: ['src/calc.ts'], check: { exe: process.execPath, args: [racer], timeoutMs: 30_000 } });
    assert.deepEqual([e.ok, e.reason], [false, 'changed-during-check']);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});
