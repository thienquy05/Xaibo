// Synthetic test helper (V1M-T15a): a valid stored grant and approved policy for a draft run, approved with that grant. Review intents and
// rounds read the stored grant (design .handoff/v1m-t15a-design.md D/M5), so mission setups that review need a real one.
import assert from 'node:assert/strict';
import { grantBytes, type Grant } from '../../src/service/missions/grant.ts';
import { PRESETS, effectiveNow, policyBytes, type Policy } from '../../src/service/missions/policy.ts';
import type { MissionStore } from '../../src/service/missions/journal.ts';

export const ADMISSION = { authorSlots: 2, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
export const GLOBAL: Policy = { ...PRESETS.balanced, tokens: 1_000_000, costUsd: 10 } as Policy;
const C = 'c'.repeat(64);

/** XAIBO-PROD-648 (V1M-T15c): the store refuses a launch without a binding; fixtures bind first (a spread side effect, so it runs before the
 *  transition it sits in). A repeat call with the same command id answers duplicate; a bind by another command fails the fixture. */
export const bindFirst = (m: Pick<MissionStore, 'bindAttempt'>, attemptId: string) => {
  const r = m.bindAttempt({ commandId: 'bind-first:' + attemptId, attemptId, bindingDigest: 'b'.repeat(64) });
  assert.ok(r.ok, 'code review 6: the fixture bind itself succeeds: ' + JSON.stringify(r)); // a duplicate command id answers ok with duplicate
  return {};
};

/** XAIBO-PROD-673 (D-M-14 item 5): a valid grant for the run, stored (the store refuses draft -> approved without it); not yet approved. */
export function putGrant(m: MissionStore, o: { runId: string; inputsDigest: string; cmd: () => string; now?: number; repoKey?: string; grant?: Partial<Grant> }) {
  const eff = effectiveNow({ approved: GLOBAL, global: GLOBAL, admission: ADMISSION });
  assert.ok(eff.ok);
  const p = eff.policy;
  const put = (content: Uint8Array) => { const r = m.putSnapshot({ commandId: o.cmd(), kind: 'policy', content }); assert.ok(r.ok, JSON.stringify(r)); return (r as { value: string }).value; };
  const policyDigest = put(policyBytes(p));
  const t = o.now ?? 1_000_000;
  const grant: Grant = { schema: 1, runId: o.runId, repoKey: o.repoKey ?? 'repo:synthetic', inputsDigest: o.inputsDigest, policyDigest,
    principals: { author: ['xaibo-author-1', 'xaibo-author-2'], reviewer: ['xaibo-reviewer-1', 'xaibo-reviewer-2'], check: ['xaibo-check-1'] },
    contracts: { author: C, reviewer: C, check: 'f'.repeat(64) }, template: 'a'.repeat(64), actions: ['dispatch', 'retry', 'check', 'review', 'integrate-local'],
    target: 'mission/m1', remote: 'disabled', issuedAt: t, expiresAt: t + 8 * 3600_000, managed: 'none',
    limits: { wallMinutes: p.wallMinutes, tokens: p.tokens, costUsd: p.costUsd, graceSec: p.graceSec, workers: p.workers, attempt: { ...p.attempt }, retries: p.retries, rounds: p.rounds, launchCapUsd: 2 },
    ...o.grant };
  return { grant, grantDigest: put(grantBytes(grant)) };
}

export function approveWithGrant(m: MissionStore, o: { runId: string; inputsDigest: string; cmd: () => string; now?: number; repoKey?: string; grant?: Partial<Grant> }) {
  const { grant, grantDigest } = putGrant(m, o);
  const r = m.ownerTransitionRun({ commandId: o.cmd(), runId: o.runId, to: 'approved', approval: { approvalId: o.cmd(), grantDigest, inputsDigest: o.inputsDigest } });
  assert.ok(r.ok, JSON.stringify(r));
  return { grant, grantDigest };
}
