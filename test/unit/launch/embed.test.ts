// XAIBO-PROD-699 (V1A-T07; FR-24, EC-20, EC-76; design §6.15.3): the embedded launcher in main. The same grant revalidation and
// command build as the external launcher (P7-T02/T03), then the PTY host instead of Terminal: argv spawned directly (no shell),
// argv[0] the realpath the grant bound, an environment only ptyEnv built (never main's own), and a non-default profile's root
// from main's trusted environment. A blocked or refused launch starts nothing.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, grantLaunch } from '../../../src/main/launch/grants.ts';
import { launchEmbedded, type EmbedRequest } from '../../../src/main/launch/embed.ts';
import { isPtyEnv } from '../../../src/main/pty/env.ts';
import type { StartRequest, StartResult } from '../../../src/main/pty/host.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const ID = '00000000-0000-4000-8000-0000000b7c07';
async function world(o: { grant?: boolean; result?: StartResult; envKeys?: string[] } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xembed-')));
  dirs.push(base);
  const exe = join(base, 'claude');
  writeFileSync(exe, '#!/bin/sh\nexec cat\n', { mode: 0o755 });
  const req: EmbedRequest = { dataDir: join(base, 'data'), grantKey: 'claude', agent: 'claude', names: ['claude'], executable: exe, args: ['--session-id', '{id}'], envKeys: o.envKeys ?? [], nativeId: ID, cwd: base };
  if (o.grant !== false) await grantLaunch(req.dataDir, 'claude', { exe, template: req.args, envKeys: req.envKeys }, 'bundled', await fingerprint(exe), 1);
  const starts: StartRequest[] = [];
  const trusted = { PATH: '/usr/bin:/bin', HOME: base, ANTHROPIC_API_KEY: 'canary-not-passed', CLAUDE_CONFIG_DIR: join(base, 'alt'), NODE_OPTIONS: '--canary' };
  const deps = { trusted, start: (q: StartRequest): StartResult => { starts.push(q); return o.result ?? { ok: true, handle: 'h-1' }; } };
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
