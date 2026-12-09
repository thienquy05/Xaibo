// V1C J-Q agy (record J section 2; record L r2.1 section 4): the production qualification of Xaibo's agy-mcp route on the signed-in agy-a
// disposable profile, the collector behind  bash spikes/v1c-mcp-q/run.sh jq agy. Commands (one per call, run.sh drives the order):
//   init | version pre|post | snap-guard|guard-compare <label> | snap        journal, active marker, synthetic data dir; S0 + backups (step L's)
//   install (Q-I) | argv list|prompt|prompt-allow | call <0|1> <capture> -- argv | list <exit> (Q-L) | watch p1|p2 <seconds> | prompt p1|p2 <exit>
//   blocked | allow (Q-P2's disposable permissions.allow rule) | remove (Q-R0) | unlisted <exit> | remove-other (Q-R pair) | foreign (Q-F) | changed (Q-X)
//   restore | audit (Q-A) | done | finish | recover | active | reduce   (Q-K: judged around every production operation, before restoration)
// The thing under test is src's route (mcpPlan/installMcp/registered/revert, agyMcpOffer with the spike's own verified list, never
// MCP_VERIFIED). Everything else is discover.ts (record K) and block.ts (record H) reused: discover's journal, snapshots, backups, restore
// and finish keyed by agent 'agy', rebased under raw/jq (jqCtx), so jq's raw is raw/jq/discover/agy; block's audited direct client (H1).
// Credential-named files are never copied, overwritten or deleted. Raw stays in the git-ignored .cache; reduce writes numberless rows.
// Spike code: never imported by src/.
import { randomInt, randomUUID } from 'node:crypto';
import { closeSync, constants, existsSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { installMcp, mcpCommand, mcpPlan, registered, type McpOptions } from '../../src/service/integrations/mcp.ts';
import { agyMcpOffer } from '../../src/service/catalog/setup-plans.ts';
import { ConfigError, readManifest, revert, type ManifestEntry } from '../../src/service/config/transaction.ts';
import { createGrant, dropGrant, revokeGrant, updateGrant } from '../../src/service/mcp-grants.ts';
import { readGrants } from '../../src/mcp/grants.ts';
import { openStore } from '../../src/service/store/db.ts';
import { withAuditNet } from '../shared/in-profile.ts';
import { BlockError, UP, activePart, controls, ctx, die, diffInv, endOwned, exchange, mk, noLinks, ownTo, put, readJson, type Ctx } from './block.ts';
import { DCRED, PROFILE, argvFor, callD, dactive, dataOf, dfinish, dinit, djournal, done, dp, expectedOf, guardCompare, lAllow, lBlocked, lCheck, lEnd, lPrompt, lSnap, lSole, loadSnap,
  profile, promptOf, scopeOf, snapD, snapGuard, step, version, watch, type DJournal } from './discover.ts';
import { PINNED, type DAgent, type DTree, type Hit } from './discover-criteria.ts';
import { AGY_FILE, PAIR, evaluateJQ, judgeExchange, type JQCaptures, type PreState } from './jq-criteria.ts';

const REPO = join(import.meta.dirname, '..', '..');
const EVIDENCE = join(import.meta.dirname, 'evidence', 'v1c-mcp-q-jq-agy.json');
const AUDIT = join(REPO, 'spikes', 's10', 'audit.sb');
const A = 'agy', T = 'agy'; // discover's agent and its one step L trial name (captures agy-p1/agy-p2, the allowance budget)
export const AGY_VERSION = PINNED.agy; // the spike's explicit verified list, never MCP_VERIFIED
/** jq's raw root: discover's helpers write under <raw>/discover; rebased here they write <raw>/jq/discover/agy (same trusted rawBase). */
export const jqCtx = (c: Ctx): Ctx => ({ ...c, raw: join(c.raw, 'jq') });
interface JJournal extends DJournal { entry?: ManifestEntry; entry1?: ManifestEntry; entry2?: ManifestEntry }
const jj = (k: Ctx) => djournal(k, A) as JJournal;
const opened = (k: Ctx) => { const j = jj(k); if (!j.lOpen) die('agy-a has no recorded state yet (snap)', 4); return j; };
const rec = (k: Ctx, f: string, v: unknown) => put(dp(k, A, f), JSON.stringify(v));
const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The route's options for agy-a: dir = realpath of <home>/.gemini/config; bounds = that root, the real agent homes denied. */
export function optsOf(k: Ctx): McpOptions & { file: string } {
  const cfg = join(profile(k, A, 'a').home, '.gemini', 'config');
  noLinks(k.profilesBase, join(cfg, 'mcp_config.json'));
  if (!existsSync(cfg) || !lstatSync(cfg).isDirectory()) die('agy-a has no .gemini/config folder: refused', 3);
  const dir = realpathSync.native(cfg);
  return { dataDir: dataOf(k, A), profileKey: PROFILE(A), dir, agent: 'agy', file: join(dir, 'mcp_config.json'),
    bounds: { root: dir, denied: ['.gemini', '.codex', '.claude'].map((d) => join(homedir(), d)) } };
}
/** The file's bytes (null when absent); a link or non-regular file refuses. */
function cfgBytes(k: Ctx): Buffer | null {
  const f = noLinks(k.profilesBase, optsOf(k).file);
  if (!existsSync(f)) return null;
  if (!lstatSync(f).isFile() || lstatSync(f).size > 1 << 20) die('mcp_config.json is not a regular file within its size limit: refused', 3);
  return readFileSync(f);
}
/** The spike's own writes into the file (foreign entry, changed value, restores): never through a link, never creating it. */
function cfgWrite(k: Ctx, bytes: Buffer | string) {
  const fd = openSync(noLinks(k.profilesBase, optsOf(k).file), constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_TRUNC);
  try { writeFileSync(fd, bytes); } finally { closeSync(fd); }
}
const preBytes = (k: Ctx) => { const b = readJson<{ b64: string | null }>(dp(k, A, 'pre-config.json')) ?? die('no pre-install bytes recorded', 4); return b.b64 === null ? null : Buffer.from(b.b64, 'base64'); };
const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));
/** agy's own empty file (0 bytes) reads as {} (record L M2); anything else must be a JSON object. */
const docOf = (b: Buffer | null): Record<string, unknown> | null => { if (!b || b.length === 0) return {}; try { const d: unknown = JSON.parse(b.toString('utf8')); return obj(d) ? d : null; } catch { return null; } };
const version0 = (k: Ctx) => { const v = readJson<{ version: string }>(dp(k, A, 'version-a-pre.json'))?.version; return v === AGY_VERSION ? v : die('the agy version is not the one under test: stop', 3); };
const preState = (b: Buffer | null): PreState => (b === null ? 'absent' : b.length === 0 ? 'zero-byte' : /^\s*\{\s*\}\s*$/.test(b.toString('utf8')) ? 'empty-object' : 'other');
const gone = (data: string, id: string | undefined) => !(readGrants(data) ?? [{ id }]).some((g) => g.id === id); // unreadable: not gone
/** Xaibo's entry (and an mcpServers holding nothing else) taken out: what must stay equal around a production operation. */
const bare = (d: Record<string, unknown> | null) => { if (!d) return null; const x = structuredClone(d); if (obj(x.mcpServers)) { delete x.mcpServers.xaibo; if (!Object.keys(x.mcpServers).length) delete x.mcpServers; } return x; };
const around = (k: Ctx, name: string) => snapD(k, A, 'a', name); // complete inventory + JSON copies, no backup
/** Review #1: between two snapshots taken around one production operation and before any spike restoration, nothing in agy-a's home or the
 *  project changed except /mcpServers/xaibo in mcp_config.json (credential-named entries excepted; the data dir is not measured). */
export function untouched(k: Ctx, a: string, b: string): boolean {
  const s0 = loadSnap(k, A, a), s1 = loadSnap(k, A, b);
  const json = (name: string, present: boolean) => { if (!present) return null; const f = dp(k, A, 'snap-' + name, 'home', ...AGY_FILE.split('/')); return existsSync(f) ? readFileSync(f) : undefined; };
  return (['home', 'project'] as DTree[]).flatMap((t) => diffInv(t, s0[t] ?? {}, s1[t] ?? {})).filter((x) => (s1[x.tree]?.[x.rel] ?? s0[x.tree]?.[x.rel])?.t !== 'd' && !DCRED.test(x.rel)).every((x) => {
    if (x.tree !== 'home' || x.rel !== AGY_FILE) return false;
    const p = json(a, !!s0.home?.[x.rel]), q = json(b, !!s1.home?.[x.rel]);
    if (p === undefined || q === undefined) return false;
    const dp0 = docOf(p), dq = docOf(q);
    return dp0 !== null && dq !== null && isDeepStrictEqual(bare(dp0), bare(dq));
  });
}
const offerNow = (k: Ctx) => agyMcpOffer(optsOf(k).file, version0(k), readManifest(dataOf(k, A)), [AGY_VERSION]).state;

export async function jinit(c: Ctx) {
  const k = jqCtx(c);
  if (activePart(c) || dactive(c) || dactive(k)) die('an earlier run did not finish: run  bash spikes/v1c-mcp-q/run.sh recover  first', 4);
  if (existsSync(dp(k, A))) die('an earlier jq raw dir exists: review it, then delete .cache/spike-results/v1c-mcp-q/raw/jq', 3);
  await dinit(k, A);
  await rekey(k, A);
}
/** Review #3: run-specific session ids, so the refs this run's grant answers exist in no other store or fixture (raw only). Shared with
 *  the J-Q claude part (jq-claude.ts). */
export async function rekey(k: Ctx, a: DAgent) {
  const off = randomInt(100_000_000, 900_000_000), data = dataOf(k, a), exp = expectedOf(k, a);
  const { db } = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  db.prepare('UPDATE sessions SET id = id + ?').run(off);
  db.close();
  put(dp(k, a, 'expected.json'), JSON.stringify(Object.fromEntries(Object.entries(exp).map(([s, refs]) => [s, refs.map((r) => 's' + (Number(r.slice(1)) + off))]))));
  step(k, djournal(k, a), 'rekeyed');
}
export const jsnap = (c: Ctx) => lSnap(jqCtx(c), A);

/** Q-I: offer absent (explicit list), the production two-phase install with the consented scope A, registered, and exactly the one file. */
export function install(c: Ctx) {
  const k = jqCtx(c);
  opened(k);
  lSole(k, A, T); // review #3: discover's sole-source scan; a competing entry, plugin, marketplace or unreadable source refuses (6)
  const j = opened(k), o = optsOf(k);
  const offer = offerNow(k);
  if (offer !== 'absent') { rec(k, 'install.json', { offer, registered: 'unknown', changes: [], exact: false, othersKept: false }); die('the MCP offer is ' + offer + ': refused', 6); }
  const before = cfgBytes(k);
  rec(k, 'pre-config.json', { b64: before === null ? null : before.toString('base64') });
  step(k, j, 'install-intent');
  j.entry = installMcp(o, mcpPlan(o), scopeOf('A'));
  j.ids[T] = j.entry.registration!; // discover's trial id: list, launched-registration and grant drop key
  step(k, j, 'installed');
  const s0 = loadSnap(k, A, 'l-s0'), s1 = snapD(k, A, 'a', 'i1');
  const changes = (['home', 'project'] as DTree[]).flatMap((t) => diffInv(t, s0[t] ?? {}, s1[t] ?? {})).filter((x) => (s1[x.tree]?.[x.rel] ?? s0[x.tree]?.[x.rel])?.t !== 'd');
  const a = docOf(before), b = docOf(cfgBytes(k)), want = { command: mcpCommand(o.dataDir), args: ['--registration', j.entry.registration] };
  const servers = b && obj(b.mcpServers) ? b.mcpServers : null, rest = b && structuredClone(b);
  if (rest && obj(rest.mcpServers)) { delete rest.mcpServers.xaibo; if (!a || !('mcpServers' in a)) { if (!Object.keys(rest.mcpServers).length) delete rest.mcpServers; } }
  const grants = readGrants(o.dataDir) ?? [];
  rec(k, 'install.json', { offer, registered: registered(j.entry, o.dataDir), changes, exact: !!servers && isDeepStrictEqual(servers.xaibo, want), othersKept: !!a && isDeepStrictEqual(rest, a),
    soleGrant: grants.length === 1 && grants[0]!.id === j.entry.registration });
  if (registered(j.entry, o.dataDir) !== 'yes') die('the entry is not registered after install: stop', 5);
  lCheck(k, A, T); // every xaibo entry agy can read after install, compared with the exact command and registration
}

/** Q-L / Q-R: the offline list output names (or no longer names) the exact command and registration. */
export function listed(c: Ctx, which: 'list' | 'unlisted', exit: number) {
  const k = jqCtx(c), j = jj(k), id = j.entry?.registration ?? die('nothing installed', 4), shim = mcpCommand(dataOf(k, A));
  const f = dp(k, A, which === 'list' ? 'agy-list.out' : 'agy-list2.out');
  const out = existsSync(f) && lstatSync(f).isFile() && lstatSync(f).size <= 1 << 20 ? readFileSync(f, 'utf8') : null;
  if (which === 'list') rec(k, 'list.json', { exit, shows: !!out && out.includes(shim) && out.includes(id) });
  else rec(k, 'unlisted.json', { exit, gone: out !== null && !out.includes(shim) && !out.includes(id) && !/(^|[^A-Za-z0-9_-])xaibo([^A-Za-z0-9_-]|$)/m.test(out) });
  step(k, j, which + '-' + exit);
}

/** Q-R: the production removal (revoke first); bytes against the pre-install bytes, grant and record gone. */
export function remove(c: Ctx) {
  const k = jqCtx(c), j = opened(k), o = optsOf(k), e = j.entry ?? die('nothing installed', 4);
  around(k, 'r0a');
  step(k, j, 'remove-intent');
  const r = revert(e, { dataDir: o.dataDir, bounds: o.bounds });
  around(k, 'r0b');
  rec(k, 'removal.json', { pre: preState(preBytes(k)), conflicts: r.conflicts.length, bytesEqual: same(cfgBytes(k), preBytes(k)), grantGone: gone(o.dataDir, e.registration),
    recordGone: !readManifest(o.dataDir).some((x) => x.id === e.id), untouched: untouched(k, 'r0a', 'r0b') });
  step(k, j, 'removed');
}

/** Q-R pair (review #5, fix-check #3; record L section 4): each of 0 bytes and {} that the original pre-state was not, spike-set over the
 *  recorded pre-install bytes (backed up at snap, journaled), then the production install and removal without a prompt; the pre-install
 *  bytes go back after each case. An original that is neither (unrelated keys) runs both. */
export function removeOther(c: Ctx) {
  const k = jqCtx(c), o = optsOf(k), pre = preBytes(k);
  for (const p of PAIR.filter((x) => x !== preState(pre))) {
    const j = opened(k);
    if (pre === null || !same(cfgBytes(k), pre)) die('the file is not in its pre-install state: case not run', 6);
    const other = Buffer.from(p === 'zero-byte' ? '' : '{}');
    step(k, j, p + '-intent');
    cfgWrite(k, other);
    step(k, j, p + '-written');
    around(k, p + '-a');
    step(k, j, p + '-install-intent');
    const e = j.entry1 = installMcp(o, mcpPlan(o), scopeOf('A'));
    step(k, j, p + '-installed');
    const reg = registered(e, o.dataDir);
    step(k, j, p + '-remove-intent');
    const r = revert(e, { dataDir: o.dataDir, bounds: o.bounds });
    around(k, p + '-b');
    const res = { pre: preState(other), registered: reg, conflicts: r.conflicts.length, bytesEqual: same(cfgBytes(k), other), grantGone: gone(o.dataDir, e.registration),
      recordGone: !readManifest(o.dataDir).some((x) => x.id === e.id), untouched: untouched(k, p + '-a', p + '-b') };
    cfgWrite(k, pre);
    rec(k, 'removal-' + p + '.json', { ...res, restored: same(cfgBytes(k), pre) });
    step(k, j, p + '-restored');
  }
}

/** Q-F: a spike-written foreign mcpServers.xaibo: the offer says conflict and mcpPlan refuses (existing); the route writes nothing. */
export function foreign(c: Ctx) {
  const k = jqCtx(c), j = opened(k), o = optsOf(k), pre = preBytes(k);
  if (pre === null || !same(cfgBytes(k), pre)) die('the file is not in its pre-install state: case not run', 6);
  const d = docOf(pre) ?? die('the file is not a JSON object: case not run', 6);
  step(k, j, 'foreign-intent');
  cfgWrite(k, JSON.stringify({ ...d, mcpServers: { ...(obj(d.mcpServers) ? d.mcpServers : {}), xaibo: { command: '/usr/bin/true', args: [] } } }, null, 2) + '\n');
  step(k, j, 'foreign-written');
  around(k, 'fa');
  const seeded = cfgBytes(k), manifest = JSON.stringify(readManifest(o.dataDir)), grants = JSON.stringify(readGrants(o.dataDir));
  const offer = offerNow(k);
  let refused: string | null = null;
  try { mcpPlan(o); } catch (e) { refused = e instanceof ConfigError ? e.code : 'error'; }
  const unchanged = same(cfgBytes(k), seeded) && JSON.stringify(readManifest(o.dataDir)) === manifest && JSON.stringify(readGrants(o.dataDir)) === grants;
  around(k, 'fb');
  const kept = untouched(k, 'fa', 'fb');
  cfgWrite(k, pre);
  rec(k, 'foreign.json', { offer, refused, unchanged, restored: same(cfgBytes(k), pre), untouched: kept });
  step(k, j, 'foreign-restored');
}

/** Q-X: install again, the spike changes the entry's args, the production removal reports a conflict, keeps the changed value and revokes. */
export function changed(c: Ctx) {
  const k = jqCtx(c), j = opened(k), o = optsOf(k), pre = preBytes(k);
  if (pre === null || !same(cfgBytes(k), pre)) die('the file is not in its pre-install state: case not run', 6);
  around(k, 'xa');
  step(k, j, 'install2-intent');
  const e = j.entry2 = installMcp(o, mcpPlan(o), scopeOf('A'));
  step(k, j, 'installed2');
  const d = docOf(cfgBytes(k)), x = d && obj(d.mcpServers) && obj(d.mcpServers.xaibo) ? d.mcpServers.xaibo : die('our entry is missing: case not run', 6);
  x.args = [...(Array.isArray(x.args) ? x.args : []), '--changed'];
  step(k, j, 'change-intent');
  cfgWrite(k, JSON.stringify(d, null, 2) + '\n');
  step(k, j, 'change-written');
  const r = revert(e, { dataDir: o.dataDir, bounds: o.bounds });
  const now = docOf(cfgBytes(k)), kept = !!now && obj(now.mcpServers) && isDeepStrictEqual(now.mcpServers.xaibo, x);
  const grantGone = gone(o.dataDir, e.registration);
  around(k, 'xb');
  const others = untouched(k, 'xa', 'xb');
  cfgWrite(k, pre);
  rec(k, 'changed.json', { conflict: r.conflicts.length > 0, kept, grantGone, restored: same(cfgBytes(k), pre), untouched: others });
  step(k, j, 'changed-restored');
}

/** Puts agy-a, the project and the data dir back to S0 (discover's lEnd: grants dropped, restore verified, credential files untouched). */
export const restore = (c: Ctx) => lEnd(jqCtx(c), A, T);

/** Q-A (H1, agent-independent): the deployed shim driven directly under agy-a's deny profile + audit.sb's network rules. Controls before
 *  and after; quiet baseline; scoped grant (list + exact call); empty grant; an ungranted registration; a client initialized, then its
 *  grant revoked offline, then called. */
export async function audit(c: Ctx) { const k = jqCtx(c); await auditAgent(k, A, opened(k)); }
/** audit() for any discover agent's -a profile (the J-Q claude part too); cached: registrations already revoked that an agent's own cache
 *  may still name (claude's plugin cache .mcp.json after removal), each driven like the ungranted one. */
export async function auditAgent(k: Ctx, a: DAgent, j: DJournal, cached: string[] = []) {
  const p = profile(k, a, 'a'), data = dataOf(k, a);
  const f = noLinks(k.profilesBase, join(p.dir, 'sandbox.sb'));
  if (!existsSync(f) || !lstatSync(f).isFile() || lstatSync(f).size > 1 << 20) die('no in-profile sandbox profile for ' + a + '-a', 4);
  // the last in-profile call may have been --audit-net: its network rules are dropped before audit.sb's are added once
  const deny = readFileSync(f, 'utf8').split('\n').filter((l) => !/^\((deny|allow) network-outbound /.test(l)).join('\n');
  const sb = dp(k, a, 'audit-combined.sb');
  put(sb, withAuditNet(deny, readFileSync(AUDIT, 'utf8')));
  const grant = (key: string, scoped: boolean) => {
    step(k, j, 'audit-grant-intent-' + key);
    const id = createGrant(data, { client: { agent: a, profile: PROFILE(a) } }).id;
    if (scoped) updateGrant(data, id, 1, scopeOf('A'));
    j.ids[key] = id;
    step(k, j, 'audit-grant-' + key);
    return id;
  };
  const scoped = grant('audit-scoped', true), empty = grant('audit-empty', false), revoked = grant('audit-revoke', true), none = randomUUID();
  const shim = mcpCommand(data), cwd = realpathSync.native(k.project), call = UP.split('\n').filter(Boolean);
  ownTo(dp(k, a, 'a-pids.json'));
  const before = controls(sb);
  const quiet = await exchange(sb, shim, scoped, cwd, p.home, 'this is { not json\n', null);
  const xs = await exchange(sb, shim, scoped, cwd, p.home, UP, 3), xe = await exchange(sb, shim, empty, cwd, p.home, UP, 3);
  const xu = await exchange(sb, shim, none, cwd, p.home, UP, 3);
  let didRevoke = false;
  const xr = await exchange(sb, shim, revoked, cwd, p.home, call.slice(0, 3).join('\n') + '\n', 3,
    { after: 2, run: () => { try { revokeGrant(data, revoked, 2); didRevoke = true; } catch { /* recorded: not revoked */ } }, input: call[3] + '\n' });
  const xc = [];
  for (const id of cached) xc.push(await exchange(sb, shim, id, cwd, p.home, UP, 3));
  const after = controls(sb);
  for (const id of [scoped, empty]) dropGrant(data, id);
  step(k, j, 'audit-done');
  // review #2: each exchange judged whole; a denial must carry no seeded ref (any scope) anywhere
  const seeded = Object.values(expectedOf(k, a)).flat(), one = (x: Awaited<ReturnType<typeof exchange>>) => judgeExchange(x, seeded);
  put(dp(k, a, 'audit.json'), JSON.stringify({ before, after, quiet: quiet.code === 1 && quiet.signal === null, revoked: didRevoke, scoped: one(xs), empty: one(xe), ungranted: one(xu),
    revoke: one(xr), ...(cached.length ? { cached: xc.map(one) } : {}) }));
}

/** run.sh calls this only after its cleanup and fail-closed waits: start A's helper groups end first, then discover's finish restores agy-a,
 *  the project and the data dir to S0, drops every grant, compares the guard labels and clears the run (credential files kept). */
export async function jfinish(c: Ctx, recovering = false): Promise<boolean> {
  const k = jqCtx(c);
  if (!dactive(k)) return true;
  await endOwned(dp(k, A, 'a-pids.json'));
  return dfinish(k, recovering);
}

export function jload(c: Ctx): JQCaptures | null {
  const k = jqCtx(c), j = readJson<JJournal>(dp(k, A, 'journal.json'));
  if (!j) return null;
  const r = <T>(f: string) => readJson<T>(dp(k, A, f));
  const ver = (l: string) => r<{ version: string }>('version-a-' + l + '.json')?.version ?? null, v = ver('pre');
  const l = r<{ pexit?: Record<string, number>; sole?: boolean | null; hits?: Hit[] | null }>('l-' + T + '.json'), pexit = l?.pexit ?? {};
  const s0 = r<unknown>('proj-s0.json'), end = r<unknown>('proj-end.json');
  return {
    version: v && v === ver('post') ? v : null, id: j.entry?.registration ?? null, expected: r<Record<string, string[]>>('expected.json')?.A ?? [], sole: l?.sole ?? null, hits: l?.hits ?? null,
    install: r('install.json'), list: r('list.json'), p1: promptOf(k, A, T, 'p1', pexit.p1), p2: promptOf(k, A, T, 'p2', pexit.p2),
    removal: r('removal.json'), unlisted: r('unlisted.json'), cases: Object.fromEntries(PAIR.flatMap((p) => { const x = r<NonNullable<JQCaptures['cases'][typeof p]>>('removal-' + p + '.json'); return x ? [[p, x]] : []; })), foreign: r('foreign.json'), changed: r('changed.json'), audit: r('audit.json'),
    guards: j.guardResults, recovered: !!j.recovered || !j.finished, emergency: !!j.emergency, credentialChanged: !!j.credentialChanged,
    projectChanged: s0 && end ? !!j.projectChanged || !isDeepStrictEqual(s0, end) : null,
  };
}
export function jreduce(c: Ctx) {
  const cap = jload(c), rows = cap ? evaluateJQ(cap) : [];
  noLinks(REPO, EVIDENCE);
  mk(dirname(EVIDENCE));
  writeFileSync(EVIDENCE, JSON.stringify({ block: 'v1c-mcp-q', part: 'jq', record: 'J section 2, L r2.1 section 4', versions: { agy: cap?.version ?? null }, rows }, null, 2) + '\n');
  for (const x of rows) console.log([x.agent, x.criterion, x.result, x.reason].join('\t'));
}

if (import.meta.main) {
  const [cmd = '', ...rest] = process.argv.slice(2);
  if (Object.keys(process.env).some((x) => x.startsWith('XAIBO_V1CQ_'))) { process.stderr.write('jq: test overrides (XAIBO_V1CQ_*) are refused in the live block\n'); process.exit(3); }
  const c = ctx({}), k = jqCtx(c);
  const int = (s = '') => (/^-?\d+$/.test(s) ? Number(s) : die('exit code expected'));
  const label = (s = ''): 'p1' | 'p2' => (s === 'p1' || s === 'p2' ? s : die('p1|p2'));
  const [x, y] = rest;
  try {
    if (cmd === 'init') await jinit(c);
    else if (cmd === 'version') version(k, A, 'a', x === 'post' ? 'post' : 'pre');
    else if (cmd === 'snap-guard') snapGuard(k, /^[a-z0-9-]+$/.test(x ?? '') ? x! : die('bad label'));
    else if (cmd === 'guard-compare') { if (!guardCompare(k, x ?? '')) process.exitCode = 1; }
    else if (cmd === 'snap') jsnap(c);
    else if (cmd === 'install') install(c);
    else if (cmd === 'argv') process.stdout.write(argvFor(k, A, x === 'list' || x === 'prompt' || x === 'prompt-allow' ? x : die('list|prompt|prompt-allow'), T).join('\0') + '\0');
    else if (cmd === 'call') { // call <0|1> <capture> -- argv: one in-profile agy-a call in the project; collector failures exit 3 (judge: stop)
      const sep = rest.indexOf('--'), name = y ?? '';
      if (sep !== 2 || sep === rest.length - 1 || !['agy-list', 'agy-list2', 'agy-p1', 'agy-p2'].includes(name)) die('usage: call <0|1> agy-list|agy-list2|agy-p1|agy-p2 -- argv', 3);
      process.exitCode = await callD(k, A, 'a', x === '1', 'proj', name, [], rest.slice(sep + 1))
        .catch((e: unknown) => { process.stderr.write('jq: ' + (e instanceof Error ? e.message : 'call failed') + '\n'); return 3; });
    }
    else if (cmd === 'list' || cmd === 'unlisted') listed(c, cmd, int(x));
    else if (cmd === 'watch') await watch(k, A, T, label(x), int(y));
    else if (cmd === 'prompt') lPrompt(k, A, T, label(x), int(y));
    else if (cmd === 'blocked') { if (!lBlocked(k, A, T)) process.exitCode = 1; }
    else if (cmd === 'allow') lAllow(k, A, T);
    else if (cmd === 'remove') remove(c);
    else if (cmd === 'remove-other') removeOther(c);
    else if (cmd === 'foreign') foreign(c);
    else if (cmd === 'changed') changed(c);
    else if (cmd === 'restore') restore(c);
    else if (cmd === 'audit') await audit(c);
    else if (cmd === 'done') done(k, A);
    else if (cmd === 'finish' || cmd === 'recover') { if (!await jfinish(c, cmd === 'recover')) process.exitCode = 1; }
    else if (cmd === 'active') console.log(dactive(k) ?? '');
    else if (cmd === 'reduce') jreduce(c);
    else die('usage: see the header of spikes/v1c-mcp-q/jq.ts');
  } catch (e) {
    if (!(e instanceof BlockError)) throw e;
    process.stderr.write('jq: ' + e.message + '\n');
    process.exitCode = e.code;
  }
}
