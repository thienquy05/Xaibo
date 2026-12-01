// XAIBO-PROD-648 (V1M-T15c; design .handoff/v1m-t15c-design.md v2 F and review 1/3/5/10): main owns the binding consent for a mission
// run. The renderer names a run id only; main asks the service for the offer (with main's own facts), shows a native warning dialog
// (Cancel first and default, every value escaped with the grants escaping, never cut: over the budget is refused), counts a click within
// 750 ms as Cancel, refuses a repeat for the same run for 10 s after a Cancel, and only the approve button sends approveRun with the
// offered digest and issue time and FRESH facts. One flow at a time. An unknown outcome (timeout, restart) retries approveRun once with
// the same arguments: the service answers duplicate, changed or expired exactly, and never makes a second grant. No Electron import.
// XAIBO-PROD-657 (V1M-T16b; .handoff/v1m-t16b-design.md v2): preview() serves the renderer's approval sheet from the same offer, read
// only: one at a time, never a dialog, grant or cooldown; the offer digest and issue time stay here. main remembers a hash of the last
// previewed summary per run (expiry excluded) and approve refuses 'changed' when the offer it would confirm differs (design review 2).
import { createHash } from 'node:crypto';
import type { ApprovalFacts, ApprovalSummary } from '../../service/missions/approval.ts';
import { CEILINGS } from '../../service/missions/ceilings.ts';
import type { MissionReply } from '../../shared/ipc.ts';
import { esc, q, type GrantDialog } from '../grants.ts';
import { policyWords } from '../../shared/policy-words.ts';

const DETAIL_MAX = 6_000;
const CLICK_MS = 750;
const PREVIEW_REUSE_MS = 1_000;
const COOLDOWN_MS = 10_000;
const WARNING = 'Thresholds may overshoot; worst-case spend unavailable.'; // design §6.14.5: main's own text, not the service's
const RETRY = new Set(['timeout', 'restart', 'exit', 'unavailable', 'busy']); // never answered: the same call is safe to repeat once
const refused = (code: string): MissionReply => ({ status: 'refused', code });
// design review 6: lock codes as the renderer may show them (a code, optionally ':' and a field), capped
const LOCK = /^[a-z][a-z-]{0,39}(:[\w.[\]-]{1,80})?$/;
const locksOf = (l: unknown) => (Array.isArray(l) ? l : []).filter((x): x is string => typeof x === 'string' && LOCK.test(x)).slice(0, CEILINGS.approvalLocks.max);
const hashOf = (s: ApprovalSummary) => createHash('sha256').update(JSON.stringify({ ...s, expiresAt: 0 })).digest('hex');
const codeOf = (e: unknown) => (e instanceof Error && /^[a-z-]{1,32}$/.test(e.message) ? e.message : 'failed');

/** The binding consent: What/Allowed/Limits/Checks in the message, every bound field in the detail; null when over the budget. */
export function approvalDialog(s: ApprovalSummary): GrantDialog | null {
  const message = [
    'Approve one run of ' + q(s.slug) + ' in ' + q(s.repoKey) + '?', '',
    'What: ' + s.tasks + ' tasks.',
    'Allowed:', ...s.may.map((x) => '  May: ' + q(x)), ...s.wont.map((x) => "  Won't: " + q(x)),
    'Limits: ' + s.limits.workers + ' workers, ' + s.limits.wallMinutes + ' min wall time, ' + s.limits.tokens + ' tokens, ~$' + s.limits.costUsd + ' stop threshold, ~$' + s.limits.launchCapUsd + ' per launch, target ' + q(s.limits.target),
    'Checks:', ...(s.checks.length ? s.checks.map((c) => '  ' + q(c.executable) + ' [' + c.args.map(q).join(',') + '] in ' + q(c.cwd) + ', ' + c.timeoutSec + ' s') : ['  none']),
    '', WARNING,
  ].join('\n');
  const detail = [
    'Binding:', '  Repo: ' + q(s.repoKey), '  Inputs: ' + q(s.inputsDigest), '  Policy: ' + q(s.policyDigest), '  Expires: ' + new Date(s.expiresAt).toISOString(),
    '  Worktrees: root ' + q(s.worktree.root) + ', base ' + q(s.worktree.base) + ', branches ' + q(s.worktree.branchPrefix) + '/<task>', '  Claimed paths: ' + s.claims.paths,
    '  Managed settings: ' + esc(s.managed), '  Principals: ' + s.principals.author + ' author, ' + s.principals.reviewer + ' reviewer, ' + s.principals.check + ' check',
    // code review 3 / XAIBO-PROD-686: the canonical JSON value from the service in plain words, escaped once, never re-quoted
    'Policy:', ...s.policy.map((p) => '  ' + p.key + ': ' + esc(policyWords(p.value)) + (p.changed ? ' (changed from the preset)' : '')),
    'Questions:', ...(s.questions.length ? s.questions.map((x) => '  ' + q(x.id) + (x.blocking ? ' (blocking)' : '') + ': ' + x.decision + (x.text === null ? '' : ' ' + q(x.text))) : ['  none']),
    // XAIBO-PROD-651 (security review L2): the binary each check name runs, as the owner-installed line pins it
    'Check executables:', ...(s.pins.length ? s.pins.map((p) => '  ' + q(p.name) + ' -> ' + q(p.path) + ' ' + p.sha.slice(0, 12)) : ['  none']),
    'Agents:', ...s.contracts.map((c) => '  ' + c.role + ': ' + q(c.agent) + (c.pin ? ' ' + q(c.pin) : '') + ', contract ' + q(c.digest)),
    'Narrowed:', ...(s.narrowed.length ? s.narrowed.map((x) => '  ' + q(x)) : ['  none']),
    'Disabled:', ...(s.disabled.length ? s.disabled.map((x) => '  ' + q(x)) : ['  none']),
  ].join('\n');
  if (detail.length > DETAIL_MAX || message.length > DETAIL_MAX) return null;
  return { type: 'warning', title: 'Approve run', message, detail, buttons: ['Cancel', 'Approve run'], defaultId: 0, cancelId: 0, noLink: true };
}

function resumeDialog(pauseReason: string | null): GrantDialog {
  const message = 'Resume this paused run?\n\nPaused: ' + q(pauseReason ?? 'unknown');
  return { type: 'warning', title: 'Resume run', message, detail: 'Resuming re-checks the run grant, its inputs, the effective policy and spend before any work starts. It grants nothing new.',
    buttons: ['Cancel', 'Resume run'], defaultId: 0, cancelId: 0, noLink: true };
}

type Offer = { ok: true; digest: string; issuedAt: number; summary: ApprovalSummary } | { ok: false; code: string } | { ok: false; locks: string[] };
type Approved = { ok: true; grantDigest: string; duplicate?: true } | { ok: false; code: string } | { ok: false; locks: string[] };
export interface ApprovalDeps {
  port: { approvalOffer(c: { runId: string; facts: ApprovalFacts }): Promise<unknown>; approveRun(c: { runId: string; digest: string; issuedAt: number; facts: ApprovalFacts }): Promise<unknown>;
    resumeOffer(runId: string): Promise<unknown> };
  /** main's approval facts (admitted principals, contract line digests, managed state, mission root); null while unprovisioned. */
  facts(): ApprovalFacts | null;
  /** The native message box; true only for the approve button. */
  confirm(d: GrantDialog): Promise<boolean>;
  /** A monotonic clock (ms). */
  now(): number;
  uuid(): string;
  runtime: { provisioned: boolean; resume(runId: string, approval: { approvalId: string; grantDigest: string }): Promise<{ ok: true } | { ok: false; code: string }> };
}

export function createApprovalFlow(d: ApprovalDeps) {
  let busy = false;
  // security review 2/5: one preview in flight (the same run shares it, another run is busy) and the last reply reused for 1 s
  let pending: { runId: string; p: Promise<MissionReply> } | null = null;
  let last: { runId: string; at: number; reply: MissionReply } | null = null;
  const cooldown = new Map<string, number>();
  const previewed = new Map<string, string>(); // run id -> hash of the summary the sheet showed; bounded like cooldown
  const once = async (fn: () => Promise<MissionReply>): Promise<MissionReply> => {
    if (busy) return refused('busy'); // taken before any await
    busy = true;
    try { return await fn(); } catch { return refused('failed'); } finally { busy = false; }
  };
  const cooled = (runId: string) => (cooldown.get(runId) ?? -Infinity) > d.now();
  const asked = async (runId: string, dialog: GrantDialog) => {
    const opened = d.now();
    const yes = await d.confirm(dialog);
    if (yes && d.now() - opened >= CLICK_MS) return true;
    if (cooldown.size >= 256) cooldown.clear(); // bounded; a cleared entry only shortens a cooldown
    cooldown.set(runId, d.now() + COOLDOWN_MS); // review 10: no dialog loop until the owner clicks through
    return false;
  };
  return {
    approve: (runId: string) => once(async () => {
      last = null; // re-review N3: after any approve the sheet's reload reads a fresh offer
      if (cooled(runId)) return refused('cooldown');
      const facts = d.facts();
      if (!facts) return refused('unprovisioned');
      const o = await d.port.approvalOffer({ runId, facts }).catch((e: unknown) => ({ ok: false, code: codeOf(e) })) as Offer;
      if (!o.ok) return 'locks' in o ? { status: 'locked', locks: locksOf(o.locks) } : refused(o.code);
      const seen = previewed.get(runId);
      if (seen !== undefined && seen !== hashOf(o.summary)) return refused('changed'); // the sheet reloads; never a dialog the owner did not review
      const dialog = approvalDialog(o.summary);
      if (!dialog) return refused('oversize');
      if (!(await asked(runId, dialog))) return { status: 'cancelled' };
      const fresh = d.facts();
      if (!fresh) return refused('unprovisioned');
      const arg = { runId, digest: o.digest, issuedAt: o.issuedAt, facts: fresh };
      for (let i = 0; i < 2; i++) {
        let r: Approved;
        try { r = await d.port.approveRun(arg) as Approved; } catch (e) { const c = codeOf(e); if (RETRY.has(c)) continue; return refused(c); }
        return r.ok ? { status: 'approved' } : 'locks' in r ? { status: 'locked', locks: locksOf(r.locks) } : refused(r.code);
      }
      return { status: 'unknown' }; // review 3: the owner reconciles by reading the run; never a second grant
    }),
    preview: (runId: string): Promise<MissionReply> => {
      // design review 1: each offer reads and hashes the inputs and runs git in the repository
      if (pending) return pending.runId === runId ? pending.p : Promise.resolve(refused('busy'));
      if (last && last.runId === runId && d.now() - last.at < PREVIEW_REUSE_MS) return Promise.resolve(last.reply);
      const p = (async (): Promise<MissionReply> => {
        const facts = d.facts();
        if (!facts) return refused('unprovisioned');
        const o = await d.port.approvalOffer({ runId, facts }).catch((e: unknown) => ({ ok: false, code: codeOf(e) })) as Offer;
        if (!o.ok) return 'locks' in o ? { status: 'locked', locks: locksOf(o.locks) } : refused(o.code);
        if (!approvalDialog(o.summary)) return refused('oversize'); // the native consent's own budget
        if (previewed.size >= 256) previewed.clear(); // a cleared entry only skips the changed check; the native consent still binds
        previewed.set(runId, hashOf(o.summary));
        const summary: Partial<ApprovalSummary> = { ...o.summary, pins: o.summary.pins.map((x) => ({ ...x, sha: x.sha.slice(0, 12) })) };
        delete summary.expiresAt; // security review 3: the issue time is derivable from it
        return { status: 'ok', value: { summary } };
      })().catch(() => refused('failed'));
      pending = { runId, p };
      // re-review N3: only an ok reply is reused (a Retry after a refusal asks again)
      return p.then((reply) => { pending = null; last = reply.status === 'ok' ? { runId, at: d.now(), reply } : null; return reply; });
    },
    resume: (runId: string) => once(async () => {
      if (!d.runtime.provisioned) return refused('unprovisioned'); // review 10: never a dialog that cannot work
      if (cooled(runId)) return refused('cooldown');
      const o = await d.port.resumeOffer(runId).catch((e: unknown) => ({ ok: false, code: codeOf(e) })) as { ok: true; grantDigest: string; pauseReason: string | null } | { ok: false; code: string };
      if (!o.ok) return refused(o.code);
      if (!(await asked(runId, resumeDialog(o.pauseReason)))) return { status: 'cancelled' };
      const r = await d.runtime.resume(runId, { approvalId: d.uuid(), grantDigest: o.grantDigest });
      return r.ok ? { status: 'resumed' } : refused(r.code);
    }),
  };
}
