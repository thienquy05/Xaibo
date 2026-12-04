// XAIBO-PROD-710 (V1A-T06b; design .handoff/v1a-t06b-design.md scope 6; 707 review L4/C-L4, M2; D-A-16): Codex app-server Resume and Fork of
// a stored session through the launch flow's protocolPreview. The renderer sends only the session and the mode; main builds from =
// { op, session, thread } from the stored target it re-reads (never a renderer value), refuses a session not started over app-server, a
// resume while live/uncertain or controlled here (no override), and a target that changed between preview and launch. agy keeps load
// and resume on its ACP path; fork over the Agent protocol is Codex only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../helpers/tmp.ts';
import { launchFlow } from '../../../src/main/launch/flow.ts';
import { parseLaunchAsk, parseResumeOptionsReply, type LaunchAgentInfo, type ResumeTarget } from '../../../src/shared/ipc.ts';
import { REFUSAL_TEXT } from '../../../src/renderer/workspace/launch.ts';

const HANDLE = '00000000-0000-4000-8000-0000000b5001', TID = '00000000-0000-4000-8000-0000000a5e01';
type Start = { profileId: string; cwd: string; from?: { op: string; session: number; thread: string } };
function world(o: { target?: (t: ResumeTarget) => ResumeTarget; controlled?: boolean; offered?: (op: string) => string | null } = {}) {
  const root = realpathSync(tempDir('xlflow-asr-'));
  const bin = path.join(root, 'bin'); mkdirSync(bin);
  const exe = path.join(bin, 'codex'), agy = path.join(bin, 'agy');
  for (const f of [exe, agy]) { writeFileSync(f, '#!/bin/sh\necho synthetic\n'); chmodSync(f, 0o755); }
  const cwd = path.join(root, 'proj dir'); mkdirSync(cwd);
  const dataDir = path.join(root, 'data'); mkdirSync(dataDir, { mode: 0o700 });
  const info: LaunchAgentInfo[] = [
    { agent: 'codex', name: 'Codex', version: '0.160.0', executable: exe, names: ['codex'], launch: { args: [], preallocatedId: false }, loginPath: null,
      profiles: [{ id: 'p1', label: 'Default', default: true, envKey: null }] },
    { agent: 'agy', name: 'Antigravity', version: '1.5.6', executable: agy, names: ['agy'], launch: { disabled: 'agy interactive launch not verified' }, loginPath: null,
      profiles: [{ id: 'g1', label: 'Default', default: true, envKey: null }] },
  ];
  let target: ResumeTarget = { agent: 'codex', profileId: 'p1', nativeId: TID, cwd, resume: { disabled: 'App-server thread resume in the TUI not verified (S6)' },
    fork: { disabled: 'Fork not verified for this agent' }, vscode: 'n/a', liveness: 'not-live', appserver: true, acp: false };
  if (o.target) target = o.target(target);
  const starts: Start[] = [], acps: unknown[] = [];
  let mono = 0, controlled = o.controlled ?? false;
  const flow = launchFlow({
    dataDir, info: async () => info, uuid: () => '00000000-0000-4000-8000-0000000d0001', now: () => 5_000, mono: () => mono,
    confirm: async () => { mono += 1_000; return true; },
    spawner: { open: async () => true }, register: async () => true, remove: () => {}, openExternal: async () => {},
    target: async (s) => (s === 7 ? target : null),
    controlled: () => controlled,
    protocol: (agent, op) => (agent === 'codex' ? (op === 'load' ? 'Agent protocol load unsupported' : o.offered?.(op) ?? null) : agent === 'agy' ? (op === 'start' || op === 'load' || op === 'resume' ? null : 'Agent protocol fork unsupported') : 'No verified agent protocol support'),
    acp: { args: (agent) => (agent === 'agy' ? ['acp'] : null), start: async (q) => { acps.push(q); return { ok: true, handle: HANDLE }; } },
    appserver: { start: async (q: Start) => { starts.push(q); return { ok: true, handle: HANDLE }; } },
    worktreeBlocked: async () => false,
  });
  return { flow, exe, cwd, starts, acps, setTarget: (f: (t: ResumeTarget) => ResumeTarget) => { target = f(target); }, setControlled: (b: boolean) => { controlled = b; }, tick: (ms: number) => { mono += ms; } };
}
const idOf = (p: { status: string; previewId?: string }) => (p.status === 'ok' ? p.previewId! : '');

test('resumeOptions: Codex app-server sessions offer Resume and Fork with agent protocol; load is not offered', async () => {
  const w = world();
  const r = await w.flow.resumeOptions(7);
  assert.ok(r.status === 'ok' && r.protocol);
  if (r.status !== 'ok' || !r.protocol) return;
  assert.deepEqual([r.protocol.resume, r.protocol.fork], [null, null]);
  assert.equal(typeof r.protocol.load, 'string');
  assert.ok(parseResumeOptionsReply(r), 'the renderer parses the fork key');
  for (const [why, over, want] of [
    ['not an app-server session', (t: ResumeTarget) => ({ ...t, appserver: false }), [true, true]],
    ['live', (t: ResumeTarget) => ({ ...t, liveness: 'live' as const }), [true, false]],
    ['uncertain', (t: ResumeTarget) => ({ ...t, liveness: 'uncertain' as const }), [true, false]],
  ] as const) {
    const x = await world({ target: over }).flow.resumeOptions(7);
    assert.ok(x.status === 'ok' && x.protocol, why);
    if (x.status === 'ok' && x.protocol) assert.deepEqual([x.protocol.resume !== null, x.protocol.fork !== null], want, why);
  }
  const g = await world({ target: (t) => ({ ...t, agent: 'agy', profileId: 'g1', nativeId: 'sess-0001', appserver: false, acp: false }) }).flow.resumeOptions(7);
  assert.ok(g.status === 'ok' && g.protocol && g.protocol.load !== null && g.protocol.resume !== null && g.protocol.fork !== null, 'review M3: an agy session not started over the Agent protocol offers nothing');
  const c = await world({ controlled: true }).flow.resumeOptions(7);
  assert.ok(c.status === 'ok' && c.protocol?.resume !== null, 'controlled here: no second writer');
});

test('C-L4: resume and fork start the app-server with from built in main from the stored target only', async () => {
  for (const mode of ['resume', 'fork'] as const) {
    const w = world();
    const p = await w.flow.protocolPreview(7, mode);
    assert.equal(p.status, 'ok', mode);
    if (p.status !== 'ok') continue;
    assert.equal(p.command, `'${w.exe}' 'app-server'`);
    assert.equal(p.cwd, w.cwd);
    assert.deepEqual(await w.flow.launch(p.previewId), { status: 'started', key: HANDLE });
    assert.equal(w.starts.length, 1);
    assert.deepEqual([w.starts[0]!.profileId, w.starts[0]!.cwd, w.starts[0]!.from], ['p1', w.cwd, { op: mode, session: 7, thread: TID }], mode);
    assert.equal(w.acps.length, 0);
  }
  assert.deepEqual(parseLaunchAsk({ op: 'protocolPreview', session: 7, mode: 'fork' }), { op: 'protocolPreview', session: 7, mode: 'fork' });
  for (const bad of [{ op: 'protocolPreview', session: 7, mode: 'fork', thread: TID }, { op: 'protocolPreview', session: 7, mode: 'resume', from: { thread: TID } }, { op: 'protocolPreview', session: 7, mode: 'steal' }])
    assert.equal(parseLaunchAsk(bad), null, JSON.stringify(bad));
});

test('refusals: not app-server, live or uncertain resume, controlled resume, offer withdrawn, unknown session', async () => {
  assert.deepEqual(await world({ target: (t) => ({ ...t, appserver: false }) }).flow.protocolPreview(7, 'resume'), { status: 'refused', code: 'unavailable' });
  for (const l of ['live', 'uncertain'] as const) assert.deepEqual(await world({ target: (t) => ({ ...t, liveness: l }) }).flow.protocolPreview(7, 'resume'), { status: 'refused', code: 'concurrent' }, l);
  assert.equal((await world({ target: (t) => ({ ...t, liveness: 'live' }) }).flow.protocolPreview(7, 'fork')).status, 'ok', 'fork writes a new thread: any liveness');
  assert.deepEqual(await world({ controlled: true }).flow.protocolPreview(7, 'resume'), { status: 'refused', code: 'controlled' });
  assert.deepEqual(await world({ offered: () => 'Agent protocol limit reached. End an owned channel first.' }).flow.protocolPreview(7, 'fork'), { status: 'refused', code: 'disabled' });
  assert.deepEqual(await world().flow.protocolPreview(8, 'resume'), { status: 'refused', code: 'unavailable' });
  assert.deepEqual(await world().flow.protocolPreview(7, 'load'), { status: 'refused', code: 'disabled' }, 'review L2: Codex has no Agent protocol load');
});

test('the target is read again at launch: a changed thread, profile, folder, liveness or a new lock refuses and starts nothing', async () => {
  for (const [why, change, code] of [
    ['thread', (w: ReturnType<typeof world>) => w.setTarget((t) => ({ ...t, nativeId: '00000000-0000-4000-8000-0000000a5e09' })), 'changed'],
    ['profile', (w: ReturnType<typeof world>) => w.setTarget((t) => ({ ...t, profileId: 'p2' })), 'changed'],
    ['app-server mark', (w: ReturnType<typeof world>) => w.setTarget((t) => ({ ...t, appserver: false })), 'changed'],
    ['liveness', (w: ReturnType<typeof world>) => w.setTarget((t) => ({ ...t, liveness: 'uncertain' })), 'concurrent'],
    ['lock', (w: ReturnType<typeof world>) => w.setControlled(true), 'controlled'],
  ] as const) {
    const w = world();
    const id = idOf(await w.flow.protocolPreview(7, 'resume'));
    change(w);
    assert.deepEqual(await w.flow.launch(id), { status: 'refused', code }, why);
    assert.equal(w.starts.length, 0, why);
  }
});

test('agy: load and resume stay on the ACP path; fork over the Agent protocol is refused', async () => {
  const w = world({ target: (t) => ({ ...t, agent: 'agy', profileId: 'g1', nativeId: 'sess-0001', appserver: false, acp: true }) });
  assert.equal((await w.flow.launch(idOf(await w.flow.protocolPreview(7, 'resume')))).status, 'started');
  assert.deepEqual([w.acps.length, w.starts.length], [1, 0]);
  assert.deepEqual(await w.flow.protocolPreview(7, 'fork'), { status: 'refused', code: 'disabled' });
});

// ---- 710 code review L5, L8 ----

test('code review L5: the controlled reason is neutral (a protocol channel or an embedded terminal may hold the session)', async () => {
  const c = await world({ controlled: true }).flow.resumeOptions(7);
  assert.ok(c.status === 'ok' && c.protocol);
  if (c.status !== 'ok' || !c.protocol) return;
  for (const why of [c.resume, c.protocol.resume, REFUSAL_TEXT.controlled]) {
    assert.doesNotMatch(String(why), /embedded terminal/);
    assert.match(String(why), /^Controlled here: this session is already controlled in Xaibo/);
  }
});

test('code review L8: no folder, a live agy session; the reply parser refuses a key next to fork', async () => {
  const nf = await world({ target: (t) => ({ ...t, cwd: null }) }).flow.resumeOptions(7);
  assert.ok(nf.status === 'ok' && nf.protocol);
  if (nf.status === 'ok' && nf.protocol) assert.deepEqual([nf.protocol.resume, nf.protocol.fork], ['Original folder unknown; resume disabled', 'Original folder unknown; resume disabled']);
  const g = await world({ target: (t) => ({ ...t, agent: 'agy', profileId: 'g1', nativeId: 'sess-0001', appserver: false, acp: true, liveness: 'live' }) }).flow.resumeOptions(7);
  assert.ok(g.status === 'ok' && g.protocol);
  if (g.status === 'ok' && g.protocol) {
    const running = 'Session may be running; agent protocol resume needs it stopped';
    assert.deepEqual([g.protocol.load, g.protocol.resume], [running, running]);
    assert.equal(g.protocol.fork, 'Agent protocol fork unsupported');
  }
  const ok = { status: 'ok', resume: null, fork: null, vscode: null, liveness: 'not-live', protocol: { load: null, resume: null, fork: null } };
  assert.ok(parseResumeOptionsReply(ok));
  assert.equal(parseResumeOptionsReply({ ...ok, protocol: { ...ok.protocol, extra: null } }), null);
});

// ---- XAIBO-PROD-719 (cleanup B, DL-A12) ----

test('DL-A12: protocol is attached only when some Load/Resume/Fork reason is not "No verified agent protocol support"; Codex and agy keep it', async () => {
  const claude = await world({ target: (t) => ({ ...t, agent: 'claude', profileId: 'c1', nativeId: 'sess-c001', appserver: false, acp: false }) }).flow.resumeOptions(7);
  assert.equal(claude.status, 'ok');
  assert.equal(Object.hasOwn(claude, 'protocol'), false, 'three identical NO_VERIFIED reasons: no protocol line');
  assert.ok(parseResumeOptionsReply(claude), 'protocol is optional in the reply');
  const codex = await world().flow.resumeOptions(7);
  assert.ok(codex.status === 'ok' && codex.protocol, 'Codex: NO_LOAD and app-server reasons keep the line');
  const agy = await world({ target: (t) => ({ ...t, agent: 'agy', profileId: 'g1', nativeId: 'sess-0001', appserver: false, acp: true }) }).flow.resumeOptions(7);
  assert.ok(agy.status === 'ok' && agy.protocol, 'agy keeps its line');
});
