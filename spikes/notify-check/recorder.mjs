// O-T06-1 notify recorder (V1B-T06, D-B-12; owner choice 2026-12-06): the disposable Codex profile's root notify, run by Codex as
// `node recorder.mjs <raw> <project> <appended args...>`. One row per call of key names, an enum type, JSON types and booleans in
// <raw>/notify.jsonl (else <project>/.notify-check.jsonl when the agent's sandbox refuses the raw dir); never a value, id or message
// text. Prints nothing, always exits 0.
import { appendFileSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isatty } from 'node:tty';
import { join } from 'node:path';

const [raw = '', project = '', ...rest] = process.argv.slice(2);
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
const row = { label: null, trailing: rest.length, json: false, type: null, keys: [], otherKeys: 0, shapes: {}, threadIdUuid: false,
  threadInRollout: null, turnId: false, cwdIsProject: null, procCwdIsProject: real(process.cwd()) === real(project),
  envSpikeRaw: Boolean(process.env.XAIBO_SPIKE_RAW), envCodexHome: Boolean(process.env.CODEX_HOME), stdinTTY: isatty(0) };
try { row.label = readFileSync(join(raw, 'label.txt'), 'utf8').trim().replace(/[^a-z0-9-]/g, '').slice(0, 32) || null; } catch { /* unlabelled */ }

/** True when a rollout file under CODEX_HOME/sessions (depth <= 5) names this thread id; null without CODEX_HOME. */
function inRollout(id) {
  const home = process.env.CODEX_HOME;
  if (!home) return null;
  const walk = (dir, depth) => {
    let ents = [];
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    return ents.some((e) => (e.isDirectory() ? depth < 5 && walk(join(dir, e.name), depth + 1) : e.name.includes(id)));
  };
  return walk(join(home, 'sessions'), 0);
}

try {
  const n = JSON.parse(rest.at(-1) ?? '');
  if (n && typeof n === 'object' && !Array.isArray(n)) {
    row.json = true;
    const all = Object.keys(n);
    row.keys = all.filter((k) => /^[A-Za-z0-9_-]{1,64}$/.test(k)).sort();
    row.otherKeys = all.length - row.keys.length;
    row.shapes = Object.fromEntries(row.keys.map((k) => [k, Array.isArray(n[k]) ? 'array' : n[k] === null ? 'null' : typeof n[k]]));
    if (typeof n.type === 'string' && /^[a-z0-9-]{1,64}$/.test(n.type)) row.type = n.type;
    const tid = n['thread-id'];
    row.threadIdUuid = typeof tid === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tid);
    row.threadInRollout = typeof tid === 'string' && tid.length >= 8 && tid.length <= 128 ? inRollout(tid) : null;
    row.turnId = typeof n['turn-id'] === 'string' && n['turn-id'].length > 0;
    row.cwdIsProject = typeof n.cwd === 'string' ? real(n.cwd) === real(project) : null;
  }
} catch { /* not JSON: json stays false */ }

const line = JSON.stringify(row) + '\n';
try { appendFileSync(join(raw, 'notify.jsonl'), line, { mode: 0o600 }); }
catch { try { appendFileSync(join(project, '.notify-check.jsonl'), line, { mode: 0o600 }); } catch { /* nothing to record into */ } }
