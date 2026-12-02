// XAIBO-PROD-704 (V1A-T11; S-40, FR-55, EC-112, M8; design .handoff v1a-t11 with review fixes H2, M2-M5; D-A-10): terminal program
// status in the service. Main sends only enums, two integers and its clock, keyed by main's binding (parent channel only). Facets are
// kept per session with the highest generation and, within it, a higher seq only; a clear removes the record (code review L-2; the
// parent channel keeps order, so an older message cannot arrive after it). The merge never touches a session with evidence beyond attaching the facet, and derives a
// heuristic lifecycle only for an allowlisted agent/version: the allowlist stays empty until S15 records a combination, so today a
// terminal report never sets a lifecycle. Never confirmed, ended, error, a notification or an ownership input. In memory only.
import type { DatabaseSync } from 'node:sqlite';
import type { LiveStatus, ServiceCommand, TermFacet } from '../../shared/ipc.ts';

type Cmd = Extract<ServiceCommand, { type: 'terminalStatus' }>;
type Key = { agent: string; profile: string; sid: string };
const MAX_KEYS = 64;

/** `agent@version` pairs S15 verified (review H2). Empty: reports are a facet only. */
export const TERMINAL_ALLOWLIST: ReadonlySet<string> = new Set();
export const terminalAllowed = (agent: string, version: string | null) => version !== null && TERMINAL_ALLOWLIST.has(`${agent}@${version}`);

export function createTerminalFacets() {
  const recs = new Map<string, { gen: number; seq: number; facet: TermFacet }>(); // insertion order = least recently updated first
  const k = (agent: string, profile: string, sid: string) => `${agent}\0${profile}\0${sid}`;
  return {
    /** True when the message changed the stored facet; a lower generation or a stale seq is dropped. */
    apply(m: Cmd): boolean {
      const key = k(m.agent, m.profile, m.sid);
      const old = recs.get(key);
      if (old && (m.gen < old.gen || (m.gen === old.gen && m.seq <= old.seq))) return false;
      if (m.state === null) return recs.delete(key);
      recs.delete(key);
      recs.set(key, { gen: m.gen, seq: m.seq, facet: { state: m.state, kind: m.kind, at: m.at } });
      if (recs.size > MAX_KEYS) recs.delete(recs.keys().next().value!);
      return true;
    },
    get: (agent: string, profile: string, sid: string): TermFacet | null => recs.get(k(agent, profile, sid))?.facet ?? null,
    size: () => recs.size,
  };
}

const LIFECYCLE: Record<TermFacet['state'], LiveStatus['lifecycle']> = { working: 'busy', blocked: 'needs-input', idle: 'idle', done: 'idle', error: 'unknown', unknown: 'unknown' };

/** The engine status with the facet attached; a derived heuristic status only without evidence and for an allowlisted agent. */
export function withTerminal(status: LiveStatus | null, facet: TermFacet | null, o: { evidence: boolean; allowed: boolean }): LiveStatus | null {
  if (!facet) return status;
  if (status || o.evidence || !o.allowed) return status && { ...status, terminal: facet };
  const lifecycle = facet.state === 'blocked' && facet.kind === 'permission' ? 'waiting-for-permission' : LIFECYCLE[facet.state];
  const wait = lifecycle === 'waiting-for-permission' || lifecycle === 'needs-input';
  return { lifecycle, confidence: 'heuristic', health: 'connected', reason: null, outcome: null, findings: [], since: wait ? facet.at : null, terminal: facet };
}

/** Review M4: any stored row for the session but OTel (by exclusion, any revision), any status_evidence or hook_delivery row; a store
 *  error counts as evidence (facet only). Run only for a session with a facet (at most 64). */
export function terminalEvidence(db: DatabaseSync, s: Key): boolean {
  try {
    const one = (sql: string) => db.prepare(sql).get(s.agent, s.profile, s.sid) !== undefined;
    return one(`SELECT 1 FROM events e JOIN sessions x ON x.id = e.session_id
        WHERE x.agent = ? AND x.profile_id = ? AND x.native_session_id = ? AND e.source <> 'otel' LIMIT 1`)
      || one('SELECT 1 FROM status_evidence WHERE agent = ? AND profile_id = ? AND native_session_id = ? LIMIT 1')
      || one('SELECT 1 FROM hook_delivery WHERE agent = ? AND profile_key = ? AND native_session_id = ? LIMIT 1');
  } catch { return true; }
}
