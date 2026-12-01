// XAIBO-PROD-637 (V1M-T06; plan v1-M, design .handoff/v1m-t06-design.md and its design review, all fixes adopted): the
// service-owned scheduler. Ready tasks in a deterministic order over the approved DAG; claims expanded to an exact write
// allowlist of regular files at the pinned base (links, gitlinks, globs, aliases, protected control paths and unbounded areas
// block); canonical keys claimed atomically across every mission of the repository; one worktree per attempt from a base that
// descends from the grant's; the scope persisted write-once with the launch intent; bounded briefs that carry data, never
// authority; restart reconciliation that never abandons an attempt that may still run. No model, no network.
import { claimConflict, claimKey, dispatchable, fold, inside, pathProblem, type Task, type TasksDoc } from './tasks.ts';
import type { MissionStore, Result } from './journal.ts';
import { PATTERNS } from '../../shared/secret-patterns.ts';
import type { createWorktreeEngine, Template } from '../worktrees/engine.ts';
import { CEILINGS } from './ceilings.ts';

export { claimKey, claimConflict as conflicts };
const CREDENTIALS = PATTERNS.filter(([id]) => id.startsWith('secret-'));
export const MAX_AREA_FILES = 200;
export const MAX_WRITE_PATHS = 512;
export const MAX_BRIEF = CEILINGS.briefBytes.max;
export const MAX_SCOPE = 64 * 1024;
/** Review L2: integration claims a key no repository path can have (empty segment), so task claims can never collide with it. */
export const TARGET_PREFIX = '//target/';
/** Review M5: agent, CI and git control files that steer later reviewers, verifiers or tools; never author-writable (shared with T07). */
export const PROTECTED_DIRS = ['.claude', '.codex', '.gemini', '.cursor', '.github', '.vscode', '.idea', '.husky', '.githooks'];
export const PROTECTED_FILES = ['claude.md', 'claude.local.md', 'agents.md', 'agents.override.md', 'gemini.md', '.cursorrules', '.mcp.json', '.gitattributes', '.gitmodules', '.gitignore', '.envrc', 'codeowners'];
const SELF_CHECK = [
  'Edit or create only the files listed in writePaths; anything else is out of scope.',
  'Do not run commands; the required checks run later in the independent verifier.',
  'Before finishing, state for each acceptance item whether the change meets it and where.',
];

/** A key inside a control folder, a control file, or an area that is itself a control folder. */
export function isProtected(key: string): boolean {
  const area = key.endsWith('/');
  const segs = (area ? key.slice(0, -1) : key).split('/');
  const dirs = area ? segs : segs.slice(0, -1);
  return dirs.some((s) => PROTECTED_DIRS.includes(s)) || (!area && PROTECTED_FILES.includes(segs[segs.length - 1]!));
}

/** Review L1: the approved DAG in order, always taking the lowest-index task whose deps are placed (not queue order). */
export function topoOrder(doc: TasksDoc): string[] {
  const placed = new Set<string>();
  const out: string[] = [];
  const ids = new Set(doc.tasks.map((t) => t.id));
  for (let progress = true; progress && out.length < doc.tasks.length;) {
    progress = false;
    for (const t of doc.tasks) {
      if (placed.has(t.id) || !t.deps.every((d) => placed.has(d) || !ids.has(d))) continue;
      placed.add(t.id);
      out.push(t.id);
      progress = true;
      break;
    }
  }
  return out;
}

export const attemptLabel = (n: number, taskId: string) => n + '-' + taskId;

export function buildBrief(o: { doc: TasksDoc; task: Task; writePaths: string[]; limits: { turns: number; minutes: number } }): { ok: true; brief: string } | { ok: false; code: 'brief-too-large' } {
  const byId = new Map(o.doc.tasks.map((t) => [t.id, t]));
  const brief = JSON.stringify({
    schema: 1,
    task: { id: o.task.id, title: o.task.title, role: o.task.role, tier: o.task.tier },
    acceptance: o.doc.acceptance.filter((a) => o.task.acceptance.includes(a.id)).map((a) => ({ id: a.id, text: a.text })),
    writePaths: o.writePaths,
    deps: o.task.deps.map((d) => ({ id: d, title: byId.get(d)?.title ?? '' })),
    limits: { turns: o.limits.turns, minutes: o.limits.minutes },
    selfCheck: SELF_CHECK,
  });
  return Buffer.byteLength(brief) > MAX_BRIEF ? { ok: false, code: 'brief-too-large' } : { ok: true, brief };
}

type Engine = ReturnType<typeof createWorktreeEngine>;
const REGULAR = new Set(['100644', '100755']);
const ancestors = (p: string) => { const s = p.split('/'); return s.slice(0, -1).map((_, i) => s.slice(0, i + 1).join('/')); };
type Expansion = { ok: true; keys: string[]; writePaths: string[] } | { ok: false; reason: string; fatal?: true; pattern?: string };

export function createScheduler(o: { store: MissionStore; engine: Engine; runId: string; doc: TasksDoc; template: Template; limits: { turns: number; minutes: number }; workers: number; integratedBase: (deps: string[]) => string | null;
  /** XAIBO-PROD-683 (Gate M GM-4 d2, FR-63): a park reason when the task's routed or suggested agent may not run it; null when it may. */
  route?: (t: Task) => string | null }) {
  const { store, runId, doc, template } = o;
  const byId = new Map(doc.tasks.map((t) => [t.id, t]));
  const order = topoOrder(doc);
  const stateOf = (id: string) => store.task(runId, id)?.state;
  /** Code and test tasks only: research never dispatches and review tasks belong to T08 (review M11). */
  const schedulable = (t: Task) => dispatchable(t) && t.role !== 'review';
  const baseFor = (t: Task) => (t.deps.length ? o.integratedBase(t.deps) : template.base);
  const depsDone = (t: Task) => t.deps.every((d) => stateOf(d) === 'verified');

  async function expand(t: Task, base: string): Promise<Expansion> {
    const keys = [...new Set(t.claims.map(claimKey))].sort();
    if (t.claims.some((c) => pathProblem(c) !== null)) return { ok: false, reason: 'claim-ambiguous' };
    if (keys.some(isProtected)) return { ok: false, reason: 'claim-protected' };
    const paths: string[] = [];
    // code review H-1: walk every claimed path from the top, matching names folded the way the disk does: an alias spelling
    // is ambiguous, a link or gitlink on the way (or at a file leaf) blocks, a folder named as a file blocks
    for (const c of t.claims) {
      const area = c.endsWith('/');
      const segs = (area ? c.slice(0, -1) : c).split('/');
      let dir = '';
      for (let i = 0; i < segs.length; i++) {
        const r = await o.engine.listDir({ template, base, dir });
        if (!r.ok) return r.code === 'overflow' ? { ok: false, reason: 'claim-unbounded' } : { ok: false, reason: r.code, fatal: true }; // re-review L-b
        // re-review nit: toUpperCase as well, for letters whose lower-case forms differ (macOS folds them alike)
        const hits = r.entries.filter((e) => fold(e.name) === fold(segs[i]!) || e.name.normalize('NFC').toUpperCase() === segs[i]!.normalize('NFC').toUpperCase());
        if (hits.length > 1) return { ok: false, reason: 'claim-ambiguous' };
        if (!hits.length) break; // absent from here down: a new file
        const e = hits[0]!;
        if (e.name !== segs[i]) return { ok: false, reason: 'claim-ambiguous' };
        const leaf = i === segs.length - 1 && !area;
        if (e.mode === '120000' || e.mode === '160000') return { ok: false, reason: 'claim-link' };
        if (leaf && e.mode === '040000') return { ok: false, reason: 'claim-not-file' };
        if (!leaf && e.mode !== '040000') return { ok: false, reason: 'claim-ambiguous' };
        if (leaf && !REGULAR.has(e.mode)) return { ok: false, reason: 'claim-link' };
        dir = dir ? dir + '/' + e.name : e.name;
      }
      if (!area) paths.push(c);
    }
    for (const a of t.claims.filter((x) => x.endsWith('/'))) {
      const r = await o.engine.listFiles({ template, base, paths: [a.slice(0, -1)], recursive: true });
      if (!r.ok) return r.code === 'overflow' ? { ok: false, reason: 'claim-unbounded' } : { ok: false, reason: r.code, fatal: true };
      if (r.entries.some((e) => !REGULAR.has(e.mode))) return { ok: false, reason: 'claim-link' };
      if (r.entries.length === 0 || r.entries.length > MAX_AREA_FILES) return { ok: false, reason: 'claim-unbounded' };
      for (const e of r.entries) {
        if (e.path === a.slice(0, -1) || !inside(e.path, a) || pathProblem(e.path, false) !== null) return { ok: false, reason: 'claim-ambiguous' };
        if (isProtected(claimKey(e.path))) return { ok: false, reason: 'claim-protected' };
        paths.push(e.path);
      }
    }
    const folded = new Set<string>();
    const writePaths: string[] = [];
    for (const p of paths.sort()) {
      const f = fold(p);
      if (folded.has(f)) { if (writePaths.includes(p)) continue; return { ok: false, reason: 'claim-ambiguous' }; } // review M4: aliases
      folded.add(f);
      writePaths.push(p);
    }
    if (writePaths.length > MAX_WRITE_PATHS) return { ok: false, reason: 'claim-unbounded' };
    // XAIBO-PROD-662 (V1M-T17a2, EC-131): a credential-shaped repository file name never reaches the brief, the scope or the author;
    // the task parks for the owner, like a protected path
    // review MEDIUM (D-M-29): credential patterns only; identifier shapes (@2x assets, pnpm patches, UUID names) are ordinary file
    // names the author can list in its own worktree anyway. The park names the pattern id, never the file (review LOW)
    for (const p of writePaths) for (const [id, re] of CREDENTIALS) if (re.test(p)) return { ok: false, reason: 'claim-sensitive', pattern: id };
    return { ok: true, keys, writePaths };
  }

  const wtCount = (id: string) => store.worktrees(runId).filter((w) => w.task_id === id).length;
  /** Code review M-2: counters in the id, and the outcome re-read, so a reused prefix is never a silent duplicate. */
  // XAIBO-PROD-662 (re-review INFO 5): the reason is stored with the park so the report can say why; a reason outside the store's
  // REASON shape (journal.ts) parks without one rather than failing the park
  const park = (prefix: string, id: string, reason?: string): boolean => {
    const r = store.transitionTask({ commandId: prefix + ':park:' + id + ':' + store.taskSeq(runId, id) + ':' + store.claimCount(runId, id) + ':' + wtCount(id), runId, taskId: id, to: 'parked', actor: 'service', ...(reason && /^[a-z-]{1,32}$/.test(reason) ? { reason } : {}) });
    return r.ok && stateOf(id) === 'parked';
  };
  const newest = (id: string) => store.worktrees(runId).filter((w) => w.task_id === id).at(-1);

  return {
    /** pending -> ready when every dep is verified and the dependency-integrated base is pinned; a parked or failed dep parks its
     *  dependants (one pass in topological order is transitive); a research dep parks with its own reason (review M11). */
    promote(prefix: string): Result<{ ready: string[]; parked: { id: string; reason: string }[] }> {
      const ready: string[] = [];
      const parked: { id: string; reason: string }[] = [];
      for (const id of order) {
        const t = byId.get(id)!;
        const st = stateOf(id);
        if (t.role === 'review' && st === 'pending') { // V1M-T08 review L2: v1-M reviews attach to code/test attempts, never a task of their own
          if (!park(prefix, id, 'review-role')) return { ok: false, code: 'failed' };
          parked.push({ id, reason: 'review-role' });
          continue;
        }
        if (!schedulable(t) || (st !== 'pending' && st !== 'ready')) continue;
        let why: string | null = null;
        if (t.deps.some((d) => byId.get(d) && !dispatchable(byId.get(d)!))) why = 'dep-not-dispatchable';
        else if (t.deps.some((d) => stateOf(d) === 'parked' || stateOf(d) === 'failed')) why = 'dependency';
        else if (st === 'pending' && !buildBrief({ doc, task: t, writePaths: t.claims, limits: o.limits }).ok) why = 'brief-too-large'; // review L3
        if (!why) why = o.route?.(t) ?? null; // GM-4 review M1: the counter-keyed park, so an owner unpark is never replayed away
        if (why) {
          if (!park(prefix, id, why)) return { ok: false, code: 'failed' };
          parked.push({ id, reason: why });
          continue;
        }
        if (st === 'pending' && depsDone(t) && baseFor(t)) {
          const r = store.transitionTask({ commandId: prefix + ':ready:' + id, runId, taskId: id, to: 'ready', actor: 'service' });
          if (!r.ok) return r;
          ready.push(id);
        }
      }
      return { ok: true, value: { ready, parked } };
    },

    /** The first ready task that can be expanded and claimed gets a fresh worktree and a scope; blocked tasks are parked. */
    async prepare(c: { prefix: string }): Promise<{ ok: true; taskId: string; worktreeId: string; path: string; branch: string; base: string; writePaths: string[]; scope: string; brief: string }
      | { ok: false; code: string; parked: { id: string; reason: string; pattern?: string }[] }> {
      const parked: { id: string; reason: string; pattern?: string }[] = [];
      const block = (id: string, reason: string, pattern?: string): boolean => { parked.push({ id, reason, ...(pattern ? { pattern } : {}) }); return park(c.prefix, id, reason); };
      for (const id of order) {
        const t = byId.get(id)!;
        if (!schedulable(t) || stateOf(id) !== 'ready') continue;
        const base = baseFor(t);
        if (!depsDone(t) || !base) continue; // review M7: rechecked here, never trusted from the ready state
        const x = await expand(t, base);
        if (!x.ok && x.fatal) return { ok: false, code: x.reason, parked }; // code review L-3: not the task's fault; nothing parked
        if (!x.ok) { if (!block(id, x.reason, x.pattern)) return { ok: false, code: 'failed', parked }; continue; }
        // code review N-1: sizes before any claim or worktree
        const pre = buildBrief({ doc, task: t, writePaths: x.writePaths, limits: o.limits });
        const est = Buffer.byteLength(JSON.stringify({ schema: 1, base, worktreeId: 'x'.repeat(64), claimKeys: x.keys, writePaths: x.writePaths }));
        if (!pre.ok || est > MAX_SCOPE) { if (!block(id, pre.ok ? 'scope-too-large' : pre.code)) return { ok: false, code: 'failed', parked }; continue; }
        const n0 = store.claimCount(runId, id);
        const cl = store.claim({ commandId: c.prefix + ':claim:' + id + ':' + n0, runId, taskId: id, paths: x.keys, repoKey: template.repoKey, workers: o.workers });
        if (!cl.ok) { if (cl.code === 'conflict') continue; return { ok: false, code: cl.code, parked }; }
        const held = store.activeClaims(runId, id);
        if (held.length !== x.keys.length || held.some((k, i) => k !== x.keys[i])) continue; // review H1: a duplicate is re-read
        const n = store.worktrees(runId).filter((w) => w.task_id === id).length + 1;
        const wt = await o.engine.create({ commandId: c.prefix + ':wt:' + id + ':' + n, runId, taskId: id, template, label: attemptLabel(n, id), base });
        if (!wt.ok) { if (!block(id, 'worktree-' + wt.code)) return { ok: false, code: 'failed', parked }; continue; }
        const scope = JSON.stringify({ schema: 1, base, worktreeId: wt.id, claimKeys: x.keys, writePaths: x.writePaths });
        const brief = buildBrief({ doc, task: t, writePaths: x.writePaths, limits: o.limits });
        if (Buffer.byteLength(scope) > MAX_SCOPE || !brief.ok) { if (!block(id, brief.ok ? 'scope-too-large' : brief.code)) return { ok: false, code: 'failed', parked }; continue; }
        return { ok: true, taskId: id, worktreeId: wt.id, path: wt.path, branch: wt.branch, base, writePaths: x.writePaths, scope, brief: brief.brief };
      }
      return { ok: false, code: 'none-ready', parked };
    },

    /** The launch intent with the persisted scope (review H4): only for the task's newest created worktree and its current claims. */
    commitIntent(c: { prefix: string; taskId: string; worktreeId: string; scope: string; principal: string; contractDigest: string }): Result<{ attemptId: string; n: number }> {
      let s: { worktreeId?: unknown; base?: unknown; claimKeys?: unknown; writePaths?: unknown };
      try { s = JSON.parse(c.scope) as typeof s; } catch { return { ok: false, code: 'invalid' }; }
      const w = newest(c.taskId);
      const held = store.activeClaims(runId, c.taskId);
      const keys = Array.isArray(s.claimKeys) ? s.claimKeys : [];
      if (!w || w.id !== c.worktreeId || s.worktreeId !== w.id || w.state !== 'created' || s.base !== w.base
        || held.length !== keys.length || held.some((k, i) => k !== keys[i])) return { ok: false, code: 'conflict' };
      // code review L-1: every write path is a held file key or inside a held area, and never a control file
      const wp = Array.isArray(s.writePaths) ? s.writePaths : null;
      if (!wp || wp.length > MAX_WRITE_PATHS || !wp.every((p) => typeof p === 'string' && pathProblem(p, false) === null && !isProtected(claimKey(p))
        && held.some((k) => (k.endsWith('/') ? inside(p, k) && claimKey(p) !== k.slice(0, -1) : claimKey(p) === k)))) return { ok: false, code: 'invalid' };
      return store.recordIntent({ commandId: c.prefix + ':intent:' + c.taskId + ':' + w.id, runId, taskId: c.taskId, principal: c.principal, worktree: w.id, contractDigest: c.contractDigest, scope: c.scope });
    },

    /** At start, after the supervisor's own reconciliation: an intent whose process is known gone is abandoned; claimed tasks without
     *  a live attempt return to ready (claims released in the same transaction). alive: true or null keeps the attempt (review M10). */
    reconcile(c: { prefix: string; alive: (attemptId: string) => boolean | null }): Result<{ abandoned: string[]; released: string[] }> {
      const abandoned: string[] = [];
      const released: string[] = [];
      for (const a of store.openAttempts(runId)) {
        if (a.state !== 'intent' || c.alive(a.id) !== false) continue;
        const r = store.transitionAttempt({ commandId: c.prefix + ':abandon:' + a.id, attemptId: a.id, to: 'abandoned', actor: 'service' });
        if (!r.ok) return r;
        abandoned.push(a.id);
      }
      const live = new Set(store.openAttempts(runId).map((a) => a.taskId));
      for (const id of order) {
        if (stateOf(id) !== 'claimed' || live.has(id)) continue;
        const r = store.transitionTask({ commandId: c.prefix + ':release:' + id + ':' + store.taskSeq(runId, id) + ':' + store.claimCount(runId, id), runId, taskId: id, to: 'ready', actor: 'service' });
        if (!r.ok) return r;
        if (stateOf(id) !== 'ready') return { ok: false, code: 'failed' };
        released.push(id);
      }
      return { ok: true, value: { abandoned, released } };
    },
  };
}
