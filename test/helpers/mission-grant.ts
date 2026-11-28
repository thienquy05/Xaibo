// Synthetic test helper (V1M-T15a): a valid stored grant and approved policy for a draft run, approved with that grant. Review intents and
// rounds read the stored grant (design .handoff/v1m-t15a-design.md D/M5), so mission setups that review need a real one.
import assert from 'node:assert/strict';
import { grantBytes, type Grant } from '../../src/service/missions/grant.ts';
import { PRESETS, effectiveNow, policyBytes, type Policy } from '../../src/service/missions/policy.ts';
import type { MissionStore } from '../../src/service/missions/journal.ts';

export const ADMISSION = { authorSlots: 2, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
export const GLOBAL: Policy = { ...PRESETS.balanced, tokens: 1_000_000, costUsd: 10 } as Policy;
const C = 'c'.repeat(64);

export function approveWithGrant(m: MissionStore, o: { runId: string; inputsDigest: string; cmd: () => string; now?: number; repoKey?: string; grant?: Partial<Grant> }) {
  const eff = effectiveNow({ approved: GLOBAL, global: GLOBAL, admission: ADMISSION });
  assert.ok(eff.ok);
  const p = eff.policy;
  const put = (content: Uint8Array) => { const r = m.putSnapshot({ commandId: o.cmd(), kind: 'policy', content }); assert.ok(r.ok, JSON.stringify(r)); return (r as { value: string }).value; };
  const policyDigest = put(policyBytes(p));
  const t = o.now ?? 1_000_000;
  const grant: Grant = { schema: 1, runId: o.runId, repoKey: o.repoKey ?? 'repo:synthetic', inputsDigest: o.inputsDigest, policyDigest,
    principals: { author: ['xaibo-author-1', 'xaibo-author-2'], reviewer: ['xaibo-reviewer-1', 'xaibo-reviewer-2'], check: ['xaibo-check-1'] },
    contracts: { author: C, reviewer: C, check: 'f'.repeat(64) }, template: 'a'.repeat(64), actions: ['dispatch', 'retry', 'check', 'review', 'integrate-local'],
    target: 'mission/m1', remote: 'disabled', issuedAt: t, expiresAt: t + 8 * 3600_000,
    limits: { wallMinutes: p.wallMinutes, tokens: p.tokens, costUsd: p.costUsd, graceSec: p.graceSec, workers: p.workers, attempt: { ...p.attempt }, retries: p.retries, rounds: p.rounds, launchCapUsd: 2 },
    ...o.grant };
  const grantDigest = put(grantBytes(grant));
  const r = m.ownerTransitionRun({ commandId: o.cmd(), runId: o.runId, to: 'approved', approval: { approvalId: o.cmd(), grantDigest, inputsDigest: o.inputsDigest } });
  assert.ok(r.ok, JSON.stringify(r));
  return { grant, grantDigest };
}
