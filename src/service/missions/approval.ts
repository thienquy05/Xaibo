// XAIBO-PROD-648 (V1M-T15c; design .handoff/v1m-t15c-design.md v2 C and its security review): run approval. The grant is composed
// from the draft's approved inputs (re-hashed), Settings -> Autonomy, main's admission and main's facts (principals, contract line
// digests, managed-settings state, mission root; main reads the root-owned config, the service cannot), with the target pinned in the
// repository. The offer returns the digest and issue time to main, which holds them; approve recomposes from CURRENT state with that
// issue time and writes only when the digest is unchanged (the approval-time grant check). After the awaited pin everything is read,
// compared and written synchronously (review 8). Duplicate approvals reconcile to the one grant through deterministic command ids.
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isObj } from '../../shared/ipc.ts';
import { approvedInputs, verifyInputs } from './artifacts.ts';
import { ACTIONS, grantBytes, grantDigest, validateGrant, type Grant } from './grant.ts';
import type { MissionStore } from './journal.ts';
import { CAPABILITIES, PRESETS, canon, effective, effectiveChecks, policyBytes, type Admission, type Policy } from './policy.ts';
import type { Check } from './tasks.ts';
import { installProblem, matchPair, pairDigest, parseExe, runCheckDigest, type Pair } from './checks.ts';
import { parseTemplate, type Template } from '../worktrees/engine.ts';

/** caps (V1M-T15e, D-M-16): the per-launch budgets the root-owned contracts enforce; the grant reserves the larger. */
/** checks (XAIBO-PROD-651, V1M-T15f review L2): the installed mission check line pairs; contracts.check is the check-infrastructure digest. */
export interface ApprovalFacts { principals: { author: string[]; reviewer: string[]; check: string[] }; contracts: { author: string; reviewer: string; check: string }; managed: string; root: string; caps: { author: number; reviewer: number }; checks: Pair[] }
export type Pin = (c: { repoTop: string; repoKey: string; target: string; prefix: string }) => Promise<{ ok: true; base: string } | { ok: false; lock: string }>;
export interface ApprovalSummary {
  slug: string; repoKey: string; tasks: number; may: string[]; wont: string[];
  limits: { workers: number; wallMinutes: number; tokens: number; costUsd: number; target: string; launchCapUsd: number };
  managed: string; principals: { author: number; reviewer: number; check: number };
  /** code review 3: every bound policy field as canonical JSON; changed marks a value that differs from its preset. */
  /** XAIBO-PROD-651 (security review L2): each check executable with the real path and hash its installed line pins. */
  checks: Check[]; pins: { name: string; path: string; sha: string }[]; policy: { key: string; value: string; changed: boolean }[]; questions: { id: string; blocking: boolean; decision: string; text: string | null }[];
  contracts: { role: string; digest: string; agent: string; pin: string | null }[]; worktree: { root: string; base: string; branchPrefix: string };
  claims: { paths: number }; inputsDigest: string; policyDigest: string; expiresAt: number; narrowed: string[]; disabled: string[];
}
export const OFFER_TTL_MS = 10 * 60_000;
export const GRANT_TTL_MS = 24 * 3600_000; // ponytail: a fixed day; the wall-time limit bounds the run itself
export const MAX_SLUG = 58; // review 6: 'mission/' + slug + '-tasks' must fit the 64-character branch component

const HEX64 = /^[0-9a-f]{64}$/;
const ROLE = { author: /^xaibo-author-[1-9][0-9]?$/, reviewer: /^xaibo-reviewer-[1-9][0-9]?$/, check: /^xaibo-check-[1-9][0-9]?$/ };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const enc = (x: unknown) => new TextEncoder().encode(JSON.stringify(canon(x)));
const exact = (x: unknown, keys: string[]): x is Record<string, unknown> => isObj(x) && Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));

const checksOk = (c: unknown) => Array.isArray(c) && c.length <= 32 && c.every((p) => exact(p, ['cmd', 'exe']) && typeof p.cmd === 'string' && typeof p.exe === 'string')
  && JSON.stringify(c).length <= 48 * 1024;
export function factsOk(f: unknown): f is ApprovalFacts {
  if (!exact(f, ['principals', 'contracts', 'managed', 'root', 'caps', 'checks']) || !checksOk(f.checks) || !exact(f.principals, ['author', 'reviewer', 'check']) || !exact(f.contracts, ['author', 'reviewer', 'check'])
    || !exact(f.caps, ['author', 'reviewer']) || !Object.values(f.caps).every((c) => typeof c === 'number' && Number.isFinite(c) && c > 0 && c <= 9999.99)) return false;
  const p = f.principals as Record<keyof typeof ROLE, unknown>, c = f.contracts as Record<string, unknown>;
  return (Object.keys(ROLE) as (keyof typeof ROLE)[]).every((r) => Array.isArray(p[r]) && (p[r] as unknown[]).length > 0 && (p[r] as unknown[]).length <= 8
      && new Set(p[r] as unknown[]).size === (p[r] as unknown[]).length && (p[r] as unknown[]).every((u) => typeof u === 'string' && ROLE[r].test(u)))
    && Object.values(c).every((d) => typeof d === 'string' && HEX64.test(d))
    && (f.managed === 'none' || (typeof f.managed === 'string' && HEX64.test(f.managed)))
    && typeof f.root === 'string' && f.root.startsWith('/') && f.root.length <= 1024 && !f.root.includes('\0');
}

type Composed = { ok: true; grant: Grant; digest: string; policy: Policy; template: Template; summary: ApprovalSummary };
type Refused = { ok: false; code: string } | { ok: false; locks: string[] };

export function createApprovals(o: { store: MissionStore; global: () => Policy | null; admission: () => Admission; denied: () => string[] | null; pin: Pin; now: () => number }) {
  const s = o.store;
  /** Inputs and pin (the only await); then compose() runs synchronously. */
  async function prepare(runId: string, facts: unknown): Promise<Refused | { ok: true; inp: Exclude<ReturnType<typeof approvedInputs>, 'unavailable'>; repoTop: string; target: string; prefix: string; pinned: Awaited<ReturnType<Pin>> | null }> {
    if (!factsOk(facts)) return { ok: false, code: 'unprovisioned' };
    const run = s.run(runId);
    if (!run || run === 'unavailable') return { ok: false, code: 'unavailable' };
    if (run.state !== 'draft') return { ok: false, code: 'not-draft' };
    const inp = approvedInputs({ store: s, runId });
    if (inp === 'unavailable') return { ok: false, code: 'unavailable' };
    let repoTop: string;
    try { repoTop = realpathSync(inp.worktree); } catch { return { ok: false, locks: ['inputs-unavailable'] }; }
    // code review 8: the denied-root and content check runs before any git call (and again after the pin, in compose)
    const v = verifyInputs({ store: s, runId, denied: o.denied(), pause: false });
    if (!v.ok) return { ok: false, locks: [v.code === 'changed' ? 'inputs-changed' : 'inputs-unavailable'] };
    const target = 'mission/' + inp.slug, prefix = target + '-tasks';
    const pinned = inp.slug.length > MAX_SLUG ? null : await o.pin({ repoTop, repoKey: inp.repoKey, target, prefix });
    return { ok: true, inp, repoTop, target, prefix, pinned };
  }

  function compose(runId: string, facts: ApprovalFacts, p: Extract<Awaited<ReturnType<typeof prepare>>, { inp: unknown }>, issuedAt: number): Composed | Refused {
    const run = s.run(runId);
    if (!run || run === 'unavailable') return { ok: false, code: 'unavailable' };
    if (run.state !== 'draft') return { ok: false, code: 'not-draft' };
    const locks: string[] = [];
    const denied = o.denied();
    if (!p.pinned) locks.push('slug-too-long');
    else if (!p.pinned.ok) locks.push(p.pinned.lock);
    const v = verifyInputs({ store: s, runId, denied, pause: false });
    if (!v.ok) locks.push(v.code === 'changed' ? 'inputs-changed' : 'inputs-unavailable');
    const eff = effective({ global: o.global(), admission: o.admission() });
    if (!eff.ok) locks.push(...eff.problems.map((x) => x.code));
    else {
      if (!eff.dispatch.allowed) locks.push(...eff.dispatch.reasons);
      if (eff.policy.costUsd <= Math.max(facts.caps.author, facts.caps.reviewer)) locks.push('threshold-too-low'); // one launch can never be the whole limit
    }
    // XAIBO-PROD-651 (V1M-T15f): every effective check must be an installed owner line pair; the grant binds their digests
    const checks = new Map<string, Check>();
    if (eff.ok) for (const t of p.inp.doc.tasks) for (const k of effectiveChecks(t, eff.policy)) checks.set(JSON.stringify(k), k);
    const pairs = new Map<string, Pair>();
    for (const k of checks.values()) {
      const m = installProblem(k) ? null : matchPair(k, facts.checks);
      if (!m) { locks.push('check-not-installed'); break; }
      pairs.set(pairDigest(m), m);
    }
    let template: Template | null = null;
    if (p.pinned?.ok) {
      const t = parseTemplate({ repoKey: p.inp.repoKey, repoTop: p.repoTop, base: p.pinned.base, branchPrefix: p.prefix, root: facts.root, create: true }, { denied });
      if (t.ok) template = t.template; else locks.push('template');
    }
    if (locks.length || !eff.ok || !template) return { ok: false, locks: [...new Set(locks.length ? locks : ['unavailable'])] };
    const pol = eff.policy;
    const policyDigest = sha(policyBytes(pol));
    const grant: Grant = { schema: 1, runId, repoKey: p.inp.repoKey, inputsDigest: run.inputsDigest!, policyDigest, principals: facts.principals, contracts: { ...facts.contracts, check: runCheckDigest(facts.contracts.check, [...pairs.values()]) },
      template: sha(enc(template)), actions: [...ACTIONS], target: p.target, remote: 'disabled', issuedAt, expiresAt: issuedAt + GRANT_TTL_MS,
      // V1M-T15e (D-M-16): the cap the launcher's contracts enforce, never a guess
      limits: { wallMinutes: pol.wallMinutes, tokens: pol.tokens, costUsd: pol.costUsd, graceSec: pol.graceSec, workers: pol.workers, attempt: { ...pol.attempt },
        retries: pol.retries, rounds: pol.rounds, launchCapUsd: Math.max(facts.caps.author, facts.caps.reviewer) }, managed: facts.managed };
    if (!validateGrant(grant, pol).ok) return { ok: false, locks: ['grant-invalid'] };
    const decided = new Map(p.inp.decisions.map((d) => [d.id, d]));
    const claude = CAPABILITIES['claude-code'];
    const summary: ApprovalSummary = {
      slug: p.inp.slug, repoKey: p.inp.repoKey, tasks: p.inp.doc.tasks.length,
      may: ['Run the Claude author on claimed files in task worktrees', 'Run the Claude reviewer read-only on each task diff', 'Run the approved checks in the external verifier, network off',
        ...(pol.providerTransport ? ['Send briefs and diffs to the agent provider'] : [])],
      wont: ['Merge, push or publish anything (local PR packages only)', 'Run author commands, web, MCP or plugins', 'Run research, a lead or an integrator', 'Create the target branch'],
      limits: { workers: pol.workers, wallMinutes: pol.wallMinutes, tokens: pol.tokens, costUsd: pol.costUsd, target: p.target, launchCapUsd: grant.limits.launchCapUsd },
      managed: facts.managed, principals: { author: facts.principals.author.length, reviewer: facts.principals.reviewer.length, check: facts.principals.check.length },
      checks: [...checks.values()],
      pins: [...new Map([...checks.values()].map((k) => { const e = parseExe(matchPair(k, facts.checks)!.exe)!; return [k.executable, { name: k.executable, path: e.path, sha: e.sha }] as const; })).values()],
      policy: Object.entries(canon(pol) as Record<string, unknown>).map(([key, x]) => {
        const preset = PRESETS[pol.preset] as Record<string, unknown>;
        return { key, value: JSON.stringify(x), changed: Object.hasOwn(preset, key) && JSON.stringify(canon(preset[key])) !== JSON.stringify(x) };
      }),
      questions: p.inp.doc.questions.map((q) => { const d = decided.get(q.id); return { id: q.id, blocking: q.blocking, decision: d?.kind ?? 'none', text: d?.text ?? q.default ?? null }; }),
      contracts: [{ role: 'author', digest: facts.contracts.author.slice(0, 12), agent: 'claude-code', pin: claude.pin }, { role: 'reviewer', digest: facts.contracts.reviewer.slice(0, 12), agent: 'claude-code', pin: claude.pin },
        { role: 'check', digest: grant.contracts.check.slice(0, 12), agent: 'verifier', pin: null }],
      worktree: { root: template.root, base: template.base, branchPrefix: template.branchPrefix },
      claims: { paths: p.inp.doc.tasks.reduce((n, t) => n + t.claims.length, 0) },
      inputsDigest: grant.inputsDigest, policyDigest, expiresAt: grant.expiresAt,
      narrowed: eff.narrowed.map((x) => x.field + ': ' + JSON.stringify(x.from) + ' -> ' + JSON.stringify(x.to) + ' (' + x.reason + ')'),
      disabled: eff.disabled.map((x) => x.what + ': ' + x.reason),
    };
    return { ok: true, grant, digest: grantDigest(grant), policy: pol, template, summary };
  }

  return {
    async offer(c: { runId: string; facts: ApprovalFacts }): Promise<{ ok: true; digest: string; issuedAt: number; summary: ApprovalSummary } | Refused> {
      const p = await prepare(c?.runId, c?.facts);
      if (!p.ok) return p;
      const issuedAt = o.now();
      const r = compose(c.runId, c.facts, p, issuedAt);
      return r.ok ? { ok: true, digest: r.digest, issuedAt, summary: r.summary } : r;
    },

    async approve(c: { runId: string; digest: string; issuedAt: number; facts: ApprovalFacts }): Promise<{ ok: true; grantDigest: string; duplicate?: true } | Refused> {
      if (!isObj(c) || typeof c.digest !== 'string' || !HEX64.test(c.digest)) return { ok: false, code: 'invalid' };
      const run = s.run(c.runId);
      if (!run || run === 'unavailable') return { ok: false, code: 'unavailable' };
      if (run.state !== 'draft') return run.grantDigest === c.digest ? { ok: true, grantDigest: c.digest, duplicate: true } : { ok: false, code: 'conflict' };
      const now = o.now();
      if (!Number.isSafeInteger(c.issuedAt) || c.issuedAt > now || now - c.issuedAt > OFFER_TTL_MS) return { ok: false, code: 'expired' };
      // code review 1: a retry that raced the first call to the write reports that call's grant, never 'not-draft'
      const settled = (code: string): { ok: true; grantDigest: string; duplicate: true } | Refused => {
        if (code !== 'not-draft') return { ok: false, code };
        const now2 = s.run(c.runId);
        return now2 && now2 !== 'unavailable' && now2.grantDigest === c.digest ? { ok: true, grantDigest: c.digest, duplicate: true } : { ok: false, code: 'conflict' };
      };
      const p = await prepare(c.runId, c.facts);
      if (!p.ok) return 'code' in p ? settled(p.code) : { ok: false, code: 'changed' };
      // review 8: nothing below awaits
      const r = compose(c.runId, c.facts, p, c.issuedAt);
      if (!r.ok) return 'code' in r ? settled(r.code) : { ok: false, code: 'changed' };
      if (r.digest !== c.digest) return { ok: false, code: 'changed' };
      const put = (part: string, content: Uint8Array) => { const w = s.putSnapshot({ commandId: 'approve:' + r.digest + ':' + part, kind: 'policy', content }); return w.ok ? w.value : null; };
      // review 7: the policy snapshot is exactly policyBytes(eff.policy), so storedGrant finds it by the grant's policy digest
      if (put('policy', policyBytes(r.policy)) !== r.grant.policyDigest || put('template', enc(r.template)) !== r.grant.template || put('grant', grantBytes(r.grant)) !== r.digest) return { ok: false, code: 'failed' };
      // code review 9: the grant digest covers the run id, so it alone names the command (never past the 128-character id limit)
      const t = s.ownerTransitionRun({ commandId: 'approve:' + r.digest, runId: c.runId, to: 'approved',
        approval: { approvalId: 'approval:' + r.digest, grantDigest: r.digest, inputsDigest: r.grant.inputsDigest } });
      if (!t.ok) return { ok: false, code: t.code };
      return t.duplicate ? { ok: true, grantDigest: r.digest, duplicate: true } : { ok: true, grantDigest: r.digest };
    },

    /** XAIBO-PROD-651: the run's effective checks (as compose computes them), so main can show the owner the lines still to install. */
    runChecks(runId: string): { ok: true; checks: Check[] } | { ok: false; code: string } {
      const run = s.run(runId);
      if (!run || run === 'unavailable') return { ok: false, code: 'unavailable' };
      const inp = approvedInputs({ store: s, runId });
      if (inp === 'unavailable') return { ok: false, code: 'unavailable' };
      const eff = effective({ global: o.global(), admission: o.admission() });
      const out = new Map<string, Check>();
      for (const t of inp.doc.tasks) for (const k of eff.ok ? effectiveChecks(t, eff.policy) : t.checks) out.set(JSON.stringify(k), k);
      return { ok: true, checks: [...out.values()] };
    },

    resumeOffer(runId: string): { ok: true; grantDigest: string; pauseReason: string | null } | { ok: false; code: string } {
      const run = s.run(runId);
      if (!run || run === 'unavailable') return { ok: false, code: 'unavailable' };
      if (run.state !== 'paused' || !run.grantDigest) return { ok: false, code: 'not-paused' };
      return { ok: true, grantDigest: run.grantDigest, pauseReason: run.pauseReason };
    },
  };
}
export type Approvals = ReturnType<typeof createApprovals>;
