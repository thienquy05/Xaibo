// XAIBO-PROD-703 (V1A-T10; design .handoff/v1a-t09-t10-design.md Part B and its security review fixes H2, M2, M4, M5, M8, L4, L5):
// ignored files copied, cloned or linked into a new interactive worktree. Selections are repo-relative and checked (traversal, .git,
// overlap, tracked collisions and case/Unicode aliases); nothing is selected by default. Measurement walks without following
// symlinks, iteratively and asynchronously (depth 256, an entry and a time bound), and records a per-entry inventory: the copy makes
// only inventory entries, each checked against it (an fd for files, lstat for the rest), never more than measured. Destinations are
// created exclusively under real directories only; created files lose group/other write and setuid/setgid/sticky (M4). Nested
// symlinks are recreated only when their relative target stays inside the worktree lexically and through real directories (M5).
// The cap holds during the copy too. Each batch of at most 500 entries is journaled intended before it is made. Removal accepts a
// copy only while it is unchanged, ctime included, and a hard link only while its source still holds the data (H2).
// ponytail: destination and clone paths are path-based through parents Xaibo just checked, so a same-user swap between the check
// and the call is not caught (SEC5); the post-create lstat/fstat checks catch the common cases. Native fclonefileat would close
// the clone window (OQ5, a native dependency: owner approval).
import { closeSync, constants, copyFileSync, fchmodSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readlinkSync, symlinkSync, unlinkSync, chmodSync, type BigIntStats, type Stats } from 'node:fs';
import { lstat, open, opendir, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { fold } from '../missions/tasks.ts';
import type { CopyKind, CopyOutcome, CopyRow, Policy } from './launch-store.ts';

export const CAP = { bytes: 2 * 1024 ** 3, entries: 50_000 } as const;
export const DEPTH_MAX = 256;
const VISIT_MAX = 60_000;
export const MEASURE_MS = 10_000;
const BATCH = 500;
const CONTROL = /[\0-\x1f\x7f]/;

const posix = path.posix;
const under = (a: string, b: string) => a === b || a.startsWith(b + '/');

/** A selection's problem, or null. tracked: every path at the base; others: the other selections. */
export function selectionProblem(rel: unknown, o: { tracked: readonly string[]; others: readonly string[] }): 'invalid' | 'git-dir' | 'overlap' | 'tracked' | 'alias' | null {
  if (typeof rel !== 'string' || rel === '' || rel.length > 1024 || rel.startsWith('/') || CONTROL.test(rel)) return 'invalid';
  const segs = rel.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..')) return 'invalid';
  if (segs.some((s) => fold(s) === '.git')) return 'git-dir';
  if (o.others.some((x) => under(rel, x) || under(x, rel))) return 'overlap';
  if (o.tracked.some((t) => t === rel || t.startsWith(rel + '/'))) return 'tracked';
  const k = fold(rel); // a tracked file above the selection is the caller's link-parent case
  if (o.tracked.some((t) => under(fold(t), k)) || o.others.some((x) => { const y = fold(x); return under(k, y) || under(y, k); })) return 'alias';
  return null;
}

/** Which policies a selection can use; clone and hard link need the source and the destination on one volume. */
/** Review L-5: cloneOk false (a probe on the destination volume failed) makes clone unavailable too; absent is not yet known. */
export function policies(o: { sameDevice: boolean; cloneOk?: boolean }): Record<Policy, { available: boolean; note: string | null }> {
  const clone = o.sameDevice && o.cloneOk !== false;
  return {
    'clone-or-copy': { available: true, note: clone ? null : 'will copy' },
    clone: clone ? { available: true, note: null } : { available: false, note: o.sameDevice ? 'This volume does not clone files' : 'Another volume: cloning is unavailable' },
    copy: { available: true, note: null },
    hardlink: o.sameDevice ? { available: true, note: 'Shared contents: edits affect the source' } : { available: false, note: 'Another volume: hard links are unavailable' },
    symlink: { available: true, note: 'Depends on the source path' },
  };
}

/** M5 (first half): a nested symlink's target text, relative and inside the worktree after lexical normalisation. */
/** Security review M-1: only a leading run of '..' then plain names (no '.', no empty segment, no '..' after a name), so the
 *  normalised path equals the text and the caller's real-directory walk checks every component the kernel will follow. */
export function linkTargetInside(rel: string, target: string): boolean {
  if (typeof target !== 'string' || target === '' || target.includes('\0') || posix.isAbsolute(target)) return false;
  const segs = target.split('/');
  const ups = segs.findIndex((s) => s !== '..');
  const rest = ups < 0 ? [] : segs.slice(ups);
  if (rest.some((s) => s === '' || s === '.' || s === '..')) return false;
  const depth = posix.dirname(rel) === '.' ? 0 : posix.dirname(rel).split('/').length;
  return (ups < 0 ? segs.length : ups) <= depth;
}

export const overCap = (t: { bytes: number; entries: number }, cap: { bytes: number; entries: number } = CAP) => t.bytes > cap.bytes || t.entries > cap.entries;
/** M4: permission bits only, group/other write and setuid/setgid/sticky cleared. */
export const safeMode = (mode: number) => mode & 0o777 & ~0o022;

/** H2: whether a done copy row still matches what Xaibo made (dst: lstat now; src: the source path's lstat, null when absent). */
export function copyVerdict(row: Pick<CopyRow, 'policy' | 'dstIno' | 'dstSize' | 'dstMtimeNs' | 'dstCtimeNs' | 'srcDev' | 'srcIno'>, dst: { ino: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint; nlink: bigint },
  src: { dev: bigint; ino: bigint } | null): 'unchanged' | 'changed' | 'only-copy' {
  if (row.policy === 'hardlink' && (dst.nlink < 2n || !src || src.dev !== row.srcDev || src.ino !== row.srcIno)) return 'only-copy';
  return dst.ino === row.dstIno && dst.size === row.dstSize && dst.mtimeNs === row.dstMtimeNs && dst.ctimeNs === row.dstCtimeNs ? 'unchanged' : 'changed';
}

export interface Entry { rel: string; kind: CopyKind | 'other'; dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint; mode: number; sel: number }
export interface Measured { rel: string; policy: Policy; bytes: number; entries: number; state: 'measured' | 'incomplete' | 'over-cap' | 'unavailable' | 'refused'; reason: string | null; fallback: 'copy' | null }
export const kindOf = (s: Stats | BigIntStats): Entry['kind'] => (s.isDirectory() ? 'dir' : s.isFile() ? 'file' : s.isSymbolicLink() ? 'link' : 'other');
const bytesOf = (e: Pick<Entry, 'kind' | 'size'>) => (e.kind === 'file' || e.kind === 'link' ? Number(e.size) : 0);

/** M2/M8: the selections' inventory. Ancestors of every selection must be real directories (recorded for the copy's swap check);
 *  each walk is iterative, never follows a symlink, yields between entries and stops at DEPTH_MAX, the visit bound or the deadline. */
export async function measure(top: string, sels: { rel: string; policy: Policy }[], o: { sameDevice: boolean; cloneOk?: boolean; visits?: number; deadline: number; cap: { bytes: number; entries: number } }) {
  const entries: Entry[] = [];
  const ancestors = new Map<string, { dev: bigint; ino: bigint }>();
  const out: Measured[] = [];
  let visits = 0;
  const avail = policies({ sameDevice: o.sameDevice, ...(o.cloneOk !== undefined ? { cloneOk: o.cloneOk } : {}) });
  for (const [i, s] of sels.entries()) {
    const m: Measured = { rel: s.rel, policy: s.policy, bytes: 0, entries: 0, state: 'measured', reason: null, fallback: s.policy === 'clone-or-copy' && avail['clone-or-copy'].note ? 'copy' : null };
    out.push(m);
    if (!avail[s.policy].available) { m.state = 'unavailable'; m.reason = 'volume'; continue; }
    const segs = s.rel.split('/');
    let ok = true;
    for (let k = 1; k < segs.length && ok; k++) {
      const a = segs.slice(0, k).join('/');
      try { const st = await lstat(path.join(top, a), { bigint: true }); if (!st.isDirectory()) ok = false; else ancestors.set(a, { dev: st.dev, ino: st.ino }); } catch { ok = false; }
    }
    if (!ok) { m.state = 'refused'; m.reason = 'source-link'; continue; }
    const stack: [string, number][] = [[s.rel, 0]];
    while (stack.length) {
      const [rel, depth] = stack.pop()!;
      if (++visits > (o.visits ?? VISIT_MAX)) { m.state = 'incomplete'; m.reason = 'entries'; break; }
      if (Date.now() > o.deadline) { m.state = 'incomplete'; m.reason = 'time'; break; }
      let st: BigIntStats;
      try { st = await lstat(path.join(top, rel), { bigint: true }); } catch { m.state = 'incomplete'; m.reason = 'unreadable'; break; }
      const e: Entry = { rel, kind: kindOf(st), dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, mode: Number(st.mode), sel: i };
      if (s.policy === 'symlink' && e.kind === 'link') { m.state = 'refused'; m.reason = 'source-link'; break; } // GA-3 e1: never dst -> src link -> elsewhere
      entries.push(e);
      m.entries++;
      m.bytes += bytesOf(e);
      if (e.kind !== 'dir' || s.policy === 'symlink') continue; // a symbolic-link selection is one link, whatever it names
      if (depth >= DEPTH_MAX) { m.state = 'incomplete'; m.reason = 'depth'; break; }
      // GA-3 e2: read names only up to the visits left (+1, so an overflow still trips the bound), never the whole listing first
      // GA-6 e2: the deadline is checked per name too, so one large directory cannot outlast it
      const names: string[] = [], room = (o.visits ?? VISIT_MAX) - visits;
      let late = false;
      try { for await (const x of await opendir(path.join(top, rel))) { if (Date.now() > o.deadline) { late = true; break; } names.push(x.name); if (names.length > room) break; } } catch { m.state = 'incomplete'; m.reason = 'unreadable'; break; }
      if (late) { m.state = 'incomplete'; m.reason = 'time'; break; }
      for (const n of names.sort().reverse()) stack.push([rel + '/' + n, depth + 1]);
    }
  }
  const totals = out.reduce((t, m) => ({ bytes: t.bytes + m.bytes, entries: t.entries + m.entries }), { bytes: 0, entries: 0 });
  if (overCap(totals, o.cap)) for (const m of out) if (m.state === 'measured') m.state = 'over-cap';
  return { entries, ancestors, selections: out, totals, authorizes: out.length > 0 && out.every((m) => m.state === 'measured') };
}

export interface CopyItem { rel: string; state: 'done' | 'skipped' | 'failed'; reason?: string; fallback?: 'copy' }
export interface CopySeams { beforeEntry?: (rel: string) => void; afterOpen?: (rel: string) => void; cloneFile?: (src: string, dst: string) => void;
  /** GA-3 e3: one write call (a short write in tests) */ write?: (out: FileHandle, buf: Buffer, off: number, len: number) => Promise<{ bytesWritten: number }> }
const errno = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const skip = (reason: string): CopyOutcome => ({ state: 'skipped', reason });
const failedOrExists = (x: unknown) => skip(errno(x) === 'EEXIST' ? 'exists' : 'failed');
const facts = (s: BigIntStats) => ({ ino: s.ino, size: s.size, mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs });
const same = (a: BigIntStats, e: Entry) => a.dev === e.dev && a.ino === e.ino && kindOf(a) === e.kind && (e.kind === 'dir' || (a.size === e.size && a.mtimeNs === e.mtimeNs));

/** Every existing component from the worktree top to rel (exclusive of rel when lastToo is false) is a real directory. */
function realDirs(wt: string, rel: string, lastToo: boolean): boolean {
  const segs = rel.split('/');
  for (let k = 1; k <= segs.length - (lastToo ? 0 : 1); k++) {
    let st;
    try { st = lstatSync(path.join(wt, ...segs.slice(0, k))); } catch (e) { if (errno(e) === 'ENOENT') return true; return false; }
    if (!st.isDirectory() || st.isSymbolicLink()) return lastToo && k === segs.length ? !st.isSymbolicLink() : false;
  }
  return true;
}

/** Copies the inventory of authorized selections into the verified worktree wt; journals each batch through intend/settle. */
export async function copyInto(o: { top: string; wt: string; sels: { rel: string; policy: Policy }[]; entries: Entry[]; ancestors: Map<string, { dev: bigint; ino: bigint }>;
  /** clone may be tried (same volume and a successful probe, review L-5) */ clone: boolean; cap: { bytes: number; entries: number }; seams: CopySeams;
  intend(rows: { seq: number; rel: string; kind: CopyKind; policy: Policy; bytes: number; srcDev: bigint; srcIno: bigint }[]): boolean;
  settle(out: { seq: number; outcome: CopyOutcome }[]): boolean }): Promise<{ partial: boolean; items: CopyItem[] }> {
  const known = new Map(o.ancestors);
  for (const e of o.entries) if (e.kind === 'dir') known.set(e.rel, { dev: e.dev, ino: e.ino });
  const made = new Map<string, { dev: bigint; ino: bigint }>(); // directories Xaibo created in this copy: children go only into those
  const used = { bytes: 0, entries: 0 };
  const items: CopyItem[] = [];
  /** Every ancestor of rel under base is a real directory and, where map has it, still that one; requireEntry: map must have each.
   *  Source: every ancestor is a known one (known, required). GA-3 i1, destination: each one Xaibo made is still the one it made. */
  const ancestorsMatch = (base: string, rel: string, map: Map<string, { dev: bigint; ino: bigint }>, requireEntry: boolean) => {
    const segs = rel.split('/');
    for (let k = 1; k < segs.length; k++) {
      const a = segs.slice(0, k).join('/'), want = map.get(a);
      let st: BigIntStats;
      try { st = lstatSync(path.join(base, a), { bigint: true }); } catch { return false; }
      if ((requireEntry && !want) || !st.isDirectory() || (want && (st.dev !== want.dev || st.ino !== want.ino))) return false;
    }
    return true;
  };
  const ancestorsOk = (rel: string) => ancestorsMatch(o.top, rel, known, true);
  const one = async (e: Entry): Promise<CopyOutcome> => {
    const policy = o.sels[e.sel]!.policy, top = e.rel === o.sels[e.sel]!.rel;
    const src = path.join(o.top, e.rel), dst = path.join(o.wt, e.rel);
    const parent = posix.dirname(e.rel);
    if (!top && !made.has(parent)) return skip('parent');
    if (!top && !ancestorsMatch(o.wt, e.rel, made, false)) return skip('link-parent');
    if (top && !realDirs(o.wt, e.rel, false)) return skip('link-parent');
    if (e.kind === 'other') return skip('unsupported');
    if (overCap({ bytes: used.bytes + bytesOf(e), entries: used.entries + 1 }, o.cap)) return skip('cap');
    let st: BigIntStats;
    try { st = lstatSync(src, { bigint: true }); } catch { return skip('changed'); }
    if (!same(st, e) || !ancestorsOk(e.rel)) return skip('changed');
    if (policy === 'symlink' && top) {
      if (e.kind === 'link') return skip('source-link'); // GA-3 e1: measure refuses it; never a link to a link
      const target = path.join(o.top, e.rel); // the validated source path: every ancestor checked as a real directory
      try { symlinkSync(target, dst); } catch (x) { return failedOrExists(x); }
      used.entries++;
      const d = lstatSync(dst, { bigint: true });
      if (!d.isSymbolicLink() || readlinkSync(dst) !== target) { try { unlinkSync(dst); } catch { /* gone */ } return { state: 'failed', reason: 'verify' }; }
      return { state: 'done', dst: facts(d) };
    }
    if (e.kind === 'dir') {
      try { mkdirSync(dst, { mode: 0o700 }); } catch (x) { return failedOrExists(x); }
      const d = lstatSync(dst, { bigint: true });
      if (!d.isDirectory()) return { state: 'failed', reason: 'verify' };
      chmodSync(dst, safeMode(e.mode) | 0o700);
      const m = lstatSync(dst, { bigint: true });
      made.set(e.rel, { dev: m.dev, ino: m.ino });
      used.entries++;
      return { state: 'done', dst: facts(m) };
    }
    if (e.kind === 'link') { // M5: recreated only when it stays inside, through real directories
      const target = readlinkSync(src);
      if (!linkTargetInside(e.rel, target) || !realDirs(o.wt, posix.normalize(posix.join(parent, target)), true)) return skip('link-escapes');
      try { symlinkSync(target, dst); } catch (x) { return failedOrExists(x); }
      used.entries++;
      return { state: 'done', dst: facts(lstatSync(dst, { bigint: true })) };
    }
    if (policy === 'hardlink') {
      try { linkSync(src, dst); } catch (x) { return failedOrExists(x); }
      const d = lstatSync(dst, { bigint: true });
      if (d.ino !== e.ino || d.dev !== e.dev || !d.isFile()) { try { unlinkSync(dst); } catch { /* gone */ } return { state: 'failed', reason: 'verify' }; } // OQ6
      used.bytes += bytesOf(e); used.entries++;
      return { state: 'done', dst: facts(d) };
    }
    if ((policy === 'clone' || policy === 'clone-or-copy') && o.clone) {
      let cloned = true;
      try { (o.seams.cloneFile ?? ((s: string, d: string) => copyFileSync(s, d, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE)))(src, dst); }
      catch (x) {
        const c = errno(x);
        if (c === 'EEXIST') return skip('exists');
        if (c !== 'ENOTSUP' && c !== 'EXDEV' && c !== 'ENOSYS' && c !== 'EOPNOTSUPP') return skip('failed');
        if (policy === 'clone') return skip('clone-unavailable');
        cloned = false;
      }
      if (cloned) {
        let after: BigIntStats | null = null;
        try { after = lstatSync(src, { bigint: true }); } catch { /* changed */ }
        let fd: number;
        try { fd = openSync(dst, constants.O_RDONLY | constants.O_NOFOLLOW); } catch { return { state: 'failed', reason: 'verify' }; }
        try {
          const d = fstatSync(fd, { bigint: true });
          if (!after || !same(after, e) || after.ctimeNs !== st.ctimeNs || !d.isFile() || d.size !== e.size) { unlinkSync(dst); return skip('changed'); }
          fchmodSync(fd, safeMode(e.mode)); // M4: the clone carried the source's mode
          used.bytes += bytesOf(e); used.entries++;
          return { state: 'done', dst: facts(fstatSync(fd, { bigint: true })) };
        } finally { closeSync(fd); }
      }
    }
    if (policy === 'clone') return skip('clone-unavailable');
    return { ...await copyFd(e, src, dst), ...(policy === 'clone-or-copy' ? { fallback: 'copy' as const } : {}) };
  };
  /** Reads only from a no-follow handle that is the measured file, at most its measured size + 1 byte; asynchronous, so the
   *  service keeps answering during a large file (review L-3). */
  const copyFd = async (e: Entry, src: string, dst: string): Promise<CopyOutcome> => {
    let fh: FileHandle;
    try { fh = await open(src, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return skip('changed'); }
    try {
      const st = await fh.stat({ bigint: true });
      if (!same(st, e) || !ancestorsOk(e.rel)) return skip('changed');
      o.seams.afterOpen?.(e.rel);
      let out: FileHandle | null;
      try { out = await open(dst, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
      catch (x) { return skip(errno(x) === 'EEXIST' || errno(x) === 'ELOOP' ? 'exists' : 'failed'); }
      let total = 0;
      try {
        const want = Number(e.size), buf = Buffer.allocUnsafe(Math.min(1 << 20, want + 1));
        while (total <= want) {
          const { bytesRead: n } = await fh.read(buf, 0, Math.min(buf.length, want + 1 - total), null);
          if (n === 0) break;
          for (let at = 0; at < n;) { // GA-3 e3: a short write is written out in full
            const { bytesWritten } = await (o.seams.write ?? ((h, b, s, l) => h.write(b, s, l)))(out, buf, at, n - at);
            if (!(bytesWritten > 0)) { await out.close(); out = null; unlinkSync(dst); return { state: 'failed', reason: 'write' }; }
            at += bytesWritten;
          }
          total += n;
        }
        used.bytes += total; used.entries++;
        if (total !== want) { await out.close(); out = null; unlinkSync(dst); return skip('changed'); } // grew or shrank: only Xaibo's own new file goes
        await out.chmod(safeMode(e.mode));
        return { state: 'done', dst: facts(await out.stat({ bigint: true })) };
      } finally { await out?.close(); }
    } finally { await fh.close(); }
  };

  const todo = o.entries.filter((e) => e.rel === o.sels[e.sel]!.rel || o.sels[e.sel]!.policy !== 'symlink');
  for (let b = 0; b < todo.length; b += BATCH) {
    const batch = todo.slice(b, b + BATCH).map((e, i) => ({ seq: b + i, e }));
    if (!o.intend(batch.map(({ seq, e }) => ({ seq, rel: e.rel, kind: o.sels[e.sel]!.policy === 'symlink' || e.kind === 'link' ? 'link' : e.kind === 'dir' ? 'dir' : 'file', policy: o.sels[e.sel]!.policy, bytes: bytesOf(e), srcDev: e.dev, srcIno: e.ino })))) {
      for (const { e } of batch) items.push({ rel: e.rel, state: 'skipped', reason: 'journal' });
      continue;
    }
    const out: { seq: number; outcome: CopyOutcome }[] = [];
    for (const { seq, e } of batch) {
      o.seams.beforeEntry?.(e.rel);
      let r: CopyOutcome;
      try { r = await one(e); } catch { r = { state: 'failed', reason: 'failed' }; }
      out.push({ seq, outcome: r });
      items.push({ rel: e.rel, state: r.state, ...(r.reason ? { reason: r.reason } : {}), ...(r.fallback ? { fallback: r.fallback } : {}) });
      await new Promise((res) => setImmediate(res)); // M8: the service keeps answering
    }
    o.settle(out);
  }
  // M2: entries that appeared after measurement are never copied, and say so. GA-6 e2: streamed, and stopped past the entry cap
  // or the measurement time bound (GA-6 minor 2: a scan cut short leaves the result partial; the copied directory is never re-listed)
  // XAIBO-PROD-718 L1: a scan stopped by time, or a folder it cannot read or that was swapped, says so with one item for the
  // folder; the trailing '/' keeps the rel unique (an entry never ends in '/')
  const inv = new Set(o.entries.map((e) => e.rel)), until = Date.now() + MEASURE_MS;
  let unmeasured = 0, cut = false;
  scan: for (const e of o.entries) {
    if (e.kind !== 'dir' || o.sels[e.sel]!.policy === 'symlink') continue;
    const folder = (reason: string) => items.push({ rel: `${e.rel}/`, state: 'skipped', reason });
    try {
      const st = lstatSync(path.join(o.top, e.rel), { bigint: true });
      if (!st.isDirectory() || st.dev !== e.dev || st.ino !== e.ino) { folder('unreadable'); continue; } // swapped: never list another directory
      for await (const x of await opendir(path.join(o.top, e.rel))) {
        if (Date.now() > until) { cut = true; folder('time'); break scan; }
        if (inv.has(e.rel + '/' + x.name)) continue;
        items.push({ rel: e.rel + '/' + x.name, state: 'skipped', reason: 'unmeasured' });
        if (++unmeasured > o.cap.entries) { cut = true; break scan; }
      }
    } catch { if (cut) break scan; folder('unreadable'); continue; }
  }
  return { partial: cut || items.some((x) => x.state !== 'done'), items };
}
