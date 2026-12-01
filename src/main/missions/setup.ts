// XAIBO-PROD-636 (V1M-T05; owner-approved design .handoff/v1m-t05-design.md §1, D-M-06 decisions 2, 3, 5 and 8): the one-time
// setup Xaibo SHOWS the owner (commands only; Xaibo never runs them, never holds a password and never configures privileges) and
// the root-owned launcher config it drafts for the owner to install. admission.ts then checks the result. Every name and path is
// validated so a printed command or a config line cannot be changed by its inputs.
import path from 'node:path';
import { DS_USERS, NAME, ROLES, type Principals } from './admission.ts';

export const XAIBO_SUPPORT = '/Library/Application Support/Xaibo';
export const LAUNCHER_PATH = XAIBO_SUPPORT + '/mission-exec';
export const CONFIG_PATH = XAIBO_SUPPORT + '/mission-exec.conf';
export const MISSION_ROOT = XAIBO_SUPPORT + '/missions.noindex';
export const SUDOERS_FILE = '/etc/sudoers.d/xaibo-missions';
/** XAIBO-PROD-651 (V1M-T15f): the verifier's check contract. The profile (containment.ts PROFILE) is installed root-owned beside the
 *  launcher; sandbox-exec and the canary tools are macOS system binaries pinned by hash. */
export const CHECK_PROFILE = XAIBO_SUPPORT + '/check.sb';
export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
export const CHECK_TOOLS = { ls: '/bin/ls', mktemp: '/usr/bin/mktemp' } as const;
/** ponytail: fixed per-check file size and CPU limits; T17 measures them under the declared workload. */
export const CHECK_LIMITS = { fsize: 1 << 30, cpu: 600 } as const;
/** Review H1: canary-run must run; canary-write (an unplantable temp name) and canary-read must be denied by the sandbox. */
export const CANARY_CMDS = [
  { id: 'canary-run', exe: 'c-ls', cwd: '.', args: ['.'] },
  { id: 'canary-write', exe: 'c-mktemp', cwd: '.', args: ['/private/tmp/xaibo-canary.XXXXXXXX'] }, // privacy-scan:allow the fixed macOS temp folder, never a home
  { id: 'canary-read', exe: 'c-ls', cwd: '.', args: ['/Users'] }, // privacy-scan:allow the fixed macOS users folder, never a home
];
/** launchd's per-user daemons seen in S18; the launcher also requires launchd as parent and a platform signature. */
export const DEFAULT_DAEMONS = ['/usr/sbin/distnoted', '/usr/sbin/cfprefsd', '/usr/libexec/secd', '/usr/libexec/trustd', '/usr/libexec/lsd'];

const OWNER = /^[a-z_][a-z0-9_.-]{0,31}$/;
const SAFE_PATH = /^\/[^'\x00-\x1f\x7f]*$/;
const fail = (what: string): never => { throw new Error('setup: invalid ' + what); };

function users(p: Principals): string[] {
  const all = ROLES.flatMap((r) => (p[r] ?? []).map((u) => (NAME[r].test(u) ? u : fail('name ' + r))));
  if (!all.length || new Set(all).size !== all.length) fail('principals');
  return all;
}
const owner = (o: string) => (OWNER.test(o) && o !== 'root' ? o : fail('owner'));
const safe = (p: string) => (SAFE_PATH.test(p) ? p : fail('path'));
const q = (p: string) => "'" + safe(p) + "'";

/** Exactly one narrow line: the owner may run only the launcher, only as the mission users, never as root. */
export function sudoersRule(o: string, p: Principals): string {
  return owner(o) + ' ALL=(' + users(p).join(',') + ') NOPASSWD: ' + LAUNCHER_PATH.replaceAll(' ', '\\ ');
}

export function setupCommands(o: { owner: string; principals: Principals; resources: string; configDraft: string; claude?: { source: string; target: string }; profileDraft?: string }): { setup: string[]; removal: string[] } {
  const all = users(o.principals);
  const rule = sudoersRule(o.owner, o.principals);
  const setup: string[] = [];
  const removal: string[] = [];
  for (const u of all) {
    const home = DS_USERS + u;
    setup.push(
      // created with dscl and no password at all ('*'): nobody can sign in as the user, no password ever appears on a command
      // line, no admin and no secure token (review L14, code review L). One free id serves as uid and private gid.
      'N=$(( $( (dscl . -list ' + DS_USERS.slice(0, -1) + ' UniqueID; dscl . -list /Groups PrimaryGroupID) | awk ' + "'$2>m{m=$2} END{print (m<600?600:m)}'" + ') + 1 )) && ' +
        'sudo dseditgroup -o create -i "$N" -r ' + "'Xaibo " + u + "' " + u + ' && sudo dscl . -create ' + home + ' && sudo dscl . -create ' + home + ' UniqueID "$N"' +
        ' && sudo dscl . -create ' + home + ' PrimaryGroupID "$N"',
      'sudo dscl . -create ' + home + ' UserShell /usr/bin/false',
      'sudo dscl . -create ' + home + ' NFSHomeDirectory ' + home,
      'sudo dscl . -create ' + home + " RealName 'Xaibo " + u + "'",
      'sudo dscl . -create ' + home + " Password '*'",
      'sudo dscl . -create ' + home + ' IsHidden 1',
      'sudo createhomedir -c -u ' + u,
      'sudo chown -R ' + u + ':' + u + ' ' + home + ' && sudo chmod 700 ' + home,
      // groups admission refuses (review M7): remote login, printing, file sharing
      'sudo dseditgroup -o edit -d ' + u + ' -t user com.apple.access_ssh 2>/dev/null; true',
      'sudo dseditgroup -o edit -d ' + u + ' -t user _lpoperator 2>/dev/null; true',
      'for g in $(dscl . -list /Groups | grep ' + "'^com.apple.sharepoint.group'" + '); do sudo dseditgroup -o edit -d ' + u + ' -t user "$g" 2>/dev/null; done; true',
      'echo ' + u + ' | sudo tee -a /usr/lib/cron/cron.deny >/dev/null',
      'echo ' + u + ' | sudo tee -a /usr/lib/cron/at.deny >/dev/null',
    );
    removal.push('sudo sysadminctl -deleteUser ' + u, 'sudo dseditgroup -o delete ' + u, "sudo sed -i '' '/^" + u + "$/d' /usr/lib/cron/cron.deny /usr/lib/cron/at.deny");
  }
  setup.push(
    'sudo mkdir -p ' + q(XAIBO_SUPPORT),
    'sudo install -o root -g wheel -m 0755 ' + q(o.resources + '/bin/mission-exec') + ' ' + q(LAUNCHER_PATH),
    'sudo install -o root -g wheel -m 0644 ' + q(o.configDraft) + ' ' + q(CONFIG_PATH),
    // XAIBO-PROD-650 (V1M-T15e review 1): the launcher runs only root-owned executables, so the pinned Claude binary is installed too
    ...(o.claude ? ['sudo mkdir -p ' + q(path.dirname(o.claude.target)), 'sudo install -o root -g wheel -m 0755 ' + q(o.claude.source) + ' ' + q(o.claude.target)] : []),
    'sudo mkdir -m 0700 ' + q(MISSION_ROOT) + ' && sudo chown ' + owner(o.owner) + ' ' + q(MISSION_ROOT),
    // XAIBO-PROD-651 (V1M-T15f review L3/L4): the check profile; the owner's scratch parent (sticky, only check users may add and remove
    // their lease folders) and snapshots folder (frozen snapshots inherit one read ACE per check user); check users may traverse the root
    ...(o.profileDraft ? [
      'sudo install -o root -g wheel -m 0644 ' + q(o.profileDraft) + ' ' + q(CHECK_PROFILE),
      'mkdir -p ' + q(MISSION_ROOT + '/scratch') + ' && chmod 1700 ' + q(MISSION_ROOT + '/scratch'),
      'mkdir -p ' + q(MISSION_ROOT + '/snapshots') + ' && chmod 0700 ' + q(MISSION_ROOT + '/snapshots'),
      ...(o.principals.check ?? []).filter((u) => NAME.check.test(u)).flatMap((u) => [
        "chmod +a 'user:" + u + " allow search' " + q(MISSION_ROOT),
        "chmod +a 'user:" + u + " allow add_subdirectory,search,delete_child' " + q(MISSION_ROOT + '/scratch'),
        "chmod +a 'user:" + u + " allow list,search,readattr,readextattr,readsecurity,read,file_inherit,directory_inherit' " + q(MISSION_ROOT + '/snapshots'),
      ]),
    ] : []),
    // written to a name sudo ignores (it has a dot), checked, then moved into place (review L12)
    "printf '%s\\n' '" + rule + "' | sudo tee " + SUDOERS_FILE + '.tmp >/dev/null',
    'sudo visudo -cf ' + SUDOERS_FILE + '.tmp && sudo chown root:wheel ' + SUDOERS_FILE + '.tmp && sudo chmod 0440 ' + SUDOERS_FILE + '.tmp && sudo mv ' + SUDOERS_FILE + '.tmp ' + SUDOERS_FILE,
  );
  removal.push('sudo rm -f ' + SUDOERS_FILE,
    // XAIBO-PROD-687: mission worktrees are locked in their repos; unlock and prune each so no repo keeps a stale locked entry
    // review L1/L2: only this worktree's admin entry goes (no repo-wide prune), a symlinked entry is skipped, and sh runs it (zsh errors on an empty glob)
    "sh -c '" + 'for d in "$1"/*/; do [ -L "${d%/}" ] && continue; c=$(git -C "$d" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || continue; g=$(git -C "$d" rev-parse --absolute-git-dir) || continue; git -C "$d" worktree unlock "$d" 2>/dev/null; sudo rm -rf -- "$d" && case "$g" in "$c"/worktrees/*) rm -rf -- "$g";; esac; done; true' + "' sh " + q(MISSION_ROOT),
    'sudo rm -rf ' + q(XAIBO_SUPPORT));
  return { setup, removal };
}

/** user: the role's user-name prefix the contract may run as (V1M-T08 re-review B-1; the production launcher refuses a contract without one). */
export interface CheckSection {
  sandboxExec: { path: string; sha256: string }; profile: { path: string; sha256: string }; limits: { fsize: number; cpu: number };
  exes: { id: string; path: string; sha256: string }[]; cmds: { id: string; exe: string; cwd: string; args: string[] }[];
}
export interface Contract { id: string; sha256: string; exe: string; args: string[]; env?: string[]; user?: 'xaibo-author-' | 'xaibo-reviewer-' | 'xaibo-check-' }
const FIELD = /^[^\x00-\x1f\x7f]*$/;

/** The launcher's root-owned config (src/native/mission-exec.c load_config): one tab-separated record per line. */
export function launcherConfig(o: { root: string; ownerPaths: string[]; contracts: Contract[]; daemons: string[]; nproc: number; check?: CheckSection }): string {
  const abs = (p: string) => (path.isAbsolute(p) && FIELD.test(p) && p.length < 1024 ? p : fail('path'));
  if (!abs(o.root).endsWith('.noindex')) fail('root');
  if (o.ownerPaths.length > 32 || !Number.isSafeInteger(o.nproc) || o.nproc < 16 || o.nproc > 100_000) fail('limits');
  const lines: string[][] = [['root', o.root], ...o.ownerPaths.map((p, i) => ['owner-path', String(i + 1), abs(p)])];
  const ids = new Set<string>();
  for (const c of o.contracts) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(c.id) || ids.has(c.id) || !/^[0-9a-f]{64}$/.test(c.sha256) || c.args.length > 40 || !c.args.every((a) => FIELD.test(a))) fail('contract');
    ids.add(c.id);
    lines.push(['contract', c.id, c.sha256, abs(c.exe), ...c.args]);
    if (c.user !== undefined) {
      if (!['xaibo-author-', 'xaibo-reviewer-', 'xaibo-check-'].includes(c.user)) fail('contract');
      lines.push(['contract-user', c.id, c.user]);
    }
    for (const e of c.env ?? []) {
      if (!/^[A-Z_][A-Z0-9_]*=[^\x00-\x1f\x7f]*$/.test(e) || /^(HOME|PATH|TMPDIR|XAIBO_LEASE)=/.test(e)) fail('env');
      lines.push(['env', c.id, e]);
    }
  }
  if (o.check) lines.push(...checkLines(o.check, abs)); // XAIBO-PROD-651 (V1M-T15f)
  lines.push(['probe-cmd', 'crontab', '/usr/bin/crontab', '-l'], ['probe-cmd', 'atq', '/usr/bin/atq'],
    ['probe-cmd', 'launchd-user', '/bin/launchctl', 'print', 'user/{uid}'], ['probe-cmd', 'launchd-gui', '/bin/launchctl', 'print', 'gui/{uid}'],
    ...o.daemons.map((d) => ['daemon', abs(d)]), ['nproc', String(o.nproc)]);
  return lines.map((l) => l.join('\t')).join('\n') + '\n';
}

/** Shown when containment fails (a stop that cannot be confirmed): root, unlike the launcher, cannot be frozen by the user. */
export function emergencyStop(user: string): string[] {
  if (!ROLES.some((r) => NAME[r].test(user))) fail('name');
  return ['sudo pkill -STOP -U ' + user, 'sudo pkill -KILL -U ' + user];
}

const HEX = /^[0-9a-f]{64}$/, CID = /^[A-Za-z0-9._-]{1,64}$/;
/** The launcher's check lines (mission-exec.c load_config): pinned sandbox-exec and profile, limits, check-exe (execdir = its folder), check-cmd. */
function checkLines(k: CheckSection, abs: (p: string) => string): string[][] {
  if (!HEX.test(k.sandboxExec.sha256) || !HEX.test(k.profile.sha256) || !Number.isSafeInteger(k.limits.fsize) || k.limits.fsize < 1 << 20 || k.limits.fsize > 2 ** 40
    || !Number.isSafeInteger(k.limits.cpu) || k.limits.cpu < 1 || k.limits.cpu > 86_400) fail('check');
  const out: string[][] = [['sandbox-exec', abs(k.sandboxExec.path), k.sandboxExec.sha256], ['check-profile', abs(k.profile.path), k.profile.sha256], ['check-limits', String(k.limits.fsize), String(k.limits.cpu)]];
  const exes = new Set<string>(), cmds = new Set<string>();
  for (const e of k.exes) {
    if (!CID.test(e.id) || exes.has(e.id) || !HEX.test(e.sha256)) fail('check');
    exes.add(e.id);
    out.push(['check-exe', e.id, abs(e.path), e.sha256, path.dirname(e.path)]);
  }
  for (const c of k.cmds) {
    if (!CID.test(c.id) || cmds.has(c.id) || !exes.has(c.exe) || c.cwd === '' || c.cwd.startsWith('/') || c.cwd.split('/').includes('..') || !FIELD.test(c.cwd)
      || c.args.length > 40 || !c.args.every((a) => FIELD.test(a))) fail('check');
    cmds.add(c.id);
    out.push(['check-cmd', c.id, c.exe, c.cwd, ...c.args]);
  }
  return out;
}
