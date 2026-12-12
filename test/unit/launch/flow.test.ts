// XAIBO-PROD-623 (P7-T04 slice D; design §6.7, EC-76, EC-84, EC-85): main's launch flow. Options come from the service's launch
// info (only the default profile launches: Terminal cannot be handed a profile directory); a preview builds the exact command
// in main (P7-T02) with a pre-allocated id where the template has one; Launch takes the preview once, re-reads the launch info,
// asks for a launch grant or its renewal in a native warning dialog (Cancel default; a click within 750 ms counts as Cancel),
// opens Terminal through the spawner (P7-T03 revalidation inside) and registers the provisional row, started or failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../helpers/tmp.ts';
import { launchFlow, type LaunchDialog } from '../../../src/main/launch/flow.ts';
import { parseLaunchAsk, parseLaunchReply, type LaunchAgentInfo, type ProvisionalRow, type ResumeTarget } from '../../../src/shared/ipc.ts';
const SID = '00000000-0000-4000-8000-0000000d0abc';

const UUID = '00000000-0000-4000-8000-0000000d0001';
type AcpAsk = { agent: string; profileId: string; cwd: string; op: 'start' | 'load' | 'resume'; session?: number; exe: string };
function world(over: Partial<{ open: boolean; confirm: boolean; clickMs: number; ack: boolean; ackFailed: boolean; onConfirm: () => void; onAck: () => void;
  embed: Awaited<ReturnType<NonNullable<Parameters<typeof launchFlow>[0]['embed']>>>; controlled: number;
  /** XAIBO-PROD-708 (D-A-15 Part B): the registry's protocol reason, its start result and the worktree check */
  protocol: (agent: string, op: 'start' | 'load' | 'resume') => string | null; acp: { ok: true; handle: string } | { ok: false; reason: string }; worktree: boolean;
  /** XAIBO-PROD-791 (V1D-T04b): the Linux spawner's terminal check; absent: a spawner without one (macOS) */ available: boolean }> = {}) {
  const embeds: Parameters<NonNullable<Parameters<typeof launchFlow>[0]['embed']>>[0][] = [];
  const acps: AcpAsk[] = [];
  let controlledNow = over.controlled, worktree = over.worktree ?? false;
  const opened2: string[] = [];
  const root = realpathSync(tempDir('xlflow-'));
  const bin = path.join(root, 'bin'); mkdirSync(bin);
  const exe = path.join(bin, 'claude');
  writeFileSync(exe, '#!/bin/sh\necho synthetic\n'); chmodSync(exe, 0o755);
  const agyExe = path.join(bin, 'agy'); // D-A-15 Part B: the catalog's name for agy (buildCommand checks the basename)
  writeFileSync(agyExe, '#!/bin/sh\necho synthetic\n'); chmodSync(agyExe, 0o755);
  const cwd = path.join(root, 'proj dir'); mkdirSync(cwd);
  const dataDir = path.join(root, 'data'); mkdirSync(dataDir, { mode: 0o700 });
  let info: LaunchAgentInfo[] = [
    { agent: 'claude', name: 'Claude Code', version: '2.1.332', executable: exe, names: ['claude'], launch: { args: ['--session-id', '{id}'], preallocatedId: true },
      profiles: [{ id: 'p1', label: 'Default profile', default: true, envKey: null }, { id: 'p2', label: '~/alt', default: false, envKey: null },
        { id: 'p3', label: '~/env-root', default: false, envKey: 'CLAUDE_CONFIG_DIR' }] },
    { agent: 'codex', name: 'Codex', version: null, executable: null, names: ['codex'], launch: { args: [], preallocatedId: false }, profiles: [] },
    { agent: 'agy', name: 'Antigravity', version: '1.0.0', executable: agyExe, names: ['agy'], launch: { disabled: 'agy interactive launch not verified' }, profiles: [] },
  ];
  const dialogs: LaunchDialog[] = [], opened: string[] = [], rows: ProvisionalRow[] = [], log: string[] = [];
  const reg = new Map<string, ProvisionalRow>(); // the service's rows: a starting resume row locks its session (G7-1, OQ-P7-3)
  let mono = 0, ids = 0;
  let broken = false; // a target read that throws (service channel error)
  let target: ResumeTarget | null = { agent: 'claude', profileId: 'p1', nativeId: SID, cwd, resume: { args: ['--resume', '{id}'] }, fork: { args: ['--resume', '{id}', '--fork-session'] }, vscode: null, liveness: 'uncertain', appserver: false, acp: false };
  const flow = launchFlow({
    dataDir, info: async () => info, uuid: () => (ids++ === 0 ? UUID : `00000000-0000-4000-8000-${(0xd0001 + ids).toString(16).padStart(12, '0')}`), now: () => 5_000, mono: () => mono,
    confirm: async (d) => { dialogs.push(d); mono += over.clickMs ?? 1_000; over.onConfirm?.(); return over.confirm ?? true; },
    spawner: { open: async (f) => { opened.push(f); log.push('open'); return over.open ?? true; }, ...(over.available !== undefined ? { available: () => over.available! } : {}) },
    register: async (r) => { rows.push(r); log.push(`register ${r.state}`); if (over.ack === false || (r.state === 'failed' && over.ackFailed === false)) return false; reg.set(r.key, r); if (r.state === 'starting') over.onAck?.(); return true; },
    remove: (key) => { log.push('remove'); reg.delete(key); },
    target: async (session) => { if (broken) throw new Error('channel closed'); return session !== 7 || !target ? null
      : [...reg.values()].some((r) => r.state === 'starting' && r.agent === target!.agent && r.nativeId === target!.nativeId) ? { ...target, resume: { disabled: 'A resume from Xaibo is still starting' } } : target; },
    openExternal: async (url) => { opened2.push(url); },
    embed: async (r) => { embeds.push(r); log.push('embed'); return over.embed ?? { status: 'started', handle: 'h-1' }; },
    controlled: (session) => session === controlledNow,
    ...(over.protocol ? { protocol: over.protocol } : {}),
    acp: { args: (agent: string) => (agent === 'agy' ? ['acp'] : null), start: async (q: AcpAsk) => { acps.push(q); log.push('acp'); return over.acp ?? { ok: true, handle: 'acp-h-1' }; } },
    worktreeBlocked: async () => worktree,
  });
  return { embeds, acps, agyExe, setWorktree: (b: boolean) => { worktree = b; }, setControlled: (n: number | undefined) => { controlledNow = n; }, flow, exe, cwd, dataDir, dialogs, opened, rows, opened2, log, reg, breakTarget: () => { broken = true; }, setTarget: (f: (t: ResumeTarget) => ResumeTarget) => { target = f(target!); }, tick: (ms: number) => { mono += ms; }, setInfo: (f: (i: LaunchAgentInfo[]) => LaunchAgentInfo[]) => { info = f(info); } };
}

test('options: enabled agents, disabled with reasons, only the default profile launches', async () => {
  const w = world();
  assert.deepEqual(await w.flow.options(), { status: 'ok', agents: [
    { agent: 'claude', name: 'Claude Code', version: '2.1.332', disabled: null, preallocatedId: true,
      profiles: [{ id: 'p1', label: 'Default profile', disabled: null }, { id: 'p2', label: '~/alt', disabled: 'Launch from this profile is not supported yet' },
        { id: 'p3', label: '~/env-root', disabled: null }] },
    { agent: 'codex', name: 'Codex', version: null, disabled: 'Not detected', preallocatedId: false, profiles: [] },
    { agent: 'agy', name: 'Antigravity', version: '1.0.0', disabled: 'agy interactive launch not verified', preallocatedId: false, profiles: [] },
  ] });
});

test('preview: the exact quoted command and cwd from main; refusals before any write', async () => {
  const w = world();
  const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd });
  assert.equal(p.status, 'ok');
  if (p.status !== 'ok') return;
  assert.equal(p.command, `'${w.exe}' '--session-id' '${UUID}'`);
  assert.equal(p.cwd, w.cwd);
  assert.deepEqual(p.env, ['PATH', 'HOME', 'LANG', 'TERM', 'USER', 'SHELL', 'TMPDIR']);
  assert.deepEqual(await w.flow.preview({ agent: 'claude', profileId: 'p2', cwd: w.cwd }), { status: 'refused', code: 'profile' });
  const env = await w.flow.preview({ agent: 'claude', profileId: 'p3', cwd: w.cwd });
  assert.deepEqual(env.status === 'ok' && env.env.at(-1), 'CLAUDE_CONFIG_DIR', '624: an env-chosen profile passes its variable name through');
  assert.deepEqual(await w.flow.preview({ agent: 'agy', profileId: 'p1', cwd: w.cwd }), { status: 'refused', code: 'disabled' });
  assert.deepEqual(await w.flow.preview({ agent: 'codex', profileId: 'p1', cwd: w.cwd }), { status: 'refused', code: 'not-detected' });
  assert.deepEqual(await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: path.join(w.cwd, 'missing') }), { status: 'refused', code: 'cwd' });
  assert.deepEqual(await w.flow.preview({ agent: 'nope', profileId: 'p1', cwd: w.cwd }), { status: 'refused', code: 'invalid' });
  assert.deepEqual(w.opened, []);
});

test('launch: grant dialog first (cancel = nothing), then Terminal and a starting row; a preview is used once', async () => {
  const no = world({ confirm: false });
  const p0 = await no.flow.preview({ agent: 'claude', profileId: 'p1', cwd: no.cwd });
  assert.deepEqual(await no.flow.launch(p0.status === 'ok' ? p0.previewId : ''), { status: 'cancelled' });
  assert.deepEqual([no.opened, no.rows], [[], []]);
  const d = no.dialogs[0]!;
  assert.deepEqual([d.type, d.buttons, d.defaultId, d.cancelId, d.title], ['warning', ['Cancel', 'Grant launch'], 0, 0, 'Grant launch']);
  assert.match(d.detail, /Executable: ".*claude"/);
  assert.match(d.detail, /SHA-256: [0-9a-f]{12}…/);
  assert.match(d.detail, /Template: \["--session-id","\{id\}"\]/);
  assert.match(d.detail, /This grant is not a sandbox\.$/);
  assert.match(d.detail, /In: ".*proj dir"/, '623 review: the dialog names the working directory');

  const w = world();
  const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd });
  const id = p.status === 'ok' ? p.previewId : '';
  const r = await w.flow.launch(id);
  assert.equal(r.status, 'started');
  assert.equal(w.opened.length, 1);
  assert.deepEqual(w.rows, [{ key: r.status === 'started' ? r.key : '', agent: 'claude', profileId: 'p1', cwd: w.cwd, nativeId: UUID, startedAt: 5_000, state: 'starting', reason: null }]);
  w.tick(2_000);
  assert.deepEqual(await w.flow.launch(id), { status: 'refused', code: 'expired' }, 'single use');
  const p2 = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd });
  assert.equal((await w.flow.launch(p2.status === 'ok' ? p2.previewId : '')).status, 'started');
  assert.equal(w.dialogs.length, 1, 'granted once: no second dialog');
});

test('renewal names what changed; a too-quick click cancels; a changed launch info or a failed open', async () => {
  const w = world();
  const go = async () => { const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd }); return w.flow.launch(p.status === 'ok' ? p.previewId : ''); };
  await go();
  w.tick(2_000);
  writeFileSync(w.exe, '#!/bin/sh\necho changed\n');
  assert.equal((await go()).status, 'started');
  assert.equal(w.dialogs[1]!.title, 'Renew launch grant');
  assert.match(w.dialogs[1]!.detail, /Changed: the executable's contents/);

  const quick = world({ clickMs: 100 });
  const p = await quick.flow.preview({ agent: 'claude', profileId: 'p1', cwd: quick.cwd });
  assert.deepEqual(await quick.flow.launch(p.status === 'ok' ? p.previewId : ''), { status: 'cancelled' });

  const ch = world();
  const pc = await ch.flow.preview({ agent: 'claude', profileId: 'p1', cwd: ch.cwd });
  ch.setInfo((i) => i.map((a) => (a.agent === 'claude' ? { ...a, launch: { args: ['--other'], preallocatedId: false } } : a)));
  assert.deepEqual(await ch.flow.launch(pc.status === 'ok' ? pc.previewId : ''), { status: 'refused', code: 'changed' });

  const f = world({ open: false });
  const pf = await f.flow.preview({ agent: 'claude', profileId: 'p1', cwd: f.cwd });
  const rf = await f.flow.launch(pf.status === 'ok' ? pf.previewId : '');
  assert.equal(rf.status, 'failed');
  assert.deepEqual(f.rows.map((x) => [x.state, x.reason]), [['starting', null], ['failed', 'open']], 'G7-3: registered before the open, then marked failed');
  assert.equal(new Set(f.rows.map((x) => x.key)).size, 1, 'the same row');
});

test('launch asks and replies parse with exact keys', () => {
  assert.deepEqual(parseLaunchAsk({ op: 'options' }), { op: 'options' });
  assert.deepEqual(parseLaunchAsk({ op: 'preview', agent: 'claude', profileId: 'p1', cwd: '/x', destination: 'external' }), { op: 'preview', agent: 'claude', profileId: 'p1', cwd: '/x', destination: 'external' });
  assert.deepEqual(parseLaunchAsk({ op: 'launch', previewId: UUID }), { op: 'launch', previewId: UUID });
  for (const bad of [{ op: 'launch', previewId: 'x' }, { op: 'preview', agent: 'claude', profileId: 'p1', cwd: 'rel' }, { op: 'options', extra: 1 }, { op: 'run' }])
    assert.equal(parseLaunchAsk(bad), null, JSON.stringify(bad));
  assert.deepEqual(parseLaunchReply({ status: 'started', key: UUID }), { status: 'started', key: UUID });
  assert.equal(parseLaunchReply({ status: 'started', key: UUID, argv: [] }), null);
});

test('623 reviews: one launch at a time, 2 s apart, 5 s after a cancel; expiry by time; no launch info', async () => {
  const w = world();
  const pv = async () => { const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd }); return p.status === 'ok' ? p.previewId : ''; };
  const a = await pv(), b = await pv();
  const r1 = await w.flow.launch(a);
  assert.equal(r1.status, 'started');
  assert.deepEqual(await w.flow.launch(b), { status: 'refused', code: 'busy' }, 'within 2 s of the last launch');
  w.tick(2_000);
  assert.equal((await w.flow.launch(b)).status, 'started', 'the busy refusal kept the preview');

  const c = world({ confirm: false });
  const pc = async () => { const p = await c.flow.preview({ agent: 'claude', profileId: 'p1', cwd: c.cwd }); return p.status === 'ok' ? p.previewId : ''; };
  assert.deepEqual(await c.flow.launch(await pc()), { status: 'cancelled' });
  assert.deepEqual(await c.flow.launch(await pc()), { status: 'refused', code: 'busy' }, 'cooldown after a cancel');
  c.tick(5_000);
  assert.deepEqual(await c.flow.launch(await pc()), { status: 'cancelled' });

  const e = world();
  const pe = await e.flow.preview({ agent: 'claude', profileId: 'p1', cwd: e.cwd });
  e.tick(10 * 60_000 + 1);
  assert.deepEqual(await e.flow.launch(pe.status === 'ok' ? pe.previewId : ''), { status: 'refused', code: 'expired' });

  const n = world();
  n.setInfo(() => null as unknown as LaunchAgentInfo[]);
  assert.deepEqual(await n.flow.options(), { status: 'refused', code: 'unavailable' });
});

test('624 security review: only a profile directory variable is passed through, never NODE_OPTIONS or DYLD_*', async () => {
  const w = world();
  for (const bad of ['NODE_OPTIONS', 'DYLD_INSERT_LIBRARIES', 'BASH_ENV']) {
    w.setInfo((i) => i.map((a) => (a.agent === 'claude' ? { ...a, profiles: [{ id: 'p9', label: '~/x', default: false, envKey: bad }] } : a)));
    assert.deepEqual(await w.flow.preview({ agent: 'claude', profileId: 'p9', cwd: w.cwd }), { status: 'refused', code: 'profile' }, bad);
    const o = await w.flow.options();
    assert.equal(o.status === 'ok' && o.agents[0]!.profiles[0]!.disabled, 'Launch from this profile is not supported yet');
  }
});

test('626: resume and fork options, previews and launches through their own grants', async () => {
  const w = world();
  assert.deepEqual(await w.flow.resumeOptions(7), { status: 'ok', resume: null, fork: null, vscode: null, liveness: 'uncertain' });
  assert.deepEqual(await w.flow.resumeOptions(8), { status: 'refused', code: 'unavailable' });
  const r = await w.flow.resumePreview(7, 'resume', true);
  assert.equal(r.status === 'ok' && r.command, `'${w.exe}' '--resume' '${SID}'`);
  assert.equal((await w.flow.launch(r.status === 'ok' ? r.previewId : '')).status, 'started');
  assert.deepEqual(w.rows.at(-1)!.nativeId, SID, 'a resume binds by the session id');
  assert.equal(w.dialogs.at(-1)!.title, 'Grant launch');
  assert.match(w.dialogs.at(-1)!.detail, /Template: \["--resume","\{id\}"\]/);
  w.tick(2_000);
  const f = await w.flow.resumePreview(7, 'fork');
  assert.equal(f.status === 'ok' && f.command, `'${w.exe}' '--resume' '${SID}' '--fork-session'`);
  assert.equal((await w.flow.launch(f.status === 'ok' ? f.previewId : '')).status, 'started');
  assert.equal(w.rows.at(-1)!.nativeId, null, 'a fork binds by its first start');
  assert.equal(w.dialogs.length, 2, 'resume and fork each have their own grant');
  w.tick(2_000);
  w.reg.clear(); // the earlier rows bound (G7-1: a pending resume locks its session)
  const again = await w.flow.resumePreview(7, 'resume', true);
  assert.equal((await w.flow.launch(again.status === 'ok' ? again.previewId : '')).status, 'started', 'the grant is kept: no dialog');
  assert.equal(w.dialogs.length, 2);
  w.reg.clear();
  w.setTarget((t) => ({ ...t, fork: { disabled: 'Fork not verified for this agent' }, vscode: 'VS Code history visibility: unverified for 2.1.332' }));
  assert.deepEqual(await w.flow.resumeOptions(7), { status: 'ok', resume: null, fork: 'Fork not verified for this agent', vscode: 'VS Code history visibility: unverified for 2.1.332', liveness: 'uncertain' });
  assert.deepEqual(await w.flow.resumePreview(7, 'fork'), { status: 'refused', code: 'disabled' });
});

test('626 reviews: resume needs the warning confirmed while not proven idle; bundled launch template only; never headless; VS Code spaced', async () => {
  const w = world();
  assert.deepEqual(await w.flow.resumePreview(7, 'resume'), { status: 'refused', code: 'concurrent' }, 'uncertain: the concurrency warning first');
  assert.equal((await w.flow.resumePreview(7, 'fork')).status, 'ok', 'a fork writes a new session: no warning needed');
  w.setTarget((t) => ({ ...t, liveness: 'not-live' }));
  assert.equal((await w.flow.resumePreview(7, 'resume')).status, 'ok');
  w.setTarget((t) => ({ ...t, resume: { args: ['-p', '--resume', '{id}'] } }));
  assert.deepEqual(await w.flow.resumePreview(7, 'resume'), { status: 'refused', code: 'disabled' }, 'main repeats the never-headless check');
  w.setTarget((t) => ({ ...t, resume: { args: ['--resume', '{id}'] } }));
  w.setInfo((i) => i.map((a) => (a.agent === 'claude' ? { ...a, launch: { disabled: 'not verified' } } : a)));
  assert.deepEqual(await w.flow.resumePreview(7, 'resume', true), { status: 'refused', code: 'disabled' }, 'only an agent with a bundled, enabled launch template');
  const o = await w.flow.resumeOptions(7);
  assert.deepEqual(o.status === 'ok' && [o.resume, o.fork], ['not verified', 'not verified']);
  const v = world();
  assert.deepEqual(await v.flow.openVsCode(7), { status: 'opened' });
  assert.deepEqual(await v.flow.openVsCode(7), { status: 'refused', code: 'busy' }, 'spaced like launches');
  assert.deepEqual(parseLaunchAsk({ op: 'resumePreview', session: 7, mode: 'resume', confirmed: true, destination: 'external' }), { op: 'resumePreview', session: 7, mode: 'resume', confirmed: true, destination: 'external' });
});

test('626: Open in VS Code only when the target allows it, only the allowlisted URL', async () => {
  const w = world();
  assert.deepEqual(await w.flow.openVsCode(7), { status: 'opened' });
  assert.deepEqual(w.opened2, [`vscode://anthropic.claude-code/open?session=${SID}`]);
  w.tick(2_000);
  w.setTarget((t) => ({ ...t, vscode: 'VS Code history visibility: unverified for 2.1.332' }));
  assert.deepEqual(await w.flow.openVsCode(7), { status: 'refused', code: 'disabled' });
  assert.deepEqual(await w.flow.openVsCode(8), { status: 'refused', code: 'unavailable' });
  assert.deepEqual(parseLaunchAsk({ op: 'resumeOptions', session: 7 }), { op: 'resumeOptions', session: 7 });
  assert.deepEqual(parseLaunchAsk({ op: 'resumePreview', session: 7, mode: 'fork', confirmed: false, destination: 'embedded' }), { op: 'resumePreview', session: 7, mode: 'fork', confirmed: false, destination: 'embedded' });
  assert.deepEqual(parseLaunchAsk({ op: 'vscode', session: 7 }), { op: 'vscode', session: 7 });
  assert.equal(parseLaunchAsk({ op: 'resumePreview', session: 7, mode: 'print', confirmed: false }), null);
});

test('G7-1 (OQ-P7-3): a second resume of a session is refused while its first Starting… row is pending; a removed row releases it', async () => {
  const w = world();
  const p1 = await w.flow.resumePreview(7, 'resume', true), p2 = await w.flow.resumePreview(7, 'resume', true);
  const r1 = await w.flow.launch(p1.status === 'ok' ? p1.previewId : '');
  assert.equal(r1.status, 'started');
  w.tick(2_000);
  assert.deepEqual(await w.flow.resumePreview(7, 'resume', true), { status: 'refused', code: 'disabled' }, 'after the 2 s gap, still pending');
  const o = await w.flow.resumeOptions(7);
  assert.equal(o.status === 'ok' && o.resume, 'A resume from Xaibo is still starting');
  assert.deepEqual(await w.flow.launch(p2.status === 'ok' ? p2.previewId : ''), { status: 'refused', code: 'changed' }, 'a preview taken before is refused at execution');
  assert.equal(w.opened.length, 1);
  assert.equal((await w.flow.resumePreview(7, 'fork')).status, 'ok', 'a fork writes a new session: not locked');
  w.reg.delete(r1.status === 'started' ? r1.key : '');
  assert.equal((await w.flow.resumePreview(7, 'resume', true)).status, 'ok', 'Remove provisional row (or binding) releases it');
});

test('G7-2: a liveness change after the preview, or during the grant dialog, needs the warning again: refused concurrent, nothing opened', async () => {
  const w = world();
  w.setTarget((t) => ({ ...t, liveness: 'not-live' }));
  const p = await w.flow.resumePreview(7, 'resume');
  assert.equal(p.status, 'ok');
  w.setTarget((t) => ({ ...t, liveness: 'live' }));
  assert.deepEqual(await w.flow.launch(p.status === 'ok' ? p.previewId : ''), { status: 'refused', code: 'concurrent' });
  assert.deepEqual([w.opened, w.rows], [[], []]);

  let flip = () => {};
  const d = world({ onConfirm: () => flip() });
  d.setTarget((t) => ({ ...t, liveness: 'not-live' }));
  flip = () => d.setTarget((t) => ({ ...t, liveness: 'uncertain' }));
  const pd = await d.flow.resumePreview(7, 'resume');
  assert.deepEqual(await d.flow.launch(pd.status === 'ok' ? pd.previewId : ''), { status: 'refused', code: 'concurrent' }, 'rechecked after the grant dialog');
  assert.deepEqual([d.dialogs.length, d.opened, d.rows], [1, [], []]);

  const c = world();
  const pc = await c.flow.resumePreview(7, 'resume', true);
  assert.equal((await c.flow.launch(pc.status === 'ok' ? pc.previewId : '')).status, 'started', 'a confirmed warning stays confirmed while liveness holds');
  const e = world();
  const pe = await e.flow.resumePreview(7, 'resume', true); // confirmed while uncertain
  e.setTarget((t) => ({ ...t, liveness: 'live' }));
  assert.deepEqual(await e.flow.launch(pe.status === 'ok' ? pe.previewId : ''), { status: 'refused', code: 'concurrent' }, 'review M2: uncertain -> live needs the warning again');
  assert.deepEqual(e.opened, []);
});

test('G7-3 (EC-85): the provisional row is registered, acknowledged, before Terminal opens; no acknowledgement opens nothing', async () => {
  const w = world();
  const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd });
  assert.equal((await w.flow.launch(p.status === 'ok' ? p.previewId : '')).status, 'started');
  assert.deepEqual(w.log, ['register starting', 'open']);
  const n = world({ ack: false });
  const pn = await n.flow.preview({ agent: 'claude', profileId: 'p1', cwd: n.cwd });
  assert.deepEqual(await n.flow.launch(pn.status === 'ok' ? pn.previewId : ''), { status: 'refused', code: 'unavailable' });
  assert.deepEqual(n.opened, []);
  assert.deepEqual(n.log, ['register starting', 'remove'], 'reviews M1: a late registration leaves no orphan Starting… row (no lock)');
  const f = world({ open: false, ackFailed: false });
  const pf = await f.flow.preview({ agent: 'claude', profileId: 'p1', cwd: f.cwd });
  assert.equal((await f.flow.launch(pf.status === 'ok' ? pf.previewId : '')).status, 'failed');
  assert.deepEqual(f.log, ['register starting', 'open', 'register failed', 'remove'], 'an unacknowledged failed update removes the row');
});

test('G7R-1: the session turning live while the row awaits its acknowledgement refuses concurrent, removes the row, opens nothing', async () => {
  let flip = () => {};
  const w = world({ onAck: () => flip() });
  w.setTarget((t) => ({ ...t, liveness: 'not-live' }));
  flip = () => w.setTarget((t) => ({ ...t, liveness: 'live' }));
  const p = await w.flow.resumePreview(7, 'resume');
  assert.deepEqual(await w.flow.launch(p.status === 'ok' ? p.previewId : ''), { status: 'refused', code: 'concurrent' });
  assert.deepEqual([w.log, w.opened], [['register starting', 'remove'], []]);
  let brk = () => {};
  const t = world({ onAck: () => brk() });
  brk = () => t.breakTarget();
  const pt = await t.flow.resumePreview(7, 'resume', true);
  assert.deepEqual(await t.flow.launch(pt.status === 'ok' ? pt.previewId : ''), { status: 'refused', code: 'changed' }, 'review MEDIUM: a failing check refuses and removes the row');
  assert.deepEqual([t.log, t.opened], [['register starting', 'remove'], []]);
  const ok = world({ onAck: () => {} }); // its own reservation (resume disabled while it is pending) does not refuse it
  const po = await ok.flow.resumePreview(7, 'resume', true);
  assert.equal((await ok.flow.launch(po.status === 'ok' ? po.previewId : '')).status, 'started');
});

// XAIBO-PROD-699 (V1A-T07; design §6.15.3, OQ-V1A-4, EC-20): Embedded terminal beside External terminal (external stays the
// default: an ask without a destination is invalid, the renderer always names one). Same preview, validators, grant and
// provisional row; the PTY sink replaces Terminal; a Controlled here session is locked against a second resume.
test('V1A-T07: an embedded launch reuses the preview, grant and row, then starts the PTY instead of Terminal', async () => {
  const w = world();
  const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd, destination: 'embedded' });
  assert.equal(p.status, 'ok');
  const r = await w.flow.launch(p.status === 'ok' ? p.previewId : '');
  assert.equal(r.status, 'started');
  assert.deepEqual(w.opened, [], 'Terminal never opens');
  assert.equal(w.embeds.length, 1);
  const e = w.embeds[0]!;
  assert.deepEqual([e.agent, e.grantKey, e.executable, e.args, e.nativeId, e.cwd, e.envKeys], ['claude', 'claude', w.exe, ['--session-id', '{id}'], UUID, w.cwd, []]);
  assert.equal(r.status === 'started' && e.key, r.status === 'started' && r.key, 'the terminal knows its provisional row');
  assert.match(w.dialogs[0]!.message, /embedded terminal/);
  assert.match(w.dialogs[0]!.detail, /Starts the interactive CLI in an embedded terminal in Xaibo/);
  assert.deepEqual(w.log, ['register starting', 'embed']);
});

test('V1A-T07: embedded refusals remove the row; a failed spawn marks it failed; external stays the default route', async () => {
  for (const [res, want] of [[{ status: 'refused', reason: 'capacity' }, { status: 'refused', code: 'capacity' }], [{ status: 'blocked', blocked: 'grant required' }, { status: 'refused', code: 'grant' }]] as const) {
    const w = world({ embed: res });
    const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd, destination: 'embedded' });
    assert.deepEqual(await w.flow.launch(p.status === 'ok' ? p.previewId : ''), want);
    assert.deepEqual(w.log.at(-1), 'remove');
  }
  const f = world({ embed: { status: 'failed' } });
  const pf = await f.flow.preview({ agent: 'claude', profileId: 'p1', cwd: f.cwd, destination: 'embedded' });
  const rf = await f.flow.launch(pf.status === 'ok' ? pf.previewId : '');
  assert.deepEqual([rf.status, f.rows.map((x) => x.state)], ['failed', ['starting', 'failed']]);
  const x = world();
  const px = await x.flow.preview({ agent: 'claude', profileId: 'p1', cwd: x.cwd, destination: 'external' });
  assert.equal((await x.flow.launch(px.status === 'ok' ? px.previewId : '')).status, 'started');
  assert.deepEqual([x.opened.length, x.embeds.length], [1, 0]);
  assert.equal(parseLaunchAsk({ op: 'preview', agent: 'claude', profileId: 'p1', cwd: '/tmp' }), null, 'a destination is required');
  assert.deepEqual(parseLaunchAsk({ op: 'preview', agent: 'claude', profileId: 'p1', cwd: '/tmp', destination: 'embedded' }), { op: 'preview', agent: 'claude', profileId: 'p1', cwd: '/tmp', destination: 'embedded' });
  assert.deepEqual(parseLaunchAsk({ op: 'resumePreview', session: 7, mode: 'resume', confirmed: false, destination: 'embedded' }), { op: 'resumePreview', session: 7, mode: 'resume', confirmed: false, destination: 'embedded' });
  assert.deepEqual(parseLaunchReply({ status: 'refused', code: 'controlled' }), { status: 'refused', code: 'controlled' });
});

test('V1A-T07 EC-20: a session Controlled here cannot be resumed again, warning or not; checked again at launch; Fork is not locked', async () => {
  const w = world({ controlled: 7 });
  assert.deepEqual(await w.flow.resumePreview(7, 'resume', true, 'embedded'), { status: 'refused', code: 'controlled' });
  assert.deepEqual(await w.flow.resumePreview(7, 'resume', true, 'external'), { status: 'refused', code: 'controlled' });
  assert.equal((await w.flow.resumePreview(7, 'fork', false, 'external')).status, 'ok', 'Fork writes a new session (external only, review M2)');
  const l = world();
  const p = await l.flow.resumePreview(7, 'resume', true, 'embedded');
  assert.equal(p.status, 'ok');
  l.setControlled(7); // an embedded resume bound meanwhile
  assert.deepEqual(await l.flow.launch(p.status === 'ok' ? p.previewId : ''), { status: 'refused', code: 'controlled' });
  assert.deepEqual([w.embeds, l.embeds], [[], []]);
});

// T07 review M2/M4/H1: control only through a session-id binding (Embedded needs a pre-allocated id or the resumed session's id;
// Fork binds by folder, so Fork is external only); the embedded environment is the login environment the service detected with;
// a resume's terminal carries its session's lock from spawn.
test('review M2/M4/H1: embedded needs an id binding; login PATH and profile root from the service; resume locks from spawn', async () => {
  const w = world();
  w.setInfo((i) => i.map((a) => (a.agent === 'claude' ? { ...a, loginPath: '/login/bin:/usr/bin:/bin', profiles: a.profiles.map((p) => (p.id === 'p3' ? { ...p, root: '/login/alt' } : p)) } : a)));
  const p = await w.flow.preview({ agent: 'claude', profileId: 'p3', cwd: w.cwd, destination: 'embedded' });
  assert.equal((await w.flow.launch(p.status === 'ok' ? p.previewId : '')).status, 'started');
  assert.deepEqual([w.embeds[0]!.loginPath, w.embeds[0]!.profileRoot, w.embeds[0]!.lock], ['/login/bin:/usr/bin:/bin', '/login/alt', null]);
  assert.deepEqual(await w.flow.resumePreview(7, 'fork', false, 'embedded'), { status: 'refused', code: 'embedded' }, 'Fork binds by folder: external only');
  const r = world();
  const rp = await r.flow.resumePreview(7, 'resume', true, 'embedded');
  r.tick(5_000);
  assert.equal((await r.flow.launch(rp.status === 'ok' ? rp.previewId : '')).status, 'started');
  assert.equal(r.embeds[0]!.lock, 7, 'the resumed session is locked from spawn');
  const n = world();
  n.setInfo((i) => i.map((a) => (a.agent === 'claude' ? { ...a, launch: { args: [], preallocatedId: false } } : a)));
  assert.deepEqual(await n.flow.preview({ agent: 'claude', profileId: 'p1', cwd: n.cwd, destination: 'embedded' }), { status: 'refused', code: 'embedded' }, 'no pre-allocated id: no reliable binding');
});

// XAIBO-PROD-708 (V1A D-A-15 Part B; design .handoff/v1a-d15-design.md Part B with review B-M1, B-M2, B-L1): an Agent protocol start
// is a 'protocol' destination preview, and Load and Resume are protocol previews of a stored session; launch() runs acp.start once
// per preview, under the same busy, GAP_MS and expiry as every launch. No flow grant dialog (the registry asks its own <agent>-acp
// grant), no provisional row (the channel's own session.start binds, T06 H1), never Terminal or a PTY.
const ON = (agent: string) => (agent === 'agy' ? null : 'No verified agent protocol support');
const agyProfiles = (w: ReturnType<typeof world>) => w.setInfo((i) => i.map((a) => (a.agent === 'agy' ? { ...a, profiles: [{ id: 'g1', label: 'Default profile', default: true, envKey: null }] } : a)));
const agyTarget = (t: ResumeTarget): ResumeTarget => ({ ...t, agent: 'agy', profileId: 'g1', nativeId: 'agy-session-1', liveness: 'not-live', acp: true,
  resume: { disabled: 'Resume template not supported' }, fork: { disabled: 'Fork not verified for this agent' } });
const agyWorld = (over: Parameters<typeof world>[0] = {}) => { const w = world({ protocol: ON, ...over }); agyProfiles(w); w.setTarget(agyTarget); return w; };
const idOf = (p: { status: string; previewId?: string }) => (p.status === 'ok' ? p.previewId! : '');

test('D-A-15 Part B: a protocol preview needs the protocol offered; agy terminal destinations stay disabled', async () => {
  const off = agyWorld({ protocol: () => 'No verified agent protocol support' });
  assert.deepEqual(await off.flow.preview({ agent: 'agy', profileId: 'g1', cwd: off.cwd, destination: 'protocol' }), { status: 'refused', code: 'disabled' });
  const w = agyWorld();
  const p = await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination: 'protocol' });
  assert.equal(p.status, 'ok', JSON.stringify(p));
  assert.deepEqual(p.status === 'ok' && [p.command, p.cwd], [`'${w.agyExe}' 'acp'`, w.cwd]);
  for (const destination of ['external', 'embedded'] as const) assert.deepEqual(await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination }), { status: 'refused', code: 'disabled' }, destination);
  assert.deepEqual(await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd, destination: 'protocol' }), { status: 'refused', code: 'disabled' }, 'no verified protocol support');
  assert.deepEqual(await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: path.join(w.cwd, 'missing'), destination: 'protocol' }), { status: 'refused', code: 'cwd' });
  w.setWorktree(true);
  assert.deepEqual(await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination: 'protocol' }), { status: 'refused', code: 'worktree' });
  assert.deepEqual(w.acps, [], 'a preview starts nothing');
});

test('D-A-15 Part B: a protocol launch runs acp.start once (no flow grant dialog, provisional row, Terminal or PTY); the preview is single use', async () => {
  const w = agyWorld();
  const id = idOf(await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination: 'protocol' }));
  assert.deepEqual(await w.flow.launch(id), { status: 'started', key: 'acp-h-1' });
  assert.deepEqual(w.acps, [{ agent: 'agy', profileId: 'g1', cwd: w.cwd, op: 'start', exe: w.agyExe }]);
  assert.deepEqual([w.dialogs, w.rows, w.opened, w.embeds], [[], [], [], []]);
  w.tick(2_000);
  assert.deepEqual(await w.flow.launch(id), { status: 'refused', code: 'expired' });
  assert.equal(w.acps.length, 1);
});

test('D-A-15 Part B (review B-M1): protocol launches share busy and GAP_MS; registry refusals map to launch replies', async () => {
  const w = agyWorld();
  const pv = async () => idOf(await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination: 'protocol' }));
  const a = await pv(), b = await pv();
  assert.equal((await w.flow.launch(a)).status, 'started');
  assert.deepEqual(await w.flow.launch(b), { status: 'refused', code: 'busy' }, 'within 2 s of the last launch');
  assert.equal(w.acps.length, 1);
  w.tick(2_000);
  assert.equal((await w.flow.launch(b)).status, 'started', 'the busy refusal kept the preview');
  const map: [string, unknown][] = [['capacity', { status: 'refused', code: 'capacity' }], ['controlled', { status: 'refused', code: 'controlled' }],
    ['grant required', { status: 'refused', code: 'grant' }], ['renewal required', { status: 'refused', code: 'grant' }], ['cancelled', { status: 'cancelled' }]];
  for (const [reason, want] of map) {
    const x = agyWorld({ acp: { ok: false, reason } });
    assert.deepEqual(await x.flow.launch(idOf(await x.flow.preview({ agent: 'agy', profileId: 'g1', cwd: x.cwd, destination: 'protocol' }))), want, reason);
  }
});

test('D-A-15 Part B (review B-M1): a protocol launch whose grant dialog was cancelled starts the flow cooldown (COOLDOWN_MS)', async () => {
  const w = agyWorld({ acp: { ok: false, reason: 'cancelled' } });
  const pv = async () => idOf(await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination: 'protocol' }));
  assert.deepEqual(await w.flow.launch(await pv()), { status: 'cancelled' });
  w.tick(2_000);
  assert.deepEqual(await w.flow.launch(await pv()), { status: 'refused', code: 'busy' }, 'within 5 s of the cancel');
  w.tick(5_000);
  assert.deepEqual(await w.flow.launch(await pv()), { status: 'cancelled' });
  assert.equal(w.acps.length, 2);
});

test('D-A-15 Part B (review B-M1): Load and Resume are previews; acp.start runs only from launch(), once, in the stored folder, spaced by GAP_MS', async () => {
  for (const op of ['load', 'resume'] as const) {
    const w = agyWorld();
    const p = await w.flow.protocolPreview(7, op);
    assert.equal(p.status, 'ok', `${op}: ${JSON.stringify(p)}`);
    assert.deepEqual(p.status === 'ok' && [p.command, p.cwd], [`'${w.agyExe}' 'acp'`, w.cwd]);
    assert.deepEqual(w.acps, [], 'a preview starts nothing');
    const id = idOf(p);
    assert.deepEqual(await w.flow.launch(id), { status: 'started', key: 'acp-h-1' });
    assert.deepEqual(w.acps, [{ agent: 'agy', profileId: 'g1', cwd: w.cwd, op, session: 7, exe: w.agyExe }]);
    w.tick(2_000);
    assert.deepEqual(await w.flow.launch(id), { status: 'refused', code: 'expired' }, 'single use');
    const q1 = idOf(await w.flow.protocolPreview(7, op)), q2 = idOf(await w.flow.protocolPreview(7, op));
    assert.equal((await w.flow.launch(q1)).status, 'started');
    assert.deepEqual(await w.flow.launch(q2), { status: 'refused', code: 'busy' }, 'GAP_MS');
    assert.deepEqual([w.dialogs, w.rows, w.opened, w.embeds], [[], [], [], []]);
  }
});

test('D-A-15 Part B (review B-M2, B-L1): Load and Resume refused without the acp mark, under the lock, unless not-live, in a blocked worktree, or when not offered', async () => {
  const cases: [string, Parameters<typeof world>[0], (t: ResumeTarget) => ResumeTarget, string][] = [
    ['no acp mark', {}, (t) => ({ ...t, acp: false }), 'unavailable'],
    ['controlled here', { controlled: 7 }, (t) => t, 'controlled'],
    ['live', {}, (t) => ({ ...t, liveness: 'live' }), 'concurrent'],
    ['uncertain', {}, (t) => ({ ...t, liveness: 'uncertain' }), 'concurrent'],
    ['worktree', { worktree: true }, (t) => t, 'worktree'],
    ['folder unknown', {}, (t) => ({ ...t, cwd: null }), 'cwd'],
    ['not offered', { protocol: () => 'Agent protocol resume unsupported' }, (t) => t, 'disabled'],
  ];
  for (const op of ['load', 'resume'] as const) {
    for (const [why, over, f, code] of cases) {
      const w = agyWorld(over);
      w.setTarget(f);
      assert.deepEqual(await w.flow.protocolPreview(7, op), { status: 'refused', code }, `${op}: ${why}`);
      assert.deepEqual(w.acps, []);
    }
    assert.deepEqual(await agyWorld().flow.protocolPreview(8, op), { status: 'refused', code: 'unavailable' }, 'no stored session');
  }
});

test('D-A-15 Part B (review B-M2): liveness, lock, mark or worktree changing after the preview refuses at launch; acp.start never runs', async () => {
  const cases: [string, (w: ReturnType<typeof agyWorld>) => void, string][] = [
    ['turned live', (w) => w.setTarget((t) => ({ ...t, liveness: 'live' })), 'concurrent'],
    ['turned uncertain', (w) => w.setTarget((t) => ({ ...t, liveness: 'uncertain' })), 'concurrent'],
    ['controlled meanwhile', (w) => w.setControlled(7), 'controlled'],
    ['mark gone', (w) => w.setTarget((t) => ({ ...t, acp: false })), 'changed'],
    ['worktree', (w) => w.setWorktree(true), 'worktree'],
  ];
  for (const [why, change, code] of cases) {
    const w = agyWorld();
    const id = idOf(await w.flow.protocolPreview(7, 'load'));
    change(w);
    assert.deepEqual(await w.flow.launch(id), { status: 'refused', code }, why);
    assert.deepEqual(w.acps, [], why);
  }
});

test('D-A-15 Part B: launch asks: destination protocol and protocolPreview { session, mode: load | resume } parse with exact keys', () => {
  assert.deepEqual(parseLaunchAsk({ op: 'preview', agent: 'agy', profileId: 'g1', cwd: '/tmp', destination: 'protocol' }), { op: 'preview', agent: 'agy', profileId: 'g1', cwd: '/tmp', destination: 'protocol' });
  for (const mode of ['load', 'resume']) assert.deepEqual(parseLaunchAsk({ op: 'protocolPreview', session: 7, mode }), { op: 'protocolPreview', session: 7, mode });
  for (const bad of [{ op: 'protocolPreview', session: 7, mode: 'start' }, { op: 'protocolPreview', session: 0, mode: 'load' },
    { op: 'protocolPreview', session: 7 }, { op: 'protocolPreview', session: 7, mode: 'load', cwd: '/tmp' }, { op: 'protocolPreview', session: 7, mode: 'load', agent: 'agy' }])
    assert.equal(parseLaunchAsk(bad), null, JSON.stringify(bad));
});

// ---- XAIBO-PROD-708 code review (.handoff/v1a-708-review.md): M1 (a protocol preview binds what launch() starts) and L1.

test('review M1: the executable or the profile variable changing after a protocol preview refuses at launch (changed); acp.start never runs', async () => {
  const changes: [string, (w: ReturnType<typeof agyWorld>) => void][] = [
    ['executable', (w) => {
      const alt = path.join(path.dirname(w.agyExe), 'alt'); mkdirSync(alt);
      const other = path.join(alt, 'agy'); writeFileSync(other, '#!/bin/sh\necho synthetic\n'); chmodSync(other, 0o755);
      w.setInfo((i) => i.map((a) => (a.agent === 'agy' ? { ...a, executable: other } : a)));
    }],
    ['profile variable', (w) => w.setInfo((i) => i.map((a) => (a.agent === 'agy' ? { ...a, profiles: [{ id: 'g1', label: '~/env', default: false, envKey: 'GEMINI_CLI_HOME', root: '/synthetic/gemini' }] } : a)))],
  ];
  for (const [why, change] of changes) for (const kind of ['start', 'load', 'resume'] as const) {
    const w = agyWorld();
    const id = idOf(kind === 'start' ? await w.flow.preview({ agent: 'agy', profileId: 'g1', cwd: w.cwd, destination: 'protocol' }) : await w.flow.protocolPreview(7, kind));
    change(w);
    assert.deepEqual(await w.flow.launch(id), { status: 'refused', code: 'changed' }, `${kind}: ${why}`);
    assert.deepEqual(w.acps, [], `${kind}: ${why}`);
  }
});

test('review L1: Resume and Fork never take the protocol destination (parse and flow)', async () => {
  for (const mode of ['resume', 'fork']) assert.equal(parseLaunchAsk({ op: 'resumePreview', session: 7, mode, confirmed: true, destination: 'protocol' }), null, mode);
  const w = world();
  for (const mode of ['resume', 'fork'] as const) assert.deepEqual(await w.flow.resumePreview(7, mode, true, 'protocol'), { status: 'refused', code: 'invalid' }, mode);
});

// ---- v1-A gate round 2, GA-6 (.handoff/gateA-r2-triage.md, Main process) ----

test('GA-6 R-m6: the embedded terminal End sheet text names agent, profile and cwd, with a right-to-left override in the folder shown escaped', async () => {
  const RLO = String.fromCodePoint(0x202e);
  const w = world();
  const dir = path.join(w.cwd, '..', `pro${RLO}js`);
  mkdirSync(dir);
  const p = await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: dir, destination: 'embedded' });
  assert.equal(p.status, 'ok', JSON.stringify(p));
  assert.equal((await w.flow.launch(p.status === 'ok' ? p.previewId : '')).status, 'started');
  const e = w.embeds[0]! as unknown as Record<string, unknown>;
  // the cwd field itself is the real path; every display string (title, the End sheet's text) is escaped
  const shown = Object.entries(e).filter(([k, v]) => k !== 'cwd' && typeof v === 'string').map(([, v]) => v as string);
  for (const s of shown) assert.equal(s.includes(RLO), false, `no raw bidi override: ${JSON.stringify(s)}`);
  const sheet = shown.find((s) => s.includes('Default profile'));
  assert.ok(sheet, `a display string names the profile: ${JSON.stringify(shown)}`);
  assert.match(sheet, /Claude Code/);
  assert.match(sheet, /\\u\{?202E\}?/i, 'the override shown as an escape');
  assert.ok(sheet.includes(path.join(w.cwd, '..')), `the cwd, not only its folder name: ${JSON.stringify(sheet)}`);
});


// XAIBO-PROD-791 (V1D-T04b, decision C): with no usable terminal, external previews are Unavailable before any dialog or grant;
// embedded previews and a spawner without the check (macOS) are unaffected
test('no terminal: external preview and resume preview refuse no-terminal before the dialog; embedded still previews', async () => {
  const w = world({ available: false });
  assert.deepEqual(await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd }), { status: 'refused', code: 'no-terminal' });
  assert.deepEqual(await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd, destination: 'external' }), { status: 'refused', code: 'no-terminal' });
  assert.deepEqual(await w.flow.resumePreview(7, 'resume', true), { status: 'refused', code: 'no-terminal' });
  assert.deepEqual(await w.flow.resumePreview(7, 'fork'), { status: 'refused', code: 'no-terminal' });
  assert.equal((await w.flow.preview({ agent: 'claude', profileId: 'p1', cwd: w.cwd, destination: 'embedded' })).status, 'ok');
  assert.notDeepEqual(await w.flow.resumePreview(7, 'resume', true, 'embedded'), { status: 'refused', code: 'no-terminal' }, 'review L6: embedded resume unaffected');
  assert.deepEqual([w.dialogs, w.opened], [[], []]);
  for (const x of [world({ available: true }), world()]) assert.equal((await x.flow.preview({ agent: 'claude', profileId: 'p1', cwd: x.cwd })).status, 'ok');
});
