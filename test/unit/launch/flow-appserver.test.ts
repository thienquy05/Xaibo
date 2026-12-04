// XAIBO-PROD-709 (V1A-T05b; design .handoff/v1a-t05b-design.md, review H1, M1, L2, L4): the launch flow's Agent protocol destination
// for Codex. The preview is main's exact command <codex> app-server under grant key codex-appserver (GRANT_KEY/TEMPLATE from control.ts);
// Launch re-reads the launch info and the protocol offer, asks the native grant with app-server wording (Cancel default, cooldown on
// cancel), then starts the owned channel in process with the profile, its label, root and the login PATH (never a renderer value).
// No provisional row, Terminal, PTY or ACP registry. Owned refusals map to launch replies; agy's protocol path is unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../helpers/tmp.ts';
import { COOLDOWN_MS, launchFlow, type LaunchDialog } from '../../../src/main/launch/flow.ts';
import { revalidate } from '../../../src/main/launch/grants.ts';
import { SANDBOX } from '../../../src/main/grants.ts';
import { GRANT_KEY, TEMPLATE } from '../../../src/main/appserver/control.ts';
import { LAUNCH_REFUSALS, parseLaunchReply, type LaunchAgentInfo } from '../../../src/shared/ipc.ts';
import { REFUSAL_TEXT } from '../../../src/renderer/workspace/launch.ts';

const HANDLE = '00000000-0000-4000-8000-0000000b5001';
type Start = { profileId: string; profileLabel: string; cwd: string; envKeys: string[]; profileRoot: string | null; loginPath: string | null };
function world(o: { confirm?: boolean; start?: { ok: true; handle: string } | { ok: false; reason: string }; offered?: () => string | null } = {}) {
  const root = realpathSync(tempDir('xlflow-as-'));
  const bin = path.join(root, 'bin'); mkdirSync(bin);
  const exe = path.join(bin, 'codex'), agy = path.join(bin, 'agy');
  for (const f of [exe, agy]) { writeFileSync(f, '#!/bin/sh\necho synthetic\n'); chmodSync(f, 0o755); }
  const cwd = path.join(root, 'proj dir'); mkdirSync(cwd);
  const alt = path.join(root, 'alt-codex-home'); mkdirSync(alt);
  const dataDir = path.join(root, 'data'); mkdirSync(dataDir, { mode: 0o700 });
  const info: LaunchAgentInfo[] = [
    { agent: 'codex', name: 'Codex', version: '0.160.0', executable: exe, names: ['codex'], launch: { args: [], preallocatedId: false }, loginPath: '/opt/xaibo-fixture/bin:/usr/bin',
      profiles: [{ id: 'p1', label: 'Default', default: true, envKey: null }, { id: 'p2', label: '~/alt-codex-home', default: false, envKey: 'CODEX_HOME', root: alt }] },
    { agent: 'agy', name: 'Antigravity', version: '1.5.6', executable: agy, names: ['agy'], launch: { disabled: 'agy interactive launch not verified' }, loginPath: null,
      profiles: [{ id: 'g1', label: 'Default', default: true, envKey: null }] },
  ];
  const dialogs: LaunchDialog[] = [], starts: Start[] = [], acps: unknown[] = [], log: string[] = [];
  let mono = 0;
  const flow = launchFlow({
    dataDir, info: async () => info, uuid: () => '00000000-0000-4000-8000-0000000d0001', now: () => 5_000, mono: () => mono,
    confirm: async (d) => { dialogs.push(d); mono += 1_000; return o.confirm ?? true; },
    spawner: { open: async () => { log.push('terminal'); return true; } },
    register: async () => { log.push('register'); return true; }, remove: () => { log.push('remove'); },
    target: async () => null, openExternal: async () => {},
    embed: async () => { log.push('embed'); return { status: 'started', handle: 'h' }; },
    protocol: (agent, op) => (agent === 'codex' && op === 'start' ? (o.offered?.() ?? null) : agent === 'agy' ? null : 'No verified agent protocol support'),
    acp: { args: (agent) => (agent === 'agy' ? ['acp'] : null), start: async (q) => { acps.push(q); return { ok: true, handle: HANDLE }; } },
    appserver: { start: async (q: Start) => { starts.push(q); return o.start ?? { ok: true, handle: HANDLE }; } },
    worktreeBlocked: async () => false,
  });
  return { flow, exe, cwd, alt, dataDir, dialogs, starts, acps, log, tick: (ms: number) => { mono += ms; } };
}
const idOf = (p: { status: string; previewId?: string }) => (p.status === 'ok' ? p.previewId! : '');
const preview = (w: ReturnType<typeof world>, profileId = 'p1') => w.flow.preview({ agent: 'codex', profileId, cwd: w.cwd, destination: 'protocol' });

test('review L4: the flow and control.ts share one grant key and template', () => {
  assert.equal(GRANT_KEY, 'codex-appserver');
  assert.deepEqual([...TEMPLATE], ['app-server']);
});

test('preview: options offer the protocol for codex; the exact <codex> app-server command; not offered = disabled', async () => {
  const w = world();
  const opts = await w.flow.options();
  assert.equal(opts.status === 'ok' && opts.agents.find((a) => a.agent === 'codex')?.protocol, null);
  const p = await preview(w);
  assert.equal(p.status, 'ok');
  if (p.status !== 'ok') return;
  assert.equal(p.command, `'${w.exe}' 'app-server'`);
  assert.equal(p.cwd, w.cwd);
  const off = world({ offered: () => 'Codex app-server not verified for 0.161.0' });
  assert.deepEqual(await preview(off), { status: 'refused', code: 'disabled' });
  assert.deepEqual(w.log, []);
});

test('launch: the native grant with app-server wording, then one in-process start with the profile and login PATH; nothing else runs', async () => {
  const w = world();
  const r = await w.flow.launch(idOf(await preview(w)));
  assert.deepEqual(r, { status: 'started', key: HANDLE });
  assert.ok(parseLaunchReply(r), 'a launch reply the renderer parses');
  const d = w.dialogs[0]!;
  assert.deepEqual([w.dialogs.length, d.type, d.title, d.buttons, d.defaultId, d.cancelId], [1, 'warning', 'Grant launch', ['Cancel', 'Grant launch'], 0, 0]);
  assert.equal(d.message, `Allow Xaibo to start this agent for Owned controls?\n\n${SANDBOX}`);
  assert.match(d.detail, /Template: \["app-server"\]/);
  assert.match(d.detail, /Starts Codex app-server for Owned controls in Xaibo\. Xaibo holds the connection; it is not a sandbox\./);
  assert.doesNotMatch(d.detail, /Terminal|embedded terminal/);
  assert.equal((await revalidate(w.dataDir, GRANT_KEY, { exe: w.exe, template: [...TEMPLATE], envKeys: [] })).ok, true, 'granted under the key control.ts revalidates');
  assert.deepEqual(w.starts, [{ profileId: 'p1', profileLabel: 'Default', cwd: w.cwd, envKeys: [], profileRoot: null, loginPath: '/opt/xaibo-fixture/bin:/usr/bin' }]);
  assert.deepEqual([w.log, w.acps], [[], []], 'no provisional row, Terminal, PTY or ACP');
  w.tick(3_000);
  assert.equal((await w.flow.launch(idOf(await preview(w)))).status, 'started');
  assert.equal(w.dialogs.length, 1, 'granted once');
});

test('review H1: a CODEX_HOME profile starts with its variable, root and label', async () => {
  const w = world();
  assert.equal((await w.flow.launch(idOf(await preview(w, 'p2')))).status, 'started');
  assert.deepEqual(w.starts, [{ profileId: 'p2', profileLabel: '~/alt-codex-home', cwd: w.cwd, envKeys: ['CODEX_HOME'], profileRoot: w.alt, loginPath: '/opt/xaibo-fixture/bin:/usr/bin' }]);
});

test('a cancelled grant starts nothing and holds the cooldown; a protocol withdrawn after the preview is refused as changed', async () => {
  const no = world({ confirm: false });
  assert.deepEqual(await no.flow.launch(idOf(await preview(no))), { status: 'cancelled' });
  assert.deepEqual(no.starts, []);
  no.tick(3_000);
  assert.deepEqual(await no.flow.launch(idOf(await preview(no))), { status: 'refused', code: 'busy' }, 'COOLDOWN_MS after a cancel');
  assert.ok(COOLDOWN_MS > 3_000);
  let offer: string | null = null;
  const w = world({ offered: () => offer });
  const id = idOf(await preview(w));
  offer = 'Codex app-server not verified for 0.161.0';
  assert.deepEqual(await w.flow.launch(id), { status: 'refused', code: 'changed' });
  assert.deepEqual([w.starts, w.dialogs], [[], []]);
});

test('review L2: owned refusals map to launch replies with words', async () => {
  const want: [string, string][] = [['capacity', 'protocol-capacity'], ['version', 'changed'], ['token', 'expired'], ['handshake', 'appserver'], ['spawn-failed', 'appserver'],
    ['grant', 'grant'], ['closed', 'closed'], ['target', 'changed'], ['concurrent', 'concurrent'], // XAIBO-PROD-710 review L1
     ['worktree', 'worktree'], ['controlled', 'controlled'], ['something-new', 'unavailable']];
  for (const [reason, code] of want) {
    const w = world({ start: { ok: false, reason } });
    assert.deepEqual(await w.flow.launch(idOf(await preview(w))), { status: 'refused', code }, reason);
  }
  for (const c of ['appserver', 'protocol-capacity'] as const) assert.ok((LAUNCH_REFUSALS as readonly string[]).includes(c), c);
  assert.equal(REFUSAL_TEXT.appserver, 'Codex app-server did not start. Nothing is running.');
  assert.equal(REFUSAL_TEXT['protocol-capacity'], 'Agent protocol limit reached. End an owned channel first.');
});

test('agy keeps its own protocol path (acp.start), never the app-server start', async () => {
  const w = world();
  const p = await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination: 'protocol' });
  assert.equal((await w.flow.launch(idOf(p))).status, 'started');
  assert.deepEqual([w.acps.length, w.starts.length], [1, 0]);
});
