// XAIBO-PROD-724 (V1B-T08a; S-33, FR-47, PRD §5.11 "Categories, v1-B", EC-98; design §6.3.1, §6.16.2; plan v1-B setup
// record "B11 / T08 categories"; .handoff design "Review r1"): the estimated category composition of one session's current
// context generation. Each evidenced text is UTF-8 bytes / 4 (~est, a heuristic, never billable tokens); identical text
// counts once (first row in design order); deferred definitions never enter used context; estimates above the reported
// used total are a mismatch with no remainder and no rescaling; Messages/residual only when every non-message used row is
// complete, else Unattributed used; buffer and free space stay unavailable (no version-tested formula). Evidence is only
// what S13 recorded as present: Codex 0.160.0 session_meta base_instructions (System prompt), while the model is the
// generation-0 one. Every partial or absent S13 source (all Claude rows, Codex world_state, tool definitions) gives no size
// and no count until an S13 evidence delta records its shape. Read-only; answerCategories runs it in a worker (this module).
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { CATEGORY_IDS, isObj, type CategoryId, type CategoryReason, type CategoryRemainder, type CategoryRow, type CategoryState, type PortMessage, type PortRequest } from '../../shared/ipc.ts';
import { notPurging } from '../history/suppression.ts';
import { runWorker } from '../worker.ts';

export type Evidence = { texts: string[] } | { gap: CategoryReason };
type EvidenceId = Exclude<CategoryId, 'messages' | 'compactionBuffer' | 'freeSpace'>;
export type EvidenceSet = Partial<Record<EvidenceId, Evidence>>;
export interface Composition { state: CategoryState; rows: CategoryRow[]; remainder: CategoryRemainder | null }
type TotalGap = 'incompatible-total' | 'unknown-generation';

const USED = ['systemPrompt', 'memoryFiles', 'skills', 'mcpInstructions', 'systemTools', 'mcpTools', 'customAgents'] as const;
const DEFERRED = ['deferredMcpTools', 'deferredSystemTools'] as const;
const GAP: Record<EvidenceId | 'compactionBuffer' | 'freeSpace', CategoryReason> = {
  systemPrompt: 'system-incomplete', memoryFiles: 'memory-incomplete', skills: 'skills-incomplete', mcpInstructions: 'instructions-not-observed',
  systemTools: 'system-defs-incomplete', mcpTools: 'tool-defs-not-observed', customAgents: 'agents-incomplete',
  deferredMcpTools: 'deferred-incomplete', deferredSystemTools: 'deferred-incomplete', compactionBuffer: 'buffer-not-observed', freeSpace: 'buffer-unavailable',
};
// ponytail: exact versions with recorded evidence (S9/S13 ran Codex 0.160.0); widen per version with an evidence delta.
const TESTED_CODEX = new Set(['0.160.0']);
const est = (s: string) => Math.ceil(Buffer.byteLength(s, 'utf8') / 4);

/** The 12 rows, state and remainder for a used total (null = no compatible total) and the evidence per row. */
export function compose(used: number | null, ev: EvidenceSet, totalGap: TotalGap = 'incompatible-total'): Composition {
  const seen = new Set<string>(); // used rows first, so a deferred copy of a loaded text is never counted again
  const tokens = new Map<EvidenceId, number | null>();
  for (const id of [...USED, ...DEFERRED]) {
    const e = ev[id];
    if (!e || 'gap' in e) { tokens.set(id, null); continue; }
    let n = 0;
    for (const t of e.texts) if (!seen.has(t)) { seen.add(t); n += est(t); }
    tokens.set(id, n);
  }
  const known = USED.reduce((s, id) => s + (tokens.get(id) ?? 0), 0);
  const complete = USED.every((id) => tokens.get(id) !== null);
  const state: CategoryState = used === null ? 'no-total' : known > used ? 'mismatch' : 'ok';
  const remainder: CategoryRemainder | null = state === 'ok' ? { kind: complete ? 'residual' : 'unattributed', tokens: used! - known, estimated: known > 0 || complete } : null; // a residual is always ~est (§5.11)
  const rows = CATEGORY_IDS.map((id): CategoryRow => {
    if (id === 'messages') {
      if (remainder) return { id, tokens: remainder.kind === 'residual' ? remainder.tokens : null, reason: null }; // row 1 = the remainder
      return { id, tokens: null, reason: state === 'mismatch' ? 'incompatible-total' : totalGap };
    }
    if (id === 'compactionBuffer' || id === 'freeSpace') return { id, tokens: null, reason: GAP[id] };
    const n = tokens.get(id) ?? null, e = ev[id];
    return { id, tokens: n, reason: n !== null ? null : e && 'gap' in e ? e.gap : GAP[id] };
  });
  return { state, rows, remainder };
}

type Snap = { generation: number; used: number | null; source: string };
export interface CategoryInput { generation: number | null; used: number | null; evidence: EvidenceSet; totalGap: TotalGap }

/** Codex System prompt: exactly one current session_meta of a tested version with non-empty base_instructions.text, and
 *  the session's turns naming exactly one model (a model switch may change the instructions; compaction keeps them). Codex
 *  context snapshots carry no model (adapters/codex/index.ts contextOf), so the per-turn turn_context model is the evidence.
 *  ponytail: turns without a recorded model are ignored; count them as unknown if a version omits turn_context. */
function codexSystem(db: DatabaseSync, sid: number): Evidence {
  const gap: Evidence = { gap: 'system-incomplete' };
  const models = (db.prepare('SELECT count(DISTINCT model_id) AS n FROM turns WHERE session_id = ?').get(sid) as { n: number }).n;
  if (models !== 1) return gap;
  // ponytail: scans the session's events on the (session_id, source_seq) index in the worker; add a kind index if sessions grow huge
  const ids = db.prepare("SELECT id FROM events WHERE session_id = ? AND kind = 'session' AND revision_status = 'current' LIMIT 2").all(sid) as { id: number }[];
  if (ids.length !== 1) return gap; // none, or a later session_meta that may change the version: not attributable
  const raw = (db.prepare('SELECT raw FROM events WHERE id = ?').get(ids[0]!.id) as { raw: string | null }).raw;
  let p: unknown;
  try { p = (JSON.parse(raw ?? '') as { payload?: unknown }).payload; } catch { return gap; }
  if (!isObj(p)) return gap;
  if (typeof p.cli_version !== 'string' || !TESTED_CODEX.has(p.cli_version)) return { gap: 'version-untested' };
  const text = isObj(p.base_instructions) ? p.base_instructions.text : undefined;
  return typeof text === 'string' && text !== '' ? { texts: [text] } : gap;
}

/** The latest context reading of a session and the evidence for its generation. A session being purged counts nowhere
 *  (G5-N1); a compaction reading is no current total and no current composition. */
export function categoryInput(db: DatabaseSync, sid: number): CategoryInput {
  const none: CategoryInput = { generation: null, used: null, evidence: {}, totalGap: 'unknown-generation' };
  const s = db.prepare(`SELECT s.agent FROM sessions s WHERE s.id = ? AND ${notPurging(db)}`).get(sid) as { agent: string } | undefined;
  if (!s) return none;
  const snap = db.prepare(`SELECT generation, used_tokens AS used, source FROM context_snapshots WHERE session_id = ?
    ORDER BY generation DESC, id DESC LIMIT 1`).get(sid) as Snap | undefined;
  if (!snap) return none;
  if (snap.source === 'compaction') return { generation: snap.generation, used: null, evidence: {}, totalGap: 'incompatible-total' };
  return { generation: snap.generation, used: snap.used, evidence: s.agent === 'codex' ? { systemPrompt: codexSystem(db, sid) } : {}, totalGap: 'incompatible-total' };
}

type Reply = PortMessage & { type: 'categories' };
const TIMEOUT_MS = 10_000;
let running = false; // ponytail: as answerCompare, one job at a time; a terminated worker may finish its current statement
/** The port answer: categoryInput + compose in a worker on its own read-only connection (one snapshot); busy, a timeout or
 *  a store error answer failed with no rows (the renderer offers Retry). Text never leaves the worker. */
export async function answerCategories(file: string, req: PortRequest & { type: 'categories' }, log: (code: string) => void = () => {}): Promise<Reply> {
  const failed = (): Reply => ({ v: 1, type: 'categories', id: req.id, session: req.session, generation: null, used: null, state: 'no-total', rows: [], remainder: null, failed: true });
  if (running) { log('categories_busy'); return failed(); }
  running = true;
  try {
    const r = await runWorker<{ ok: true; generation: number | null; used: number | null } & Composition>(new URL(import.meta.url), { xaiboCategories: { file, session: req.session } }, TIMEOUT_MS);
    return { v: 1, type: 'categories', id: req.id, session: req.session, generation: r.generation, used: r.used, state: r.state, rows: r.rows, remainder: r.remainder };
  } catch (e) {
    log(e instanceof Error && /^(timeout|store|error|exit-\d+)$/.test(e.message) ? `categories_${e.message.replace(/-\d+$/, '')}` : 'categories_failed');
    return failed();
  } finally { running = false; }
}

const job = (workerData as { xaiboCategories?: { file: string; session: number } } | null)?.xaiboCategories;
if (!isMainThread && job) {
  try {
    const db = new DatabaseSync(job.file, { readOnly: true, timeout: 5000 });
    try {
      db.exec('BEGIN');
      const i = categoryInput(db, job.session);
      db.exec('COMMIT');
      parentPort!.postMessage({ ok: true, generation: i.generation, used: i.used, ...compose(i.used, i.evidence, i.totalGap) });
    } finally { db.close(); }
  } catch { parentPort!.postMessage({ ok: false }); }
}
