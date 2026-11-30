// XAIBO-PROD-640 (V1M-T08; plan v1-M, design .handoff/v1m-t08-design.md and its security review): service-side pieces of a fresh
// review. The diff the reviewer sees is built in-process from the checked snapshot against the base tree (never git diff, drivers or
// textconv): whole-file before/after blocks per changed path. ponytail: whole files, not hunks; add a line diff if reviews need it.
// Binary content or anything over the bound is missing context, never truncated. Snapshots holding secret-named files are refused;
// families come from the capability table (same family is labelled and never satisfies Q39).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CAPABILITIES } from './policy.ts';
import { changes, gitBlobId, type OidFormat, type Snapshot } from './snapshot.ts';
import { CEILINGS } from './ceilings.ts';

export const MAX_DIFF = CEILINGS.reviewDiffBytes.max;
const ALIASES: Record<string, keyof typeof CAPABILITIES> = { claude: 'claude-code', 'claude-code': 'claude-code', codex: 'codex', agy: 'agy' };
/** Review M4: the family of an agent id (or an S18 evidence alias); null for unknown ids, which count as the same family. */
export function familyOf(agent: string): string | null {
  const id = Object.hasOwn(ALIASES, agent) ? ALIASES[agent]! : null;
  return id ? CAPABILITIES[id].family : null;
}

// code review M-7: case-insensitive (the disk folds case); mirrors the claude.ts SECRETS deny list (service code cannot import main code)
const SECRET_NAME = /(^|\/)(\.env(\.[^/]*)?|[^/]*\.(pem|key|p12|pfx)|id_(rsa|ed25519|ecdsa)[^/]*|\.npmrc|\.netrc|\.pypirc|\.git-credentials)$|(^|\/)\.aws\//i;
/** Review M5: a recursive Grep could quote these, so a snapshot holding any of them is never reviewed. */
export const secretsPresent = (entries: { path: string }[]) => entries.some((e) => SECRET_NAME.test(e.path));

const text = (b: Buffer): string | null => {
  if (b.includes(0)) return null;
  const s = b.toString('utf8');
  return Buffer.from(s, 'utf8').equals(b) ? s : null;
};

/** Review H1: the change as the checks saw it. */
export function buildDiff(o: { snapshot: Snapshot; baseTree: { mode: string; oid: string; path: string }[]; readBase: (oid: string) => Buffer | null; oidFormat: OidFormat; marker?: string }):
  { ok: true; diff: string; diffSha: string; changed: string[] } | { ok: false; code: 'empty' | 'missing-context' | 'invalid' | 'changed' } {
  const ch = changes(o.snapshot, o.baseTree);
  if ('problem' in ch || ch.deleted.length) return { ok: false, code: 'invalid' };
  if (!ch.changed.length) return { ok: false, code: 'empty' };
  const base = new Map(o.baseTree.map((e) => [e.path, e]));
  // V1M-T10 (carried T08 L10): a per-diff marker and both byte lengths in every block header, so file content cannot fake a boundary
  const mk = o.marker ?? randomBytes(12).toString('hex');
  if (!/^[A-Za-z0-9]{16,64}$/.test(mk)) return { ok: false, code: 'invalid' };
  let out = '';
  for (const p of ch.changed) {
    const was = base.get(p);
    const entry = o.snapshot.entries.find((e) => e.path === p)!;
    if (entry.size > MAX_DIFF) return { ok: false, code: 'missing-context' }; // code review M-6: bounded before reading
    const before = was ? o.readBase(was.oid) : Buffer.alloc(0);
    if (was && before && gitBlobId(before, o.oidFormat) !== was.oid) return { ok: false, code: 'changed' }; // re-review: base bytes are the base
    let after: Buffer;
    try { after = readFileSync(path.join(o.snapshot.dir, p)); } catch { return { ok: false, code: 'missing-context' }; }
    if (gitBlobId(after, o.oidFormat) !== entry.oid) return { ok: false, code: 'changed' }; // the bytes the checks saw, or nothing
    const b = before ? text(before) : null, a = text(after);
    if (b === null || a === null) return { ok: false, code: 'missing-context' };
    if (b.includes(mk) || a.includes(mk) || p.includes(mk)) return { ok: false, code: 'invalid' };
    out += '=== ' + mk + ' ' + p + (was ? ' (modified)' : ' (added)') + ' before=' + Buffer.byteLength(b) + ' after=' + Buffer.byteLength(a) + '\n--- ' + mk + ' before\n' + b + (b.endsWith('\n') || !b ? '' : '\n')
      + '+++ ' + mk + ' after\n' + a + (a.endsWith('\n') || !a ? '' : '\n');
    if (Buffer.byteLength(out) > MAX_DIFF) return { ok: false, code: 'missing-context' };
  }
  return { ok: true, diff: out, diffSha: createHash('sha256').update(out).digest('hex'), changed: ch.changed };
}
