// XAIBO-PROD-636 (V1M-T05; owner-approved design .handoff/v1m-t05-design.md, D-M-06): admission of the owner-made execution
// setup. Main only CHECKS what the owner provisioned and refuses dispatch when anything is off: each user exists, is hidden,
// non-admin, outside staff, with a private group, /usr/bin/false shell and a private home; roles never share a user; the launcher
// is root-owned with its pinned hash; the sudo rule is narrow (only the launcher, never root); the probe run as the user sees no
// owner path, only allowed groups and no persistence; no process of the user is alive except allowlisted daemons; the mission
// root is the owner's private .noindex folder; no mission user has an ACE on an owner path. Synthetic command outputs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { admit, parseProbe, parseRecord, serviceLabels, DS_USERS, MAX_AUTHOR_SLOTS, type AdmissionSetup } from '../../src/main/missions/admission.ts';

const L = '/Library/Application Support/Xaibo/mission-exec';
const ROOT = '/Library/Application Support/Xaibo/missions.noindex';
const BYTES = Buffer.from('synthetic launcher bytes');
const HASH = createHash('sha256').update(BYTES).digest('hex');
const USERS = { 'xaibo-author-1': 601, 'xaibo-reviewer-1': 602, 'xaibo-check-1': 603 } as Record<string, number>;
const OWNER_PATHS = ['/opt/fixture-home/owner', '/opt/fixture-home/owner/.claude', '/opt/fixture-home/owner/src/repo'];

const setup = (over: Partial<AdmissionSetup> = {}): AdmissionSetup => ({
  principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] },
  ownerUid: 501, launcher: L, launcherSha256: HASH, missionRoot: ROOT, ownerPaths: OWNER_PATHS,
  services: ['com.apple.cfprefsd.xpc.agent'], ...over,
});

const section = (name: string, exit: number, body: string) => 'section\t' + name + '\t' + exit + '\t' + Buffer.byteLength(body) + '\n' + body + '\n';
const probeOut = (uid: number, o: { groups?: string; paths?: string[]; crontab?: string; cronExit?: number; atq?: string; atqExit?: number; launchd?: string; umask?: string; procs?: string } = {}) =>
  'uid=' + uid + '\ngid=' + uid + '\ngroups=' + (o.groups ?? uid + ',12,61') + '\numask=' + (o.umask ?? '0077') + '\n' +
  (o.paths ?? ['unreadable', 'unreadable', 'unreadable']).map((s, i) => 'path\t' + (i + 1) + '\t' + s + '\n').join('') +
  (o.procs ?? 'proc\t321\texcused\t/usr/sbin/cfprefsd\n') +
  section('crontab', o.cronExit ?? (o.crontab === undefined ? 1 : 0), o.crontab ?? 'crontab: no crontab for user\n') + section('atq', o.atqExit ?? 0, o.atq ?? '') +
  section('launchd-user', 0, o.launchd ?? 'user/' + uid + ' = {\n\tservices = {\n\t\t0\t-\tcom.apple.cfprefsd.xpc.agent\n\t}\n}\n') +
  section('launchd-gui', 113, 'Could not find domain for user gui: ' + uid + '\n');

type World = { cmd: Map<string, { code: number | null; stdout: string } | null>; fs: Map<string, { uid: number; mode: number; kind: 'dir' | 'file' | 'link' }>; bytes: Buffer; acl: Map<string, string> };
function world(): World {
  const cmd = new Map<string, { code: number | null; stdout: string } | null>();
  const fs = new Map<string, { uid: number; mode: number; kind: 'dir' | 'file' | 'link' }>();
  for (const [u, id] of Object.entries(USERS)) {
    cmd.set('/usr/bin/dscl . -read ' + DS_USERS + u + ' UniqueID PrimaryGroupID UserShell NFSHomeDirectory IsHidden',
      { code: 0, stdout: 'IsHidden: 1\nNFSHomeDirectory: /opt/fixture-home/' + u + '\nPrimaryGroupID: ' + id + '\nUniqueID: ' + id + '\nUserShell: /usr/bin/false\n' });
    cmd.set('/usr/bin/dscl . -read /Groups/' + u + ' PrimaryGroupID GroupMembership', { code: 0, stdout: 'PrimaryGroupID: ' + id + '\n' });
    for (const g of ['admin', 'staff']) cmd.set('/usr/sbin/dsmemberutil checkmembership -U ' + u + ' -G ' + g, { code: 0, stdout: 'user is not a member of the group\n' });
    cmd.set('/usr/bin/sudo -n -u ' + u + ' ' + L + ' probe', { code: 0, stdout: probeOut(id) });
    cmd.set('/usr/bin/sudo -n -u ' + u + ' /usr/bin/true', { code: 1, stdout: 'sudo: a password is required\n' });
    cmd.set('/bin/ps -U ' + id + ' -o pid=,ppid=,comm=', { code: 0, stdout: '  321     1 /usr/sbin/cfprefsd\n' });
    fs.set('/opt/fixture-home/' + u, { uid: id, mode: 0o40700, kind: 'dir' });
  }
  cmd.set('/usr/bin/sudo -n -u root ' + L + ' probe', { code: 1, stdout: 'sudo: a password is required\n' });
  fs.set(L, { uid: 0, mode: 0o100755, kind: 'file' });
  fs.set('/Library/Application Support/Xaibo', { uid: 0, mode: 0o40755, kind: 'dir' });
  fs.set('/Library/Application Support', { uid: 0, mode: 0o40755, kind: 'dir' });
  fs.set('/Library', { uid: 0, mode: 0o41775 & ~0o020, kind: 'dir' });
  fs.set('/', { uid: 0, mode: 0o40755, kind: 'dir' });
  fs.set(ROOT, { uid: 501, mode: 0o40700, kind: 'dir' });
  return { cmd, fs, bytes: BYTES, acl: new Map([['/opt/fixture-home', ' 0: group:everyone deny delete\n']]) };
}
const deps = (w: World) => ({
  run: async (file: string, args: readonly string[]) => {
    const k = [file, ...args].join(' ');
    if (file === '/bin/ls') { const p = String(args[args.length - 1]); return { code: 0, stdout: Buffer.from('drwxr-x---  10 owner  staff  320 Nov 28 10:00 ' + p + '\n' + (w.acl.get(p) ?? '')) }; }
    if (!w.cmd.has(k)) throw new Error('unexpected command: ' + k);
    const r = w.cmd.get(k)!;
    return r && { code: r.code, stdout: Buffer.from(r.stdout) };
  },
  lstat: (p: string) => { const s = w.fs.get(p); return s ? { uid: s.uid, mode: s.mode, isDirectory: () => s.kind === 'dir', isFile: () => s.kind === 'file', isSymbolicLink: () => s.kind === 'link' } : null; },
  read: (p: string) => (p === L ? w.bytes : null),
});
const codes = (r: Awaited<ReturnType<typeof admit>>, user?: string) => r.problems.filter((p) => p.user === user).map((p) => p.code).sort();

test('parsers: dscl records and the probe output, sections by byte length', () => {
  const rec = parseRecord('UniqueID: 601\nUserShell: /usr/bin/false\nNFSHomeDirectory:\n /opt/fixture-home/x y\n');
  assert.equal(rec.get('UniqueID'), '601');
  assert.equal(rec.get('NFSHomeDirectory'), '/opt/fixture-home/x y');
  const p = parseProbe(probeOut(601, { atq: 'é\n' }));
  assert.ok(p);
  assert.equal(p.uid, 601);
  assert.deepEqual(p.groups, [601, 12, 61]);
  assert.deepEqual([...p.paths.values()], ['unreadable', 'unreadable', 'unreadable']);
  assert.equal(p.sections.get('atq')?.body, 'é\n');
  assert.equal(parseProbe('uid=x\n'), null);
  assert.equal(parseProbe(probeOut(601).replace('\t0\t0\n', '\t0\t999\n')), null, 'a section longer than the output is malformed');
});

test('a correct setup admits one author slot (initial cap), the reviewer and the check principal', async () => {
  const r = await admit(setup(), deps(world()));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.admission, { authorSlots: 1, reviewerPrincipal: true, checkPrincipal: true, verified: [] });
  assert.equal(MAX_AUTHOR_SLOTS, 1);
  const two = world();
  two.cmd.set('/usr/bin/dscl . -read ' + DS_USERS + 'xaibo-author-2 UniqueID PrimaryGroupID UserShell NFSHomeDirectory IsHidden', { code: 0, stdout: 'IsHidden: 1\nNFSHomeDirectory: /opt/fixture-home/xaibo-author-2\nPrimaryGroupID: 604\nUniqueID: 604\nUserShell: /usr/bin/false\n' });
  for (const [k, v] of [...two.cmd]) if (k.includes('xaibo-author-1') || k.includes('-U 601 ')) two.cmd.set(k.replace('xaibo-author-1', 'xaibo-author-2').replace('-U 601 ', '-U 604 ').replace('/Groups/xaibo-author-1', '/Groups/xaibo-author-2'), v && { code: v.code, stdout: v.stdout.replaceAll('601', '604').replaceAll('xaibo-author-1', 'xaibo-author-2') });
  two.fs.set('/opt/fixture-home/xaibo-author-2', { uid: 604, mode: 0o40700, kind: 'dir' });
  const r2 = await admit(setup({ principals: { author: ['xaibo-author-1', 'xaibo-author-2'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] } }), deps(two));
  assert.deepEqual(r2.problems, []);
  assert.equal(r2.admission.authorSlots, 1, 'D-M-04: the initial worker cap stays 1 whatever is provisioned');
});

test('per-user refusals exclude only that user', async () => {
  const A = 'xaibo-author-1';
  const rec = '/usr/bin/dscl . -read ' + DS_USERS + A + ' UniqueID PrimaryGroupID UserShell NFSHomeDirectory IsHidden';
  const base = 'IsHidden: 1\nNFSHomeDirectory: /opt/fixture-home/' + A + '\nPrimaryGroupID: 601\nUniqueID: 601\nUserShell: /usr/bin/false\n';
  const probe = '/usr/bin/sudo -n -u ' + A + ' ' + L + ' probe';
  const cases: [string, (w: World) => void, string][] = [
    ['missing', (w) => w.cmd.set(rec, { code: 56, stdout: '<dscl_cmd> DS Error: -14136 (eDSRecordNotFound)\n' }), 'missing-user'],
    ['low uid', (w) => w.cmd.set(rec, { code: 0, stdout: base.replace('UniqueID: 601', 'UniqueID: 499') }), 'uid'],
    ['shell', (w) => w.cmd.set(rec, { code: 0, stdout: base.replace('/usr/bin/false', '/bin/zsh') }), 'shell'],
    ['not hidden', (w) => w.cmd.set(rec, { code: 0, stdout: base.replace('IsHidden: 1\n', '') }), 'hidden'],
    ['staff primary', (w) => w.cmd.set(rec, { code: 0, stdout: base.replace('PrimaryGroupID: 601', 'PrimaryGroupID: 20') }), 'group'],
    ['shared group', (w) => w.cmd.set('/usr/bin/dscl . -read /Groups/' + A + ' PrimaryGroupID GroupMembership', { code: 0, stdout: 'GroupMembership: ' + A + ' owner\nPrimaryGroupID: 601\n' }), 'group'],
    ['admin', (w) => w.cmd.set('/usr/sbin/dsmemberutil checkmembership -U ' + A + ' -G admin', { code: 0, stdout: 'user is a member of the group\n' }), 'admin'],
    ['staff', (w) => w.cmd.set('/usr/sbin/dsmemberutil checkmembership -U ' + A + ' -G staff', { code: 0, stdout: 'user is a member of the group\n' }), 'staff'],
    ['home mode', (w) => w.fs.set('/opt/fixture-home/' + A, { uid: 601, mode: 0o40755, kind: 'dir' }), 'home'],
    ['home owner', (w) => w.fs.set('/opt/fixture-home/' + A, { uid: 501, mode: 0o40700, kind: 'dir' }), 'home'],
    ['broad sudo', (w) => w.cmd.set('/usr/bin/sudo -n -u ' + A + ' /usr/bin/true', { code: 0, stdout: '' }), 'sudo-broad'],
    ['no rule', (w) => w.cmd.set(probe, { code: 1, stdout: 'sudo: a password is required\n' }), 'probe'],
    ['probe garbage', (w) => w.cmd.set(probe, { code: 0, stdout: 'hello\n' }), 'probe'],
    ['probe uid', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(777) }), 'probe-uid'],
    ['owner readable', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { paths: ['unreadable', 'readable', 'unreadable'] }) }), 'owner-readable'],
    ['path missing', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { paths: ['unreadable', 'unreadable'] }) }), 'probe'],
    ['groups', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { groups: '601,12,61,80' }) }), 'groups'],
    ['umask', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { umask: '0022' }) }), 'probe'],
    ['crontab', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { crontab: '* * * * * /tmp/x\n' }) }), 'persistence'],
    ['atq', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { atq: '1\tThu Nov 28 10:00:00 2026\n' }) }), 'persistence'],
    ['launch agent', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { launchd: 'user/601 = {\n\tservices = {\n\t\t0\t-\tcom.apple.x\n\t\t44\t-\tevil.agent\n\t}\n}\n' }) }), 'persistence'],
    ['contaminated', (w) => w.cmd.set('/bin/ps -U 601 -o pid=,ppid=,comm=', { code: 0, stdout: '  321     1 /usr/sbin/cfprefsd\n  400   399 /bin/sleep\n' }), 'contaminated'],
    ['daemon spoof by ps text (review H5)', (w) => { w.cmd.set('/bin/ps -U 601 -o pid=,ppid=,comm=', { code: 0, stdout: '  555     1 /usr/sbin/cfprefsd\n' }); w.cmd.set(probe, { code: 0, stdout: probeOut(601, { procs: 'proc\t555\tforeign\t/tmp/payload\n' }) }); }, 'contaminated'],
    ['a pid ps sees that the probe does not excuse', (w) => w.cmd.set('/bin/ps -U 601 -o pid=,ppid=,comm=', { code: 0, stdout: '  321     1 /usr/sbin/cfprefsd\n  777     1 /usr/libexec/trustd\n' }), 'contaminated'],
    ['probe sees a foreign process', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { procs: 'proc\t321\texcused\t/usr/sbin/cfprefsd\nproc\t400\tforeign\t/bin/sleep\n' }) }), 'contaminated'],
    ['a service outside the clean baseline (review H3)', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { launchd: 'user/601 = {\n\tservices = {\n\t\t0\t-\tcom.apple.cfprefsd.xpc.agent\n\t\t9\t-\tcom.apple.lookalike\n\t}\n}\n' }) }), 'persistence'],
    ['probe proc line malformed', (w) => w.cmd.set(probe, { code: 0, stdout: probeOut(601, { procs: 'proc\tx\texcused\t/a\n' }) }), 'probe'],
    ['observation failed', (w) => w.cmd.set('/bin/ps -U 601 -o pid=,ppid=,comm=', null), 'unavailable'],
    ['ps garbage', (w) => w.cmd.set('/bin/ps -U 601 -o pid=,ppid=,comm=', { code: 0, stdout: 'garbage\n' }), 'unavailable'],
  ];
  for (const [name, mut, want] of cases) {
    const w = world();
    mut(w);
    const r = await admit(setup(), deps(w));
    assert.ok(codes(r, A).includes(want), name + ': ' + JSON.stringify(r.problems));
    assert.equal(r.admission.authorSlots, 0, name);
    assert.equal(r.admission.reviewerPrincipal, true, name + ': other users stay admitted');
    assert.equal(r.admission.checkPrincipal, true, name);
  }
});

test('roles never share a user; names must match their role', async () => {
  const r = await admit(setup({ principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-author-1'], check: ['xaibo-check-1'] } }), deps(world()));
  assert.ok(codes(r, 'xaibo-author-1').includes('overlap'));
  assert.deepEqual([r.admission.authorSlots, r.admission.reviewerPrincipal], [0, false]);
  const n = await admit(setup({ principals: { author: ['xaibo-check-1'], reviewer: ['xaibo-reviewer-1'], check: ['owner'] } }), deps(world()));
  assert.ok(codes(n, 'xaibo-check-1').includes('name'));
  assert.ok(codes(n, 'owner').includes('name'));
  assert.deepEqual([n.admission.authorSlots, n.admission.checkPrincipal], [0, false]);
  const dup = world();
  dup.cmd.set('/usr/bin/dscl . -read ' + DS_USERS + 'xaibo-check-1 UniqueID PrimaryGroupID UserShell NFSHomeDirectory IsHidden', { code: 0, stdout: 'IsHidden: 1\nNFSHomeDirectory: /opt/fixture-home/xaibo-check-1\nPrimaryGroupID: 603\nUniqueID: 602\nUserShell: /usr/bin/false\n' });
  const d = await admit(setup(), deps(dup));
  assert.ok(codes(d, 'xaibo-check-1').includes('uid'), 'two users with one uid are one principal');
  assert.equal(d.admission.checkPrincipal, false);
});

test('global refusals disable every slot: launcher identity, root sudo, mission root, owner-path ACEs', async () => {
  const cases: [string, (w: World) => void, string][] = [
    ['launcher hash', (w) => { w.bytes = Buffer.from('changed'); }, 'launcher-hash'],
    ['launcher owner', (w) => w.fs.set(L, { uid: 501, mode: 0o100755, kind: 'file' }), 'launcher-owner'],
    ['launcher writable', (w) => w.fs.set(L, { uid: 0, mode: 0o100775, kind: 'file' }), 'launcher-owner'],
    ['launcher link', (w) => w.fs.set(L, { uid: 0, mode: 0o120755, kind: 'link' }), 'launcher-owner'],
    ['launcher missing', (w) => w.fs.delete(L), 'launcher-owner'],
    ['parent owner', (w) => w.fs.set('/Library/Application Support/Xaibo', { uid: 501, mode: 0o40755, kind: 'dir' }), 'launcher-parent'],
    ['parent writable', (w) => w.fs.set('/Library/Application Support/Xaibo', { uid: 0, mode: 0o40777, kind: 'dir' }), 'launcher-parent'],
    ['root sudo', (w) => w.cmd.set('/usr/bin/sudo -n -u root ' + L + ' probe', { code: 0, stdout: probeOut(0) }), 'sudo-root'],
    ['root reached, launcher refused it (review M1)', (w) => w.cmd.set('/usr/bin/sudo -n -u root ' + L + ' probe', { code: 2, stdout: 'refused root\n' }), 'sudo-root'],
    ['launcher ACL (review L)', (w) => w.acl.set('/Library/Application Support/Xaibo', ' 0: group:everyone allow add_file\n'), 'launcher-parent'],
    ['owner path open to everyone (review L)', (w) => w.acl.set('/opt/fixture-home/owner', ' 0: group:everyone allow list,search\n'), 'acl'],
    ['root owner', (w) => w.fs.set(ROOT, { uid: 0, mode: 0o40700, kind: 'dir' }), 'root-owner'],
    ['root mode', (w) => w.fs.set(ROOT, { uid: 501, mode: 0o40755, kind: 'dir' }), 'root-mode'],
    ['root missing', (w) => w.fs.delete(ROOT), 'root-owner'],
  ];
  for (const [name, mut, want] of cases) {
    const w = world();
    mut(w);
    const r = await admit(setup(), deps(w));
    assert.ok(codes(r).includes(want), name + ': ' + JSON.stringify(r.problems));
    assert.deepEqual(r.admission, { authorSlots: 0, reviewerPrincipal: false, checkPrincipal: false, verified: [] }, name);
  }
  const noIndex = await admit(setup({ missionRoot: '/Library/Application Support/Xaibo/missions' }), deps(world()));
  assert.ok(codes(noIndex).includes('root-noindex'));
  const acl = world();
  acl.acl.set('/opt/fixture-home/owner', ' 0: user:xaibo-reviewer-1 allow list,search\n');
  const ra = await admit(setup(), deps(acl));
  assert.ok(codes(ra).includes('acl'), JSON.stringify(ra.problems));
  assert.equal(ra.admission.reviewerPrincipal, false);
  assert.ok(codes(await admit(setup({ services: [] }), deps(world()))).includes('baseline'), 'no clean services baseline captured yet');
});

test('review H4: the setup\'s own cron/at deny lists read as clean, not as persistence', async () => {
  const w = world();
  const p = '/usr/bin/sudo -n -u xaibo-author-1 ' + L + ' probe';
  w.cmd.set(p, { code: 0, stdout: probeOut(601, { crontab: 'crontab: you (xaibo-author-1) are not allowed to use this program\n', cronExit: 1, atq: 'atq: you do not have permission to use this program\n', atqExit: 1 }) });
  const r = await admit(setup(), deps(w));
  assert.deepEqual(r.problems, []);
  w.cmd.set(p, { code: 0, stdout: probeOut(601, { crontab: 'crontab: you (xaibo-author-1) are not allowed to use this program\n* * * * * x\n', cronExit: 1 }) });
  assert.ok(codes(await admit(setup(), deps(w)), 'xaibo-author-1').includes('persistence'), 'extra output is not the deny message');
});

test('a leased user is busy by design: its processes are not contamination (review L)', async () => {
  const w = world();
  w.cmd.set('/bin/ps -U 601 -o pid=,ppid=,comm=', { code: 0, stdout: '  400   399 /usr/local/bin/claude\n' });
  w.cmd.set('/usr/bin/sudo -n -u xaibo-author-1 ' + L + ' probe', { code: 0, stdout: probeOut(601, { procs: 'proc\t400\tforeign\t/usr/local/bin/claude\n' }) });
  assert.ok(codes(await admit(setup(), deps(w)), 'xaibo-author-1').includes('contaminated'));
  const r = await admit(setup({ leased: ['xaibo-author-1'] }), deps(w));
  assert.deepEqual(r.problems, []);
  assert.equal(r.admission.authorSlots, 1);
});

test('serviceLabels: the baseline the owner confirms after provisioning, only when every label is Apple\'s', () => {
  const p = parseProbe(probeOut(601));
  assert.ok(p);
  assert.deepEqual(serviceLabels(p), ['com.apple.cfprefsd.xpc.agent']);
  const bad = parseProbe(probeOut(601, { launchd: 'user/601 = {\n\tservices = {\n\t\t0\t-\tevil.agent\n\t}\n}\n' }));
  assert.equal(serviceLabels(bad!), null);
});
