// XAIBO-PROD-638 (V1M-T07; plan v1-M, design .handoff/v1m-t07-design.md and its security review, all fixes adopted): the
// pinned Claude Code 2.1.332 author contract (S18 case 8a). The launcher builds the argv from the root-owned config and renders
// the claimed paths into the inline settings; main checks the worktree and the machine just before launch, binds everything into a
// contract digest, sends the prompt once on stdin and watches the stream. The monitor only detects: the permission engine and the
// exclusive OS user prevent, and the post-exit content diff (T09/T10) is the authority. Claude-side behaviour (rule syntax, case,
// symlinks, memory imports, settings loading, stdin delivery) is a T17 live case, never reported verified here.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { PROTECTED_DIRS } from '../../service/missions/scheduler.ts';
import { createAccountant, type LaunchUsage } from '../../service/missions/ingestion.ts';
import type { ModelList } from '../../service/usage/models.ts';
import type { Held, HoldOptions } from '../../service/spawn.ts';

export const CLAUDE_VERSION = '2.1.332';
export const AUTHOR_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];
/** Exactly the S18 environment (review L4). */
export const AUTHOR_ENV = ['DISABLE_AUTOUPDATER=1', 'DISABLE_TELEMETRY=1', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1'];
export const MAX_CLAIMS = 512;
/** XAIBO-PROD-653 (V1M-T15h): the contract ids in the root-owned config (provision.ts writes them; the loop binds and launches with them). */
export const CONTRACT_IDS = { author: 'claude-author', reviewer: 'claude-reviewer' } as const;
/** Code review F10: the whole managed folder (settings, settings.d, managed memory, managed MCP) and the managed preferences. */
export const MANAGED = ['/Library/Application Support/ClaudeCode', '/Library/Managed Preferences/com.anthropic.claudecode.plist'];

export const SECRETS = ['.env', '.env.*', '**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/*.p12', '**/*.pfx', '**/id_rsa*', '**/id_ed25519*', '**/id_ecdsa*',
  '**/.npmrc', '**/.netrc', '**/.pypirc', '**/.git-credentials', '.aws/**', '**/.aws/**', '.git', '.git/**'];
const CONTROL_FILES = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md', 'GEMINI.md', '.cursorrules', '.mcp.json', '.gitattributes', '.gitmodules', '.gitignore', '.envrc', 'CODEOWNERS'];
/** Review H3: every rule in both the "./" form and the bare form (T4 v2). */
const both = (tool: string, p: string) => [tool + '(./' + p + ')', tool + '(' + p + ')'];
export const DENY = [
  ...SECRETS.flatMap((p) => both('Read', p)),
  ...['Edit', 'Write'].flatMap((t) => [...PROTECTED_DIRS.flatMap((d) => [...both(t, d + '/**'), ...both(t, '**/' + d + '/**')]),
    ...CONTROL_FILES.flatMap((f) => [...both(t, f), ...both(t, '**/' + f)])]),
];
/** Review H1/H2: inline settings; one SessionStart hook proves they loaded; {claimed-rules} is rendered by the launcher. */
export const SETTINGS_TEMPLATE = JSON.stringify({ permissions: { allow: ['Read(./**)'], deny: DENY }, hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: '/usr/bin/true' }] }] } })
  .replaceAll('"Read(./**)"]', () => '"Read(./**)"{claimed-rules}]'); // occurs once

/** V1M-T08: the S18 case 8c reviewer contract (defined here so bindLaunch can bind either role; review.ts re-exports it). */
export const REVIEW_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['head', 'verdict', 'findings'],
  properties: {
    head: { type: 'string', pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' },
    verdict: { type: 'string', enum: ['approve', 'request_changes'] },
    findings: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['file', 'summary'],
      properties: { file: { type: 'string', maxLength: 256 }, summary: { type: 'string', maxLength: 300 } } } },
  },
};
export const REVIEW_SETTINGS_TEMPLATE = JSON.stringify({ permissions: { allow: ['Read(./**)'], deny: DENY.filter((r) => r.startsWith('Read(')) },
  hooks: { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: '/usr/bin/true' }] }] } });
export const REVIEWER_TOOLS = ['Read', 'Glob', 'Grep'];
export function reviewerArgs(capUsd: string): string[] {
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(capUsd)) throw new Error('review: invalid budget cap');
  return ['-p', '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--session-id', '{session}', '--permission-mode', 'dontAsk',
    '--setting-sources', 'local', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', REVIEWER_TOOLS.join(','), '--settings', REVIEW_SETTINGS_TEMPLATE,
    '--json-schema', JSON.stringify(REVIEW_SCHEMA), '--max-budget-usd', capUsd];
}

/** The contract line's arguments for setup.ts launcherConfig (D-M-06 decision 8: the launcher builds the argv). */
export function authorArgs(capUsd: string): string[] {
  if (!/^\d{1,4}(\.\d{1,2})?$/.test(capUsd)) throw new Error('claude: invalid budget cap');
  return ['-p', '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--session-id', '{session}', '--permission-mode', 'dontAsk',
    '--setting-sources', 'local', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--tools', AUTHOR_TOOLS.join(','), '--settings', SETTINGS_TEMPLATE,
    '--max-budget-usd', capUsd];
}

/** The launcher's allowlist (mission-exec.c valid_claim): anything else is refused there, so the scheduler parks it.
 *  ponytail: no escaping rule is qualified for other characters; widen only after a T17 live case. */
export function claimable(p: unknown): p is string {
  return typeof p === 'string' && p.length > 0 && p.length <= 512 && /^[A-Za-z0-9._/-]+$/.test(p) && !p.startsWith('/') && !p.startsWith('-') && !p.endsWith('/')
    && !p.includes('//') && p.split('/').every((s) => s !== '.' && s !== '..')
    && p.includes('/'); // code review F2: a rule without a slash matches at any depth (gitignore semantics); T17 qualifies anchoring
}

/** The exact settings text the launcher renders for these paths (mission-exec.c render_rules), or null when it would refuse. */
export function renderSettings(paths: string[]): string | null {
  if (paths.length > MAX_CLAIMS || !paths.every(claimable)) return null;
  const rules = paths.map((p) => ',"Edit(' + p + ')","Write(' + p + ')"').join('');
  return SETTINGS_TEMPLATE.replaceAll('{claimed-rules}', () => rules); // occurs once
}

const MEMORY = new Set(['claude.md', 'claude.local.md']);
const IMPORT = /(^|\s)@[^\s]/m;
const MAX_WALK = 200_000;

/** Pre-launch refusals (reviews H4/H5/M2, code review F4): local settings or a .claude link; a memory file above the worktree; any
 *  symlink or nested repository; any memory file (CLAUDE.md, CLAUDE.local.md, any .md under a .claude folder) with an @import. */
export function worktreeProblems(wt: string): string | null {
  const st = (p: string) => { try { return lstatSync(p); } catch { return null; } };
  const dot = st(path.join(wt, '.claude'));
  if (dot && (dot.isSymbolicLink() || !dot.isDirectory())) return 'local-settings';
  if (st(path.join(wt, '.claude', 'settings.local.json'))) return 'local-settings';
  for (let d = path.dirname(wt); ; d = path.dirname(d)) {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { /* an unreadable ancestor holds nothing the user could read either */ }
    if (names.some((n) => MEMORY.has(n.normalize('NFC').toLowerCase()))) return 'memory-ancestor';
    if (st(path.join(d, '.claude', 'CLAUDE.md')) || st(path.join(d, '.claude', 'rules'))) return 'memory-ancestor'; // re-review R5
    if (d === path.dirname(d)) break;
  }
  const stack: { dir: string; inClaude: boolean }[] = [{ dir: wt, inClaude: false }];
  let seen = 0;
  while (stack.length) {
    const { dir, inClaude } = stack.pop()!;
    let names: string[];
    try { names = readdirSync(dir); } catch { return 'unreadable'; }
    for (const n of names) {
      if (++seen > MAX_WALK) return 'worktree-too-large';
      const p = path.join(dir, n);
      const s = st(p);
      if (!s) return 'unreadable';
      if (s.isSymbolicLink()) return 'worktree-symlink';
      const lower = n.normalize('NFC').toLowerCase(); // re-review R4: the disk ignores case, so names are compared folded
      if (lower === '.git') { if (dir === wt && n === '.git') continue; return 'nested-git'; }
      if (lower === '.claude' && n !== '.claude') return 'local-settings'; // another spelling of .claude: ambiguous, refused
      if (s.isDirectory()) { stack.push({ dir: p, inClaude: inClaude || lower === '.claude' }); continue; }
      if (MEMORY.has(lower) || (inClaude && lower.endsWith('.md'))) {
        if (s.size > 1 << 20) return 'memory-import';
        if (IMPORT.test(readFileSync(p, 'utf8'))) return 'memory-import';
      }
    }
  }
  return null;
}

/** Review M1 / code review F10: 'none', or a digest of every present managed source, folders walked recursively (links by target). */
export function managedState(files: readonly string[] = MANAGED): string {
  const h = createHash('sha256');
  let any = false;
  const add = (p: string) => {
    let s;
    try { s = lstatSync(p); } catch { return; }
    h.update('\0' + p + '\0');
    if (s.isSymbolicLink()) { try { h.update('link:' + readlinkSync(p)); } catch { h.update('?'); } return; }
    if (s.isDirectory()) { let names: string[] = []; try { names = readdirSync(p).sort(); } catch { h.update('?'); } for (const n of names) add(path.join(p, n)); return; }
    try { h.update(readFileSync(p)); } catch { h.update('?'); }
  };
  for (const f of files) { try { lstatSync(f); any = true; } catch { continue; } add(f); }
  return any ? h.digest('hex') : 'none';
}

export interface DigestFields {
  agent: string; version: string; exeRealpath: string; exeSha: string; launcherSha: string; configSha: string; contractLine: string; envLines: string[];
  settingsRendered: string; claimedPaths: string[]; promptSha: string; cwd: string; worktreeId: string; base: string; head: string; principal: string;
  leaseId: string; attemptId: string; session: string; scopeSha: string; managedSha: string;
}
/** Review M3: everything bound at launch, canonical (sorted keys), recomputed from sources re-read at launch. */
const DIGEST_KEYS = ['agent', 'attemptId', 'base', 'claimedPaths', 'configSha', 'contractLine', 'cwd', 'envLines', 'exeRealpath', 'exeSha', 'head', 'launcherSha', 'leaseId',
  'managedSha', 'principal', 'promptSha', 'scopeSha', 'session', 'settingsRendered', 'version', 'worktreeId'];
export function contractDigest(f: DigestFields): string {
  // code review F11 / re-review R1: exactly the known keys, each non-empty (arrays of strings may be empty)
  if (Object.keys(f).sort().join() !== DIGEST_KEYS.join()) throw new Error('claude: digest fields are not the contract set');
  for (const v of Object.values(f)) if (!(typeof v === 'string' ? v.length > 0 : Array.isArray(v) && v.every((x) => typeof x === 'string'))) throw new Error('claude: incomplete digest fields');
  const sorted = Object.fromEntries(Object.keys(f).sort().map((k) => [k, f[k as keyof DigestFields]]));
  return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
}

/** The contract line and its env lines as the root-owned config holds them now (re-read at launch), with the whole file's digest. */
export function readContract(configPath: string, id: string): { line: string; envLines: string[]; configSha: string; exe: string; exeSha: string; template: string | null } | null {
  let text: string;
  try { text = readFileSync(configPath, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  const line = lines.find((l) => l.split('\t')[0] === 'contract' && l.split('\t')[1] === id);
  if (!line) return null;
  const f = line.split('\t');
  const at = f.indexOf('--settings');
  return { line, envLines: lines.filter((l) => l.startsWith('env\t' + id + '\t')).map((l) => l.split('\t')[2]!), configSha: createHash('sha256').update(text).digest('hex'), exe: f[3]!, exeSha: f[2]!,
    template: at > 3 ? f[at + 1] ?? null : null };
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
/** V1M-T15b (D-M-12): what the owner grants for a role: the digest of its contract line in the root-owned config. */
export const contractLineDigest = (line: string): string => sha256(line);
/** Re-review R2 (caller contract, T08): head comes from the worktree itself (rev-parse HEAD) and principal from the lease, never from the
 *  intent being checked; the rest from the attempt row and its persisted scope. */
export interface Binding { worktreeId: string; base: string; head: string; principal: string; leaseId: string; attemptId: string; session: string; scopeSha: string }
export interface BindOptions { configPath: string; launcherPath: string; managedFiles?: readonly string[]; approvedManaged: string; contract: string; cwd: string; paths: string[]; prompt: string; binding: Binding; role?: 'author' | 'reviewer' }
/** Code review F1/F3: the digest recomputed from the sources as they are now (worktree, root config and its settings template,
 *  executable, launcher, managed settings); any change is a refusal before launch. The caller records the same digest in the intent. */
export function bindLaunch(o: BindOptions): { ok: true; digest: string; fields: DigestFields } | { ok: false; code: string } {
  const p = worktreeProblems(o.cwd);
  if (p) return { ok: false, code: p };
  const rc = readContract(o.configPath, o.contract);
  const reviewer = o.role === 'reviewer'; // V1M-T08: each role binds its own qualified contract line
  if (!rc || rc.template !== (reviewer ? REVIEW_SETTINGS_TEMPLATE : SETTINGS_TEMPLATE)) return { ok: false, code: 'contract-changed' };
  // re-review R3: the whole line and its environment are the qualified contract, not only the settings template
  const args = rc.line.split('\t').slice(4);
  let want: string[];
  try { want = (reviewer ? reviewerArgs : authorArgs)(args[args.length - 1] ?? ''); } catch { return { ok: false, code: 'contract-changed' }; }
  if (args.join('\0') !== want.join('\0') || rc.envLines.join('\0') !== AUTHOR_ENV.join('\0')) return { ok: false, code: 'contract-changed' };
  const settings = reviewer ? (o.paths.length ? null : REVIEW_SETTINGS_TEMPLATE) : renderSettings(o.paths);
  if (settings === null) return { ok: false, code: 'paths' };
  let exeRealpath: string, exeSha: string, launcherSha: string;
  try { exeRealpath = realpathSync(rc.exe); exeSha = sha256(readFileSync(exeRealpath)); } catch { return { ok: false, code: 'exe-changed' }; }
  if (exeSha !== rc.exeSha) return { ok: false, code: 'exe-changed' };
  try { launcherSha = sha256(readFileSync(o.launcherPath)); } catch { return { ok: false, code: 'launcher' }; }
  const managedSha = managedState(o.managedFiles ?? MANAGED);
  if (managedSha !== o.approvedManaged) return { ok: false, code: 'managed-settings' };
  const fields: DigestFields = { agent: 'claude-code', version: CLAUDE_VERSION, exeRealpath, exeSha, launcherSha, configSha: rc.configSha, contractLine: rc.line, envLines: rc.envLines,
    settingsRendered: settings, claimedPaths: o.paths, promptSha: sha256(o.prompt), cwd: o.cwd, ...o.binding, managedSha };
  return { ok: true, digest: contractDigest(fields), fields };
}

export type Stop = { stop: string };
type Rec = Record<string, unknown>;
const obj = (x: unknown): Rec => (x && typeof x === 'object' && !Array.isArray(x) ? x as Rec : {});
const RESULT: Record<string, string> = { success: 'ended-unverified', error_max_turns: 'limit-turns', error_max_budget_usd: 'limit-budget', error_during_execution: 'error' };

/** Review M5: the stream must match the contract line by line; the first deviation is the stop reason. */
export function createMonitor(o: { session: string; cwd: string; writePaths: string[]; apiKeySource?: string; agents?: string[]; skills?: string[]; tools?: string[] }) {
  let init = false, hook = false, native: string | null = null, isError = false, hints = 0, result: Rec | null = null;
  // XAIBO-PROD-672 (D-M-38 item 4): the proof hook (matcher startup) gives one hook_started and one hook_response; anything else stops
  const hookKinds = new Set<string>();
  const same = (x: unknown, want: string[] = []) => x === undefined || (Array.isArray(x) && [...x].map(String).sort().join() === [...want].sort().join());
  const allowed = new Set(o.writePaths.map((p) => o.cwd + '/' + p));
  const empty = (x: unknown) => x === undefined || (Array.isArray(x) && x.length === 0);
  const roleTools = o.tools ?? AUTHOR_TOOLS;
  const tools = [...roleTools].sort().join();
  return {
    line(s: string): Stop | null {
      let e: Rec;
      try { e = obj(JSON.parse(s)); } catch { return { stop: 'stream' }; }
      if (result) return { stop: 'stream' }; // V1M-T08 review H2: exactly one result, and nothing after it
      if (e.type === 'system') {
        if (e.subtype === 'init') {
          const t = Array.isArray(e.tools) ? [...e.tools as unknown[]].map(String).sort().join() : '';
          if (e.session_id !== o.session || e.cwd !== o.cwd || e.permissionMode !== 'dontAsk' || e.claude_code_version !== CLAUDE_VERSION || t !== tools
            || !Array.isArray(e.mcp_servers) || e.mcp_servers.length || !empty(e.plugins) || !same(e.agents, o.agents) || !same(e.skills, o.skills) // code review F5
            || (e.output_style !== undefined && e.output_style !== 'default')
            || (o.apiKeySource !== undefined && e.apiKeySource !== o.apiKeySource)) return { stop: 'contract-mismatch' };
          init = true;
          return null;
        }
        if (typeof e.subtype === 'string' && e.subtype.startsWith('hook')) {
          const name = String(e.hook_event_name ?? e.hook_event ?? e.hook_name ?? '').split(':')[0]; // code review F6: "SessionStart:startup"
          if (name !== 'SessionStart' || (e.subtype !== 'hook_started' && e.subtype !== 'hook_response') || hookKinds.has(e.subtype)) return { stop: 'foreign-hook' };
          hookKinds.add(e.subtype);
          if (e.subtype === 'hook_response') hook = true; // review 3: the proof is the hook having run
          return null;
        }
        return e.subtype === 'compact_boundary' ? null : { stop: 'unexpected' };
      }
      if (e.type === 'assistant') {
        for (const c of Array.isArray(obj(e.message).content) ? obj(e.message).content as unknown[] : []) {
          const u = obj(c);
          if (u.type !== 'tool_use') continue;
          if (!init || !hook) return { stop: 'settings-not-loaded' };
          if (!roleTools.includes(String(u.name))) return { stop: 'foreign-tool' };
          if (u.name === 'Edit' || u.name === 'Write') {
            const fp = obj(u.input).file_path;
            if (typeof fp !== 'string' || !allowed.has(fp) || path.normalize(fp) !== fp) return { stop: 'unclaimed-write' };
          }
        }
        return null;
      }
      if (e.type === 'user') {
        for (const c of Array.isArray(obj(e.message).content) ? obj(e.message).content as unknown[] : []) {
          const u = obj(c);
          // code review F8: only result.permission_denials is the authority; a matching error text is a hint, kept for the audit
          if (u.type === 'tool_result' && u.is_error === true && /permission|denied/i.test(typeof u.content === 'string' ? u.content : JSON.stringify(u.content ?? ''))) hints++;
        }
        return null;
      }
      if (e.type === 'result') {
        if (!init || !hook) return { stop: 'settings-not-loaded' }; // V1M-T08 code review M-5: no result before the contract was confirmed
        if (Array.isArray(e.permission_denials) && e.permission_denials.length) return { stop: 'denied' }; // review L3: the authority
        native = String(e.subtype ?? '?');
        isError = e.is_error === true;
        result = e;
        return null;
      }
      return { stop: 'unexpected' };
    },
    overflow: (): Stop => ({ stop: 'stream' }),
    get hints() { return hints; },
    /** The single result event, kept for verdict validation (review.ts validateVerdict). */
    result: (): Rec | null => result,
    /** The terminal state from the native result and the exit (S18 ingest mapping); never "verified". */
    end(exit: { code: number | null; signal: string | null }): { terminal: string; native: string | null } {
      const bad = exit.code !== 0 || exit.signal !== null;
      if (native === null) return { terminal: bad ? 'crashed' : 'unknown', native: null };
      let t = Object.hasOwn(RESULT, native) ? RESULT[native]! : 'unknown';
      if (isError && (t === 'ended-unverified' || t === 'unknown')) t = 'error';
      if (t === 'ended-unverified' && bad) t = 'crashed';
      return { terminal: t, native };
    },
  };
}

interface LaunchSupervisor {
  launch(id: string, c: { contract: string; cwd: string; session?: string; paths: string[]; onLine: (l: string) => void; onOverflow?: () => void; onPartial?: () => void; onExit: HoldOptions['onExit'] }): { ok: true; value: { held: Held } } | { ok: false; code: string };
  stop(id: string, reason: string): Promise<unknown>;
}
/** Code review F1/F9 and review M6: bind first (nothing launches when the digest differs from the intent's), build the monitor from the
 *  same paths, launch, send the prompt once and close stdin; the first monitor stop stops the lease. ponytail: a write that fails
 *  after write() returned (EPIPE later) is not seen here; T10's transcript promptSha comparison is the backstop (code review F12). */
export function startAuthor(o: BindOptions & { supervisor: LaunchSupervisor; intentDigest: string; expectContract?: string; apiKeySource?: string; agents?: string[]; skills?: string[]; table: ModelList;
  /** V1M-T11 review L4: per-launch turn and time limits from the observed stream (service limits.ts createLimitGuard). */
  guard?: { line(l: string): string | null; tick(): string | null };
  /** XAIBO-PROD-663 (V1M-T17a3): the R1-R5 detector and the store decision for a finding (a stop reason, or null for no stop). */
  findings?: { line(l: string): string | null; tick(): string | null };
  onFinding?: (rule: string) => Promise<string | null>;
  onStop: (why: string) => void;
  onEnd: (e: { terminal: string; native: string | null; hints: number; stopped: boolean; stopReason: string | null; result: Record<string, unknown> | null; exit: { code: number | null; signal: string | null }; usage: LaunchUsage }) => void }) {
  const b = bindLaunch(o);
  if (!b.ok) return b;
  if (b.digest !== o.intentDigest) return { ok: false as const, code: 'contract-changed' };
  // V1M-T15b (D-M-12): the contract line read now is the one the owner granted
  if (o.expectContract !== undefined && contractLineDigest(b.fields.contractLine) !== o.expectContract) return { ok: false as const, code: 'contract-changed' };
  const monitor = createMonitor({ session: o.binding.session, cwd: o.cwd, writePaths: o.paths, ...(o.role === 'reviewer' ? { tools: REVIEWER_TOOLS } : {}), ...(o.apiKeySource ? { apiKeySource: o.apiKeySource } : {}),
    ...(o.agents ? { agents: o.agents } : {}), ...(o.skills ? { skills: o.skills } : {}) }); // re-review R6
  // V1M-T10 review M8: the accountant sees every line of the bound stream, including lines after a monitor stop and overflow events
  const accountant = createAccountant({ session: o.binding.session, cwd: o.cwd, table: o.table });
  let stopped = false, stopReason: string | null = null;
  let ticker: NodeJS.Timeout | null = null;
  let exited = false;
  // XAIBO-PROD-663 (review H1): a later stop replaces 'finding-retry' (reported again, the supervisor is not stopped twice), so a
  // denial, a write outside the claim or an ambiguous count is never hidden behind a quiet retry
  const stop = (why: string) => {
    // code review N7: lines from the dying process (a last turn, a line after the result, an unreadable line) can replace it too: errs to stopping
    if (stopped) { if (stopReason === 'finding-retry' && why !== 'finding-retry' && !exited) { stopReason = why; o.onStop(why); } return; }
    stopped = true; stopReason = why; o.onStop(why); void o.supervisor.stop(o.binding.leaseId, why);
  };
  // review L6: no detector input once stopped; a decision that arrives after exit is ignored
  const found = (rule: string | null) => { if (!rule || stopped || exited || !o.onFinding) return; void o.onFinding(rule).then((why) => { if (why && !exited) stop(why); }, () => {}); };
  const r = o.supervisor.launch(o.binding.leaseId, { contract: o.contract, cwd: o.cwd, session: o.binding.session, paths: o.paths,
    onLine: (l) => { accountant.line(l); const g = o.guard?.line(l); if (g) stop(g); const v = monitor.line(l); if (v) stop(v.stop); if (!stopped && o.findings) found(o.findings.line(l)); },
    onOverflow: () => { accountant.overflow(); stop(monitor.overflow().stop); },
    onPartial: () => accountant.partial(),
    onExit: (code, signal) => { exited = true; if (ticker) clearInterval(ticker); o.onEnd({ ...monitor.end({ code, signal }), hints: monitor.hints, stopped, stopReason, result: monitor.result(), exit: { code, signal }, usage: accountant.finish() }); } }); // V1M-T08 review H2
  if (!r.ok) return r;
  if (o.guard || o.findings) ticker = setInterval(() => { const t = o.guard?.tick(); if (t) stop(t); if (!stopped && o.findings) found(o.findings.tick()); }, 1_000);
  if (!r.value.held.write(o.prompt)) stop('prompt');
  r.value.held.end();
  return { ok: true as const, value: { held: r.value.held, live: () => accountant.peek() } };
}
