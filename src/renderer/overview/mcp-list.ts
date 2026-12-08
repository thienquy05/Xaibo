// V1C-T08c (XAIBO-PROD-761, run 400; plan V1C-T08 record F r4 section 5): main's MCP interrupt request list for the window, one shared
// subscription (as owned-list.ts), parsed by shared/ipc.ts; the page asks main with a request id only (Review opens main's native
// confirmation; dismiss removes a settled entry).
import { isObj, parseMcpControlEntries, type McpControlEntry } from '../../shared/ipc.ts';
import { sharedList } from '../shared-list.ts';

type Reply = { status: string; entries?: unknown };
const list = sharedList<McpControlEntry, Reply>({
  call: (r) => window.xaibo?.mcpControl?.(r),
  parse: (raw) => (isObj(raw) && typeof raw.status === 'string' ? (raw as Reply) : null),
  listOf: (r) => (r.status === 'list' ? parseMcpControlEntries(r.entries) : null),
  onPush: (set) => globalThis.window?.xaibo?.onMcpControl?.((raw: unknown) => { const l = parseMcpControlEntries(raw); if (l) set(l); }),
  cardsOf: (e) => [e.req],
});
export const useMcpRequests = list.use;
/** Review (main runs the native confirmation; resolves the entry's state, busy or unknown) or dismiss; null without a bridge. */
export const askMcp = (op: 'review' | 'dismiss', req: string) => list.call({ op, req });
