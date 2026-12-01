// XAIBO-PROD-642 (V1M-T11; design .handoff/v1m-t11-design.md v3 and its security reviews): the run grant and authority. The grant
// is one canonical document, stored content-addressed (snapshot kind 'policy'); the owner approval binds its digest. authorize()
// revalidates the STORED grant before every dispatch, retry, check, review and integration, in a fixed order: Stop, run state, grant,
// clock, expiry, wall time, action and retries, inputs, effective policy, dispatch admission, spend (threshold with per-launch cap
// reservation, journaled coverage grace). It never pauses by itself: a refusal carries the pause reason for loseAuthority.
import { createHash } from 'node:crypto';
import { isObj } from '../../shared/ipc.ts';
import { verifyInputs } from './artifacts.ts';
import type { MissionStore } from './journal.ts';
import { canon, effectiveNow, parsePolicy, policyBytes, type Admission, type Policy } from './policy.ts';

export const ACTIONS = ['dispatch', 'retry', 'check', 'review', 'integrate-local'] as const;
export type Action = typeof ACTIONS[number];
export const MAX_GRANT_MS = 48 * 3600_000;
export interface GrantLimits {
  wallMinutes: number; tokens: number; costUsd: number; graceSec: number; workers: number; attempt: { turns: number; minutes: number };
  retries: number; rounds: number; launchCapUsd: number;
}
export interface Grant {
  schema: 1; runId: string; repoKey: string; inputsDigest: string; policyDigest: string;
  principals: { author: string[]; reviewer: string[]; check: string[] }; contracts: { author: string; reviewer: string; check: string };
  template: string; actions: Action[]; target: string; remote: 'disabled'; issuedAt: number; expiresAt: number; limits: GrantLimits;
  /** XAIBO-PROD-648 (V1M-T15c; T15b design review L10): the Claude managed-settings state approved with the run ('none' or its digest);
   *  bindLaunch's approvedManaged. */
  managed: string;
}
export type Authorized = { ok: true; limits: GrantLimits } | { ok: false; code: string; pause?: string };

const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[\x21-\x7e]{1,128}$/;
const ROLE_NAME = { author: /^xaibo-author-[1-9][0-9]?$/, reviewer: /^xaibo-reviewer-[1-9][0-9]?$/, check: /^xaibo-check-[1-9][0-9]?$/ };
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const exact = (x: unknown, keys: string[]): x is Record<string, unknown> => isObj(x) && Object.keys(x).length === keys.length && keys.every((k) => Object.hasOwn(x, k));
const pos = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0;
const int = (x: unknown, min = 0) => Number.isSafeInteger(x) && (x as number) >= min;

export const grantBytes = (g: Grant): Uint8Array => new TextEncoder().encode(JSON.stringify(canon(g)));
export const grantDigest = (g: Grant): string => sha(grantBytes(g));

/** Finite limits equal to the approved policy, a local target, remote capabilities disabled, a bounded expiry, role-named principals
 *  and nothing beyond the schema (review M4). */
export function validateGrant(x: unknown, policy: Policy): { ok: true } | { ok: false; problems: string[] } {
  const p: string[] = [];
  const g = x as Grant;
  if (!exact(x, ['schema', 'runId', 'repoKey', 'inputsDigest', 'policyDigest', 'principals', 'contracts', 'template', 'actions', 'target', 'remote', 'issuedAt', 'expiresAt', 'limits', 'managed'])) return { ok: false, problems: ['shape'] };
  if (g.managed !== 'none' && !(typeof g.managed === 'string' && HEX64.test(g.managed))) p.push('managed');
  if (g.schema !== 1 || typeof g.runId !== 'string' || !ID.test(g.runId) || typeof g.repoKey !== 'string' || !ID.test(g.repoKey)) p.push('identity');
  if (![g.inputsDigest, g.policyDigest, g.template].every((d) => typeof d === 'string' && HEX64.test(d))) p.push('digest');
  if (!exact(g.contracts, ['author', 'reviewer', 'check']) || !Object.values(g.contracts).every((d) => typeof d === 'string' && HEX64.test(d))) p.push('contracts');
  if (!exact(g.principals, ['author', 'reviewer', 'check'])
    || !(Object.keys(ROLE_NAME) as (keyof typeof ROLE_NAME)[]).every((r) => Array.isArray(g.principals[r]) && g.principals[r].length > 0 && g.principals[r].length <= 8
      && new Set(g.principals[r]).size === g.principals[r].length && g.principals[r].every((u) => typeof u === 'string' && ROLE_NAME[r].test(u)))) p.push('principals');
  // code review R2: the watchdog and resume authorize as 'check', so a grant without it could never run
  if (!Array.isArray(g.actions) || !g.actions.includes('check') || new Set(g.actions).size !== g.actions.length || !g.actions.every((a) => (ACTIONS as readonly string[]).includes(a))) p.push('actions');
  if (typeof g.target !== 'string' || !/^[A-Za-z0-9._/-]{1,200}$/.test(g.target) || g.target.split('/').some((s) => s === '' || s === '..' || s === '.')) p.push('target');
  if (g.remote !== 'disabled') p.push('remote');
  if (!int(g.issuedAt, 1) || !int(g.expiresAt, 1) || g.expiresAt <= g.issuedAt || g.expiresAt - g.issuedAt > MAX_GRANT_MS) p.push('expiry');
  const l = g.limits;
  if (!exact(l, ['wallMinutes', 'tokens', 'costUsd', 'graceSec', 'workers', 'attempt', 'retries', 'rounds', 'launchCapUsd']) || !exact(l.attempt, ['turns', 'minutes'])
    || ![l.wallMinutes, l.tokens, l.costUsd, l.launchCapUsd, l.graceSec, l.workers, l.attempt.turns, l.attempt.minutes, l.rounds].every(pos) || !int(l.retries)) p.push('limits');
  else {
    // the grant never carries wider limits than the approved policy
    const same = l.wallMinutes === policy.wallMinutes && l.tokens === policy.tokens && l.costUsd === policy.costUsd && l.graceSec === policy.graceSec
      && l.workers === policy.workers && l.retries === policy.retries && l.rounds === policy.rounds && l.attempt.turns === policy.attempt.turns && l.attempt.minutes === policy.attempt.minutes;
    if (!same) p.push('limits-policy');
    if (l.launchCapUsd >= l.costUsd) p.push('launch-cap'); // code review M6: one launch can never be the whole limit
  }
  return p.length ? { ok: false, problems: p } : { ok: true };
}

const decode = (b: Uint8Array | 'unavailable'): unknown => { if (b === 'unavailable') return null; try { return JSON.parse(new TextDecoder().decode(b)) as unknown; } catch { return null; } };

/** The run's stored grant and approved policy, both re-hashed by getSnapshot; anything missing or invalid is 'unavailable'. */
export function storedGrant(store: MissionStore, runId: string): { grant: Grant; policy: Policy } | null {
  const run = store.run(runId);
  if (!run || run === 'unavailable' || !run.grantDigest) return null;
  const g = decode(store.getSnapshot(run.grantDigest)) as Grant | null;
  if (!g || !isObj(g) || typeof g.policyDigest !== 'string' || !HEX64.test(g.policyDigest)) return null;
  const pp = parsePolicy(decode(store.getSnapshot(g.policyDigest)));
  if (!pp.ok || !validateGrant(g, pp.policy).ok || g.runId !== runId || g.inputsDigest !== run.inputsDigest || grantDigest(g) !== run.grantDigest) return null;
  return { grant: g, policy: pp.policy };
}

/** Spend against the grant (review H4, L8): reserved = known + unpriced * cap; dispatch also reserves its own launch; ended launches
 *  with unknown spend start a journaled grace (resume mode never writes). */
export function spendCheck(o: { store: MissionStore; runId: string; limits: GrantLimits; now: number; action: Action; write: boolean; live?: { usd: number; tokens: number } }):
  { ok: true } | { ok: false; code: 'threshold' | 'coverage' | 'reserve'; pause?: string } {
  const sp = o.store.runSpend(o.runId);
  const cap = o.limits.launchCapUsd;
  const known = sp.amountUsd ?? 0;
  // code review L2: running launches are already reserved at their cap; live spend counts only beyond it (max(live, cap))
  const liveUsd = Math.max(0, (o.live?.usd ?? 0) - sp.running * cap);
  if (known + sp.unpriced * cap + liveUsd >= o.limits.costUsd || sp.tokensKnown + (o.live?.tokens ?? 0) >= o.limits.tokens) return { ok: false, code: 'threshold', pause: 'threshold' };
  for (const id of o.write ? o.store.coverageLaunches(o.runId) : []) { // code review M1: resume mode acknowledges gaps instead
    const start = o.store.graceStart(o.runId, id, o.write);
    if (start !== null && o.now - start >= o.limits.graceSec * 1000) return { ok: false, code: 'coverage', pause: 'coverage' };
  }
  // code review M6: same boundary as the threshold; V1M-T15a review M5: a review launch reserves its cap like an author launch
  if ((o.action === 'dispatch' || o.action === 'retry' || o.action === 'review') && known + (sp.unpriced + 1) * cap + liveUsd >= o.limits.costUsd) return { ok: false, code: 'reserve' };
  return { ok: true };
}

export function authorize(o: {
  store: MissionStore; runId: string; action: Action; attemptId?: string; now: number; admission: Admission; global: Policy | null;
  denied?: string[] | null; verify?: () => { ok: true } | { ok: false; code: string }; resume?: boolean; live?: { usd: number; tokens: number };
  /** The watchdog's 1 s check (review H3): everything except the expensive input re-hash (XAIBO-PROD-682: the in-memory policy
   *  recomputation runs too, so tightening Autonomy pauses a running launch at once, FR-62). */
  cheap?: boolean;
}): Authorized {
  const run = o.store.run(o.runId);
  if (!run || run === 'unavailable') return { ok: false, code: 'unavailable', pause: 'unavailable' }; // code review H1: fail closed
  if (o.store.stopped(o.runId)) return { ok: false, code: 'stopped' };
  if (o.resume ? run.state !== 'paused' : run.state !== 'running') return { ok: false, code: 'not-running' };
  const sg = storedGrant(o.store, o.runId);
  if (!sg) return { ok: false, code: 'unavailable', pause: 'unavailable' };
  const { grant, policy } = sg;
  const last = o.store.lastJournalAt(o.runId);
  if (last !== null && o.now < last) return { ok: false, code: 'clock', pause: 'clock' }; // review L5
  if (o.now >= grant.expiresAt) return { ok: false, code: 'expired', pause: 'expired' };
  const started = o.store.runStartedAt(o.runId);
  if (started === null || o.now - started >= grant.limits.wallMinutes * 60_000) return { ok: false, code: 'wall-time', pause: 'wall-time' };
  let action = o.action;
  if (!(ACTIONS as readonly string[]).includes(action)) return { ok: false, code: 'action' };
  if (o.attemptId !== undefined) {
    const a = o.store.attempt(o.attemptId);
    if (!a || a.runId !== o.runId) return { ok: false, code: 'unavailable' };
    if ((action === 'dispatch' || action === 'retry') && a.n > 1) action = 'retry'; // review M3: from the attempt row, not a label
    if (a.n > 1 + grant.limits.retries) return { ok: false, code: 'retries' };
    // code review M2: an author launch runs as a principal and under the contract the grant names
    if ((action === 'dispatch' || action === 'retry') && (!grant.principals.author.includes(a.principal) || a.contractDigest !== grant.contracts.author)) return { ok: false, code: 'grant-mismatch', pause: 'grant-mismatch' };
  }
  if (!grant.actions.includes(action)) return { ok: false, code: 'action' };
  if (!o.cheap) {
    const v = (o.verify ?? (() => verifyInputs({ store: o.store, runId: o.runId, denied: o.denied ?? null, pause: false })))();
    if (!v.ok) return v.code === 'changed' ? { ok: false, code: 'changed', pause: 'inputs-changed' } : { ok: false, code: 'unavailable', pause: 'inputs-unavailable' };
  }
  const eff = effectiveNow({ approved: policy, global: o.global, admission: o.admission }); // GM-3 d1: the cheap check too
  if (!eff.ok || sha(policyBytes(eff.policy)) !== grant.policyDigest) return { ok: false, code: 'policy-changed', pause: 'policy-changed' };
  if (!o.cheap && (action === 'dispatch' || action === 'retry') && !eff.dispatch.allowed) return { ok: false, code: 'dispatch' };
  const s = spendCheck({ store: o.store, runId: o.runId, limits: grant.limits, now: o.now, action, write: !o.resume, ...(o.live ? { live: o.live } : {}) });
  if (!s.ok) return s;
  return { ok: true, limits: grant.limits };
}
