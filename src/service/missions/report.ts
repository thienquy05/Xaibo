// XAIBO-PROD-645 (V1M-T14; design .handoff/v1m-t14-design.md v2 and its security review): the morning report. Facts come only from
// store rows (journal, evidence, escalations, defaults, spend, integrations, authority-lost facts); owner commentary is a fenced note that
// can never relabel a fact. Rendering codes every enum, neutralizes every free-text field and checks it against the shared secret/privacy
// patterns on its own ([withheld] instead of losing the report), and never prints principals, sessions, worktree paths, lease ids or
// refs. Checkpoints record intent before the repo write (ownership survives a restart), write a private 0600 copy first, never overwrite
// an owner edit or recreate an owner removal, and record every failure; a retry rewrites the latest digest only. Retention expires a run
// 45 days after its terminal transition, under clock guards, and never touches repo docs, worktrees, refs or native data.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite, fsyncDir, privateDir } from '../fs-private.ts';
import { PATTERNS } from '../../shared/secret-patterns.ts';
import { renderDecisions, rewriteAt, sweepTemps } from './artifacts.ts';
import { storedGrant } from './grant.ts';
import { RETENTION_MS, type MissionStore } from './journal.ts';
import { clean, code } from './pr.ts';
import { CEILINGS } from './ceilings.ts';

export const MAX_REPORT = CEILINGS.reportBytes.max;
export { RETENTION_MS };
/** XAIBO-PROD-661 (V1M-T17a1): the report scan cadence and per-tick bound; quiescence to checkpoint stays under M22's 5 s. */
export const REPORT_TICK_MS = 2000;
export const REPORT_PER_TICK = 4;
const PLACEHOLDER = '# Report\n\nNot started. Xaibo writes this report during the run.\n';
const ID = /^[\x21-\x7e]{1,128}$/;
const PAUSE = new Set(['restart', 'quit', 'threshold', 'coverage', 'expired', 'wall-time', 'policy-changed', 'inputs-changed', 'inputs-unavailable', 'unknown-ownership', 'unavailable', 'clock', 'grant-mismatch']);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export interface Facts {
  slug?: string; runState: string; pauseReason: string | null; recovered: boolean; expired: boolean; keptUntil: number | null;
  /** XAIBO-PROD-661: the newest fact's time (the reporter's own rows excluded), so the same facts render the same bytes. */
  asOf: number;
  tasks: { id: string; state: string; blocked: string | null; checked: boolean; reviewed: boolean }[];
  escalations: { kind: string; category: string | null; taskId: string | null }[];
  defaults: { questionId: string; text: string | null; approved: boolean }[];
  spend: { usd: number | null; coverage: string; tokenCoverage: string; tokens: number; unpriced: number; limitUsd: number | null; limitTokens: number | null; overshoot: string };
  integrations: { state: string; reason: string | null; prepared: boolean }[];
  /** XAIBO-PROD-676 (V1M-T17f4b, owner: report only): branches of earlier integrations that wrote a step; Xaibo never deletes them. */
  leftoverBranches: string[]; branchesEarlier: number;
  latency: { detectedToDecidedMs: number | null; stops: number; survivors: number; unconfirmed: number; slowestMs: number | null }[];
  /** XAIBO-PROD-664: turns past the per-attempt limit over the run's attempts, and the longest observation delay (M20). */
  turns?: { overshoot: number; delayMs: number | null; missing: number };
  complete: boolean; mergeEligible: boolean; audit: string[]; auditEarlier: number;
  /** V1M-T15a (D-M-10): unresolved local packages, by task, with short digest prefixes. */
  packages: { taskId: string; snapshot: string; pr: string }[];
}

/** Review M2: a halted store or a missing run is unavailable, never a report of nothing. */
export function reportFacts(store: MissionStore, runId: string, inputs: { decisions: { id: string; kind: string; text?: string }[] }): Facts | { unavailable: true } {
  if (store.halted || !ID.test(runId)) return { unavailable: true };
  const run = store.run(runId);
  if (!run || run === 'unavailable') return { unavailable: true };
  const expiredAt = store.expiredAt(runId);
  const expired = expiredAt !== null;
  const ended = store.runEndedAt(runId);
  const journal = store.journal(runId);
  const audited = journal.filter((e) => e.kind === 'evidence' || e.kind === 'integration');
  const left = leftoverBranches(store, runId);
  const tasks = store.taskFacts(runId).map((t) => (expired ? { id: t.taskId, state: 'expired', blocked: t.blocked, checked: false, reviewed: false } : { id: t.taskId, state: t.state, blocked: t.blocked, checked: t.checked, reviewed: t.reviewed }));
  const sp = store.runSpend(runId);
  const g = storedGrant(store, runId);
  const limitUsd = g?.grant.limits.costUsd ?? null, limitTokens = g?.grant.limits.tokens ?? null;
  // review M3: overshoot only from complete coverage; otherwise a lower bound or unavailable
  let overshoot = 'unavailable';
  if (sp.amountUsd !== null && limitUsd !== null) {
    if (sp.coverage === 'full' && sp.unpriced === 0) overshoot = sp.amountUsd > limitUsd ? '~$' + (sp.amountUsd - limitUsd).toFixed(2) : 'none';
    else if (sp.amountUsd > limitUsd) overshoot = 'at least ~$' + (sp.amountUsd - limitUsd).toFixed(2);
  }
  const lost = journal.filter((e) => e.kind === 'authority-lost').map((e) => {
    let d: { decidedAt?: unknown; detectedAt?: unknown; results?: unknown; totals?: { stops?: unknown; unconfirmed?: unknown; survivors?: unknown; slowestMs?: unknown } } = {};
    try { d = JSON.parse(e.detail ?? '{}') as typeof d; } catch { /* unreadable: counts as unavailable */ }
    const rs = Array.isArray(d.results) ? d.results as { survivors?: unknown; stopped?: unknown; code?: unknown; elapsedMs?: unknown }[] : [];
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : null);
    // XAIBO-PROD-664 (V1M-T17b1): a stop is unconfirmed when it did not report stopped or carried a stop code; totals survive truncation
    const t = d.totals ?? {};
    const times = rs.map((r) => num(r.elapsedMs)).filter((x): x is number => x !== null);
    return { detectedToDecidedMs: typeof d.decidedAt === 'number' && typeof d.detectedAt === 'number' ? d.decidedAt - d.detectedAt : null,
      stops: num(t.stops) ?? rs.length, survivors: num(t.survivors) ?? rs.reduce((n, r) => n + (typeof r.survivors === 'number' ? r.survivors : 0), 0),
      unconfirmed: num(t.unconfirmed) ?? rs.filter((r) => r.stopped !== true || (r.code !== null && r.code !== undefined)).length,
      slowestMs: num(t.slowestMs) !== null ? Math.round(num(t.slowestMs)!) : times.length ? Math.round(Math.max(...times)) : null }; // review L3/L4
  });
  // review M2: launched attempts without limit facts (an end from before T17b1, a restart end, an abandoned launch) make the overshoot a lower bound
  const endedRows = journal.filter((e) => e.kind === 'attempt' && e.to_state === 'ended');
  const launches = store.endedLaunches(runId); // re-review L1: restart ends write no attempt row
  const limits = endedRows.map((e) => {
    try { return (JSON.parse(e.detail ?? '{}') as { limits?: { overshoot?: unknown; observationDelayMs?: unknown } }).limits ?? null; } catch { return null; }
  }).filter((l): l is { overshoot?: unknown; observationDelayMs?: unknown } => !!l);
  const over = limits.reduce((n, l) => n + (typeof l.overshoot === 'number' && l.overshoot > 0 ? l.overshoot : 0), 0);
  // review L6: the observation delay of the attempts that overshot
  const delays = limits.filter((l) => typeof l.overshoot === 'number' && l.overshoot > 0).map((l) => l.observationDelayMs).filter((x): x is number => typeof x === 'number');
  const approved = new Map(inputs.decisions.filter((d) => d.kind === 'default').map((d) => [d.id, d.text ?? null]));
  const c = store.runCompletion(runId);
  return {
    // security review N7: createRun always journals, so asOf is never 0 for a real run
    asOf: journal.reduce((m, e) => (e.kind === 'checkpoint' || e.kind === 'artifact' ? m : Math.max(m, e.at)), 0),
    runState: run.state, pauseReason: run.pauseReason === null ? null : PAUSE.has(run.pauseReason) ? run.pauseReason : 'other',
    // code review L-3: recovered = paused for a restart and later running again
    recovered: journal.some((e, i) => e.kind === 'run' && e.to_state === 'paused' && /"reason":"restart"/.test(e.detail ?? '') && journal.slice(i + 1).some((n) => n.kind === 'run' && n.to_state === 'running')), expired, keptUntil: ended === null ? null : ended + RETENTION_MS,
    tasks, escalations: store.escalations(runId).map((e) => ({ kind: e.kind, category: e.category, taskId: e.taskId })),
    // review H3: the default text shown is the owner's approved text, never the stored row's
    defaults: store.defaults(runId).map((d) => ({ questionId: d.questionId, text: approved.get(d.questionId) ?? null, approved: approved.has(d.questionId) && approved.get(d.questionId) === d.choice })),
    spend: { usd: sp.amountUsd, coverage: sp.coverage, tokenCoverage: sp.tokenCoverage, tokens: sp.tokensKnown, unpriced: sp.unpriced, limitUsd, limitTokens, overshoot },
    leftoverBranches: left.slice(-CEILINGS.reportBranches.max), branchesEarlier: Math.max(0, left.length - CEILINGS.reportBranches.max),
    integrations: store.integrationsOf(runId).map((i) => ({ state: expired ? 'expired' : i.state, reason: i.reason, prepared: !expired && i.state === 'prepared' })),
    latency: lost, ...(launches ? { turns: { overshoot: over, delayMs: delays.length ? Math.max(...delays) : null, missing: Math.max(0, launches - limits.length) } } : {}), complete: !expired && c.complete, mergeEligible: !expired && c.mergeEligible,
    packages: expired ? [] : store.packages(runId).map((p) => ({ taskId: p.taskId, snapshot: p.snapshotDigest.slice(0, 12), pr: p.prDigest.slice(0, 12) })),
    audit: audited.slice(-CEILINGS.reportAudit.max).map((e) => sha(runId + ':' + e.subject).slice(0, 16)), // review L2: opaque
    auditEarlier: Math.max(0, audited.length - CEILINGS.reportAudit.max), // XAIBO-PROD-675: the cut is said, never silent
  };
}

/** Review M1: a free-text field is neutralized and checked alone; a match withholds that field, not the report. */
const field = (s: string | null | undefined) => { if (s === null || s === undefined) return 'unavailable'; const t = clean(String(s)); return t && !PATTERNS.some(([, re]) => re.test(t)) ? code(t) : '[withheld]'; };
const enumOf = (s: string | null | undefined) => (s && /^[a-z0-9-]{1,40}$/.test(s) ? s : 'other');

export function renderReport(f: Facts, o: { slug: string; commentary?: string; now: number }): string {
  const parked = f.tasks.filter((t) => t.state === 'parked');
  const needs = [
    ...parked.map((t) => '- ' + field(t.id) + ' parked: ' + enumOf(t.blocked)),
    ...f.escalations.filter((e) => ['conflict', 'question', 'large-resolution', 'containment'].includes(e.kind)).map((e) => '- escalation ' + enumOf(e.kind) + (e.category ? ' (' + enumOf(e.category) + ')' : '') + (e.taskId ? ' on ' + field(e.taskId) : '')),
    ...f.escalations.filter((e) => e.kind === 'finding').map((e) => '- finding ' + (Object.hasOwn(FINDING_LABEL, e.category ?? '') ? FINDING_LABEL[e.category!] : 'other') + ' (heuristic)' + (e.taskId ? ' on ' + field(e.taskId) : '')),
    ...f.latency.filter((l) => l.survivors > 0 || l.unconfirmed > 0).map(() => '- a stop could not be confirmed: check the run'),
    ...f.defaults.filter((d) => !d.approved).map((d) => '- default ' + field(d.questionId) + ' is not in the approved inputs'),
    ...(f.leftoverBranches ?? []).map((r) => '- integration branch ' + field(r) + ' is no longer used by this run: check it, then delete it if you do not need it'),
    ...(f.branchesEarlier ? ['- ' + f.branchesEarlier + ' earlier integration branches not listed here'] : []),
    ...(f.packages ?? []).map((p) => '- unresolved package for ' + field(p.taskId) + ' (checked snapshot ' + (/^[0-9a-f]{12}$/.test(p.snapshot) ? p.snapshot : 'unavailable') + ')'),
  ];
  const lines = [
    '# Report: ' + field(o.slug), '',
    '## Needs you', ...(needs.length ? needs : ['- nothing']), '',
    '## Outcome', '- Run: ' + enumOf(f.runState) + (f.recovered ? ' (recovered after a restart)' : '') + (f.pauseReason ? ', paused: ' + enumOf(f.pauseReason) : ''),
    '- Complete: ' + (f.expired ? 'expired (private evidence purged; nothing here is current verification)' : f.complete ? 'yes' : 'no') + '; merge eligible: ' + (f.mergeEligible ? 'yes' : 'no'),
    ...f.integrations.map((i) => '- Integration: ' + enumOf(i.state) + (i.reason ? ' (' + enumOf(i.reason) + ')' : '') + (i.prepared ? ', PR text prepared locally' : '')), '',
    '## Tasks', ...f.tasks.map((t) => '- ' + field(t.id) + ': ' + enumOf(t.state) + (t.checked ? ', checked' : '') + (t.reviewed ? ', reviewed' : '') + (t.blocked ? ', ' + enumOf(t.blocked) : '')), '',
    '## Spend (estimated)', '- Estimated cost: ' + (f.spend.usd === null ? 'unavailable' : '~$' + f.spend.usd.toFixed(2)) + ' of ' + (f.spend.limitUsd === null ? 'unavailable' : '~$' + f.spend.limitUsd.toFixed(2)) + ' (coverage ' + enumOf(f.spend.coverage) + ', ' + f.spend.unpriced + ' launch(es) without a known amount)',
    '- Tokens: ' + (f.spend.tokenCoverage === 'full' ? '' : 'at least ') + f.spend.tokens + ' of ' + (f.spend.limitTokens ?? 'unavailable'), '- Overshoot: ' + f.spend.overshoot, // code review L-5
    ...f.latency.map((l) => '- Interruption: ' + (l.detectedToDecidedMs === null ? 'unavailable' : l.detectedToDecidedMs + ' ms to decide') + ', ' + l.stops + ' stop(s), ' + l.unconfirmed + ' unconfirmed, ' + l.survivors + ' survivor(s)'
      // review L5: M20 counts from detection, so the decision time is added to the slowest stop
      + (l.slowestMs === null ? '' : ', slowest stop ' + l.slowestMs + ' ms, ' + ((l.detectedToDecidedMs ?? 0) + l.slowestMs) + ' ms from ' + (l.detectedToDecidedMs === null ? 'decision' : 'detection') + ' (' + ((l.detectedToDecidedMs ?? 0) + l.slowestMs > 5000 ? 'over' : 'within') + ' the 5000 ms target)')),
    ...(!f.turns || (f.turns.overshoot === 0 && f.turns.missing === 0) ? [] : f.turns.overshoot === 0 ? ['- Turns past the per-attempt limit: unavailable for ' + f.turns.missing + ' attempt(s)']
      : ['- Turns past the per-attempt limit: ' + (f.turns.missing ? 'at least ' : '') + f.turns.overshoot + (f.turns.delayMs === null ? '' : ' (longest observation delay ' + f.turns.delayMs + ' ms)') + (f.turns.missing ? '; unavailable for ' + f.turns.missing + ' attempt(s)' : '')]), '',
    '## Defaults taken', ...(f.defaults.length ? f.defaults.map((d) => '- ' + field(d.questionId) + ': ' + (d.approved ? field(d.text) : 'not in approved inputs')) : ['- none']), '',
    '## Escalations', ...(f.escalations.length ? f.escalations.map((e) => '- ' + enumOf(e.kind) + (e.category ? ' (' + enumOf(e.category) + ')' : '') + (e.taskId ? ': ' + field(e.taskId) : '')) : ['- none']), '',
    '## Audit (local references)', ...(f.audit.length ? f.audit.map((a) => '- ' + a) : ['- none']), ...(f.auditEarlier ? ['- ' + f.auditEarlier + ' earlier in the app'] : []), '',
  ];
  if (o.commentary) { // review M7: a fence longer than any backtick run inside, after clean; bounded
    const full = clean(o.commentary.replace(/\r/g, ''));
    const chars = Array.from(full), max = CEILINGS.commentaryChars.max;
    // code review L-2: checked before the cut; XAIBO-PROD-666: a cut is marked inside the fence
    const t = PATTERNS.some(([, re]) => re.test(full)) ? '[withheld]' : chars.slice(0, max).join('') + (chars.length > max ? '\n[commentary cut at ' + max + ' characters]' : '');
    const run = Math.max(2, ...(t.match(/\x60+/g) ?? []).map((m) => m.length));
    const fence = '\x60'.repeat(run + 1);
    lines.push('## Owner note (not a fact)', fence, t, fence, '');
  }
  lines.push('Checkpoint as of ' + new Date(f.asOf).toISOString() + (f.keptUntil ? '; private evidence kept until at least ' + new Date(f.keptUntil).toISOString().slice(0, 10) : '') + '.');
  let out = '';
  for (const l of lines) { if (Buffer.byteLength(out + l + '\n') > MAX_REPORT - 64) { out += '- more in the app\n'; break; } out += l + '\n'; } // review L3
  return out;
}

type Code = 'written' | 'edited' | 'removed' | 'path' | 'text' | 'write-failed' | 'unavailable' | 'expired' | 'stale';
/** XAIBO-PROD-661 (design v2, review H1/M3): a stopping or ended run settles even with a row still live (a survivor is the report's
 *  "stop could not be confirmed" line); a paused run only with nothing busy; draft, approved and running runs never. */
const SETTLED = new Set(['stopping', 'stopped', 'completed', 'failed']);
/** XAIBO-PROD-663 (EC-130): fixed finding labels, always marked heuristic; never stored text. */
const FINDING_LABEL: Record<string, string> = { R1: 'R1 possibly inactive', R2: 'R2 repeated tool', R3: 'R3 repeated error', R4: 'R4 possible loop', R5: 'R5 long-running tool' };
/** Code review M2: a run paused for unknown ownership keeps its open rows until the owner acts; it settles like a stopped one. */
const settles = (e: { state: string; pauseReason: string | null; busy: boolean }) => SETTLED.has(e.state) || (e.state === 'paused' && (!e.busy || e.pauseReason === 'unknown-ownership'));
/** Code review M-1: worktree, root and decisions come only from the run's approved inputs snapshot. */
function inputsOf(store: MissionStore, runId: string): { worktree: string; root: string; slug: string | null; decisions: { id: string; kind: string; text?: string }[] } | null {
  const run = store.run(runId);
  if (!run || run === 'unavailable' || !run.inputsDigest) return null;
  const raw = store.getSnapshot(run.inputsDigest);
  if (raw === 'unavailable') return null;
  try {
    const s = JSON.parse(new TextDecoder().decode(raw)) as { worktree?: unknown; root?: unknown; slug?: unknown; decisions?: unknown };
    if (typeof s.worktree !== 'string' || typeof s.root !== 'string') return null;
    return { worktree: s.worktree, root: s.root, slug: typeof s.slug === 'string' ? s.slug : null, decisions: Array.isArray(s.decisions) ? s.decisions as { id: string; kind: string; text?: string }[] : [] };
  } catch { return null; }
}

/** XAIBO-PROD-661 (V1M-T17a1, design v2 review M1/M2/M4): which runs to settle. A journal watermark feeds a pending map (oldest
 *  first); each run is decided once per new row: gone, expired, without inputs or of a newer schema -> dropped; paused with live work ->
 *  kept without using a slot; draft/approved/running -> dropped until a later row; otherwise settled and dropped whatever the outcome
 *  (never retried in a loop). Only stale runs are considered (a fact newer than the last checkpoint, or a last write that failed or
 *  only recorded intent), so a new scan at boot retries a failed write once and never rewrites a settled run (code review H1,
 *  security review L4). A path/text failure that will recur is retried once per boot until expiry (re-review LOW 2, accepted). */
export function createReportScan(o: { store: Pick<MissionStore, 'halted' | 'reportTouched' | 'reportEligibility'>; reporter: () => { settle(runId: string): Promise<{ code: string }> } }) {
  let w = 0;
  const pending = new Map<string, true>();
  return {
    async settleDue(): Promise<{ runId: string; code: string }[]> {
      if (o.store.halted) return [];
      const t = o.store.reportTouched(w);
      w = t.seq;
      for (const id of t.runs) pending.set(id, true);
      const out: { runId: string; code: string }[] = [];
      for (const id of [...pending.keys()]) {
        if (out.length >= REPORT_PER_TICK || o.store.halted) break;
        let code = 'unavailable';
        try { // code review L6: one bad run never blocks the others; it is dropped until a later row
          const e = o.store.reportEligibility(id);
          if (!e || e.expired || !e.inputs || !e.schemaOk || !e.stale) { pending.delete(id); continue; } // security L4: no rewrite of a settled run
          if (e.state === 'paused' && !settles(e)) continue; // kept without a slot (review M2)
          if (!settles(e)) { pending.delete(id); continue; }
          pending.delete(id);
          code = (await o.reporter().settle(id)).code;
        } catch { pending.delete(id); }
        out.push({ runId: id, code });
      }
      return out;
    },
  };
}

/** Review L11: one scan at a time (a tick while one runs is skipped); a failure is reported, never thrown. */
export function createReportTicker(o: { settleDue: () => Promise<unknown>; onError: (e: unknown) => void }) {
  let busy = false;
  return {
    async tick(): Promise<void> {
      if (busy) return;
      busy = true;
      try { await o.settleDue(); } catch (e) { o.onError(e); } finally { busy = false; }
    },
  };
}

export function createReporter(o: { store: MissionStore; dataDir: string; denied: string[] | null; now: () => number }) {
  const privateDirOf = (runId: string) => { // review L5
    if (!ID.test(runId) || runId.includes('/') || runId.startsWith('.')) return null;
    const dir = path.join(o.dataDir, 'missions', 'reports');
    privateDir(path.join(o.dataDir, 'missions'));
    privateDir(dir);
    privateDir(path.join(dir, runId));
    return path.join(dir, runId);
  };
  /** Review H1 / code review L-6: ours = the latest written or intended digest, or the placeholder before the first write. */
  const accepted = (runId: string, artifact: 'report.md' | 'decisions.md' = 'report.md', baseline = sha(PLACEHOLDER)) => {
    const w = o.store.artifactWrites(runId, artifact);
    const lastWritten = w.map((x) => x.outcome).lastIndexOf('written');
    // the latest written digest (or the approval baseline before any write) plus every intent recorded after it (a write that may have landed)
    return new Set([lastWritten < 0 ? baseline : w[lastWritten]!.digest, ...w.slice(lastWritten + 1).filter((x) => x.outcome === 'intent').map((x) => x.digest)]);
  };
  // XAIBO-PROD-681 (Gate M GM-2 c1): a mission created in the app has no report.md until the first checkpoint creates it; once one of
  // our writes landed (or the owner edited or removed it) a missing file is the owner's removal and stays final
  const writeRepo = (runId: string, inputs: { worktree: string; root: string }, data: string, digest: string): Code =>
    rewriteAt({ worktree: inputs.worktree, root: inputs.root, denied: o.denied, name: 'report.md', data, accept: accepted(runId),
      create: !o.store.artifactWrites(runId, 'report.md').some((x) => x.outcome === 'written' || x.outcome === 'edited' || x.outcome === 'removed'),
      beforeWrite: () => o.store.recordArtifactWrite({ commandId: 'report-intent:' + runId + ':' + digest.slice(0, 16) + ':' + o.now(), runId, artifact: 'report.md', digest, outcome: 'intent' }).ok });
  const finish = (runId: string, digest: string, c: Code, priv: string | null) => {
    const outcome = c === 'written' ? 'written' : c === 'edited' ? 'edited' : c === 'removed' ? 'removed' : 'failed';
    if (c !== 'unavailable') o.store.recordArtifactWrite({ commandId: 'report-' + outcome + ':' + runId + ':' + digest.slice(0, 16) + ':' + o.now(), runId, artifact: 'report.md', digest, outcome });
    o.store.recordCheckpoint({ commandId: 'ckpt:' + runId + ':' + digest.slice(0, 16) + ':' + outcome + ':' + o.now(), runId, digest, outcome: c === 'written' ? 'written' : 'failed' });
    return { ok: c === 'written', code: c, digest, private: priv };
  };
  const failures = new Map<string, { digest: string; code: Code }>(); // review M5: also held in memory for the UI
  const note = <R extends { ok: boolean; code: Code; digest: string | null }>(runId: string, r: R): R => { if (r.ok) failures.delete(runId); else if (r.digest) failures.set(runId, { digest: r.digest, code: r.code }); return r; };
  return {
    async checkpoint(c: { runId: string; slug: string; commentary?: string }) {
      let dir: string | null = null;
      try { dir = privateDirOf(c.runId); } catch { dir = null; }
      const inputs = inputsOf(o.store, c.runId);
      const facts = inputs ? reportFacts(o.store, c.runId, { decisions: inputs.decisions }) : { unavailable: true as const };
      if ('unavailable' in facts) {
        // code review M-4: a separate stub, never over the last good private copy
        const text = '# Report unavailable\n\nThe mission store could not be read; nothing here is a fact.\n';
        try { if (dir) atomicWrite(path.join(dir, 'report.unavailable.md'), text, 0o600); } catch { /* the in-memory failure still shows */ }
        return note(c.runId, { ok: false, code: 'unavailable' as Code, digest: sha(text), private: dir ? path.join(dir, 'report.md') : null });
      }
      const data = renderReport(facts, { slug: c.slug, ...(c.commentary ? { commentary: c.commentary } : {}), now: o.now() });
      const digest = sha(data);
      if (!dir) return note(c.runId, finish(c.runId, digest, 'write-failed', null));
      const priv = path.join(dir, 'report.md');
      sweepTemps(dir, 'report.md'); // XAIBO-PROD-661 (review L10)
      try { atomicWrite(priv, data, 0o600); fsyncDir(dir); } catch { return note(c.runId, finish(c.runId, digest, 'write-failed', null)); } // code review M-3
      return note(c.runId, finish(c.runId, digest, writeRepo(c.runId, inputs!, data, digest), priv));
    },
    /** Review M4: only the latest checkpoint, only the private copy that still hashes to its digest, never after expiry. */
    async retry(c: { runId: string }) {
      if (o.store.expiredAt(c.runId) !== null) return { ok: false, code: 'expired' as Code, digest: null, private: null };
      const w = o.store.artifactWrites(c.runId, 'report.md').at(-1);
      let dir: string | null = null;
      try { dir = privateDirOf(c.runId); } catch { dir = null; }
      const priv = dir ? path.join(dir, 'report.md') : null;
      const inputs = inputsOf(o.store, c.runId);
      if (!w || !priv || !inputs || !existsSync(priv)) return { ok: false, code: 'stale' as Code, digest: null, private: priv };
      const data = readFileSync(priv, 'utf8');
      if (sha(data) !== w.digest) return { ok: false, code: 'stale' as Code, digest: w.digest, private: priv };
      return note(c.runId, finish(c.runId, w.digest, writeRepo(c.runId, inputs, data, w.digest), priv));
    },
    failure: (runId: string) => failures.get(runId) ?? null,
    /** XAIBO-PROD-661 (V1M-T17a1, design v2): the automatic checkpoint. Synchronous from the eligibility read to the last row (review
     *  L7: checkpoint never awaits inside); never after expiry (H2); nothing written when the facts render the latest checkpoint's bytes. */
    async settle(runId: string): Promise<{ code: Code | 'busy' | 'unchanged' }> {
      const e = o.store.reportEligibility(runId);
      if (!e) return { code: 'unavailable' };
      if (e.expired) return { code: 'expired' };
      if (!settles(e)) return { code: 'busy' };
      const inputs = inputsOf(o.store, runId);
      const slug = inputs ? inputs.slug ?? path.basename(inputs.root) : runId;
      if (inputs) {
        const facts = reportFacts(o.store, runId, { decisions: inputs.decisions });
        // code review H1: unchanged only when the last write landed or the owner's edit/removal is final; a failed write is retried
        const final = e.lastWrite === 'written' || e.lastWrite === 'edited' || e.lastWrite === 'removed';
        if (final && !('unavailable' in facts) && sha(renderReport(facts, { slug, now: o.now() })) === o.store.latestCheckpoint(runId)) return { code: 'unchanged' };
      }
      return { code: (await this.checkpoint({ runId, slug })).code };
    },

    /** V1M-T15a (D-M-10 carry, review L10): decisions.md from the owner's approved text, the defaults taken and the parked question
     *  categories (question text is never stored); ownership starts at what approval wrote (renderDecisions of the approved decisions)
     *  and is never widened; a private 0600 copy first; an owner edit or removal is never overwritten or recreated. */
    async checkpointDecisions(c: { runId: string; slug: string }) {
      const inputs = inputsOf(o.store, c.runId);
      if (!inputs) return { ok: false, code: 'unavailable' as Code, digest: null, private: null };
      if (o.store.expiredAt(c.runId) !== null) return { ok: false, code: 'expired' as Code, digest: null, private: null };
      const facts = reportFacts(o.store, c.runId, { decisions: inputs.decisions });
      if ('unavailable' in facts) return { ok: false, code: 'unavailable' as Code, digest: null, private: null };
      const slug = inputs.slug ?? c.slug;
      const approved = inputs.decisions as Parameters<typeof renderDecisions>[1];
      const questions = facts.escalations.filter((e) => e.kind === 'question');
      const data = renderDecisions(slug, approved) + '\n## During the run\n\n### Defaults taken\n\n'
        + (facts.defaults.length ? facts.defaults.map((d) => '- ' + field(d.questionId) + ': ' + (d.approved ? field(d.text) : 'not in approved inputs')).join('\n') : '- none') + '\n\n### Questions parked\n\n'
        + (questions.length ? questions.map((q) => '- ' + enumOf(q.category) + (q.taskId ? ' on ' + field(q.taskId) : '')).join('\n') : '- none') + '\n';
      const digest = sha(data);
      let dir: string | null = null;
      try { dir = privateDirOf(c.runId); } catch { dir = null; }
      const record = (outcome: 'intent' | 'written' | 'failed' | 'edited' | 'removed') => o.store.recordArtifactWrite({ commandId: 'decisions-' + outcome + ':' + c.runId + ':' + digest.slice(0, 16) + ':' + o.now(), runId: c.runId, artifact: 'decisions.md', digest, outcome });
      if (!dir) { record('failed'); return { ok: false, code: 'write-failed' as Code, digest, private: null }; }
      const priv = path.join(dir, 'decisions.md');
      sweepTemps(dir, 'decisions.md'); // XAIBO-PROD-661 (security review L1)
      try { atomicWrite(priv, data, 0o600); fsyncDir(dir); } catch { record('failed'); return { ok: false, code: 'write-failed' as Code, digest, private: null }; }
      const code: Code = rewriteAt({ worktree: inputs.worktree, root: inputs.root, denied: o.denied, name: 'decisions.md', data, accept: accepted(c.runId, 'decisions.md', sha(renderDecisions(slug, approved))),
        beforeWrite: () => record('intent').ok });
      record(code === 'written' ? 'written' : code === 'edited' ? 'edited' : code === 'removed' ? 'removed' : 'failed');
      return { ok: code === 'written', code, digest, private: priv };
    },
  };
}

/** XAIBO-PROD-676 (V1M-T17f4b, code review 1): the branches of the run's superseded integrations that a step wrote, in begin order; never
 *  one that held commits Xaibo did not write (ref-foreign) or whose only step failed before the branch was written. Shared with the
 *  mission view (V1M-T17f6). */
export function leftoverBranches(store: Pick<MissionStore, 'integrationsOf' | 'integrationSteps'>, runId: string): string[] {
  return store.integrationsOf(runId).slice(0, -1).filter((i) => {
    const n = store.integrationSteps(i.id).length;
    return n > 0 && i.reason !== 'ref-foreign' && !(n === 1 && (i.reason === 'ref-checked-out' || i.reason === 'ref-update'));
  }).map((i) => i.ref);
}

/** Q41 / review M6: runs that ended more than 45 days ago expire (evidence bodies purged in the store, private copies removed).
 *  Clock guards: a clock behind the run's last journal time never expires anything, and each run's retention age grows at most a day
 *  per pass (V1M-T17f3), so a clock set ahead cannot purge early. */
export function retainMissions(o: { store: MissionStore; dataDir: string; now: number }): { expired: string[]; failed: boolean } {
  // XAIBO-PROD-674 (V1M-T17f3): age the ended runs first (at most a day per pass); a pass whose ageing failed expires nothing (review M3)
  // and says so, so the caller logs it (code review 2)
  if (!o.store.ageEndedRuns(o.now).ok) return { expired: [], failed: true };
  const out: string[] = [];
  for (const runId of o.store.runIds(['completed', 'failed', 'stopped'])) {
    if (o.store.expiredAt(runId) !== null) { try { if (ID.test(runId) && !runId.includes('/')) rmSync(path.join(o.dataDir, 'missions', 'reports', runId), { recursive: true, force: true }); } catch { /* next pass */ } continue; }
    const ended = o.store.runEndedAt(runId), last = o.store.lastJournalAt(runId);
    if (ended === null || last === null || o.now < last || o.now - ended < RETENTION_MS) continue;
    const r = o.store.expireRun({ commandId: 'expire:' + runId, runId });
    if (!r.ok) continue;
    try { if (ID.test(runId) && !runId.includes('/')) rmSync(path.join(o.dataDir, 'missions', 'reports', runId), { recursive: true, force: true }); } catch { /* retried below */ } // code review L-7
    out.push(runId);
  }
  return { expired: out, failed: false };
}
