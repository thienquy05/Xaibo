// XAIBO-PROD-699 (V1A-T07; FR-24, EC-20, EC-76; design §6.15.3): the embedded launcher in main. The same grant revalidation and
// command build as the external launcher (P7-T02/T03), then the PTY host instead of Terminal: argv spawned directly (no shell),
// argv[0] the realpath the grant bound, an environment only ptyEnv built (never main's own), and a non-default profile's root
// from main's trusted environment. A blocked or refused launch starts nothing.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, grantLaunch, readGrants } from '../../../src/main/launch/grants.ts';
import { launchEmbedded, type EmbedRequest } from '../../../src/main/launch/embed.ts';
import { isPtyEnv } from '../../../src/main/pty/env.ts';
import type { StartRequest, StartResult } from '../../../src/main/pty/host.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const ID = '00000000-0000-4000-8000-0000000b7c07';
type Version = (exeReal: string, sha256: string, env: Record<string, string>) => Promise<string | null>;
async function world(o: { grant?: boolean; result?: StartResult; envKeys?: string[]; agent?: string; grantKey?: string; version?: Version } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xembed-')));
  dirs.push(base);
  const agent = o.agent ?? 'claude', grantKey = o.grantKey ?? agent;
  const exe = join(base, agent);
  writeFileSync(exe, '#!/bin/sh\nexec cat\n', { mode: 0o755 });
  const req: EmbedRequest = { dataDir: join(base, 'data'), grantKey, agent, names: [agent], executable: exe, args: ['--session-id', '{id}'], envKeys: o.envKeys ?? [], nativeId: ID, cwd: base };
  if (agent === 'gemini') { req.args = []; delete req.nativeId; } // gemini ids need a catalog pattern; none is needed here
  if (o.grant !== false) await grantLaunch(req.dataDir, grantKey, { exe, template: req.args, envKeys: req.envKeys }, 'bundled', await fingerprint(exe), 1);
  const starts: StartRequest[] = [];
  const trusted = { PATH: '/usr/bin:/bin', HOME: base, ANTHROPIC_API_KEY: 'canary-not-passed', CLAUDE_CONFIG_DIR: join(base, 'alt'), NODE_OPTIONS: '--canary' };
  const deps = { trusted, start: (q: StartRequest): StartResult => { starts.push(q); return o.result ?? { ok: true, handle: 'h-1' }; }, ...(o.version ? { version: o.version } : {}) };
  return { base, exe, req, starts, deps };
}

test('a granted embedded launch spawns the validated argv directly in a PTY with a fresh environment', async () => {
  const w = await world();
  assert.deepEqual(await launchEmbedded(w.req, w.deps), { status: 'started', handle: 'h-1' });
  assert.equal(w.starts.length, 1);
  const q = w.starts[0]!;
  assert.deepEqual([q.file, q.args, q.cwd, q.cols, q.rows], [w.exe, ['--session-id', ID], w.base, 80, 24]);
  assert.equal(isPtyEnv(q.env), true, 'only an environment ptyEnv built');
  assert.equal(q.env!.TERM, 'xterm-256color');
  for (const k of ['ANTHROPIC_API_KEY', 'NODE_OPTIONS', 'CLAUDE_CONFIG_DIR']) assert.equal(k in q.env!, false, `${k} never passes to a default-profile launch`);
});

test('review M4: the login PATH and an env-chosen profile\'s root are the ones the service detected with', async () => {
  const w = await world({ envKeys: ['CLAUDE_CONFIG_DIR'] });
  assert.equal((await launchEmbedded({ ...w.req, loginPath: '/login/bin:/usr/bin:/bin', profileRoot: join(w.base, 'login-alt') }, w.deps)).status, 'started');
  assert.equal(w.starts[0]!.env!.CLAUDE_CONFIG_DIR, join(w.base, 'login-alt'), 'not main\'s own value');
  assert.equal(w.starts[0]!.env!.PATH, '/login/bin:/usr/bin:/bin');
  const none = await world({ envKeys: ['CLAUDE_CONFIG_DIR'] });
  const r = await launchEmbedded({ ...none.req, profileRoot: null }, { ...none.deps, trusted: { PATH: '/usr/bin:/bin' } });
  assert.deepEqual(r, { status: 'refused', reason: 'profile' }, 'no root known: refused, nothing started');
  assert.equal(none.starts.length, 0);
});

test('no grant, a changed executable or a refused command starts nothing', async () => {
  const w = await world({ grant: false });
  assert.deepEqual(await launchEmbedded(w.req, w.deps), { status: 'blocked', blocked: 'grant required' });
  const c = await world();
  writeFileSync(c.exe, '#!/bin/sh\necho changed\n', { mode: 0o755 });
  assert.deepEqual(await launchEmbedded(c.req, c.deps), { status: 'blocked', blocked: 'renewal required', field: 'exe-hash' });
  const d = await world();
  assert.deepEqual(await launchEmbedded({ ...d.req, cwd: join(d.base, 'missing') }, d.deps), { status: 'refused', reason: 'cwd' });
  assert.deepEqual([w.starts, c.starts, d.starts], [[], [], []]);
});

test('host refusals are results: capacity and closed admission are refusals, a spawn failure is a failure', async () => {
  for (const [reason, want] of [['capacity', { status: 'refused', reason: 'capacity' }], ['closed', { status: 'refused', reason: 'closed' }], ['spawn-failed', { status: 'failed' }]] as const) {
    const w = await world({ result: { ok: false, reason } });
    assert.deepEqual(await launchEmbedded(w.req, w.deps), want, reason);
  }
});

test('provisionalBound from the service is validated: bounded, uuid keys, positive integer sessions, exact keys', async () => {
  const { parseServiceEvent } = await import('../../../src/shared/ipc.ts');
  const K = '00000000-0000-4000-8000-0000000e0731';
  assert.deepEqual(parseServiceEvent({ v: 1, type: 'provisionalBound', bound: [{ key: K, session: 5 }] }), { v: 1, type: 'provisionalBound', bound: [{ key: K, session: 5 }] });
  for (const bad of [{ v: 1, type: 'provisionalBound', bound: [{ key: 'x', session: 5 }] }, { v: 1, type: 'provisionalBound', bound: [{ key: K, session: 0 }] },
    { v: 1, type: 'provisionalBound', bound: [{ key: K, session: 5, extra: 1 }] }, { v: 1, type: 'provisionalBound', bound: Array.from({ length: 33 }, () => ({ key: K, session: 5 })) },
    { v: 1, type: 'provisionalBound', bound: {} }, { v: 1, type: 'provisionalBound', bound: [], more: 1 }])
    assert.equal(parseServiceEvent(bad), null, JSON.stringify(bad).slice(0, 60));
});

// XAIBO-PROD-706 (V1A D-A-15 Part A; FR-55, S-40, EC-112; design .handoff/v1a-d15-design.md Part A with review A-L2, A-L3): main
// decides at spawn whether this PTY may get the one OSC 7501 probe answer, from launch facts it proved itself: the launch's agent id
// and the exact version of the granted bytes (realpath + the sha256 revalidate just proved) on the allowlist. The version check runs
// only for an allowlisted agent, with the launch's own environment; after it the grant is revalidated again, so a swap during the
// check starts nothing. Any failure is no answer; the launch itself is unchanged.
function versions(v: string | null | Error) {
  const calls: [string, string, Record<string, string>][] = [];
  const version: Version = async (exeReal, sha256, env) => { calls.push([exeReal, sha256, env]); if (v instanceof Error) throw v; return v; };
  return { calls, version };
}

test('D-A-15: claude 2.1.334 of the granted bytes answers; the check gets the grant\'s realpath and sha256 and the launch environment', async () => {
  const v = versions('2.1.334');
  const w = await world({ version: v.version });
  assert.deepEqual(await launchEmbedded(w.req, w.deps), { status: 'started', handle: 'h-1' });
  const q = w.starts[0]!;
  assert.equal(q.answerProbe, true);
  assert.deepEqual(v.calls.map(([e, s]) => [e, s]), [[w.exe, readGrants(w.req.dataDir)['claude']!.exeSha256]]);
  assert.equal(v.calls[0]![2], q.env, 'review A-L2: the same ptyEnv object the PTY starts with');
});

test('D-A-15: another version, a prerelease, no version or a failing check never answers; the launch still starts', async () => {
  for (const got of ['2.1.335', '2.1.334-beta', '2.1.33', '1.5.6', null, new Error('synthetic')]) {
    const w = await world({ version: versions(got).version });
    assert.equal((await launchEmbedded(w.req, w.deps)).status, 'started', String(got));
    assert.notEqual(w.starts[0]!.answerProbe, true, String(got));
  }
});

test('D-A-15: without a version dependency nothing answers', async () => {
  const w = await world();
  assert.equal((await launchEmbedded(w.req, w.deps)).status, 'started');
  assert.notEqual(w.starts[0]!.answerProbe, true);
});

test('D-A-15: agy 1.5.6 answers; codex and gemini never do, and their bytes are never run for it', async () => {
  const agy = await world({ agent: 'agy', version: versions('1.5.6').version });
  assert.equal((await launchEmbedded(agy.req, agy.deps)).status, 'started');
  assert.equal(agy.starts[0]!.answerProbe, true);
  const agyClaude = await world({ agent: 'agy', version: versions('2.1.334').version });
  await launchEmbedded(agyClaude.req, agyClaude.deps);
  assert.notEqual(agyClaude.starts[0]!.answerProbe, true, 'claude\'s version on agy');
  for (const agent of ['codex', 'gemini']) for (const ver of ['2.1.334', '1.5.6']) {
    const v = versions(ver);
    const w = await world({ agent, version: v.version });
    assert.equal((await launchEmbedded(w.req, w.deps)).status, 'started', agent);
    assert.notEqual(w.starts[0]!.answerProbe, true, `${agent} ${ver}`);
    assert.equal(v.calls.length, 0, `${agent}: no version run`);
  }
});

test('D-A-15: an embedded resume (claude-resume grant) follows the same rule: the agent decides, not the grant key', async () => {
  const w = await world({ grantKey: 'claude-resume', version: versions('2.1.334').version });
  assert.equal((await launchEmbedded(w.req, w.deps)).status, 'started');
  assert.equal(w.starts[0]!.answerProbe, true);
});

test('D-A-15 review A-L3 (TOCTOU): bytes swapped while the version check ran: renewal required, nothing starts', async () => {
  const w = await world({ version: async (exe) => { writeFileSync(exe, '#!/bin/sh\necho swapped\n'); return '2.1.334'; } });
  assert.deepEqual(await launchEmbedded(w.req, w.deps), { status: 'blocked', blocked: 'renewal required', field: 'exe-hash' });
  assert.equal(w.starts.length, 0);
});

// XAIBO-PROD-706 code review L4: --version runs only on bytes the owner granted and the launch accepted; the grant disappearing while
// the version check ran blocks the launch.
test('code review L4: the version check never runs for an ungranted, changed, refused or profile-refused launch', async () => {
  const none = versions('2.1.334'), noGrant = await world({ grant: false, version: none.version });
  assert.deepEqual(await launchEmbedded(noGrant.req, noGrant.deps), { status: 'blocked', blocked: 'grant required' });
  const changed = versions('2.1.334'), c = await world({ version: changed.version });
  writeFileSync(c.exe, '#!/bin/sh\necho changed\n', { mode: 0o755 });
  assert.equal((await launchEmbedded(c.req, c.deps)).status, 'blocked');
  const refused = versions('2.1.334'), d = await world({ version: refused.version });
  assert.deepEqual(await launchEmbedded({ ...d.req, cwd: join(d.base, 'missing') }, d.deps), { status: 'refused', reason: 'cwd' });
  const profile = versions('2.1.334'), p = await world({ envKeys: ['CLAUDE_CONFIG_DIR'], version: profile.version });
  assert.deepEqual(await launchEmbedded({ ...p.req, profileRoot: null }, { ...p.deps, trusted: { PATH: '/usr/bin:/bin' } }), { status: 'refused', reason: 'profile' });
  assert.deepEqual([none.calls.length, changed.calls.length, refused.calls.length, profile.calls.length], [0, 0, 0, 0]);
  assert.deepEqual([noGrant.starts, c.starts, d.starts, p.starts], [[], [], [], []]);
});

test('code review L4: the grant removed while the version check ran: grant required, nothing starts', async () => {
  let dataDir = '';
  const w = await world({ version: async () => { rmSync(join(dataDir, 'launch', 'grants.json')); return '2.1.334'; } });
  dataDir = w.req.dataDir;
  assert.deepEqual(await launchEmbedded(w.req, w.deps), { status: 'blocked', blocked: 'grant required' });
  assert.equal(w.starts.length, 0);
});
