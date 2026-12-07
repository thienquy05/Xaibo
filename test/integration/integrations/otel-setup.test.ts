// XAIBO-PROD-730 (V1B-T04a; EC-30, S-19, SEC2, D-B-08; design .handoff/v1b-t04-design.md r1): OTel exporter setup on synthetic
// disposable profiles through the service functions (Connect wiring is T04b). Claude: settings.json env keys (S8 syntax);
// Codex: the config.toml marker block. An existing exporter is detected and never replaced without the explicit choice
// (replace), unsupported layouts refuse; Keep records nothing. Apply creates the otlp registration and writes the token into the
// agent config only; preview diffs carry the placeholder and never the owner's exporter credentials; removal revokes first, then
// restores the original bytes (and mode); unrelated edits survive; an edited block is a conflict with access still removed. The
// boot sweep revokes otlp registrations without an applied otel entry. Synthetic data only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'smol-toml';
import { ConfigError, readManifest, recordEntry, revert, type Bounds } from '../../../src/service/config/transaction.ts';
import { claudeOtelOffer, codexOtelOffer, TOKEN_PLACEHOLDER } from '../../../src/service/catalog/setup-plans.ts';
import { installOtel, otelPlan, sweepOtlp, type OtelOptions } from '../../../src/service/integrations/otel.ts';
import { addRegistration, openRegistry, readRegistrations } from '../../../src/service/receivers/registrations.ts';
import { reconcile } from '../../../src/service/integrations/reconcile.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xotel-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const KEY = 'p-otel-1', PORT = 39318, CLAUDE_V = '2.1.337', CODEX_V = '0.160.0';
const VENDOR_SECRET = 'vendor-secret-7Qx';
function world() {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xotel-')));
  dirs.push(base);
  const claude = join(base, 'a', '.claude'), codex = join(base, 'c', '.codex'), managed = join(base, 'managed'), dataDir = join(base, 'data');
  for (const d of [claude, codex, managed, dataDir]) mkdirSync(d, { recursive: true, mode: 0o755 });
  const bounds: Bounds = { root: base, denied: [join(base, 'real')] };
  const o = (agent: 'claude' | 'codex', extra: Partial<OtelOptions> = {}): OtelOptions => ({ dataDir, agent, profileKey: KEY, dir: agent === 'claude' ? claude : codex, bounds, port: PORT, ...extra });
  return { base, claude, codex, managed, dataDir, bounds, o, settings: join(claude, 'settings.json'), toml: join(codex, 'config.toml') };
}
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ConfigError ? e.code : String(e); } return 'none'; };
const json = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as Record<string, Record<string, string>>;
const mode = (f: string) => statSync(f).mode & 0o777;

test('EC-30 Claude, absent: preview carries the placeholder; apply writes the S8 env keys, a registration and 0600; removal revokes and restores bytes and mode', () => {
  const w = world();
  const original = '{\n  "model": "sonnet"\n}\n';
  writeFileSync(w.settings, original, { mode: 0o644 });
  chmodSync(w.settings, 0o644);
  assert.deepEqual(claudeOtelOffer(w.claude, w.managed, CLAUDE_V, []), { state: 'absent' });
  const preview = otelPlan(w.o('claude'));
  assert.ok(JSON.stringify(preview.diff).includes(TOKEN_PLACEHOLDER));
  const entry = installOtel(w.o('claude'), preview);
  const env = json(w.settings)['env']!;
  assert.equal(env['CLAUDE_CODE_ENABLE_TELEMETRY'], '1');
  assert.equal(env['OTEL_LOGS_EXPORTER'], 'otlp');
  assert.equal(env['OTEL_METRICS_EXPORTER'], 'otlp');
  assert.equal(env['OTEL_EXPORTER_OTLP_PROTOCOL'], 'http/json');
  assert.equal(env['OTEL_EXPORTER_OTLP_ENDPOINT'], 'http://127.0.0.1:' + PORT);
  assert.equal(Object.keys(env).some((k) => k.startsWith('OTEL_TRACES') || k.startsWith('OTEL_LOG_')), false, 'no traces or content switch');
  const token = /^x-xaibo-token=(.+)$/.exec(env['OTEL_EXPORTER_OTLP_HEADERS']!)?.[1] ?? '';
  assert.ok(token.length >= 40 && token !== TOKEN_PLACEHOLDER);
  assert.ok(!JSON.stringify(preview).includes(token), 'the preview never held the token');
  const reg = openRegistry(w.dataDir).verifyToken(token);
  assert.ok(reg && reg.agent === 'claude' && reg.profile_key === KEY && reg.channel === 'otlp' && reg.id === entry.registration);
  assert.equal(mode(w.settings), 0o600, 'a credential holder is owner-only');
  assert.equal(entry.route, 'claude-otel');
  assert.equal(entry.state, 'applied');
  assert.equal(claudeOtelOffer(w.claude, w.managed, CLAUDE_V, readManifest(w.dataDir)).state, 'connected');
  const r = revert(entry, { dataDir: w.dataDir, bounds: w.bounds });
  assert.equal(r.result, 'restored');
  assert.equal(openRegistry(w.dataDir).verifyToken(token), null, 'revoked');
  assert.equal(readFileSync(w.settings, 'utf8'), original);
  assert.equal(mode(w.settings), 0o644, 'mode restored');
  assert.deepEqual(readManifest(w.dataDir), []);
});

test('EC-30 Claude, existing exporter: Keep is the default (no plan without replace); replace masks the old values and restores them', () => {
  const w = world();
  const original = JSON.stringify({ env: { OTEL_METRICS_EXPORTER: 'console', OTEL_EXPORTER_OTLP_HEADERS: 'api-key=' + VENDOR_SECRET, KEEP_ME: '1' } }, null, 2) + '\n';
  writeFileSync(w.settings, original);
  assert.deepEqual(claudeOtelOffer(w.claude, w.managed, CLAUDE_V, []), { state: 'existing', layout: 'supported', contentOn: false });
  assert.equal(code(() => otelPlan(w.o('claude'))), 'existing', 'never replaced without the explicit choice');
  assert.equal(readRegistrations(w.dataDir)?.length ?? 0, 0);
  const preview = otelPlan(w.o('claude', { replace: true }));
  assert.ok(!JSON.stringify(preview.diff).includes(VENDOR_SECRET), 'the owner\'s exporter credentials never in the diff');
  const entry = installOtel(w.o('claude', { replace: true }), preview);
  assert.equal(json(w.settings)['env']!['KEEP_ME'], '1');
  revert(entry, { dataDir: w.dataDir, bounds: w.bounds });
  assert.equal(readFileSync(w.settings, 'utf8'), original, 'old values back, byte-identical');
});

test('EC-30 Claude: traces, signal-specific keys and a headers helper make replace unsupported; managed telemetry is policy; other versions unverified', () => {
  const w = world();
  for (const env of [{ OTEL_TRACES_EXPORTER: 'otlp' }, { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: 'https://v.example' }, { OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'https://v.example' }, { OTEL_EXPORTER_OTLP_METRICS_HEADERS: 'k=v' }]) {
    writeFileSync(w.settings, JSON.stringify({ env }));
    assert.equal((claudeOtelOffer(w.claude, w.managed, CLAUDE_V, []) as { layout?: string }).layout, 'unsupported', JSON.stringify(env));
    assert.equal(code(() => otelPlan(w.o('claude', { replace: true }))), 'layout');
  }
  writeFileSync(w.settings, JSON.stringify({ otelHeadersHelper: '/bin/echo' }));
  assert.equal((claudeOtelOffer(w.claude, w.managed, CLAUDE_V, []) as { layout?: string }).layout, 'unsupported');
  writeFileSync(w.settings, JSON.stringify({ env: { OTEL_LOG_USER_PROMPTS: '1' } }));
  assert.deepEqual(claudeOtelOffer(w.claude, w.managed, CLAUDE_V, []), { state: 'existing', layout: 'supported', contentOn: true });
  writeFileSync(w.settings, '{}');
  writeFileSync(join(w.managed, 'managed-settings.json'), JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1' } }));
  assert.deepEqual(claudeOtelOffer(w.claude, w.managed, CLAUDE_V, []), { state: 'policy' });
  writeFileSync(join(w.managed, 'managed-settings.json'), JSON.stringify({ otelHeadersHelper: '/bin/echo' }));
  assert.deepEqual(claudeOtelOffer(w.claude, w.managed, CLAUDE_V, []), { state: 'policy' });
  rmSync(join(w.managed, 'managed-settings.json'));
  assert.deepEqual(claudeOtelOffer(w.claude, w.managed, '2.1.336', []), { state: 'unverified' });
  assert.deepEqual(claudeOtelOffer(w.claude, w.managed, null, []), { state: 'unverified' });
  assert.deepEqual(codexOtelOffer(w.codex, '0.161.0', []), { state: 'unverified' });
});

test('EC-30 Codex: absent appends the block with metrics_exporter; existing table only by replace, credentials masked; round trips byte-identical', () => {
  const w = world();
  const plain = 'model = "o3"\n';
  writeFileSync(w.toml, plain);
  assert.deepEqual(codexOtelOffer(w.codex, CODEX_V, []), { state: 'absent' });
  const e1 = installOtel(w.o('codex'), otelPlan(w.o('codex')));
  const otel = (parse(readFileSync(w.toml, 'utf8')) as Record<string, Record<string, Record<string, Record<string, string>>>>)['otel']!;
  assert.equal(otel['metrics_exporter']!['otlp-http']!['endpoint'], `http://127.0.0.1:${PORT}/v1/metrics`);
  assert.equal(otel['exporter']!['otlp-http']!['protocol'], 'json');
  const token = (otel['exporter']!['otlp-http']!['headers'] as unknown as Record<string, string>)['x-xaibo-token']!;
  assert.equal(openRegistry(w.dataDir).verifyToken(token)?.agent, 'codex');
  assert.equal(e1.route, 'codex-otel');
  assert.equal(codexOtelOffer(w.codex, CODEX_V, readManifest(w.dataDir)).state, 'connected');
  revert(e1, { dataDir: w.dataDir, bounds: w.bounds });
  assert.equal(readFileSync(w.toml, 'utf8'), plain);
  assert.equal(openRegistry(w.dataDir).verifyToken(token), null);

  const vendor = '[otel]\nexporter = { otlp-http = { endpoint = "https://vendor.example/v1/logs", protocol = "binary", headers = { "api-key" = "' + VENDOR_SECRET + '" } } }\n';
  writeFileSync(w.toml, vendor);
  assert.deepEqual(codexOtelOffer(w.codex, CODEX_V, []), { state: 'existing', layout: 'supported', contentOn: false });
  assert.equal(code(() => otelPlan(w.o('codex'))), 'existing');
  const p = otelPlan(w.o('codex', { replace: true }));
  assert.ok(!JSON.stringify(p.diff).includes(VENDOR_SECRET) && !JSON.stringify(p.diff).includes('vendor.example'), 'no foreign destination or credential in the diff');
  const e2 = installOtel(w.o('codex', { replace: true }), p);
  revert(e2, { dataDir: w.dataDir, bounds: w.bounds });
  assert.equal(readFileSync(w.toml, 'utf8'), vendor);

  writeFileSync(w.toml, 'otel.exporter = "none"\n');
  assert.deepEqual(codexOtelOffer(w.codex, CODEX_V, []), { state: 'existing', layout: 'unsupported', contentOn: false });
  assert.equal(code(() => otelPlan(w.o('codex', { replace: true }))), 'layout');
  writeFileSync(w.toml, '[otel]\nlog_user_prompt = true\n');
  assert.equal((codexOtelOffer(w.codex, CODEX_V, []) as { contentOn?: boolean }).contentOn, true);
});

test('structural revert keeps unrelated edits; an edited block is a conflict and access is still removed; reconcile reads the TOML entry', () => {
  const w = world();
  writeFileSync(w.toml, 'model = "o3"\n');
  const e = installOtel(w.o('codex'), otelPlan(w.o('codex')));
  const target = () => ({ dir: w.codex, file: w.toml, routes: ['codex-otel' as const] });
  const rep = reconcile({ dataDir: w.dataDir, denied: w.bounds.denied, profiles: [{ id: KEY, agent: 'codex', root: w.codex, origin: 'manual' }], target, permitted: () => true });
  assert.equal(rep.status === 'ready' && rep.entries[0]?.state, 'connected');
  writeFileSync(w.toml, readFileSync(w.toml, 'utf8').replace('model = "o3"', 'model = "o4"'));
  assert.equal(revert(e, { dataDir: w.dataDir, bounds: w.bounds }).result, 'structural');
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o4"\n', 'the owner\'s edit kept, Xaibo\'s block gone');

  const e2 = installOtel(w.o('codex'), otelPlan(w.o('codex')));
  const edited = readFileSync(w.toml, 'utf8').replace('/v1/metrics', '/v1/other');
  writeFileSync(w.toml, edited);
  const r = revert(e2, { dataDir: w.dataDir, bounds: w.bounds });
  assert.ok(r.conflicts.length > 0, 'a conflict');
  assert.equal(readFileSync(w.toml, 'utf8'), edited, 'file untouched');
  assert.equal((readRegistrations(w.dataDir) ?? []).length, 0, 'access removed anyway');
});

test('no authorized orphan: a failed apply leaves no registration; the sweep revokes registrations without an applied otel entry', () => {
  const w = world();
  writeFileSync(w.settings, '{}');
  const preview = otelPlan(w.o('claude'));
  writeFileSync(w.settings, '{"changed": true}');
  assert.equal(code(() => installOtel(w.o('claude'), preview)), 'changed', 'the file changed since the preview');
  assert.equal((readRegistrations(w.dataDir) ?? []).length, 0);
  assert.equal(code(() => installOtel(w.o('claude', { afterRename: () => { throw new Error('crash'); } }), otelPlan(w.o('claude')))), 'Error: crash');
  assert.equal((readRegistrations(w.dataDir) ?? []).length, 0, 'removed on a throw after the registration');
  writeFileSync(w.settings, '{}');
  for (const e of readManifest(w.dataDir)) revert(e, { dataDir: w.dataDir, bounds: w.bounds });

  writeFileSync(w.toml, '');
  const ok = installOtel(w.o('codex'), otelPlan(w.o('codex')));
  addRegistration(w.dataDir, { agent: 'claude', profileKey: KEY, channel: 'otlp' }); // an orphan (e.g. a crash before the entry)
  addRegistration(w.dataDir, { agent: 'codex', profileKey: KEY }); // report channel: never swept
  assert.equal(sweepOtlp(w.dataDir), 1);
  assert.deepEqual((readRegistrations(w.dataDir) ?? []).map((r) => r.channel).sort(), ['otlp', 'report']);
  recordEntry(w.dataDir, { ...ok, state: 'pending' }); // interrupted before applied
  assert.equal(sweepOtlp(w.dataDir), 1);
  assert.deepEqual((readRegistrations(w.dataDir) ?? []).map((r) => r.channel), ['report']);

  // review L1: an unreadable manifest revokes nothing (null: the receiver stays closed instead)
  addRegistration(w.dataDir, { agent: 'claude', profileKey: KEY, channel: 'otlp' });
  writeFileSync(join(w.dataDir, 'integrations', 'manifest.json'), '{not json', { mode: 0o600 });
  assert.equal(sweepOtlp(w.dataDir), null);
  assert.equal((readRegistrations(w.dataDir) ?? []).filter((r) => r.channel === 'otlp').length, 1);
});

test('XAIBO-PROD-734 (V1B-T05b, review r1 F6): the sweep revokes only Connect-owned (claude, codex) otlp registrations; a generic one stays', () => {
  const w = world();
  addRegistration(w.dataDir, { agent: 'acme-agent', profileKey: KEY, channel: 'otlp' });
  addRegistration(w.dataDir, { agent: 'codex', profileKey: KEY, channel: 'otlp' }); // no applied entry: an orphan
  assert.equal(sweepOtlp(w.dataDir), 1);
  assert.deepEqual((readRegistrations(w.dataDir) ?? []).map((r) => r.agent), ['acme-agent']);
  assert.equal(sweepOtlp(w.dataDir), 0, 'a generic otlp registration lives until dev-cli revoke');
});

test('review M1: the engine revert() revokes an otel entry for every caller (Disconnect, Uninstall, the dev CLI)', () => {
  const w = world();
  writeFileSync(w.settings, '{}');
  const e = installOtel(w.o('claude'), otelPlan(w.o('claude')));
  assert.equal((readRegistrations(w.dataDir) ?? []).length, 1);
  writeFileSync(w.settings, '{"other": 1}'); // every owned value gone: a structural revert, still revoked
  revert(e, { dataDir: w.dataDir, bounds: w.bounds });
  assert.equal((readRegistrations(w.dataDir) ?? []).length, 0);
});

// Gate B r2 (GB-2, XAIBO-PROD-742): Xaibo's block sets logs and metrics only, so an [otel] that also exports traces somewhere is a layout
// Xaibo cannot take over without losing that destination: unsupported. trace_exporter = "none" leaves the table supported.
test('codexOtelOffer: an [otel] trace_exporter other than "none" is an unsupported layout', () => {
  const w = world();
  for (const t of ['{ otlp-http = { endpoint = "https://vendor.example/v1/traces", protocol = "json" } }', '"otlp-grpc"']) {
    writeFileSync(w.toml, '[otel]\ntrace_exporter = ' + t + '\n');
    assert.deepEqual(codexOtelOffer(w.codex, CODEX_V, []), { state: 'existing', layout: 'unsupported', contentOn: false }, t);
  }
  writeFileSync(w.toml, '[otel]\ntrace_exporter = "none"\n');
  assert.deepEqual(codexOtelOffer(w.codex, CODEX_V, []), { state: 'existing', layout: 'supported', contentOn: false });
});

// DL-B8 (XAIBO-PROD-749, V1B-CL; security review r1 #12): a structural revert (the Codex TOML text inverse, the Claude JSON strip) gives
// the file back its pre-apply mode while it still has the mode Xaibo set, as the byte restore does; never while a conflict leaves Xaibo's
// values in the file; an owner chmod since the apply wins; a manifest preMode outside the permission bits is refused.
test('DL-B8: a structural revert restores the pre-apply mode; conflicts stay 0600; an owner chmod wins', () => {
  const w = world();
  const ro = { dataDir: w.dataDir, bounds: w.bounds };
  const clean = (f: string) => { const s = readFileSync(f, 'utf8'); assert.ok(!s.includes('x-xaibo-token') && !s.includes('127.0.0.1:' + PORT), f); };
  writeFileSync(w.toml, 'model = "o3"\n');
  chmodSync(w.toml, 0o644);
  const e = installOtel(w.o('codex'), otelPlan(w.o('codex')));
  assert.equal(mode(w.toml), 0o600);
  writeFileSync(w.toml, readFileSync(w.toml, 'utf8').replace('model = "o3"', 'model = "o4"'));
  assert.equal(revert(e, ro).result, 'structural');
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o4"\n');
  clean(w.toml);
  assert.equal(mode(w.toml), 0o644, 'TOML text inverse');

  writeFileSync(w.settings, '{}');
  chmodSync(w.settings, 0o644);
  const c = installOtel(w.o('claude'), otelPlan(w.o('claude')));
  writeFileSync(w.settings, JSON.stringify({ ...json(w.settings), other: { x: '1' } }));
  assert.equal(revert(c, ro).result, 'structural');
  assert.deepEqual(json(w.settings), { other: { x: '1' } });
  clean(w.settings);
  assert.equal(mode(w.settings), 0o644, 'JSON strip');

  // a JSON conflict: the owner appended a header, so the token text stays in the file: the mode stays owner-only
  const c2 = installOtel(w.o('claude'), otelPlan(w.o('claude')));
  const s = json(w.settings);
  s['env']!['OTEL_EXPORTER_OTLP_HEADERS'] += ',x-other=1';
  writeFileSync(w.settings, JSON.stringify(s));
  const rc = revert(c2, ro);
  assert.ok(rc.result === 'structural' && rc.conflicts.length > 0);
  assert.equal(mode(w.settings), 0o600, 'a conflict keeps the token text: not widened');

  // a TOML conflict writes nothing
  writeFileSync(w.toml, 'model = "o3"\n');
  chmodSync(w.toml, 0o644);
  const e2 = installOtel(w.o('codex'), otelPlan(w.o('codex')));
  const edited = readFileSync(w.toml, 'utf8').replace('/v1/metrics', '/v1/other');
  writeFileSync(w.toml, edited);
  assert.ok(revert(e2, ro).conflicts.length > 0);
  assert.equal(readFileSync(w.toml, 'utf8'), edited);
  assert.equal(mode(w.toml), 0o600);

  const w2 = world();
  writeFileSync(w2.toml, 'model = "o3"\n');
  chmodSync(w2.toml, 0o644);
  const e3 = installOtel(w2.o('codex'), otelPlan(w2.o('codex')));
  chmodSync(w2.toml, 0o640);
  writeFileSync(w2.toml, readFileSync(w2.toml, 'utf8').replace('model = "o3"', 'model = "o5"'));
  assert.equal(revert(e3, { dataDir: w2.dataDir, bounds: w2.bounds }).result, 'structural');
  assert.equal(mode(w2.toml), 0o640, 'the owner chmod wins');

  const w3 = world();
  writeFileSync(w3.toml, 'model = "o3"\n');
  chmodSync(w3.toml, 0o644);
  const e4 = installOtel(w3.o('codex'), otelPlan(w3.o('codex')));
  assert.equal(code(() => revert({ ...e4, preMode: 0o4755 }, { dataDir: w3.dataDir, bounds: w3.bounds })), 'manifest', 'preMode is permission bits only');
});
