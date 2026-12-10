// V1C-T08c (XAIBO-PROD-761, run 400; plan V1C-T08 record F r4 section 5; design §6.17.4): MCP interrupt requests for the Needs attention
// view: the fixed words of every state, what counts and what can be closed (the subscription is mcp-list.ts).
import type { McpControlEntry, McpControlState } from '../../shared/ipc.ts';

export const MCP_STATE_TEXT: Record<McpControlState, string> = {
  pending: 'Interrupt requested', confirming: 'Confirming', requested: 'Requested', unavailable: 'Interrupt outcome unavailable', stopped: 'Turn stopped',
  ended: 'Turn ended', cancelled: 'Cancelled — nothing interrupted', expired: 'Request expired — nothing interrupted', failed: 'Not sent — nothing interrupted',
};
const SETTLED = new Set<McpControlState>(['stopped', 'ended', 'cancelled', 'expired', 'failed']);
/** Settled, reconciled entries only; pending and unresolved ones stay until main changes them. */
export const dismissible = (s: McpControlState) => SETTLED.has(s);
/** Requests that need the owner (they count toward Needs attention). */
export const openRequests = (list: readonly McpControlEntry[]) => list.filter((e) => e.state === 'pending' || e.state === 'confirming').length;
/** R-c-3: what the polite region says for a new list: each arrival batch and each later state change, never a dismissal; null when
 *  nothing is new. prev: the states last seen by request id; null at mount, when the entries already present are never announced. */
export function mcpAnnouncement(prev: ReadonlyMap<string, McpControlState> | null, list: readonly McpControlEntry[], name: (agent: string) => string): string | null {
  if (prev === null) return null;
  const arrived: McpControlEntry[] = [], changed: McpControlEntry[] = [];
  for (const e of list) {
    const was = prev.get(e.req);
    if (was === undefined) { if (e.state === 'pending') arrived.push(e); else changed.push(e); } else if (was !== e.state) changed.push(e);
  }
  const parts = [
    ...(arrived.length === 1 ? [`Interrupt requested for ${name(arrived[0]!.agent)}`] : arrived.length ? [`${arrived.length} interrupt requests`] : []),
    ...(changed.length === 1 ? [MCP_STATE_TEXT[changed[0]!.state]] : changed.length ? [`${changed.length} interrupt requests changed`] : []),
  ];
  return parts.length ? parts.join('. ') : null;
}
/** "requester → destination", each as agent / profile label; an unknown profile label is left out (never a raw id: the dialog has the exact identities). */
export function requestLine(e: McpControlEntry, agent: (id: string) => string, profile: (agent: string, id: string) => string | null): string {
  const side = (a: string, p: string) => { const l = profile(a, p); return l ? `${agent(a)} / ${l}` : agent(a); };
  return `${side(e.from.agent, e.from.profile)} → ${side(e.agent, e.profile)}`;
}
