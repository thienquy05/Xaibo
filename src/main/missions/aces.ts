// XAIBO-PROD-652 (V1M-T15g; design .handoff/v1m-t15g-design.md v2 C and its security review H1/H2/H3/L13): per-lease worktree ACEs.
// The worktree is owner-owned (T04) and the author is a separate macOS user (T05) with only Read/Edit/Write on its claimed files. For one
// lease the author gets: search on the worktree root folder (no list), read on every folder and file of its worktree, write on its claimed
// files and add_file/delete_child on their folders; every folder gets the owner's inherited entry so files the author creates (0600,
// author-owned) stay readable by the verifier. Every entry is recorded in <data>/missions/aces.json before the first chmod; revoke removes
// exactly the recorded entries (never -R) and trusts only the read-back of the worktree and the root, then clears the record. While a
// record remains no new author lease starts (the caller refuses 'acl-unrevoked'): with worker cap 1 that is the quarantine. Main runs
// /bin/chmod and /bin/ls as the owner with argument arrays; nothing goes through a shell.
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite, fsyncDir, privateDir } from '../../service/fs-private.ts';
import type { Runner } from './admission.ts';
import { claimable, MAX_CLAIMS } from './claude.ts';

const CHMOD = '/bin/chmod', LS = '/bin/ls';
const AUTHOR = /^xaibo-author-[1-9][0-9]?$/;
const REVIEWER = /^xaibo-reviewer-[1-9][0-9]?$/;
const PRINCIPAL = /^xaibo-(author|reviewer)-[1-9][0-9]?$/; // XAIBO-PROD-653 review M2: a record names an author or a reviewer
const OWNER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const CHUNK = 256;
const MAX_ENTRIES = 60_000; // snapshot.ts SNAP_LIMITS.maxEntries plus folders
export const ACE = {
  rootSearch: (u: string) => 'user:' + u + ' allow search',
  authorDir: (u: string) => 'user:' + u + ' allow list,search,readattr,readextattr,readsecurity',
  authorFile: (u: string) => 'user:' + u + ' allow read,readattr,readextattr,readsecurity',
  parentWrite: (u: string) => 'user:' + u + ' allow add_file,delete_child',
  fileWrite: (u: string) => 'user:' + u + ' allow write,append,writeattr,writeextattr',
  ownerDir: (owner: string) => 'user:' + owner + ' allow read,write,append,delete,readattr,writeattr,readextattr,writeextattr,readsecurity,writesecurity,list,search,add_file,add_subdirectory,delete_child,file_inherit,directory_inherit',
};
interface Rec { schema: 1; user: string; worktree: string; root: string; entries: { entry: string; paths: string[]; keep?: true }[] }
const okRel = (p: unknown) => typeof p === 'string' && p !== '' && !p.startsWith('/') && !/[\0\n]/.test(p) && path.posix.normalize(p) === p && !p.split('/').includes('..') && !p.endsWith('/');
const validRec = (x: unknown): x is Rec => {
  const r = x as Rec;
  return !!r && typeof r === 'object' && r.schema === 1 && typeof r.user === 'string' && PRINCIPAL.test(r.user) && typeof r.worktree === 'string' && path.isAbsolute(r.worktree)
    && typeof r.root === 'string' && path.isAbsolute(r.root) && Array.isArray(r.entries) && r.entries.every((e) => !!e && typeof e.entry === 'string' && Array.isArray(e.paths) && e.paths.every((p) => typeof p === 'string' && path.isAbsolute(p)));
};
const lst = (p: string) => { try { return lstatSync(p); } catch { return null; } };

export function createAces(o: { dataDir: string; run: Runner; owner: string; ownerUid: number; missionRoot: string }) {
  const dir = path.join(o.dataDir, 'missions');
  const file = path.join(dir, 'aces.json');
  const read = (): Rec | null | 'corrupt' => {
    try { const r = JSON.parse(readFileSync(file, 'utf8')) as unknown; return validRec(r) ? r : 'corrupt'; }
    catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'corrupt'; }
  };
  /** Review L13 / security review L5: walk first; a link, a foreign owner, a hard link or anything but a folder or regular file refuses. */
  const walk = (top: string): { dirs: string[]; files: string[] } | { code: string } => {
    const dirs: string[] = [], files: string[] = [];
    for (const stack = [top]; stack.length;) {
      const p = stack.pop()!;
      const s = lst(p);
      if (!s || s.isSymbolicLink() || !(s.isDirectory() || s.isFile()) || s.uid !== o.ownerUid || (s.isFile() && s.nlink !== 1)) return { code: 'worktree-link' };
      if (s.isFile()) { files.push(p); continue; }
      dirs.push(p);
      let names: string[];
      try { names = readdirSync(p); } catch { return { code: 'worktree-read' }; }
      for (const n of names) stack.push(path.join(p, n));
      if (dirs.length + files.length + stack.length > MAX_ENTRIES) return { code: 'too-large' };
    }
    return { dirs, files };
  };
  const record = async (rec: Rec): Promise<{ ok: true } | { ok: false; code: string }> => {
    try { privateDir(dir); atomicWrite(file, JSON.stringify(rec), 0o600); fsyncDir(dir); } catch { return { ok: false, code: 'journal' }; } // review H1: before any chmod
    for (const e of rec.entries) if (!(await chmod('+a', e.entry, e.paths))) return { ok: false, code: 'acl' }; // the record stays; revoke removes it
    return { ok: true };
  };
  const chmod = async (op: '+a' | '-a', entry: string, paths: string[]) => {
    let ok = true;
    for (let i = 0; i < paths.length; i += CHUNK) {
      const r = await o.run(CHMOD, ['-h', op, entry, '--', ...paths.slice(i, i + CHUNK)]).catch(() => null);
      if (!r || r.code !== 0) ok = false;
    }
    return ok;
  };
  return {
    /** A record remains (a lease's entries were not confirmed removed, or the record is unreadable). */
    pending: () => read() !== null,

    async grant(c: { worktree: string; root: string; user: string; writePaths: string[] }): Promise<{ ok: true } | { ok: false; code: string }> {
      if (read() !== null) return { ok: false, code: 'acl-unrevoked' };
      if (!AUTHOR.test(c?.user ?? '') || !OWNER.test(o.owner) || typeof c.worktree !== 'string' || typeof c.root !== 'string' || !path.isAbsolute(c.root)
        || path.normalize(c.worktree) !== c.worktree || path.dirname(c.worktree) !== c.root) return { ok: false, code: 'invalid' };
      // security review L4: exactly what bindLaunch allows (a slash, so the worktree root holding the gitfile never gets a write entry)
      if (!Array.isArray(c.writePaths) || !c.writePaths.length || c.writePaths.length > MAX_CLAIMS || !c.writePaths.every((p) => okRel(p) && claimable(p))) return { ok: false, code: 'paths' };
      const w = walk(c.worktree);
      if ('code' in w) return { ok: false, code: w.code };
      const { dirs, files } = w;
      // the owner makes missing parent folders of new claimed files (the author gets no add_subdirectory)
      const parents = [...new Set(c.writePaths.map((p) => path.join(c.worktree, path.posix.dirname(p))))];
      for (const p of parents) {
        for (let d = c.worktree, rest = path.relative(c.worktree, p).split(path.sep).filter(Boolean); rest.length;) {
          d = path.join(d, rest.shift()!);
          const s = lst(d);
          if (s && (s.isSymbolicLink() || !s.isDirectory())) return { ok: false, code: 'worktree-link' };
          if (!s) { try { mkdirSync(d, { mode: 0o700 }); } catch { return { ok: false, code: 'worktree-write' }; } dirs.push(d); }
        }
      }
      // T15h security review L3: the worktree folder is the owner's 0700, so the root's search entry opens no other worktree
      try { chmodSync(c.worktree, 0o700); } catch { return { ok: false, code: 'worktree-write' }; }
      const claimed = c.writePaths.map((p) => path.join(c.worktree, p)).filter((p) => files.includes(p));
      const rec: Rec = { schema: 1, user: c.user, worktree: c.worktree, root: c.root, entries: [
        { entry: ACE.rootSearch(c.user), paths: [c.root] },
        { entry: ACE.ownerDir(o.owner), paths: dirs, keep: true },
        { entry: ACE.authorDir(c.user), paths: dirs },
        { entry: ACE.authorFile(c.user), paths: files },
        { entry: ACE.parentWrite(c.user), paths: parents },
        { entry: ACE.fileWrite(c.user), paths: claimed },
      ].filter((e) => e.paths.length) as Rec['entries'] };
      return record(rec);
    },

    /** XAIBO-PROD-653 (V1M-T15h review M2/L6): a reviewer on one frozen snapshot <missionRoot>/snapshots/<32 hex>: search on the mission root
     *  and the snapshots folder (derived here, never passed in), read entries on the snapshot tree, nothing else (no write, no inherit:
     *  the tree is frozen). Both folders must be the owner's and 0700, so only these entries open the way. */
    async grantRead(c: { dir: string; user: string }): Promise<{ ok: true } | { ok: false; code: string }> {
      if (read() !== null) return { ok: false, code: 'acl-unrevoked' };
      const snaps = path.join(o.missionRoot, 'snapshots');
      if (!REVIEWER.test(c?.user ?? '') || typeof c.dir !== 'string' || path.dirname(c.dir) !== snaps || !/^[0-9a-f]{32}$/.test(path.basename(c.dir))) return { ok: false, code: 'invalid' };
      for (const d of [snaps, c.dir]) { const s = lst(d); if (!s || s.isSymbolicLink() || !s.isDirectory() || s.uid !== o.ownerUid || (s.mode & 0o077)) return { ok: false, code: 'snapshot-mode' }; }
      const w = walk(c.dir);
      if ('code' in w) return { ok: false, code: w.code };
      return record({ schema: 1, user: c.user, worktree: c.dir, root: o.missionRoot, entries: [
        { entry: ACE.rootSearch(c.user), paths: [o.missionRoot, snaps] },
        { entry: ACE.authorDir(c.user), paths: w.dirs },
        { entry: ACE.authorFile(c.user), paths: w.files },
      ].filter((e) => e.paths.length) });
    },

    /** Review H2: exactly the recorded author entries (a missing path counts as removed; chmod's own exit is not trusted), then the
     *  read-back of the worktree and the root must name the author nowhere; only then the record is cleared. */
    async revoke(): Promise<boolean> {
      const r = read();
      if (r === null) return true;
      if (r === 'corrupt') return false;
      for (const e of r.entries) {
        if (e.keep) continue; // the owner's inherited entry stays: files the author created inherit it
        const there = e.paths.filter((p) => lst(p) !== null);
        if (there.length) await chmod('-a', e.entry, there);
      }
      // code review H1 / security review M3: bounded chunks over the recorded (owner-owned) paths that still exist, names quoted (-q) so a
      // file name can never forge an entry line; files the author created are not read back: with the root's search entry confirmed gone
      // the author cannot reach them, and it owns them (it could plant any entry there)
      const re = new RegExp('^\\s*\\d+: user:' + r.user + ' ', 'm');
      // re-review M: only paths the owner still owns (a path the author replaced is its own file, unreachable once the root search is gone)
      const paths = [...new Set([r.root, ...r.entries.flatMap((e) => e.paths)])].filter((p) => { const s = lst(p); return !!s && !s.isSymbolicLink() && s.uid === o.ownerUid; });
      for (let i = 0; i < paths.length; i += CHUNK) {
        const x = await o.run(LS, ['-ledq', '--', ...paths.slice(i, i + CHUNK)]).catch(() => null);
        if (!x || x.code !== 0 || re.test(x.stdout.toString('utf8'))) return false;
      }
      try { unlinkSync(file); fsyncDir(dir); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT'; }
      return true;
    },
  };
}
export type Aces = ReturnType<typeof createAces>;
