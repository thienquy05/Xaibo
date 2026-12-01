// XAIBO-PROD-636 (V1M-T05; plan v1-M, owner-approved design .handoff/v1m-t05-design.md, D-M-06): the mission-exec launcher,
// built with -DXAIBO_TEST so it runs as the current user: the config and executables are owned by the test user instead of
// root, and the sweep selects processes by executable path under the test root instead of by uid (never kill(-1) as the
// developer). Everything else is the production code: probe, run (argv from the pinned contract, fixed environment, umask,
// cwd confinement, hash check), watch (heartbeat, EOF, stop request) and stop (freeze, TERM, KILL, confirm within M20's 5 s).
// Synthetic process trees only; skipped when no C compiler is available.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SETTINGS_TEMPLATE, renderSettings } from '../../src/main/missions/claude.ts';
import { checkParams } from '../../src/main/missions/evidence.ts';

const SRC = path.resolve('src/native/mission-exec.c');
const TREE = path.resolve('test/fixtures/mission-exec/tree.c');
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'mexec-')));
const bin = path.join(root, 'bin');
const exe = path.join(bin, 'mission-exec');
const tree = path.join(bin, 'tree');
const spoof = path.join(bin, 'fake-cfprefsd');
const daemonish = path.join(bin, 'fake-daemon'); // excused through the test-only test-excuse line, like a platform daemon
const lister = path.join(root, 'lister');
const profileFile = path.join(root, 'conf', 'check.sb'); // outside bin/, the swept test root, so no synthetic tree can freeze the count
const missions = path.join(root, 'missions.noindex');
const work = path.join(missions, 'w1');
const conf = path.join(root, 'conf', 'mission-exec.conf');
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
function compile(): boolean {
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  const cc = (src: string, out: string, flags: string[]) => spawnSync('/usr/bin/cc', ['-std=c11', '-O1', '-Wall', '-Wextra', '-Werror', ...flags, '-o', out, src], { encoding: 'utf8' });
  const a = cc(SRC, exe, ['-DXAIBO_TEST']);
  if (a.status !== 0) { if (a.error) return false; throw new Error('mission-exec does not compile:\n' + a.stderr); }
  const b = cc(TREE, tree, []);
  if (b.status !== 0) throw new Error('tree helper does not compile:\n' + b.stderr);
  copyFileSync(tree, spoof);
  chmodSync(spoof, 0o755);
  mkdirSync(path.join(root, 'conf'), { recursive: true, mode: 0o755 });
  writeFileSync(profileFile, '(version 1)(deny default)\n', { mode: 0o644 });
  copyFileSync(tree, lister);
  chmodSync(lister, 0o755);
  copyFileSync(tree, daemonish);
  chmodSync(daemonish, 0o755);
  return true;
}

const T = '\t';
function writeConf(extra: string[] = [], over: { treeHash?: string; root?: string } = {}) {
  const h = over.treeHash ?? sha(tree);
  const lines = [
    ['root', over.root ?? missions], ['owner-path', '1', path.join(root, 'secret')], ['owner-path', '2', path.join(root, 'public')],
    ['contract', 'env', h, tree, 'env', 'fixed-arg'], ['env', 'env', 'XAIBO_TOOL=1'],
    ['contract', 'sess', h, tree, 'env', '--session-id', '{session}'],
    ['contract', 'sleeper', h, tree, 'sleep', '30'],
    ['contract', 'claude-fake', h, tree, 'argv-stdin', '--session-id', '{session}', '--settings', SETTINGS_TEMPLATE], ['test-home', path.join(root, 'home')],
    ['sandbox-exec', tree, h], ['check-profile', profileFile, sha(profileFile)], ['check-exe', 'nodeish', tree, h, bin], ['check-cmd', 'unit', 'nodeish', 'src', '--test', 'x.test.mjs'],
    ['check-limits', '268435456', '120'],
    ['probe-cmd', 'crontab', '/usr/bin/true'], ['probe-cmd', 'atq', '/bin/echo', 'job-{uid}'],
    ['daemon', spoof], ['nproc', '2048'], ['beat-timeout-ms', '600'], ['test-root', bin], ['test-excuse', daemonish], ...extra.map((l) => l.split(T)),
  ];
  mkdirSync(path.dirname(conf), { recursive: true, mode: 0o755 });
  writeFileSync(conf, lines.map((l) => l.join(T)).join('\n') + '\n', { mode: 0o644 });
  chmodSync(conf, 0o644);
}

const env = { XAIBO_TEST_CONF: conf, EVIL: 'inherited', HOME: '/nonexistent-home', PATH: '/usr/bin:/bin' };
const me = (args: string[], input?: string) => spawnSync(exe, args, { encoding: 'utf8', env, cwd: root, input, timeout: 15_000, killSignal: 'SIGKILL' }); // stop/kill ignore TERM
const ours = () => { // the synthetic trees still running (the tree helper's own libproc listing; ps is unavailable in the sandbox)
  const r = spawnSync(lister, ['list', bin], { encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
  if (r.status !== 0) throw new Error('list failed');
  return r.stdout.split('\n').filter((l) => l && !l.endsWith(' ' + exe));
};
const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms = 3_000) { const end = Date.now() + ms; while (!f() && Date.now() < end) await settle(25); return f(); }
const startTree = (mode: string) => spawn(mode === 'spoof' ? spoof : tree, mode === 'spoof' ? ['detach', '30'] : mode === 'stopper' ? ['stopper', bin] : [mode, '30'], { stdio: 'ignore', detached: true });

const macSkip = process.platform !== 'darwin' && 'macOS-only: the launcher needs CommonCrypto and the setup plan pins /usr/bin/sandbox-exec (missions are macOS-only until v1-D)';
const built = !macSkip && compile(); // at load: the skip decision is made when each test is defined

before(() => {
  if (!built) return;
  mkdirSync(work, { recursive: true, mode: 0o700 });
  chmodSync(missions, 0o700);
  mkdirSync(path.join(root, 'secret'), { mode: 0o755 });
  chmodSync(path.join(root, 'secret'), 0o000);
  mkdirSync(path.join(root, 'public'), { mode: 0o755 });
  writeConf();
});
after(() => {
  spawnSync(exe, ['kill', 'cleanup'], { env, timeout: 15_000, killSignal: 'SIGKILL' }); // never leave a synthetic tree behind
  try { chmodSync(path.join(root, 'secret'), 0o700); } catch { /* gone */ }
  rmSync(root, { recursive: true, force: true });
});
const skip = () => macSkip || (!built && 'no C compiler');

test('probe: identity, its own umask, owner paths readable or not from inside, configured probe sections', { skip: skip() }, () => {
  const r = me(['probe']);
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout;
  assert.match(out, new RegExp('^uid=' + process.getuid!() + '$', 'm'));
  assert.match(out, /^gid=\d+$/m);
  assert.match(out, /^groups=\d+(,\d+)*$/m);
  assert.match(out, /^umask=0077$/m);
  assert.match(out, /^path\t1\tunreadable$/m);
  assert.match(out, /^path\t2\treadable$/m);
  assert.match(out, /^umask=0077$/m, 'the umask run applies');
  assert.match(out, /^section\tcrontab\t0\t0$/m);
  assert.match(out, new RegExp('^section\tatq\t0\t' + ('job-' + process.getuid!() + '\n').length + '\njob-' + process.getuid!() + '$', 'm'));
});

test('run: the argv comes from the pinned contract, the environment is exactly fixed, umask 077, cwd confined', { skip: skip() }, () => {
  const r = me(['run', 'L1', 'env', work]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.deepEqual(lines.filter((l) => l.startsWith('arg=')).slice(1), ['arg=env', 'arg=fixed-arg']);
  assert.equal(lines.find((l) => l.startsWith('arg=')), 'arg=' + tree);
  assert.ok(lines.includes('umask=0077'));
  assert.ok(lines.includes('cwd=' + work));
  const e = lines.filter((l) => l.startsWith('env=')).map((l) => l.slice(4)).sort();
  assert.deepEqual(e.map((l) => l.split('=')[0]), ['HOME', 'PATH', 'TMPDIR', 'XAIBO_LEASE', 'XAIBO_TOOL']);
  assert.ok(e.includes('PATH=/usr/bin:/bin') && e.includes('XAIBO_LEASE=L1') && e.includes('XAIBO_TOOL=1'));
  assert.ok(!e.includes('HOME=/nonexistent-home'), 'HOME comes from the password database, never the inherited environment');
  const s = me(['run', 'L1', 'sess', work, '00000000-0000-4000-8000-000000000001']);
  assert.equal(s.status, 0, s.stderr);
  assert.ok(s.stdout.includes('arg=--session-id\narg=00000000-0000-4000-8000-000000000001\n'));
});

test('run refuses: bad lease, unknown contract, extra or free arguments, cwd outside the mission root or through a link, bad session', { skip: skip() }, () => {
  symlinkSync(root, path.join(missions, 'out-link'));
  const cases: [string[], string][] = [
    [['run', 'a b', 'env', work], 'lease'], [['run', 'L1', 'nope', work], 'contract'], [['run', 'L1', 'env', work, 'extra'], 'usage'],
    [['run', 'L1', 'env', root], 'cwd'], [['run', 'L1', 'env', missions], 'cwd'], [['run', 'L1', 'env', path.join(missions, 'out-link')], 'cwd'],
    [['run', 'L1', 'env', path.join(work, '..', '..')], 'cwd'], [['run', 'L1', 'sess', work], 'session'], [['run', 'L1', 'sess', work, '../x'], 'session'],
    [['run', 'L1', 'sess', work, '00000000-0000-4000-8000-00000000000Z'], 'session'], [['bogus'], 'usage'], [[], 'usage'],
  ];
  for (const [args, why] of cases) {
    const r = me(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stderr.trim(), 'refused ' + why, args.join(' '));
    assert.equal(r.stdout, '', 'nothing ran: ' + args.join(' '));
  }
});

test('probe lists every process of the user with the launcher\'s own excused or foreign verdict (review H5)', { skip: skip() }, async () => {
  const t = startTree('sleep');
  try {
    assert.ok(await until(() => ours().length >= 1));
    const r = me(['probe']);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.split('\n').includes('proc\t' + t.pid + '\tforeign\t' + tree), r.stdout);
  } finally { me(['kill', 'L0']); }
});

test('run: a config nproc above the account limit is clamped, not a refusal (review nit)', { skip: skip() }, () => {
  writeConf(['nproc\t100000']); // the later line wins
  const r = me(['run', 'L1', 'env', work]);
  writeConf();
  assert.equal(r.status, 0, r.stderr);
});

test('run refuses a changed executable and a config or executable others can write', { skip: skip() }, () => {
  writeConf([], { treeHash: '0'.repeat(64) });
  assert.equal(me(['run', 'L1', 'env', work]).stderr.trim(), 'refused hash');
  writeConf();
  chmodSync(conf, 0o666);
  assert.equal(me(['run', 'L1', 'env', work]).stderr.trim(), 'refused config');
  assert.equal(me(['probe']).stderr.trim(), 'refused config');
  chmodSync(conf, 0o644);
  chmodSync(tree, 0o775);
  assert.equal(me(['run', 'L1', 'env', work]).stderr.trim(), 'refused exe');
  chmodSync(tree, 0o755);
  assert.equal(me(['run', 'L1', 'env', work]).status, 0);
  // review L: an extended ACL can grant write without mode bits
  const acl = spawnSync('/bin/chmod', ['+a', 'everyone allow write', tree]);
  if (acl.status === 0) {
    assert.equal(me(['run', 'L1', 'env', work]).stderr.trim(), 'refused exe');
    spawnSync('/bin/chmod', ['-N', tree]);
    assert.equal(me(['run', 'L1', 'env', work]).status, 0);
  }
});

test('stop: detached new-session env-cleared grandchild, TERM-ignoring child, forker and daemon spoof all end within 5 s; unrelated survive', { skip: skip() }, async () => {
  const other = spawn('/bin/sleep', ['30'], { stdio: 'ignore' });
  for (const m of ['sleep', 'detach', 'ignore-term', 'forker', 'spoof']) startTree(m);
  try {
    assert.ok(await until(() => ours().length >= 8), 'the synthetic trees run');
    const t0 = performance.now();
    const r = me(['stop', 'L1']);
    const ms = performance.now() - t0;
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^swept\t0\tstop$/m);
    assert.ok(ms <= 5_000, 'within 5 s: ' + ms);
    assert.deepEqual(ours(), [], 'nothing under the test root is left');
    assert.equal(other.exitCode, null, 'an unrelated process still runs');
  } finally { other.kill('SIGKILL'); }
});

test('kill: no grace period, no resume; TERM-ignoring and detached trees end at once (review H1 fallback)', { skip: skip() }, async () => {
  for (const m of ['detach', 'ignore-term']) startTree(m);
  assert.ok(await until(() => ours().length >= 3));
  const t0 = performance.now();
  const r = me(['kill', 'L5']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^swept\t0\tkill$/m);
  assert.ok(performance.now() - t0 < 1_000, 'no TERM wait');
  assert.deepEqual(ours(), []);
});

test('a sweep frozen by hostile same-uid code never claims success (review H1; the containment that denies such signals is T09)', { skip: skip() }, async () => {
  startTree('detach');
  assert.ok(await until(() => ours().length >= 2));
  const stopper = startTree('stopper');
  assert.ok(await until(() => ours().length >= 3));
  try {
    for (let i = 0; i < 3; i++) {
      const r = spawnSync(exe, ['kill', 'L6'], { env, encoding: 'utf8', timeout: 1_500, killSignal: 'SIGKILL' });
      if (/^swept\t0\t/m.test(r.stdout ?? '')) assert.deepEqual(ours(), [], 'a reported clean sweep is real');
    }
  } finally {
    process.kill(stopper.pid!, 'SIGKILL'); // the test process is outside the user: it can end the attacker, as the root fallback would
    for (let i = 0; i < 10 && ours().length; i++) spawnSync(exe, ['kill', 'L6'], { env, timeout: 3_000, killSignal: 'SIGKILL' });
  }
  assert.deepEqual(ours(), []);
});

test('two sweeps at once (watcher and stop) do not freeze each other (review M3)', { skip: skip() }, async () => {
  const w = spawn(exe, ['watch', 'L7'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  w.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  const done = new Promise<number | null>((r) => w.on('exit', (c) => r(c)));
  assert.ok(await until(() => out.includes('ready\n')));
  for (const m of ['detach', 'ignore-term', 'forker']) startTree(m);
  assert.ok(await until(() => ours().length >= 4));
  const s = spawn(exe, ['stop', 'L7'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let sout = '';
  s.stdout.on('data', (d: Buffer) => { sout += d.toString(); });
  const sdone = new Promise<number | null>((r) => s.on('exit', (c) => r(c)));
  w.stdin.write('S');
  const [wc, sc] = await Promise.race([Promise.all([done, sdone]), settle(8_000).then(() => [-1, -1])]);
  assert.ok(wc !== -1 && sc !== -1, 'both sweeps finished');
  assert.ok(/^swept\t0\t/m.test(out) || /^swept\t0\t/m.test(sout), out + sout);
  assert.deepEqual(ours(), []);
});

test('re-review A: an excused daemon survives a sweep running, never left frozen', { skip: skip() }, async () => {
  const d = spawn(daemonish, ['ignore-term', '30'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true }); // lives through TERM, like a daemon launchd keeps
  let said = '';
  d.stdout!.on('data', (b: Buffer) => { said += b.toString(); });
  startTree('sleep');
  try {
    assert.ok(await until(() => said.includes('ready\n') && ours().length >= 2), 'the stand-in ignores TERM before the sweep');
    for (const sub of ['stop', 'kill']) {
      const r = me([sub, 'L8']);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, new RegExp('^excused\\t' + d.pid + '$', 'm'));
      const left = ours();
      assert.equal(left.length, 1, left.join('|'));
      assert.ok(left[0]!.includes(' R ' + daemonish), 'running, not stopped: ' + left[0]);
    }
  } finally { d.kill('SIGKILL'); }
});

test('re-review E: the production build (uid sweep, __kill, mission-user check) compiles and links with scripts/build-mission-exec.sh flags', { skip: skip() }, () => {
  const r = spawnSync('/usr/bin/cc', ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-fstack-protector-strong', '-D_FORTIFY_SOURCE=2', '-o', path.join(root, 'mission-exec-prod'), SRC], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('V1M-T07: the launcher renders the claimed rules into the inline settings exactly as main does; the prompt arrives on stdin', { skip: skip() }, () => {
  const paths = ['src/a.ts', 'test/.config.ts'];
  const r = me(['run', 'L9', 'claude-fake', work, '00000000-0000-4000-8000-0000000000aa', ...paths], 'the prompt');
  assert.equal(r.status, 0, r.stderr);
  const args = r.stdout.split('\n').filter((l) => l.startsWith('arg=')).map((l) => l.slice(4));
  assert.equal(args[args.indexOf('--settings') + 1], renderSettings(paths));
  assert.ok(!args.includes('src/a.ts'), 'claimed paths never become free arguments');
  assert.ok(r.stdout.includes('stdin=the prompt\n'));
  const none = me(['run', 'L9', 'claude-fake', work, '00000000-0000-4000-8000-0000000000aa'], '');
  assert.equal(none.status, 0, none.stderr);
  assert.ok(none.stdout.includes('arg=' + renderSettings([]) + '\n'));
});

test('V1M-T07: unclaimable paths, too many paths, paths for a contract without rules, a hostile .claude or a home CLAUDE.md refuse', { skip: skip() }, () => {
  const S = '00000000-0000-4000-8000-0000000000aa';
  writeConf(['contract-user\tclaude-fake\txaibo-reviewer-']);
  assert.equal(me(['probe']).status, 0, 'V1M-T08: the contract-user line parses (the test build runs as the developer, so the account check is production-only)');
  writeConf(['contract-user\tclaude-fake\txaibo-reviewer-', 'contract-user\tclaude-fake\txaibo-reviewer-']);
  assert.equal(me(['probe']).stderr.trim(), 'refused config', 're-review: one contract-user line per contract');
  writeConf(['contract-user\tnope\txaibo-reviewer-']);
  assert.equal(me(['probe']).stderr.trim(), 'refused config', 'a contract-user line names a known contract');
  writeConf();
  for (const bad of [['index.ts'], ['a b.ts'], ['/etc/passwd'], ['a/../b.ts'], ['a(b).ts'], ['-x'], Array.from({ length: 513 }, (_, i) => 'd/f' + i + '.ts')])
    assert.equal(me(['run', 'L9', 'claude-fake', work, S, ...bad]).stderr.trim(), 'refused paths', bad.slice(0, 2).join(' '));
  assert.equal(me(['run', 'L9', 'env', work, 'src/a.ts']).stderr.trim(), 'refused usage');
  mkdirSync(path.join(work, '.claude'));
  writeFileSync(path.join(work, '.claude', 'settings.local.json'), '{"permissions":{"allow":["Bash"]}}');
  assert.equal(me(['run', 'L9', 'claude-fake', work, S, 'src/a.ts']).stderr.trim(), 'refused local-settings');
  rmSync(path.join(work, '.claude'), { recursive: true });
  symlinkSync(path.join(root, 'nowhere'), path.join(work, '.claude'));
  assert.equal(me(['run', 'L9', 'claude-fake', work, S, 'src/a.ts']).stderr.trim(), 'refused local-settings');
  rmSync(path.join(work, '.claude'));
  mkdirSync(path.join(root, 'home', '.claude'), { recursive: true });
  writeFileSync(path.join(root, 'home', '.claude', 'CLAUDE.md'), '@/etc/passwd\n');
  assert.equal(me(['run', 'L9', 'claude-fake', work, S, 'src/a.ts']).stderr.trim(), 'refused memory');
  rmSync(path.join(root, 'home', '.claude'), { recursive: true });
  mkdirSync(path.join(root, 'home', '.claude', 'rules'), { recursive: true });
  assert.equal(me(['run', 'L9', 'claude-fake', work, S, 'src/a.ts']).stderr.trim(), 'refused memory', 'code review F4: user-level rules');
  rmSync(path.join(root, 'home', '.claude'), { recursive: true });
  assert.equal(me(['run', 'L9', 'claude-fake', work, S, 'src/a.ts'], 'p').status, 0);
  writeConf(['contract	two	' + sha(tree) + '	' + tree + '	argv-stdin	{claimed-rules}{claimed-rules}']);
  assert.equal(me(['probe']).stderr.trim(), 'refused config', 'code review F3: one marker per contract');
  writeConf();
});

test('V1M-T17f5 (D-M-21 item 5): a second sandbox-exec or check-profile line refuses the config (one pin each, as verifierReady)', { skip: skip() }, () => {
  writeConf(['sandbox-exec' + T + tree + T + sha(tree)]);
  assert.equal(me(['clean', 'L13']).stderr.trim(), 'refused config', 'a duplicate sandbox-exec line');
  writeConf(['check-profile' + T + profileFile + T + sha(profileFile)]);
  assert.equal(me(['clean', 'L13']).stderr.trim(), 'refused config', 'a duplicate check-profile line');
  writeConf(['root' + T + path.join(root, 'elsewhere')]);
  assert.equal(me(['clean', 'L13']).stderr.trim(), 'refused config', 'code review 1: a duplicate root line');
  writeConf(['check-limits' + T + '1099511627776' + T + '86400']);
  assert.equal(me(['clean', 'L13']).stderr.trim(), 'refused config', 'code review 2: a duplicate check-limits line');
  writeConf();
  assert.equal(me(['clean', 'L13']).status, 0, 'one of each loads');
});

test('V1M-T17f5 (D-M-21 item 5) golden: the containment evidence run\'s parameter copy (checkParams) is exactly the launcher\'s check parameters', { skip: skip() }, () => {
  mkdirSync(path.join(missions, 'scratch'), { recursive: true });
  chmodSync(path.join(missions, 'scratch'), 0o1733);
  const name = 'b1c2d3e4f5a60718';
  const snapDir = path.join(missions, 'snapshots', name);
  mkdirSync(path.join(snapDir, 'src'), { recursive: true, mode: 0o750 });
  // code review 3: also a mission root deeper than the eight ANC parameters (truncation, not only padding)
  const deep = path.join(root, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9', 'missions.noindex');
  mkdirSync(path.join(deep, 'snapshots', name, 'src'), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(deep, 'scratch'), { recursive: true });
  chmodSync(deep, 0o700);
  chmodSync(path.join(deep, 'scratch'), 0o1733);
  for (const top of [missions, deep]) {
    writeConf([], { root: top });
    const r = me(['check', 'L12', 'unit', name]);
    assert.equal(r.status, 0, r.stderr);
    const args = r.stdout.split('\n').filter((l) => l.startsWith('arg=')).map((l) => l.slice(4));
    const want = checkParams({ root: top, snap: path.join(top, 'snapshots', name), scratch: path.join(top, 'scratch', 'L12'), exe: tree, execdir: bin });
    if (top === deep) assert.ok(top.split('/').filter(Boolean).length > 8, 'deeper than the eight ANC parameters');
    assert.deepEqual(args.slice(0, 3), [tree, '-f', profileFile]);
    assert.deepEqual(args.slice(3, 3 + want.length), want, top);
    assert.deepEqual(args.slice(3 + want.length), [tree, '--test', 'x.test.mjs'], 'nothing between the parameters and the check');
    assert.equal(me(['clean', 'L12']).status, 0);
  }
  writeConf();
});

test('V1M-T09: check builds sandbox-exec argv from config only: pinned profile, fixed snapshot and scratch paths, the check-cmd line', { skip: skip() }, () => {
  mkdirSync(path.join(missions, 'scratch'), { recursive: true });
  chmodSync(path.join(missions, 'scratch'), 0o1733); // the owner-installed sticky scratch parent (code review M-5)
  const name = 'a1b2c3d4e5f60718';
  const snapDir = path.join(missions, 'snapshots', name);
  mkdirSync(path.join(snapDir, 'src'), { recursive: true, mode: 0o750 });
  const r = me(['check', 'L10', 'unit', name]);
  assert.equal(r.status, 0, r.stderr);
  const args = r.stdout.split('\n').filter((l) => l.startsWith('arg=')).map((l) => l.slice(4));
  const scratchDir = path.join(missions, 'scratch', 'L10');
  assert.deepEqual(args.slice(1, 11), ['-f', profileFile, '-D', 'SNAPSHOT=' + snapDir, '-D', 'SCRATCH=' + scratchDir, '-D', 'EXE=' + tree, '-D', 'EXECDIR=' + bin]);
  assert.deepEqual(args.slice(-3), [tree, '--test', 'x.test.mjs'], 'the check-exe and the owner-installed check-cmd arguments only');
  assert.ok(args.includes('SNAPPARENT=' + path.join(missions, 'snapshots')) && args.includes('SCRATCHPARENT=' + path.join(missions, 'scratch')), 'code review M-2');
  assert.ok(r.stdout.includes('cwd=' + path.join(snapDir, 'src') + '\n'));
  const env = r.stdout.split('\n').filter((l) => l.startsWith('env=')).map((l) => l.slice(4)).sort();
  assert.deepEqual(env, ['HOME=' + scratchDir, 'LANG=C', 'PATH=/usr/bin:/bin', 'TMPDIR=' + scratchDir]);
  assert.ok(r.stdout.includes('stderr=merged\n') && !r.stderr.includes('stderr=merged'), 'XAIBO-PROD-651 (V1M-T15f review H1): the check\'s stderr reaches stdout (hold() ignores stderr)');
  for (const [a, why] of [[['check', 'L10', 'nope', name], 'contract'], [['check', 'L10', 'unit', 'BAD!'], 'snapshot'], [['check', 'L10', 'unit', 'ffffffffffffffff'], 'snapshot'], [['check', 'L10', 'unit', name, 'extra'], 'usage']] as [string[], string][])
    assert.equal(me(a).stderr.trim(), 'refused ' + why, a.join(' '));
  symlinkSync(root, path.join(missions, 'snapshots', 'ffffffffffffffff'));
  assert.equal(me(['check', 'L10', 'unit', 'ffffffffffffffff']).stderr.trim(), 'refused snapshot', 'a link is never a snapshot');
  assert.equal(me(['check', 'L10', 'unit', name]).stderr.trim(), 'refused scratch', 'code review L-1: a left-over scratch is never reused');
  writeFileSync(path.join(scratchDir, 'left.txt'), 'x');
  const c = me(['clean', 'L10']);
  assert.equal(c.status, 0, c.stderr);
  assert.ok(!existsSync(scratchDir), 'clean removes the lease scratch');
  chmodSync(path.join(missions, 'scratch'), 0o755);
  assert.equal(me(['check', 'L10', 'unit', name]).stderr.trim(), 'refused scratch', 'code review M-5: the parent must be the sticky one');
  chmodSync(path.join(missions, 'scratch'), 0o1733);
  writeConf(['check-exe\twide\t' + tree + '\t' + sha(tree) + '\t/', 'check-cmd\tw\twide\t.']);
  assert.equal(me(['check', 'L10', 'w', name]).stderr.trim(), 'refused exe', 'code review M-1: EXECDIR must be a root-owned folder holding the exe, never / or an ancestor of the mission root');
  writeConf();
});

test('watch: answers heartbeats, ignores TERM, and a stop request sweeps', { skip: skip() }, async () => {
  const w = spawn(exe, ['watch', 'L2'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  w.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  const done = new Promise<number | null>((r) => w.on('exit', (c) => r(c)));
  assert.ok(await until(() => out.includes('ready\n')), 'ready');
  startTree('detach');
  assert.ok(await until(() => ours().length >= 2));
  w.stdin.write('B');
  assert.ok(await until(() => out.includes('beat\n')), 'beat answered');
  w.kill('SIGTERM');
  await settle(100);
  w.stdin.write('B');
  assert.ok(await until(() => out.split('beat\n').length >= 3), 'still answering after TERM');
  w.stdin.write('S');
  assert.equal(await done, 0);
  assert.match(out, /^swept\t0\tstop$/m);
  assert.deepEqual(ours(), []);
});

test('watch: main closing the pipe (main died or quit) sweeps the user', { skip: skip() }, async () => {
  const w = spawn(exe, ['watch', 'L3'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  w.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  const done = new Promise<number | null>((r) => w.on('exit', (c) => r(c)));
  assert.ok(await until(() => out.includes('ready\n')));
  startTree('detach');
  startTree('ignore-term');
  assert.ok(await until(() => ours().length >= 3));
  w.stdin.end();
  assert.equal(await done, 0);
  assert.match(out, /^swept\t0\teof$/m);
  assert.deepEqual(ours(), []);
});

test('watch: a missing heartbeat (main hung or the pipe stalled) sweeps the user', { skip: skip() }, async () => {
  const w = spawn(exe, ['watch', 'L4'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  w.stdout.on('data', (d: Buffer) => { out += d.toString(); });
  const done = new Promise<number | null>((r) => w.on('exit', (c) => r(c)));
  assert.ok(await until(() => out.includes('ready\n')));
  startTree('sleep');
  assert.ok(await until(() => ours().length >= 1));
  assert.equal(await done, 0); // beat-timeout-ms 600 in the test config
  assert.match(out, /^swept\t0\tsilent$/m);
  assert.deepEqual(ours(), []);
  w.stdin.destroy();
});

test('XAIBO-PROD-666 ceiling launcherPids: a process list past MAX_PIDS is reported as overflow by probe and sweep, never dropped (test build -DMAX_PIDS=4)', { skip: skip() }, async () => {
  const small = path.join(root, 'mission-exec-small');
  const c = spawnSync('/usr/bin/cc', ['-std=c11', '-O1', '-Wall', '-Wextra', '-Werror', '-DXAIBO_TEST', '-DMAX_PIDS=4', '-o', small, SRC], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const ds = Array.from({ length: 6 }, () => spawn(daemonish, ['ignore-term', '30'], { stdio: 'ignore', detached: true })); // excused: never killed by the sweep
  try {
    assert.ok(await until(() => ours().filter((l) => l.includes(daemonish)).length >= 6), 'the excused processes run');
    const run = (args: string[]) => spawnSync(small, args, { encoding: 'utf8', env, cwd: root, timeout: 15_000, killSignal: 'SIGKILL' });
    const p = run(['probe']);
    assert.equal(p.status, 0, p.stderr);
    assert.ok(p.stdout.split('\n').includes('proc\t0\tforeign\toverflow'), p.stdout);
    const s = run(['kill', 'cleanup']);
    assert.ok(s.stdout.split('\n').includes('survivor\t0\toverflow'), s.stdout);
    assert.match(s.stdout, /^swept\t[1-9]\d*\tkill$/m);
    const normal = me(['probe']);
    assert.ok(!normal.stdout.includes('overflow'), 'the production bound lists them all');
  } finally { for (const d of ds) { try { process.kill(d.pid!, 'SIGKILL'); } catch { /* gone */ } } }
});
