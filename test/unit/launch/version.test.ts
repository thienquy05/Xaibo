// XAIBO-PROD-706 (V1A D-A-15 shared piece; design .handoff/v1a-d15-design.md "Shared piece" with review A-L1, A-L2): the exact
// version of the granted executable bytes. One run of `exe --version` through spawn.ts run (no shell, cwd '/', 3 s, 64 KiB) with the
// environment ptyEnv built for the launch (never main's own); the version token on the first line, followed only by the end of the line,
// whitespace or "("; kept only when the bytes still hash to the sha256 the grant just proved; cached by realpath + sha256 (at most 16).
// Any failure is null and never cached; output is never logged. Fake run, temp files; synthetic versions only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint } from '../../../src/main/launch/grants.ts';
import { createExactVersion, exactVersion } from '../../../src/main/launch/version.ts';
import { ptyEnv } from '../../../src/main/pty/env.ts';
import type { RunOptions, RunResult } from '../../../src/service/spawn.ts';

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xver-')));
after(() => rmSync(base, { recursive: true, force: true }));
const BODY = '#!/bin/sh\necho agent\n';
let n = 0;
async function exe() {
  const file = join(base, `agent-${n++}`);
  writeFileSync(file, BODY, { mode: 0o755 });
  return { file, sha: (await fingerprint(file))!.exeSha256 };
}
const env = () => { const r = ptyEnv({ trusted: { PATH: '/usr/bin:/bin' }, envKeys: [], profile: { default: true } }); if (!r.ok) throw new Error('env'); return r.env; };
const ok = (out: string): RunResult => ({ code: 0, signal: null, stdout: Buffer.from(out), timedOut: false, overflow: false, error: false });
function fake(result: RunResult | ((file: string) => RunResult)) {
  const calls: { file: string; args: readonly string[]; o: RunOptions }[] = [];
  const run = async (file: string, args: readonly string[], o: RunOptions) => { calls.push({ file, args, o }); return typeof result === 'function' ? result(file) : result; };
  return { calls, version: createExactVersion({ run }) };
}

test('one run of exe --version: no shell, cwd /, 3 s, 64 KiB, exactly the ptyEnv environment it was given', async () => {
  assert.equal(typeof exactVersion, 'function', 'the production instance main wires');
  const x = await exe(), e = env(), f = fake(ok('2.1.334 (Claude Code)\n'));
  assert.equal(await f.version(x.file, x.sha, e), '2.1.334');
  assert.equal(f.calls.length, 1);
  const c = f.calls[0]!;
  assert.deepEqual([c.file, c.args, c.o.cwd, c.o.timeoutMs, c.o.maxBytes], [x.file, ['--version'], '/', 3_000, 64 * 1024]);
  assert.equal(c.o.env, e, 'review A-L2: the launch environment ptyEnv built, never main\'s own');
});

test('a cache hit (same realpath and sha256) runs nothing; another sha256 is never served from it', async () => {
  const x = await exe(), f = fake(ok('1.5.6\n'));
  assert.equal(await f.version(x.file, x.sha, env()), '1.5.6');
  assert.equal(await f.version(x.file, x.sha, env()), '1.5.6');
  assert.equal(f.calls.length, 1);
  assert.equal(await f.version(x.file, 'f'.repeat(64), env()), null, 'not the bytes on disk');
});

test('TOCTOU: bytes swapped while --version ran: null and not cached', async () => {
  const x = await exe();
  let swap = true;
  const f = fake((file) => { if (swap) writeFileSync(file, '#!/bin/sh\necho swapped\n'); return ok('2.1.334\n'); });
  assert.equal(await f.version(x.file, x.sha, env()), null, 'the run read other bytes than the grant proved');
  writeFileSync(x.file, BODY);
  swap = false;
  assert.equal(await f.version(x.file, x.sha, env()), '2.1.334');
  assert.equal(f.calls.length, 2, 'the failed result was not cached');
});

test('review A-L1: exact version only; a prerelease is its own version; a longer token or a later line is no version', async () => {
  const cases: [string, string | null][] = [
    ['2.1.334 (Claude Code)\n', '2.1.334'], ['1.5.6\n', '1.5.6'], ['codex-cli 0.160.0\n', '0.160.0'], ['2.1.334', '2.1.334'],
    ['2.1.334-beta\n', '2.1.334-beta'], ['1.5.6-rc.1 (x)\n', '1.5.6-rc.1'],
    ['2.1.334.1\n', null], ['2.1.334rc1\n', null], ['2.1.334+local\n', null], ['2.1.334_x\n', null],
    ['agent\n2.1.334\n', null], ['', null], ['no version here\n', null],
  ];
  const x = await exe();
  for (const [out, want] of cases) assert.equal(await fake(ok(out)).version(x.file, x.sha, env()), want, JSON.stringify(out));
});

test('any failure is null and never cached: timeout, non-zero exit, oversize, spawn error, signal, a throwing run', async () => {
  const x = await exe();
  const bad: Partial<RunResult>[] = [{ timedOut: true }, { code: 1 }, { overflow: true }, { error: true, code: null }, { code: null, signal: 'SIGKILL' }];
  for (const b of bad) {
    const f = fake({ ...ok('2.1.334\n'), ...b });
    assert.equal(await f.version(x.file, x.sha, env()), null, JSON.stringify(b));
    assert.equal(await f.version(x.file, x.sha, env()), null);
    assert.equal(f.calls.length, 2, 'not cached: ' + JSON.stringify(b));
  }
  const thrower = createExactVersion({ run: async () => { throw new Error('synthetic'); } });
  assert.equal(await thrower(x.file, x.sha, env()), null);
  assert.equal(await fake(ok('2.1.334\n')).version(join(base, 'missing'), x.sha, env()), null, 'no file');
});

test('review A-L2: never runs without an environment ptyEnv built', async () => {
  const x = await exe(), f = fake(ok('2.1.334\n'));
  for (const e of [undefined, null, {}, { PATH: '/usr/bin:/bin', TERM: 'xterm-256color' }, process.env])
    assert.equal(await f.version(x.file, x.sha, e as never), null);
  assert.equal(f.calls.length, 0);
});

test('at most 16 cached entries: the oldest is run again', async () => {
  const xs = [];
  for (let i = 0; i < 17; i++) xs.push(await exe());
  const f = fake(ok('1.5.6\n'));
  for (const x of xs) assert.equal(await f.version(x.file, x.sha, env()), '1.5.6');
  assert.equal(f.calls.length, 17);
  await f.version(xs[16]!.file, xs[16]!.sha, env());
  assert.equal(f.calls.length, 17, 'the newest is cached');
  await f.version(xs[0]!.file, xs[0]!.sha, env());
  assert.equal(f.calls.length, 18, 'the oldest was dropped');
});

test('output is never logged', async (ctx) => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => ctx.mock.method(console, m, () => {}));
  const canary = 'XaiboCanary' + Math.random().toString(36).slice(2).replace(/[^a-z0-9]/g, '');
  const x = await exe();
  const good = fake(ok(`2.1.334 ${canary}\n`)), bad = fake({ ...ok(canary), code: 1 });
  assert.equal(await good.version(x.file, x.sha, env()), '2.1.334');
  assert.equal(await bad.version(x.file, x.sha, env()), null);
  for (const s of spies) assert.equal(JSON.stringify(s.mock.calls.map((c) => c.arguments)).includes(canary), false);
  for (const c of [...good.calls, ...bad.calls]) assert.equal(c.o.log, undefined, 'no logger receives the run');
});
