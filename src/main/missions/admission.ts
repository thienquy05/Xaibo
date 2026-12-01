// XAIBO-PROD-636 (V1M-T05; plan v1-M, owner-approved design .handoff/v1m-t05-design.md §3 and its review fixes, D-M-06):
// admission of the owner-made execution setup. Main only CHECKS what the owner provisioned (Xaibo never creates users, groups,
// sudo rules or the launcher) and any failure removes that principal, or everything for a global failure, so policy.ts disables
// dispatch with a reason. A command that cannot be observed is "unavailable", never a pass. Output feeds policy.ts Admission.
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { run, succeeded } from '../../service/spawn.ts';
import type { Admission } from '../../service/missions/policy.ts';

export type Role = 'author' | 'reviewer' | 'check';
export interface Principals { author: string[]; reviewer: string[]; check: string[] }
export const ROLES: readonly Role[] = ['author', 'reviewer', 'check'];
export const NAME: Record<Role, RegExp> = { author: /^xaibo-author-[1-9]\d?$/, reviewer: /^xaibo-reviewer-[1-9]\d?$/, check: /^xaibo-check-[1-9]\d?$/ };
/** D-M-04: the initial worker cap. Each further concurrent worker needs another admitted author user and a new owner decision. */
export const MAX_AUTHOR_SLOTS = 1;
/** Review M7: besides its private group a mission user may be in everyone (12) and localaccounts (61) only. */
export const ALLOWED_GROUPS = [12, 61];
const PROBE_SECTIONS = ['crontab', 'atq', 'launchd-user', 'launchd-gui'];
/** The local Directory Services user node and the macOS home folder root (mission users' homes; no real user is named). */
export const DS_USERS = '/Users/'; // privacy-scan:allow the fixed Directory Services node, never a real home path

/** services: the exact launchd labels of a clean mission user, captured by serviceLabels() and confirmed by the owner after
 *  provisioning (review H3: a prefix would let a "com.apple.x" job through). leased: users busy with a lease by design. */
export interface AdmissionSetup { principals: Principals; ownerUid: number; launcher: string; launcherSha256: string; missionRoot: string; ownerPaths: string[]; services: string[]; leased?: string[] }
export type Runner = (file: string, args: readonly string[]) => Promise<{ code: number | null; stdout: Buffer } | null>;
interface Stat { uid: number; mode: number; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }
export interface AdmissionDeps { run: Runner; lstat: (p: string) => Stat | null; read: (p: string) => Buffer | null }
export interface Problem { user?: string; code: string }
export interface AdmissionResult { admission: Admission; admitted: Principals; problems: Problem[] }

/** dscl -read output: "Key: value", or "Key:" with the value on following lines that start with a space. */
export function parseRecord(out: string): Map<string, string> {
  const m = new Map<string, string>();
  let key: string | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith(' ') && key) { m.set(key, ((m.get(key) ?? '') + ' ' + line.trim()).trim()); continue; }
    const i = line.indexOf(':');
    if (i <= 0) { key = null; continue; }
    key = line.slice(0, i);
    m.set(key, line.slice(i + 1).trim());
  }
  return m;
}

export interface Probe { uid: number; gid: number; groups: number[]; umask: string; paths: Map<number, string>; procs: { pid: number; excused: boolean; path: string }[]; sections: Map<string, { exit: number; body: string }> }
const INT = /^-?\d{1,10}$/;

/** The launcher's probe output (src/native/mission-exec.c); sections are length-prefixed in bytes. Null when malformed. */
export function parseProbe(out: Buffer | string): Probe | null {
  const b = typeof out === 'string' ? Buffer.from(out) : out;
  const head: Record<string, string> = {};
  const paths = new Map<number, string>();
  const procs: Probe['procs'] = [];
  const sections = new Map<string, { exit: number; body: string }>();
  let i = 0;
  while (i < b.length) {
    const nl = b.indexOf(10, i);
    if (nl < 0) return null;
    const line = b.subarray(i, nl).toString('utf8');
    i = nl + 1;
    const f = line.split('\t');
    if (f[0] === 'section') {
      if (f.length !== 4 || !/^[a-z-]{1,32}$/.test(f[1]!) || !INT.test(f[2]!) || !/^\d{1,7}$/.test(f[3]!) || sections.has(f[1]!)) return null;
      const n = Number(f[3]);
      if (i + n + 1 > b.length || b[i + n] !== 10) return null;
      sections.set(f[1]!, { exit: Number(f[2]), body: b.subarray(i, i + n).toString('utf8') });
      i += n + 1;
    } else if (f[0] === 'proc') {
      if (f.length !== 4 || !/^\d{1,7}$/.test(f[1]!) || (f[2] !== 'excused' && f[2] !== 'foreign')) return null;
      procs.push({ pid: Number(f[1]), excused: f[2] === 'excused', path: f[3]! });
    } else if (f[0] === 'path') {
      if (f.length !== 3 || !/^\d{1,2}$/.test(f[1]!) || (f[2] !== 'readable' && f[2] !== 'unreadable') || paths.has(Number(f[1]))) return null;
      paths.set(Number(f[1]), f[2]);
    } else {
      const m = /^(uid|gid|groups|umask)=(.*)$/.exec(line);
      if (!m || m[1]! in head) return null;
      head[m[1]!] = m[2]!;
    }
  }
  if (!/^\d+$/.test(head.uid ?? '') || !/^\d+$/.test(head.gid ?? '') || !/^\d+(,\d+)*$/.test(head.groups ?? '') || !/^0[0-7]{3}$/.test(head.umask ?? '')) return null;
  return { uid: Number(head.uid), gid: Number(head.gid), groups: head.groups!.split(',').map(Number), umask: head.umask!, paths, procs, sections };
}

// macOS ships FreeBSD's cron and at: errx() prefixes the program name (re-review C)
const DENIED = /^(crontab: you \(\S+\) are not allowed to use this program|(at|atq): you do not have permission to use this program)\n?$/;

/** Every launchd service label in the probe's user and gui domains; null when a section is malformed or missing. */
function labels(p: Probe): string[] | null {
  const out: string[] = [];
  for (const name of ['launchd-user', 'launchd-gui']) {
    const s = p.sections.get(name);
    if (!s) return null;
    if (s.exit !== 0) { if (!s.body.includes('Could not find domain')) return null; continue; }
    const open = s.body.indexOf('services = {');
    if (open < 0) continue;
    const close = s.body.indexOf('}', open + 12);
    if (close < 0) return null;
    for (const row of s.body.slice(open + 12, close).split('\n')) { const l = row.trim().split(/\s+/).pop(); if (l) out.push(l); }
  }
  return out;
}

/** The baseline the owner confirms right after provisioning: only when every label is Apple's. */
export function serviceLabels(p: Probe): string[] | null {
  const l = labels(p);
  return l && l.every((x) => x.startsWith('com.apple.')) ? [...new Set(l)].sort() : null;
}

/** Review H3/H4: cron, at and launchd jobs survive a whole-user kill. Clean = no crontab or the setup's deny message, an empty
 *  or denied atq, and only baseline service labels (exact). */
export function persistent(p: Probe, services: readonly string[]): boolean {
  const cron = p.sections.get('crontab'), atq = p.sections.get('atq');
  if (!cron || !atq) return true;
  if (!((cron.exit === 0 && cron.body === '') || (cron.exit !== 0 && (/^crontab: no crontab for \S+\n?$/.test(cron.body) || DENIED.test(cron.body))))) return true;
  if (!((atq.exit === 0 && atq.body === '') || (atq.exit !== 0 && DENIED.test(atq.body)))) return true;
  const l = labels(p);
  return l === null || l.some((x) => !services.includes(x));
}

/** Review H5: what still runs as the user. The launcher's verdicts (real path, launchd parent, platform signature) decide which
 *  pids are excused; an outside ps adds any pid the launcher did not list. Null when either view is unavailable. */
export function survivors(p: Probe | null, ps: { code: number | null; stdout: Buffer } | null): string[] | null {
  if (!p || !ps || (ps.code !== 0 && ps.code !== 1)) return null;
  const out = p.procs.filter((x) => !x.excused).map((x) => x.path);
  const known = new Set(p.procs.map((x) => x.pid));
  const excused = new Set(p.procs.filter((x) => x.excused).map((x) => x.pid));
  for (const line of ps.stdout.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    const m = /^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line);
    if (!m) return null;
    const pid = Number(m[1]);
    if (!excused.has(pid) && !known.has(pid)) out.push(m[3]!);
  }
  if (ps.code === 1 && ps.stdout.toString('utf8').trim()) return null;
  return out;
}

const isMember = (out: { code: number | null; stdout: Buffer } | null): boolean | null => {
  const s = out?.code === 0 ? out.stdout.toString('utf8').trim() : null;
  return s === 'user is not a member of the group' ? false : s === 'user is a member of the group' ? true : null;
};
const ancestors = (p: string) => { const out: string[] = []; for (let d = path.dirname(p); ; d = path.dirname(d)) { out.push(d); if (d === '/') return out; } };

export async function admit(s: AdmissionSetup, d: AdmissionDeps): Promise<AdmissionResult> {
  const problems: Problem[] = [];
  const global = (code: string) => problems.push({ code });
  const allNames = ROLES.flatMap((r) => s.principals[r] ?? []);

  // the launcher: a root-owned regular file nobody else can write, in root-owned folders, with the pinned hash
  const ls = d.lstat(s.launcher);
  if (!ls || ls.isSymbolicLink() || !ls.isFile() || ls.uid !== 0 || (ls.mode & 0o022)) global('launcher-owner');
  else if (createHash('sha256').update(d.read(s.launcher) ?? Buffer.alloc(0)).digest('hex') !== s.launcherSha256) global('launcher-hash');
  for (const dir of ancestors(s.launcher)) {
    const st = d.lstat(dir);
    if (!st || st.isSymbolicLink() || !st.isDirectory() || st.uid !== 0 || (st.mode & 0o022)) { global('launcher-parent'); break; }
  }
  // code review L: an allow ACE on the launcher or a folder above it could grant write without mode bits
  for (const p of [s.launcher, ...ancestors(s.launcher)]) {
    const r = await d.run('/bin/ls', ['-lde', p]);
    if (!r || r.code !== 0) { global('unavailable'); break; }
    if (r.stdout.toString('utf8').split('\n').slice(1).some((a) => / allow /.test(a))) { global('launcher-parent'); break; }
  }
  // review L12 / code review M1: the rule never reaches root. Only sudo's own refusal (exit 1) proves it: the launcher refuses
  // root itself (exit 2), so any other exit means sudo let the call through.
  const asRoot = await d.run('/usr/bin/sudo', ['-n', '-u', 'root', s.launcher, 'probe']);
  if (!asRoot) global('unavailable'); else if (asRoot.code !== 1) global('sudo-root');
  if (!s.services?.length) global('baseline');
  // review H1: the mission root is the owner's private .noindex folder outside the home
  const rs = d.lstat(s.missionRoot);
  if (!rs || rs.isSymbolicLink() || !rs.isDirectory() || rs.uid !== s.ownerUid) global('root-owner');
  else if ((rs.mode & 0o777) !== 0o700) global('root-mode');
  if (!path.isAbsolute(s.missionRoot) || !path.basename(s.missionRoot).endsWith('.noindex')) global('root-noindex');
  // review H1: no mission user or group holds an ACE on an owner path or any folder above it
  const aclTargets = [...new Set(s.ownerPaths.flatMap((p) => [p, ...ancestors(p)]))];
  for (const p of aclTargets) {
    const r = await d.run('/bin/ls', ['-lde', p]);
    if (!r || r.code !== 0) continue; // a path that does not exist holds no ACE; the probe still checks readability
    const aces = r.stdout.toString('utf8').split('\n').slice(1);
    // an allow ACE for a mission user or group, or for groups every mission user is in (everyone, localaccounts)
    if (aces.some((a) => { const m = /^\s*\d+: (?:user|group):(\S+) (?:inherited )?allow /.exec(a); return !!m && (allNames.includes(m[1]!) || m[1] === 'everyone' || m[1] === 'localaccounts'); })) { global('acl'); break; }
  }

  const count = new Map<string, number>();
  for (const n of allNames) count.set(n, (count.get(n) ?? 0) + 1);
  const uids = new Map<string, number>();
  const passed = new Set<string>();
  for (const role of ROLES) {
    for (const u of s.principals[role] ?? []) {
      const bad = (code: string) => problems.push({ user: u, code });
      if (!NAME[role].test(u)) { bad('name'); continue; }
      if (count.get(u)! > 1) { bad('overlap'); continue; }
      const rec = await d.run('/usr/bin/dscl', ['.', '-read', DS_USERS + u, 'UniqueID', 'PrimaryGroupID', 'UserShell', 'NFSHomeDirectory', 'IsHidden']);
      if (!rec) { bad('unavailable'); continue; }
      if (rec.code !== 0) { bad('missing-user'); continue; }
      const r = parseRecord(rec.stdout.toString('utf8'));
      const uid = Number(r.get('UniqueID')), gid = Number(r.get('PrimaryGroupID')), home = r.get('NFSHomeDirectory') ?? '';
      const before = problems.length;
      if (!/^\d+$/.test(r.get('UniqueID') ?? '') || uid <= 500) bad('uid'); else uids.set(u, uid);
      if (r.get('UserShell') !== '/usr/bin/false') bad('shell');
      if (r.get('IsHidden') !== '1') bad('hidden');
      const grp = await d.run('/usr/bin/dscl', ['.', '-read', '/Groups/' + u, 'PrimaryGroupID', 'GroupMembership']);
      if (!grp) bad('unavailable');
      else {
        const g = parseRecord(grp.stdout.toString('utf8'));
        const members = (g.get('GroupMembership') ?? '').split(/\s+/).filter(Boolean);
        if (grp.code !== 0 || !/^\d+$/.test(r.get('PrimaryGroupID') ?? '') || g.get('PrimaryGroupID') !== String(gid) || members.some((m) => m !== u)) bad('group');
      }
      for (const g of ['admin', 'staff'] as const) {
        const m = isMember(await d.run('/usr/sbin/dsmemberutil', ['checkmembership', '-U', u, '-G', g]));
        if (m === null) bad('unavailable'); else if (m) bad(g);
      }
      const hs = path.isAbsolute(home) ? d.lstat(home) : null;
      if (!hs || hs.isSymbolicLink() || !hs.isDirectory() || hs.uid !== uid || (hs.mode & 0o777) !== 0o700) bad('home');
      const broad = await d.run('/usr/bin/sudo', ['-n', '-u', u, '/usr/bin/true']);
      if (!broad) bad('unavailable'); else if (broad.code === 0) bad('sudo-broad');
      const pr = await d.run('/usr/bin/sudo', ['-n', '-u', u, s.launcher, 'probe']);
      const p = pr && pr.code === 0 ? parseProbe(pr.stdout) : null;
      if (!p || p.umask !== '0077' || PROBE_SECTIONS.some((n) => !p.sections.has(n)) || s.ownerPaths.some((_, i) => !p.paths.has(i + 1))) bad('probe');
      else {
        if (p.uid !== uid) bad('probe-uid');
        if ([...p.paths.values()].some((v) => v !== 'unreadable')) bad('owner-readable');
        if (p.groups.some((g) => g !== gid && !ALLOWED_GROUPS.includes(g))) bad('groups');
        if (persistent(p, s.services ?? [])) bad('persistence');
        if (uids.has(u) && !(s.leased ?? []).includes(u)) { // never asks ps about a system uid; a leased user is busy by design
          const left = survivors(p, await d.run('/bin/ps', ['-U', String(uid), '-o', 'pid=,ppid=,comm=']));
          if (left === null) bad('unavailable'); else if (left.length) bad('contaminated');
        }
      }
      if (problems.length === before) passed.add(u);
    }
  }
  // two names with one uid are one principal: neither is admitted
  for (const [u, id] of uids) if ([...uids].some(([v, j]) => v !== u && j === id)) { problems.push({ user: u, code: 'uid' }); passed.delete(u); }

  const ok = !problems.some((p) => p.user === undefined);
  const admitted: Principals = { author: [], reviewer: [], check: [] };
  if (ok) for (const role of ROLES) admitted[role] = (s.principals[role] ?? []).filter((u) => passed.has(u));
  return {
    admission: { authorSlots: Math.min(admitted.author.length, MAX_AUTHOR_SLOTS), reviewerPrincipal: admitted.reviewer.length > 0, checkPrincipal: admitted.check.length > 0, verified: [] },
    admitted, problems,
  };
}

/** Production dependencies: bounded commands (sudo always with an empty environment, review L12), plain lstat and read. */
export function systemDeps(): AdmissionDeps {
  return {
    run: async (file, args) => {
      const r = await run(file, args, { timeoutMs: 10_000, maxBytes: 512 * 1024, env: file === '/usr/bin/sudo' ? {} : { LC_ALL: 'C', PATH: '/usr/bin:/bin' } });
      return r.error || r.timedOut || r.overflow || (r.code === null && !succeeded(r)) ? null : { code: r.code, stdout: r.stdout };
    },
    lstat: (p) => { try { return lstatSync(p); } catch { return null; } },
    read: (p) => { try { return readFileSync(p); } catch { return null; } },
  };
}
