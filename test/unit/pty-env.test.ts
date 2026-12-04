// XAIBO-PROD-688 (V1A-T03a; plan v1-A setup B24, review H1/L2; PRD v1.5 CRED14): the PTY child environment is a NEW object with
// only BASE_ENV keys, the grant's approved keys and TERM; the profile root comes from main, never the ambient environment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ptyEnv } from '../../src/main/pty/env.ts';

const trusted = { PATH: '/usr/bin:/bin', HOME: '/h', LANG: 'en_US.UTF-8', USER: 'u', SHELL: '/bin/zsh', TMPDIR: '/t', TERM: 'dumb',
  ANTHROPIC_API_KEY: 'canary-key', OPENAI_API_KEY: 'canary-2', CODEX_HOME: '/ambient-codex', NODE_OPTIONS: '--require x', DYLD_INSERT_LIBRARIES: '/x.dylib',
  ELECTRON_RUN_AS_NODE: '1', XAIBO_DATA_DIR: '/d', MY_TOOL_FLAG: 'on', CLAUDE_CODE_OAUTH_TOKEN: 'c3', GEMINI_API_KEY: 'c4', GOOGLE_APPLICATION_CREDENTIALS: '/c5', GH_TOKEN: 'c6', NUL_KEY: 'a' + String.fromCharCode(0) + 'b', BIG_KEY: 'x'.repeat(40_000) };

test('default profile: BASE_ENV keys present in trusted, TERM forced, nothing else (no provider keys)', () => {
  const r = ptyEnv({ trusted, envKeys: [], profile: { default: true } });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.deepEqual(Object.keys(r.env).sort(), ['HOME', 'LANG', 'PATH', 'SHELL', 'TERM', 'TMPDIR', 'USER']);
  assert.equal(r.env.TERM, 'xterm-256color');
  assert.notEqual(r.env, trusted);
});

test('granted keys pass; loader, runtime and Xaibo keys never do even when granted; NUL and oversized values dropped', () => {
  const r = ptyEnv({ trusted, envKeys: ['MY_TOOL_FLAG', 'NODE_OPTIONS', 'DYLD_INSERT_LIBRARIES', 'ELECTRON_RUN_AS_NODE', 'XAIBO_DATA_DIR', 'NUL_KEY', 'BIG_KEY', 'bad key', 'MISSING', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GH_TOKEN'], profile: { default: true } });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.env.MY_TOOL_FLAG, 'on');
  for (const k of ['NODE_OPTIONS', 'DYLD_INSERT_LIBRARIES', 'ELECTRON_RUN_AS_NODE', 'XAIBO_DATA_DIR', 'NUL_KEY', 'BIG_KEY', 'bad key', 'MISSING', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GH_TOKEN']) assert.equal(k in r.env, false, k);
});

test('a profile key is never taken from the ambient environment, granted or not', () => {
  const r = ptyEnv({ trusted, envKeys: ['CODEX_HOME'], profile: { default: true } });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal('CODEX_HOME' in r.env, false);
});

test('a non-default profile gets its main-resolved root; an unresolvable one refuses (never the default profile)', () => {
  const ok = ptyEnv({ trusted, envKeys: [], profile: { key: 'CODEX_HOME', root: '/profiles/b' } });
  assert.equal(ok.ok, true);
  if (ok.ok) assert.equal(ok.env.CODEX_HOME, '/profiles/b');
  assert.deepEqual(ptyEnv({ trusted, envKeys: [], profile: { key: 'CODEX_HOME', root: null } }), { ok: false, reason: 'profile' });
  assert.deepEqual(ptyEnv({ trusted, envKeys: [], profile: { key: 'CODEX_HOME', root: 'relative/dir' } }), { ok: false, reason: 'profile' });
  assert.deepEqual(ptyEnv({ trusted, envKeys: [], profile: { key: 'NODE_OPTIONS', root: '/x' } }), { ok: false, reason: 'profile' });
});

test('the login PATH the service detected replaces the launchd PATH when given', () => {
  const r = ptyEnv({ trusted, envKeys: [], profile: { default: true }, loginPath: '/opt/homebrew/bin:/usr/bin:/bin' });
  assert.equal(r.ok && r.env.PATH, '/opt/homebrew/bin:/usr/bin:/bin');
});

test('fix re-review L-2, L-3: credential keys are refused in any case; the built environment is frozen', () => {
  const r = ptyEnv({ trusted: { PATH: '/usr/bin', anthropic_api_key: 'c7', gh_token: 'c8' }, envKeys: ['anthropic_api_key', 'gh_token'], profile: { default: true } });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal('anthropic_api_key' in r.env, false);
  assert.equal('gh_token' in r.env, false);
  assert.equal(Object.isFrozen(r.env), true);
});

// T07 re-review N5: the login PATH comes from the service; empty, relative and "." entries would put the agent's working folder on PATH
test('re-review N5: only absolute PATH entries reach a PTY', async () => {
  const { ptyEnv } = await import('../../src/main/pty/env.ts');
  const r = ptyEnv({ trusted: {}, envKeys: [], profile: { default: true }, loginPath: '/opt/bin::.:bin:/usr/bin:' });
  assert.equal(r.ok && r.env.PATH, '/opt/bin:/usr/bin');
});
