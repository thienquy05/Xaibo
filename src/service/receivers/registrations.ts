// Report registrations (P3-T13b; PRD §5.10, SEC2; security review 872). Each registration binds one agent and profile to
// its own token; only the token's sha256 is stored, in <dataDir>/registrations.json (0600, atomic O_EXCL temp + rename).
// The file is opened without following links and checked on the open fd (regular, own uid, <= 1 MiB) before it is read,
// and anything malformed counts as no registrations for the socket. The registry re-reads it only when its identity
// changes (inode, size, mtime), so a bad hello costs one open and fstat; an unknown id is compared against a dummy hash,
// so it takes the same path and code as a bad token. Written only by the dev CLI (register/revoke).
// XAIBO-PROD-728 (V1B-T03, design review r1 #6): each registration has a channel: 'report' (the hook socket's report hello,
// verify) or 'otlp' (the OTLP receiver's token header, verifyToken); a token never authenticates the other channel. A stored
// record from before channels (5 keys) reads as 'report'; an unknown channel makes the file invalid.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, type Stats } from 'node:fs';
import path from 'node:path';
import { AGENT, isProfileKey, PROFILE, UUID } from '../../shared/hook-protocol.ts';
import { atomicWrite, fsyncDir } from '../fs-private.ts';

export const CHANNELS = ['report', 'otlp'] as const;
export type Channel = (typeof CHANNELS)[number];
export interface Registration { id: string; agent: string; profile_key: string; token_sha256: string; created_at: number; channel: Channel }
export interface Registry {
  /** The registration whose token this is, or null (unknown id or wrong token alike). */
  verify(id: string, token: string): Registration | null;
  /** XAIBO-PROD-728: the OTLP-channel registration whose token this is, or null; every stored token is compared (constant time). */
  verifyToken(token: string): Registration | null;
  /** The registration as currently stored (null once revoked). */
  current(id: string): Registration | null;
  /** Every registration as currently stored (P5-T07: the ones of a purged session's agent and profile). */
  all(): Registration[];
}
export class RegistrationError extends Error {
  readonly code: 'invalid' | 'unreadable' | 'full';
  constructor(code: RegistrationError['code']) {
    super(`registration refused: ${code}`);
    this.code = code;
  }
}

const FILE = 'registrations.json';
const MAX_BYTES = 1 << 20;
const MAX_REGISTRATIONS = 64;
const HEX64 = /^[0-9a-f]{64}$/;
const KEYS = ['id', 'agent', 'profile_key', 'token_sha256', 'created_at'];
const KEYS6 = [...KEYS, 'channel'];
const DUMMY = Buffer.alloc(32);
const sha256 = (s: string) => createHash('sha256').update(s).digest();
const uid = () => process.getuid?.();
const stampOf = (st: Stats) => `${st.ino}:${st.size}:${st.mtimeMs}`;

/** A stored record as a Registration (a 5-key record from before channels is a report one), or null. */
function parse(x: unknown): Registration | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  const keys = Object.keys(r).length === KEYS6.length ? KEYS6 : KEYS;
  if (keys === KEYS6 && !CHANNELS.includes(r['channel'] as Channel)) return null;
  return valid(r, keys) ? { ...(r as Omit<Registration, 'channel'>), channel: keys === KEYS6 ? r['channel'] as Channel : 'report' } : null;
}
function valid(r: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(r).length === keys.length && keys.every((k) => Object.hasOwn(r, k))
    && typeof r['id'] === 'string' && UUID.test(r['id']) && typeof r['agent'] === 'string' && AGENT.test(r['agent'])
    && typeof r['profile_key'] === 'string' && PROFILE.test(r['profile_key'])
    && typeof r['token_sha256'] === 'string' && HEX64.test(r['token_sha256']) && Number.isSafeInteger(r['created_at']);
}

/** Opens the file (link not followed): null when absent; otherwise the fd and its stat. */
function open(dataDir: string): { fd: number; st: Stats } | null {
  let fd: number;
  try { fd = openSync(path.join(dataDir, FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return { fd, st: fstatSync(fd) };
}

/** [] when absent; null when present but not ours, too large or not valid. */
function load(dataDir: string): { regs: Registration[] | null; stamp: string } {
  let f;
  try { f = open(dataDir); } catch { return { regs: null, stamp: 'error' }; }
  if (!f) return { regs: [], stamp: 'none' };
  try {
    const { fd, st } = f;
    if (!st.isFile() || (uid() !== undefined && st.uid !== uid()) || st.size > MAX_BYTES) return { regs: null, stamp: stampOf(st) };
    const buf = Buffer.alloc(st.size);
    for (let n = 0; n < buf.length;) { const got = readSync(fd, buf, n, buf.length - n, null); if (!got) break; n += got; }
    try {
      const x: unknown = JSON.parse(buf.toString('utf8'));
      const regs = Array.isArray(x) && x.length <= MAX_REGISTRATIONS ? x.map(parse) : null;
      return { regs: regs && regs.every((r) => r !== null) ? regs as Registration[] : null, stamp: stampOf(st) };
    } catch { return { regs: null, stamp: stampOf(st) }; }
  } finally { closeSync(f.fd); }
}

/** XAIBO-PROD-542 G5a-4: the stored registrations; [] when the file is absent, null when it cannot be read as ours (never
 *  taken for "none registered"). */
export const readRegistrations = (dataDir: string): Registration[] | null => load(dataDir).regs;

function save(dataDir: string, regs: Registration[]) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  atomicWrite(path.join(dataDir, FILE), JSON.stringify(regs), 0o600);
  fsyncDir(dataDir); // the rename itself durable (review L10)
}

function stored(dataDir: string): Registration[] {
  const { regs } = load(dataDir);
  if (!regs) throw new RegistrationError('unreadable'); // never overwrite a file we cannot read as ours
  return regs;
}

/** Adds a registration; the token is returned once and only its hash is kept. XAIBO-PROD-730 (V1B-T04a): an OTel transaction
 *  passes the id and token it chose before writing (a fresh 32-byte base64url token, a new UUID). Writers: the dev CLI and the
 *  otel routes, both under the operation lock. */
export function addRegistration(dataDir: string, o: { agent: string; profileKey: string; channel?: Channel; id?: string; token?: string }, now: () => number = Date.now): { registration: Registration; token: string } {
  if (!AGENT.test(o.agent) || !isProfileKey(o.profileKey) || (o.channel !== undefined && !CHANNELS.includes(o.channel))
    || (o.id !== undefined && !UUID.test(o.id)) || (o.token !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(o.token))) throw new RegistrationError('invalid');
  const regs = stored(dataDir);
  if (regs.length >= MAX_REGISTRATIONS) throw new RegistrationError('full');
  if (o.id !== undefined && regs.some((r) => r.id === o.id)) throw new RegistrationError('invalid');
  const token = o.token ?? randomBytes(32).toString('base64url');
  const registration: Registration = { id: o.id ?? randomUUID(), agent: o.agent, profile_key: o.profileKey, token_sha256: sha256(token).toString('hex'), created_at: now(), channel: o.channel ?? 'report' };
  save(dataDir, [...regs, registration]);
  return { registration, token };
}

/** Revokes a registration: new hellos fail at once and its open connections are cut at their next frame. */
export function removeRegistration(dataDir: string, id: string): boolean {
  const regs = stored(dataDir);
  const rest = regs.filter((r) => r.id !== id);
  if (rest.length === regs.length) return false;
  save(dataDir, rest);
  return true;
}

export function openRegistry(dataDir: string): Registry {
  let cache = { stamp: '', regs: [] as Registration[] };
  const list = () => {
    let stamp = 'error';
    try { const f = open(dataDir); if (f) { stamp = stampOf(f.st); closeSync(f.fd); } else stamp = 'none'; } catch { /* unreadable: re-read below */ }
    if (stamp === 'error' || stamp !== cache.stamp) { const l = load(dataDir); cache = { stamp: l.stamp, regs: l.regs ?? [] }; }
    return cache.regs;
  };
  return {
    verify(id, token) {
      const r = list().find((x) => x.id === id && x.channel === 'report') ?? null;
      const ok = timingSafeEqual(sha256(token), r ? Buffer.from(r.token_sha256, 'hex') : DUMMY);
      return ok && r ? r : null;
    },
    verifyToken(token) { // every OTLP token compared, no early exit; none stored: the dummy, so a miss costs the same
      const h = sha256(token), regs = list().filter((x) => x.channel === 'otlp');
      let hit: Registration | null = null;
      for (const r of regs) if (timingSafeEqual(h, Buffer.from(r.token_sha256, 'hex')) && !hit) hit = r;
      if (!regs.length) timingSafeEqual(h, DUMMY);
      return hit;
    },
    current: (id) => list().find((x) => x.id === id) ?? null,
    all: () => [...list()],
  };
}
