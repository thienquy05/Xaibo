// XAIBO-PROD-698 (V1A-T04; PRD §5.5, FR-23, design §6.15.2, setup record A21): who controls a session from this Xaibo. Main
// binds a live channel (an embedded PTY after reliable session binding, a Codex app-server or ACP channel) to one session
// (agent, profile, native session id) under an opaque generation it issued; observation, launch origin and payload ids never
// bind. One live controller per session and one session per generation; a generation is spent once released or lost, so a
// stale release (pid or handle reuse) never touches a newer binding. A lost channel revokes control until a new generation
// binds; losing control never ends the session (EC-01). Held in memory: a service restart revokes everything until main
// rebinds (shared security boundaries: service loss revokes session actions).
import type { OwnershipEvidence } from './ownership.ts';

export type Channel = 'pty' | 'app-server' | 'acp';
export interface SessionKey { agent: string; profile: string; sessionId: string }
const CHANNELS = new Set<string>(['pty', 'app-server', 'acp']);
const MAX = 256; // id field bound
export const ok = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.length <= MAX;
// ponytail: spent generations are remembered up to SPENT (oldest forgotten first) and lost entries stay one per session; a
// forgotten spent generation could bind again only if main reused a random id. Persist or widen if ids ever stop being random.
const SPENT = 4096;

/** onEnd (T04 review M1): a release or loss of a bound generation, told once; the service turns it into the engine's
 *  channel.lost, so control and status never disagree about an open channel. */
export function createControl(o: { onEnd?: (gen: string, key: SessionKey) => void } = {}) {
  const bySession = new Map<string, { gen: string; live: boolean }>();
  const byGen = new Map<string, { sk: string; key: SessionKey; channel: Channel }>();
  const spent = new Set<string>();
  const k = (s: SessionKey) => `${s.agent}\0${s.profile}\0${s.sessionId}`;
  const end = (gen: string, keep: boolean) => {
    const b = byGen.get(gen);
    spent.add(gen);
    if (spent.size > SPENT) spent.delete(spent.values().next().value!);
    if (b === undefined) return;
    byGen.delete(gen);
    if (bySession.get(b.sk)?.gen === gen) { if (keep) bySession.set(b.sk, { gen, live: false }); else bySession.delete(b.sk); }
    o.onEnd?.(gen, b.key);
  };
  return {
    /** The live binding of a generation (its session and channel), or null once released, lost or never bound. */
    holder(gen: string): { key: SessionKey; channel: Channel; live: true } | null {
      const b = byGen.get(gen);
      return b ? { key: { ...b.key }, channel: b.channel, live: true } : null;
    },
    /** false: malformed, the generation is spent or bound elsewhere, or another live generation controls the session. */
    bind(b: SessionKey & { channel: Channel; gen: string }): boolean {
      if (Object.keys(b).length !== 5 || !ok(b.agent) || !ok(b.profile) || !ok(b.sessionId) || !ok(b.gen) || !CHANNELS.has(b.channel)) return false;
      if (spent.has(b.gen) || byGen.has(b.gen)) return false;
      const sk = k(b);
      if (bySession.get(sk)?.live) return false;
      bySession.set(sk, { gen: b.gen, live: true });
      byGen.set(b.gen, { sk, key: { agent: b.agent, profile: b.profile, sessionId: b.sessionId }, channel: b.channel });
      return true;
    },
    /** The channel ended normally (child exit, End): no control evidence remains. */
    release: (gen: string) => end(gen, false),
    /** The channel was lost (disconnect, service-side loss): control is shown as not live until a new generation binds. */
    lost: (gen: string) => end(gen, true),
    evidence(s: SessionKey): OwnershipEvidence['control'] {
      const c = bySession.get(k(s));
      return c ? { holder: 'this-xaibo', live: c.live, fresh: c.live } : null;
    },
  };
}
export type Control = ReturnType<typeof createControl>;
