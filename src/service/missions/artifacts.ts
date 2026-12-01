// XAIBO-PROD-633 (V1M-T02; plan v1-M, design .handoff/v1m-t02-design.md and its security review): owner-led intake, the five
// mission artifacts and immutable approval inputs (FR-60/61/72, MIS1/5, EC-121/132). No model use (the lead stays owner-authored
// until T19). The owner previews the exact repository, root, paths and contents; the consent digest binds all of them and is
// revalidated at use. Writes stay inside the consented root, never follow symlinks, never overwrite a file this intake did not
// write and never touch denied roots (native agent stores, the data dir), compared NFC + case-folded. Secrets and private
// identifiers are rejected, not masked. Approval re-reads the inputs, locks on any problem, unanswered blocking question or
// unaccepted default, snapshots the reviewed bytes immutably in the private store and creates the draft run bound to them in one
// transaction. decisions.md and report.md are outputs: never read back, never authority. Results carry codes, never content.
// ponytail: path checks then open are not race-free against a same-user swap of a parent directory (Node has no openat; SEC5
// puts same-user processes outside the guarantee); the realpath recheck after writing reports changed. A crash between link and
// unlink can leave a .<name>.<uuid>.tmp file behind.
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { PATTERNS } from '../../shared/secret-patterns.ts';
import { atomicWrite, fsyncDir, writeExclusive } from '../fs-private.ts';
import { resolveRepository } from '../history/repository.ts';
import { MAX_SNAPSHOT_BYTES, type MissionStore } from './journal.ts';
import { dispatchable, pathProblem, validateTasks, type Problem, type Question, type TasksDoc } from './tasks.ts';
import { CEILINGS } from './ceilings.ts';

export const ARTIFACTS = ['prd.md', 'plan.md', 'tasks.json', 'decisions.md', 'report.md'] as const;
export type Name = typeof ARTIFACTS[number];
const INPUTS = [['prd', 'prd.md'], ['plan', 'plan.md'], ['tasks', 'tasks.json']] as const;
type Input = typeof INPUTS[number][0];
export const MAX_ARTIFACT_BYTES = CEILINGS.artifactBytes.max;
/** prd + plan + tasks together. With control characters rejected the escaped snapshot usually fits MAX_SNAPSHOT_BYTES; approve()
 *  refuses too-large when it does not (quotes, backslashes and answers can still push it over). */
export const MAX_INPUT_BYTES = CEILINGS.inputBytes.max;
const MAX_ANSWER = 2000;
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CONTROL = /[^\P{Cc}\n\t\r]|\p{Cf}/u;
const REPORT = '# Report\n\nNot started. Xaibo writes this report during the run.\n';
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export type Fail = { ok: false; code: string; artifact?: string; pattern?: string };
export type Contents = Record<Name, string>;
export interface Preview { repoKey: string; worktree: string; slug: string; root: string; paths: Record<Name, string>; state: Record<Name, string | null>; digest: string }
type Step = (stage: 'write' | 'link', name: Name) => void;

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const fail = (code: string, extra: { artifact?: string; pattern?: string } = {}): Fail => ({ ok: false, code, ...extra });
const errno = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code;
const fold = (p: string) => p.normalize('NFC').toLowerCase();
const within = (child: string, parent: string) => { const c = fold(child), p = fold(parent).replace(/\/+$/, ''); return c === p || c.startsWith(`${p}/`); };
const realOr = (p: string) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const deniedHit = (abs: string, denied: string[]) => denied.map(realOr).some((d) => within(abs, d) || within(d, abs));
const rootOk = (r: string) => !pathProblem(r, false) && !r.endsWith('/') && !r.split('/').some((s) => s.startsWith('.'));

/** The repository top, its key and the absolute mission root, with every existing component a real directory. */
function locate(worktree: string, root: string, denied: string[] | null): { repoKey: string; wt: string; abs: string } | Fail {
  if (!denied || denied.length === 0) return fail('denied-unavailable'); // code review N7: the caller always adds the data dir
  if (typeof root !== 'string' || !rootOk(root)) return fail('invalid-root'); // code review M1: every path, not only writes
  let wt: string;
  try { wt = realpathSync.native(worktree); } catch { return fail('not-repository'); }
  const g = resolveRepository(wt);
  if (g.kind !== 'repository' || g.worktree !== wt.normalize('NFC')) return fail('not-repository');
  const abs = path.join(wt, root);
  if (deniedHit(abs, denied)) return fail('native-store');
  let cur = wt;
  for (const seg of root.split('/')) {
    cur = path.join(cur, seg);
    let st;
    try { st = lstatSync(cur); } catch (e) { if (errno(e) === 'ENOENT') break; return fail('unreadable'); }
    if (st.isSymbolicLink()) return fail('symlink');
    if (!st.isDirectory()) return fail('not-directory');
  }
  return { repoKey: g.key, wt, abs };
}

/** Never blocks on a FIFO, never follows a symlink, never reads through a hard link (security review finding 8). */
function readSafe(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) throw Object.assign(new Error('not-regular'), { code: 'NOTREGULAR' });
    if (st.size > MAX_ARTIFACT_BYTES) throw Object.assign(new Error('too-large'), { code: 'TOOLARGE' });
    const buf = Buffer.alloc(MAX_ARTIFACT_BYTES + 1);
    let n = 0;
    for (let r; (r = readSync(fd, buf, n, buf.length - n, n)) > 0;) n += r;
    if (n > MAX_ARTIFACT_BYTES) throw Object.assign(new Error('too-large'), { code: 'TOOLARGE' });
    return buf.subarray(0, n);
  } finally { closeSync(fd); }
}
const readCode = (e: unknown) => ({ ENOENT: 'missing', NOTREGULAR: 'not-regular', ELOOP: 'not-regular', TOOLARGE: 'too-large' } as Record<string, string>)[errno(e) ?? ''] ?? 'unreadable';

function textProblem(s: string): { code: string; pattern?: string } | null {
  if (CONTROL.test(s)) return { code: 'control-char' };
  for (const [id, re] of PATTERNS) if (re.test(s)) return { code: 'sensitive', pattern: id };
  return null;
}

/** Every artifact before any write: bounded, no control characters, no secrets or private identifiers (raw text and, for
 *  tasks.json, every parsed string), tasks.json without a hard failure, and the inputs within MAX_INPUT_BYTES together. */
function checkContents(c: Contents, root: string): Fail | null {
  let inputs = 0;
  for (const n of ARTIFACTS) {
    const s = c[n];
    if (typeof s !== 'string') return fail('invalid', { artifact: n });
    const size = Buffer.byteLength(s);
    if (size > MAX_ARTIFACT_BYTES) return fail('too-large', { artifact: n });
    if (n !== 'decisions.md' && n !== 'report.md') inputs += size;
    const p = textProblem(s);
    if (p) return fail(p.code, { artifact: n, ...(p.pattern ? { pattern: p.pattern } : {}) });
  }
  if (inputs > MAX_INPUT_BYTES) return fail('too-large');
  const v = validateTasks(Buffer.from(c['tasks.json']), { missionRoot: root });
  if (!v.doc) return fail('tasks-invalid', { artifact: 'tasks.json' });
  const s = v.problems.find((p) => p.code === 'sensitive');
  return s ? fail('sensitive', { artifact: 'tasks.json', pattern: s.at! }) : null;
}

export function previewRoot(o: { worktree: string; slug: string; root?: string; denied: string[] | null; owned?: Partial<Record<Name, string>> }): { ok: true; preview: Preview } | Fail {
  if (typeof o.slug !== 'string' || !SLUG.test(o.slug)) return fail('invalid');
  const root = o.root ?? `docs/missions/${o.slug}`;
  if (typeof root !== 'string' || !rootOk(root)) return fail('invalid-root');
  const l = locate(o.worktree, root, o.denied);
  if ('ok' in l) return l;
  const paths = {} as Record<Name, string>;
  const state = {} as Record<Name, string | null>;
  for (const n of ARTIFACTS) {
    paths[n] = `${root}/${n}`;
    const file = path.join(l.abs, n);
    try { lstatSync(file); } catch (e) { if (errno(e) === 'ENOENT') { state[n] = null; continue; } return fail('unreadable', { artifact: n }); }
    let digest: string;
    try { digest = sha(readSafe(file)); } catch { return fail('occupied', { artifact: n }); }
    if (o.owned?.[n] !== digest) return fail('occupied', { artifact: n }); // foreign files are never overwritten
    state[n] = digest;
  }
  const body = { repoKey: l.repoKey, worktree: l.wt, slug: o.slug, root, paths, state };
  return { ok: true, preview: { ...body, digest: sha(JSON.stringify(body)) } };
}

/** What the owner consents to: the preview (repository, root, paths, their state) and the exact contents of all five. */
export const consentDigest = (p: Preview, c: Contents) => sha(JSON.stringify({ preview: p.digest, contents: ARTIFACTS.map((n) => sha(typeof c[n] === 'string' ? c[n] : '')) }));

export function writeArtifacts(o: { preview: Preview; consent: string; contents: Contents; owned?: Partial<Record<Name, string>>; denied: string[] | null; beforeStep?: Step }):
  { ok: true; written: Partial<Record<Name, string>> } | (Fail & { written: Partial<Record<Name, string>> }) {
  const written: Partial<Record<Name, string>> = {};
  const out = (f: Fail) => ({ ...f, written });
  const { preview: p } = o;
  const now = previewRoot({ worktree: p.worktree, slug: p.slug, root: p.root, denied: o.denied, owned: o.owned });
  if (!now.ok) return out(now);
  if (now.preview.digest !== p.digest || o.consent !== consentDigest(p, o.contents)) return out(fail('changed'));
  const state = now.preview.state; // code review L4: never the caller's copy
  const bad = checkContents(o.contents, p.root);
  if (bad) return out(bad);
  const abs = path.join(p.worktree, p.root);
  let cur = p.worktree;
  try {
    for (const seg of p.root.split('/')) {
      cur = path.join(cur, seg);
      try { mkdirSync(cur, { mode: 0o755 }); } catch (e) { if (errno(e) !== 'EEXIST') throw e; }
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) return out(fail('symlink'));
      if (!st.isDirectory()) return out(fail('not-directory'));
      if (deniedHit(realpathSync.native(cur), o.denied!)) return out(fail('native-store'));
    }
  } catch { return out(fail('write-failed')); }
  const sameRoot = () => fold(realOr(abs)) === fold(abs);
  if (!sameRoot()) return out(fail('changed'));
  for (const n of ARTIFACTS) {
    const target = path.join(abs, n);
    const data = o.contents[n];
    try {
      o.beforeStep?.('write', n);
      if (state[n] === null) {
        const tmp = path.join(abs, `.${n}.${randomUUID()}.tmp`);
        writeExclusive(tmp, data, 0o644);
        try { o.beforeStep?.('link', n); linkSync(tmp, target); } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
      } else {
        if (sha(readSafe(target)) !== state[n]) return out(fail('occupied', { artifact: n }));
        atomicWrite(target, data, 0o644, () => o.beforeStep?.('link', n));
      }
      written[n] = sha(data);
    } catch (e) {
      return out(fail(errno(e) === 'EEXIST' ? 'occupied' : 'write-failed', { artifact: n }));
    }
  }
  try { fsyncDir(abs); } catch { return out(fail('write-failed')); }
  return sameRoot() ? { ok: true, written } : out(fail('changed'));
}

function readInputs(worktree: string, root: string, denied: string[] | null): { ok: true; repoKey: string; wt: string; bytes: Record<Input, Buffer> } | Fail {
  const l = locate(worktree, root, denied);
  if ('ok' in l) return l;
  const bytes = {} as Record<Input, Buffer>;
  for (const [k, n] of INPUTS) {
    try { bytes[k] = readSafe(path.join(l.abs, n)); } catch (e) { return fail(readCode(e), { artifact: n }); }
  }
  return { ok: true, repoKey: l.repoKey, wt: l.wt, bytes };
}

const qDigest = (q: Question) => sha(JSON.stringify({ id: q.id, text: q.text, blocking: q.blocking, default: q.default ?? null }));
type Decision = { id: string; kind: 'answer' | 'default'; qDigest: string; text: string };

/** Exported for the reporter's ownership baseline (V1M-T15a review L10): what approval wrote. */
export function renderDecisions(slug: string, ds: Decision[]): string {
  const body = ds.map((d) => `## ${d.id}\n\n${d.kind === 'answer' ? 'Answered' : 'Default accepted'}: ${d.text}\n`).join('\n');
  return `# Decisions\n\nMission: ${slug}\n\n${ds.length ? body : 'No decisions yet.\n'}`;
}

/** texts are exactly what reviewedDigest covers (code review L3): T15 shows these, never a separate read. */
export interface Reviewed { ok: true; reviewedDigest: string; locks: Problem[]; tasks: { id: string; role: string; tier: string; dispatchable: boolean }[]; texts: Record<Input, string>; repoKey: string;
  /** XAIBO-PROD-649 (V1M-T15d code review 2): the questions and decisions this same read bound. */
  questions: Question[]; decided: Decision[] }
export interface Snapshot { schema: 1; profile: string; repoKey: string; worktree: string; slug: string; root: string; prd: string; plan: string; tasks: string; digests: Record<Input, string>; decisions: Decision[] }

/** In memory per draft. ponytail: answers, acceptances and owned digests are lost on restart (the owner re-accepts; files written
 *  before the restart read as foreign until removed); persist them in T15 if that hurts. */
export function createIntake(o: { store: MissionStore; worktree: string; slug: string; root?: string; denied: string[] | null; profile: string; beforeStep?: Step }) {
  const owned: Partial<Record<Name, string>> = {};
  const answers = new Map<string, Decision>();
  let pending: { preview: Preview; contents: Contents } | null = null;
  const root = o.root ?? `docs/missions/${o.slug}`;
  // code review M1: slug, root and profile are checked once for every method, not only on the write path
  const config: Fail | null = typeof o.slug !== 'string' || !SLUG.test(o.slug) || typeof o.profile !== 'string' || !SLUG.test(o.profile) ? fail('invalid')
    : typeof root !== 'string' || !rootOk(root) ? fail('invalid-root') : null;

  const questions = (): Question[] | Fail => {
    if (config) return config;
    const r = readInputs(o.worktree, root, o.denied);
    if (!r.ok) return r;
    const v = validateTasks(r.bytes.tasks, { missionRoot: root });
    return v.doc ? v.doc.questions : fail('tasks-invalid', { artifact: 'tasks.json' });
  };
  const decide = (qid: string, make: (q: Question) => Decision | Fail): { ok: true } | Fail => {
    const qs = questions();
    if (!Array.isArray(qs)) return qs;
    const q = qs.find((x) => x.id === qid);
    if (!q) return fail('not-found');
    const d = make(q);
    if ('ok' in d) return d;
    answers.set(q.id, d);
    return { ok: true };
  };
  const decisions = (qs: Question[]) => qs.flatMap((q) => { const a = answers.get(q.id); return a && a.qDigest === qDigest(q) ? [a] : []; })
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  function review(): (Reviewed & { bytes: Buffer; doc?: TasksDoc; repoKey: string }) | Fail {
    if (config) return config;
    const r = readInputs(o.worktree, root, o.denied);
    if (!r.ok) return r;
    const text = {} as Record<Input, string>;
    for (const [k, n] of INPUTS) { try { text[k] = decoder.decode(r.bytes[k]); } catch { return fail('encoding', { artifact: n }); } }
    if (r.bytes.prd.length + r.bytes.plan.length + r.bytes.tasks.length > MAX_INPUT_BYTES) return fail('too-large');
    const locks: Problem[] = [];
    for (const [k, n] of INPUTS) { const p = textProblem(text[k]); if (p) locks.push({ code: p.code, at: p.pattern ?? n }); }
    const v = validateTasks(r.bytes.tasks, { missionRoot: root });
    locks.push(...v.problems);
    const qs = v.doc?.questions ?? [];
    for (const q of qs) {
      const a = answers.get(q.id);
      if (a && a.qDigest === qDigest(q)) continue;
      if (q.default !== undefined) locks.push({ code: 'unresolved-default', at: q.id }); // every default is accepted individually (EC-121)
      else if (q.blocking) locks.push({ code: 'unanswered', at: q.id });
    }
    const snap: Snapshot = { schema: 1, profile: o.profile, repoKey: r.repoKey, worktree: r.wt, slug: o.slug, root, ...text,
      digests: { prd: sha(r.bytes.prd), plan: sha(r.bytes.plan), tasks: sha(r.bytes.tasks) }, decisions: decisions(qs) };
    const bytes = Buffer.from(JSON.stringify(snap));
    return { ok: true, reviewedDigest: sha(bytes), locks, bytes, repoKey: r.repoKey, texts: text, decided: snap.decisions, questions: v.doc?.questions ?? [], ...(v.doc ? { doc: v.doc } : {}),
      tasks: (v.doc?.tasks ?? []).map((t) => ({ id: t.id, role: t.role, tier: t.tier, dispatchable: dispatchable(t) })) };
  }

  /** Rewrites an output this intake wrote; never a file someone else changed. */
  function rewriteOwned(n: Name, data: string): boolean {
    const l = locate(o.worktree, root, o.denied);
    if ('ok' in l || textProblem(data)) return false;
    const target = path.join(l.abs, n);
    try {
      if (sha(readSafe(target)) !== owned[n]) return false;
      atomicWrite(target, data, 0o644);
      fsyncDir(l.abs);
      owned[n] = sha(data);
      return true;
    } catch { return false; }
  }

  return {
    preview: () => config ?? previewRoot({ worktree: o.worktree, slug: o.slug, root: o.root, denied: o.denied, owned }),

    /** The exact five contents and the consent digest the owner is shown before anything is written. */
    prepare(d: { prd: string; plan: string; tasks: string }): { ok: true; preview: Preview; contents: Contents; consent: string } | Fail {
      if (config) return config;
      const p = previewRoot({ worktree: o.worktree, slug: o.slug, root: o.root, denied: o.denied, owned });
      if (!p.ok) return p;
      const qs = questions();
      const contents: Contents = { 'prd.md': d?.prd, 'plan.md': d?.plan, 'tasks.json': d?.tasks,
        'decisions.md': renderDecisions(o.slug, Array.isArray(qs) ? decisions(qs) : []), 'report.md': REPORT };
      const bad = checkContents(contents, p.preview.root);
      if (bad) return bad;
      pending = { preview: p.preview, contents };
      return { ok: true, preview: p.preview, contents, consent: consentDigest(p.preview, contents) };
    },

    write(consent: string) {
      if (!pending) return { ...fail('invalid'), written: {} };
      const w = writeArtifacts({ ...pending, consent, owned, denied: o.denied, beforeStep: o.beforeStep });
      Object.assign(owned, w.written);
      return w;
    },

    answer(qid: string, text: string) {
      if (config) return config;
      if (typeof text !== 'string' || !text.trim() || text.length > MAX_ANSWER) return fail('invalid');
      const p = textProblem(text);
      if (p) return fail(p.code, p.pattern ? { pattern: p.pattern } : {});
      return decide(qid, (q) => ({ id: q.id, kind: 'answer', qDigest: qDigest(q), text }));
    },

    acceptDefault(qid: string) {
      return decide(qid, (q) => (q.default === undefined ? fail('no-default') : { id: q.id, kind: 'default', qDigest: qDigest(q), text: q.default }));
    },

    review(): Reviewed | Fail {
      const r = review();
      return r.ok ? { ok: true, reviewedDigest: r.reviewedDigest, locks: r.locks, tasks: r.tasks, texts: r.texts, repoKey: r.repoKey, questions: r.questions, decided: r.decided } : r;
    },

    /** One run against exactly the reviewed inputs. Idempotent through the command id. */
    approve(c: { reviewedDigest: string; commandId: string }): { ok: true; runId: string; inputsDigest: string; decisions: 'written' | 'failed' } | (Fail & { locks?: Problem[] }) {
      const r = review();
      if (!r.ok) return r;
      if (r.locks.length) return { ...fail('locked'), locks: r.locks };
      if (r.reviewedDigest !== c.reviewedDigest) return fail('changed');
      if (!r.doc) return fail('tasks-invalid');
      if (r.bytes.length > MAX_SNAPSHOT_BYTES) return fail('too-large');
      const snap = o.store.putSnapshot({ commandId: `${c.commandId}:inputs`, kind: 'artifact', content: r.bytes });
      if (!snap.ok) return fail(snap.code);
      const run = o.store.createRun({ commandId: c.commandId, repoKey: r.repoKey, root, taskIds: r.doc.tasks.map((t) => t.id), inputsDigest: snap.value });
      if (!run.ok) return fail(run.code);
      const ds = (JSON.parse(r.bytes.toString('utf8')) as Snapshot).decisions;
      const wrote = rewriteOwned('decisions.md', renderDecisions(o.slug, ds)); // an output: its failure never undoes approval
      return { ok: true, runId: run.value.runId, inputsDigest: snap.value, decisions: wrote ? 'written' : 'failed' };
    },
  };
}

/** The approved inputs from the private snapshot (re-hashed by the store); dispatch reads these, never the repo. */
export function approvedInputs(o: { store: MissionStore; runId: string }): (Snapshot & { doc: TasksDoc }) | 'unavailable' {
  const run = o.store.run(o.runId);
  if (!run || run === 'unavailable' || !run.inputsDigest) return 'unavailable';
  const bytes = o.store.getSnapshot(run.inputsDigest);
  if (bytes === 'unavailable') return 'unavailable';
  try {
    const s = JSON.parse(Buffer.from(bytes).toString('utf8')) as Snapshot;
    if (s.schema !== 1 || typeof s.prd !== 'string' || typeof s.plan !== 'string' || typeof s.tasks !== 'string') return 'unavailable';
    const v = validateTasks(Buffer.from(s.tasks), { missionRoot: s.root });
    return v.doc ? { ...s, doc: v.doc } : 'unavailable';
  } catch { return 'unavailable'; }
}

/** XAIBO-PROD-661 (V1M-T17a1, EC-132, review L10): removes the temps atomicWrite leaves when a process dies between its write and
 *  rename: exactly `.<name>.<uuid v4>.tmp`, a regular file (lstat, never a link) owned by us. Writes are synchronous in one process, so
 *  any match found before a write is orphaned. Best effort; never any other file. */
const UUID4 = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
export function sweepTemps(dir: string, name: string): void {
  const re = new RegExp('^\\.' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.' + UUID4 + '\\.tmp$'); // security review N6
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!re.test(n)) continue;
    const p = path.join(dir, n);
    try { const st = lstatSync(p); if (st.isFile() && st.uid === process.getuid?.()) unlinkSync(p); } catch { /* gone or not ours */ }
  }
}

/** V1M-T14 code review M-2: the one hardened rewrite of a mission-owned file (report): locate (resolved root, denied stores, no
 *  symlinked components), readSafe (no links, FIFOs or hard links), textProblem on the whole text, the file must hash to an accepted
 *  digest, beforeWrite records intent, and the target is re-hashed just before the rename (an owner edit in between is never overwritten).
 *  With create (XAIBO-PROD-681), a target that does not exist is created by link, never rename, so a file that appears meanwhile stays. */
export function rewriteAt(o: { worktree: string; root: string; denied: string[] | null; name: Name; data: string; accept: Set<string>; beforeWrite: () => boolean; create?: boolean }):
  'written' | 'edited' | 'removed' | 'path' | 'text' | 'write-failed' | 'unavailable' {
  const l = locate(o.worktree, o.root, o.denied);
  if ('ok' in l) return 'path';
  if (textProblem(o.data)) return 'text';
  sweepTemps(l.abs, o.name); // XAIBO-PROD-661 (EC-132, review L10): our own orphaned temps only
  const target = path.join(l.abs, o.name);
  let cur: string;
  try { cur = sha(readSafe(target)); } catch (e) {
    if (errno(e) !== 'ENOENT') return 'write-failed';
    if (!o.create) return 'removed';
    // XAIBO-PROD-681 (Gate M GM-2 c1): never created (no write of ours landed): created exclusively, so a file that appears meanwhile is the owner's
    if (!o.beforeWrite()) return 'unavailable';
    // ponytail: a crash between the link and the caller's 'written' row leaves only an intent row, so an owner removal before the next
    // checkpoint is recreated once (Xaibo's own report, no owner data lost); so is a placeholder the non-production intake write left
    const tmp = path.join(l.abs, `.${o.name}.${randomUUID()}.tmp`);
    let linked = false;
    try {
      writeExclusive(tmp, o.data, 0o644);
      try { linkSync(tmp, target); linked = true; } finally { try { unlinkSync(tmp); } catch { /* gone */ } }
      fsyncDir(l.abs);
    } catch (e2) { return linked ? 'written' : errno(e2) === 'EEXIST' ? 'edited' : 'write-failed'; } // GM-2 review F1: a landed link is ours
    return 'written';
  }
  if (!o.accept.has(cur)) return 'edited';
  if (!o.beforeWrite()) return 'unavailable';
  try {
    atomicWrite(target, o.data, 0o644, () => {
      let now: Buffer;
      // XAIBO-PROD-687 (DL-10): only this read's ENOENT is an owner removal; a temp or rename ENOENT stays write-failed
      try { now = readSafe(target); } catch (e) { throw errno(e) === 'ENOENT' ? Object.assign(new Error('removed'), { code: 'REMOVED' }) : e; }
      if (!o.accept.has(sha(now))) throw Object.assign(new Error('edited'), { code: 'EDITED' });
    });
    fsyncDir(l.abs);
  } catch (e) { const k = (e as { code?: string }).code; return k === 'EDITED' ? 'edited' : k === 'REMOVED' ? 'removed' : 'write-failed'; }
  return 'written';
}

/** Approved inputs still on disk as approved? A changed, missing or unreadable input (or snapshot) pauses an approved or running
 *  run (reason inputs-changed) with a fresh command id each time; a draft run has no pause edge and only reports. T11 calls this
 *  before every dispatch and before resume. Always the snapshot's own worktree and root. */
export function verifyInputs(o: { store: MissionStore; runId: string; denied: string[] | null; pause?: boolean }): { ok: true } | { ok: false; code: 'changed'; artifacts: string[] } | { ok: false; code: 'unavailable' } {
  const run = o.store.run(o.runId);
  if (!run || run === 'unavailable') return { ok: false, code: 'unavailable' };
  // V1M-T11 review H5: authorize uses pause:false; the caller's loseAuthority pauses, drops and stops in one place
  const pause = () => (o.pause !== false && (run.state === 'approved' || run.state === 'running')
    ? o.store.transitionRun({ commandId: randomUUID(), runId: o.runId, to: 'paused', actor: 'service', reason: 'inputs-changed' }).ok : true);
  const s = approvedInputs(o);
  if (s === 'unavailable') { pause(); return { ok: false, code: 'unavailable' }; }
  const l = locate(s.worktree, s.root, o.denied);
  if ('ok' in l) { pause(); return { ok: false, code: 'unavailable' }; } // code review L2: could not check is not changed
  const changed = INPUTS.filter(([k, n]) => {
    try { return sha(readSafe(path.join(l.abs, n))) !== s.digests[k]; } catch { return true; }
  }).map(([, n]) => n);
  if (!changed.length) return { ok: true };
  return pause() ? { ok: false, code: 'changed', artifacts: changed } : { ok: false, code: 'unavailable' };
}
