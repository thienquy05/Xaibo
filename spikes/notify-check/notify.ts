// O-T06-1 notify live check (V1B-T06, D-B-12; owner choice 2026-12-06): does the pinned Codex run a root `notify` argv with the
// notification JSON appended, and in which shape? Commands (run.sh drives them):
//   project            the throwaway project (its own git repo, so Codex never walks up into this repo); prints its path
//   prepare            backs up the disposable codex-a profile's config.toml, then adds a root notify naming recorder.mjs
//   label <label>      tags the recorder's next rows; count <label> prints how many rows carry it
//   restore            puts the backed-up bytes back (or removes a file that did not exist) and checks them
//   reduce             numberless ROW lines + evidence/notify.json (key names, enum type, JSON types, booleans only)
// Only the sentinel-marked profile under ~/.xaibo-spike-profiles is touched; an existing notify stops prepare. Raw stays in the
// git-ignored .cache; nothing here reads real agent stores or credentials. No network.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { noLinks } from '../s8-otlp/collect.ts';

const REPO = join(import.meta.dirname, '..', '..');
const SPIKE = 'notify-check';
// overrides: tests only
const RAW = process.env.XAIBO_NC_RAW ?? join(REPO, '.cache', 'spike-results', SPIKE, 'raw');
const PROJECT = process.env.XAIBO_NC_PROJECT ?? join(REPO, '.cache', 'spike-projects', SPIKE);
const PROFILES = process.env.XAIBO_NC_PROFILES ?? join(homedir(), '.xaibo-spike-profiles');
const EVIDENCE = process.env.XAIBO_NC_EVIDENCE ?? join(import.meta.dirname, 'evidence', 'notify.json');
const BASE = (p: string, env: string, def: string) => (process.env[env] ? dirname(p) : def);
const PROFILE = join(PROFILES, 'codex-a');
const CONFIG = join(PROFILE, 'home', '.codex', 'config.toml');
const BACKUP = join(RAW, 'config-backup.json');
const RECORDER = join(import.meta.dirname, 'recorder.mjs');
export const MARK = '# xaibo notify-check (spike only; restored after the run)';

function die(msg: string, code = 2): never { process.stderr.write('notify-check: ' + msg + '\n'); process.exit(code); }
const writePrivate = (f: string, s: string | Buffer) => writeFileSync(f, s, { mode: 0o600 });
const rawDir = () => { noLinks(BASE(RAW, 'XAIBO_NC_RAW', REPO), join(RAW, 'x')); mkdirSync(RAW, { recursive: true, mode: 0o700 }); return RAW; };
function config(): string {
  noLinks(BASE(PROFILES, 'XAIBO_NC_PROFILES', homedir()), join(PROFILE, '.xaibo-temp-profile'));
  if (!existsSync(join(PROFILE, '.xaibo-temp-profile'))) die('not the disposable codex-a profile (no sentinel)', 3);
  noLinks(PROFILE, CONFIG);
  return CONFIG;
}

/** The profile config with a root notify first (a root key before any table header). A TOML basic string per argument. */
export function withNotify(original: string | null, argv: string[]): string {
  const text = original ?? '';
  if (text.startsWith('\u{feff}')) throw new Error('the profile config starts with a BOM: stop');
  if (/^[ \t]*(notify|"notify"|'notify')[ \t]*=/m.test(text)) throw new Error('the profile already has a notify: stop');
  if (argv.some((a) => /[\x00-\x1f\x7f]/.test(a))) throw new Error('an argument has a control character: stop');
  const q = (s: string) => '"' + s.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
  return MARK + '\nnotify = [' + argv.map(q).join(', ') + ']\n' + text;
}

function prepare() {
  const file = config(), raw = rawDir();
  if (existsSync(BACKUP)) die('an earlier backup exists: run restore first', 3);
  const st = existsSync(file) ? lstatSync(file) : null;
  if (st && !st.isFile()) die('profile config is not a regular file', 3);
  const original = st ? readFileSync(file) : null;
  writePrivate(BACKUP, JSON.stringify(original ? { existed: true, b64: original.toString('base64') } : { existed: false }));
  let text: string;
  try { text = withNotify(original?.toString('utf8') ?? null, [process.execPath, RECORDER, raw, realpathSync(PROJECT)]); }
  catch (e) { rmSync(BACKUP); return die((e as Error).message, 3); }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  noLinks(PROFILE, file);
  writePrivate(file, text);
  console.log('profile config: root notify set (recorder)');
}

function restore() {
  const file = config();
  if (!existsSync(BACKUP)) { console.log('restore: nothing to restore'); return; }
  const b = JSON.parse(readFileSync(BACKUP, 'utf8')) as { existed: boolean; b64?: string };
  noLinks(PROFILE, file);
  if (b.existed) writePrivate(file, Buffer.from(b.b64!, 'base64'));
  else rmSync(file, { force: true });
  const sha = (x: Buffer) => createHash('sha256').update(x).digest('hex');
  const same = b.existed ? sha(readFileSync(file)) === sha(Buffer.from(b.b64!, 'base64')) : !existsSync(file);
  if (!same) die('restore mismatch: the profile config differs from its backup (backup kept)', 5);
  rmSync(BACKUP);
  console.log('restore: profile config byte-identical to before the run');
}

type Row = Record<string, unknown> & { label?: string | null };
function rows(): Row[] {
  const read = (f: string) => { try { return readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row); } catch { return []; } };
  return [...read(join(RAW, 'notify.jsonl')), ...read(join(PROJECT, '.notify-check.jsonl')).map((r) => ({ ...r, fallbackFile: true }))];
}

/** The evidence projection (committed to a public repo): every field re-checked, because the raw rows are agent-writable (review 5).
 *  Only fixed enums, key names, JSON type names and booleans; counts become enums. Anything else is dropped. */
export function project(r: Row): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // gate B r1 e1 / r2: allowlists only. Label: the run labels; type: the known enum; keys: the verified notification keys. Any other key
  // is only the boolean otherKeys, never its name; shapes only for allowlisted keys.
  const LABELS = new Set(['exec', 'tui']), TYPE_OK = new Set(['agent-turn-complete']), TYPES = new Set(['array', 'null', 'string', 'number', 'boolean', 'object']);
  const KEYS = new Set(['client', 'cwd', 'input-messages', 'last-assistant-message', 'thread-id', 'turn-id', 'type']);
  if (typeof r['label'] === 'string' && LABELS.has(r['label'])) out['label'] = r['label'];
  const t = r['trailing'];
  if (Number.isSafeInteger(t)) out['trailing'] = t === 0 ? 'none' : t === 1 ? 'one' : 'many';
  if (typeof r['type'] === 'string' && TYPE_OK.has(r['type'])) out['type'] = r['type'];
  const raw = Array.isArray(r['keys']) ? r['keys'] as unknown[] : [];
  const keys = [...new Set(raw.filter((k): k is string => typeof k === 'string' && KEYS.has(k)))];
  if (Array.isArray(r['keys'])) out['keys'] = keys;
  const shapes = r['shapes'];
  if (shapes !== null && typeof shapes === 'object' && !Array.isArray(shapes)) {
    out['shapes'] = Object.fromEntries(keys.filter((k) => Object.hasOwn(shapes, k) && TYPES.has(String((shapes as Record<string, unknown>)[k])))
      .map((k) => [k, String((shapes as Record<string, unknown>)[k])]));
  }
  const unlisted = raw.some((k) => typeof k !== 'string' || !KEYS.has(k));
  if (Number.isSafeInteger(r['otherKeys']) || unlisted) out['otherKeys'] = unlisted || (r['otherKeys'] as number) > 0;
  for (const k of ['json', 'threadIdUuid', 'threadInRollout', 'turnId', 'cwdIsProject', 'procCwdIsProject', 'envSpikeRaw', 'envCodexHome', 'stdinTTY', 'fallbackFile']) {
    if (typeof r[k] === 'boolean' || r[k] === null) out[k] = r[k];
  }
  return out;
}

function reduce() {
  const all = rows().map(project);
  const fmt = (v: unknown) => (Array.isArray(v) ? v.join(',') : v !== null && typeof v === 'object' ? Object.entries(v).map(([k, t]) => k + ':' + String(t)).join(',') : String(v));
  if (!all.length) console.log('ROW none: Codex ran no notify in any start');
  for (const r of all) console.log('ROW ' + Object.entries(r).map(([k, v]) => k + '=' + fmt(v)).join(' '));
  mkdirSync(dirname(EVIDENCE), { recursive: true });
  writeFileSync(EVIDENCE, JSON.stringify({ check: 'O-T06-1 codex notify', rows: all }, null, 2) + '\n');
}

if (import.meta.main) {
  const [cmd, arg = ''] = process.argv.slice(2);
  if (cmd === 'project') {
    noLinks(BASE(PROJECT, 'XAIBO_NC_PROJECT', REPO), join(PROJECT, '.git', 'x'));
    mkdirSync(PROJECT, { recursive: true, mode: 0o700 });
    rmSync(join(PROJECT, '.notify-check.jsonl'), { force: true });
    if (!existsSync(join(PROJECT, '.git')) && spawnSync('git', ['-C', PROJECT, 'init', '-q']).status !== 0) die('git init failed', 1);
    console.log(realpathSync(PROJECT));
  } else if (cmd === 'prepare') prepare();
  else if (cmd === 'restore') restore();
  else if (cmd === 'reduce') reduce();
  else if (cmd === 'label' && /^[a-z0-9-]{1,32}$/.test(arg)) writePrivate(join(rawDir(), 'label.txt'), arg + '\n');
  else if (cmd === 'count') console.log(String(rows().filter((r) => r.label === arg).length));
  else die('usage: notify.ts project|prepare|label <l>|count <l>|restore|reduce');
}
