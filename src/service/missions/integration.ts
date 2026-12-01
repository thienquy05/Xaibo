// XAIBO-PROD-643 (V1M-T12; design .handoff/v1m-t12-design.md v2 and its security review): serial local integration. One active
// integration per repository; a deterministic chain of per-task commits built from the CHECKED bytes with git plumbing on a private
// index under the data dir (git runs with --git-dir <common dir> from that private dir, so the owner's index, HEAD and worktree are never
// in scope); a fixed identity, the pinned target commit's committer time as the date, no signing. Only an allowlist of plumbing commands
// runs, through the isolated prefix and a config preflight; there is no merge, push, fetch, remote, pull, rebase, checkout or archive
// anywhere. A moved target, a later edit, a base that no longer matches the chain, or an adverse or stale review refuses. The candidate is
// materialized from its own tree, frozen, proven equal to that tree, checked under containment, reviewed bound to its head and snapshot,
// and prepared as local PR text on a local branch the engine names (never the target).
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { privateDir } from '../fs-private.ts';
import { resolveRepository } from '../history/repository.ts';
import { run as defaultRun, succeeded, type RunResult } from '../spawn.ts';
import { gitArgsPrefix, gitEnv, preflightProblem } from '../worktrees/engine.ts';
import { containmentValid, type ContainmentRecord } from './containment.ts';
import type { MissionStore } from './journal.ts';
import { preparePr } from './pr.ts';
import { hasMarkers, resolutionTier } from './escalation.ts';
import type { ChangeFile } from './policy.ts';
import { storedGrant } from './grant.ts';
import { claimConflict, claimKey } from './tasks.ts';
import { changes, freeze, rehash, SNAP_LIMITS, type OidFormat } from './snapshot.ts';
import { fold, type TasksDoc } from './tasks.ts';
import { canaryHeld, type CheckResult, type CheckRunner, type CheckSpec } from './verification.ts';
import { CEILINGS } from './ceilings.ts';

/** Review L5: the only git subcommands integration ever runs. */
export const INTEGRATION_GIT = ['config', 'rev-parse', 'read-tree', 'ls-files', 'ls-tree', 'cat-file', 'hash-object', 'update-index', 'write-tree', 'commit-tree', 'update-ref', 'for-each-ref', 'diff-tree'];
const OID = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const ZERO = (o: string) => '0'.repeat(o.length);
type Fail = { ok: false; code: string; stop?: string[] };
type Ok<T> = { ok: true; value: T };
const IDENT = { GIT_AUTHOR_NAME: 'Xaibo Mission', GIT_AUTHOR_EMAIL: 'mission@example.invalid', GIT_COMMITTER_NAME: 'Xaibo Mission', GIT_COMMITTER_EMAIL: 'mission@example.invalid' };
const EXTRA = ['commit.gpgSign=false', 'i18n.commitEncoding=UTF-8', 'core.splitIndex=false', 'core.untrackedCache=false', 'core.autocrlf=false', 'core.safecrlf=false'].flatMap((c) => ['-c', c]);

/** Review L1: git's ref-name rules for the names integration builds or reads. */
export function refName(n: string): boolean {
  return /^[A-Za-z0-9._/-]{1,200}$/.test(n) && !n.startsWith('-') && !n.startsWith('/') && !n.endsWith('/') && !n.endsWith('.') && !n.includes('..') && !n.includes('//')
    && n.split('/').every((s) => s !== '' && !s.startsWith('.') && !s.endsWith('.lock'));
}
const nests = (a: string, b: string) => { const x = fold(a), y = fold(b); return x === y || x.startsWith(y + '/') || y.startsWith(x + '/'); };
/** Review M6: topological order with a task-id tie-break (Kahn's algorithm over a sorted ready set). */
export function integrationOrder(doc: TasksDoc): string[] {
  const left = new Map(doc.tasks.map((t) => [t.id, new Set(t.deps)]));
  const out: string[] = [];
  while (left.size) {
    const ready = [...left].filter(([, d]) => [...d].every((x) => !left.has(x))).map(([id]) => id).sort();
    if (!ready.length) break; // a cycle: the doc validator refuses these; nothing more is ordered
    for (const id of ready) { out.push(id); left.delete(id); }
  }
  return out;
}
const MAX_BLOB = 64 * 1024 * 1024; // freeze refuses larger files anyway (code review L-7)
const safePath = (p: string) => p.length > 0 && p.length < 4096 && p === p.normalize('NFC') && !/[\u{0}-\u{1F}\u{7F}]/u.test(p) && p.split('/').every((s) => s !== '' && s !== '.' && s !== '..' && fold(s) !== '.git');

/** diff-tree -z --raw --numstat: raw records (":old new oidA oidB S" then the path), then "added\tdeleted\tpath"; '-' counts are binary. */
function parseRawNumstat(out: string): ChangeFile[] | null {
  const tok = out.split('\0');
  if (tok.at(-1) === '') tok.pop();
  const files = new Map<string, ChangeFile>();
  let i = 0;
  for (; i < tok.length && tok[i]!.startsWith(':'); i += 2) {
    const m = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([AMDT])$/.exec(tok[i]!);
    const p = tok[i + 1];
    if (!m || p === undefined) return null;
    files.set(p, { path: p, added: null, deleted: null, oldMode: m[1] === '000000' ? null : m[1]!, mode: m[2] === '000000' ? null : m[2]!, removed: m[3] === 'D' });
  }
  for (; i < tok.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(tok[i]!);
    const f = m ? files.get(m[3]!) : undefined;
    if (!m || !f) return null;
    if (m[1] === '-' || m[2] === '-') { f.binary = true; f.added = 0; f.deleted = 0; } else { f.added = Number(m[1]); f.deleted = Number(m[2]); }
  }
  return [...files.values()].every((f) => f.added !== null) ? [...files.values()] : null;
}

export function createIntegration(o: {
  store: MissionStore; git: string; dataDir: string; target: string; allowedUids: number[]; oidFormat: OidFormat;
  template: { repoKey: string; repoTop: string; base: string; branchPrefix: string }; authorize: () => { ok: boolean; code?: string };
  /** The run's approved tasks doc (deps and order come only from it: code review M-3). */
  doc: TasksDoc;
  run?: typeof defaultRun;
}) {
  const order = integrationOrder(o.doc);
  const depsOf = new Map(o.doc.tasks.map((t) => [t.id, t.deps]));
  const runGit = o.run ?? defaultRun;
  const busy = new Set<string>(); // review M5: one builder per integration in this process
  const dirOf = (id: string) => path.join(o.dataDir, 'missions', 'integration', id);
  const ensure = (id: string) => { mkdirSync(path.dirname(dirOf(id)), { recursive: true, mode: 0o700 }); privateDir(dirOf(id)); };
  let common: string | null = null;

  const exec = (args: string[], ctx: { cwd: string; gitDir?: string; index?: string; env?: Record<string, string>; maxBytes?: number }): Promise<RunResult> => {
    if (!INTEGRATION_GIT.includes(args[0]!)) throw new Error('integration: git ' + args[0] + ' is not allowed');
    return runGit(o.git, [...gitArgsPrefix(ctx.cwd, o.dataDir), ...EXTRA, ...(ctx.gitDir ? ['--git-dir', ctx.gitDir] : []), ...args],
      { timeoutMs: 30_000, maxBytes: ctx.maxBytes ?? 1 << 20, env: { ...gitEnv(o.dataDir), ...(ctx.index ? { GIT_INDEX_FILE: ctx.index } : {}), ...(ctx.env ?? {}) } });
  };
  /** The engine's config preflight plus gpg.* and tar.* (review M2), in the same context as the call. */
  const preflight = async (ctx: { cwd: string; gitDir?: string }): Promise<string | null> => {
    const r = await exec(['config', '--list', '--show-scope', '-z'], ctx);
    if (!succeeded(r)) return 'git-failed';
    const out = r.stdout.toString('utf8');
    if (out.split('\0').some((x, i, a) => i % 2 === 1 && a[i - 1] !== 'command' && /^(gpg|tar)\./i.test(x))) return 'config';
    return preflightProblem(out);
  };
  const plumb = async (id: string, args: string[], extra: { env?: Record<string, string>; maxBytes?: number; index?: string } = {}): Promise<RunResult | Fail> => {
    if (!common) return { ok: false, code: 'unavailable' }; // XAIBO-PROD-680 (GM-1 b2): never git without the repository's own git dir
    const cwd = dirOf(id);
    const ctx = { cwd, gitDir: common!, index: path.join(cwd, 'index'), ...extra };
    const p = await preflight({ cwd, gitDir: common! }); // its own output bound, never the call's
    if (p) return { ok: false, code: p };
    return exec(args, ctx);
  };
  const isFail = (x: RunResult | Fail): x is Fail => 'ok' in x;
  const text = (r: RunResult) => r.stdout.toString('utf8').trim();
  const revParse = async (id: string, ref: string): Promise<string | null | Fail> => {
    const r = await plumb(id, ['rev-parse', '--verify', '-q', '--end-of-options', ref + '^{commit}']);
    if (isFail(r)) return r;
    if (succeeded(r) && OID.test(text(r))) return text(r);
    // GM-7 review 1: only git's own quiet "no such ref" (exit 1, nothing printed) means missing; any other failure is its own code
    return r.code === 1 && !r.timedOut && !r.overflow && !r.error && !text(r) ? null : { ok: false, code: 'git-failed' };
  };
  const lsTree = async (id: string, rev: string): Promise<{ mode: string; oid: string; path: string; size: number }[] | Fail> => {
    const r = await plumb(id, ['ls-tree', '-r', '-z', '-l', '--full-tree', rev], { maxBytes: 64 << 20 });
    if (isFail(r)) return r;
    if (!succeeded(r)) return { ok: false, code: 'git-failed' };
    const out: { mode: string; oid: string; path: string; size: number }[] = [];
    for (const line of r.stdout.toString('utf8').split('\0').filter(Boolean)) {
      const m = /^(\d{6}) (\w+) ([0-9a-f]+) +(-|\d+)\t(.*)$/s.exec(line);
      if (!m) return { ok: false, code: 'git-failed' };
      out.push({ mode: m[1]!, oid: m[3]!, path: m[5]!, size: m[4] === '-' ? 0 : Number(m[4]) });
    }
    return out;
  };
  // code review L-9: a leading underscore can never be a task id, so the name never collides with a task branch
  // XAIBO-PROD-655 (V1M-T15j review M6): one ref per integration (the first keeps the plain name), so a later finish never moves a branch
  // an earlier prepared PR names
  const refFor = (runId: string) => { const n = o.store.integrationsOf(runId).length; return o.template.branchPrefix.replace(/\/+$/, '') + '/_integration-' + runId.slice(0, 8) + (n ? '-' + (n + 1) : ''); };
  const pending = new Map<string, { dir: string; digest: string; head: string }>(); // review L10: one frozen candidate per integration
  const preparing = new Set<string>(); // T15j code review M5: one prepare in flight per integration
  const dropPending = (id: string) => { const p = pending.get(id); if (p) { rmSync(p.dir, { recursive: true, force: true }); pending.delete(id); } };
  /** Code review M-4: a branch some worktree has checked out is never moved under it (HEAD files of the common dir and its worktrees). */
  const checkedOut = (ref: string): boolean => {
    if (!common) return true; // XAIBO-PROD-680: unknown reads as checked out (fail closed)
    const want = fold('ref: refs/heads/' + ref); // re-review 2: a case variant on a case-insensitive volume is the same branch
    const heads = [path.join(common!, 'HEAD')];
    try { for (const w of readdirSync(path.join(common!, 'worktrees'))) heads.push(path.join(common!, 'worktrees', w, 'HEAD')); } catch { /* no linked worktrees */ }
    return heads.some((h) => { try { return fold(readFileSync(h, 'utf8').trim()) === want; } catch { return false; } });
  };
  /** XAIBO-PROD-680 (GM-1 b2/b3, design review 4): the repository identity as begin checks it, then the common dir once, so a restarted
   *  service (no begin in this process) still runs git only with the repository's own git dir. */
  const open = async (): Promise<Fail | null> => {
    const repo = resolveRepository(o.template.repoTop);
    if (repo.kind !== 'repository' || repo.key !== o.template.repoKey || repo.worktree !== o.template.repoTop.normalize('NFC')) return { ok: false, code: 'identity' };
    if (common) return null;
    const p = await preflight({ cwd: o.template.repoTop }); // code review L-1: before the first call too
    if (p) return { ok: false, code: p };
    const r = await exec(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: o.template.repoTop });
    if (!succeeded(r)) return { ok: false, code: 'git-failed' };
    common = text(r);
    return null;
  };
  const end = (id: string, to: 'invalidated' | 'failed', reason: string) => o.store.endIntegration({ commandId: 'integration-end:' + id + ':' + reason, integrationId: id, to, reason });
  /** The target as observed now (code review L-2: the observed head is what the store compares). */
  const targetNow = async (id: string, targetHead: string): Promise<{ head: string } | Fail> => {
    const t = await revParse(id, 'refs/heads/' + o.target);
    if (t !== null && typeof t === 'object') return t;
    if (t !== targetHead) { end(id, 'invalidated', 'target-moved'); return { ok: false, code: 'target-moved' }; }
    return { head: t };
  };

  return {
    /** Pins the target (it must still be the grant's base: review H1), checks the integration ref name and that nothing foreign holds it. */
    async begin(c: { runId: string }): Promise<Ok<string> | Fail> {
      const run = o.store.run(c.runId);
      if (!run || run === 'unavailable') return { ok: false, code: 'not-found' };
      // review L7 / wrong repo: refused before any git call
      if (!o.store.integrationRepoMatches(c.runId, o.template.repoKey)) return { ok: false, code: 'identity' };
      // code review M-5: repoTop really is the template's repository (as the engine checks at every use)
      const repo = resolveRepository(o.template.repoTop);
      if (repo.kind !== 'repository' || repo.key !== o.template.repoKey || repo.worktree !== o.template.repoTop.normalize('NFC')) return { ok: false, code: 'identity' };
      if (!o.authorize().ok) return { ok: false, code: 'authority' };
      const ref = refFor(c.runId);
      if (!refName(o.target) || !refName(ref) || nests(ref, o.target)) return { ok: false, code: 'ref-name' };
      const op = await open();
      if (op) return op;
      const probeId = 'probe-' + c.runId.slice(0, 8);
      ensure(probeId);
      const head = await revParse(probeId, 'refs/heads/' + o.target);
      if (head !== null && typeof head === 'object') return head;
      if (head !== o.template.base) return { ok: false, code: 'target-moved' };
      const at = await revParse(probeId, 'refs/heads/' + ref);
      if (at !== null && typeof at === 'object') return at;
      if (at !== null && !o.store.journaledHeads(c.runId, ref).includes(at)) return { ok: false, code: 'ref-foreign' };
      if (checkedOut(ref)) return { ok: false, code: 'ref-checked-out' };
      const refs = await plumb(probeId, ['for-each-ref', '--format=%(refname)', 'refs/heads/']);
      if (isFail(refs)) return refs;
      if (text(refs).split('\n').some((r) => r !== 'refs/heads/' + ref && fold(r) === fold('refs/heads/' + ref))) return { ok: false, code: 'ref-collision' };
      const b = o.store.beginIntegration({ commandId: 'integration-begin:' + c.runId + ':' + Date.now(), runId: c.runId, repoKey: o.template.repoKey, target: o.target, targetHead: head, ref });
      if (!b.ok) return { ok: false, code: b.code };
      ensure(b.value);
      const rt = await plumb(b.value, ['read-tree', head]);
      if (isFail(rt) || !succeeded(rt)) { end(b.value, 'failed', 'git-failed'); return { ok: false, code: 'git-failed' }; }
      return { ok: true, value: b.value };
    },

    /** XAIBO-PROD-680 (GM-1 b3, design review 5): the prepared candidate branch still points at the journaled chain head; read from the
     *  run's probe dir (the integration's own dir may be gone); a git failure is its own code, never "moved". */
    async candidateIntact(integrationId: string): Promise<Ok<boolean> | Fail> {
      const row = o.store.integration(integrationId);
      if (!row) return { ok: false, code: 'not-found' };
      const op = await open();
      if (op) return op;
      const probeId = 'probe-' + row.runId.slice(0, 8);
      ensure(probeId);
      const at = await revParse(probeId, 'refs/heads/' + row.ref);
      if (at !== null && typeof at === 'object') return at;
      const target = await revParse(probeId, 'refs/heads/' + o.target); // GM-7 (Codex round 2): and the target where it was pinned
      if (target !== null && typeof target === 'object') return target;
      return { ok: true, value: at === row.chainHead && target === row.targetHead };
    },

    /** One verified task onto the chain from its re-frozen checked bytes (review H1/H2/M5/M6). */
    async integrateNext(c: { runId: string; integrationId: string; taskId: string }): Promise<Ok<string> | Fail> {
      const op = await open(); // XAIBO-PROD-680 (design review 4)
      if (op) return op;
      if (busy.has(c.integrationId) || pending.has(c.integrationId) || preparing.has(c.integrationId)) return { ok: false, code: 'busy' }; // T15j security H1
      busy.add(c.integrationId);
      const temp: string[] = [];
      try {
        if (!o.authorize().ok) return { ok: false, code: 'authority' };
        const row = o.store.integration(c.integrationId);
        if (!row || row.runId !== c.runId || row.state !== 'building') return { ok: false, code: 'invalid' };
        // code review H-1: read-only pre-checks before any git call: order, verified, deps, the store's own inputs
        const steps = new Set(o.store.integrationSteps(c.integrationId).map((s) => s.taskId));
        const next = order.find((id) => !steps.has(id) && !['parked', 'failed'].includes(String(o.store.task(c.runId, id)?.state)));
        if (next !== c.taskId) return { ok: false, code: next === undefined || !order.includes(c.taskId) ? 'invalid' : 'order' };
        if (o.store.task(c.runId, c.taskId)?.state !== 'verified') return { ok: false, code: 'evidence' };
        const deps = depsOf.get(c.taskId) ?? [];
        if (!deps.every((x) => steps.has(x))) return { ok: false, code: 'deps' };
        const ev = o.store.taskCheck(c.runId, c.taskId);
        const src = o.store.integrationSource(c.runId, c.taskId);
        if (!ev || !src || ev.attemptId !== src.attemptId || !OID.test(src.base)) return { ok: false, code: 'evidence' };
        if (checkedOut(row.ref)) return { ok: false, code: 'ref-checked-out' }; // re-review 1: before anything is journaled
        // the private index always starts from the journaled chain head: nothing a refused step wrote survives (code review H-1, M4)
        const reset = await plumb(c.integrationId, ['read-tree', row.chainHead]);
        if (isFail(reset) || !succeeded(reset)) return { ok: false, code: 'git-failed' };
        const moved = await targetNow(c.integrationId, row.targetHead);
        if ('ok' in moved) return moved;
        const snaps = path.join(dirOf(c.integrationId), 'snap-' + c.taskId.replace(/[^A-Za-z0-9._-]/g, '_') + '-' + Date.now());
        privateDir(snaps);
        temp.push(snaps);
        const f = freeze({ worktree: src.path, into: snaps, allowedUids: o.allowedUids, oidFormat: o.oidFormat });
        if (!f.ok) return { ok: false, code: f.code };
        if (f.snapshot.digest !== ev.snapshotDigest) { // the bytes differ from the checked ones: a later edit
          o.store.invalidateEvidence({ commandId: 'later-edit:' + ev.checkId, evidenceId: ev.checkId, reason: 'later-edit' });
          return { ok: false, code: 'stale-evidence' };
        }
        const baseTree = await lsTree(c.integrationId, src.base);
        if ('ok' in baseTree) return baseTree;
        const ch = changes(f.snapshot, baseTree);
        if ('problem' in ch) return { ok: false, code: ch.problem };
        // V1M-T13 review M4: scope refusals of verified work are escalations
        // code review H-1: a store refusal of the escalation itself is returned (fail closed), never swallowed
        const scope = (code: string) => { const e = o.store.recordEscalation({ commandId: 'scope:' + c.integrationId + ':' + c.taskId + ':' + code, runId: c.runId, taskId: c.taskId, kind: 'scope', category: code, detail: { integrationId: c.integrationId } }); return { ok: false as const, code: e.ok ? code : e.code }; };
        if (ch.deleted.length) return scope('deletion');
        if (ch.changed.some((p) => !src.writePaths.includes(p) || !safePath(p))) return scope('unclaimed-change');
        // V1M-T13 review M3: conflict markers never reach a candidate
        if (ch.changed.some((p) => hasMarkers(readFileSync(path.join(f.snapshot.dir, p))))) {
          const e = o.store.recordEscalation({ commandId: 'markers:' + c.integrationId + ':' + c.taskId, runId: c.runId, taskId: c.taskId, kind: 'escalate', category: 'markers', detail: { integrationId: c.integrationId } });
          return { ok: false, code: e.ok ? 'markers' : e.code };
        }
        if (!ch.changed.length) return { ok: false, code: 'empty' };
        // review H1: every path in the private index must still be exactly what the task's base had (absent = absent)
        const idx = await plumb(c.integrationId, ['ls-files', '-s', '-z', '--full-name'], { maxBytes: 64 << 20 });
        if (isFail(idx)) return idx;
        if (!succeeded(idx)) return { ok: false, code: 'git-failed' };
        const index = new Map<string, string>();
        for (const l of idx.stdout.toString('utf8').split('\0').filter(Boolean)) { const m = /^(\d{6}) ([0-9a-f]+) \d\t(.*)$/s.exec(l); if (m) index.set(m[3]!, m[1] + ' ' + m[2]); }
        const baseMap = new Map(baseTree.map((e) => [e.path, e.mode + ' ' + e.oid]));
        // XAIBO-PROD-687 (DL-8): every folder prefix is compared too, so Docs/a on the chain and docs/b next collide
        const withDirs = (p: string) => p.split('/').map((_, i, a) => a.slice(0, i + 1).join('/'));
        // review L6: every original casing per fold, so a repo already holding Docs/ and docs/ still takes an edit under either
        const folded = new Map<string, Set<string>>();
        for (const x of [...index.keys()].flatMap(withDirs)) { const k = fold(x); folded.set(k, (folded.get(k) ?? new Set()).add(x)); }
        const conflicted = ch.changed.filter((p) => (index.get(p) ?? null) !== (baseMap.get(p) ?? null));
        if (conflicted.length) {
          // V1M-T13 review H1/H2/L6: park the task (verified or not) and every transitive dependent; record the paths and the chain tasks
          // whose claims cover them; launch nothing
          const against = [...steps].filter((id) => (o.doc.tasks.find((t) => t.id === id)?.claims ?? []).some((k) => conflicted.some((p) => claimConflict(claimKey(k), claimKey(p)))));
          const dependents: string[] = [];
          const walk = (id: string) => { for (const t of o.doc.tasks) if (t.deps.includes(id) && !dependents.includes(t.id)) { dependents.push(t.id); walk(t.id); } };
          walk(c.taskId);
          const rc = o.store.recordConflict({ commandId: 'conflict:' + c.integrationId + ':' + c.taskId, runId: c.runId, taskId: c.taskId, integrationId: c.integrationId, paths: conflicted.slice(0, CEILINGS.conflictPaths.max), pathsTotal: conflicted.length, against, dependents }); // XAIBO-PROD-666: the rest counted
          if (!rc.ok) return { ok: false, code: rc.code };
          return { ok: false, code: 'conflict', ...(rc.value.stop.length ? { stop: rc.value.stop } : {}) }; // the caller stops the parked work's launches
        }
        for (const p of ch.changed) {
          if ((index.get(p) ?? null) !== (baseMap.get(p) ?? null)) return { ok: false, code: 'conflict' };
          if (withDirs(p).some((x) => { const seen = folded.get(fold(x)); return seen !== undefined && !seen.has(x); })) return { ok: false, code: 'case-collision' };
        }
        // write the frozen bytes as blobs and prove each object id equals the checked snapshot entry
        const blobs = path.join(dirOf(c.integrationId), 'blobs-' + Date.now());
        privateDir(blobs);
        temp.push(blobs);
        const entries = ch.changed.map((p) => f.snapshot.entries.find((e) => e.path === p)!);
        const files = entries.map((e, i) => { const fp = path.join(blobs, String(i)); writeFileSync(fp, readFileSync(path.join(f.snapshot.dir, e.path)), { mode: 0o600 }); return fp; });
        const ho = await plumb(c.integrationId, ['hash-object', '-w', '--no-filters', '--', ...files]);
        if (isFail(ho)) return ho;
        const oids = succeeded(ho) ? text(ho).split('\n') : [];
        if (oids.length !== entries.length || entries.some((e, i) => oids[i] !== e.oid)) return { ok: false, code: 'bytes-changed' };
        const ui = await plumb(c.integrationId, ['update-index', '--add', ...entries.flatMap((e) => ['--cacheinfo', (e.kind === 'exec' ? '100755' : '100644') + ',' + e.oid + ',' + e.path])]);
        if (isFail(ui) || !succeeded(ui)) return { ok: false, code: 'git-failed' };
        const wt = await plumb(c.integrationId, ['write-tree']);
        if (isFail(wt) || !succeeded(wt) || !OID.test(text(wt))) return { ok: false, code: 'git-failed' };
        // review M6: the date is the pinned target commit's committer time, so the same inputs give the same commit
        const tc = await plumb(c.integrationId, ['cat-file', 'commit', row.targetHead]);
        if (isFail(tc) || !succeeded(tc)) return { ok: false, code: 'git-failed' };
        const when = /^committer .* (\d+) ([+-]\d{4})$/m.exec(tc.stdout.toString('utf8'));
        if (!when) return { ok: false, code: 'git-failed' };
        const date = when[1] + ' +0000';
        const ct = await plumb(c.integrationId, ['commit-tree', text(wt), '-p', row.chainHead, '--no-gpg-sign', '-m', 'mission ' + c.runId.slice(0, 8) + ': ' + c.taskId],
          { env: { ...IDENT, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
        if (isFail(ct) || !succeeded(ct) || !OID.test(text(ct))) return { ok: false, code: 'git-failed' };
        const commit = text(ct);
        const rec = o.store.integrateTask({ commandId: 'integration-step:' + c.integrationId + ':' + c.taskId, integrationId: c.integrationId, taskId: c.taskId, parent: row.chainHead, commit, snapshotDigest: f.snapshot.digest, deps });
        if (!rec.ok) return { ok: false, code: rec.code };
        // review M1: compare-and-swap, never deref, old value from the journal (zeros first), never the target
        const heads = o.store.journaledHeads(c.runId, row.ref);
        const prev = heads.length > 1 ? heads[heads.length - 2]! : null;
        const cur = await revParse(c.integrationId, 'refs/heads/' + row.ref);
        if (cur !== null && typeof cur === 'object') { end(c.integrationId, 'failed', 'git-failed'); return cur; } // GM-7 re-review: never left building behind the journal
        const old = cur === null ? ZERO(commit) : cur;
        if (cur !== null && cur !== prev && !heads.includes(cur)) { end(c.integrationId, 'failed', 'ref-foreign'); return { ok: false, code: 'ref-foreign' }; }
        if (checkedOut(row.ref)) { end(c.integrationId, 'failed', 'ref-checked-out'); return { ok: false, code: 'ref-checked-out' }; } // code review M-4, re-review 1
        const ur = await plumb(c.integrationId, ['update-ref', '--no-deref', 'refs/heads/' + row.ref, commit, old]);
        if (isFail(ur) || !succeeded(ur)) { end(c.integrationId, 'failed', 'ref-update'); return { ok: false, code: 'ref-update' }; }
        return { ok: true, value: commit };
      } finally {
        busy.delete(c.integrationId);
        for (const t of temp) rmSync(t, { recursive: true, force: true }); // code review L-8: copies never accumulate
      }
    },

    integratedBase: (runId: string, deps: string[]) => o.store.integratedBase(runId, deps),

    /** V1M-T15a (D-M-09 blocker, review H3/M4): the tier of an owner's resolution is measured here, never taken from a caller. The task
     *  worktree is frozen and written onto a private index over the chain head the conflict recorded (read from the store); one diff-tree
     *  (raw modes plus numstat) gives the FULL resolution diff; the contributing tasks and their claims come from the conflict row and the
     *  approved doc; the store records the measured snapshot, raises the tier only and latches large. */
    async measureResolution(c: { runId: string; taskId: string; conflictId: string; securityFailed?: boolean }):
      Promise<Ok<{ tier: 'small' | 'large'; reasons: string[]; measured: string }> | Fail> {
      if (!o.authorize().ok) return { ok: false, code: 'authority' };
      const op = await open(); // XAIBO-PROD-687: a freshly created engine (restart) opens first, as the other ops do
      if (op) return op;
      const conflict = o.store.escalations(c.runId).find((e) => e.id === c.conflictId && e.kind === 'conflict');
      if (!conflict || conflict.taskId !== c.taskId) return { ok: false, code: 'not-conflicted' };
      const det = conflict.detail as { chainHead?: unknown; against?: unknown; integrationId?: unknown } | null;
      const head = typeof det?.chainHead === 'string' && OID.test(det.chainHead) ? det.chainHead : null;
      const id = typeof det?.integrationId === 'string' && o.store.integration(det.integrationId)?.runId === c.runId ? det.integrationId : null;
      if (!head || !id || !common) return { ok: false, code: 'unmeasurable' };
      // code review 3: the policy is the run's approved one and the root is the mission's; a caller can only raise the tier
      const policy = storedGrant(o.store, c.runId)?.policy, missionRoot = o.store.runRoot(c.runId);
      if (!policy || missionRoot === null) return { ok: false, code: 'authority' };
      const src = o.store.integrationSource(c.runId, c.taskId);
      if (!src) return { ok: false, code: 'evidence' };
      ensure(id);
      const temp: string[] = [];
      try {
        const snaps = path.join(dirOf(id), 'measure-' + Date.now());
        privateDir(snaps);
        temp.push(snaps);
        const f = freeze({ worktree: src.path, into: snaps, allowedUids: o.allowedUids, oidFormat: o.oidFormat });
        if (!f.ok) return { ok: false, code: f.code };
        const index = path.join(dirOf(id), 'measure-index-' + Date.now());
        temp.push(index);
        const rt = await plumb(id, ['read-tree', head], { index });
        if (isFail(rt) || !succeeded(rt)) return { ok: false, code: 'git-failed' };
        const headTree = await lsTree(id, head);
        if ('ok' in headTree) return headTree;
        const ch = changes(f.snapshot, headTree);
        if ('problem' in ch) return { ok: false, code: ch.problem };
        const entries = ch.changed.map((p) => f.snapshot.entries.find((e) => e.path === p)!);
        if (entries.length) {
          const blobs = path.join(dirOf(id), 'measure-blobs-' + Date.now());
          privateDir(blobs);
          temp.push(blobs);
          const files = entries.map((e, n) => { const fp = path.join(blobs, String(n)); writeFileSync(fp, readFileSync(path.join(f.snapshot.dir, e.path)), { mode: 0o600 }); return fp; });
          const ho = await plumb(id, ['hash-object', '-w', '--no-filters', '--', ...files], { index });
          if (isFail(ho)) return ho;
          const oids = succeeded(ho) ? text(ho).split('\n') : [];
          if (oids.length !== entries.length || entries.some((e, n) => oids[n] !== e.oid)) return { ok: false, code: 'bytes-changed' };
        }
        const upd = [...entries.flatMap((e) => ['--cacheinfo', (e.kind === 'exec' ? '100755' : '100644') + ',' + e.oid + ',' + e.path]), ...(ch.deleted.length ? ['--force-remove', '--', ...ch.deleted] : [])];
        if (upd.length) {
          const ui = await plumb(id, ['update-index', '--add', ...upd], { index });
          if (isFail(ui) || !succeeded(ui)) return { ok: false, code: 'git-failed' };
        }
        const wt = await plumb(id, ['write-tree'], { index });
        if (isFail(wt) || !succeeded(wt) || !OID.test(text(wt))) return { ok: false, code: 'git-failed' };
        const tree = text(wt);
        if (!OID.test(head) || !OID.test(tree)) return { ok: false, code: 'git-failed' }; // review M4: both object ids checked before diff-tree
        const dt = await plumb(id, ['diff-tree', '-r', '-z', '--raw', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', head, tree], { index, maxBytes: 16 << 20 });
        if (isFail(dt) || !succeeded(dt)) return { ok: false, code: 'git-failed' };
        const files = parseRawNumstat(dt.stdout.toString('utf8'));
        if (!files) return { ok: false, code: 'git-failed' };
        const against = Array.isArray(det?.against) ? det.against.filter((x): x is string => typeof x === 'string') : [];
        const contributing = [c.taskId, ...against].map((t) => {
          const d = o.doc.tasks.find((x) => x.id === t);
          return { id: t, tier: (d?.tier === 'small' && !o.store.tierLatched(c.runId, t) ? 'small' : 'large') as 'small' | 'large', claims: d?.claims ?? [] };
        });
        const r = resolutionTier({ files, contributing, policy, missionRoot, securityCheck: c.securityFailed === true ? 'fail' : 'not-required' });
        const rec = o.store.recordResolution({ commandId: 'resolution:' + c.conflictId + ':' + f.snapshot.digest, runId: c.runId, taskId: c.taskId, conflictId: c.conflictId, tier: r.tier, reasons: r.reasons, measured: f.snapshot.digest });
        if (!rec.ok) return { ok: false, code: rec.code };
        return { ok: true, value: { tier: rec.value.tier, reasons: r.reasons, measured: f.snapshot.digest } };
      } finally {
        for (const t of temp) rmSync(t, { recursive: true, force: true });
      }
    },

    /** XAIBO-PROD-655 (V1M-T15j; review H2 of T12 kept): the candidate materialized from its own tree, frozen into `into` (production: the check
     *  runner's <root>/snapshots), proven equal to that tree; a checked integration is re-frozen and must give the digest it was checked with. */
    async prepareCandidate(c: { runId: string; integrationId: string; into: string;
      containment: { record: ContainmentRecord | null; current: { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string } } }): Promise<Ok<{ dir: string; snapshotDigest: string; candidateHead: string }> | Fail> {
      if (!o.authorize().ok) return { ok: false, code: 'authority' };
      const op = await open(); // XAIBO-PROD-680 (design review 4)
      if (op) return op;
      if (preparing.has(c.integrationId) || busy.has(c.integrationId)) return { ok: false, code: 'busy' }; // T15j code review M5
      preparing.add(c.integrationId);
      try {
      const row = o.store.integration(c.integrationId);
      if (!row || row.runId !== c.runId || (row.state !== 'building' && row.state !== 'checked')) return { ok: false, code: 'invalid' };
      const moved = await targetNow(c.integrationId, row.targetHead);
      if ('ok' in moved) return moved;
      if (!containmentValid(c.containment.record, c.containment.current)) { // V1M-T13 code review M5
        const e = o.store.recordEscalation({ commandId: 'containment:' + c.integrationId, runId: c.runId, kind: 'containment', detail: { integrationId: c.integrationId } });
        return { ok: false, code: e.ok ? 'containment' : e.code };
      }
      const tree = await lsTree(c.integrationId, row.chainHead);
      if ('ok' in tree) return tree;
      if (tree.length > SNAP_LIMITS.maxEntries || tree.reduce((n, e) => n + e.size, 0) > SNAP_LIMITS.maxBytes) return { ok: false, code: 'too-large' };
      if (tree.some((e) => e.mode !== '100644' && e.mode !== '100755') || tree.some((e) => !safePath(e.path))) return { ok: false, code: 'unsupported-entry' };
      if (tree.some((e) => e.size > MAX_BLOB)) return { ok: false, code: 'too-large' };
      const dir = path.join(dirOf(c.integrationId), 'tree-' + Date.now());
      privateDir(dir);
      try {
        for (const e of tree) { // ponytail: one cat-file per blob; use cat-file --batch when repositories are large
          const b = await plumb(c.integrationId, ['cat-file', 'blob', e.oid], { maxBytes: Math.max(1, e.size + 1) });
          if (isFail(b) || !succeeded(b)) return { ok: false, code: 'git-failed' };
          mkdirSync(path.dirname(path.join(dir, e.path)), { recursive: true, mode: 0o700 });
          writeFileSync(path.join(dir, e.path), b.stdout, { mode: e.mode === '100755' ? 0o700 : 0o600 });
        }
        const f = freeze({ worktree: dir, into: c.into, allowedUids: o.allowedUids, oidFormat: o.oidFormat });
        if (!f.ok) return { ok: false, code: f.code };
        const want = new Set(tree.map((e) => e.mode + ' ' + e.oid + ' ' + e.path));
        const got = new Set(f.snapshot.entries.map((e) => (e.kind === 'exec' ? '100755' : '100644') + ' ' + e.oid + ' ' + e.path));
        if (want.size !== got.size || [...want].some((x) => !got.has(x)) || (row.state === 'checked' && f.snapshot.digest !== row.snapshotDigest)) {
          rmSync(f.snapshot.dir, { recursive: true, force: true });
          return { ok: false, code: 'candidate-mismatch' };
        }
        dropPending(c.integrationId);
        pending.set(c.integrationId, { dir: f.snapshot.dir, digest: f.snapshot.digest, head: row.chainHead });
        return { ok: true, value: { dir: f.snapshot.dir, snapshotDigest: f.snapshot.digest, candidateHead: row.chainHead } };
      } finally { rmSync(dir, { recursive: true, force: true }); }
      } finally { preparing.delete(c.integrationId); }
    },

    /** T15j: main ran the canaries and the checks on the pending candidate; the results are recorded only for that exact folder and digest,
     *  re-hashed here, with the canaries judged by canaryHeld (review L12) and the results the full list or a prefix ending at the first
     *  unclean one (review M3); a refusal or a canary not held records nothing; a failure escalates (review M4). */
    async recordCandidate(c: { runId: string; integrationId: string; dir: string; snapshotDigest: string; checks: string[];
      canaries: (CheckSpec & { result: CheckResult })[]; results: { id: string; exit: number | null; signal: string | null; timedOut: boolean; cleaned: boolean; stopped: boolean; refused?: boolean }[] }): Promise<Ok<{ checkId: string; snapshotDigest: string }> | Fail> {
      if (!o.authorize().ok) return { ok: false, code: 'authority' }; // review L11
      const op = await open(); // XAIBO-PROD-680 (design review 4)
      if (op) return op;
      const p = pending.get(c.integrationId);
      const row = o.store.integration(c.integrationId);
      if (!p || p.dir !== c.dir || p.digest !== c.snapshotDigest || !row || row.runId !== c.runId || row.state !== 'building') return { ok: false, code: 'invalid' };
      if (row.chainHead !== p.head) { dropPending(c.integrationId); return { ok: false, code: 'changed' }; } // security review H1: the frozen head only
      const moved = await targetNow(c.integrationId, row.targetHead);
      if ('ok' in moved) return moved;
      if (rehash(p.dir, o.oidFormat) !== p.digest) { dropPending(c.integrationId); return { ok: false, code: 'snapshot-modified' }; }
      if (!Array.isArray(c.canaries) || !c.canaries.length || !c.canaries.every((k) => canaryHeld(k, k.result))) return { ok: false, code: 'canary' };
      if (!c.checks.length) return { ok: false, code: 'no-checks' };
      const r = c.results;
      const cleanOf = (x: (typeof r)[number]) => x.cleaned && x.stopped && !x.refused && !x.timedOut && !x.signal && x.exit === 0;
      if (!Array.isArray(r) || !r.length || r.length > c.checks.length || r.some((x, i) => x.id !== c.checks[i]) || r.slice(0, -1).some((x) => !cleanOf(x))
        || (r.length < c.checks.length && cleanOf(r[r.length - 1]!))) return { ok: false, code: 'invalid' };
      if (r.some((x) => x.refused)) return { ok: false, code: 'refused' }; // Xaibo's own setup, never the candidate's verdict
      const ok = r.length === c.checks.length && r.every(cleanOf);
      const rec = o.store.recordCandidateCheck({ commandId: 'integration-check:' + c.integrationId + ':' + p.digest, integrationId: c.integrationId, candidateHead: row.chainHead, targetHead: row.targetHead,
        snapshotDigest: p.digest, ok, body: JSON.stringify({ checks: r.map((x) => ({ id: x.id, exit: x.exit })) }) });
      if (!rec.ok) return { ok: false, code: rec.code };
      if (!ok) {
        dropPending(c.integrationId);
        o.store.recordEscalation({ commandId: 'candidate-check:' + c.integrationId, runId: c.runId, kind: 'escalate', category: 'candidate-check', detail: { integrationId: c.integrationId } });
        return { ok: false, code: 'check-failed' };
      }
      return { ok: true, value: { checkId: rec.value, snapshotDigest: p.digest } };
    },
    /** The pending candidate is done with (after its review): its folder is removed. */
    releaseCandidate: (integrationId: string) => dropPending(integrationId),

    /** T12's single call (tests and the in-process path): prepare into a private folder, run, record. */
    async checkCandidate(c: { runId: string; integrationId: string; checks: CheckSpec[]; canaries: CheckSpec[]; run: CheckRunner; canaryRun?: CheckRunner;
      containment: { record: ContainmentRecord | null; current: { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string } } }): Promise<Ok<{ checkId: string; snapshotDigest: string }> | Fail> {
      if (!c.checks.length) return { ok: false, code: 'no-checks' };
      const into = path.join(dirOf(c.integrationId), 'candidate-' + Date.now());
      privateDir(into);
      try {
        const p = await this.prepareCandidate({ runId: c.runId, integrationId: c.integrationId, into, containment: c.containment });
        if (!p.ok) return p;
        if (!c.canaries.length) return { ok: false, code: 'canary' }; // security review L4: never without canaries (after containment)
        const canaries: (CheckSpec & { result: CheckResult })[] = [];
        for (const k of c.canaries) {
          if (!o.authorize().ok) return { ok: false, code: 'interrupted' };
          canaries.push({ ...k, result: await (c.canaryRun ?? c.run)({ id: k.id, snapshotDir: p.value.dir, timeoutMs: k.timeoutSec * 1000 }) });
          if (!canaryHeld(k, canaries.at(-1)!.result)) { dropPending(c.integrationId); return { ok: false, code: 'canary' }; } // V1M-T15f review H1
        }
        const results: Parameters<typeof this.recordCandidate>[0]['results'] = [];
        for (const k of c.checks) {
          if (!o.authorize().ok) return { ok: false, code: 'interrupted' };
          const r = await c.run({ id: k.id, snapshotDir: p.value.dir, timeoutMs: k.timeoutSec * 1000 });
          if (rehash(p.value.dir, o.oidFormat) !== p.value.snapshotDigest) { dropPending(c.integrationId); return { ok: false, code: 'snapshot-modified' }; } // re-review L-A
          if (r.refused) { dropPending(c.integrationId); return { ok: false, code: 'refused' }; } // XAIBO-PROD-651 code review M4
          results.push({ id: k.id, exit: r.exit, signal: r.signal, timedOut: r.timedOut, cleaned: r.cleaned, stopped: r.stopped, refused: false });
          if (!r.cleaned || !r.stopped || r.timedOut || r.signal || r.exit !== 0) break;
        }
        const rec = await this.recordCandidate({ runId: c.runId, integrationId: c.integrationId, dir: p.value.dir, snapshotDigest: p.value.snapshotDigest, checks: c.checks.map((k) => k.id),
          canaries, results });
        return rec;
      } finally { dropPending(c.integrationId); rmSync(into, { recursive: true, force: true }); } // code review L-8
    },

    /** Local PR text (review L3/M8): reviewed with approval, the pinned target still current, the ref still at the candidate. */
    async prepare(c: { runId: string; integrationId: string; slug: string; notes: string | null; tasks?: { id: string; title: string; tier: 'small' | 'large' }[] }): Promise<Ok<{ title: string; body: string; branch: string; head: string }> | Fail> {
      if (!o.authorize().ok) return { ok: false, code: 'authority' };
      const op = await open(); // XAIBO-PROD-680 (design review 4)
      if (op) return op;
      const row = o.store.integration(c.integrationId);
      if (!row || row.runId !== c.runId) return { ok: false, code: 'invalid' };
      if (row.state !== 'reviewed') return { ok: false, code: row.state === 'invalidated' ? (row.reason ?? 'invalidated') : 'invalid' };
      const moved = await targetNow(c.integrationId, row.targetHead);
      if ('ok' in moved) return moved;
      const at = await revParse(c.integrationId, 'refs/heads/' + row.ref);
      if (at !== null && typeof at === 'object') return at; // GM-7 re-review: a git failure is never "moved"
      if (at !== row.chainHead) return { ok: false, code: 'ref-moved' };
      const steps = o.store.integrationSteps(c.integrationId);
      const meta = new Map((c.tasks ?? []).map((t) => [t.id, t]));
      const parse = (s: string | null | undefined): Record<string, unknown> => { try { const v = JSON.parse(s ?? '{}') as unknown; return v && typeof v === 'object' ? v as Record<string, unknown> : {}; } catch { return {}; } };
      const review = parse(row.reviewBody) as { verdict?: string; sameFamily?: boolean };
      const checkList = parse(String(parse(row.checkBody).body ?? '{}')).checks;
      const checks = Array.isArray(checkList) ? checkList.filter((x): x is { id: string; exit: number | null } => !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string') : [];
      const done = new Set(steps.map((s) => s.taskId));
      const pr = preparePr({
        // V1M-T13 review M1: a latched task makes the PR large; the caller's tiers can only raise it
        slug: c.slug, tier: steps.some((s) => (meta.get(s.taskId)?.tier ?? 'large') === 'large' || o.store.tierLatched(c.runId, s.taskId)) ? 'large' : 'small', candidateHead: row.chainHead, targetHead: row.targetHead, branch: row.ref,
        tasks: steps.map((s) => ({ id: s.taskId, title: meta.get(s.taskId)?.title ?? o.doc.tasks.find((t) => t.id === s.taskId)?.title ?? s.taskId })), checks,
        review: { verdict: review.verdict ?? 'unavailable', sameFamily: review.sameFamily !== false }, notes: c.notes ? 'present' : 'absent',
        excluded: order.filter((id) => !done.has(id)), // review M6: tasks left out are named
      });
      const prBytes = new TextEncoder().encode(JSON.stringify(pr));
      // re-review 4: the command id names the content, so a retry with other text is a new command, never a replay conflict
      const put = o.store.putSnapshot({ commandId: 'pr:' + c.integrationId + ':' + createHash('sha256').update(prBytes).digest('hex'), kind: 'artifact', content: prBytes });
      if (!put.ok) return { ok: false, code: put.code };
      const p = o.store.prepareIntegration({ commandId: 'integration-prepare:' + c.integrationId, integrationId: c.integrationId, prDigest: put.value, targetHead: moved.head });
      if (!p.ok) return { ok: false, code: p.code };
      return { ok: true, value: { ...pr, branch: row.ref, head: row.chainHead } };
    },

    fail: (c: { integrationId: string; reason: string }) => end(c.integrationId, 'failed', c.reason),
  };
}
