// XAIBO-PROD-636 (V1M-T05; D-M-06 decisions 2, 3, 5, 8): the setup Xaibo shows the owner (commands only, never run by Xaibo)
// and the root-owned launcher config it drafts. The sudoers rule names only the mission users and the launcher; names and paths
// that could change a command or a config line are refused. Synthetic names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DS_USERS } from '../../src/main/missions/admission.ts';
import { CONFIG_PATH, LAUNCHER_PATH, MISSION_ROOT, emergencyStop, launcherConfig, setupCommands, sudoersRule } from '../../src/main/missions/setup.ts';

const P = { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] };

test('fixed locations: launcher and config in a root folder outside the home; the mission root ends in .noindex', () => {
  assert.equal(LAUNCHER_PATH, '/Library/Application Support/Xaibo/mission-exec');
  assert.equal(CONFIG_PATH, '/Library/Application Support/Xaibo/mission-exec.conf');
  assert.equal(MISSION_ROOT, '/Library/Application Support/Xaibo/missions.noindex');
});

test('the sudoers rule is exactly one narrow line', () => {
  assert.equal(sudoersRule('owner', P), 'owner ALL=(xaibo-author-1,xaibo-reviewer-1,xaibo-check-1) NOPASSWD: /Library/Application\\ Support/Xaibo/mission-exec');
  for (const bad of ['root', 'ow ner', 'a,b', 'x)ALL', '']) assert.throws(() => sudoersRule(bad, P), bad);
  assert.throws(() => sudoersRule('owner', { ...P, author: ['xaibo-reviewer-2'] }), 'a name must match its role');
  assert.throws(() => sudoersRule('owner', { ...P, check: ['xaibo-author-1'] }), 'roles never share a user');
});

test('setup commands: hidden non-admin users with private groups, deny lists, root-owned launcher, visudo-checked drop-in; removal too', () => {
  const s = setupCommands({ owner: 'owner', principals: P, resources: '/Applications/Xaibo.app/Contents/Resources', configDraft: '/tmp/xaibo-draft.conf' });
  const all = [...s.setup, ...s.removal].join('\n');
  for (const u of ['xaibo-author-1', 'xaibo-reviewer-1', 'xaibo-check-1']) {
    assert.ok(s.setup.some((c) => c.includes('dscl . -create ' + DS_USERS + u + ' UserShell /usr/bin/false')), u);
    assert.ok(s.setup.some((c) => c.includes('dscl . -create ' + DS_USERS + u + " Password '*'")), 'no password exists, so nobody can sign in as the user (review L)');
    assert.ok(!all.includes('-admin') && !all.includes('secureTokenOn') && !all.includes('openssl') && !all.includes('-addUser'), 'never admin, no secure token, no password on a command line');
    assert.ok(s.setup.some((c) => c.includes('-d ' + u + ' -t user _lpoperator')), 'review L: groups admission refuses are removed');
    assert.ok(s.setup.some((c) => c.includes('com.apple.sharepoint.group') && c.includes(u)));
    assert.ok(s.setup.some((c) => c.includes('dscl . -create ' + DS_USERS + u + ' IsHidden 1')));
    assert.ok(s.setup.some((c) => c.includes('/usr/lib/cron/cron.deny') && c.includes(u)));
    assert.ok(s.setup.some((c) => c.includes('/usr/lib/cron/at.deny') && c.includes(u)));
    assert.ok(s.removal.some((c) => c.includes('sysadminctl -deleteUser ' + u)));
  }
  assert.ok(s.setup.some((c) => c.includes("install -o root -g wheel -m 0755 '/Applications/Xaibo.app/Contents/Resources/bin/mission-exec' '/Library/Application Support/Xaibo/mission-exec'")));
  assert.ok(s.setup.some((c) => c.includes("install -o root -g wheel -m 0644 '/tmp/xaibo-draft.conf' '/Library/Application Support/Xaibo/mission-exec.conf'")));
  assert.ok(s.setup.some((c) => c.includes('visudo -cf')), 'the drop-in is syntax-checked before it is installed');
  assert.ok(s.setup.some((c) => c.includes('chmod 0440')));
  assert.ok(s.setup.some((c) => c.includes("mkdir -m 0700 '/Library/Application Support/Xaibo/missions.noindex'")));
  assert.throws(() => setupCommands({ owner: 'owner', principals: P, resources: "/x'y", configDraft: '/tmp/c' }), 'a quote in a path is refused');
});

test('launcher config: tab-separated lines; contracts carry exe hash and fixed argv; control characters refused', () => {
  const c = launcherConfig({ root: MISSION_ROOT, ownerPaths: ['/opt/fixture-home/owner', '/opt/fixture-home/owner/.claude'],
    contracts: [{ id: 'claude-author', sha256: 'a'.repeat(64), exe: '/usr/local/xaibo/claude', args: ['-p', '--session-id', '{session}'], env: ['DISABLE_AUTOUPDATER=1'] }],
    daemons: ['/usr/sbin/cfprefsd'], nproc: 256 });
  const lines = c.trim().split('\n');
  assert.ok(lines.includes('root\t' + MISSION_ROOT));
  assert.ok(lines.includes('owner-path\t1\t/opt/fixture-home/owner'));
  assert.ok(lines.includes('owner-path\t2\t/opt/fixture-home/owner/.claude'));
  assert.ok(lines.includes('contract\tclaude-author\t' + 'a'.repeat(64) + '\t/usr/local/xaibo/claude\t-p\t--session-id\t{session}'));
  assert.ok(lines.includes('env\tclaude-author\tDISABLE_AUTOUPDATER=1'));
  assert.ok(lines.includes('probe-cmd\tcrontab\t/usr/bin/crontab\t-l'));
  assert.ok(lines.includes('probe-cmd\tatq\t/usr/bin/atq'));
  assert.ok(lines.includes('probe-cmd\tlaunchd-user\t/bin/launchctl\tprint\tuser/{uid}'));
  assert.ok(lines.includes('probe-cmd\tlaunchd-gui\t/bin/launchctl\tprint\tgui/{uid}'));
  assert.ok(lines.includes('daemon\t/usr/sbin/cfprefsd'));
  assert.ok(lines.includes('nproc\t256'));
  assert.ok(!c.includes('test-root'), 'never in a production config');
  for (const bad of [{ args: ['a\tb'] }, { args: ['a\nb'] }, { exe: 'relative' }, { sha256: 'xyz' }, { id: 'a b' }])
    assert.throws(() => launcherConfig({ root: MISSION_ROOT, ownerPaths: [], contracts: [{ id: 'c', sha256: 'a'.repeat(64), exe: '/x', args: [], ...bad }], daemons: [], nproc: 256 }), JSON.stringify(bad));
  assert.throws(() => launcherConfig({ root: '/tmp/missions', ownerPaths: [], contracts: [], daemons: [], nproc: 256 }), 'the root must be a .noindex folder');
});

test('the root fallback the owner runs when containment fails: freeze then kill every process of the user', () => {
  assert.deepEqual(emergencyStop('xaibo-author-1'), ['sudo pkill -STOP -U xaibo-author-1', 'sudo pkill -KILL -U xaibo-author-1']);
  assert.throws(() => emergencyStop('owner'));
});

test('V1M-T08 re-review B-1: each contract names the users it runs as; the launcher config carries a contract-user line', () => {
  const c = launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [
    { id: 'claude-author', sha256: 'a'.repeat(64), exe: '/usr/local/xaibo/claude', args: [], user: 'xaibo-author-' },
    { id: 'claude-reviewer', sha256: 'a'.repeat(64), exe: '/usr/local/xaibo/claude', args: [], user: 'xaibo-reviewer-' }] });
  assert.ok(c.split('\n').includes('contract-user\tclaude-author\txaibo-author-'));
  assert.ok(c.split('\n').includes('contract-user\tclaude-reviewer\txaibo-reviewer-'));
  assert.throws(() => launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [{ id: 'c', sha256: 'a'.repeat(64), exe: '/x', args: [], user: 'owner' as 'xaibo-author-' }] }), 'only a mission user prefix');
});


test('XAIBO-PROD-651 (V1M-T15f): launcherConfig renders the check section after the contracts: sandbox-exec, profile, limits, check-exe (execdir = folder), check-cmd; bad ids, paths or limits refused', () => {
  const check = { sandboxExec: { path: '/usr/bin/sandbox-exec', sha256: 'a'.repeat(64) }, profile: { path: '/Library/Application Support/Xaibo/check.sb', sha256: 'b'.repeat(64) }, limits: { fsize: 1 << 30, cpu: 600 },
    exes: [{ id: 'c-ls', path: '/bin/ls', sha256: 'c'.repeat(64) }], cmds: [{ id: 'canary-run', exe: 'c-ls', cwd: '.', args: ['.'] }] };
  const c = launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [{ id: 'k', sha256: 'd'.repeat(64), exe: '/x', args: [] }], check });
  const lines = c.trimEnd().split('\n');
  const at = lines.indexOf('sandbox-exec\t/usr/bin/sandbox-exec\t' + 'a'.repeat(64));
  assert.ok(at > lines.findIndex((l) => l.startsWith('contract\tk\t')), 'after the contracts');
  assert.deepEqual(lines.slice(at, at + 5), ['sandbox-exec\t/usr/bin/sandbox-exec\t' + 'a'.repeat(64), 'check-profile\t/Library/Application Support/Xaibo/check.sb\t' + 'b'.repeat(64),
    'check-limits\t' + (1 << 30) + '\t600', 'check-exe\tc-ls\t/bin/ls\t' + 'c'.repeat(64) + '\t/bin', 'check-cmd\tcanary-run\tc-ls\t.\t.']);
  assert.ok(!launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [] }).includes('sandbox-exec'), 'optional');
  for (const bad of [{ exes: [{ id: 'bad id', path: '/bin/ls', sha256: 'c'.repeat(64) }] }, { exes: [{ id: 'e', path: 'ls', sha256: 'c'.repeat(64) }] }, { cmds: [{ id: 'k', exe: 'nope', cwd: '.', args: [] }] },
    { cmds: [{ id: 'k', exe: 'c-ls', cwd: '/abs', args: [] }] }, { cmds: [{ id: 'k', exe: 'c-ls', cwd: '.', args: ['a\tb'] }] }, { limits: { fsize: 1, cpu: 600 } }, { sandboxExec: { path: '/usr/bin/sandbox-exec', sha256: 'x' } }])
    assert.throws(() => launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [], check: { ...check, ...bad } as never }), JSON.stringify(bad));
});

test('XAIBO-PROD-651 (V1M-T15f): setupCommands installs the check profile root-owned and makes the owner scratch (1700 + add/search/delete ACE) and snapshots (0700 + inheritable read ACE) folders, with a search ACE on the root, for every check user (review L3, L4)', () => {
  const s = setupCommands({ owner: 'owner', principals: P, resources: '/Applications/Xaibo.app/Contents/Resources', configDraft: '/tmp/xaibo-draft.conf', profileDraft: '/tmp/check.sb.draft' });
  const all = s.setup.join('\n');
  assert.ok(all.includes("sudo install -o root -g wheel -m 0644 '/tmp/check.sb.draft' '/Library/Application Support/Xaibo/check.sb'"));
  assert.ok(all.includes("mkdir -p '" + MISSION_ROOT + "/scratch' && chmod 1700 '" + MISSION_ROOT + "/scratch'"));
  assert.ok(all.includes("mkdir -p '" + MISSION_ROOT + "/snapshots' && chmod 0700 '" + MISSION_ROOT + "/snapshots'"));
  for (const u of P.check) {
    assert.ok(all.includes("chmod +a 'user:" + u + " allow add_subdirectory,search,delete_child' '" + MISSION_ROOT + "/scratch'"));
    assert.ok(all.includes("chmod +a 'user:" + u + " allow list,search,readattr,readextattr,readsecurity,read,file_inherit,directory_inherit' '" + MISSION_ROOT + "/snapshots'"));
    assert.ok(all.includes("chmod +a 'user:" + u + " allow search' '" + MISSION_ROOT + "'"));
  }
  assert.ok(s.setup.findIndex((l) => l.includes('/snapshots')) > s.setup.findIndex((l) => l.includes('sudo mkdir -m 0700 ' + "'" + MISSION_ROOT)), 'after the mission root exists');
  assert.ok(!setupCommands({ owner: 'owner', principals: P, resources: '/r', configDraft: '/tmp/c' }).setup.join('\n').includes('check.sb'), 'optional');
});
