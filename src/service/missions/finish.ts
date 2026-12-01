// XAIBO-PROD-655 (V1M-T15j; design .handoff/v1m-t15j-design.md v2 and its security review): the service side of the run finish. Built from
// the stored, approved state per run: serial local integration of the verified tasks (T12), the candidate frozen into the check runner's
// folder for main's checks and recorded after them, the candidate review's inputs and outcome, local PR text and the report checkpoint; the
// run completes only through the store's guard (every task verified, the latest integration prepared and covering them all).
import path from 'node:path';
import { checkIds } from './checks.ts';
import { CANARY_IDS, loadStored } from './dispatch.ts';
import type { Action, Authorized } from './grant.ts';
import { createIntegration, integrationOrder } from './integration.ts';
import type { MissionStore } from './journal.ts';
import { effectiveChecks } from './policy.ts';
import { createReporter } from './report.ts';
import { claimConflict, claimKey } from './tasks.ts';
import type { CheckResult, CheckSpec } from './verification.ts';
import type { ContainmentRecord } from './containment.ts';
import type { createWorktreeEngine } from '../worktrees/engine.ts';

type Fail = { ok: false; code: string };
type Engine = ReturnType<typeof createWorktreeEngine>;
const OPEN = new Set(['pending', 'ready', 'claimed', 'running', 'awaiting-evidence']);
const ACTIVE = new Set(['building', 'checked', 'reviewed']);
const IN_FLIGHT = new Set(['claimed', 'running', 'awaiting-evidence']); // XAIBO-PROD-680: states with a process or worktree in use
const PAGE_BYTES = 192 * 1024;
const ID = /^[\x21-\x7e]{1,128}$/;
const fail = (code: string): Fail => ({ ok: false, code });

export function createFinish(o: { store: MissionStore; git: () => string | null; engine: () => Engine; dataDir: string; denied: () => string[] | null;
  authorize: (runId: string, action: Action) => Authorized; uid: number; now: () => number }) {
  const s = o.store;
  const integs = new Map<string, { at: string; i: ReturnType<typeof createIntegration> }>(); // one per run: it holds the pending candidate
  const ctx = (runId: string) => {
    const st = loadStored(s, runId, o.denied());
    const git = o.git();
    if (!st || !git) return null;
    let e = integs.get(runId);
    if (!e || e.at !== st.grant.template) {
      const t = st.template;
      e = { at: st.grant.template, i: createIntegration({ store: s, git, dataDir: o.dataDir, target: st.grant.target, allowedUids: [o.uid], oidFormat: t.base.length === 64 ? 'sha256' : 'sha1',
        template: { repoKey: t.repoKey, repoTop: t.repoTop, base: t.base, branchPrefix: t.branchPrefix }, authorize: () => o.authorize(runId, 'integrate-local'), doc: st.doc }) };
      integs.set(runId, e);
    }
    return { st, i: e.i };
  };
  /** The checks of the integrated tasks, in a stable order (the grant bound every task's effective checks). */
  const stepChecks = (c: NonNullable<ReturnType<typeof ctx>>, integrationId: string): CheckSpec[] => {
    const ids = new Set(s.integrationSteps(integrationId).map((x) => x.taskId));
    const out = new Map<string, CheckSpec>();
    for (const t of c.st.doc.tasks) if (ids.has(t.id)) for (const k of effectiveChecks(t, c.st.policy)) out.set(checkIds(k).cmd, { id: checkIds(k).cmd, timeoutSec: k.timeoutSec });
    return [...out.values()];
  };
  const own = (runId: unknown, integrationId: unknown) => {
    if (typeof runId !== 'string' || !ID.test(runId) || typeof integrationId !== 'string' || !ID.test(integrationId)) return null;
    const row = s.integration(integrationId);
    return row && row.runId === runId ? row : null;
  };

  return {
    /** Review M2/M4: idle and at least one verified task; resumes the run's open integration by its state; a rejected candidate refuses. */
    /** XAIBO-PROD-680 (Gate M GM-1 b1): forBase (service-internal, from dispatch; the port op never passes it) builds the chain a waiting
     *  dependent needs while nothing is in flight; it never reuses a prepared integration and never extends a checked one. */
    async integrate(runId: unknown, opt: { forBase?: boolean } = {}): Promise<{ ok: true; integrationId: string; state: string } | Fail> {
      if (typeof runId !== 'string' || !ID.test(runId)) return fail('invalid');
      const auth = o.authorize(runId, 'integrate-local');
      if (!auth.ok) return auth;
      const c = ctx(runId);
      if (!c) return fail('unavailable');
      const states = c.st.doc.tasks.map((t) => s.task(runId, t.id)?.state ?? '');
      if (states.some((x) => (opt.forBase ? IN_FLIGHT : OPEN).has(x))) return fail('not-idle');
      if (!states.includes('verified') || (opt.forBase && !states.some((x) => x === 'pending' || x === 'ready'))) return fail('nothing');
      const last = s.integrationsOf(runId).at(-1);
      // code review H1 / security M3: a prepared or rejected integration stands only while it still covers the verified work unchanged
      const verified = c.st.doc.tasks.filter((t) => s.task(runId, t.id)?.state === 'verified').map((t) => t.id);
      const unchanged = (id: string) => {
        const st = s.integrationSteps(id);
        return verified.every((t) => st.some((x) => x.taskId === t)) && st.every((x) => s.taskCheck(runId, x.taskId)?.snapshotDigest === x.snapshotDigest);
      };
      if (!opt.forBase && last && last.state === 'prepared' && unchanged(last.id)) {
        const intact = await c.i.candidateIntact(last.id);
        if (!intact.ok) return intact;
        if (intact.value) return { ok: true, integrationId: last.id, state: 'prepared' };
        // GM-1 b3: the prepared branch was moved or deleted: rebuild on a new integration ref (begin still needs the target at the base)
      }
      const rejected = last && ((last.state === 'invalidated' && (last.reason === 'check-failed' || last.reason === 'adverse-review')) || (last.state === 'failed' && last.reason === 'review-no-verdict'));
      if (last && rejected && unchanged(last.id)) {
        s.recordEscalation({ commandId: 'candidate-rejected:' + last.id, runId, kind: 'escalate', category: last.reason === 'check-failed' ? 'candidate-check' : 'candidate-review', detail: { integrationId: last.id } });
        return fail('candidate-rejected');
      }
      let id: string;
      // GM-1 security review 3: work that became ready after the candidate was checked (an owner resolution) supersedes that candidate
      // ponytail: a forBase supersede parks dependents built on the old chain even when the rebuilt prefix has the same commits; fails
      // closed (owner unparks); upgrade: park only tasks whose base is absent from the new chain after the rebuild (D-M-53 accepted 6c)
      const superseded = opt.forBase && last && ACTIVE.has(last.state) && last.state !== 'building' ? last : null;
      if (last && ACTIVE.has(last.state) && !superseded) { if (last.state !== 'building') return { ok: true, integrationId: last.id, state: last.state }; id = last.id; }
      else {
        if (superseded) {
          c.i.releaseCandidate(superseded.id);
          const e = s.endIntegration({ commandId: 'superseded:' + superseded.id, integrationId: superseded.id, to: 'failed', reason: 'superseded' });
          if (!e.ok) return e;
        }
        const b = await c.i.begin({ runId }); if (!b.ok) return b; id = b.value;
      }
      const steps = new Set(s.integrationSteps(id).map((x) => x.taskId));
      // T15j re-review M: a newly verified task joins the chain; a candidate a stopped finish left pending is stale (inside the leg lock no
      // check of it runs, and a record needs the pending entry and its frozen head)
      if (verified.some((t) => !steps.has(t))) c.i.releaseCandidate(id);
      for (const t of integrationOrder(c.st.doc)) {
        const ts = s.task(runId, t)?.state;
        if (steps.has(t)) continue;
        // GM-1 code review 1: a build-only chain is a prefix of the order: it stops at the first task still to be done (integrateNext would refuse 'order')
        if (ts !== 'verified') { if (opt.forBase && ts !== 'parked' && ts !== 'failed') break; continue; }
        const r = await c.i.integrateNext({ runId, integrationId: id, taskId: t });
        if (!r.ok) return r;
      }
      return { ok: true, integrationId: id, state: s.integration(id)?.state ?? 'building' };
    },

    async candidatePrepare(x: { runId: string; integrationId: string; containment: { record: ContainmentRecord | null; current: { profileSha: string; sandboxExecSha: string; launcherSha: string; macosBuild: string } } }) {
      const row = own(x?.runId, x?.integrationId);
      const c = row ? ctx(x.runId) : null;
      if (!row || !c) return fail('invalid');
      const checks = stepChecks(c, x.integrationId);
      if (!checks.length) return fail('no-checks'); // review L7
      const p = await c.i.prepareCandidate({ runId: x.runId, integrationId: x.integrationId, into: path.join(c.st.template.root, 'snapshots'), containment: x.containment });
      if (!p.ok) return p;
      return { ok: true as const, ...p.value, oidFormat: c.st.template.base.length === 64 ? 'sha256' as const : 'sha1' as const, checks, checkDigest: c.st.grant.contracts.check, checkPrincipals: c.st.grant.principals.check };
    },

    async candidateRecord(x: { runId: string; integrationId: string; dir: string; snapshotDigest: string; canaries: (CheckSpec & { result: CheckResult })[];
      results: { id: string; exit: number | null; signal: string | null; timedOut: boolean; cleaned: boolean; stopped: boolean; refused?: boolean }[] }) {
      const row = own(x?.runId, x?.integrationId);
      const c = row ? ctx(x.runId) : null;
      if (!row || !c || typeof x.dir !== 'string' || typeof x.snapshotDigest !== 'string' || !Array.isArray(x.canaries) || !Array.isArray(x.results)) return fail('invalid');
      // code review L7: exactly the owner-installed canaries with their fixed expectations (only canary-run must run)
      if (x.canaries.length !== CANARY_IDS.length || x.canaries.some((k, i) => k?.id !== CANARY_IDS[i] || (i === 0) !== (k.expect === 'run'))) return fail('canary');
      const r = await c.i.recordCandidate({ runId: x.runId, integrationId: x.integrationId, dir: x.dir, snapshotDigest: x.snapshotDigest, checks: stepChecks(c, x.integrationId).map((k) => k.id), canaries: x.canaries, results: x.results });
      return r.ok ? { ok: true as const, ...r.value } : r;
    },

    /** What one fresh candidate review needs: the check, the candidate, the target base tree in pages, the integrated tasks' acceptance. */
    async candidateReviewInputs(x: { runId: string; integrationId: string; cursor: number }) {
      const row = own(x?.runId, x?.integrationId);
      const c = row ? ctx(x.runId) : null;
      if (!row || !c || !Number.isSafeInteger(x.cursor) || x.cursor < 0) return fail('invalid');
      if (row.state !== 'checked' || !row.snapshotDigest) return fail('not-checked');
      let checkId: unknown, checks: { id: string; exit: number | null }[] = [];
      try { const b = JSON.parse(row.checkBody ?? '{}') as { checkId?: unknown; body?: string }; checkId = b.checkId; checks = (JSON.parse(b.body ?? '{}') as { checks?: { id: string; exit: number | null }[] }).checks ?? []; } catch { return fail('unavailable'); }
      if (typeof checkId !== 'string') return fail('unavailable');
      const tree = await o.engine().listFiles({ template: c.st.template, base: row.targetHead, paths: ['.'], recursive: true, maxBytes: 64 << 20 });
      if (!tree.ok) return tree;
      let end = x.cursor, size = 0;
      while (end < tree.entries.length && (end === x.cursor || size < PAGE_BYTES)) { size += JSON.stringify(tree.entries[end]).length + 1; end++; }
      const ids = new Set(s.integrationSteps(x.integrationId).map((y) => y.taskId));
      const acc = new Set(c.st.doc.tasks.filter((t) => ids.has(t.id)).flatMap((t) => t.acceptance));
      return { ok: true as const, checkId, snapshotDigest: row.snapshotDigest, candidateHead: row.chainHead, base: row.targetHead, checks,
        acceptance: c.st.doc.acceptance.filter((a) => acc.has(a.id)).map((a) => ({ id: a.id, text: a.text })), contractDigest: c.st.grant.contracts.reviewer,
        reviewerPrincipals: c.st.grant.principals.reviewer, managed: c.st.grant.managed, entries: tree.entries.slice(x.cursor, end), next: end < tree.entries.length ? end : null };
    },

    /** Only target-tree blobs at paths an integrated task claimed, at most 128 KiB, base64. */
    async candidateReadBase(x: { runId: string; integrationId: string; oid: string }) {
      const row = own(x?.runId, x?.integrationId);
      const c = row ? ctx(x.runId) : null;
      if (!row || !c || typeof x.oid !== 'string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(x.oid)) return fail('invalid');
      const ids = new Set(s.integrationSteps(x.integrationId).map((y) => y.taskId));
      const claims = c.st.doc.tasks.filter((t) => ids.has(t.id)).flatMap((t) => t.claims.map(claimKey));
      const tree = await o.engine().listFiles({ template: c.st.template, base: row.targetHead, paths: ['.'], recursive: true, maxBytes: 64 << 20 });
      if (!tree.ok) return tree;
      if (!tree.entries.some((e) => e.oid === x.oid && (e.mode === '100644' || e.mode === '100755') && claims.some((k) => claimConflict(k, claimKey(e.path))))) return fail('not-claimed');
      const r = await o.engine().readBlob({ template: c.st.template, oid: x.oid, maxBytes: 128 * 1024 });
      return r.ok ? { ok: true as const, base64: r.bytes.toString('base64') } : r;
    },

    /** Review M2/M4: after the candidate review settled: reviewed stays; no verdict ends the integration; an adverse verdict escalates. */
    candidateReviewed(x: { runId: string; integrationId: string }) {
      const row = own(x?.runId, x?.integrationId);
      const c = row ? ctx(x.runId) : null;
      if (!row || !c) return fail('invalid');
      c.i.releaseCandidate(x.integrationId);
      if (row.state === 'checked') { s.endIntegration({ commandId: 'review-no-verdict:' + x.integrationId, integrationId: x.integrationId, to: 'failed', reason: 'review-no-verdict' }); return { ok: true as const, state: 'failed' }; }
      if (row.state === 'invalidated' && !/"verdict":"escalate"/.test(row.reviewBody ?? '')) s.recordEscalation({ commandId: 'candidate-review:' + x.integrationId, runId: x.runId, kind: 'escalate', category: 'candidate-review', detail: { integrationId: x.integrationId } });
      return { ok: true as const, state: row.state };
    },

    async integrationPrepare(x: { runId: string; integrationId: string }) {
      const row = own(x?.runId, x?.integrationId);
      const c = row ? ctx(x.runId) : null;
      if (!row || !c) return fail('invalid');
      const r = await c.i.prepare({ runId: x.runId, integrationId: x.integrationId, slug: c.st.slug, notes: null, tasks: c.st.doc.tasks.map((t) => ({ id: t.id, title: t.title, tier: t.tier })) });
      return r.ok ? { ok: true as const, title: r.value.title, branch: r.value.branch, head: r.value.head } : r;
    },

    /** The report always; then completion through the store's guard. */
    async finishRun(runId: unknown) {
      if (typeof runId !== 'string' || !ID.test(runId)) return fail('invalid');
      const c = ctx(runId);
      if (!c) return fail('unavailable');
      // XAIBO-PROD-661 (V1M-T17a1): complete first, so the final report says completed (EC-133: report and journal agree)
      const done = c.st.doc.tasks.every((t) => s.task(runId, t.id)?.state === 'verified') ? s.transitionRun({ commandId: 'complete:' + runId, runId, to: 'completed', actor: 'service' }) : null;
      const rep = await createReporter({ store: s, dataDir: o.dataDir, denied: o.denied(), now: o.now }).checkpoint({ runId, slug: c.st.slug }); // security review N5: null fails closed
      const run = s.run(runId);
      return { ok: true as const, report: rep.code, state: done?.ok ? 'completed' : run && run !== 'unavailable' ? run.state : 'unavailable' };
    },
  };
}
export type Finish = ReturnType<typeof createFinish>;
