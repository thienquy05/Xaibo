// V1C-T03 (XAIBO-PROD-751; plan V1C-T03 record A "Tools", D-C-03): the xaibo-mcp tool surface. tools/list advertises the four read
// tools, plus control only when enabled (T04 derives that from the grant record, never from argv or env). An unknown or unlisted
// tool is a protocol error (null -> -32602); argument and execution failures are isError results with fixed text. T05 replaces
// the placeholder schemas and reads, T07 the descriptions, T08 fills control.
import type { ReadDb, ReadResult } from './db.ts';

export type { ReadDb } from './db.ts';
export interface ToolDef { name: string; title: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, boolean> }
export interface ToolResult { content: { type: 'text'; text: string }[]; isError?: boolean }
export interface Tools {
  list(): ToolDef[];
  /** null: no such tool in tools/list (a protocol error). */
  call(name: string, args: Record<string, unknown>): ToolResult | null;
}

// ponytail: placeholder schemas accept no arguments until T05 defines each tool's inputs and caps
const empty = { type: 'object', properties: {}, additionalProperties: false };
const READ: ToolDef[] = [
  { name: 'sessions', title: 'Sessions', description: 'List Xaibo sessions you are allowed to see.', inputSchema: empty, annotations: { readOnlyHint: true } },
  { name: 'session', title: 'Session', description: 'Read one Xaibo session you are allowed to see.', inputSchema: empty, annotations: { readOnlyHint: true } },
  { name: 'search', title: 'Search', description: 'Search Xaibo sessions you are allowed to see.', inputSchema: empty, annotations: { readOnlyHint: true } },
  { name: 'usage', title: 'Usage', description: 'Estimated usage for sessions you are allowed to see.', inputSchema: empty, annotations: { readOnlyHint: true } },
];
const CONTROL: ToolDef = { name: 'control', title: 'Control', description: 'Ask the owner to interrupt a session Xaibo controls.', inputSchema: empty };
const FAILED: Record<Exclude<ReadResult<unknown>, { ok: true }>['error'], string> = {
  unavailable: 'Xaibo data unavailable', failed: 'Xaibo data unavailable', version: 'Xaibo version mismatch',
};
const error = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

export function mcpTools(o: { control: boolean; db: ReadDb }): Tools {
  const defs = o.control ? [...READ, CONTROL] : READ;
  return {
    list: () => defs,
    call(name, args) {
      if (!defs.some((d) => d.name === name)) return null;
      if (Object.keys(args).length > 0) return error('Invalid arguments');
      const r = o.db.read(() => undefined);
      return error(r.ok ? 'Not implemented' : FAILED[r.error]);
    },
  };
}
