// V1C-T08a (XAIBO-PROD-759, run 398; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 sections 2-3): the service's
// MCP interrupt requests. An admitted request is an immutable record (registration and revision, row id, session key, control
// generation and channel, action) in state pending -> committed -> settled, in memory only (a service restart drops it; the peer
// sees the connection close). Admission answers denied, then busy (capacity, one open per registration, cooldown), then
// not-controlled (invisible, re-keyed, no live holder or a terminal-only channel: one answer), so capacity never reveals visibility.
// Offer and confirm revalidate (grant revision and control, visibility and key, the same live generation and channel, the peer
// still open) without counting against capacity; confirm commits once, synchronously. Before the commit a peer close, a grant write
// for the registration or the generation ending expires the request (main hears mcpControlGone); after it only main's result
// counts (a closed peer drops it) and COMMIT_MS without one answers unavailable. Every accepted main result is terminal.
// Cooldown per registration after a decline or a pending expiry (COOLDOWN, doubling); a grant write clears it, requested resets it.
import { randomUUID } from 'node:crypto';
import type { Grant, Pair } from '../mcp/grants.ts';
import type { LiveKey } from '../shared/hook-protocol.ts';
import { MCP_TITLE_MAX, type McpControlChannel, type McpControlOffer, type McpControlResult, type ServiceEvent } from '../shared/ipc.ts';
import type { Channel, SessionKey } from './status/control.ts';

/** What the MCP peer finally hears (the tool maps each to a fixed text). */
export type ControlOutcome = McpControlResult | 'denied' | 'unavailable';
export const CONTROL_LIMITS = { global: 4 };
export const COOLDOWN = { baseMs: 30_000, maxMs: 600_000 };
export const COMMIT_MS = 10_000;

export interface ControlPeer { done(o: ControlOutcome): void }
export interface ControlStoreDeps {
  /** The registration's current record (re-read; the credential was verified at the hello). */
  grant(id: string): Grant | null;
  /** The row under the record-B predicate whose liveKey is k, with its session key and stored title; else null. */
  resolve(g: Grant, id: number, k: string): { key: SessionKey; title: string | null } | null;
  /** The live control holder of a session (status/control.ts), or null. */
  holder(key: SessionKey): { gen: string; channel: Channel } | null;
  label(client: Pair): string;
  emit(e: ServiceEvent): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
}

interface Req {
  readonly req: string; readonly reg: { id: string; revision: number; client: Pair }; readonly row: number; readonly k: string;
  readonly key: SessionKey; readonly gen: string; readonly channel: McpControlChannel;
  state: 'pending' | 'committed'; offered: boolean; peer: ControlPeer | null; timer?: unknown;
}
const PRE = new Set<McpControlResult>(['not-controlled', 'no-turn', 'expired', 'cancelled', 'busy']);
const POST = new Set<McpControlResult>(['requested', 'expired', 'failed', 'unavailable']);
const same = (a: SessionKey, b: SessionKey) => a.agent === b.agent && a.profile === b.profile && a.sessionId === b.sessionId;
/** c2, GC-1 review 5: a title main's parser would refuse (never truncated). */
const titleTooLong = (t: string | null) => t !== null && t.length > MCP_TITLE_MAX;

export function createControlStore(d: ControlStoreDeps) {
  const reqs = new Map<string, Req>();
  const cool = new Map<string, { n: number; until: number }>();
  const tell = (r: Req, o: ControlOutcome) => { const p = r.peer; r.peer = null; p?.done(o); };
  const settle = (r: Req) => { reqs.delete(r.req); if (r.timer !== undefined) d.clearTimer(r.timer); };
  const decline = (id: string) => {
    const n = (cool.get(id)?.n ?? 0) + 1;
    cool.set(id, { n, until: d.now() + Math.min(COOLDOWN.baseMs * 2 ** (n - 1), COOLDOWN.maxMs) });
  };
  /** A pending request ends without dispatch: the peer hears expired, main hears gone (when the service decided it); counts toward
   *  the cooldown unless a grant write ended it. */
  const expire = (r: Req, fromMain = false, count = true) => {
    if (r.state !== 'pending') return;
    settle(r);
    tell(r, 'expired');
    if (count) decline(r.reg.id);
    if (!fromMain) d.emit({ v: 1, type: 'mcpControlGone', req: r.req });
  };
  /** The row this revalidation checked (null: it failed), read in the same synchronous step. */
  const valid = (r: Req): { title: string | null } | null => {
    if (r.state !== 'pending' || !r.peer) return null;
    const g = d.grant(r.reg.id);
    if (!g || g.revision !== r.reg.revision || !g.control || !g.sessions) return null;
    const row = d.resolve(g, r.row, r.k);
    const h = row ? d.holder(row.key) : null;
    return row && same(row.key, r.key) && h && h.gen === r.gen && h.channel === r.channel ? row : null;
  };
  return {
    get size() { return reqs.size; },
    admit(g: Grant, s: LiveKey, peer: ControlPeer): { status: 'pending'; req: string } | { status: 'done'; outcome: ControlOutcome } {
      if (!g.control || !g.sessions) return { status: 'done', outcome: 'denied' };
      const c = cool.get(g.id);
      if (reqs.size >= CONTROL_LIMITS.global || [...reqs.values()].some((r) => r.reg.id === g.id) || (c && d.now() < c.until)) return { status: 'done', outcome: 'busy' };
      const row = d.resolve(g, s.id, s.k);
      const h = row ? d.holder(row.key) : null;
      if (!row || !h || h.channel === 'pty') return { status: 'done', outcome: 'not-controlled' };
      // c2: a title main's parser would refuse is never sent (and never truncated): the requester hears unavailable
      if (titleTooLong(row.title)) return { status: 'done', outcome: 'unavailable' };
      const r: Req = { req: randomUUID(), reg: { id: g.id, revision: g.revision, client: { ...g.client } }, row: s.id, k: s.k, key: { ...row.key }, gen: h.gen, channel: h.channel,
        state: 'pending', offered: false, peer };
      try { d.emit({ v: 1, type: 'mcpControl', req: r.req, agent: r.key.agent, profile: r.key.profile, session: r.key.sessionId, gen: r.gen, channel: r.channel, from: { ...r.reg.client }, title: row.title }); } catch {
        return { status: 'done', outcome: 'unavailable' }; // security review M3: never a held slot main never heard of
      }
      reqs.set(r.req, r);
      return { status: 'pending', req: r.req };
    },
    offer(req: string): McpControlOffer | null {
      const r = reqs.get(req);
      if (!r) return null;
      const row = valid(r);
      // GC-1 review 5: a session renamed past the IPC bound after admission would make main refuse the offer: expire it here
      if (!row || titleTooLong(row.title)) { expire(r); return null; }
      const title = row.title;
      r.offered = true;
      return { req, title, agent: r.key.agent, profile: r.key.profile, session: r.key.sessionId, gen: r.gen, channel: r.channel,
        registration: { id: r.reg.id, agent: r.reg.client.agent, profile: r.reg.client.profile, label: d.label(r.reg.client) } };
    },
    /** The commit point: revalidated and committed in one synchronous step; true = go. */
    confirm(req: string, gen: string, target: string): boolean {
      const r = reqs.get(req);
      if (!r || r.state !== 'pending') return false;
      if (!r.offered || gen !== r.gen || typeof target !== 'string' || target.length === 0 || target.length > 256 || !valid(r)) { expire(r); return false; }
      r.state = 'committed';
      r.timer = d.setTimer(() => { if (reqs.get(req) === r) { settle(r); tell(r, 'unavailable'); } }, COMMIT_MS);
      return true;
    },
    /** Main's result; ignored unless the request's state accepts it. */
    done(req: string, o: McpControlResult): void {
      const r = reqs.get(req);
      if (!r) return;
      if (r.state === 'pending') {
        if (!PRE.has(o)) return;
        if (o === 'expired') { expire(r, true); return; }
        settle(r);
        if (o === 'cancelled') decline(r.reg.id);
        tell(r, o);
        return;
      }
      if (!POST.has(o)) return;
      settle(r);
      if (o === 'requested') cool.delete(r.reg.id);
      tell(r, o);
    },
    /** The requester's connection closed. */
    closed(req: string): void {
      const r = reqs.get(req);
      if (!r) return;
      if (r.state === 'pending') expire(r); else r.peer = null; // the socket ignores a done for a closed connection
    },
    /** A service grant write for this registration (create, update, revoke). */
    grantChanged(id: string): void {
      for (const r of [...reqs.values()]) if (r.reg.id === id) expire(r, false, false);
      cool.delete(id); // after the expiry, so the write leaves no cooldown (code review 3)
    },
    /** status/control.ts: the generation was released or lost. */
    genEnded(gen: string): void {
      for (const r of [...reqs.values()]) if (r.gen === gen) expire(r);
    },
  };
}
export type ControlStore = ReturnType<typeof createControlStore>;
