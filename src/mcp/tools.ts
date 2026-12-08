// V1C-T03 (XAIBO-PROD-751; plan V1C-T03 record A "Tools", D-C-03): the xaibo-mcp tool surface. tools/list advertises the four read
// tools, plus control only while the current grant record enables it (V1C-T04: never from argv or env). An unknown or unlisted
// tool is a protocol error (null -> -32602); argument and execution failures are isError results with fixed text. V1C-T05a: sessions
// session, search (V1C-T05b) and usage (V1C-T05c) read the store (src/mcp/tools/*, record C r4); T07 the
// descriptions, T08 fills control. Every read result passes the 8 KiB final check (capped).
import type { DatabaseSync } from 'node:sqlite';
import type { ReadDb, ReadResult } from './db.ts';
import { capped, type Json, type ToolResult } from './envelope.ts';
import type { Grant } from './grants.ts';
import { searchTool } from './tools/search.ts';
import { usageTool } from './tools/usage.ts';
import { sessionTool } from './tools/session.ts';
import { sessionsTool } from './tools/sessions.ts';

export type { ReadDb } from './db.ts';
export interface ToolDef { name: string; title: string; description: string; inputSchema: Record<string, unknown>; annotations?: Record<string, boolean> }
export type { ToolResult } from './envelope.ts';
export interface Tools {
  list(): ToolDef[];
  /** null: no such tool in tools/list (a protocol error). */
  call(name: string, args: Record<string, unknown>): ToolResult | null;
}

const empty = { type: 'object', properties: {}, additionalProperties: false };
const str = { type: 'string' }, ms = { type: 'integer', minimum: 0 }, cursor = { type: 'string', maxLength: 512 };
const filters = {
  agents: { type: 'array', items: str }, since: ms, until: ms, cursor,
  profiles: { type: 'array', items: { type: 'object', properties: { agent: str, profile: str }, required: ['agent', 'profile'], additionalProperties: false } },
  projects: { type: 'array', items: { type: 'object', properties: { kind: { enum: ['project', 'repo', 'cwd'] }, uid: str, key: str, path: str }, required: ['kind'], additionalProperties: false } },
};
const READ: ToolDef[] = [
  { name: 'sessions', title: 'Sessions', description: 'List Xaibo sessions you are allowed to see, newest first.',
    inputSchema: { type: 'object', properties: filters, additionalProperties: false }, annotations: { readOnlyHint: true } },
  { name: 'session', title: 'Session', description: 'Read one Xaibo session by its ref: summary, messages, turns, tools or usage.',
    inputSchema: { type: 'object', properties: { ref: str, view: { enum: ['summary', 'messages', 'turns', 'tools', 'usage'] }, cursor }, required: ['ref'], additionalProperties: false },
    annotations: { readOnlyHint: true } },
  { name: 'search', title: 'Search', description: 'Search messages in Xaibo sessions you are allowed to see, newest first.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 256 }, ...filters }, required: ['query'], additionalProperties: false },
    annotations: { readOnlyHint: true } },
  { name: 'usage', title: 'Usage', description: 'Estimated usage: kind sessions (tokens and estimated cost of allowed sessions), scopes or history (account usage you are allowed to see).',
    inputSchema: { type: 'object', properties: { kind: { enum: ['sessions', 'scopes', 'history'] }, ...filters, ref: str, scope: str, stream: { type: 'string', maxLength: 128 } },
      required: ['kind'], additionalProperties: false }, annotations: { readOnlyHint: true } },
];
const CONTROL: ToolDef = { name: 'control', title: 'Control', description: 'Ask the owner to interrupt a session Xaibo controls.', inputSchema: empty };
const FAILED: Record<Exclude<ReadResult<unknown>, { ok: true }>['error'], string> = {
  unavailable: 'Xaibo data unavailable', failed: 'Xaibo data unavailable', version: 'Xaibo version mismatch',
};
const error = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });
const READERS: Record<string, (db: DatabaseSync, g: Grant, a: Json, now: number) => ToolResult> = { sessions: sessionsTool, session: sessionTool, search: searchTool, usage: usageTool };
// unknown argument names are refused before the store is opened (the readers validate values inside the read)
const KEYS: Record<string, string[]> = Object.fromEntries(READ.map((d) => [d.name, Object.keys((d.inputSchema.properties ?? {}) as Json)]));
const DENIED = 'Xaibo access not granted';
const defsOf = (g: Grant | null) => (g?.control ? [...READ, CONTROL] : READ);

/** V1C-T04 (EC-75, record B section 2): `grant` re-reads the registration's record; every call is checked against it before
 *  any DB access. A session tool needs a session grant; `usage` a session grant or a usage scope. */
export function mcpTools(o: { db: ReadDb; grant: () => Grant | null }): Tools {
  return {
    list: () => defsOf(o.grant()),
    call(name, args) {
      const g = o.grant();
      if (!defsOf(g).some((d) => d.name === name)) return null;
      if (!g || (g.sessions === null && (name !== 'usage' || g.usage.length === 0))) return error(DENIED);
      const reader = READERS[name];
      if (reader) {
        if (Object.keys(args).some((x) => !KEYS[name]!.includes(x))) return error('Invalid arguments');
        const r = o.db.read((db) => reader(db, g, args, Date.now()));
        return r.ok ? capped(r.value) : error(FAILED[r.error]);
      }
      if (Object.keys(args).length > 0) return error('Invalid arguments');
      const r = o.db.read(() => undefined);
      return error(r.ok ? 'Not implemented' : FAILED[r.error]);
    },
  };
}
