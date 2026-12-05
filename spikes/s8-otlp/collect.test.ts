// V1B-S8-T1 S-tests for collect.ts: the candidate profile config (merge, content switches unset, existing exporter
// refused), start loading from a synthetic raw dir, prepare/restore byte-identical on a synthetic sentinel profile, and
// reduce writing evidence without the token or any canary. Synthetic temp dirs only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadStart, withOtel } from './collect.ts';

const EP = 'http://loopback.invalid', TOKEN = 'synthetic-token-canary';
const cli = (env: Record<string, string>, ...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, 'collect.ts'), ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });

test('Claude candidate: env keys merged over existing settings, no content switch set, console,otlp only in the exporter variant', () => {
  const { text, keys } = withOtel('claude', JSON.stringify({ theme: 'dark', env: { KEEP: '1' } }), EP, TOKEN, 'base');
  const s = JSON.parse(text) as { theme: string; env: Record<string, string> };
  assert.equal(s.theme, 'dark');
  assert.equal(s.env.KEEP, '1');
  assert.equal(s.env.OTEL_EXPORTER_OTLP_PROTOCOL, 'http/json');
  assert.equal(s.env.OTEL_LOGS_EXPORTER, 'otlp');
  assert.ok(!Object.keys(s.env).some((k) => /OTEL_LOG_(USER_PROMPTS|ASSISTANT_RESPONSES|TOOL_CONTENT|TOOL_DETAILS|RAW_API_BODIES)/.test(k)), 'content switches stay unset (off)');
  assert.ok(keys.every((k) => !k.includes(TOKEN)), 'printed key names never carry the token');
  assert.equal((JSON.parse(withOtel('claude', null, EP, TOKEN, 'exporter').text) as { env: Record<string, string> }).env.OTEL_METRICS_EXPORTER, 'console,otlp');
  assert.throws(() => withOtel('claude', JSON.stringify({ env: { OTEL_LOGS_EXPORTER: 'otlp' } }), EP, TOKEN, 'base'), /EC-30/);
});

test('Codex candidate: an [otel] block appended after the existing keys; an existing [otel] or an exporter variant refused', () => {
  const orig = 'check_for_update_on_startup = false\nsandbox_mode = "danger-full-access"\n';
  const { text } = withOtel('codex', orig, EP, TOKEN, 'base');
  assert.ok(text.startsWith(orig));
  assert.match(text, /\[otel\]\nlog_user_prompt = false\nexporter = \{ otlp-http = \{ endpoint = "http:\/\/loopback\.invalid\/v1\/logs", protocol = "json"/);
  assert.match(text, /metrics_exporter = \{ otlp-http/);
  assert.throws(() => withOtel('codex', orig + '[otel]\nexporter = "none"\n', EP, TOKEN, 'base'), /EC-30/);
  assert.throws(() => withOtel('codex', orig, EP, TOKEN, 'exporter'), /not-run/);
});

test('loadStart: manifest, marks, receiver records, config error and console sink from agent.log; missing manifest = no guard', () => {
  const raw = mkdtempSync(join(tmpdir(), 's8c-')), d = join(raw, 'quick');
  mkdirSync(d);
  writeFileSync(join(d, 'start.json'), JSON.stringify({ surface: 'claude-cli', mode: 'quick', failMs: 0, guard: 'MATCH', versions: ['2.1.337', '2.1.337'] }));
  writeFileSync(join(d, 'marks.jsonl'), [{ event: 'start', at: 1 }, { event: 'exit', at: 9, code: 0 }, { event: 'end', at: 20 }].map((m) => JSON.stringify(m)).join('\n'));
  writeFileSync(join(d, 'requests.jsonl'), JSON.stringify({ at: 5, signal: 'logs', status: 200, check: 'ok', headerNames: [] }) + '\n');
  writeFileSync(join(d, 'agent.log'), "OK\n{\n  descriptor: {\n    name: 'claude_code.token.usage',\n    type: 'COUNTER'\n  },\n  dataPointType: 3,\n  dataPoints: [ { attributes: {} } ]\n}\n");
  const s = loadStart(raw, 'claude', 'quick', 0);
  assert.deepEqual([s.guard, s.versions, s.marks, s.exitCode, s.reqs.length, s.consoleSinks, s.configError, s.malformed], ['MATCH', ['2.1.337', '2.1.337'], { start: 1, exit: 9, end: 20 }, 0, 1, ['metrics'], false, false]);
  writeFileSync(join(d, 'requests.jsonl'), JSON.stringify({ at: 5, signal: 'logs', status: 200, check: 'ok', headerNames: [] }) + '\n{"at":6,"sta\n' + JSON.stringify({ at: 7, signal: 'logs', status: 200, check: 'bogus', headerNames: [] }) + '\n');
  assert.deepEqual([loadStart(raw, 'claude', 'quick', 0).malformed, loadStart(raw, 'claude', 'quick', 0).reqs.length], [true, 1], 'damaged or unknown lines invalidate the start');
  writeFileSync(join(d, 'requests.jsonl'), '');
  writeFileSync(join(d, 'agent.log'), 'error loading otel config: bad\nfailed to export claude_code.token.usage\n');
  assert.deepEqual([loadStart(raw, 'claude', 'quick', 0).configError, loadStart(raw, 'claude', 'quick', 0).consoleSinks], [true, []], 'r2-D10: a name in an error line is no console record');
  writeFileSync(join(d, 'marks.jsonl'), [{ event: 'start', at: 1 }, { event: 'damaged', at: 2 }, { event: 'exit', at: 9, code: 0 }, { event: 'end', at: 20 }].map((m) => JSON.stringify(m)).join('\n'));
  assert.equal(loadStart(raw, 'claude', 'quick', 0).malformed, true, 'r2-D7: an unknown mark');
  writeFileSync(join(d, 'marks.jsonl'), [{ event: 'start', at: 1 }, { event: 'exit', at: 9, code: 0 }, { event: 'end', at: 20 }].map((m) => JSON.stringify(m)).join('\n'));
  mkdirSync(join(raw, 'bare'));
  const bare = loadStart(raw, 'claude', 'bare', 0);
  assert.deepEqual([bare.guard, bare.versions, bare.malformed], [null, null, true], 'no manifest, no agent log: invalid');
  const a = join(raw, 'app-server');
  mkdirSync(a);
  writeFileSync(join(a, 'start.json'), JSON.stringify({ surface: 'codex-app-server', mode: 'quick', guard: 'MATCH', versions: ['0.160.0', '0.160.0'] }));
  writeFileSync(join(a, 'marks.jsonl'), JSON.stringify({ event: 'exit', at: 9, code: 0 }) + '\n');
  writeFileSync(join(a, 'agent.log'), '{"turnCompleted":false}\n');
  assert.equal(loadStart(raw, 'codex', 'app-server', 0).exitCode, 1, 'the probe fact decides completion, not its exit code');
  writeFileSync(join(a, 'agent.log'), '{"turnCompleted":true}\n');
  assert.equal(loadStart(raw, 'codex', 'app-server', 0).exitCode, 0);
});

test('r1-1: a symbolic link anywhere from the profiles root to the config is refused before any read or write', () => {
  const root = mkdtempSync(join(tmpdir(), 's8l-')), raw = join(root, 'raw'), profiles = join(root, 'profiles'), outside = join(root, 'real-claude');
  const env = { XAIBO_S8_RAW: raw, XAIBO_S8_PROFILES: profiles, XAIBO_S8_EVIDENCE: join(root, 'e.json') };
  const p = join(profiles, 'claude-a');
  mkdirSync(join(p, 'home'), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, 'settings.json'), '{"real":true}\n');
  symlinkSync(outside, join(p, 'home', '.claude'));
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  assert.equal(cli(env, 'init', 'claude').status, 0);
  writeFileSync(join(raw, 'claude', 'endpoint.json'), JSON.stringify({ port: 1, index: 0 }));
  const r = cli(env, 'prepare', 'claude', 'a');
  assert.equal(r.status, 3);
  assert.match(r.stderr, /symbolic link/);
  assert.equal(readFileSync(join(outside, 'settings.json'), 'utf8'), '{"real":true}\n', 'the linked target is untouched');
  assert.equal(existsSync(join(raw, 'claude', 'config-backup.json')), false, 'nothing was read into a backup');
  assert.equal(cli(env, 'restore', 'claude', 'a').status, 3, 'restore through a link is refused too');
});

test('r3-N1/r3-2: the project README never follows a link; the first-start check rejects an overflowed capture', () => {
  const root = mkdtempSync(join(tmpdir(), 's8j-')), proj = join(root, 'proj'), outside = join(root, 'outside.txt'), raw = join(root, 'raw');
  const env = { XAIBO_S8_PROJECT: proj, XAIBO_S8_RAW: raw, XAIBO_S8_PROFILES: join(root, 'profiles'), XAIBO_S8_EVIDENCE: join(root, 'e.json') };
  mkdirSync(proj);
  writeFileSync(outside, 'real\n');
  symlinkSync(outside, join(proj, 'README.txt'));
  assert.equal(cli(env, 'project', 'claude').status, 3);
  assert.equal(readFileSync(outside, 'utf8'), 'real\n', 'the linked target is untouched');
  const fresh = join(root, 'proj2'), ok2 = cli({ ...env, XAIBO_S8_PROJECT: fresh }, 'project', 'claude');
  assert.equal(ok2.status, 0, ok2.stderr);
  assert.equal(readFileSync(join(fresh, 'README.txt'), 'utf8'), 'synthetic readme canary for s8\n');
  assert.equal(cli(env, 'init', 'claude').status, 0);
  const d = join(raw, 'claude', 'hold');
  mkdirSync(d);
  writeFileSync(join(d, 'requests.jsonl'), JSON.stringify({ at: 5, signal: 'logs', status: 200, check: 'ok', headerNames: [] }) + '\n');
  writeFileSync(join(d, 'agent.log'), 'OK\n');
  assert.equal(cli(env, 'check', 'claude', 'hold').status, 0);
  writeFileSync(join(d, 'truncated'), '');
  assert.equal(cli(env, 'check', 'claude', 'hold').status, 1);
});

test('r2-D1/D6: a dangling link is refused and its target never created; a malformed config never echoes its text', () => {
  const root = mkdtempSync(join(tmpdir(), 's8d-')), raw = join(root, 'raw'), profiles = join(root, 'profiles'), outside = join(root, 'outside.json');
  const env = { XAIBO_S8_RAW: raw, XAIBO_S8_PROFILES: profiles, XAIBO_S8_EVIDENCE: join(root, 'e.json') };
  const p = join(profiles, 'claude-a');
  mkdirSync(join(p, 'home', '.claude'), { recursive: true });
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  symlinkSync(outside, join(p, 'home', '.claude', 'settings.json')); // dangling: outside.json does not exist
  assert.equal(cli(env, 'init', 'claude').status, 0);
  writeFileSync(join(raw, 'claude', 'endpoint.json'), JSON.stringify({ port: 1, index: 0 }));
  const r = cli(env, 'prepare', 'claude', 'a');
  assert.equal(r.status, 3);
  assert.equal(existsSync(outside), false, 'the outside target was never created');
  const p2 = join(profiles, 'claude-b');
  mkdirSync(join(p2, 'home', '.claude'), { recursive: true });
  writeFileSync(join(p2, '.xaibo-temp-profile'), '');
  writeFileSync(join(p2, 'home', '.claude', 'settings.json'), '{"token": "secret-canary-9d1", oops');
  const m = cli(env, 'prepare', 'claude', 'b');
  assert.equal(m.status, 3);
  assert.ok(!(m.stdout + m.stderr).includes('secret-canary-9d1'), 'parser text never reaches the terminal');
});

test('init, prepare, restore: only a sentinel profile; byte-identical restore; reduce writes evidence without the token', () => {
  const root = mkdtempSync(join(tmpdir(), 's8p-')), raw = join(root, 'raw'), profiles = join(root, 'profiles'), evidence = join(root, 'evidence.json');
  const env = { XAIBO_S8_RAW: raw, XAIBO_S8_PROFILES: profiles, XAIBO_S8_EVIDENCE: evidence };
  const p = join(profiles, 'claude-a'), settings = join(p, 'home', '.claude', 'settings.json');
  mkdirSync(join(p, 'home', '.claude'), { recursive: true });
  const orig = '{\n  "theme": "dark"\n}\n';
  writeFileSync(settings, orig);
  assert.equal(cli(env, 'init', 'claude').status, 0);
  assert.equal(cli(env, 'init', 'claude').status, 3, 'an earlier raw dir is never overwritten');
  writeFileSync(join(raw, 'claude', 'endpoint.json'), JSON.stringify({ port: 1, index: 0 }));
  assert.equal(cli(env, 'prepare', 'claude', 'a').status, 3, 'no sentinel: refused');
  writeFileSync(join(p, '.xaibo-temp-profile'), '');
  const prep = cli(env, 'prepare', 'claude', 'a');
  assert.equal(prep.status, 0, prep.stderr);
  const token = (JSON.parse(readFileSync(join(raw, 'claude', 'secret.json'), 'utf8')) as { token: string }).token;
  assert.ok(readFileSync(settings, 'utf8').includes(token) && !prep.stdout.includes(token));
  assert.equal(cli(env, 'prepare', 'claude', 'a', 'exporter').status, 0, 'rebuilt from the backup, not stacked');
  assert.equal(cli(env, 'restore', 'claude', 'a').status, 0);
  assert.equal(readFileSync(settings, 'utf8'), orig);
  assert.deepEqual(JSON.parse(readFileSync(join(raw, 'claude', 'restore.json'), 'utf8')), { ok: true });
  assert.equal(existsSync(join(raw, 'claude', 'config-backup.json')), false);
  const red = cli(env, 'reduce');
  assert.equal(red.status, 0, red.stderr);
  assert.ok(!readFileSync(evidence, 'utf8').includes(token) && !red.stdout.includes(token));
});
