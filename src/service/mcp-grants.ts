// V1C-T04 (XAIBO-PROD-752, run 391; setup record E, record B r3 sections 5-6): the service side of MCP grants. The writer
// (registration, T09, and the grant editor) keeps <dataDir>/mcp-grants.json valid under the reader's own rules: it never
// overwrites a file it cannot read as ours, checks the whole new file (<= 1 MiB, <= 64 records) before an atomic 0600 write,
// and changes or removes a record only at the revision the caller read. verifyMcp authenticates the MCP channel (T06 hello and
// every live request): only the registration's own credential, never report/OTLP tokens or the install token. Callers hold the
// integrations operation lock. Widening consent (main's native confirmation) is decided by T09, not here.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileKey, GRANT_FROM, grantWhere, GRANTS_FILE, MAX_BYTES, MAX_RECORDS, parseGrants, readGrants, validRecord, type Grant, type Pair, type Scope } from '../mcp/grants.ts';
import { liveKey, type LiveKey } from '../shared/hook-protocol.ts';
import type { LiveStatus } from '../shared/ipc.ts';
import { profileLabel } from './api.ts';
import { atomicWrite, fsyncDir } from './fs-private.ts';

export class GrantError extends Error {
  readonly code: 'invalid' | 'unreadable' | 'full' | 'stale' | 'revoked';
  constructor(code: GrantError['code']) {
    super(`MCP grant refused: ${code}`);
    this.code = code;
  }
}

const sha256 = (s: string) => createHash('sha256').update(s).digest();
const DUMMY = Buffer.alloc(32);

function stored(dataDir: string): Grant[] {
  const regs = readGrants(dataDir);
  if (!regs) throw new GrantError('unreadable');
  return regs;
}

/** V1C-T08a (code review 2): every successful grant write in this process is announced with its registration id (the MCP control
 *  store expires that registration's pending requests). Returns the unsubscribe. */
const written = new Set<(id: string) => void>();
export function onGrantWrite(fn: (id: string) => void): () => void { written.add(fn); return () => { written.delete(fn); }; }
const announce = (id: string) => { for (const fn of written) { try { fn(id); } catch { /* a listener never fails the write */ } } };

/** V1C-T08a (record F r4 section 4): the authoritative requester label: catalog agent name and Xaibo profile label; a client whose
 *  agent or profile is unknown here is "Unlabeled registration". */
export function registrationLabel(db: DatabaseSync, displayName: (agent: string) => string | null, home: string): (c: Pair) => string {
  return (c) => {
    try {
      const name = displayName(c.agent);
      const p = db.prepare('SELECT origin, root FROM profiles WHERE id = ? AND agent = ?').get(c.profile, c.agent) as { origin: string; root: string } | undefined;
      return name && p ? `${name} · ${profileLabel(p.origin, p.root, home)}` : 'Unlabeled registration';
    } catch { return 'Unlabeled registration'; }
  };
}

function save(dataDir: string, regs: Grant[]): void {
  const text = JSON.stringify({ version: 1, registrations: regs });
  if (regs.length > MAX_RECORDS || Buffer.byteLength(text) > MAX_BYTES) throw new GrantError('full');
  if (!parseGrants(text)) throw new GrantError('invalid');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  atomicWrite(path.join(dataDir, GRANTS_FILE), text, 0o600);
  fsyncDir(dataDir);
}

/** A new registration record with a fresh credential and nothing readable; only the id leaves this module. */
export function createGrant(dataDir: string, o: { client: Pair }, now: () => number = Date.now): { id: string } {
  const regs = stored(dataDir);
  if (regs.length >= MAX_RECORDS) throw new GrantError('full');
  const rec: Grant = { id: randomUUID(), client: { agent: o.client.agent, profile: o.client.profile }, credential: randomBytes(32).toString('base64url'),
    revision: 1, created_at: now(), sessions: null, usage: [], control: false };
  if (!validRecord(rec)) throw new GrantError('invalid');
  save(dataDir, [...regs, rec]);
  announce(rec.id);
  return { id: rec.id };
}

function at(regs: Grant[], id: string, expectedRevision: number): number {
  const i = regs.findIndex((r) => r.id === id);
  if (i < 0) throw new GrantError('revoked');
  if (regs[i]!.revision !== expectedRevision) throw new GrantError('stale');
  return i;
}

export function updateGrant(dataDir: string, id: string, expectedRevision: number, next: { sessions: Scope | null; usage: string[]; control: boolean }): { revision: number } {
  const regs = stored(dataDir);
  const i = at(regs, id, expectedRevision);
  const rec: Grant = { ...regs[i]!, sessions: next.sessions, usage: next.usage, control: next.control, revision: expectedRevision + 1 };
  if (!validRecord(rec)) throw new GrantError('invalid');
  save(dataDir, regs.with(i, rec));
  announce(id);
  return { revision: rec.revision };
}

/** Removes the record: the next call is denied, app running or quit. Only at the revision the caller read. */
export function revokeGrant(dataDir: string, id: string, expectedRevision: number): void {
  const regs = stored(dataDir);
  const i = at(regs, id, expectedRevision);
  save(dataDir, regs.toSpliced(i, 1));
  announce(id);
}

/** V1C-T09a (record G r4 sections 2, 7 R1): revoke whatever the revision. True only when revocation is durable: the record was removed,
 *  or a readable file holds no such record (absent included); an unreadable or invalid file is not durable revocation (false; the
 *  caller keeps its entry). Announced either way, so pending control for the id expires. */
export function dropGrant(dataDir: string, id: string): boolean {
  announce(id);
  const regs = readGrants(dataDir);
  if (!regs) return false;
  const i = regs.findIndex((r) => r.id === id);
  if (i < 0) return true;
  try { save(dataDir, regs.toSpliced(i, 1)); } catch { return false; }
  return true;
}

type Access = { sessions: Scope | null; usage: string[]; control: boolean };
const pairKey = (p: Pair) => `${p.agent}\u{0}${p.profile}`;
const projectKey = (p: Scope['projects'][number]) => `${p.kind}\u{0}${p.kind === 'project' ? p.uid : p.kind === 'repo' ? p.key : p.path}`;
/** V1C-T09a (record G r4 section 11 X4): anything that is not a subset of `old` is widening (control on, an added usage key, profile or
 *  project, a scope where there was none); a narrowing commits without main's confirmation, so this errs toward widening. */
export function widens(old: Access, next: Access): boolean {
  if (next.control && !old.control) return true;
  const usage = new Set(old.usage);
  if (next.usage.some((k) => !usage.has(k))) return true;
  if (!next.sessions) return false;
  if (!old.sessions) return true;
  const ps = new Set(old.sessions.profiles.map(pairKey)), js = new Set(old.sessions.projects.map(projectKey));
  return next.sessions.profiles.some((p) => !ps.has(pairKey(p))) || next.sessions.projects.some((p) => !js.has(projectKey(p)));
}

/** V1C-T06 (record D r3 section 2): the MCP channel's verifier. The parsed file is cached on its identity: a cheap lstat per call;
 *  a different key re-reads with the reader's checks, the cached key taken from fstat of the very fd read. An invalid file is
 *  cached as deny-all (never "no grants"); an absent one denies and caches nothing. Memory only; nothing here is logged.
 *  verify: the registration's current record when `credential` is its own MCP credential, else null; a missing id is compared
 *  against a dummy digest so it takes the same path. The record returned holds the credential: callers never echo it. */
export function mcpVerifier(dataDir: string): { verify(id: string, credential: string): Grant | null; readonly reads: number } {
  const file = path.join(dataDir, GRANTS_FILE);
  let cache: { key: string; regs: Map<string, { g: Grant; digest: Buffer }> | null } | null = null;
  let reads = 0;
  const load = (): Map<string, { g: Grant; digest: Buffer }> | null => {
    let key: string;
    try { key = fileKey(lstatSync(file, { bigint: true })); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') { cache = null; return new Map(); }
      return null;
    }
    if (cache?.key === key) return cache.regs;
    reads++;
    let readKey: string | null = null;
    const regs = readGrants(dataDir, (k) => { readKey = k; });
    const map = regs ? new Map(regs.map((g) => [g.id, { g, digest: sha256(g.credential) }])) : null;
    if (readKey !== null) cache = { key: readKey, regs: map };
    return map;
  };
  return {
    verify(id, credential) {
      if (typeof credential !== 'string' || credential.length !== 43) return null;
      const r = load()?.get(id) ?? null;
      const ok = timingSafeEqual(sha256(credential), r ? r.digest : DUMMY);
      return ok && r ? r.g : null;
    },
    get reads() { return reads; },
  };
}

/** One check without a cache (tests, one-off callers). */
export const verifyMcp = (dataDir: string, id: string, credential: string): Grant | null => mcpVerifier(dataDir).verify(id, credential);

/** V1C-T08a (record F r4 section 3): the control store's resolve: the row under the record-B predicate with the verified grant on the
 *  service connection whose liveKey is k (a row id reused after a purge never matches), with its session key and stored title. */
export function controlResolve(db: DatabaseSync): (g: Grant, id: number, k: string) => { key: { agent: string; profile: string; sessionId: string }; title: string | null } | null {
  return (g, id, k) => {
    if (!g.sessions) return null;
    const w = grantWhere(db, g.sessions);
    const r = db.prepare(`SELECT s.agent, s.profile_id, s.native_session_id, s.title FROM ${GRANT_FROM} WHERE ${w.where.join(' AND ')} AND s.id = ?`).get(...w.args, id) as
      { agent: string; profile_id: string; native_session_id: string; title: string | null } | undefined;
    if (!r || liveKey(r.agent, r.profile_id, r.native_session_id) !== k) return null;
    return { key: { agent: r.agent, profile: r.profile_id, sessionId: r.native_session_id }, title: r.title };
  };
}

export interface LiveReply { as_of: number; live: { id: number; lifecycle: LiveStatus['lifecycle']; health: LiveStatus['health'] }[] }
/** V1C-T06 (record D r3 section 2): the service's answer to a verified live op. The ids only select: the service runs the record-B
 *  predicate with the verified grant on its own connection (<= 20 primary-key lookups), drops a row whose liveKey differs (a row
 *  id reused after a purge), and answers lifecycle and health only, from `status` (boot's public wrapper). Absent and outside
 *  answer alike. A grant without a session scope gets null (the socket refuses it 'auth'). */
export function liveAnswer(db: DatabaseSync, status: (agent: string, nativeSessionId: string, profileId: string) => Pick<LiveStatus, 'lifecycle' | 'health'> | null,
  now: () => number): (g: Grant, sessions: LiveKey[]) => LiveReply | null {
  return (g, sessions) => {
    if (!g.sessions) return null;
    const as_of = now();
    if (sessions.length === 0) return { as_of, live: [] };
    const w = grantWhere(db, g.sessions);
    const rows = db.prepare(`SELECT s.id, s.agent, s.profile_id, s.native_session_id FROM ${GRANT_FROM} WHERE ${w.where.join(' AND ')}
      AND s.id IN (${sessions.map(() => '?').join(', ')})`).all(...w.args, ...sessions.map((x) => x.id)) as { id: number; agent: string; profile_id: string; native_session_id: string }[];
    const want = new Map(sessions.map((x) => [x.id, x.k]));
    const live: LiveReply['live'] = [];
    for (const r of rows) {
      if (want.get(r.id) !== liveKey(r.agent, r.profile_id, r.native_session_id)) continue;
      const st = status(r.agent, r.native_session_id, r.profile_id);
      if (st) live.push({ id: r.id, lifecycle: st.lifecycle, health: st.health });
    }
    return { as_of, live };
  };
}
