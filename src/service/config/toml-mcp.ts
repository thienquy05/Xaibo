// V1C-T09a (XAIBO-PROD-762; plan V1C-T09 record G r4 sections 1 and 11 X1/X2; EC-37): the Codex [mcp_servers.xaibo] text edit for the
// codex-mcp FR-32 route. smol-toml parses only; the file is never re-serialised. The marker block is appended at the end with no
// separator: a non-empty file without a final newline is `layout` (R5: with that rule every install/removal order with the otel and
// notify blocks gives the original bytes back), an existing mcp_servers.xaibo is `existing` (never overwritten), and anything the parse
// safety net rejects (an inline mcp_servers table) is `layout`. The block holds the command and the registration selector only: no env,
// no credential (the xaibo-mcp shim derives the data dir from its own location; the credential stays in the 0600 grant file).
// The revert removes the block exactly once and requires everything but mcp_servers.xaibo unchanged (an emptied parent dropped on both
// sides) and the removed value still ours; otherwise null (a conflict: the caller writes nothing).
import { isDeepStrictEqual } from 'node:util';
import { UUID } from '../../shared/hook-protocol.ts';
import { isObj } from '../../shared/ipc.ts';
import type { Owned } from './transaction.ts';
import { cutBlock, doc, fail, tryParse, type CodexOtelEdit, type Doc } from './toml-otel.ts';

const MCP_BEGIN = '# >>> xaibo mcp (managed by Xaibo; remove it from Xaibo) >>>';
const MCP_END = '# <<< xaibo mcp <<<';
/** Stands for the registration id in every preview and offer; the real id exists from apply on. */
export const REG_PLACEHOLDER = '<registration id>';
/** X2: an absolute path of printable ASCII without " # ' [ \\ ] (nothing TOML or a shell reader could reinterpret), <= 1024 bytes. */
const COMMAND = /^\/[ !$-&(-Z^-~]{0,1023}$/;
export const mcpCommandOk = (p: unknown): p is string => typeof p === 'string' && COMMAND.test(p);
/** Xaibo's server entry: exactly two keys, our command and args ['--registration', id], where idOk decides the id. */
export const isXaiboServer = (v: unknown, idOk: (id: unknown) => boolean): boolean => isObj(v) && Object.keys(v).length === 2 && mcpCommandOk(v['command'])
  && Array.isArray(v['args']) && v['args'].length === 2 && v['args'][0] === '--registration' && idOk(v['args'][1]);

const xaiboIn = (d: Doc) => isObj(d['mcp_servers']) && Object.hasOwn(d['mcp_servers'], 'xaibo');

export function codexMcpLayout(text: string): 'absent' | 'conflict' | 'unsupported' {
  if (xaiboIn(doc(text))) return 'conflict'; // a parse failure throws (the offer: unknown)
  try { codexMcpEdit(text, { command: '/x/integrations/bin/xaibo-mcp', registration: REG_PLACEHOLDER }); return 'absent'; } catch { return 'unsupported'; } // the edit decides
}

export function codexMcpEdit(text: string | null, v: { command: string; registration: string }): CodexOtelEdit {
  if (!mcpCommandOk(v.command) || (v.registration !== REG_PLACEHOLDER && !UUID.test(v.registration))) fail('ops');
  const src = text ?? '';
  const d = doc(src);
  if (xaiboIn(d)) fail('existing');
  if (src !== '' && !src.endsWith('\n')) fail('layout');
  const servers = d['mcp_servers'];
  if (servers !== undefined && !isObj(servers)) fail('layout');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const value = { command: v.command, args: ['--registration', v.registration] };
  const block = [MCP_BEGIN, '[mcp_servers.xaibo]', `command = "${v.command}"`, `args = ["--registration", "${v.registration}"]`, MCP_END].map((l) => l + eol).join('');
  const owned: Owned[] = [{ pointer: '/mcp_servers/xaibo', value }];
  const e: CodexOtelEdit = { after: src + block, block, kept: [], prefix: '', owned };
  const want = { ...d, mcp_servers: { ...(isObj(servers) ? servers : {}), xaibo: value } };
  if (!isDeepStrictEqual(tryParse(e.after), want) || codexMcpRevert(e.after, e) !== src) fail('layout');
  return e;
}

/** The document without mcp_servers.xaibo, its parent dropped when that leaves it empty. */
function strip(x: Doc): Doc {
  const s = x['mcp_servers'];
  if (!isObj(s)) return x;
  const { xaibo: _, ...rest } = s;
  const { mcp_servers: __, ...others } = x;
  return Object.keys(rest).length ? { ...others, mcp_servers: rest } : others;
}

/** The current text without Xaibo's block, or null when that cannot be done safely (a conflict). */
export function codexMcpRevert(current: string, e: Pick<CodexOtelEdit, 'block' | 'prefix' | 'owned'>): string | null {
  const out = cutBlock(current, e.block, e.prefix);
  if (out === null) return null;
  const before = tryParse(current), after = tryParse(out);
  if (!before || !after || xaiboIn(after)) return null;
  if (!isDeepStrictEqual(strip(before), strip(after))) return null;
  const was = isObj(before['mcp_servers']) ? before['mcp_servers']['xaibo'] : undefined;
  return isDeepStrictEqual(was, e.owned[0]?.value) ? out : null;
}
