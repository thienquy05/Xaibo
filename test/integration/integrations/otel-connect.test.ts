// XAIBO-PROD-731 (V1B-T04b; EC-30, §6.16.4, D-B-10; design .handoff/v1b-t04-design.md "T04b plan" r1): OTel telemetry through
// Connect on synthetic disposable profiles with a fake receiver handle (no bind). previewTelemetry holds the port, builds the
// placeholder plan and releases; applyTelemetry (under the lock) installs it and answers the entry id only, then the receiver syncs
// after the lock; a moved port or a changed file asks for a fresh preview. An existing exporter needs the explicit replace. Disconnect
// and the route-scoped removal revert otel entries (Codex config.toml included) and revoke. telemetryState reports configured,
// port-changed (only while listening) and access-removed. Synthetic data only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeContext } from '../../helpers/fake-claude.ts';
import { createConnect, type ConnectContext } from '../../../src/service/integrations/connect.ts';
import { addRegistration, readRegistrations, removeRegistration } from '../../../src/service/receivers/registrations.ts';
import { TOKEN_PLACEHOLDER } from '../../../src/service/catalog/setup-plans.ts';
import type { Profile } from '../../../src/service/catalog/detect.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xoc-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const P1 = '00000000-0000-4000-8000-0000000d7001', CX = '00000000-0000-4000-8000-0000000d7002', AG = '00000000-0000-4000-8000-0000000d7003';
type R = { status: string; [k: string]: unknown };
async function world(o: { claudeVersion?: string; receiver?: boolean; real?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xoc-')));
  dirs.push(base);
  const helpers = join(base, 'helpers'), managed = join(base, 'managed'), dataDir = join(base, 'data');
  const claude = join(base, 'a', '.claude'), codex = join(base, 'c', '.codex');
  for (const d of [claude, codex, helpers, managed, dataDir, join(base, 'g', '.gemini', 'antigravity-cli')]) mkdirSync(d, { recursive: true, mode: 0o755 });
  for (const h of ['xaibo-hook', 'xaibo-report', 'xaibo-forwarder', 'xaibo-statusline']) writeFileSync(join(helpers, h), '#!/bin/sh\nexit 0\n');
  const c = await claudeContext({ version: o.claudeVersion ?? '2.1.337' });
  const codexDet = { agent: 'codex', state: 'detected' as const, path: join(helpers, 'xaibo-hook'), manual: false, version: '0.160.0', id: { dev: 1, ino: 1, size: 1, mtimeMs: 1, ctimeMs: 1 } };
  const rx = { port: 39318, listening: true, holds: 0, released: 0, syncs: 0 };
  const otlp = {
    hold: async () => { rx.holds++; let done = false; return { port: rx.port, release: () => { if (!done) { done = true; rx.released++; } } }; },
    sync: async () => { rx.syncs++; },
    receiver: () => (rx.listening ? { port: rx.port } : null),
  };
  if (o.real) chmodSync(claude, 0o700);
  const ctx: ConnectContext = { dataDir, denied: [join(base, 'real'), ...(o.real ? [claude] : [])], allowed: [base], claudeManagedDir: managed, ...c,
    ...(o.real ? { realProfiles: true, realRoots: { claude: [claude] } } : {}),
    detection: (a) => (a === 'codex' ? codexDet : c.detection(a)),
    helpers: { hook: join(helpers, 'xaibo-hook'), forwarder: join(helpers, 'xaibo-forwarder'), statusline: join(helpers, 'xaibo-statusline') },
    ...(o.receiver === false ? {} : { otlp: () => otlp }) };
  const profiles: Profile[] = [{ id: P1, agent: 'claude', root: claude, origin: o.real ? 'default' : 'manual' }, { id: CX, agent: 'codex', root: codex, origin: 'manual' },
    { id: AG, agent: 'agy', root: join(base, 'g', '.gemini', 'antigravity-cli'), origin: 'manual' }];
  return { c: createConnect(ctx), dataDir, rx, profiles, p: (id: string) => profiles.find((x) => x.id === id)!, settings: join(claude, 'settings.json'), toml: join(codex, 'config.toml') };
}
const regs = (dataDir: string) => readRegistrations(dataDir) ?? [];

test('Claude: preview holds and releases the port, carries the placeholder; apply installs, answers the entry id only, syncs after', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.settings, '{}\n');
  const pv = await w.c.previewTelemetry(w.p(P1), false, owner) as R;
  assert.equal(pv.status, 'preview');
  assert.equal(w.rx.holds, 1);
  assert.equal(w.rx.released, 1, 'the preview hold is released');
  assert.equal(pv['port'], 39318);
  assert.equal((pv['step'] as { route: string }).route, 'claude-otel');
  assert.ok(JSON.stringify(pv).includes(TOKEN_PLACEHOLDER));
  assert.equal(readFileSync(w.settings, 'utf8'), '{}\n', 'a preview writes nothing');
  const syncs = w.rx.syncs;
  const r = await w.c.applyTelemetry(pv['previewId'] as string, owner) as R;
  assert.equal(r.status, 'applied');
  assert.deepEqual(Object.keys(r).sort(), ['entry', 'status']);
  const env = (JSON.parse(readFileSync(w.settings, 'utf8')) as { env: Record<string, string> }).env;
  const token = env['OTEL_EXPORTER_OTLP_HEADERS']!.split('=')[1]!;
  assert.ok(!JSON.stringify(r).includes(token) && !JSON.stringify(pv).includes(token), 'no token in any reply');
  assert.equal(regs(w.dataDir).length, 1);
  assert.equal(w.rx.released, 2, 'the apply hold is released');
  assert.ok(w.rx.syncs > syncs, 'the receiver syncs after the change');
  assert.equal((await w.c.applyTelemetry(pv['previewId'] as string, owner) as R).status, 'refused', 'single use');
  assert.equal((await w.c.previewTelemetry(w.p(P1), false, owner) as R)['code'], 'connected');
});

test('telemetryState: configured, port-changed only while listening, access-removed', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.settings, '{}');
  assert.equal((w.c.telemetryState(w.p(P1)) as { offer: { state: string } }).offer.state, 'absent');
  const pv = await w.c.previewTelemetry(w.p(P1), false, owner) as R;
  const r = await w.c.applyTelemetry(pv['previewId'] as string, owner) as R;
  type S = { receiver: { state: string; port: number | null }; entry: { id: string; route: string; state: string; registration?: string } | null };
  let s = w.c.telemetryState(w.p(P1)) as S;
  assert.deepEqual(s.entry, { id: r['entry'], route: 'claude-otel', state: 'configured', registration: regs(w.dataDir)[0]!.id }); // XAIBO-PROD-735
  assert.deepEqual(s.receiver, { state: 'listening', port: 39318 });
  w.rx.port = 39319;
  s = w.c.telemetryState(w.p(P1)) as S;
  assert.equal(s.entry?.state, 'port-changed');
  w.rx.listening = false;
  s = w.c.telemetryState(w.p(P1)) as S;
  assert.equal(s.receiver.state, 'off');
  assert.equal(s.entry?.state, 'configured', 'a closed receiver is not a port change');
  for (const g of regs(w.dataDir)) removeRegistration(w.dataDir, g.id);
  assert.equal((w.c.telemetryState(w.p(P1)) as S).entry?.state, 'access-removed');
});

test('EC-30 through Connect: an existing exporter needs the explicit replace; a moved port or changed file asks for a fresh preview', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.settings, JSON.stringify({ env: { OTEL_METRICS_EXPORTER: 'console' } }));
  assert.equal((await w.c.previewTelemetry(w.p(P1), false, owner) as R)['code'], 'existing');
  const pv = await w.c.previewTelemetry(w.p(P1), true, owner) as R;
  assert.equal(pv.status, 'preview');
  w.rx.port = 39320;
  const again = await w.c.applyTelemetry(pv['previewId'] as string, owner) as R;
  assert.equal(again.status, 'needs-preview');
  assert.equal(regs(w.dataDir).length, 0, 'nothing provisioned');
  const pv2 = again['preview'] as R;
  writeFileSync(w.settings, JSON.stringify({ env: { OTEL_METRICS_EXPORTER: 'console' }, x: 1 }));
  assert.equal((await w.c.applyTelemetry(pv2['previewId'] as string, owner) as R).status, 'needs-preview', 'the file changed');
  assert.equal(regs(w.dataDir).length, 0);
  // diff review 1: the explicit replace applies on an unchanged port
  const pv3 = await w.c.previewTelemetry(w.p(P1), true, owner) as R;
  assert.equal((await w.c.applyTelemetry(pv3['previewId'] as string, owner) as R).status, 'applied');
  assert.equal((JSON.parse(readFileSync(w.settings, 'utf8')) as { env: Record<string, string> }).env['OTEL_METRICS_EXPORTER'], 'otlp');
  assert.equal(regs(w.dataDir).length, 1);
});

test('a real-class profile is previewed but never applied without main\'s confirmation (diff review 1)', async () => {
  const w = await world({ real: true }), owner = {};
  writeFileSync(w.settings, '{}');
  const pv = await w.c.previewTelemetry(w.p(P1), false, owner) as R;
  assert.equal(pv.status, 'preview');
  assert.equal((await w.c.applyTelemetry(pv['previewId'] as string, owner) as R)['code'], 'needs-confirmation');
  assert.equal(readFileSync(w.settings, 'utf8'), '{}', 'nothing written');
  assert.equal(regs(w.dataDir).length, 0);
});

test('Codex: Disconnect and the route-scoped removal revert otel entries in config.toml and revoke', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  const pv = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  assert.equal((pv['step'] as { route: string }).route, 'codex-otel');
  assert.equal((await w.c.applyTelemetry(pv['previewId'] as string, owner) as R).status, 'applied');
  assert.notEqual(readFileSync(w.toml, 'utf8'), 'model = "o3"\n');
  const out = await w.c.disconnect(w.p(CX)) as { status: string; reverted: { route: string }[] };
  assert.deepEqual(out.reverted.map((x) => x.route), ['codex-otel']);
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o3"\n');
  assert.equal(regs(w.dataDir).length, 0);

  writeFileSync(w.settings, '{}');
  const p2 = await w.c.previewTelemetry(w.p(P1), false, owner) as R;
  await w.c.applyTelemetry(p2['previewId'] as string, owner);
  const rm = w.c.previewRemoval(w.profiles, w.p(P1), owner, false, 'claude-otel') as R;
  assert.equal(rm.status, 'preview');
  assert.deepEqual((rm['items'] as { route: string }[]).map((x) => x.route), ['claude-otel']);
  const syncs = w.rx.syncs;
  const done = await w.c.applyRemoval(rm['previewId'] as string, owner, w.profiles) as R;
  assert.equal(done.status, 'disconnected');
  assert.equal(readFileSync(w.settings, 'utf8'), '{}');
  assert.equal(regs(w.dataDir).length, 0);
  assert.ok(w.rx.syncs > syncs, 'the receiver syncs after the removal');
});

test('refusals: wrong owner, a Connect apply of a telemetry id, no receiver, unsupported agent, unverified version', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.settings, '{}');
  const pv = await w.c.previewTelemetry(w.p(P1), false, owner) as R;
  assert.equal((await w.c.applyConnect(pv['previewId'] as string, owner) as R)['code'], 'preview-invalid', 'telemetry previews have their own map');
  assert.equal((await w.c.applyTelemetry(pv['previewId'] as string, {}) as R)['code'], 'preview-invalid');
  assert.equal((await w.c.previewTelemetry(w.p(AG), false, owner) as R)['code'], 'unsupported');
  const n = await world({ receiver: false });
  writeFileSync(n.settings, '{}');
  assert.equal((await n.c.previewTelemetry(n.p(P1), false, owner) as R)['code'], 'receiver-unavailable');
  const u = await world({ claudeVersion: '2.1.336' });
  writeFileSync(u.settings, '{}');
  assert.equal((await u.c.previewTelemetry(u.p(P1), false, owner) as R)['code'], 'unverified');
});

test('XAIBO-PROD-735 (V1B-T05c): telemetryView carries the receipt of the applied entry\'s registration; generic profiles get a view from their otlp registration', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.settings, '{}');
  const asked: string[] = [];
  const receipt = (id: string) => { asked.push(id); return { firstAt: 10, lastAt: 20, correlation: 'native' as const }; };
  assert.equal(w.c.telemetryView(w.p(P1), receipt)?.data, null, 'no entry: no receipt is read');
  assert.deepEqual(asked, []);
  const pv = await w.c.previewTelemetry(w.p(P1), false, owner) as R;
  await w.c.applyTelemetry(pv['previewId'] as string, owner);
  const reg = regs(w.dataDir)[0]!;
  assert.deepEqual(w.c.telemetryView(w.p(P1), receipt)?.data, { firstAt: 10, lastAt: 20, correlation: 'native' });
  assert.deepEqual(asked, [reg.id]);
  assert.equal(w.c.telemetryView(w.p(P1), () => null)?.data, null, 'waiting for first data');
  removeRegistration(w.dataDir, reg.id);
  assert.equal(w.c.telemetryView(w.p(P1), receipt)?.data, null, 'access removed: no activity claimed');

  const GX = '00000000-0000-4000-8000-0000000d7004';
  const gp: Profile = { id: GX, agent: 'acme-agent', root: join(w.dataDir, 'acme'), origin: 'manual' }; // an imported (catalog) agent's profile
  const off = w.c.telemetryView(gp, receipt);
  assert.deepEqual({ offer: off?.offer, entry: off?.entry, data: off?.data }, { offer: { state: 'absent' }, entry: null, data: null });
  const { registration: g } = addRegistration(w.dataDir, { agent: 'acme-agent', profileKey: GX, channel: 'otlp' });
  addRegistration(w.dataDir, { agent: 'acme-agent', profileKey: GX }); // a report registration is not telemetry
  const on = w.c.telemetryView(gp, receipt);
  assert.deepEqual({ offer: on?.offer, entry: on?.entry, data: on?.data }, { offer: { state: 'connected' }, entry: { id: g.id, state: 'configured' }, data: { firstAt: 10, lastAt: 20, correlation: 'native' } });
  assert.deepEqual(on?.receiver, { state: 'listening', port: 39318 });
  assert.equal(w.c.telemetryView(w.p(AG), receipt), null, 'agy: no telemetry view');
  writeFileSync(join(w.dataDir, 'registrations.json'), '{not json', { mode: 0o600 }); // diff review M2: unreadable is unknown, never Off
  assert.deepEqual(w.c.telemetryView(gp, receipt)?.offer, { state: 'unknown' });
});
