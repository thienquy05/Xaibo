// XAIBO-PROD-644 (V1M-T13; design .handoff/v1m-t13-design.md v2 and its review): conflict disposition helpers. Conflict markers are
// whole marker lines (a Markdown "=======" underline is a fail-closed false positive; non-UTF-8 content fails closed too); a resolution
// is small only when every contributing task is small, every edit lies inside a claim of EACH task (exact NFC paths, folder ancestry)
// and the full resolution diff is small by tierFor; an unresolved local package is only the CHECKED, marker-free bytes of the task's own
// branch; a default is accepted only for a question the owner approved in the inputs.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { MissionStore } from './journal.ts';
import { tierFor, type ChangeFile, type Policy } from './policy.ts';
import { preparePr } from './pr.ts';
import { freeze, type OidFormat } from './snapshot.ts';

const MARKER = /^(<{7}( .*)?|={7}|>{7}( .*)?|\|{7}( .*)?)\r?$/;
export function hasMarkers(b: Buffer): boolean {
  let t: string;
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return true; }
  return t.split('\n').some((l) => MARKER.test(l));
}

const STRICT = /^XAIBO-QUESTION(?: ([a-z-]{1,32}))?: (.{1,1024})$/;
/** V1M-T15a (design E, review H2): questions in the author's single result text. A strict line keeps its label; any other line that
 *  mentions XAIBO-QUESTION (indented, bulleted, quoted, another label shape, too long) is one unlabelled question; beyond four, one
 *  overflow entry. Only categories and lengths leave here; every entry parks the task. ponytail: a line protocol in the result text;
 *  T17 checks the agent follows it. */
export function parseQuestions(result: unknown): { category: string; length: number }[] {
  const text = result && typeof result === 'object' ? (result as { result?: unknown }).result : undefined;
  if (typeof text !== 'string') return [];
  const out: { category: string; length: number }[] = [];
  let extra = 0;
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!/XAIBO-QUESTION/i.test(line)) continue;
    const m = STRICT.exec(line);
    const q = m ? { category: m[1] ?? 'unlabelled', length: m[2]!.length } : { category: 'unlabelled', length: Math.min(line.length, 1024) };
    if (out.length < 4) out.push(q); else extra++;
  }
  if (extra) out.push({ category: 'overflow', length: Math.min(extra, 1024) });
  return out;
}

const inside = (p: string, claim: string) => p === claim || (claim.endsWith('/') && p.startsWith(claim));
export function resolutionTier(o: { files: ChangeFile[]; contributing: { id: string; tier: 'small' | 'large'; claims: string[] }[]; policy: Policy; missionRoot: string; securityCheck: 'pass' | 'fail' | 'not-required' }): { tier: 'small' | 'large'; reasons: string[] } {
  const reasons: string[] = [];
  if (!o.contributing.length || o.contributing.some((c) => c.tier !== 'small')) reasons.push('contributing-large');
  for (const f of o.files) {
    const p = f.path.normalize('NFC');
    if (p !== f.path || !o.contributing.every((c) => c.claims.some((k) => inside(p, k)))) { reasons.push('outside-intersection'); break; }
  }
  const t = tierFor({ files: o.files, declared: reasons.includes('contributing-large') ? 'large' : 'small', securityCheck: o.securityCheck }, o.policy, o.missionRoot);
  if (t.tier === 'large') reasons.push(...t.reasons);
  return { tier: reasons.length ? 'large' : 'small', reasons: [...new Set(reasons)] };
}

export async function unresolvedPackage(o: { store: MissionStore; runId: string; taskId: string; allowedUids: number[]; oidFormat: OidFormat; authorize: () => { ok: boolean }; slug: string; reason: string; snapshotRoot?: string }):
  Promise<{ ok: true; value: { title: string; body: string } } | { ok: false; code: string }> {
  if (!o.authorize().ok) return { ok: false, code: 'authority' };
  // code review M3: only a task parked for a recorded conflict gets an unresolved package
  if (o.store.task(o.runId, o.taskId)?.state !== 'parked' || !o.store.escalations(o.runId).some((e) => e.kind === 'conflict' && e.taskId === o.taskId)) return { ok: false, code: 'not-conflicted' };
  const ev = o.store.taskCheck(o.runId, o.taskId);
  const src = o.store.integrationSource(o.runId, o.taskId);
  if (!ev || !src || ev.attemptId !== src.attemptId) return { ok: false, code: 'evidence' };
  const into = mkdtempSync(path.join(o.snapshotRoot ?? path.dirname(src.path), '.xaibo-package-')); // code review low: never shared
  try {
    const f = freeze({ worktree: src.path, into, allowedUids: o.allowedUids, oidFormat: o.oidFormat });
    if (!f.ok) return { ok: false, code: f.code };
    // T09 verified this exact snapshot (scope, no deletions); a later edit means these are not the checked bytes
    if (f.snapshot.digest !== ev.snapshotDigest) return { ok: false, code: 'stale-evidence' };
    for (const p of src.writePaths) {
      const e = f.snapshot.entries.find((x) => x.path === p);
      if (e && hasMarkers(readFileSync(path.join(f.snapshot.dir, p)))) return { ok: false, code: 'markers' };
    }
    const blocked = o.store.escalations(o.runId).filter((e) => e.kind === 'blocked-dependency' && (e.detail as { dependsOn?: string } | null)?.dependsOn === o.taskId).map((e) => String((e.detail as { taskId?: string }).taskId));
    const pr = preparePr({ slug: o.slug, tier: 'large', candidateHead: '', targetHead: '', branch: 'task ' + o.taskId, tasks: [{ id: o.taskId, title: 'unresolved: ' + o.reason + ' (checked snapshot ' + ev.snapshotDigest + ')' }],
      checks: [], review: { verdict: 'not reviewed as integrated', sameFamily: true }, notes: 'absent', excluded: blocked });
    const out = { title: Array.from('Unresolved ' + pr.title).slice(0, 120).join(''), body: pr.body };
    const bytes = new TextEncoder().encode(JSON.stringify(out));
    const put = o.store.putSnapshot({ commandId: 'package:' + o.runId + ':' + o.taskId + ':' + createHash('sha256').update(bytes).digest('hex'), kind: 'artifact', content: bytes });
    if (!put.ok) return { ok: false, code: put.code };
    const rec = o.store.recordPackage({ commandId: 'package-record:' + o.runId + ':' + o.taskId + ':' + put.value, runId: o.runId, taskId: o.taskId, snapshotDigest: ev.snapshotDigest, prDigest: put.value });
    if (!rec.ok) return { ok: false, code: rec.code };
    return { ok: true, value: out };
  } finally { rmSync(into, { recursive: true, force: true }); }
}

/** Review H4: only a default the owner approved in the inputs (kind 'default', same question id and choice) is ever taken. */
export function acceptDefault(o: { store: MissionStore; runId: string; taskId: string; questionId: string; choice: string }) {
  // code review M6: the decisions come from the run's approved inputs snapshot, never from the caller
  const run = o.store.run(o.runId);
  const raw = run && run !== 'unavailable' && run.inputsDigest ? o.store.getSnapshot(run.inputsDigest) : 'unavailable';
  let decisions: unknown = [];
  try { decisions = raw === 'unavailable' ? [] : (JSON.parse(new TextDecoder().decode(raw)) as { decisions?: unknown }).decisions; } catch { decisions = []; }
  // the approved Decision shape (artifacts.ts): { id, kind: 'answer' | 'default', qDigest, text } - the text is the owner's
  const approved = Array.isArray(decisions) ? decisions as { id?: unknown; kind?: unknown; text?: unknown }[] : [];
  if (!approved.some((d) => d.id === o.questionId && d.kind === 'default' && d.text === o.choice)) return { ok: false as const, code: 'not-approved' };
  return o.store.recordDefault({ commandId: 'default:' + o.runId + ':' + o.taskId + ':' + o.questionId, runId: o.runId, taskId: o.taskId, questionId: o.questionId, choice: o.choice });
}
