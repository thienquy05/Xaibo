// XAIBO V1A-T05 (T04 contract; design .handoff/v1a-t05-design.md "IPC contracts", review M4, L6): the service side of main's Codex
// app-server channel. control live binds the generation to its thread as channel 'app-server' (refused when another live generation
// controls that session, or the generation is spent); control false ends it, released (End: no control evidence left) or lost
// (review L-4; never ends the session, EC-01). owned evidence
// counts only for the generation the registry holds live as this app-server binding; the engine drops a seq regression or a lost
// generation's facts. Parent channel only (main): never a renderer port.
import type { ServiceCommand } from '../../shared/ipc.ts';
import type { Control } from './control.ts';
import type { Ev, StatusEngine } from './engine.ts';

export interface OwnedDeps { control: Pick<Control, 'bind' | 'holder' | 'lost' | 'release'>; engine: Pick<StatusEngine, 'ingest'> | null; now(): number }

/** control live: whether it bound; otherwise true once applied (false: not an owned or control command of this generation's
 *  app-server binding). */
export function applyOwned(c: ServiceCommand, d: OwnedDeps): boolean {
  if (c.type !== 'owned' && c.type !== 'control') return false;
  const key = { agent: c.agent, profile: c.profile, sessionId: c.session };
  if (c.type === 'control' && c.live) return d.control.bind({ ...key, channel: 'app-server', gen: c.gen });
  const h = d.control.holder(c.gen);
  if (!h || h.channel !== 'app-server' || h.key.agent !== c.agent || h.key.profile !== c.profile || h.key.sessionId !== c.session) return false;
  if (c.type === 'control') {
    if (c.lost === false) d.control.release(c.gen); else d.control.lost(c.gen); // absent: lost (fail safe)
    // the owned tier ends with control (a registry without onEnd, as the service's, never tells the engine itself)
    d.engine?.ingest({ source: 'owned', ...key, gen: c.gen, seq: Number.MAX_SAFE_INTEGER, evs: [{ k: 'channel.lost', gen: c.gen }], receivedTs: d.now() });
    return true;
  }
  d.engine?.ingest({ source: 'owned', ...key, gen: c.gen, seq: c.seq, evs: c.evs as Ev[], receivedTs: d.now() });
  return true;
}
