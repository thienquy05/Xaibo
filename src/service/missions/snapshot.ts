// XAIBO-PROD-639 (V1M-T09; plan v1-M, design .handoff/v1m-t09-design.md and its security review): complete content snapshots of
// an author's candidate, taken only after the author's whole user was stopped (the verifier checks that). One pass per file: lstat,
// open without following links, fstat with the same identity, then hash and copy the same bytes; the manifest digest comes from the
// copy. Everything except the top .git is frozen, ignored files included; links, special files, nested repositories, hard links,
// foreign owners, aliases and non-NFC names are refused. Changes against the base compare (mode, git object id).
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, opendirSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CEILINGS } from './ceilings.ts';

export interface Entry { path: string; kind: 'file' | 'exec'; size: number; sha256: string; oid: string }
export interface Snapshot { dir: string; digest: string; entries: Entry[] }
export type OidFormat = 'sha1' | 'sha256';
/** Declared ceilings (T17 measures them under the declared workload). */
export const SNAP_LIMITS = { maxEntries: CEILINGS.snapshotEntries.max, maxBytes: CEILINGS.snapshotBytes.max };
const MAX_FILE = CEILINGS.snapshotFileBytes.max;

export const gitBlobId = (b: Buffer, f: OidFormat) => createHash(f).update('blob ' + b.length + '\0').update(b).digest('hex');
export const manifestDigest = (entries: Entry[]) =>
  createHash('sha256').update(JSON.stringify(entries.map((e) => [e.path, e.kind, e.size, e.sha256]))).digest('hex');

type Fail = { ok: false; code: string };
const fold = (s: string) => s.normalize('NFC').toLowerCase();

/** Reads a whole regular file through one descriptor opened without following links, checked against the lstat identity. */
function readOnce(p: string, st: { dev: number; ino: number }, cap: number): Buffer | string {
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return 'unreadable'; }
  try {
    const f = fstatSync(fd);
    if (!f.isFile() || f.dev !== st.dev || f.ino !== st.ino) return 'changed';
    if (f.nlink !== 1) return 'nlink';
    if (f.size > cap) return 'too-large';
    const buf = Buffer.alloc(f.size);
    let at = 0;
    while (at < f.size) { const n = readSync(fd, buf, at, f.size - at, at); if (n <= 0) break; at += n; }
    return at === f.size ? buf : 'changed';
  } finally { closeSync(fd); }
}

/** Freeze worktree into a fresh random folder under into (owner-only). */
export function freeze(o: { worktree: string; into: string; allowedUids: number[]; oidFormat: OidFormat; limits?: { maxEntries: number; maxBytes: number } }): { ok: true; snapshot: Snapshot } | Fail {
  const limits = o.limits ?? SNAP_LIMITS;
  // code review M-2: 32 lowercase hex, the name the launcher's check subcommand accepts under <root>/snapshots
  const dir = path.join(o.into, randomBytes(16).toString('hex'));
  try { mkdirSync(dir, { mode: 0o700 }); } catch { return { ok: false, code: 'unavailable' }; }
  const r = freezeInto(dir, o, limits);
  if (!r.ok) rmSync(dir, { recursive: true, force: true }); // code review L-7: no partial copy is left behind
  return r;
}

/** XAIBO-PROD-683 (Gate M GM-4 c3): one folder's names, read incrementally and refused past `room` entries before the whole listing is
 *  ever held; sorted once bounded. null when unreadable. */
function listBounded(dir: string, room: number): string[] | 'too-large' | null {
  const names: string[] = [];
  let d;
  try { d = opendirSync(dir); } catch { return null; }
  try { for (let e = d.readSync(); e; e = d.readSync()) { if (names.length >= room) return 'too-large'; names.push(e.name); } } catch { return null; } finally { d.closeSync(); }
  return names.sort();
}

function freezeInto(dir: string, o: { worktree: string; allowedUids: number[]; oidFormat: OidFormat }, limits: { maxEntries: number; maxBytes: number }): { ok: true; snapshot: Snapshot } | Fail {
  const entries: Entry[] = [];
  const keys = new Set<string>();
  let bytes = 0, count = 0;
  const walk = (rel: string): string | null => {
    let names: string[];
    const l = listBounded(path.join(o.worktree, rel), limits.maxEntries - count + (rel ? 0 : 1)); // +1: the top .git is not counted
    if (l === null) return 'unreadable';
    if (l === 'too-large') return 'too-large';
    names = l;
    for (const n of names) {
      const r = rel ? rel + '/' + n : n;
      if (!rel && n === '.git') continue;
      if (++count > limits.maxEntries) return 'too-large';
      if (n !== n.normalize('NFC') || /[\x00-\x1f\x7f]/.test(n)) return 'name';
      if (fold(n) === '.git') return 'nested-git';
      if (keys.has(fold(r))) return 'alias';
      keys.add(fold(r));
      const src = path.join(o.worktree, r);
      let st;
      try { st = lstatSync(src); } catch { return 'unreadable'; }
      if (!o.allowedUids.includes(st.uid)) return 'owner';
      if (st.isSymbolicLink()) return 'link';
      if (st.isDirectory()) { const w = walk(r); if (w) return w; continue; }
      if (!st.isFile()) return 'special';
      const b = readOnce(src, st, Math.min(MAX_FILE, limits.maxBytes - bytes));
      if (typeof b === 'string') return b;
      bytes += b.length;
      if (bytes > limits.maxBytes) return 'too-large';
      const exec = (st.mode & 0o111) !== 0;
      const dst = path.join(dir, r);
      mkdirSync(path.dirname(dst), { recursive: true, mode: 0o750 });
      writeFileSync(dst, b, { mode: 0o640, flag: 'wx' });
      if (exec) fchmodSafe(dst, 0o750);
      entries.push({ path: r, kind: exec ? 'exec' : 'file', size: b.length, sha256: createHash('sha256').update(b).digest('hex'), oid: gitBlobId(b, o.oidFormat) });
    }
    return null;
  };
  let w: string | null;
  try { w = walk(''); } catch { w = 'unavailable'; } // a write failure (disk full, an alias the fold missed) is a refusal, not a throw
  if (w) return { ok: false, code: w };
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const digest = rehash(dir, o.oidFormat); // review H1: the digest comes from the copy
  if (!digest || digest !== manifestDigest(entries)) return { ok: false, code: 'changed' };
  return { ok: true, snapshot: { dir, digest, entries } };
}

function fchmodSafe(p: string, mode: number) {
  const fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fchmodSync(fd, mode); } finally { closeSync(fd); }
}

/** The manifest digest of a folder as it is now (null when anything is not a plain file or folder). */
export function rehash(dir: string, oidFormat: OidFormat): string | null {
  const e = scan(dir, oidFormat);
  return e ? manifestDigest(e) : null;
}

/** XAIBO-PROD-655 (V1M-T15j review M5): a frozen folder as a Snapshot (entries recomputed from the bytes, bounded by SNAP_LIMITS); the
 *  caller compares the digest with the one it was given. */
export function load(dir: string, oidFormat: OidFormat): Snapshot | null {
  const e = scan(dir, oidFormat);
  return e ? { dir, digest: manifestDigest(e), entries: e } : null;
}

function scan(dir: string, oidFormat: OidFormat): Entry[] | null {
  const entries: Entry[] = [];
  let bytes = 0, seen = 0; // GM-4 c3: folders count against the entry ceiling too
  const walk = (rel: string): boolean => {
    const names = listBounded(path.join(dir, rel), SNAP_LIMITS.maxEntries - seen);
    if (!Array.isArray(names)) return false;
    for (const n of names) {
      if (++seen > SNAP_LIMITS.maxEntries) return false;
      const r = rel ? rel + '/' + n : n;
      let st;
      try { st = lstatSync(path.join(dir, r)); } catch { return false; }
      if (st.isDirectory()) { if (!walk(r)) return false; continue; }
      if (!st.isFile()) return false;
      const b = readOnce(path.join(dir, r), st, MAX_FILE);
      if (typeof b === 'string') return false;
      if (entries.length >= SNAP_LIMITS.maxEntries || (bytes += b.length) > SNAP_LIMITS.maxBytes) return false;
      entries.push({ path: r, kind: (st.mode & 0o111) !== 0 ? 'exec' : 'file', size: b.length, sha256: createHash('sha256').update(b).digest('hex'), oid: gitBlobId(b, oidFormat) });
    }
    return true;
  };
  if (!walk('')) return null;
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries;
}

/** Changes of a snapshot against the base tree (git ls-tree entries): differing (mode, oid), new and deleted paths. Gitlinks, any
 *  .gitattributes (checkout may rewrite bytes) and names that are not NFC or fold to .git are refused (review M6). */
export function changes(s: Snapshot, base: { mode: string; oid: string; path: string }[]): { changed: string[]; deleted: string[] } | { problem: string } {
  const b = new Map<string, { mode: string; oid: string }>();
  for (const e of base) {
    if (e.mode === '160000') return { problem: 'gitlink' };
    if (e.path.split('/').some((p) => p !== p.normalize('NFC') || fold(p) === '.git')) return { problem: 'name' };
    if (fold(path.posix.basename(e.path)) === '.gitattributes') return { problem: 'attributes' };
    b.set(e.path, { mode: e.mode, oid: e.oid });
  }
  const changed: string[] = [];
  const seen = new Set<string>();
  for (const e of s.entries) {
    if (fold(path.posix.basename(e.path)) === '.gitattributes') return { problem: 'attributes' }; // V1M-T12 review H2: candidates too
    seen.add(e.path);
    const was = b.get(e.path);
    const mode = e.kind === 'exec' ? '100755' : '100644';
    if (!was || was.mode !== mode || was.oid !== e.oid) changed.push(e.path);
  }
  const deleted = [...b.keys()].filter((p) => !seen.has(p)).sort();
  return { changed: changed.sort(), deleted };
}
