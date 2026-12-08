// V1C-T04 (XAIBO-PROD-752, run 391; setup record E, record B r3 sections 5-6): the service side of MCP grants. The writer
// (registration, T09, and the grant editor) keeps <dataDir>/mcp-grants.json valid under the reader's own rules: it never
// overwrites a file it cannot read as ours, checks the whole new file (<= 1 MiB, <= 64 records) before an atomic 0600 write,
// and changes or removes a record only at the revision the caller read. verifyMcp authenticates the MCP channel (T06 hello and
// every live request): only the registration's own credential, never report/OTLP tokens or the install token. Callers hold the
// integrations operation lock. Widening consent (main's native confirmation) is decided by T09, not here.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { GRANTS_FILE, MAX_BYTES, MAX_RECORDS, parseGrants, readGrants, validRecord, type Grant, type Pair, type Scope } from '../mcp/grants.ts';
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
  return { revision: rec.revision };
}

/** Removes the record: the next call is denied, app running or quit. Only at the revision the caller read. */
export function revokeGrant(dataDir: string, id: string, expectedRevision: number): void {
  const regs = stored(dataDir);
  const i = at(regs, id, expectedRevision);
  save(dataDir, regs.toSpliced(i, 1));
}

/** The registration's current record when `credential` is its own MCP credential, else null. A missing id is compared against a
 *  dummy digest so it takes the same path. ponytail: re-reads the file per call; T06 caches on the file identity and caps rates. */
export function verifyMcp(dataDir: string, id: string, credential: string): Grant | null {
  if (typeof credential !== 'string' || credential.length !== 43) return null; // the record returned holds the credential: never echo it (T06)
  const r = readGrants(dataDir)?.find((x) => x.id === id) ?? null;
  const ok = timingSafeEqual(sha256(String(credential)), r ? sha256(r.credential) : DUMMY);
  return ok && r ? r : null;
}
