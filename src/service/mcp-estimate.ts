// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 section 4; M10, design §6.17.2): the definition-overhead estimate shown before
// opt-in: ceil(UTF-8 bytes / 4) of the serialized tools/list the xaibo-mcp server returns, for the four read tools and with control.
// Computed from the server's own definitions (no model call, no live measurement); null when they cannot be built (Apply disabled).
import type { Grant } from '../mcp/grants.ts';
import { mcpTools } from '../mcp/tools.ts';

const SAMPLE: Grant = { id: '00000000-0000-4000-8000-000000000000', client: { agent: 'x', profile: 'x' }, credential: 'A'.repeat(43), revision: 1, created_at: 0,
  sessions: { profiles: [{ agent: 'x', profile: 'x' }], projects: [{ kind: 'cwd', path: '/' }] }, usage: [], control: false };
let memo: { read: number; control: number } | null | undefined;
export function mcpEstimate(): { read: number; control: number } | null {
  if (memo !== undefined) return memo;
  try {
    const est = (control: boolean) => {
      const list = mcpTools({ db: { read: () => ({ ok: false, error: 'unavailable' }), close() {} }, grant: () => ({ ...SAMPLE, control }) }).list();
      return Math.ceil(Buffer.byteLength(JSON.stringify({ tools: list })) / 4);
    };
    memo = { read: est(false), control: est(true) };
  } catch { memo = null; }
  return memo;
}
