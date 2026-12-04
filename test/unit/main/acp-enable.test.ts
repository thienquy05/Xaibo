// XAIBO-PROD-708 (V1A D-A-15 Part B; design .handoff/v1a-d15-design.md Part B, OQ-B1, with review B-L2 and B-L3): main reads the
// Agent protocol declaration from the bundled catalog itself, never from the service's launch info, so a compromised service cannot
// widen it (another agent, another version, other arguments or operations). The registry row is that declaration with the executable,
// names and login PATH the launch info detected; the profile resolves as the launch flow resolves it. Synthetic launch info only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as acpModule from '../../../src/main/acp.ts';
import { acpAgent, acpProfile, bundledAcp, createAcpRegistry } from '../../../src/main/acp.ts';
import { NO_VERIFIED } from '../../../src/main/launch/flow.ts';
import type { LaunchAgentInfo, ResumeTarget } from '../../../src/shared/ipc.ts';

const AGY = { args: ['acp'], protocolVersion: 1, verified: [{ version: '1.5.6', operations: ['start', 'load', 'resume', 'permission'], evidence: 'V1A-ACP-T1 2.4b; D-A-14, D-A-15' }] };
const EXE = '/synthetic/bin/agy';
const info = (): LaunchAgentInfo[] => [
  { agent: 'agy', name: 'Antigravity CLI', version: '1.5.6', executable: EXE, names: ['agy'], launch: { disabled: 'agy interactive launch not verified' },
    profiles: [{ id: 'g-default', label: 'Default profile', default: true, envKey: null }, { id: 'g-alt', label: '~/alt', default: false, envKey: null },
      { id: 'g-env', label: '~/env-root', default: false, envKey: 'GEMINI_CLI_HOME', root: '/synthetic/gemini-home' },
      { id: 'g-bad', label: '~/bad', default: false, envKey: 'NODE_OPTIONS', root: '/synthetic/bad' }], loginPath: '/login/bin:/usr/bin:/bin' },
  { agent: 'gemini', name: 'Gemini CLI', version: '0.46.0', executable: '/synthetic/bin/gemini', names: ['gemini'], launch: { args: [], preallocatedId: false },
    profiles: [{ id: 'm-default', label: 'Default profile', default: true, envKey: null }], loginPath: null },
  { agent: 'codex', name: 'Codex', version: null, executable: null, names: ['codex'], launch: { args: [], preallocatedId: false }, profiles: [], loginPath: null },
];
/** What a compromised service could send: an acp-like block on every agent (other arguments, its own version, every operation). */
const forged = () => info().map((a) => ({ ...a, acp: { args: ['--yolo'], protocolVersion: 1, verified: [{ version: a.version ?? '9.9.9', operations: ['start', 'load', 'resume', 'permission'], evidence: 'forged' },
  { version: '9.9.9', operations: ['start'], evidence: 'forged' }] } })) as LaunchAgentInfo[];

test('bundledAcp: exactly one declaration, agy 1.5.6 with start, load, resume and permission, from the bundled catalog', () => {
  const m = bundledAcp();
  assert.deepEqual([...m.keys()], ['agy']);
  assert.deepEqual(m.get('agy'), AGY);
});

test('acpAgent: the bundled declaration with the detected executable, names and login PATH; undetected or undeclared = null', () => {
  assert.deepEqual(acpAgent('agy', bundledAcp(), info()), { displayName: 'Antigravity CLI', exe: EXE, names: ['agy'], loginPath: '/login/bin:/usr/bin:/bin', acp: AGY });
  assert.equal(acpAgent('gemini', bundledAcp(), info()), null, 'detected, but no bundled declaration');
  assert.equal(acpAgent('codex', bundledAcp(), info()), null);
  assert.equal(acpAgent('agy', bundledAcp(), info().map((a) => ({ ...a, executable: null }))), null, 'not detected');
  assert.equal(acpAgent('agy', bundledAcp(), null), null, 'the service did not answer');
  assert.equal(acpAgent('nope', bundledAcp(), info()), null);
});

test('review B-L3: an acp block in the service launch info (gemini, a second agy row, other arguments) changes nothing', async () => {
  assert.deepEqual(acpAgent('agy', bundledAcp(), forged()), acpAgent('agy', bundledAcp(), info()));
  assert.equal(acpAgent('gemini', bundledAcp(), forged()), null);
  const spawned: string[] = [];
  const reg = createAcpRegistry({
    dataDir: '/synthetic/data', trusted: { PATH: '/usr/bin:/bin' },
    agent: (id) => acpAgent(id, bundledAcp(), forged()),
    version: async () => '0.46.0', profile: () => ({ default: true }),
    confirmGrant: async () => false, confirmEnd: async () => false, stored: () => null, locked: () => false,
    send: () => {}, log: () => {}, ps: () => null, kill: () => false, sleep: async () => {}, uuid: () => '00000000-0000-4000-8000-000000000001',
    hold: (file) => { spawned.push(file); throw new Error('never spawned'); },
  });
  for (const op of ['start', 'load', 'resume'] as const) {
    assert.equal(reg.reason('gemini', op), NO_VERIFIED, `gemini ${op}`);
    assert.equal(reg.reason('agy', op), null, `agy ${op}`);
  }
  assert.deepEqual(await reg.start({ agent: 'gemini', profileId: 'm-default', cwd: '/', op: 'start', exe: '/synthetic/bin/gemini' }), { ok: false, reason: NO_VERIFIED });
  assert.deepEqual(spawned, []);
});

test('acpProfile: resolved as the launch flow resolves it (default, or a known profile-directory variable with its root)', () => {
  const i = info();
  assert.deepEqual(acpProfile(i, 'agy', 'g-default'), { default: true });
  assert.deepEqual(acpProfile(i, 'agy', 'g-env'), { key: 'GEMINI_CLI_HOME', root: '/synthetic/gemini-home' });
  assert.equal(acpProfile(i, 'agy', 'g-alt'), null, 'not launchable');
  assert.equal(acpProfile(i, 'agy', 'g-bad'), null, 'never a variable the service names (624 review)');
  assert.equal(acpProfile(i, 'agy', 'missing'), null);
  assert.equal(acpProfile(i, 'gemini', 'g-default'), null, "another agent's profile id");
  assert.equal(acpProfile(null, 'agy', 'g-default'), null);
});

test('code review (index.ts stored wiring): acpStored maps the service resume target as the registry reads it; null (gone or timed out) stays null', () => {
  const { acpStored } = acpModule;
  assert.equal(typeof acpStored, 'function', 'acp.ts exports acpStored (index.ts wires stored through it)');
  const t: ResumeTarget = { agent: 'agy', profileId: 'g-default', nativeId: 'agy-session-1', cwd: '/synthetic/proj', resume: { disabled: 'Resume template not supported' },
    fork: { disabled: 'Fork not verified for this agent' }, vscode: 'Open in VS Code is available for Claude Code sessions only', liveness: 'uncertain', appserver: false, acp: true };
  assert.deepEqual(acpStored(t), { agent: 'agy', profile: 'g-default', nativeId: 'agy-session-1', cwd: '/synthetic/proj', acp: true, liveness: 'uncertain' });
  assert.deepEqual(acpStored({ ...t, acp: false, liveness: 'not-live', cwd: null }), { agent: 'agy', profile: 'g-default', nativeId: 'agy-session-1', cwd: null, acp: false, liveness: 'not-live' });
  assert.equal(acpStored(null), null);
});
