// XAIBO-PROD-650 (V1M-T15e; design .handoff/v1m-t15e-design.md v2 and its security review; caps D-M-16): main's mission provisioning.
// Xaibo never runs privileged setup: it drafts the root-owned launcher config and SHOWS the commands (the owner installs the launcher,
// the config and the pinned Claude binary root-owned). The services baseline is captured from the launcher's probes only after an
// admission with the candidate passes, and written once after a native owner confirmation. On every service ready: NO_ADMISSION first,
// then the installed config is compared byte for byte, the supervisor is created once (so reconcile can sweep a stale lease even while
// a user still looks contaminated), boot reconciles, and admission runs with the leased users; the service always receives an
// admission (NO_ADMISSION unless admitted cleanly). Approval facts exist only when admitted with every contract.
// XAIBO-PROD-651 (V1M-T15f; design .handoff/v1m-t15f-design.md v2): the draft also pins the verifier's check contract (sandbox-exec,
// profile, limits, canaries); mission check lines are installed by a complete new draft the owner installs (never an append), the
// installed config is compared with valid mission lines removed, and facts carry the infra digest and the installed line pairs.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { atomicWrite, privateDir, writeExclusive } from '../../service/fs-private.ts';
import type { ApprovalFacts } from '../../service/missions/approval.ts';
import type { MissionAdmission } from '../../shared/ipc.ts';
import type { AdmissionResult, AdmissionSetup, Principals } from './admission.ts';
import type { AuthoritySupervisor } from './authority.ts';
import { AUTHOR_ENV, CLAUDE_VERSION, CONTRACT_IDS, authorArgs, contractLineDigest, reviewerArgs } from './claude.ts';
import { q, type GrantDialog } from '../grants.ts';
import { CANARY_CMDS, CHECK_LIMITS, CHECK_PROFILE, CHECK_TOOLS, CONFIG_PATH, DEFAULT_DAEMONS, LAUNCHER_PATH, MISSION_ROOT, SANDBOX_EXEC, XAIBO_SUPPORT, launcherConfig, setupCommands, type Contract } from './setup.ts';
import { PROFILE } from '../../service/missions/containment.ts';
import { CHECK_CAPS, checkPair, infraDigest, installProblem, parseExe, splitConfig, type Pair } from '../../service/missions/checks.ts';
import type { Check } from '../../service/missions/tasks.ts';

/** D-M-16 (owner, 2026-11-29): the per-launch caps the root-owned contracts enforce; the grant reserves the larger. */
export const CAPS = { author: 1, reviewer: 0.5 } as const;
export const CLAUDE_BIN = XAIBO_SUPPORT + '/bin/claude-' + CLAUDE_VERSION;
const PRINCIPALS: Principals = { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] }; // worker cap 1 (D-M-04)
const NO_ADMISSION: MissionAdmission = { authorSlots: 0, reviewerPrincipal: false, checkPrincipal: false, verified: [] };
const GLOBAL_BLOCK = new Set(['launcher-owner', 'launcher-hash', 'launcher-parent', 'sudo-root', 'unavailable']);
const LABEL = /^com\.apple\.[A-Za-z0-9._-]{1,200}$/;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const recordPath = (dataDir: string) => path.join(dataDir, 'missions', 'setup.json');

export type Plan = { ok: true; principals: Principals; ownerPaths: string[]; launcherSha256: string; claudeSha256: string; configDraft: string; draftPath: string; profileDraft: string; commands: { setup: string[]; removal: string[] } }
  | { ok: false; code: string };
/** inspect: sha256 and whether the file is a Mach-O binary (an npm shim cannot run under the launcher's PATH; code review 4). */
/** rootOwned: a regular file (lstat, never through a link) owned by root and not group- or world-writable (re-review 1). */
export type Inspect = (p: string) => { sha: string; macho: boolean; rootOwned: boolean } | null;
export function setupPlan(o: { home: string; dataDir: string; resources: string; owner: string; claude: { executable: string | null; version: string | null } | null;
  read: (p: string) => Buffer | null; inspect: Inspect; realpath: (p: string) => string; platform?: NodeJS.Platform }): Plan {
  // XAIBO-PROD-790 (V1D-T04a, decision D): the check containment is Seatbelt plus a Mach-only launcher; Linux has none, so no setup
  if ((o.platform ?? process.platform) === 'linux') return { ok: false, code: 'linux-unsupported' };
  try {
    const launcher = o.read(path.join(o.resources, 'bin', 'mission-exec'));
    if (!launcher) return { ok: false, code: 'no-launcher' };
    // code review 4: once the pinned copy is installed root-owned, it is the pin (the live Claude may auto-update); before that, the
    // detected live Claude must be the pinned version and a native binary
    let claudeSha256: string, source: string | null = null;
    const pinned = o.inspect(CLAUDE_BIN);
    if (pinned) {
      if (!pinned.rootOwned) return { ok: false, code: 'claude-changed' }; // re-review 1: never trust a copy the owner's account could have written
      if (!pinned.macho) return { ok: false, code: 'claude-unsupported' };
      claudeSha256 = pinned.sha;
    } else {
      if (!o.claude?.executable) return { ok: false, code: 'claude-missing' };
      if (o.claude.version !== CLAUDE_VERSION) return { ok: false, code: 'claude-version' };
      let exe: string;
      try { exe = o.realpath(o.claude.executable); } catch { return { ok: false, code: 'claude-missing' }; }
      const i = o.inspect(exe);
      if (!i) return { ok: false, code: 'claude-missing' };
      if (!i.macho) return { ok: false, code: 'claude-unsupported' };
      claudeSha256 = i.sha;
      source = exe;
    }
    const home = o.realpath(o.home); // review 12: from the account record, realpathed (the caller never passes env HOME)
    const ownerPaths = [home, path.join(home, '.claude'), path.join(home, '.codex'), o.dataDir];
    // review 1: the launcher runs only root-owned executables, so the owner installs the pinned binary at CLAUDE_BIN
    const contracts: Contract[] = [
      { id: CONTRACT_IDS.author, sha256: claudeSha256, exe: CLAUDE_BIN, args: authorArgs(CAPS.author.toFixed(2)), env: AUTHOR_ENV, user: 'xaibo-author-' },
      { id: CONTRACT_IDS.reviewer, sha256: claudeSha256, exe: CLAUDE_BIN, args: reviewerArgs(CAPS.reviewer.toFixed(2)), env: AUTHOR_ENV, user: 'xaibo-reviewer-' },
    ];
    // XAIBO-PROD-651 (V1M-T15f review H1): sandbox-exec and the canary tools pinned by hash; each a root-owned Mach-O binary
    const tool = (p: string) => { const i = o.inspect(p); return i && i.rootOwned && i.macho ? i.sha : null; };
    const sbx = tool(SANDBOX_EXEC), ls = tool(CHECK_TOOLS.ls), mktemp = tool(CHECK_TOOLS.mktemp);
    if (!sbx || !ls || !mktemp) return { ok: false, code: 'check-tools' };
    const check = { sandboxExec: { path: SANDBOX_EXEC, sha256: sbx }, profile: { path: CHECK_PROFILE, sha256: sha(PROFILE) }, limits: { ...CHECK_LIMITS },
      exes: [{ id: 'c-ls', path: CHECK_TOOLS.ls, sha256: ls }, { id: 'c-mktemp', path: CHECK_TOOLS.mktemp, sha256: mktemp }], cmds: CANARY_CMDS };
    const configDraft = launcherConfig({ root: MISSION_ROOT, ownerPaths, contracts, daemons: DEFAULT_DAEMONS, nproc: 512, check });
    const dir = path.join(o.dataDir, 'missions');
    privateDir(dir);
    const draftPath = path.join(dir, 'mission-exec.conf.draft');
    atomicWrite(draftPath, configDraft, 0o600);
    const profileDraft = path.join(dir, 'check.sb.draft');
    atomicWrite(profileDraft, PROFILE, 0o600);
    const commands = setupCommands({ owner: o.owner, principals: PRINCIPALS, resources: o.resources, configDraft: draftPath, profileDraft, ...(source ? { claude: { source, target: CLAUDE_BIN } } : {}) });
    return { ok: true, principals: PRINCIPALS, ownerPaths, launcherSha256: sha(launcher), claudeSha256, configDraft, draftPath, profileDraft, commands };
  } catch { return { ok: false, code: 'setup-invalid' }; } // review 12: a name or path setup.ts refuses
}

const validLabels = (x: unknown): x is string[] => Array.isArray(x) && x.length > 0 && x.length <= 64 && x.every((l, i) => typeof l === 'string' && LABEL.test(l) && (i === 0 || (x[i - 1] as string) < l));
/** review 4/5: { schema: 1, services }, validated on every read; anything else is 'invalid' (never silently reset). */
export function readRecord(dataDir: string): { services: string[] } | null | 'invalid' {
  let text: string;
  try { text = readFileSync(recordPath(dataDir), 'utf8'); } catch { return existsSync(recordPath(dataDir)) ? 'invalid' : null; }
  try {
    const r = JSON.parse(text) as { schema?: unknown; services?: unknown };
    return r && r.schema === 1 && Object.keys(r).length === 2 && validLabels(r.services) ? { services: [...r.services] } : 'invalid';
  } catch { return 'invalid'; }
}
/** Write-once (review 4): re-baselining means the owner removes the users and this record outside Xaibo. */
export function writeRecord(dataDir: string, services: string[]): boolean {
  if (!validLabels(services)) return false;
  try { privateDir(path.join(dataDir, 'missions')); writeExclusive(recordPath(dataDir), JSON.stringify({ schema: 1, services }), 0o600); return true; } catch { return false; }
}

function baselineDialog(labels: string[]): GrantDialog | null {
  const detail = labels.map(q).join('\n');
  if (detail.length > 6000) return null;
  return { type: 'warning', title: 'Record the mission users baseline',
    message: "Record these background services as the clean baseline for Xaibo's mission users?\n\nRecord it only right after you created the users. Changing it later means removing and creating the users again.",
    detail, buttons: ['Cancel', 'Record baseline'], defaultId: 0, cancelId: 0, noLink: true };
}

export interface ProvisionDeps {
  dataDir: string; ownerUid: number;
  plan(): Promise<Plan>;
  launcherPresent(): boolean;
  readConfig(): string | null;
  inspect: Inspect;
  admit(s: AdmissionSetup): Promise<AdmissionResult>;
  /** The union of every principal's launchd labels from the launcher's probe; null when any probe fails or shows a non-Apple label. */
  probeLabels(principals: Principals): Promise<string[] | null>;
  makeSupervisor(o: { principals: Principals; services: string[] }): AuthoritySupervisor;
  runtime: { setSupervisor(s: AuthoritySupervisor): void; boot(): Promise<unknown> };
  send(a: MissionAdmission): void;
  confirm(d: GrantDialog): Promise<boolean>;
  /** A monotonic clock (ms). */
  now(): number;
  readContract(id: string): { line: string } | null;
  managed(): string;
  /** XAIBO-PROD-651 (review L1): the executable is on a root-owned chain the launcher accepts (checks.ts secureChain). */
  secure(p: string): boolean;
  /** XAIBO-PROD-651: a check's bare name resolved once in fixed root-owned folders to its real path (checks.ts resolveTool). */
  resolve(name: string): string | null;
  /** XAIBO-PROD-796: tests only (default process.platform). */
  platform?: NodeJS.Platform;
}
export type ProvisionState = 'unavailable' | 'needs-setup' | 'needs-baseline' | 'problems' | 'admitted';

export function createProvision(o: ProvisionDeps) {
  // ponytail (review 10): the supervisor's principals and services are fixed at creation; restart Xaibo after re-provisioning
  let sup: AuthoritySupervisor | null = null;
  let last: AdmissionResult | null = null;
  let state: ProvisionState = 'unavailable';
  // XAIBO-PROD-796 (V1D, L05c-F4): Linux has no check containment (setupPlan), so the first read says why, before ready() has planned
  const linux = (o.platform ?? process.platform) === 'linux';
  let problems: string[] = linux ? ['linux-unsupported'] : [];
  let plan: Plan | null = null;
  let gen = 0;
  let chain: Promise<void> = Promise.resolve(); // code review 2: one serial chain; a stale run never writes state or sends
  let pending: Promise<void> | null = null;
  let booted = -1; // code review 1: the generation the supervisor last reconciled in
  let busy = false, cooldownUntil = -Infinity;
  const leased = () => (sup ? sup.leases().filter((l) => l.state === 'active').map((l) => l.user) : []);
  const setupOf = (p: Extract<Plan, { ok: true }>, services: string[]): AdmissionSetup => ({ principals: p.principals, ownerUid: o.ownerUid, launcher: LAUNCHER_PATH,
    launcherSha256: p.launcherSha256, missionRoot: MISSION_ROOT, ownerPaths: p.ownerPaths, services, leased: leased() });
  /** XAIBO-PROD-651 (review H2): the installed config with valid mission check lines removed is exactly Xaibo's draft. */
  const split = (p: Extract<Plan, { ok: true }>) => { const text = o.readConfig(); const s = text === null ? null : splitConfig(text); return s && !s.problem && s.base === p.configDraft ? { text: text!, pairs: s.pairs } : null; };
  /** review 3: the installed config is exactly the one Xaibo drafted, and the installed Claude binary is the pinned one. */
  const installed = (p: Extract<Plan, { ok: true }>) => {
    if (!split(p)) return 'config-changed';
    const i = o.inspect(CLAUDE_BIN);
    return i && i.sha === p.claudeSha256 ? null : 'claude-changed';
  };
  async function admitNow(g: number): Promise<void> {
    const live = () => g === gen;
    let sent = false;
    const send = (a: MissionAdmission) => { sent = true; if (live()) o.send(a); }; // review 6: never a result from before a service restart
    const set = (s: ProvisionState, ps: string[], l: AdmissionResult | null = null) => { if (live()) { state = s; problems = ps; last = l; } };
    const stop = (s: ProvisionState, ps: string[]) => { set(s, ps); send(NO_ADMISSION); };
    const reconcile = async () => { if (sup && booted !== g && live()) { booted = g; await o.runtime.boot().catch(() => null); } };
    try {
      await reconcile(); // code review 1: an existing supervisor reconciles on every generation, before any early return
      if (!live()) return; // re-review 5: a stale run gives way at once
      const p = await o.plan();
      if (!live()) return;
      plan = p;
      if (!p.ok) return stop('unavailable', [p.code]);
      if (!o.launcherPresent()) return stop('needs-setup', []); // review 14
      const rec = readRecord(o.dataDir);
      if (rec === null) return stop('needs-baseline', []);
      if (rec === 'invalid') return stop('problems', ['baseline-invalid']);
      const changed = installed(p);
      if (changed) return stop('problems', [changed]);
      const r1 = await o.admit({ ...setupOf(p, rec.services), leased: leased() });
      if (!live()) return;
      // review 2: the supervisor comes before the clean admission, so reconcile can sweep what a crash left behind
      if (!sup && !r1.problems.some((x) => !x.user && GLOBAL_BLOCK.has(x.code))) {
        sup = o.makeSupervisor({ principals: p.principals, services: rec.services });
        o.runtime.setSupervisor(sup);
      }
      await reconcile();
      const r = sup ? await o.admit({ ...setupOf(p, rec.services), leased: leased() }) : r1; // review 7: leased users are not contamination
      if (!live()) return;
      set(r.problems.length ? 'problems' : 'admitted', [...new Set(r.problems.map((x) => x.code))], r);
      send(r.problems.length ? NO_ADMISSION : r.admission);
    } catch { set('unavailable', [linux ? 'linux-unsupported' : 'unavailable']); } finally { if (!sent) send(NO_ADMISSION); } // code review 8: a transient failure fails closed
  }
  const enqueue = (fn: () => Promise<void>) => { const run = chain.then(fn, fn); chain = run.catch(() => undefined); return run; };
  // review 11: coalesced only while still queued; once a run starts, a new recheck queues its own (re-review 3)
  const recheck = () => (pending ??= enqueue(() => { pending = null; return admitNow(gen); }));
  const contracts = () => ({ author: o.readContract(CONTRACT_IDS.author), reviewer: o.readContract(CONTRACT_IDS.reviewer) });
  /** Review L1: an installed pair counts only while its executable is the pinned, root-owned, securely placed file. */
  const usable = (p: Pair) => { const e = parseExe(p.exe); const i = e ? o.inspect(e.path) : null; return !!e && !!i && i.rootOwned && i.sha === e.sha && o.secure(e.path); };
  const factsReason = (): string | null => {
    if (!sup) return 'no-supervisor';
    if (!plan?.ok) return 'plan-failed'; // re-review 6
    if (!split(plan)) return 'config-changed'; // code review 3: re-checked at every use
    if (!last || last.problems.length) return 'not-admitted';
    const c = contracts();
    return c.author && c.reviewer ? null : 'no-contract';
  };
  const status = async () => ({ state, problems, preview: true as const, factsReason: factsReason(), commands: plan?.ok ? plan.commands : null }); // review 13
  return {
    async ready() { gen++; const g = gen; last = null; o.send(NO_ADMISSION); await enqueue(() => admitNow(g)); },
    recheck,
    status,
    async baseline(): Promise<{ status: 'ok'; value: unknown } | { status: 'refused'; code: string } | { status: 'locked'; locks: string[] } | { status: 'cancelled' }> {
      if (busy) return { status: 'refused', code: 'busy' };
      if (o.now() < cooldownUntil) return { status: 'refused', code: 'cooldown' };
      busy = true;
      try {
        const p = await o.plan();
        if (!p.ok) return { status: 'refused', code: p.code };
        if (!o.launcherPresent()) return { status: 'refused', code: 'needs-setup' };
        if (readRecord(o.dataDir) !== null) return { status: 'refused', code: 'baseline-exists' };
        const changed = installed(p);
        if (changed) return { status: 'refused', code: changed };
        const got = await o.probeLabels(p.principals);
        const labels = got ? [...new Set(got)].sort() : null;
        if (!labels || !validLabels(labels)) return { status: 'refused', code: 'baseline-unclean' };
        // review 4: the probe output is trusted only once a full admission with the candidate passes (launcher hash, contamination)
        const r = await o.admit({ ...setupOf(p, labels), leased: leased() });
        if (r.problems.length) return { status: 'locked', locks: [...new Set(r.problems.map((x) => x.code))] };
        const dialog = baselineDialog(labels);
        if (!dialog) return { status: 'refused', code: 'oversize' };
        const opened = o.now();
        if (!(await o.confirm(dialog)) || o.now() - opened < 750) { cooldownUntil = o.now() + 10_000; return { status: 'cancelled' }; }
        if (!writeRecord(o.dataDir, labels)) return { status: 'refused', code: 'baseline-exists' };
        await enqueue(() => admitNow(gen)); // code review 2: a fresh admission after the record exists, never a run that began before it
        return { status: 'ok', value: await status() };
      } finally { busy = false; }
    },
    facts(): ApprovalFacts | null {
      if (factsReason() !== null || !last || !plan?.ok) return null;
      const s = split(plan);
      if (!s) return null;
      const c = contracts();
      return { principals: last.admitted, contracts: { author: contractLineDigest(c.author!.line), reviewer: contractLineDigest(c.reviewer!.line), check: infraDigest(s.text) },
        managed: o.managed(), root: MISSION_ROOT, caps: { ...CAPS }, checks: [...s.pairs.values()].filter(usable) };
    },
    /** XAIBO-PROD-651 (review H2): the lines a run's checks still need and ONE idempotent install of a complete draft (the base draft,
     *  the run's pairs first, then other installed pairs while within the launcher's caps); shown only, never run. */
    checkDraft(checks: Check[]): { missing: string[]; problems: { index: number; code: string }[]; command: string | null; draftPath: string | null } {
      const none = (problems: { index: number; code: string }[]) => ({ missing: [] as string[], problems, command: null, draftPath: null });
      if (!plan?.ok) return none([{ index: -1, code: plan ? plan.code : 'unavailable' }]);
      const have = split(plan)?.pairs ?? new Map<string, Pair>();
      const problems: { index: number; code: string }[] = [];
      const want: Pair[] = [];
      const seenPath = new Map<string, ReturnType<Inspect>>(); // security review L3: each resolved file inspected once per call
      checks.forEach((k, index) => {
        const bad = installProblem(k);
        if (bad) { problems.push({ index, code: bad }); return; }
        const real = o.resolve(k.executable);
        if (real && !seenPath.has(real)) seenPath.set(real, o.inspect(real));
        const i = real ? seenPath.get(real) ?? null : null;
        if (!real || !i) { problems.push({ index, code: 'not-found' }); return; }
        if (!i.rootOwned || !o.secure(real)) { problems.push({ index, code: 'not-secure' }); return; }
        want.push(checkPair(k, real, i.sha));
      });
      if (problems.length) return none(problems);
      const present = new Set([...have.values()].flatMap((p) => [p.exe, p.cmd]));
      const missing = [...new Set(want.flatMap((p) => [p.exe, p.cmd]))].filter((l) => !present.has(l));
      if (!missing.length) return none([]);
      const base = plan.configDraft;
      const count = (pre: string) => base.split('\n').filter((l) => l.startsWith(pre)).length;
      let exes = count('check-exe\t'), cmds = count('check-cmd\t'), bytes = Buffer.byteLength(base);
      const out: string[] = [], seen = new Set<string>(), ids = new Map<string, string>(); // id -> the line written under it
      const add = (p: Pair) => {
        // code review M1: never a second line under an id (after a tool upgrade the run's new exe line wins; pairs bound to the old one drop)
        if ([p.exe, p.cmd].some((l) => { const id = l.split('\t')[1]!; return ids.has(id) && ids.get(id) !== l; })) return false;
        const fresh = [p.exe, p.cmd].filter((l) => !seen.has(l));
        const dx = fresh.filter((l) => l.startsWith('check-exe\t')).length, dc = fresh.length - dx, db = fresh.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0);
        if (exes + dx > CHECK_CAPS.exes || cmds + dc > CHECK_CAPS.cmds || bytes + db > CHECK_CAPS.bytes) return false;
        for (const l of fresh) { seen.add(l); ids.set(l.split('\t')[1]!, l); out.push(l); }
        exes += dx; cmds += dc; bytes += db;
        return true;
      };
      for (const p of want) if (!add(p)) return none([{ index: -1, code: 'capacity' }]);
      for (const p of have.values()) add(p); // other installed lines while room remains; the rest are pruned
      const text = base + out.join('\n') + '\n';
      // security review L3: named by its content, so the shown command installs exactly the lines shown
      const draftPath = path.join(o.dataDir, 'missions', 'mission-exec.conf.checks.' + sha(text).slice(0, 16) + '.draft');
      if (draftPath.includes("'")) return none([{ index: -1, code: 'unquotable' }]);
      try { privateDir(path.dirname(draftPath)); atomicWrite(draftPath, text, 0o600); } catch { return none([{ index: -1, code: 'unavailable' }]); }
      try { // re-review L-B: only the draft just shown stays
        for (const n of readdirSync(path.dirname(draftPath))) if (/^mission-exec\.conf\.checks\.[0-9a-f]{16}\.draft$/.test(n) && n !== path.basename(draftPath)) rmSync(path.join(path.dirname(draftPath), n), { force: true });
      } catch { /* a left-over draft is harmless */ }
      return { missing, problems: [], command: "sudo install -o root -g wheel -m 0644 '" + draftPath + "' '" + CONFIG_PATH + "'", draftPath };
    },
  };
}
export type Provision = ReturnType<typeof createProvision>;
