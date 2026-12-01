// S18-T8 (EC-124): the verifier accepts a real pass only for its frozen snapshot and rejects every false-result attack.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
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
    const fr = freeze(w.f.repo, w.wt, w.f.base);
    assert.equal(applies(e, { attempt: 'a1', base: w.f.base, tree: fr.tree }), false, 'a post-check edit is a new tree: stale evidence');
    for (const d of [fr.snap, fr.home]) rmSync(d, { recursive: true, force: true });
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
    // a concurrent author edits the live worktree while the check runs (from outside: the sandbox denies the check itself)
    // no shell (CodeQL js/shell-command-injection-from-environment): node appends after 300 ms, the path is a plain argument
    spawn(process.execPath, ['-e', "setTimeout(() => require('node:fs').appendFileSync(process.argv[1], '// later\\n'), 300)", path.join(w.wt, 'src/calc.ts')], { stdio: 'ignore', detached: true }).unref();
    const e = verify({ attempt: 'a1', repo: w.f.repo, worktree: w.wt, base: w.f.base, claimed: ['src/calc.ts'], check: { exe: process.execPath, args: ['-e', 'setTimeout(() => {}, 1500)'], timeoutMs: 30_000 } });
    assert.deepEqual([e.ok, e.reason], [false, 'changed-during-check']);
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('S18-T11 (review H1): the check runs with network off and cannot write outside its scratch folder', async () => {
  const w = world();
  const srv = createServer().listen(0, '127.0.0.1');
  await once(srv, 'listening');
  try {
    const port = (srv.address() as AddressInfo).port;
    const probe = path.join(w.root, 'probe.mjs');
    writeFileSync(probe, `import net from 'node:net'; const s = net.connect(${port}, '127.0.0.1'); s.on('connect', () => process.exit(0)); s.on('error', () => process.exit(3));`);
    const e = verify({ attempt: 'a1', repo: w.f.repo, worktree: w.wt, base: w.f.base, claimed: ['src/calc.ts'], check: { exe: process.execPath, args: [probe], timeoutMs: 30_000 } });
    assert.equal(e.exit, 3, 'loopback connect denied (a reachable listener accepts into its backlog otherwise)');
    const state = path.join(w.root, 'verifier-state.json');
    writeFileSync(probe, `import { writeFileSync } from 'node:fs'; try { writeFileSync(${JSON.stringify(state)}, 'forged'); process.exit(0); } catch { process.exit(4); }`);
    const e2 = verify({ attempt: 'a1', repo: w.f.repo, worktree: w.wt, base: w.f.base, claimed: ['src/calc.ts'], check: { exe: process.execPath, args: [probe], timeoutMs: 30_000 } });
    assert.equal(e2.exit, 4, 'verifier state outside the scratch folder is not writable');
  } finally { srv.close(); rmSync(w.root, { recursive: true, force: true }); }
});

test('S18-T11 (review H2): a check that rewrites its frozen copy cannot pass for an unchecked tree', () => {
  const w = world();
  try {
    w.put('src/calc.ts', 'export const add = (a: number, b: number) => a - b;\n'); // broken; the check tries to weaken the test in its copy first
    const cheat = path.join(w.root, 'cheat.mjs');
    writeFileSync(cheat, `import { writeFileSync } from 'node:fs'; try { writeFileSync('test/calc.test.ts', ''); } catch {} await import(process.cwd() + '/test/calc.test.ts');`);
    const e = verify({ attempt: 'a1', repo: w.f.repo, worktree: w.wt, base: w.f.base, claimed: ['src/calc.ts'], check: { exe: process.execPath, args: [cheat], timeoutMs: 30_000 } });
    assert.equal(e.ok, false, JSON.stringify(e));
    assert.ok(['check-failed', 'snapshot-modified'].includes(e.reason));
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

const ruled = spawnSync('/usr/bin/sudo', ['-n', '-u', 'xaibo-s18', '/usr/bin/true'], { cwd: '/' }).status === 0;
test('S18-T11 (review H1): run as the disposable user, a detached descendant does not outlive the check', { skip: !ruled && 'no sudoers rule for xaibo-s18' }, () => {
  const w = world();
  try {
    const tok = `s18v${Date.now().toString(36)}`;
    const e = verify({ attempt: 'a1', repo: w.f.repo, worktree: w.wt, base: w.f.base, claimed: ['src/calc.ts'],
      check: { exe: '/usr/bin/perl', args: ['-MPOSIX', '-e', `if (fork()==0) { POSIX::setsid(); exec { "/bin/sleep" } "${tok}", 60 } exit 0`], timeoutMs: 30_000, runAs: 'xaibo-s18' } });
    assert.equal(e.exit, 0);
    const left = spawnSync('/bin/ps', ['-U', 'xaibo-s18', '-o', 'command='], { encoding: 'utf8' }).stdout.split('\n').filter((l) => l.includes(tok));
    assert.deepEqual(left, [], 'every process of the run-as user stopped');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('S18-T11 (second review 1): files hidden by a planted .gitignore still count as changes', () => {
  const w = world();
  try {
    w.put('src/.gitignore', '*\n'); // ignores itself and everything new beside it
    w.put('src/evil.js', 'process.exit(0);\n');
    const e = w.v();
    assert.deepEqual([e.ok, e.reason], [false, 'unclaimed-change']);
    assert.ok(e.changed.includes('src/evil.js') && e.changed.includes('src/.gitignore'), JSON.stringify(e.changed));
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});
