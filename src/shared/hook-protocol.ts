// Hook wire protocol v1 (P3-T02, §7.3, EC-32). A frame is a 4-byte big-endian length plus UTF-8 JSON, 1..1 MiB. Every
// connection starts with a hello {v, token}; then envelopes, each answered by an ack. Validation is strict (exact keys,
// bounded strings) and failures are fixed codes, never field values or parser messages. Shared by the forwarder (P3-T03)
// and the service socket; no `v - 1` path until a second version exists.
import { createHash } from 'node:crypto';
import { isObj, isProfileKey, PROFILE } from './ipc.ts';
export { isProfileKey, PROFILE }; // XAIBO-PROD-582 review L2: one rule, defined beside the IPC parsers (this module imports ipc.ts)
export const PROTOCOL_VERSION = 1;
export const MAX_FRAME = 1 << 20;
/** Report v1 frames (P3-T13b, PRD §5.10): each serialized frame is at most 256 KiB. */
export const MAX_REPORT_FRAME = 256 << 10;

export interface Hello { v: 1; token: string }
/** A report producer's hello (P3-T13b): its registration id and that registration's own token, never the install token. */
export interface RegistrationHello { v: 1; registration: string; token: string }
export interface Envelope {
  v: 1; delivery_id: string; agent: string; profile_key: string; event: string; session_id: string | null;
  cwd: string | null; received_ts: number; payload: Record<string, unknown> | null; truncated?: boolean; malformed?: boolean;
}
export interface Ack { v: 1; delivery_id: string | null; status: 'accepted' | 'rejected'; code: string }
/** V1C-T06 (record D r3 section 1): an MCP server's hello, verified only against its registration's MCP credential. */
export interface McpHello { v: 1; mcp: string; credential: string }
/** A session the MCP shows, as a selector: its row id and liveKey (never authority; the service runs its own predicate). */
export interface LiveKey { id: number; k: string }
export interface LiveOp { v: 1; op: 'live'; sessions: LiveKey[] }
/** V1C-T08a (record F r4 sections 1-2; D13): the one control op of an MCP connection: version 1, action interrupt, one session. */
export interface ControlOp { v: 1; op: 'control'; version: 1; action: 'interrupt'; session: LiveKey }
/** Every frame after an MCP hello, by its raw length; and the most sessions one live op names (a page). */
export const MAX_MCP_FRAME = 4096;
const MAX_LIVE = 20;

export class FrameError extends Error {
  readonly code: 'oversize' | 'empty' | 'json';
  constructor(code: FrameError['code']) {
    super(`hook frame refused: ${code}`);
    this.code = code;
  }
}

const HEADER = 4;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const AGENT = /^[a-z0-9][a-z0-9-]{0,31}$/;
const MAX_KEY = 128;
const MAX_SESSION = 256;
const MAX_CWD = 4096;
const MAX_TOKEN = 256;
const MAX_CODE = 64;
const ENVELOPE_KEYS = new Set(['v', 'delivery_id', 'agent', 'profile_key', 'event', 'session_id', 'cwd', 'received_ts', 'payload', 'truncated', 'malformed']);
const REQUIRED = ['v', 'delivery_id', 'agent', 'profile_key', 'event', 'session_id', 'cwd', 'received_ts', 'payload'];

export function encodeFrame(msg: Hello | Envelope | Ack | Record<string, unknown>): Buffer {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  if (body.length > MAX_FRAME) throw new FrameError('oversize');
  const header = Buffer.alloc(HEADER);
  header.writeUInt32BE(body.length);
  return Buffer.concat([header, body]);
}

/**
 * Incremental decoder: push chunks, get whole parsed frames. Bytes are kept as received (never allocated from the
 * header), and a bad header throws before its body is buffered. `limit` is read per frame (a report connection lowers it
 * after its hello).
 */
export function createDecoder(limit: () => number = () => MAX_FRAME, sizes?: number[]): ((chunk: Buffer) => unknown[]) & { state(): { held: number; need: number } } {
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let chunks: Buffer[] = [];
  let have = 0;
  let need = -1; // body length once the header is known
  const take = (n: number) => {
    const all = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, have);
    chunks = n < have ? [all.subarray(n)] : [];
    have -= n;
    return all.subarray(0, n);
  };
  // state (V1C-T06): bytes held after the last whole frame, and the body length being waited for (-1: none yet)
  return Object.assign((chunk: Buffer) => {
    const out: unknown[] = [];
    if (chunk.length) { chunks.push(chunk); have += chunk.length; }
    for (;;) {
      if (need < 0) {
        if (have < HEADER) return out;
        need = take(HEADER).readUInt32BE(0);
        if (need === 0) throw new FrameError('empty');
        if (need > limit()) throw new FrameError('oversize');
      }
      if (have < need) return out;
      const body = take(need);
      need = -1;
      sizes?.push(body.length); // V1C-T06: the raw body length of each frame, in order (a coalesced frame is never re-serialized)
      try { out.push(JSON.parse(utf8.decode(body))); } catch { throw new FrameError('json'); }
    }
  }, { state: () => ({ held: have, need }) });
}

const str = (x: unknown, max: number) => typeof x === 'string' && x.length > 0 && x.length <= max;
const strOrNull = (x: unknown, max: number) => x === null || str(x, max);

export function parseHello(x: unknown): Hello | null {
  if (!isObj(x) || Object.keys(x).length !== 2 || x['v'] !== PROTOCOL_VERSION || !str(x['token'], MAX_TOKEN)) return null;
  return x as unknown as Hello;
}

/** Exactly {v, registration, token}: a hello with any other key is neither shape (security review 872 #5). */
export function parseRegistrationHello(x: unknown): RegistrationHello | null {
  if (!isObj(x) || Object.keys(x).length !== 3 || x['v'] !== PROTOCOL_VERSION) return null;
  return typeof x['registration'] === 'string' && UUID.test(x['registration']) && str(x['token'], MAX_TOKEN) ? (x as unknown as RegistrationHello) : null;
}

/** Exactly {v, mcp, credential} (V1C-T06): never a hook or report hello, so a shape picks exactly one verifier. */
export function parseMcpHello(x: unknown): McpHello | null {
  if (!isObj(x) || Object.keys(x).length !== 3 || x['v'] !== PROTOCOL_VERSION) return null;
  return typeof x['mcp'] === 'string' && UUID.test(x['mcp']) && str(x['credential'], MAX_TOKEN) ? (x as unknown as McpHello) : null;
}

const KEY = /^[0-9a-f]{16}$/;
/** Exactly {v, op: 'live', sessions: [{id, k}] 0..20, ids unique}. */
export function parseLiveOp(x: unknown): LiveOp | null {
  if (!isObj(x) || Object.keys(x).length !== 3 || x['v'] !== PROTOCOL_VERSION || x['op'] !== 'live' || !Array.isArray(x['sessions'])) return null;
  const s: unknown[] = x['sessions'];
  const ok = s.length <= MAX_LIVE && s.every((e) => isObj(e) && Object.keys(e).length === 2 && Number.isSafeInteger(e['id']) && (e['id'] as number) >= 1
    && typeof e['k'] === 'string' && KEY.test(e['k'])) && new Set(s.map((e) => (e as LiveKey).id)).size === s.length;
  return ok ? (x as unknown as LiveOp) : null;
}

/** Exactly {v, op: 'control', version: 1, action: 'interrupt', session: {id, k}} (D13: other versions and actions are refused). */
export function parseControlOp(x: unknown): ControlOp | null {
  if (!isObj(x) || Object.keys(x).length !== 5 || x['v'] !== PROTOCOL_VERSION || x['op'] !== 'control' || x['version'] !== 1 || x['action'] !== 'interrupt') return null;
  const s = x['session'];
  return isObj(s) && Object.keys(s).length === 2 && Number.isSafeInteger(s['id']) && (s['id'] as number) >= 1 && typeof s['k'] === 'string' && KEY.test(s['k'])
    ? { v: 1, op: 'control', version: 1, action: 'interrupt', session: { id: s['id'] as number, k: s['k'] } } : null;
}

/** The selector both sides compute for a session row (sessions.id is reused after a purge; this pins the identity). */
export const liveKey = (agent: string, profile: string, native: string): string =>
  createHash('sha256').update(`${agent}\0${profile}\0${native}`).digest('hex').slice(0, 16);

export function parseEnvelope(x: unknown): { ok: true; envelope: Envelope } | { ok: false; code: 'version' | 'shape' } {
  if (!isObj(x)) return { ok: false, code: 'shape' };
  if (x['v'] !== PROTOCOL_VERSION) return { ok: false, code: 'version' };
  const ok = Object.keys(x).every((k) => ENVELOPE_KEYS.has(k)) && REQUIRED.every((k) => Object.hasOwn(x, k))
    && typeof x['delivery_id'] === 'string' && UUID.test(x['delivery_id'])
    && typeof x['agent'] === 'string' && AGENT.test(x['agent'])
    && typeof x['profile_key'] === 'string' && PROFILE.test(x['profile_key']) && str(x['event'], MAX_KEY)
    && strOrNull(x['session_id'], MAX_SESSION) && strOrNull(x['cwd'], MAX_CWD)
    && typeof x['received_ts'] === 'number' && Number.isFinite(x['received_ts']) && x['received_ts'] >= 0
    && (x['payload'] === null || isObj(x['payload']))
    && ['truncated', 'malformed'].every((k) => x[k] === undefined || typeof x[k] === 'boolean');
  return ok ? { ok: true, envelope: x as unknown as Envelope } : { ok: false, code: 'shape' };
}

export function parseAck(x: unknown): Ack | null {
  if (!isObj(x) || Object.keys(x).length !== 4 || x['v'] !== PROTOCOL_VERSION) return null;
  const id = x['delivery_id'];
  if (!(id === null || (typeof id === 'string' && UUID.test(id)))) return null;
  if (x['status'] !== 'accepted' && x['status'] !== 'rejected') return null;
  return str(x['code'], MAX_CODE) ? (x as unknown as Ack) : null;
}
