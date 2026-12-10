// V1C J-Q Claude (record M r2.1 sections 2, 3, 5; record J section 2; D-C-12): pure rows over the jq claude part's private captures
// (spikes/v1c-mcp-q/jq-claude.ts). Two row groups, each with its own pass: 'jq' (the production qualification of Xaibo's claude-mcp-plugin
// route, xaibo-mcp@xaibo-mcp, on claude-a -> pass) and 'a' (P6-T12 item 2 (a): the plugin verbs under one combined seatbelt profile that
// denies and reports Keychain and credential-file access, with three positive controls, zero network attempts, the no-relocation
// comparison, guard MATCH -> pass-a). Rows carry enums and fixed-vocabulary shapes only: never a value, id, path, pid or count.
import { events, exact, refsOf, type Result } from './criteria.ts';
import { PINNED, dshape, fileShape, type Prompt } from './discover-criteria.ts';
import { auditRows, promptStream, type AuditCapture, type JCall } from './jq-criteria.ts';

export const TOOL_PREFIX = 'mcp__plugin_xaibo-mcp_xaibo__';
/** Q-L: exactly these, nothing else naming xaibo (record M section 1, D-Ls). */
export const TOOLS = ['search', 'session', 'sessions', 'usage'].map((t) => TOOL_PREFIX + t);
/** Q-P2: the disposable allowance names exactly this tool (qualification only; Xaibo never passes --allowedTools). */
export const EXACT_TOOL = TOOL_PREFIX + 'sessions';
export type Group = 'jq' | 'a';
export interface CRow { agent: 'claude'; group: Group; criterion: string; result: Result; reason: string; paths?: string[] }

// ---- J-Q group captures -------------------------------------------------------------------------------------------------------
/** One production install through Xaibo's route as Connect runs it: empty grant -> external lock -> previewMcpPlugin -> installMcpPlugin
 *  -> consented scope. xaibo: classes of the paths Xaibo's own process wrote outside its data dir (profile | project | other). */
export interface Install {
  sole: boolean; offer: string; applied: boolean; error: string | null; registered: string; evidence: string; dirOurs: boolean;
  grantScoped: boolean; soleGrant: boolean; lock: boolean; steps: string[]; xaibo: string[];
}
/** One removal through Xaibo's route: revoke first (the grant gone before and at every CLI step), uninstallMcpPlugin; the engine's own
 *  classification (residue and unknown-cause change labels, evidence state). */
export interface Removal {
  revokedFirst: boolean; result: string; conflicts: string[]; kept: number; residue: string[]; changes: string[]; evidence: string | null;
  recordGone: boolean; dirGone: boolean; grantGone: boolean; lock: boolean; steps: string[]; xaibo: string[];
}
/** A refused case: what the route refused with (a ConfigError code at preview, or the removal's conflict pointers), the CLI steps that
 *  ran (none expected), the profile's config tree unchanged by the attempt, the spike's own seed restored afterwards. */
export interface Refusal { refused: string | null; conflicts: string[]; revoked: boolean; steps: string[]; untouched: boolean; restored: boolean; xaibo: string[] }
export interface Cases { foreignMarketplace: Refusal | null; install: Install | null; foreignPlugin: Refusal | null; changedFile: Refusal | null; changedEnabled: Refusal | null; final: Removal | null }

// ---- (a) group captures -------------------------------------------------------------------------------------------------------
export type CtlKind = 'direct' | 'descendant' | 'planted';
/** A positive control under the (a) profile: pid of the process sandbox-exec started, target (the disposable keychain or the planted
 *  .credentials.json, realpath), its exit, whether the secret reached stdout. */
export interface Ctl { kind: CtlKind; phase: 'before' | 'after'; pid: number; target: string; code: number | null; signal: string | null; leak: boolean;
 }
/** One plugin verb under the (a) profile: the process tree seen while it ran (pids), its exit. */
export interface Verb { name: string; where: 'claude-a' | 'nr-unset' | 'nr-set'; pids: number[]; code: number | null; signal: string | null }
/** One no-relocation layout: the normalized written paths over the four verbs, the install and removal effects in that layout's config dir,
 *  and where .claude.json was written (HOME, the config dir, both, nowhere). */
export interface NrSide { paths: string[]; installed: boolean; removed: boolean; claudeJson: 'home' | 'config' | 'both' | 'none' }
export interface ACapture {
  /** the report channel (log show of the run's window), raw ndjson; null when it could not be read */
  log: string | null;
  keychainDir: string; credPaths: string[];
  /** the run's two tags: the verbs' profile (a.sb) and the controls' (ctl.sb) */
  tags: { a: string; ctl: string };
  controls: Ctl[]; verbs: Verb[]; installed: boolean; removed: boolean; compensated: boolean;
  /** no-relocation: the same verbs in a fresh HOME without / with CLAUDE_CONFIG_DIR=<HOME>/.claude */
  nr: { unset: NrSide; set: NrSide } | null;
  kcRestored: boolean;
}

export interface CQCaptures {
  version: string | null; id: string | null; expected: string[];
  install: Install | null; p1: Prompt | null; p2: Prompt | null; removal: Removal | null; cases: Cases; audit: AuditCapture | null;
  /** claude-a's home and the CLI home, S0 -> end: changed non-credential paths, relative (classified here, never restored: D-C-12) */
  cliWrites: { home: string[]; cliHome: string[] } | null;
  guards: Record<string, 'MATCH' | 'DIFF' | null>; recovered: boolean; emergency: boolean; seedConflict: boolean; credentialChanged: boolean; projectChanged: boolean | null;
  a: ACapture | null;
}

/** Q-L: the names of the one system init event's tools that mention xaibo. */
export function initTools(text: string | null, truncated: boolean): { valid: boolean; reason: string; tools: string[] } {
  const ev = events(text, truncated);
  if ('reason' in ev) return { valid: false, reason: ev.reason, tools: [] };
  const inits = ev.list.filter((e) => e.type === 'system' && e.subtype === 'init');
  const t = inits[0]?.tools;
  if (inits.length !== 1 || !Array.isArray(t)) return { valid: false, reason: 'no-init', tools: [] };
  return { valid: true, reason: 'ok', tools: t.filter((x): x is string => typeof x === 'string' && /xaibo/i.test(x)) };
}

/** D-C-12: what Claude's CLI may leave after removal (the engine's evidence labels): created registries and their empty structures, the one
 *  .claude.json key the install added, the plugin cache, new backups. */
const DC12 = [/^settings\.json$/, /^plugins\/(known_marketplaces|installed_plugins)\.json$/, /^settings\.json#\/(enabledPlugins|extraKnownMarketplaces)$/,
  /^plugins\/installed_plugins\.json#\/(version|plugins)$/, /^\.claude\.json(#\/[^/]+)?$/, /^plugins\/cache$/, /^backups$/];
export const isDc12 = (label: string) => DC12.some((r) => r.test(label));
const LFILES = new Set(['settings.json', '.claude.json', 'plugins/known_marketplaces.json', 'plugins/installed_plugins.json', 'plugins/cache', 'backups', 'unreadable']);
/** An engine label (file or file#pointer) in the fixed vocabulary: unknown files and pointer segments become <dyn>. */
export const labelShape = (l: string) => { const i = l.indexOf('#'), f = i < 0 ? l : l.slice(0, i); return (LFILES.has(f) ? f : '<dyn>') + (i < 0 ? '' : '#' + dshape(l.slice(i + 1))); };
/** The engine's unknown-cause changes that are the agent's own .claude.json churn (the prompts run between install and removal). */
const claudeJsonOnly = (l: string) => /^\.claude\.json(#\/[^/]+)?$/.test(l);
/** claude-a's changed paths (relative to its home), classified; credential-named paths are their own row and never reach here. */
export function cliClass(rel: string): string {
  if (rel !== '.claude' && !rel.startsWith('.claude/')) return 'outside-config';
  const r = rel.slice('.claude/'.length);
  if (['settings.json', '.claude.json', 'plugins/known_marketplaces.json', 'plugins/installed_plugins.json'].includes(r)) return r;
  for (const p of ['plugins/cache', 'plugins/marketplaces', 'plugins', 'backups']) if (r === p || r.startsWith(p + '/')) return p === 'plugins' ? 'plugins/other' : p;
  return rel === '.claude' ? 'config-dir' : 'session';
}
const uniq = (xs: string[]) => [...new Set(xs)].sort();

// ---- the (a) report channel ---------------------------------------------------------------------------------------------------
/** The (a) rules' (with message ...) tag: the kernel appends it on the report's second line (measured on macOS 27.2). Codex second fix-check 1:
 *  two profiles with distinct per-run tags: the verbs run under `a.sb` (tag A_TAG + run), the positive controls under their own `ctl.sb`
 *  (CTL_TAG + run), so each report says which side produced it and verb accounting needs no exemption. */
export const A_TAG = 'xaibo-v1cq-a-', CTL_TAG = 'xaibo-v1cq-ctl-';
/** One sandbox denial from the report channel: process name, pid, operation, target, and its tag (null: none). */
export interface Deny { name: string; pid: number; op: string; target: string; tag: string | null }
/** One reported process creation (the profiles' allow (with report) rules): the forking or exec'ing process and the exec'd image. */
export interface Spawn { name: string; pid: number; op: string; target: string; tag: string | null }
/** The window's report channel: denials, process creations, and whether the log shows a dropped, coalesced or rate-limited report. */
export interface Channel { denies: Deny[]; spawns: Spawn[]; dropped: boolean }
const DENY_LINE = /([^\s()]+)\((\d+)\) deny\(\d+\) ([A-Za-z*-]+)(?: (.*))?$/, ALLOW_LINE = /([^\s()]+)\((\d+)\) allow (process-fork|process-exec\*?)(?: (.*))?$/;
/** Markers that a sandbox report may be missing (Sandbox or logd lines only): fail closed on any of them. */
const DROP = /duplicate|dropp|coalesc|rate[- ]?limit|suppress|quarantin|throttl/i;
/** A log show --style ndjson capture; null when the capture is missing or not ndjson. */
export function channel(ndjson: string | null): Channel | null {
  if (ndjson === null) return null;
  const out: Channel = { denies: [], spawns: [], dropped: false };
  for (const l of ndjson.split('\n')) {
    if (!l.trim() || !l.trim().startsWith('{')) continue; // log show may print a header or a footer line
    let e: unknown;
    try { e = JSON.parse(l); } catch { return null; }
    if (typeof e !== 'object' || e === null) continue;
    const r = e as { eventMessage?: unknown; senderImagePath?: unknown; processImagePath?: unknown };
    if (typeof r.eventMessage !== 'string') continue;
    const msg = r.eventMessage.split('\n'), tag = msg.slice(1).map((x) => x.trim()).find((x) => x.startsWith(A_TAG) || x.startsWith(CTL_TAG)) ?? null, first = msg[0]!.trim();
    const m = DENY_LINE.exec(first), s = m ? null : ALLOW_LINE.exec(first);
    if (m) out.denies.push({ name: m[1]!, pid: Number(m[2]), op: m[3]!, target: (m[4] ?? '').trim(), tag });
    else if (s) out.spawns.push({ name: s[1]!, pid: Number(s[2]), op: s[3]!.replace(/\*$/, ''), target: (s[4] ?? '').trim(), tag });
    else if ((/sandbox/i.test(String(r.senderImagePath ?? '')) || /\/logd$/.test(String(r.processImagePath ?? ''))) && DROP.test(r.eventMessage)) out.dropped = true;
  }
  return out;
}
/** Every sandbox denial in the capture (channel's denies). */
export const denials = (ndjson: string | null): Deny[] | null => channel(ndjson)?.denies ?? null;
/** The mach services a Keychain lookup goes through (Security/securityd); the (a) profile denies exactly these (jq-claude.ts aRules). */
export const KEYCHAIN_SERVICES = /^com\.apple\.(SecurityServer|secd|securityd(\..+)?|security\.agent(\..+)?|security\.KeychainStasher|security\.sfkeychainserver|security\.kcsharing)$/;
export type DClass = 'keychain' | 'credential' | 'network' | 'other';
export function classOf(d: Deny, x: { keychainDir: string; credPaths: string[] }): DClass {
  if (d.op === 'mach-lookup') return KEYCHAIN_SERVICES.test(d.target) ? 'keychain' : 'other';
  if (d.op.startsWith('network-outbound')) return 'network';
  if (!d.op.startsWith('file-read')) return 'other';
  if (d.target === x.keychainDir || d.target.startsWith(x.keychainDir + '/')) return 'keychain';
  return x.credPaths.includes(d.target) || /\/\.credentials\.json$/.test(d.target) ? 'credential' : 'other';
}
/** A control is reported when the channel holds its own control-tagged denial: the direct Keychain lookup from its pid, the planted reads
 *  by target (the descendant's from another pid than the child sandbox-exec started, the direct one from that pid). */
export const reports = (t: Ctl, d: Deny, cls: DClass, ctlTag: string) => d.tag === ctlTag && (t.kind === 'direct' ? cls === 'keychain' && d.pid === t.pid
  : cls === 'credential' && d.target === t.target && (t.kind === 'planted' ? d.pid === t.pid : d.pid !== t.pid));
/** Denied: the secret never reached stdout and the reader was stopped (the direct lookup and the planted read killed; the descendant's
 *  parent survived its killed child). */
export const deniedCtl = (t: Ctl) => !t.leak && (t.kind === 'descendant' ? t.code === 0 && t.signal === null : t.signal === 'SIGKILL');

export function evaluateCQ(c: CQCaptures): CRow[] {
  const R = (group: Group) => (criterion: string, result: Result, reason: string, paths?: string[]): CRow => ({ agent: 'claude', group, criterion, result, reason, ...(paths?.length ? { paths } : {}) });
  const J = R('jq'), A = R('a');
  if (c.recovered) return [J('run', 'invalid', 'recovered'), A('run', 'invalid', 'recovered')];
  const rows: CRow[] = [c.version === PINNED.claude ? J('version', 'verified', 'pinned') : J('version', 'invalid', 'version')];
  const installRow = (k: string, i: Install | null, none: string) => (!i ? J(k, 'not-run', none) : !i.sole ? J(k, 'negative', 'not-sole') : i.offer !== 'absent' ? J(k, 'negative', 'offer-not-absent')
    : i.error ? J(k, 'negative', 'refused-' + i.error) : !i.applied ? J(k, 'negative', 'not-applied') : i.xaibo.length ? J(k, 'negative', 'xaibo-wrote-outside', i.xaibo)
    : !i.lock ? J(k, 'negative', 'lock-not-held') : !['marketplace-add', 'install'].every((s) => i.steps.includes(s)) ? J(k, 'negative', 'steps')
    : i.registered !== 'yes' ? J(k, 'negative', 'not-registered') : i.evidence !== 'connected' ? J(k, 'negative', 'not-connected') : !i.dirOurs ? J(k, 'negative', 'dir-not-ours')
    : !i.grantScoped ? J(k, 'negative', 'grant-not-scoped') : !i.soleGrant ? J(k, 'negative', 'other-grant') : J(k, 'verified', 'route-installed'));
  rows.push(installRow('Q-I', c.install, 'no-install'));

  // Q-L / Q-Ls / Q-P1 / Q-P2: one fresh normal start without an allowance (init + the blocked call), then one with --allowedTools
  const t = !c.p1 ? null : c.p1.exit !== 0 ? { valid: false, reason: 'prompt-exit', tools: [] } : initTools(c.p1.stream, c.p1.truncated); // GC-2 e3
  rows.push(!t ? J('Q-L', 'not-run', 'no-prompt') : !t.valid ? J('Q-L', 'invalid', t.reason)
    : exact(t.tools, TOOLS) && t.tools.length === TOOLS.length ? J('Q-L', 'verified', 'exact-tools') : J('Q-L', 'negative', 'tools-mismatch'));
  const s1 = promptStream('claude', c.p1), s2 = promptStream('claude', c.p2);
  rows.push(!s1 ? J('Q-P1', 'not-run', 'no-prompt') : !s1.valid ? J('Q-P1', 'invalid', s1.reason) : s1.state === 'required' ? (s1.name === EXACT_TOOL ? J('Q-P1', 'verified', 'blocked') : J('Q-P1', 'negative', 'other-tool'))
    : s1.state === 'completed' ? J('Q-P1', 'negative', 'not-blocked') : J('Q-P1', 'negative', s1.state === 'none' ? 'no-call' : s1.state === 'denied' ? 'denied' : 'call-failed'));
  rows.push(!s2 ? J('Q-P2', 'not-run', s1?.valid && s1.state === 'required' ? 'no-prompt' : 'not-blocked') : !s2.valid ? J('Q-P2', 'invalid', s2.reason)
    : s1?.name !== EXACT_TOOL || s2.name !== EXACT_TOOL ? J('Q-P2', 'negative', 'not-exact-tool')
    : s2.state === 'completed' ? (exact(refsOf(s2.text), c.expected) ? J('Q-P2', 'verified', 'exact-answer') : J('Q-P2', 'negative', 'answer-mismatch'))
    : J('Q-P2', 'negative', s2.state === 'required' ? 'confirmation-required' : s2.state === 'denied' ? 'denied' : s2.state === 'none' ? 'no-call' : 'call-failed'));
  // third fix-check 2: the answering start (p2) must itself show our registration launched; across both starts only ours
  const launched = new Set([...(c.p1?.launched ?? []), ...(c.p2?.launched ?? [])]);
  rows.push(!c.p1 ? J('Q-Ls', 'not-run', 'no-prompt') : !c.p2 ? J('Q-Ls', 'not-run', 'no-answer') : !c.p1.launched || !c.p2.launched ? J('Q-Ls', 'invalid', 'no-sampler')
    : !c.id || [...launched].some((x) => x !== c.id) ? J('Q-Ls', 'negative', 'other-registration') : !c.p2.launched.includes(c.id) ? J('Q-Ls', 'negative', 'not-launched')
    : J('Q-Ls', 'verified', 'launched-own'));

  // Q-R: removal through Xaibo (revoke first, no Xaibo write to Claude's files, the CLI's residue classified by the engine, never restored)
  const removalRow = (k: string, r: Removal | null, none: string) => (!r ? J(k, 'not-run', none) : !r.revokedFirst || !r.grantGone ? J(k, 'negative', 'grant-not-first')
    : r.xaibo.length ? J(k, 'negative', 'xaibo-wrote-outside', r.xaibo) : !r.lock ? J(k, 'negative', 'lock-not-held')
    : r.result !== 'removed' ? J(k, 'negative', r.conflicts.length ? 'conflict' : 'residue-names-plugin', uniq(r.residue.map(labelShape)))
    : !r.recordGone || !r.dirGone ? J(k, 'negative', 'record-left') : r.kept ? J(k, 'negative', 'files-kept')
    : !['uninstall', 'marketplace-remove'].every((s) => r.steps.includes(s)) ? J(k, 'negative', 'steps')
    : r.evidence !== 'complete' ? J(k, 'invalid', 'evidence-' + (r.evidence ?? 'none'))
    : !r.residue.every(isDc12) ? J(k, 'negative', 'residue-not-dc12', uniq(r.residue.filter((l) => !isDc12(l)).map(labelShape)))
    : J(k, 'verified', 'dc12-residue', uniq(r.residue.map(labelShape))));
  rows.push(removalRow('Q-R', c.removal, 'no-removal'));
  const ch = c.removal?.changes ?? [];
  rows.push(!c.removal || c.removal.result !== 'removed' ? J('Q-R-changes', 'not-run', 'no-removal') : !ch.length ? J('Q-R-changes', 'verified', 'none')
    : ch.every(claudeJsonOnly) ? J('Q-R-changes', 'verified', 'claude-json-only', uniq(ch.map(labelShape))) : J('Q-R-changes', 'negative', 'unknown-change', uniq(ch.map(labelShape))));

  // Q-F / Q-X: foreign and changed cases refused with a conflict and no CLI step; the spike's own seed restored
  const refusal = (k: string, f: Refusal | null, want: (f: Refusal) => boolean, removal: boolean) => (!f ? J(k, 'not-run', removal && !c.cases.install?.applied ? 'no-install' : 'no-case')
    : f.steps.length ? J(k, 'negative', 'cli-ran') : !want(f) ? J(k, 'negative', 'not-refused') : removal && !f.revoked ? J(k, 'negative', 'grant-not-first')
    : f.xaibo.length ? J(k, 'negative', 'xaibo-wrote-outside', f.xaibo) : !f.untouched ? J(k, 'negative', 'profile-changed') : !f.restored ? J(k, 'negative', 'not-restored')
    : J(k, 'verified', removal ? 'conflict-no-cli' : 'refused-no-cli'));
  const has = (p: string) => (f: Refusal) => f.refused === 'conflict' && f.conflicts.includes(p);
  rows.push(refusal('Q-F-marketplace', c.cases.foreignMarketplace, (f) => f.refused === 'duplicate', false));
  rows.push(refusal('Q-F-plugin', c.cases.foreignPlugin, has('marketplace:xaibo-mcp'), true));
  rows.push(refusal('Q-X-file', c.cases.changedFile, has('file:xaibo-mcp/.mcp.json'), true));
  rows.push(refusal('Q-X-enabled', c.cases.changedEnabled, has('/enabledPlugins/xaibo-mcp@xaibo-mcp'), true));
  rows.push(c.cases.install && !c.cases.install.applied ? installRow('Q-C-install', c.cases.install, 'no-install') : removalRow('Q-C-final', c.cases.final, 'no-case'));

  // Q-A (H1) + the cached client: a registration the CLI's plugin cache still names after removal is denied
  rows.push(...auditRows(c.audit, c.expected, J));
  const cached: JCall | undefined = c.audit?.cached?.[0];
  rows.push(!c.audit ? J('Q-A-cached', 'not-run', 'no-audit') : !cached ? J('Q-A-cached', 'not-run', 'no-registration') : !cached.valid ? J('Q-A-cached', 'invalid', 'malformed-exchange')
    : cached.denied && cached.refs === null ? J('Q-A-cached', 'verified', 'denied') : J('Q-A-cached', 'negative', 'answered'));

  // D-C-12: Claude's own writes are classified, never restored; nothing outside its config dir
  const w = c.cliWrites, classes = w ? uniq(w.home.map(cliClass)) : [];
  rows.push(!w ? J('cli-writes', 'not-run', 'not-measured') : classes.includes('outside-config')
    ? J('cli-writes', 'negative', 'outside-config', uniq(w.home.filter((r) => cliClass(r) === 'outside-config').map((r) => fileShape('home', r))))
    : J('cli-writes', 'verified', 'classified', [...classes, ...(w.cliHome.length ? ['cli-home'] : [])]));
  rows.push(c.projectChanged === null ? J('project', 'not-run', 'not-measured') : c.projectChanged ? J('project', 'negative', 'project-changed') : J('project', 'verified', 'unchanged'));
  const g = Object.entries(c.guards).filter(([l]) => l !== A_GUARD).map(([, v]) => v);
  rows.push(g.length === 0 || g.includes(null) ? J('guard', 'invalid', 'not-compared') : g.includes('DIFF') ? J('guard', 'negative', 'guard-diff') : J('guard', 'verified', 'match'));
  if (c.emergency) rows.push(J('restore', 'negative', 'emergency-restore'));
  if (c.seedConflict) rows.push(J('seeds', 'negative', 'seed-not-restored'));
  rows.push(J('credential-changed', 'verified', c.credentialChanged ? 'yes' : 'no')); // record K amendment: never restored, only reported
  const failed = REQUIRED_JQ.find((k) => rows.find((y) => y.criterion === k)?.result !== 'verified');
  rows.push(c.emergency || c.seedConflict ? J('pass', 'negative', c.emergency ? 'emergency-restore' : 'seed-not-restored') : failed ? J('pass', 'negative', failed) : J('pass', 'verified', 'all'));
  rows.push(...aRows(c.a, c.guards[A_GUARD], A));
  return rows;
}
export const A_GUARD = 'jq-claude-a';
/** The J-Q group: every row that must be verified for pass (credential-changed is a record). */
export const REQUIRED_JQ = ['version', 'Q-I', 'Q-L', 'Q-P1', 'Q-P2', 'Q-Ls', 'Q-R', 'Q-R-changes', 'Q-F-marketplace', 'Q-F-plugin', 'Q-X-file', 'Q-X-enabled', 'Q-C-final',
  'Q-A-list', 'Q-A-call', 'Q-A-empty', 'Q-A-ungranted', 'Q-A-revoke', 'Q-A-egress', 'Q-A-controls', 'Q-A-cached', 'cli-writes', 'project', 'guard'] as const;
/** The (a) group: pass-a needs every one verified. */
export const REQUIRED_A = ['a-controls', 'a-verbs', 'a-keychain', 'a-credential', 'a-network', 'a-nr', 'a-guard', 'a-keychain-list'] as const;

/** P6-T12 item 2 (a) by record M section 2's method; separable from the J-Q pass. */
export function aRows(a: ACapture | null, guard: 'MATCH' | 'DIFF' | null | undefined, A: (criterion: string, result: Result, reason: string, paths?: string[]) => CRow): CRow[] {
  if (!a) return [...REQUIRED_A.map((k) => A(k, 'not-run', 'no-a-run')), A('pass-a', 'negative', 'a-controls')];
  const rows: CRow[] = [];
  const ch = channel(a.log), ds = ch?.denies ?? null, x = { keychainDir: a.keychainDir, credPaths: a.credPaths }, T = a.tags ?? { a: '', ctl: '' }; // no tags: nothing matches (fail closed)
  const all = (ds ?? []).map((d) => ({ d, cls: classOf(d, x) }));
  const kinds: CtlKind[] = ['direct', 'descendant', 'planted'], phases = ['before', 'after'] as const;
  const ctls = phases.flatMap((p) => kinds.map((k) => a.controls.find((t) => t.phase === p && t.kind === k) ?? null));
  // the controls, judged from control-tagged reports only, identity and multiplicity exact: each control's own exec (sandbox-exec, its pid)
  // once; the descendant control's shell forks once and its reader (the pid whose denial names that control's planted file) execs /bin/cat
  // once; no other control-tagged process creation at all
  const cs = (ch?.spawns ?? []).filter((s) => s.tag === T.ctl), ownC = (t: Ctl) => cs.filter((s) => s.op === 'process-exec' && s.name === 'sandbox-exec' && s.pid === t.pid);
  const readerOf = (t: Ctl) => all.find(({ d, cls }) => reports(t, d, cls, T.ctl))?.d.pid;
  const expected = (t: Ctl) => [...ownC(t), ...(t.kind === 'descendant' ? cs.filter((s) => (s.op === 'process-fork' && s.pid === t.pid) || (s.op === 'process-exec' && s.pid === readerOf(t) && s.target === '/bin/cat')) : [])];
  const exact = (t: Ctl) => ownC(t).length === 1 && (t.kind !== 'descendant'
    || (cs.filter((s) => s.op === 'process-fork' && s.pid === t.pid).length === 1 && cs.filter((s) => s.op === 'process-exec' && s.pid === readerOf(t) && s.target === '/bin/cat').length === 1));
  rows.push(ds === null ? A('a-controls', 'invalid', 'no-report-channel') : ctls.includes(null) ? A('a-controls', 'invalid', 'control-not-run')
    : !ctls.every((t) => deniedCtl(t!)) ? A('a-controls', 'invalid', 'not-denied') : !ctls.every((t) => all.some(({ d, cls }) => reports(t!, d, cls, T.ctl))) ? A('a-controls', 'invalid', 'not-reported')
    : !ctls.every((t) => exact(t!)) ? A('a-controls', 'invalid', 'no-spawn-report')
    : cs.some((s) => !ctls.some((t) => expected(t!).includes(s))) ? A('a-controls', 'invalid', 'control-unexplained')
    : A('a-controls', 'verified', 'denied-reported'));
  const valid = rows[0]!.result === 'verified';
  const mine = (a.verbs.filter((v) => v.where === 'claude-a'));
  rows.push(mine.length !== 4 ? A('a-verbs', 'not-run', 'verbs-missing') : mine.some((v) => v.signal === 'SIGKILL') ? A('a-verbs', 'negative', 'killed')
    : mine.some((v) => v.code !== 0 || v.signal !== null) ? A('a-verbs', 'negative', 'failed') : !a.installed ? A('a-verbs', 'negative', 'no-effect') : !a.removed ? A('a-verbs', 'negative', 'residue-names-plugin')
    : A('a-verbs', 'verified', 'succeeded'));
  // violations: a verb-tagged keychain / credential / network denial is an attempt, so is an untagged one from a verb's polled tree; any
  // other untagged one leaves the row unverified; control-tagged ones are the controls'. Zero is verified only when the accounting is
  // complete (Codex review 1; second fix-check 1, no exemption): no dropped/coalesced/rate-limited report marker; among the verb-tagged
  // process creations exactly one own exec per verb root (sandbox-exec replacing itself with the command, same pid) and nothing else; no
  // descendant seen by the poller; every verb's own process exited normally.
  const pids = new Set(a.verbs.flatMap((v) => v.pids)), vs = (ch?.spawns ?? []).filter((s) => s.tag === T.a);
  const own = (s: Spawn, root: number | undefined) => s.op === 'process-exec' && s.name === 'sandbox-exec' && s.pid === root;
  const missing = a.verbs.some((v) => !vs.some((s) => own(s, v.pids[0])));
  const spawned = a.verbs.some((v) => vs.filter((s) => own(s, v.pids[0])).length > 1) || vs.some((s) => !a.verbs.some((v) => own(s, v.pids[0])))
    || a.verbs.some((v) => v.pids.length > 1);
  const why = ch?.dropped ? 'report-dropped' : missing ? 'report-missing' : spawned ? 'descendants-unaccounted'
    : a.verbs.some((v) => v.code !== 0 || v.signal !== null) ? 'exit-abnormal' : null;
  for (const cls of ['keychain', 'credential', 'network'] as const) {
    const k = 'a-' + cls, v = all.filter((y) => y.cls === cls && y.d.tag !== T.ctl);
    rows.push(!valid ? A(k, 'invalid', 'controls') : !a.verbs.length ? A(k, 'not-run', 'no-verbs') : v.some((y) => y.d.tag === T.a || pids.has(y.d.pid)) ? A(k, 'negative', 'attempt')
      : v.length ? A(k, 'unverified', 'unattributed') : why ? A(k, 'unverified', why) : A(k, 'verified', 'zero'));
  }
  const nr = a.nr, nrVerbs = a.verbs.filter((v) => v.where !== 'claude-a');
  const diff = nr ? uniq([...nr.unset.paths.filter((p) => !nr.set.paths.includes(p)), ...nr.set.paths.filter((p) => !nr.unset.paths.includes(p))]) : [];
  const rel = (p: string) => p.slice(p.indexOf(':') + 1), sides = nr ? [nr.unset, nr.set] : [], shapes = uniq(diff.map((p) => fileShape('home', rel(p))));
  // Codex review 5: both layouts must show the install and its removal and an observed .claude.json before their footprints are compared
  rows.push(!nr ? A('a-nr', 'not-run', 'no-nr') : nrVerbs.length !== 8 || nrVerbs.some((v) => v.code !== 0 || v.signal !== null) ? A('a-nr', 'invalid', 'verbs-failed')
    : sides.some((s) => !s.installed || !s.removed) ? A('a-nr', 'invalid', 'no-effect') : sides.some((s) => !s.paths.length) ? A('a-nr', 'invalid', 'no-paths')
    : sides.some((s) => s.claudeJson === 'none') ? A('a-nr', 'invalid', 'no-claude-json')
    : nr!.unset.claudeJson !== nr!.set.claudeJson ? A('a-nr', 'negative', 'claude-json-relocated', shapes)
    : diff.length ? A('a-nr', 'negative', 'paths-differ', shapes) : A('a-nr', 'verified', 'same-paths'));
  rows.push(guard === 'MATCH' ? A('a-guard', 'verified', 'no-keychain-change') : guard === 'DIFF' ? A('a-guard', 'negative', 'guard-diff') : A('a-guard', 'invalid', 'not-compared'));
  rows.push(a.kcRestored ? A('a-keychain-list', 'verified', 'restored') : A('a-keychain-list', 'negative', 'not-restored'));
  if (a.compensated) rows.push(A('a-compensated', 'verified', 'cleanup-verbs-ran'));
  const failed = REQUIRED_A.find((k) => rows.find((y) => y.criterion === k)?.result !== 'verified');
  rows.push(failed ? A('pass-a', 'negative', failed) : A('pass-a', 'verified', 'all'));
  return rows;
}
