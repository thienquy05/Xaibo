// O-T06-1 notify check: the recorder keeps no value, id or message text; the profile edit is a root notify and restores byte for byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { project, withNotify, MARK } from './notify.ts';

const HERE = import.meta.dirname;
const TID = '00000000-0000-4000-8000-0000000c0601';
const CANARY = 'notify-check-message-canary';
const NOTE = '{"type":"agent-turn-complete","thread-id":"' + TID + '","turn-id":"turn-canary-1","cwd":"@PROJECT@","input-messages":["' + CANARY + '"],"last-assistant-message":"' + CANARY + '"}';
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'nc-')));

function record(arg: string[], o: { rawOk?: boolean } = {}) {
  const base = tmp(), raw = join(base, 'raw'), proj = join(base, 'proj'), home = join(base, 'codex');
  if (o.rawOk !== false) mkdirSync(raw);
  mkdirSync(proj); mkdirSync(join(home, 'sessions', '2026', '01'), { recursive: true });
  writeFileSync(join(home, 'sessions', '2026', '01', 'rollout-2026-01-01T00-00-00-' + TID + '.jsonl'), '');
  if (o.rawOk !== false) writeFileSync(join(raw, 'label.txt'), 'exec\n');
  const r = spawnSync(process.execPath, [join(HERE, 'recorder.mjs'), raw, proj, ...arg.map((a) => a.replace('@PROJECT@', proj))],
    { cwd: proj, env: { PATH: '/usr/bin:/bin', CODEX_HOME: home, XAIBO_SPIKE_RAW: raw }, encoding: 'utf8' });
  const file = o.rawOk === false ? join(proj, '.notify-check.jsonl') : join(raw, 'notify.jsonl');
  return { r, text: existsSync(file) ? readFileSync(file, 'utf8') : '' };
}

test('recorder: key names, enum type, JSON types and booleans only; never a value, id or message text', () => {
  const { r, text } = record([NOTE]);
  assert.equal(r.status, 0); assert.equal(r.stdout + r.stderr, '');
  const row = JSON.parse(text);
  assert.deepEqual(row.keys, ['cwd', 'input-messages', 'last-assistant-message', 'thread-id', 'turn-id', 'type']);
  assert.equal(row.type, 'agent-turn-complete'); assert.equal(row.trailing, 1); assert.equal(row.json, true); assert.equal(row.label, 'exec');
  assert.deepEqual(row.shapes, { cwd: 'string', 'input-messages': 'array', 'last-assistant-message': 'string', 'thread-id': 'string', 'turn-id': 'string', type: 'string' });
  assert.equal(row.threadIdUuid, true); assert.equal(row.threadInRollout, true); assert.equal(row.turnId, true);
  assert.equal(row.cwdIsProject, true); assert.equal(row.procCwdIsProject, true); assert.equal(row.envSpikeRaw, true); assert.equal(row.envCodexHome, true);
  for (const s of [CANARY, TID, 'turn-canary-1']) assert.ok(!text.includes(s), s);
});

test('recorder: two trailing args, non-JSON last arg, and the fallback file when raw is not writable', () => {
  const two = JSON.parse(record(['extra', '{not json']).text);
  assert.equal(two.trailing, 2); assert.equal(two.json, false); assert.equal(two.type, null);
  const fb = record([NOTE], { rawOk: false });
  assert.equal(JSON.parse(fb.text).json, true);
});

test('withNotify: a root notify first, everything else parses unchanged; refusals', () => {
  const orig = 'model = "m"\n\n[projects."/tmp/p"]\ntrust_level = "trusted"\n';
  const argv = ['/usr/bin/node', '/tmp/a "b"\\c.mjs', '/tmp/raw', '/tmp/proj'];
  const out = withNotify(orig, argv);
  assert.ok(out.startsWith(MARK + '\nnotify = ['));
  assert.ok(out.endsWith(orig));
  const d = parse(out) as Record<string, unknown>;
  assert.deepEqual(d['notify'], argv);
  assert.deepEqual({ ...d, notify: undefined }, { ...(parse(orig) as Record<string, unknown>), notify: undefined });
  assert.deepEqual((parse(withNotify(null, argv)) as Record<string, unknown>)['notify'], argv);
  for (const bad of ['notify = ["x"]\n', '  "notify" = []\n']) assert.throws(() => withNotify(bad, argv), /already has a notify/);
  assert.throws(() => withNotify(orig, ['/bin/x\ny']), /control character/);
});

test('project: only re-checked recorder fields reach the evidence; counts become enums; tampered values dropped', () => {
  assert.deepEqual(project({ label: 'exec', type: 'agent-turn-complete', threadId: TID, message: CANARY, keys: ['type'], trailing: 1, otherKeys: 0, json: true }),
    { label: 'exec', trailing: 'one', type: 'agent-turn-complete', keys: ['type'], otherKeys: false, json: true });
  const bad = project({ label: CANARY + ' x', type: TID + ' ', keys: ['type', CANARY + '/x', 7], shapes: { type: CANARY, keys: 'string' }, json: CANARY, turnId: 'yes', trailing: 2 });
  assert.deepEqual(bad, { trailing: 'many', keys: ['type'], shapes: {}, otherKeys: true });
  // gate B r1 e1: a well-formed but unknown type and an id-shaped key never reach the evidence (no trailing-space trick)
  const SID = '00000000-0000-4000-8000-000000000001';
  assert.deepEqual(project({ type: SID, keys: ['type', SID, 'turn12345'] }), { keys: ['type'], otherKeys: true });
});

function cli(env: Record<string, string>, ...args: string[]) {
  return spawnSync(process.execPath, [join(HERE, 'notify.ts'), ...args], { env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' });
}

test('prepare/restore: sentinel required, an existing notify refused (nothing changed), restore byte-identical or removal', () => {
  const base = tmp(), profiles = join(base, 'profiles'), cfgDir = join(profiles, 'codex-a', 'home', '.codex');
  const env = { XAIBO_NC_RAW: join(base, 'raw'), XAIBO_NC_PROJECT: join(base, 'proj'), XAIBO_NC_PROFILES: profiles, XAIBO_NC_EVIDENCE: join(base, 'ev.json') };
  mkdirSync(cfgDir, { recursive: true });
  assert.equal(cli(env, 'project').status, 0);
  assert.equal(cli(env, 'prepare').status, 3, 'no sentinel');
  writeFileSync(join(profiles, 'codex-a', '.xaibo-temp-profile'), '');
  const orig = Buffer.from('model = "m" # comment\r\n[x]\ny = 1\n');
  writeFileSync(join(cfgDir, 'config.toml'), orig);
  const p = cli(env, 'prepare');
  assert.equal(p.status, 0, p.stderr);
  const d = parse(readFileSync(join(cfgDir, 'config.toml'), 'utf8')) as Record<string, unknown>;
  assert.equal((d['notify'] as string[])[1], join(HERE, 'recorder.mjs'));
  assert.equal(cli(env, 'prepare').status, 3, 'a second prepare before restore');
  assert.equal(cli(env, 'restore').status, 0);
  assert.ok(readFileSync(join(cfgDir, 'config.toml')).equals(orig));
  writeFileSync(join(cfgDir, 'config.toml'), 'notify = ["mine"]\n');
  assert.equal(cli(env, 'prepare').status, 3);
  assert.equal(readFileSync(join(cfgDir, 'config.toml'), 'utf8'), 'notify = ["mine"]\n');
  assert.equal(cli(env, 'restore').stdout.trim(), 'restore: nothing to restore');
});

// gate B r2 e1: allowlists only. A label outside the run labels, any key outside the verified notification keys (even a plain word) and
// its shape never reach the evidence; an unlisted key is only otherKeys = true, never its name. The verified row passes unchanged.
test('project: label, keys and shapes from allowlists only; an unlisted key becomes otherKeys = true, never its name', () => {
  const VERIFIED = ['client', 'cwd', 'input-messages', 'last-assistant-message', 'thread-id', 'turn-id', 'type'];
  const shapes = Object.fromEntries(VERIFIED.map((k) => [k, k === 'input-messages' ? 'array' : 'string']));
  assert.deepEqual(project({ label: 'tui', keys: VERIFIED, shapes, otherKeys: 0 }), { label: 'tui', keys: VERIFIED, shapes, otherKeys: false });
  const SID = '00000000-0000-4000-8000-000000000002';
  const out = project({ label: 'secretlabel', keys: ['type', 'project-alpha', SID, 'cwd'], shapes: { type: 'string', 'project-alpha': 'string', [SID]: 'string', cwd: 'string' }, otherKeys: 0 });
  assert.deepEqual(out, { keys: ['type', 'cwd'], shapes: { type: 'string', cwd: 'string' }, otherKeys: true });
  for (const s of ['secretlabel', 'project-alpha', SID]) assert.ok(!JSON.stringify(out).includes(s), s);
  assert.deepEqual(project({ label: 'exec', keys: ['type'], otherKeys: 2 }), { label: 'exec', keys: ['type'], otherKeys: true }, 'the recorder\'s own count of unlisted names');
});
