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
/** "requester → destination", each as agent / profile label; an unknown profile label is left out (never a raw id: the dialog has the exact identities). */
export function requestLine(e: McpControlEntry, agent: (id: string) => string, profile: (agent: string, id: string) => string | null): string {
  const side = (a: string, p: string) => { const l = profile(a, p); return l ? `${agent(a)} / ${l}` : agent(a); };
  return `${side(e.from.agent, e.from.profile)} → ${side(e.agent, e.profile)}`;
}
