// XAIBO-PROD-732 (V1B-T04c; design §6.16.4, .handoff/v1b-t04-design.md "T04c plan" r1): telemetry over the port. telemetryPreview /
// telemetryApply answer the Connect reply shapes (steps [the otel step], no retention, no trust steps; applied with the entry id only)
// through the shared parsers; telemetryRemovalPreview is the route-limited removal applied by removalApply; replace without an existing
// exporter is refused (changed); non-Claude/Codex profiles are unsupported; requests are exact. A real-class profile is applied only
// through main's confirmation: the offer names the endpoint, never a token or header value; the confirmed apply goes through. The
// detail's telemetry view is parsed strictly. Fake receiver handle (no bind); synthetic data only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeContext } from '../../helpers/fake-claude.ts';
import { createConnect, type ConnectContext } from '../../../src/service/integrations/connect.ts';
import { answerIntegrations, type IntegrationsDeps } from '../../../src/service/integrations-ipc.ts';
import { applyDialog } from '../../../src/main/apply-confirm.ts';
import { parsePortMessage, parsePortRequest, type PortMessage } from '../../../src/shared/ipc.ts';
import type { Profile } from '../../../src/service/catalog/detect.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xti-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const P1 = '00000000-0000-4000-8000-0000000e8001', AG = '00000000-0000-4000-8000-0000000e8003';
type R = { status: string; [k: string]: unknown };
async function world(o: { real?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xti-')));
  dirs.push(base);
  const helpers = join(base, 'helpers'), managed = join(base, 'managed'), dataDir = join(base, 'data'), claude = join(base, 'a', '.claude');
  for (const d of [claude, helpers, managed, dataDir, join(base, 'g', '.gemini', 'antigravity-cli')]) mkdirSync(d, { recursive: true, mode: 0o755 });
  if (o.real) chmodSync(claude, 0o700);
  for (const h of ['xaibo-hook', 'xaibo-report', 'xaibo-forwarder', 'xaibo-statusline']) writeFileSync(join(helpers, h), '#!/bin/sh\nexit 0\n');
  writeFileSync(join(claude, 'settings.json'), '{}\n');
  const otlp = { hold: async () => ({ port: 39318, release: () => undefined }), sync: async () => undefined, receiver: () => ({ port: 39318 }) };
  const ctx: ConnectContext = { dataDir, denied: [join(base, 'real'), ...(o.real ? [claude] : [])], allowed: [base], claudeManagedDir: managed, ...await claudeContext({ version: '2.1.337' }),
    helpers: { hook: join(helpers, 'xaibo-hook'), forwarder: join(helpers, 'xaibo-forwarder'), statusline: join(helpers, 'xaibo-statusline') }, otlp: () => otlp,
    ...(o.real ? { realProfiles: true, realRoots: { claude: [claude] } } : {}) };
  const profiles: Profile[] = [{ id: P1, agent: 'claude', root: claude, origin: o.real ? 'default' : 'manual' }, { id: AG, agent: 'agy', root: join(base, 'g', '.gemini', 'antigravity-cli'), origin: 'manual' }];
  const c = createConnect(ctx);
  const deps: IntegrationsDeps = { readOnly: false, connect: () => c, profile: (id) => profiles.find((p) => p.id === id), profiles: () => profiles };
  return { c, deps, profiles, settings: join(claude, 'settings.json') };
}
async function ask(deps: IntegrationsDeps, m: object, owner: object): Promise<R> {
  const out = await answerIntegrations(deps, { v: 1, id: 9, ...m } as never, owner) as PortMessage & { result: R };
  assert.ok(parsePortMessage(out), `parsePortMessage accepts ${JSON.stringify(out).slice(0, 300)}`);
  return out.result;
}
const A = {};

test('preview and apply answer the Connect shapes through the shared parser; removal is route-limited; history-safe replies', async () => {
  const w = await world();
  const pv = await ask(w.deps, { type: 'telemetryPreview', profileId: P1, replace: false }, A);
  assert.equal(pv.status, 'preview');
  assert.deepEqual((pv['steps'] as { route: string }[]).map((s) => s.route), ['claude-otel']);
  assert.equal(pv['retention'], null);
  assert.deepEqual(pv['trustSteps'], []);
  const ap = await ask(w.deps, { type: 'telemetryApply', previewId: pv['previewId'] }, A);
  assert.equal(ap.status, 'applied');
  assert.equal((ap['entries'] as string[]).length, 1);
  const token = (JSON.parse(readFileSync(w.settings, 'utf8')) as { env: Record<string, string> }).env['OTEL_EXPORTER_OTLP_HEADERS']!.split('=')[1]!;
  assert.ok(!JSON.stringify([pv, ap]).includes(token));
  const rm = await ask(w.deps, { type: 'telemetryRemovalPreview', profileId: P1 }, A);
  assert.equal(rm.status, 'preview');
  assert.deepEqual((rm['items'] as { route: string }[]).map((i) => i.route), ['claude-otel']);
  assert.equal((await ask(w.deps, { type: 'removalApply', previewId: rm['previewId'] }, A)).status, 'disconnected');
  assert.equal(readFileSync(w.settings, 'utf8'), '{}\n');
});

test('refusals: replace without an existing exporter (changed), unsupported agent; exact requests', async () => {
  const w = await world();
  assert.deepEqual(await ask(w.deps, { type: 'telemetryPreview', profileId: P1, replace: true }, A), { status: 'refused', code: 'changed' });
  assert.deepEqual(await ask(w.deps, { type: 'telemetryPreview', profileId: AG, replace: false }, A), { status: 'refused', code: 'unsupported' });
  assert.deepEqual(await ask(w.deps, { type: 'telemetryRemovalPreview', profileId: AG }, A), { status: 'refused', code: 'unsupported' });
  assert.ok(parsePortRequest({ v: 1, type: 'telemetryPreview', id: 1, profileId: P1, replace: false }));
  assert.equal(parsePortRequest({ v: 1, type: 'telemetryPreview', id: 1, profileId: P1, replace: 'yes' }), null);
  assert.equal(parsePortRequest({ v: 1, type: 'telemetryPreview', id: 1, profileId: P1 }), null);
  assert.equal(parsePortRequest({ v: 1, type: 'telemetryApply', id: 1, previewId: P1, extra: 1 }), null);
  assert.ok(parsePortRequest({ v: 1, type: 'telemetryRemovalPreview', id: 1, profileId: P1 }));
  // XAIBO-PROD-749 (V1B-CL): the route-limited removal previews name one profile; only removalPreview takes null (every profile)
  assert.equal(parsePortRequest({ v: 1, type: 'telemetryRemovalPreview', id: 1, profileId: null }), null);
  assert.equal(parsePortRequest({ v: 1, type: 'notifyRemovalPreview', id: 1, profileId: null }), null);
  assert.ok(parsePortRequest({ v: 1, type: 'removalPreview', id: 1, profileId: null }));
});

test('a real-class profile only through main: the offer shows the endpoint, never a token or header value; the confirmed apply runs', async () => {
  const w = await world({ real: true });
  const pv = await ask(w.deps, { type: 'telemetryPreview', profileId: P1, replace: false }, A);
  assert.equal(pv.status, 'preview');
  assert.deepEqual(await ask(w.deps, { type: 'telemetryApply', previewId: pv['previewId'] }, A), { status: 'refused', code: 'needs-confirmation' });
  const o = w.c.applyOffer('telemetry', pv['previewId'] as string, w.profiles) as { status: string; offer: { items: [string, string][]; binding: string } };
  assert.equal(o.status, 'offer');
  const PORT = 39318; // the fake receiver's port
  assert.ok(o.offer.items.some(([l, v]) => l === 'value' && v === `http://127.0.0.1:${PORT}`), 'the endpoint');
  assert.ok(!JSON.stringify(o.offer.items).match(/xaibo token|x-xaibo-token|OTEL_EXPORTER_OTLP_HEADERS/), 'no token or header item');
  const d = applyDialog({ kind: 'telemetry', previewId: pv['previewId'] as string, items: o.offer.items as never, binding: o.offer.binding })!;
  assert.deepEqual([d.title, d.buttons], ['Send telemetry to Xaibo', ['Cancel', 'Apply']]);
  assert.equal(readFileSync(w.settings, 'utf8'), '{}\n', 'nothing written before the confirmation');
  const done = await w.c.applyConfirmed('telemetry', pv['previewId'] as string, o.offer.binding, w.profiles) as { status: string; reply: R };
  assert.equal(done.status, 'done');
  assert.equal(done.reply.status, 'applied');
  assert.match(readFileSync(w.settings, 'utf8'), /OTEL_EXPORTER_OTLP_ENDPOINT/);
});

test('the detail telemetry view is parsed strictly (enums, no extra keys)', () => {
  const v = (telemetry: unknown) => ({ v: 1, type: 'integrationDetail', id: 1, result: { status: 'ready', observedAt: 1, value: {
    row: { key: { agent: 'claude', profileId: P1 }, name: 'Claude Code', profileLabel: 'Default profile', version: '2.1.337', state: 'detected', reasons: [], lifecycleGaps: [], receipt: null,
      content: { mode: 'unavailable', assurance: 'unavailable', evidence: null, gaps: [] } },
    profiles: [{ id: P1, label: 'Default profile' }], entries: [], trustSteps: [], boundary: null, compatibility: [], grants: null, telemetry } } });
  const ok = { offer: { state: 'existing', layout: 'supported', contentOn: true }, receiver: { state: 'listening', port: 39318 }, entry: { id: P1, state: 'port-changed' } };
  assert.ok(parsePortMessage(v(ok)));
  assert.ok(parsePortMessage(v(null)));
  assert.ok(parsePortMessage(v({ offer: { state: 'absent' }, receiver: { state: 'off', port: null }, entry: null })));
  assert.equal(parsePortMessage(v({ ...ok, extra: 1 })), null);
  assert.equal(parsePortMessage(v({ ...ok, offer: { state: 'bogus' } })), null);
  assert.equal(parsePortMessage(v({ ...ok, receiver: { state: 'listening', port: 'x' } })), null);
  assert.equal(parsePortMessage(v({ ...ok, entry: { id: P1, state: 'configured', token: 'x' } })), null);
});

test('XAIBO-PROD-735 (V1B-T05c): the view may carry the first-data receipt (strict) and appears on generic profile rows, never on agy or gemini', () => {
  const v = (agent: string, telemetry: unknown) => ({ v: 1, type: 'integrationDetail', id: 1, result: { status: 'ready', observedAt: 1, value: {
    row: { key: { agent, profileId: P1 }, name: agent, profileLabel: 'Default profile', version: null, state: 'detected', reasons: [], lifecycleGaps: [], receipt: null,
      content: { mode: 'unavailable', assurance: 'unavailable', evidence: null, gaps: [] } },
    profiles: [{ id: P1, label: 'Default profile' }], entries: [], trustSteps: [], boundary: null, compatibility: [], grants: null, telemetry } } });
  const base = { offer: { state: 'connected' }, receiver: { state: 'listening', port: 39318 }, entry: { id: P1, state: 'configured' } };
  const data = { firstAt: 10, lastAt: 20, correlation: 'native' };
  assert.ok(parsePortMessage(v('claude', { ...base, data })));
  assert.ok(parsePortMessage(v('claude', { ...base, data: null })));
  assert.ok(parsePortMessage(v('acme-agent', { ...base, data: { ...data, correlation: null } })), 'a generic profile row');
  assert.equal(parsePortMessage(v('claude', { ...base, entry: null, data })), null, 'a receipt only with an entry');
  for (const bad of [{ ...data, firstAt: 30 }, { ...data, extra: 1 }, { ...data, correlation: 'maybe' }, { ...data, lastAt: -1 }]) {
    assert.equal(parsePortMessage(v('claude', { ...base, data: bad })), null, JSON.stringify(bad));
  }
  // GB-1 review R3: dropped (records Xaibo's limits dropped) is optional; when sent, a non-negative integer
  assert.ok(parsePortMessage(v('claude', { ...base, data: { ...data, dropped: 0 } })));
  assert.ok(parsePortMessage(v('claude', { ...base, data: { ...data, dropped: 7 } })));
  for (const bad of [{ ...data, dropped: -1 }, { ...data, dropped: 1.5 }, { ...data, dropped: '3' }, { ...data, dropped: 1, extra: 1 }]) {
    assert.equal(parsePortMessage(v('claude', { ...base, data: bad })), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage(v('agy', { ...base, data })), null);
  assert.equal(parsePortMessage(v('gemini', { ...base, data })), null);
});
