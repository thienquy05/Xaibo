// XAIBO-PROD-718 (v1-A post-gate cleanup A; design .handoff/v1a-cl-a-design.md with its adopted security review fixes): the shared
// helpers the cleanup introduces exist and behave as the copies they replace (bounded id, session key, holder match, the expiring
// single-use map, teardown membership, refresher and rounds). Generated app-server bindings hold exactly the STAMP keys and none of
// the unused roots. Namespace or dynamic imports keep each case failing on its own until it lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ipc from '../../src/shared/ipc.ts';
import * as control from '../../src/service/status/control.ts';
import * as teardown from '../../src/main/pty/teardown.ts';
import type { Snapshot } from '../../src/main/pty/teardown.ts';

const SRC = join(import.meta.dirname, '..', '..', 'src');
type Fn = (...a: never[]) => unknown;
const fn = <T extends Fn>(mod: object, name: string): T => {
  const f = (mod as Record<string, unknown>)[name];
  assert.equal(typeof f, 'function', `${name} is exported`);
  return f as T;
};

// ---- #3 one bounded-id predicate ----

test('#3: boundedId from shared/ipc: a non-empty string of at most 256 characters', () => {
  const boundedId = fn<(v: unknown) => boolean>(ipc, 'boundedId');
  assert.equal(boundedId('a'), true);
  assert.equal(boundedId('x'.repeat(256)), true);
  for (const bad of ['', 'x'.repeat(257), 1, null, undefined, {}, ['a'], true]) assert.equal(boundedId(bad), false, JSON.stringify(bad)?.slice(0, 20));
});

// ---- #11 one session key ----

test('#11: sessionKey from status/control is the NUL join', () => {
  const sessionKey = fn<(a: string, p: string, s: string) => string>(control, 'sessionKey');
  assert.equal(sessionKey('codex', 'p1', 'sid-1'), 'codex\0p1\0sid-1');});

// ---- #4 one holder-match check ----

test('#4: matches(h, agent, profile, session) compares the holder key only (each caller keeps its own channel test)', () => {
  const matches = fn<(h: unknown, agent: string, profile: string, session: string) => boolean>(control, 'matches');
  const c = control.createControl();
  assert.equal(c.bind({ agent: 'codex', profile: 'p1', sessionId: 's1', channel: 'acp', gen: 'g1' }), true);
  const h = c.holder('g1')!;
  assert.equal(matches(h, 'codex', 'p1', 's1'), true);
  assert.equal(matches(h, 'claude', 'p1', 's1'), false);
  assert.equal(matches(h, 'codex', 'p2', 's1'), false);
  assert.equal(matches(h, 'codex', 'p1', 's2'), false);
});

// ---- #9 one expiring single-use map (security review fix 4) ----

type Expiring = <T>(o: { ttlMs: number; max: number; now: () => number }) => { keep(id: string, value: T): void; take(id: unknown, keepIt?: boolean): T | null };
const expiring = async () => fn<Expiring>(await import('../../src/shared/expiring.ts'), 'expiring');
const clock = () => { const c = { t: 1000, now: () => c.t }; return c; };

test('#9: expiring: single use; keepIt reads without consuming', async () => {
  const c = clock(), m = (await expiring())<{ n: number }>({ ttlMs: 100, max: 8, now: c.now });
  m.keep('a', { n: 1 });
  assert.equal(m.take('a', true)?.n, 1, 'keepIt: read');
  assert.equal(m.take('a')?.n, 1, 'still there after a keepIt read');
  assert.equal(m.take('a'), null, 'single use');
});

test('#9: expiring: accepted at exactly ttl, refused past it; an expired take still consumes', async () => {
  const c = clock(), m = (await expiring())<{ n: number }>({ ttlMs: 100, max: 8, now: c.now });
  m.keep('a', { n: 1 });
  m.keep('b', { n: 2 });
  c.t += 100;
  assert.equal(m.take('a')?.n, 1, '<= ttl is accepted');
  c.t += 1;
  assert.equal(m.take('b'), null, 'past ttl');
  c.t -= 1;
  assert.equal(m.take('b'), null, 'the expired take deleted it before the expiry check');
});

test('#9: expiring: expired entries are purged before the oldest is evicted at max', async () => {
  const c = clock(), m = (await expiring())<{ n: number }>({ ttlMs: 100, max: 2, now: c.now });
  m.keep('a', { n: 1 });
  c.t += 1;
  m.keep('b', { n: 2 });
  c.t += 49;
  m.keep('a', { n: 3 }); // a stays first in insertion order with a fresh stamp
  c.t += 52; // b expired (101 ms), a not (52 ms)
  m.keep('c', { n: 4 });
  assert.equal(m.take('a')?.n, 3, 'the expired b is purged first, so the oldest-inserted a is not evicted');
  assert.equal(m.take('c')?.n, 4);
  assert.equal(m.take('b'), null);
  for (let i = 0; i < 3; i++) m.keep(`k${i}`, { n: i });
  assert.deepEqual([m.take('k0'), m.take('k1')?.n, m.take('k2')?.n], [null, 1, 2], 'at max the oldest goes');
});

test('#9: expiring: a non-string id is refused and consumes nothing', async () => {
  const c = clock(), m = (await expiring())<{ n: number }>({ ttlMs: 100, max: 8, now: c.now });
  m.keep('1', { n: 1 });
  for (const bad of [1, null, undefined, {}, ['1']]) assert.equal(m.take(bad), null, String(bad));
  assert.equal(m.take('1')?.n, 1, 'a refused id consumed nothing');
});

// ---- #12 recordMembers, #18 rounds (security review fixes 2 and 9) ----

const snap = (rows: [pid: number, ppid: number, start: string][]): Snapshot => new Map(rows.map(([pid, ppid, start]) => [pid, { ppid, tty: '??', start }]));
type Member = { pid: number; running: boolean; recorded: boolean; members: Map<number, string> };

test('#12: recordMembers records the child (pid + start) once, while running, then its descendants; stale identities go', () => {
  const recordMembers = fn<(c: Member, s: Snapshot) => void>(teardown, 'recordMembers');
  const s = snap([[10, 1, 'S10'], [11, 10, 'S11'], [12, 11, 'S12'], [20, 1, 'S20']]);
  const c: Member = { pid: 10, running: true, recorded: false, members: new Map([[99, 'gone']]) };
  recordMembers(c, s);
  assert.equal(c.recorded, true);
  assert.deepEqual([...c.members].sort(), [[10, 'S10'], [11, 'S11'], [12, 'S12']], 'child, descendants; the stale identity dropped; never an unrelated process');
});

test('#12: recordMembers never records the pid when not running or already recorded (pid reuse); known members keep their descendants', () => {
  const recordMembers = fn<(c: Member, s: Snapshot) => void>(teardown, 'recordMembers');
  const s = snap([[10, 1, 'S10'], [11, 10, 'S11'], [30, 1, 'S30'], [31, 30, 'S31']]);
  const exited: Member = { pid: 10, running: false, recorded: false, members: new Map() };
  recordMembers(exited, s);
  assert.deepEqual([exited.recorded, [...exited.members]], [false, []], 'an exited child is never recorded');
  const reused: Member = { pid: 10, running: true, recorded: true, members: new Map([[30, 'S30']]) };
  recordMembers(reused, s);
  assert.equal(reused.members.has(10), false, 'recorded once: a reused pid is never added');
  assert.deepEqual([...reused.members].sort(), [[30, 'S30'], [31, 'S31']], 'descendants of known members are still collected');
});

type Rounds = <T>(todo: () => T[], stop: (x: T) => Promise<boolean | null>) => Promise<T[]>;

test('#18: rounds runs at most three rounds; the last round decides', async () => {
  const rounds = fn<Rounds>(teardown, 'rounds');
  const calls: string[] = [];
  const failed = await rounds(() => ['a', 'b'], async (x) => { calls.push(x); return x === 'a'; });
  assert.equal(calls.length, 6, 'three rounds over the same two');
  assert.deepEqual(failed, ['a']);
});

test('#18: rounds stops early when nothing is left; the previous failures stay; null is not failed', async () => {
  const rounds = fn<Rounds>(teardown, 'rounds');
  const busy = new Set(['a', 'b', 'c']);
  let n = 0;
  const failed = await rounds(() => [...busy], async (x) => { n++; busy.delete(x); return x === 'a' ? true : x === 'b' ? null : false; });
  assert.equal(n, 3, 'one round: nothing left to stop after it');
  assert.deepEqual(failed, ['a'], 'the early stop keeps the round\'s failure; null counts as not failed');
  const none = await rounds(() => [] as string[], async () => true);
  assert.deepEqual(none, []);
});

// ---- #12 refresher: each caller's record and watch rules (security review fix 2) ----

type Refresher = (o: { ps(): Snapshot | null; channels(): Iterable<Member>; record(c: Member): boolean; watch(c: Member): boolean; ms: number }) => () => Promise<void>;

test('#12: refresher records only what record() picks and keeps a timer only while watch() holds', { timeout: 5000 }, async () => {
  const refresher = fn<Refresher>(teardown, 'refresher');
  const s = snap([[10, 1, 'S10'], [11, 10, 'S11'], [20, 1, 'S20'], [21, 20, 'S21']]);
  // ACP: every channel, watched while busy; a stopped channel with members still gains their descendants
  const stopped: Member = { pid: 20, running: false, recorded: true, members: new Map([[20, 'S20']]) };
  let calls = 0, busy = true;
  const acp = refresher({ ps: () => { calls++; return s; }, channels: () => [stopped], record: () => true, watch: () => busy, ms: 5 });
  await acp();
  assert.deepEqual([...stopped.members].sort(), [[20, 'S20'], [21, 'S21']], 'ACP records a stopped channel\'s descendants');
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(calls > 1, 'the timer refreshes while busy');
  busy = false;
  await new Promise((r) => setTimeout(r, 20));
  const after = calls;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, after, 'the timer stops once nothing is watched');
  // app-server: running channels only; a stopped one is skipped and nothing is watched
  const gone: Member = { pid: 10, running: false, recorded: true, members: new Map([[10, 'S10']]) };
  let n = 0;
  const app = refresher({ ps: () => { n++; return s; }, channels: () => [gone], record: (c) => c.running, watch: (c) => c.running, ms: 5 });
  await app();
  assert.deepEqual([...gone.members], [[10, 'S10']], 'a stopped channel is not refreshed');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(n, 1, 'no timer when nothing runs');
});

// ---- #25 generated bindings ----

test('#25: generated/ holds exactly the STAMP keys; the unused roots (Thread, ThreadItem) are gone', () => {
  const dir = join(SRC, 'service', 'adapters', 'codex', 'appserver', 'generated');
  const onDisk = (readdirSync(dir, { recursive: true, withFileTypes: true }))
    .filter((d) => d.isFile() && !(d.parentPath === dir && d.name === 'STAMP.json'))
    .map((d) => join(d.parentPath, d.name).slice(dir.length + 1)).sort();
  const stamp = JSON.parse(readFileSync(join(dir, 'STAMP.json'), 'utf8')) as { files: Record<string, string> };
  assert.deepEqual(onDisk, Object.keys(stamp.files).sort(), 'every file is a STAMP key and every key a file');
  for (const gone of ['v2/ThreadItem.ts', 'v2/Thread.ts']) assert.equal(onDisk.includes(gone), false, `${gone} is not used by the client`);
});
