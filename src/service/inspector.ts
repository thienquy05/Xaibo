// XAIBO-PROD-726 (V1B-T09a; S-17, FR-35; design §6.16.3, §6.16.6; plan v1-B setup record "Inspector evidence (T09)";
// .handoff design incl. "Review r1"): the Tools and skills inspector of one profile. Configured, Loaded/Connected and
// Called/Activated are independent facets, each observed (source, profile scope, time) only from recorded evidence, else
// unknown with a fixed reason; a text mention proves nothing and is never read. v1-B evidence: Claude user-scope
// `mcpServers` keys in the profile's .claude.json and personal skill manifests (front matter with name and description);
// Codex `mcp_servers` keys in config.toml (smol-toml). No runtime inventory or invocation mapping is recorded yet, so
// Loaded/Connected and Called/Activated stay unknown; Codex skills are not read (location unverified); agy, Gemini and
// generic agents get one placeholder row. Reads never follow a link, never wait on a FIFO and are bounded; only keys and
// manifest names leave a reader, never a config value or a parser message (which quotes the source). Read-only; the port
// answer runs in a worker (this module).
import { closeSync, constants, fstatSync, lstatSync, opendirSync, openSync, readSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { parse as parseToml } from 'smol-toml';
import { AGENT_ID, INSPECTOR_ITEMS, inspectorName, isObj, type InspectorGap, type InspectorItem, type InspectorPlaceholder, type InspectorReason, type PortMessage, type PortRequest } from '../shared/ipc.ts';
import { runWorker } from './worker.ts';

type Gap = InspectorGap['reason'];
export interface Profile { agent: string; root: string; origin: string }
export interface Call { kind: InspectorItem['kind']; name: string; at: number }
export interface Evidence { servers: string[]; skills: string[]; gaps: InspectorGap[] }
const CLAUDE_JSON_MAX = 8 * 1024 * 1024, TOML_MAX = 1024 * 1024, MANIFEST_HEAD = 64 * 1024, SKILL_DIRS = 500, SKILL_SCAN = 2000;

/** A whole file (head: its first `max` bytes) or null when absent, else a gap. No link (O_NOFOLLOW), no FIFO wait
 *  (O_NONBLOCK), a regular file, bounded even if it grows after fstat (as config/transaction.ts readFile). */
function read(file: string, max: number, head = false): Buffer | null | Gap {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unreadable'; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return 'unreadable';
    if (!head && st.size > max) return 'too-large';
    const buf = Buffer.alloc(max + 1);
    let n = 0;
    for (let r = 1; r > 0 && n < buf.length; n += r) r = readSync(fd, buf, n, buf.length - n, null);
    return head ? buf.subarray(0, Math.min(n, max)) : n > max ? 'too-large' : buf.subarray(0, n);
  } catch { return 'unreadable'; } finally { closeSync(fd); }
}

/** The keys of one top-level table; absent file or key = nothing configured; values are never kept. */
function keysOf(b: Buffer | null | Gap, parse: (s: string) => unknown, key: string): string[] | Gap {
  if (b === null || typeof b === 'string') return b ?? [];
  let doc: unknown;
  try { doc = parse(b.toString('utf8')); } catch { return 'unreadable'; } // review r1-2: the message quotes the source; dropped
  if (!isObj(doc)) return 'unreadable';
  const v = doc[key];
  return v === undefined ? [] : isObj(v) ? Object.keys(v) : 'unreadable';
}

/** Review r1-3: the default profile (<home>/.claude) keeps .claude.json in <home>; a CLAUDE_CONFIG_DIR (env) or manual
 *  root keeps it inside; any other root (imported roots are origin default too) is unverified. */
function claudeJson(p: Profile, home: string): string | null {
  if (p.origin === 'env' || p.origin === 'manual') return path.join(p.root, '.claude.json');
  let def: string | null = null;
  try { def = realpathSync(path.join(home, '.claude')); } catch { /* no default root */ }
  return p.origin === 'default' && p.root === def ? path.join(home, '.claude.json') : null;
}

const unquote = (v: string) => /^(['"])(.*)\1$/.exec(v)?.[2] ?? v;
/** A validated manifest: front matter between the first two `---` lines with non-empty name and description. */
function manifestName(s: string): string | null {
  const lines = s.split(/\r?\n/);
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
  if (end < 0) return null;
  const f = new Map<string, string>();
  for (const l of lines.slice(1, end)) {
    const m = /^([A-Za-z_][\w-]*):(.*)$/.exec(l); // security review 1: linear; a lazy value with trailing-space trimming was quadratic
    if (m && !f.has(m[1]!)) f.set(m[1]!, unquote(m[2]!.trim()));
  }
  return f.get('name') && f.get('description') ? f.get('name')! : null;
}

/** <root>/skills/<dir>/SKILL.md, real directories only (linked dirs and manifests skipped), at most 500 dirs of the first 2000
 *  entries (final review L2: a huge folder is never listed in full).
 *  ponytail: a dir swapped for a link between readdir and open is followed (O_NOFOLLOW guards the last component only);
 *  the read yields at most a name. */
function skillNames(root: string): string[] | Gap {
  const dir = path.join(root, 'skills');
  try { const st = lstatSync(dir); if (!st.isDirectory()) return st.isSymbolicLink() ? 'unreadable' : []; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : 'unreadable'; }
  const names: string[] = [];
  try {
    const d = opendirSync(dir);
    try { for (let e = d.readSync(), n = 0; e && n < SKILL_SCAN; e = d.readSync(), n++) if (e.isDirectory()) names.push(e.name); } finally { d.closeSync(); }
  } catch { return 'unreadable'; }
  names.sort().splice(SKILL_DIRS);
  const out: string[] = [];
  for (const d of names) {
    const b = read(path.join(dir, d, 'SKILL.md'), MANIFEST_HEAD, true);
    const name = Buffer.isBuffer(b) ? manifestName(b.toString('utf8')) : null;
    if (name !== null) out.push(name);
  }
  return out;
}

/** The configured servers and skills of one profile, with a gap per source that could not be read. */
export function readEvidence(p: Profile, home: string): Evidence {
  const gaps: InspectorGap[] = [];
  const take = (source: InspectorGap['source'], v: string[] | Gap) => (typeof v === 'string' ? (gaps.push({ source, reason: v }), []) : v);
  if (p.agent === 'claude') {
    const f = claudeJson(p, home);
    const servers = take('claude-user-config', f === null ? 'location-unverified' : keysOf(read(f, CLAUDE_JSON_MAX), JSON.parse, 'mcpServers'));
    return { servers, skills: take('claude-skills', skillNames(p.root)), gaps };
  }
  if (p.agent === 'codex') return { servers: take('codex-config', keysOf(read(path.join(p.root, 'config.toml'), TOML_MAX), parseToml, 'mcp_servers')), skills: [], gaps };
  return { servers: [], skills: [], gaps };
}

const REASONS = { claude: { loaded: 'runtime-unverified', called: 'no-invocation-mapping' }, codex: { loaded: 'no-runtime-status', called: 'no-invocation-mapping' } } as const;
const same = (r: InspectorReason): InspectorPlaceholder => ({ configured: r, loaded: r, called: r });
function placeholder(agent: string): InspectorPlaceholder {
  if (agent === 'agy') return { configured: 'no-inventory', loaded: 'no-runtime-inventory', called: 'no-invocation-mapping' };
  return same(agent === 'gemini' ? 'gemini-deferred' : 'no-validated-mapping');
}

/** Items (skills then servers, each by name, valid names once, at most 200) with independent facets; a mapped call joins
 *  only a configured item and gives Called its latest time. */
export function inspect(agent: string, ev: { servers: string[]; skills: string[]; calls: Call[] }, readAt: number): { items: InspectorItem[]; truncated: boolean; placeholder: InspectorPlaceholder | null } {
  if (agent !== 'claude' && agent !== 'codex') return { items: [], truncated: false, placeholder: placeholder(agent) };
  const r = REASONS[agent], latest = new Map<string, number>();
  for (const c of ev.calls) latest.set(`${c.kind}:${c.name}`, Math.max(latest.get(`${c.kind}:${c.name}`) ?? 0, c.at));
  const items: InspectorItem[] = [];
  for (const [kind, names, source] of [['skill', ev.skills, 'skill-manifest'], ['server', ev.servers, 'user-config']] as const) {
    for (const name of [...new Set(names.filter(inspectorName))].sort()) {
      const at = latest.get(`${kind}:${name}`);
      items.push({ kind, name, configured: { state: 'observed', source, scope: 'profile', at: readAt }, loaded: { state: 'unknown', reason: r.loaded },
        called: at === undefined ? { state: 'unknown', reason: r.called } : { state: 'observed', source: 'tool-call', scope: 'profile', at } });
    }
  }
  return { items: items.slice(0, INSPECTOR_ITEMS), truncated: items.length > INSPECTOR_ITEMS, placeholder: null };
}

type Body = Omit<PortMessage & { type: 'inspector' }, 'v' | 'type' | 'id' | 'profile' | 'failed'>;
/** One profile's inventory; null = no such profile. */
export function inventory(db: DatabaseSync, profile: string, home: string, now: number): Body | null {
  const p = db.prepare('SELECT agent, root, origin FROM profiles WHERE id = ?').get(profile) as Profile | undefined;
  if (!p || !AGENT_ID.test(p.agent)) return null; // security review 3: a reply the window would drop answers failed instead
  const ev = readEvidence(p, home);
  // ponytail: no invocation reader: no native tool-call mapping is recorded yet (review r1-1); calls fold in with an evidence delta
  const r = inspect(p.agent, { servers: ev.servers, skills: ev.skills, calls: [] }, now);
  return { agent: p.agent, readAt: now, items: r.items, gaps: ev.gaps, placeholder: r.placeholder, truncated: r.truncated };
}

type Reply = PortMessage & { type: 'inspector' };
const TIMEOUT_MS = 10_000;
let running = false; // ponytail: as answerCategories, one job at a time
/** The port answer: inventory in a worker on its own read-only connection; busy, timeout, a store error or an unknown profile
 *  answer failed with no evidence (the renderer offers Retry). Logs fixed codes only. */
export async function answerInspector(file: string, req: PortRequest & { type: 'inspector' }, log: (code: string) => void = () => {}, home = homedir()): Promise<Reply> {
  const failed = (): Reply => ({ v: 1, type: 'inspector', id: req.id, profile: req.profile, agent: null, readAt: null, items: [], gaps: [], placeholder: null, truncated: false, failed: true });
  if (running) { log('inspector_busy'); return failed(); }
  running = true;
  try {
    const r = await runWorker<{ ok: true; body: Body | null }>(new URL(import.meta.url), { xaiboInspector: { file, profile: req.profile, home } }, TIMEOUT_MS);
    if (!r.body) { log('inspector_failed'); return failed(); }
    return { v: 1, type: 'inspector', id: req.id, profile: req.profile, ...r.body };
  } catch (e) {
    log(e instanceof Error && /^(timeout|store|error|exit-\d+)$/.test(e.message) ? `inspector_${e.message.replace(/-\d+$/, '')}` : 'inspector_failed');
    return failed();
  } finally { running = false; }
}

const job = (workerData as { xaiboInspector?: { file: string; profile: string; home: string } } | null)?.xaiboInspector;
if (!isMainThread && job) {
  try {
    const db = new DatabaseSync(job.file, { readOnly: true, timeout: 5000 });
    try { parentPort!.postMessage({ ok: true, body: inventory(db, job.profile, job.home, Date.now()) }); } finally { db.close(); }
  } catch { parentPort!.postMessage({ ok: false }); }
}
