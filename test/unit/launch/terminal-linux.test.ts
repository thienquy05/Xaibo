// XAIBO-PROD-791 (V1D-T04b, decision C; design .handoff/v1d-t04b-design.md, review r1 decision 7188): on Linux the launch script
// opens with x-terminal-emulator -e <script> (argv, no shell). The terminal is resolved to a root-only realpath at every open; it
// gets a NEW environment of BASE_ENV keys (PATH fixed to /usr/bin:/bin: wrappers look up the real terminal by name), desktop-session
// keys and the granted names through ptyEnv's refusal filter, never credentials or loaders. The agent's PATH is written into the
// script as a literal. Without a usable terminal, or with a data folder whose path a wrapper could re-split, external launches are
// Unavailable ('no-terminal') before any dialog. The root-owned case runs in scripts/linux/run.sh root-test.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint, grantLaunch } from '../../../src/main/launch/grants.ts';
import { launchInTerminal, type LaunchRequest } from '../../../src/main/launch/terminal.ts';
import { agentPath, linuxTerminalSpawner, resolveTerminal, terminalEnv } from '../../../src/main/launch/terminal-linux.ts';
import { parseLaunchPreviewReply } from '../../../src/shared/ipc.ts';
import { REFUSAL_TEXT } from '../../../src/renderer/workspace/launch.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const root = process.getuid?.() === 0;
const ID = '00000000-0000-4000-8000-0000000b7d01';
const temp = (p: string) => { const d = realpathSync.native(mkdtempSync(join(tmpdir(), p))); dirs.push(d); return d; };
const waitFor = async (f: string) => { for (let i = 0; i < 50 && !existsSync(f); i++) await new Promise((r) => setTimeout(r, 100)); return existsSync(f); };
const TRUSTED = { PATH: '/opt/app.mount/usr/bin:relative:/opt/tools/bin:/usr/bin:/bin', HOME: '/srv/xb-home', LANG: 'C.UTF-8', USER: 'synthetic', SHELL: '/bin/bash',
  DISPLAY: ':9', WAYLAND_DISPLAY: 'wayland-9', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1001/bus', XDG_RUNTIME_DIR: '/run/user/1001', LC_ALL: 'C.UTF-8',
  CLAUDE_CONFIG_DIR: '/srv/xb-profile/.claude-alt', ANTHROPIC_API_KEY: 'k-synthetic', GITHUB_TOKEN: 't-synthetic', LD_PRELOAD: '/tmp/evil.so', LD_LIBRARY_PATH: '/opt/app.mount/usr/lib',
  NODE_OPTIONS: '--require x', ELECTRON_RUN_AS_NODE: '1', XAIBO_DATA_DIR: '/tmp/x', APPDIR: '/opt/app.mount', APPIMAGE: '/srv/xb-apps/Xaibo.AppImage', OTHER: 'not-granted' };

/** A synthetic terminal: records its argv (NUL-terminated) and env, then runs -e's single argument, as x-terminal-emulator would. */
const ROOT = '/srv/xb-profile/.claude-resolved'; // what main resolved for the profile (TRUSTED holds a different value: never used)
async function world(o: { exit?: number; sleep?: number; envKeys?: string[]; dataName?: string; profileRoot?: string | null; loginPath?: string } = {}) {
  const base = temp('xtl-');
  const log = join(base, 'log'); mkdirSync(log);
  const term = join(base, 'fake-terminal');
  writeFileSync(term, `#!/bin/sh\nprintf '%s\\0' "$@" > '${log}/term.argv'\nenv > '${log}/term.env'\n${o.sleep ? `sleep ${o.sleep}\n` : ''}${o.exit ? `exit ${o.exit}\n` : ''}[ "$1" = -e ] && exec "$2"\n`, { mode: 0o755 });
  const exe = join(base, 'fake-agent');
  writeFileSync(exe, `#!/bin/sh\nenv > '${log}/agent.env.tmp'\nprintf '%s\\0' "$@" > '${log}/agent.argv'\nmv '${log}/agent.env.tmp' '${log}/agent.env'\n`, { mode: 0o755 });
  const envKeys = o.envKeys ?? [];
  const req: LaunchRequest = { dataDir: join(base, o.dataName ?? 'data'), agent: 'claude', names: ['fake-agent'], executable: exe, args: ['--session-id', '{id}'], envKeys, nativeId: ID, cwd: base,
    profileRoot: o.profileRoot === undefined ? ROOT : o.profileRoot, ...(o.loginPath ? { loginPath: o.loginPath } : {}) };
  await grantLaunch(req.dataDir, 'claude', { exe, template: req.args, envKeys }, 'bundled', await fingerprint(exe), 1);
  let resolved = 0;
  const spawner = linuxTerminalSpawner({ trusted: TRUSTED, dataDir: req.dataDir, resolve: () => { resolved++; return term; }, settleMs: 300 });
  return { base, log, term, req, spawner, resolved: () => resolved };
}
const envOf = (f: string) => Object.fromEntries(readFileSync(f, 'utf8').trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const runDir = (req: LaunchRequest) => join(req.dataDir, 'launch', 'run');

test('a launch opens the private script as one -e argument; the agent runs the validated argv; the script removes itself', async () => {
  const w = await world({ envKeys: ['CLAUDE_CONFIG_DIR'] });
  assert.equal(w.spawner.available(), true);
  const r = await launchInTerminal(w.req, w.spawner);
  assert.deepEqual(r, { status: 'started', argv: [w.req.executable, '--session-id', ID] });
  assert.equal(await waitFor(join(w.log, 'agent.env')), true, 'the agent ran');
  const targv = readFileSync(join(w.log, 'term.argv'), 'utf8').split('\0').slice(0, -1);
  assert.equal(targv.length, 2);
  assert.equal(targv[0], '-e');
  assert.match(targv[1]!, /\/launch\/run\/[0-9a-f-]{36}\.command$/);
  assert.deepEqual(readFileSync(join(w.log, 'agent.argv'), 'utf8').split('\0').slice(0, -1), ['--session-id', ID]);
  assert.deepEqual(readdirSync(runDir(w.req)), [], 'removed once the shell started it');
  assert.ok(w.resolved() >= 2, 'resolved at the preview check and again at open, never cached');
});

test('the terminal gets a new env: BASE_ENV with PATH fixed, session keys, granted names; never credentials, loaders or Xaibo keys', async () => {
  const w = await world({ envKeys: ['CLAUDE_CONFIG_DIR'] });
  assert.equal((await launchInTerminal(w.req, w.spawner)).status, 'started');
  assert.equal(await waitFor(join(w.log, 'agent.env')), true);
  const t = envOf(join(w.log, 'term.env'));
  assert.equal(t.PATH, '/usr/bin:/bin', 'a wrapper looks up the real terminal by name: never the user PATH');
  for (const k of ['HOME', 'LANG', 'USER', 'SHELL', 'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'LC_ALL']) assert.equal(t[k], (TRUSTED as Record<string, string>)[k], k);
  assert.equal(t.CLAUDE_CONFIG_DIR, ROOT, 'review M1: the profile root main resolved, never main\'s own value');
  for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'XAIBO_DATA_DIR', 'APPDIR', 'APPIMAGE', 'OTHER']) assert.equal(t[k], undefined, k);
  const a = envOf(join(w.log, 'agent.env'));
  assert.equal(a.PATH, '/opt/tools/bin:/usr/bin:/bin', 'the literal agent PATH: absolute entries only, none under APPDIR');
  assert.equal(a.CLAUDE_CONFIG_DIR, ROOT, 'the profile the dialog showed');
  for (const k of ['ANTHROPIC_API_KEY', 'DISPLAY', 'OTHER', 'LD_PRELOAD']) assert.equal(a[k], undefined, k);
});

test('terminalEnv refuses credential, loader, runtime and Xaibo names even when granted; agentPath filters PATH', () => {
  const t = terminalEnv(TRUSTED, ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'LD_PRELOAD', 'NODE_OPTIONS', 'XAIBO_DATA_DIR', 'ELECTRON_RUN_AS_NODE', 'OTHER', 'bad key'], null)!;
  assert.equal(t.OTHER, 'not-granted', 'a plain granted name passes');
  for (const k of ['ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'LD_PRELOAD', 'NODE_OPTIONS', 'XAIBO_DATA_DIR', 'ELECTRON_RUN_AS_NODE', 'bad key']) assert.equal(t[k], undefined, k);
  assert.equal(terminalEnv({ ...TRUSTED, HOME: 'a\0b' }, [], null)!.HOME, undefined, 'a NUL value is dropped');
  assert.equal(terminalEnv(TRUSTED, [], null)!.CLAUDE_CONFIG_DIR, undefined, 'a profile key never comes from main unasked');
  assert.equal(terminalEnv(TRUSTED, ['CLAUDE_CONFIG_DIR'], null), null, 'review M1: a profile key without a resolved root: no terminal');
  assert.equal(terminalEnv(TRUSTED, ['CLAUDE_CONFIG_DIR'], 'relative/root'), null);
  assert.equal(agentPath(TRUSTED, null), '/opt/tools/bin:/usr/bin:/bin');
  assert.equal(agentPath(TRUSTED, '/login/bin:rel:/opt/app.mount/x:/usr/bin'), '/login/bin:/usr/bin', 'review L2: the login PATH first, same filter');
  assert.equal(agentPath({ PATH: 'relative:.' }, null), null);
  assert.equal(agentPath({}, null), null);
});

test('review M1: a granted profile key with no resolved root is a failed open; nothing is spawned and no script is left', async () => {
  const w = await world({ envKeys: ['CLAUDE_CONFIG_DIR'], profileRoot: null });
  assert.deepEqual(await launchInTerminal(w.req, w.spawner), { status: 'failed', reason: 'open' });
  assert.equal(existsSync(join(w.log, 'term.argv')), false);
  assert.deepEqual(readdirSync(runDir(w.req)), []);
});

test('review L2: the agent PATH is the login PATH main resolved for the agent, filtered', async () => {
  const w = await world({ loginPath: '/opt/login/bin:rel:/usr/bin:/bin' });
  assert.equal((await launchInTerminal(w.req, w.spawner)).status, 'started');
  assert.equal(await waitFor(join(w.log, 'agent.env')), true);
  assert.equal(envOf(join(w.log, 'agent.env')).PATH, '/opt/login/bin:/usr/bin:/bin');
});

test('no usable terminal, or a data folder a wrapper could re-split: unavailable, and open spawns nothing', async () => {
  const w = await world();
  const none = linuxTerminalSpawner({ trusted: TRUSTED, dataDir: w.req.dataDir, resolve: () => null, settleMs: 300 });
  assert.equal(none.available(), false);
  assert.equal(await none.open(join(runDir(w.req), `${ID}.command`), { envKeys: [], profileRoot: null }), false);
  const spaced = await world({ dataName: 'data dir' });
  assert.equal(spaced.spawner.available(), false, 'a space in the data folder path');
  assert.deepEqual(await launchInTerminal(spaced.req, spaced.spawner), { status: 'failed', reason: 'open' });
  assert.equal(existsSync(join(spaced.log, 'term.argv')), false, 'never spawned');
  assert.deepEqual(readdirSync(runDir(spaced.req)), [], 'no script left');
  const at = await world({ dataName: 'at@sign,+x:y' });
  assert.equal(at.spawner.available(), true, 'review L7: @ + , : are plain in a shell word');
});

test('a terminal that exits non-zero is a failed open with no script left; one that stays in the foreground has started', async () => {
  const bad = await world({ exit: 1 });
  assert.deepEqual(await launchInTerminal(bad.req, bad.spawner), { status: 'failed', reason: 'open' });
  assert.deepEqual(readdirSync(runDir(bad.req)), []);
  const fg = await world({ sleep: 3 });
  const t0 = performance.now();
  assert.equal((await launchInTerminal(fg.req, fg.spawner)).status, 'started');
  assert.ok(performance.now() - t0 < 2_500, 'resolved at the settle time');
});

test('resolveTerminal: a missing link, a target this user owns, or a link to one is refused', { skip: root && 'runs as root here: the root case covers it' }, () => {
  const d = temp('xtlres-');
  assert.equal(resolveTerminal(join(d, 'none')), null);
  const t = join(d, 'term'); writeFileSync(t, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(resolveTerminal(t), null, 'not root-owned');
  symlinkSync(t, join(d, 'x-terminal-emulator'));
  assert.equal(resolveTerminal(join(d, 'x-terminal-emulator')), null, 'a link to a user-owned target');
  symlinkSync('/bin/sh', join(d, 'to-root'));
  assert.equal(resolveTerminal(join(d, 'to-root')), realpathSync.native('/bin/sh'), 'a root-only target resolves to its realpath, the path that is spawned');
});

test('Linux, as root: a root-owned alternatives chain resolves to its realpath; a group-writable parent refuses',
  { skip: !(root && process.platform === 'linux') && 'needs root on Linux (scripts/linux/run.sh root-test)' }, () => {
    const d = mkdtempSync('/opt/xbterm-'); // under /opt: /tmp is world-writable (sticky), which the parent walk refuses
    dirs.push(d);
    chmodSync(d, 0o755);
    const real = join(d, 'gnome-terminal.wrapper'); writeFileSync(real, '#!/bin/sh\n', { mode: 0o755 });
    mkdirSync(join(d, 'alternatives'), { mode: 0o755 });
    symlinkSync(real, join(d, 'alternatives', 'x-terminal-emulator'));
    symlinkSync(join(d, 'alternatives', 'x-terminal-emulator'), join(d, 'x-terminal-emulator'));
    assert.equal(resolveTerminal(join(d, 'x-terminal-emulator')), real);
    chmodSync(real, 0o644);
    assert.equal(resolveTerminal(join(d, 'x-terminal-emulator')), null, 'not executable');
    chmodSync(real, 0o755);
    chmodSync(d, 0o775);
    assert.equal(resolveTerminal(join(d, 'x-terminal-emulator')), null, 'group-writable parent');
  });

test('the no-terminal refusal crosses IPC and reads as Unavailable', () => {
  assert.deepEqual(parseLaunchPreviewReply({ status: 'refused', code: 'no-terminal' }), { status: 'refused', code: 'no-terminal' });
  assert.match(REFUSAL_TEXT['no-terminal'], /^Unavailable: no terminal found\./);
});
