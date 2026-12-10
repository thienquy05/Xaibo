// V1C record N r2.1 Part B (V1C-T11, D-C-15): the collector behind  bash spikes/v1c-mcp-q/run.sh t11 codex|claude|agy  on the signed-in
// disposable codex-a, claude-a, agy-a. Commands (one per call, run.sh drives the order; [sbx] = run.sh starts this node under claude-a's
// deny.sb as the J-Q claude part does):
//   init <agent> [claude] | active | version pre|post | snap-guard|guard-compare <label> | snap (agy) | profiles (claude)
//   sole | call b0|b1|b2 | watch <seconds> | install ([sbx] claude) | allow (agy) | remove ([sbx] claude) | restore (agy)
//   done | stop (claude) | [sbx] cleanup (claude) | finish | recover | reduce <agent>
// Per agent: b0 "Reply with the single word OK." with no xaibo registration (sole-source scan first) on the agent's default model; the
// production install through Xaibo's route exactly as the J-Q parts run it (codex: block.ts qInstall; agy: jq.ts install; claude: jq-claude.ts
// install); b1 the same prompt with the model b0 reported passed explicitly; b2 the four read tools once each under the narrowest exact
// allowance (claude --allowedTools the four names; agy four disposable permissions.allow rules, restored by jq.ts restore; codex none); the
// production removal; restore; guard; version. The collector builds every argv itself and refuses a 4th start (record N: 3 per agent, no
// retries). Everything else is reused: block.ts's Part Q (codex), discover.ts's journal, snapshots, backups, sole scan, supervised calls,
// finish (agy, claude); jq.ts / jq-claude.ts's routes, rekey and finish. Raw lives under raw/t11/jq/discover/<agent> for all three agents
// (block's codex part rebased there), one active marker. Codex's own rollout is copied into raw right after its start, before any restore.
// Credential-named files are never copied, overwritten or deleted. reduce writes the evidence (Q-N1: m10.delta is its only number); U0/U1
// and the model stay in raw. Spike code: never imported by src/.
import { randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { constants, copyFileSync, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { openStore } from '../../src/service/store/db.ts';
import { BlockError, activePart, ctx, die, finish as bfinish, guardCompare as bguardCompare, init as binit, journal as bjournal, lsofNonLoopback, mk, noLinks, put, qInstall, qRemove, readJson, shiftSessions,
  snapGuard as bsnapGuard, version as bversion, done as bdone, type Ctx } from './block.ts';
import { agyAllow, callD, dactive, djournal, done as ddone, dp, guardCompare as dguardCompare, lSole, launchedIds, profile, snapGuard as dsnapGuard, step, version as dversion } from './discover.ts';
import { install as jinstall, jfinish, jinit, jqCtx, jsnap, remove as jremove, restore as jrestore } from './jq.ts';
import { cfinish, cinit, cj, cleanup as ccleanup, install as cinstall, profiles as cprofiles, remove as cremove, soleOf, stopOwned } from './jq-claude.ts';
import { B0_PROMPT, CLAUDE_ALLOW, LABELS, MODEL_FLAG, NO_TOOL_SEARCH, PROMPTS, READ_TOOLS, T11_AGENTS, T11_PINNED, b2Prompt, evaluateT11, evidenceOf, reportedModel,
  type Label, type M10, type T11Captures, type TAgent, type TPrompt, type TRow } from './t11-criteria.ts';

const REPO = join(import.meta.dirname, '..', '..');
const EVIDENCE = (a: TAgent) => join(import.meta.dirname, 'evidence', 'v1c-mcp-q-t11-' + a + '.json');
const BIG = 64 << 20;
/** t11's base: jq.ts and jq-claude.ts rebase it again under /jq (so agy and claude write raw/t11/jq/discover/<agent>). */
export const tctx = (c: Ctx): Ctx => ({ ...c, raw: join(c.raw, 't11') });
const K = (c: Ctx) => jqCtx(tctx(c));
/** block.ts's codex part rebased so its raw/<part> is discover's raw/discover/codex and its active marker is t11's one marker. */
const B = (c: Ctx): Ctx => ({ ...c, raw: join(K(c).raw, 'discover') });
export const tp = (c: Ctx, a: TAgent, ...parts: string[]) => dp(K(c), a, ...parts);
export const tactive = (c: Ctx): TAgent | null => {
  const f = dp(K(c), 'active'), s = existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
  return (T11_AGENTS as readonly string[]).includes(s) ? s as TAgent : null;
};
const need = (c: Ctx) => tactive(c) ?? die('no active t11 run', 4);

interface TRec { agent: TAgent; prompts: Label[]; exits: Partial<Record<Label, number>>; argv: Partial<Record<Label, string[]>>; rollouts: Partial<Record<Label, number>>;
  model: string | null; sole: boolean | null; allow: boolean; granted: string[]; others: string[] }
const trec = (c: Ctx, a: TAgent) => readJson<TRec>(tp(c, a, 't11.json')) ?? die('no t11 record for this agent', 4);
const tsave = (c: Ctx, r: TRec) => put(tp(c, r.agent, 't11.json'), JSON.stringify(r));

// ---- init -----------------------------------------------------------------------------------------------------------------------
/** Codex (block's seed): run-specific session ids as jq.ts rekey does (refs no other store answers); granted = block's expected (project A). */
async function rekeyCodex(c: Ctx): Promise<{ granted: string[]; others: string[] }> {
  const data = tp(c, 'codex', 'data'), f = tp(c, 'codex', 'expected.json'), exp = readJson<string[]>(f) ?? die('missing expected answers', 4), off = randomInt(100_000_000, 900_000_000);
  const { db } = await openStore({ file: join(data, 'xaibo.db'), backupDir: join(data, 'backups') });
  shiftSessions(db, off);
  const all = (db.prepare('SELECT id FROM sessions').all() as { id: number }[]).map((r) => 's' + r.id);
  db.close();
  const granted = exp.map((r) => 's' + (Number(r.slice(1)) + off));
  put(f, JSON.stringify(granted));
  return { granted, others: all.filter((r) => !granted.includes(r)) };
}
export async function tinit(c: Ctx, a: TAgent, claude = '', PATH = '') {
  if (tactive(c) || activePart(c) || dactive(c) || dactive(jqCtx(c))) die('an earlier run did not finish: run  bash spikes/v1c-mcp-q/run.sh recover  first', 4);
  if (existsSync(tp(c, a))) die('an earlier t11 raw dir exists: review it, then delete .cache/spike-results/v1c-mcp-q/raw/t11', 3);
  let refs: { granted: string[]; others: string[] };
  if (a === 'codex') { await binit(B(c), 'codex'); refs = await rekeyCodex(c); }
  else {
    if (a === 'agy') await jinit(tctx(c)); else await cinit(tctx(c), claude, PATH);
    const e = readJson<Record<string, string[]>>(tp(c, a, 'expected.json')) ?? die('missing expected answers', 4);
    refs = { granted: e.A ?? [], others: [...(e.B ?? []), ...(e.C ?? [])] };
  }
  tsave(c, { agent: a, prompts: [], exits: {}, argv: {}, rollouts: {}, model: null, sole: null, allow: false, ...refs });
}

// ---- per-agent dispatch to the reused parts -------------------------------------------------------------------------------------
export function tversion(c: Ctx, label: 'pre' | 'post') {
  const a = need(c), v = a === 'codex' ? bversion(B(c), 'codex', label) : dversion(K(c), a, 'a', label);
  if (v !== T11_PINNED[a]) die('the ' + a + ' version is not the one under test: stop', 3);
}
export const tsnapGuard = (c: Ctx, label: string) => (need(c) === 'codex' ? bsnapGuard(B(c), label) : dsnapGuard(K(c), label));
export const tguardCompare = (c: Ctx, label: string) => (need(c) === 'codex' ? bguardCompare(B(c), label) : dguardCompare(K(c), label));
const journalOf = (c: Ctx, a: TAgent) => readJson<{ steps: string[]; entry?: { registration?: string }; guardResults: Record<string, 'MATCH' | 'DIFF' | null>;
  finished?: boolean; recovered?: boolean; emergency?: boolean; credentialChanged?: boolean }>(tp(c, a, 'journal.json'));
const installed = (c: Ctx, a: TAgent) => { const j = journalOf(c, a); return !!j?.entry && j.steps.includes(a === 'claude' ? 'entry-installed' : 'installed'); };
const removed = (c: Ctx, a: TAgent) => !!journalOf(c, a)?.steps.includes(a === 'claude' ? 'remove-done' : 'removed');
export async function tinstall(c: Ctx) {
  const a = need(c), r = trec(c, a);
  if (!r.prompts.includes('b0') || r.prompts.includes('b1')) die('install runs after b0 and before b1', 4);
  if (a === 'codex') qInstall(B(c)); else if (a === 'agy') jinstall(tctx(c)); else await cinstall(tctx(c));
}
export async function tremove(c: Ctx) {
  const a = need(c);
  if (a === 'codex') qRemove(B(c)); else if (a === 'agy') jremove(tctx(c)); else await cremove(tctx(c));
}

/** The sole-source check before b0: nothing xaibo anywhere the agent reads (agy: discover's lSole; claude: Q-I's soleOf; codex: neither
 *  codex-a's config.toml nor a project-level .codex/config.toml from the project up to its trusted ancestor names xaibo). */
export function tsole(c: Ctx) {
  const a = need(c), r = trec(c, a);
  let sole: boolean;
  try {
    if (a === 'agy') { lSole(K(c), 'agy', 'agy'); sole = true; }
    else if (a === 'claude') sole = soleOf(K(c), cj(K(c))).sole;
    else sole = codexSole(c);
  } catch (e) { if (!(e instanceof BlockError) || e.code !== 6) throw e; sole = false; }
  r.sole = sole;
  tsave(c, r);
  if (!sole) die('a competing xaibo registration exists (an entry, a plugin or a marketplace, or an unreadable source): refused', 6);
}
function codexSole(c: Ctx): boolean {
  const files = [join(profile(c, 'codex', 'a').home, '.codex', 'config.toml')];
  for (let d = c.project; !relative(c.projectBase, d).startsWith('..'); d = dirname(d)) { files.push(join(d, '.codex', 'config.toml')); if (d === c.projectBase || d === dirname(d)) break; }
  return files.every((f) => {
    noLinks(f.startsWith(c.profiles) ? c.profilesBase : c.projectBase, f);
    if (!existsSync(f)) return true;
    const st = lstatSync(f);
    return st.isFile() && st.size <= 1 << 20 && codexTomlSole(readFileSync(f, 'utf8'));
  });
}
/** Live run 2026-12-09: a bare /xaibo/i matched a project trust entry for a path under the repo. A competing registration is an
 *  mcp_servers entry whose name, command or args mention xaibo, or Part Q's marker block (other tables, e.g. project trust paths, are ignored); an unparsable file refuses. */
export function codexTomlSole(text: string): boolean {
  if (/^\s*#\s*>>>\s*xaibo/im.test(text)) return false;
  let t: Record<string, unknown>;
  try { t = parseToml(text) as Record<string, unknown>; } catch { return false; }
  const s = t.mcp_servers;
  if (s === undefined) return true;
  if (typeof s !== 'object' || s === null || Array.isArray(s)) return false;
  return Object.entries(s).every(([name, v]) => !/xaibo/i.test(name) && !/xaibo/i.test(JSON.stringify(v)));
}

/** agy b2's allowance: the four exact rules in agy-a's settings.json (backed up at snap; jq.ts restore puts the file back). */
export function tallow(c: Ctx) {
  const a = need(c), r = trec(c, a), k = K(c);
  if (a !== 'agy') die('allow: agy only (claude takes --allowedTools, codex none)', 2);
  if (!r.prompts.includes('b1') || r.prompts.includes('b2') || r.allow) die('the allowance is written once, after b1 and before b2', 4);
  agyAllow(k, 'agy', READ_TOOLS.map((t) => 'xaibo/' + t), () => step(k, djournal(k, 'agy'), 't11-allow-intent'));
  step(k, djournal(k, 'agy'), 't11-allow');
  r.allow = true;
  tsave(c, r);
}
export function tdone(c: Ctx) { const a = need(c); if (a === 'codex') bdone(B(c), 'codex'); else ddone(K(c), a); }
export const trestore = (c: Ctx) => (need(c) === 'agy' ? jrestore(tctx(c)) : die('restore: agy only (codex is checked by finish, claude is classified: D-C-12)', 2));

// ---- the three starts -------------------------------------------------------------------------------------------------------------
const cwdCheck = (dir: string) => ['/bin/sh', '-c', '[ "$(pwd -P)" = "$1" ] || exit 99; shift; exec "$@"', 'sh', dir];
/** Every start's argv: identical apart from the model (b1, b2: the model b0 reported; b0: none, the agent's default) and b2's prompt and
 *  allowance. Claude: ENABLE_TOOL_SEARCH=false on every start (N4). */
export function targv(c: Ctx, label: Label): string[] {
  const a = need(c), r = trec(c, a), proj = realpathSync.native(c.project), prompt = label === 'b2' ? b2Prompt(a) : B0_PROMPT;
  const model = label !== 'b0' && r.model ? [MODEL_FLAG[a], r.model] : [];
  if (a === 'codex') return [...cwdCheck(proj), 'codex', 'exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '-C', proj, ...model, prompt];
  if (a === 'agy') return [...cwdCheck(proj), 'agy', '--print', prompt, '--output-format', 'stream-json', ...model];
  const claude = cj(K(c)).claude ?? die('no claude recorded', 4);
  return [...cwdCheck(proj), '/usr/bin/env', NO_TOOL_SEARCH, claude, '-p', prompt, '--output-format', 'stream-json', '--verbose', ...model,
    ...(label === 'b2' ? ['--allowedTools', CLAUDE_ALLOW] : [])];
}
const sessionsDir = (c: Ctx) => noLinks(c.profilesBase, join(profile(c, 'codex', 'a').home, '.codex', 'sessions'));
const rollouts = (c: Ctx) => { const d = sessionsDir(c); return existsSync(d) ? (readdirSync(d, { recursive: true }) as string[]).filter((f) => /^rollout-.*\.jsonl$/.test(basename(f))).sort() : []; };
/** One start: budget and order checked, the argv and the label journaled BEFORE the launch (a killed start still counts), the in-profile
 *  call (discover's callD: confined captures, 120 s, 8 MiB cap), then codex's one new rollout copied into raw, b0's reported model recorded.
 *  launcher: test seam. Returns the call's exit code. */
export async function tcall(c: Ctx, label: Label, launcher?: string): Promise<number> {
  const a = need(c), r = trec(c, a);
  if (r.prompts.includes(label) || r.prompts.length >= PROMPTS) die('the prompt budget refuses this start (3 per agent, no retries)', 6);
  if (LABELS.indexOf(label) !== r.prompts.length) die('the starts run in order b0, b1, b2', 4);
  if (label === 'b0' && (r.sole !== true || installed(c, a))) die('b0 runs after the sole-source check and before the install', 4);
  if (label !== 'b0' && (!installed(c, a) || removed(c, a))) die('b1 and b2 run between the install and the removal', 4);
  if (label === 'b2' && a === 'agy' && !r.allow) die('allow first', 4);
  const argv = targv(c, label);
  r.prompts.push(label);
  r.argv[label] = argv;
  tsave(c, r);
  const before = a === 'codex' ? rollouts(c) : [];
  const code = await callD(K(c), a, 'a', false, 'proj', 't11-' + label, [], argv, launcher);
  r.exits[label] = code;
  if (a === 'codex') {
    const fresh = rollouts(c).filter((f) => !before.includes(f));
    r.rollouts[label] = fresh.length;
    if (fresh.length === 1) {
      const src = noLinks(c.profilesBase, join(sessionsDir(c), fresh[0]!)), dst = tp(c, a, 't11-' + label + '.rollout.jsonl');
      if (lstatSync(src).isFile()) { copyFileSync(src, dst, constants.COPYFILE_EXCL); if (lstatSync(dst).size > BIG) put(dst + '.truncated', ''); }
    }
  }
  if (label === 'b0') r.model = reportedModel(a, promptOf(c, a, r, 'b0'));
  tsave(c, r);
  return code;
}
/** b2's sampler (supplementary, as discover's watch + block's lsof): every 100 ms the registrations on the deployed helpers' command lines
 *  and whether lsof shows a non-loopback socket on any of them. SIGTERM ends it. */
export async function twatch(c: Ctx, seconds: number) {
  const a = need(c), bin = join(tp(c, a, 'data'), 'integrations', 'bin'), ids = new Set<string>();
  let samples = 0, nonLoopback = false, stop = false;
  process.on('SIGTERM', () => { stop = true; });
  for (const until = Date.now() + seconds * 1000; !stop && Date.now() < until; await new Promise((r) => setTimeout(r, 100))) {
    const ps = spawnSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    if (ps.status !== 0) continue;
    samples++;
    for (const id of launchedIds(ps.stdout, bin)) ids.add(id);
    const pids = ps.stdout.split('\n').map((l) => l.trim()).filter((l) => l.includes(bin + '/xaibo-mcp')).map((l) => l.split(' ')[0]!);
    if (pids.length && lsofNonLoopback(spawnSync('/usr/sbin/lsof', ['-a', '-n', '-P', '-i', '-p', pids.join(',')], { encoding: 'utf8' }).stdout ?? '')) nonLoopback = true;
  }
  put(tp(c, a, 't11-b2-launched.json'), JSON.stringify({ samples, ids: [...ids], nonLoopback }));
}

// ---- finish / recover / reduce ------------------------------------------------------------------------------------------------------
/** run.sh calls this only after its cleanup and fail-closed waits: each reused part's own finish (codex: block's, the production removal
 *  measured if it was not, config.toml back; agy: jq's, agy-a back to its recorded state; claude: jq-claude's, Claude's files classified). */
export async function tfinish(c: Ctx, recovering = false): Promise<boolean> {
  const a = tactive(c);
  return !a ? true : a === 'codex' ? bfinish(B(c), recovering) : a === 'agy' ? jfinish(tctx(c), recovering) : cfinish(tctx(c), recovering);
}
const bounded = (f: string) => (!existsSync(f) || !lstatSync(f).isFile() || lstatSync(f).size > BIG ? null : readFileSync(f, 'utf8'));
function promptOf(c: Ctx, a: TAgent, r: TRec, label: Label): TPrompt | null {
  if (!r.prompts.includes(label)) return null;
  const f = tp(c, a, 't11-' + label + '.out'), text = bounded(f), rf = tp(c, a, 't11-' + label + '.rollout.jsonl'), rt = bounded(rf);
  const w = label === 'b2' ? readJson<{ samples: number; ids: string[]; nonLoopback: boolean }>(tp(c, a, 't11-b2-launched.json')) : null;
  return { stream: text, truncated: text === null || existsSync(f + '.truncated'), exit: r.exits[label] ?? null, argv: r.argv[label] ?? null,
    ...(a === 'codex' ? { rollout: { text: rt, truncated: rt === null || existsSync(rf + '.truncated'), files: r.rollouts[label] ?? 0 } } : {}),
    ...(label === 'b2' ? { launched: w && { sampled: w.samples > 0, ids: w.ids, nonLoopback: w.nonLoopback } } : {}) };
}
export function tload(c: Ctx, a: TAgent): T11Captures | null {
  const r = readJson<TRec>(tp(c, a, 't11.json')), j = journalOf(c, a);
  if (!r || !j) return null;
  const rj = <T>(f: string) => readJson<T>(tp(c, a, f));
  const ver = (l: string) => rj<{ version: string }>((a === 'codex' ? 'version-' : 'version-a-') + l + '.json')?.version ?? null, v = ver('pre');
  const i = rj<{ registered?: string; applied?: boolean }>('install.json');
  const x = rj<Record<string, unknown>>('removal.json');
  return {
    agent: a, version: v && v === ver('post') ? v : null, sole: r.sole,
    installed: a === 'codex' ? (j.steps.includes('install-intent') ? installed(c, a) : null) : i ? i.registered === 'yes' && (a === 'agy' || i.applied === true) : null,
    id: j.entry?.registration ?? null,
    removed: !x ? null : a === 'codex' ? x.bytesEqual === true && x.grantGone === true : a === 'agy' ? x.conflicts === 0 && x.bytesEqual === true && x.grantGone === true && x.recordGone === true
      : x.result === 'removed' && x.revokedFirst === true && x.grantGone === true && x.recordGone === true && x.dirGone === true,
    granted: r.granted, others: r.others, allowance: r.allow, b0: promptOf(c, a, r, 'b0'), b1: promptOf(c, a, r, 'b1'), b2: promptOf(c, a, r, 'b2'),
    guards: j.guardResults, recovered: !!j.recovered || !j.finished, emergency: !!j.emergency,
    credentialChanged: a === 'codex' ? j.credentialChanged ?? null : !!j.credentialChanged, // E1 (V1C-CL): block's journal measures it only in finish
  };
}
export function treduce(c: Ctx, a: TAgent) {
  const cap = tload(c, a), out: { rows: TRow[]; m10: M10; raw: unknown } = cap ? evaluateT11(cap) : { rows: [], m10: { status: 'unavailable', reason: 'not-run' }, raw: null };
  if (cap) put(tp(c, a, 't11-m10-private.json'), JSON.stringify(out.raw)); // U0/U1, components, cross-check, models: raw only (Q-N1)
  noLinks(REPO, EVIDENCE(a));
  mk(dirname(EVIDENCE(a)));
  writeFileSync(EVIDENCE(a), JSON.stringify(evidenceOf(a, cap?.version ?? null, out), null, 2) + '\n');
  for (const x of out.rows) console.log([x.agent, x.criterion, x.result, x.reason].join('\t'));
  console.log([a, 'M10', out.m10.status, out.m10.reason, out.m10.delta === undefined ? '-' : '~' + String(out.m10.delta)].join('\t'));
}

if (import.meta.main) {
  const [cmd = '', x = '', y = ''] = process.argv.slice(2);
  if (Object.keys(process.env).some((k) => k.startsWith('XAIBO_V1CQ_'))) { process.stderr.write('t11: test overrides (XAIBO_V1CQ_*) are refused in the live block\n'); process.exit(3); }
  const c = ctx({});
  const agent = (s: string): TAgent => ((T11_AGENTS as readonly string[]).includes(s) ? s as TAgent : die('agent: codex|claude|agy'));
  const label = (s: string): Label => ((LABELS as readonly string[]).includes(s) ? s as Label : die('b0|b1|b2'));
  const word = (s: string) => (/^[a-z0-9-]+$/.test(s) ? s : die('bad label'));
  try {
    if (cmd === 'init') await tinit(c, agent(x), y, process.env.PATH ?? '');
    else if (cmd === 'active') console.log(tactive(c) ?? '');
    else if (cmd === 'version') tversion(c, x === 'post' ? 'post' : 'pre');
    else if (cmd === 'snap-guard') tsnapGuard(c, word(x));
    else if (cmd === 'guard-compare') { if (!tguardCompare(c, word(x))) process.exitCode = 1; }
    else if (cmd === 'snap') { if (need(c) !== 'agy') die('snap: agy only', 2); jsnap(tctx(c)); }
    else if (cmd === 'profiles') { if (need(c) !== 'claude') die('profiles: claude only', 2); cprofiles(tctx(c)); }
    else if (cmd === 'sole') tsole(c);
    else if (cmd === 'call') // collector failures and refusals exit 3 (run.sh's judge: stop)
      process.exitCode = await tcall(c, label(x)).catch((e: unknown) => { process.stderr.write('t11: ' + (e instanceof Error ? e.message : 'call failed') + '\n'); return 3; });
    else if (cmd === 'watch') await twatch(c, /^\d+$/.test(x) ? Number(x) : die('seconds expected'));
    else if (cmd === 'install') await tinstall(c);
    else if (cmd === 'allow') tallow(c);
    else if (cmd === 'remove') await tremove(c);
    else if (cmd === 'restore') trestore(c);
    else if (cmd === 'done') tdone(c);
    else if (cmd === 'stop') { if (tactive(c) === 'claude') await stopOwned(tctx(c)); }
    else if (cmd === 'cleanup') { if (tactive(c) === 'claude') await ccleanup(tctx(c)); }
    else if (cmd === 'finish' || cmd === 'recover') { if (!await tfinish(c, cmd === 'recover')) process.exitCode = 1; }
    else if (cmd === 'reduce') treduce(c, agent(x));
    else die('usage: see the header of spikes/v1c-mcp-q/t11.ts');
  } catch (e) {
    if (!(e instanceof BlockError)) throw e;
    process.stderr.write('t11: ' + e.message + '\n');
    process.exitCode = e.code;
  }
}
