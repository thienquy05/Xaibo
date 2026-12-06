// XAIBO-PROD-739 (V1B-T06c2; EC-29, design §6.16.4, D-B-14; plan .handoff/v1b-t06c-design.md "T06c2"): Codex notify over the port, as the
// telemetry IPC (XAIBO-PROD-732). notifyPreview / notifyApply answer the Connect reply shapes (steps [the notify step], no retention, no
// trust steps; applied with the entry id only) through the shared parsers; notifyRemovalPreview is the route-limited removal applied by
// removalApply; non-Codex profiles are unsupported; requests are exact. A real-class profile is applied only through main's confirmation:
// the offer names the file and the helper, never the original notifier's argv. The detail's notify view is parsed strictly and only on a
// Codex profile row; its receipt is a notify delivery of that profile strictly after the entry. Synthetic data only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeContext } from '../../helpers/fake-claude.ts';
import { envelope, hookStore } from '../../helpers/hook-store.ts';
import { createConnect, type ConnectContext } from '../../../src/service/integrations/connect.ts';
import { answerApply, answerIntegrations, type IntegrationsDeps } from '../../../src/service/integrations-ipc.ts';
import { lastReceipt } from '../../../src/service/integrations/state.ts';
import { applyDialog } from '../../../src/main/apply-confirm.ts';
import { parsePortMessage, parsePortRequest, type PortMessage } from '../../../src/shared/ipc.ts';
import type { Profile } from '../../../src/service/catalog/detect.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xni-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const P1 = '00000000-0000-4000-8000-0000000e9001', CX = '00000000-0000-4000-8000-0000000e9002';
const FOREIGN = 'model = "o3"\nnotify = ["/Applications/Other.app/notifier", "--codex"]\n';
type R = { status: string; [k: string]: unknown };
async function world(o: { real?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xni-')));
  dirs.push(base);
  const helpers = join(base, 'helpers'), managed = join(base, 'managed'), dataDir = join(base, 'data'), claude = join(base, 'a', '.claude'), codex = join(base, 'c', '.codex');
  for (const d of [claude, codex, helpers, managed, dataDir]) mkdirSync(d, { recursive: true, mode: 0o755 });
  if (o.real) chmodSync(codex, 0o700);
  for (const h of ['xaibo-hook', 'xaibo-report', 'xaibo-forwarder', 'xaibo-statusline', 'xaibo-notify']) writeFileSync(join(helpers, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  writeFileSync(join(codex, 'config.toml'), FOREIGN);
  const c0 = await claudeContext({ version: '2.1.337' });
  const codexDet = { agent: 'codex', state: 'detected' as const, path: join(helpers, 'xaibo-hook'), manual: false, version: '0.160.0', id: { dev: 1, ino: 1, size: 1, mtimeMs: 1, ctimeMs: 1 } };
  const ctx: ConnectContext = { dataDir, denied: [join(base, 'real'), ...(o.real ? [codex] : [])], allowed: [base], claudeManagedDir: managed, ...c0,
    detection: (a) => (a === 'codex' ? codexDet : c0.detection(a)),
    helpers: { hook: join(helpers, 'xaibo-hook'), forwarder: join(helpers, 'xaibo-forwarder'), statusline: join(helpers, 'xaibo-statusline'), notify: join(helpers, 'xaibo-notify') },
    ...(o.real ? { realProfiles: true, realRoots: { codex: [codex] } } : {}) };
  const profiles: Profile[] = [{ id: P1, agent: 'claude', root: claude, origin: 'manual' }, { id: CX, agent: 'codex', root: codex, origin: o.real ? 'default' : 'manual' }];
  const c = createConnect(ctx);
  const deps: IntegrationsDeps = { readOnly: false, connect: () => c, profile: (id) => profiles.find((p) => p.id === id), profiles: () => profiles };
  return { c, deps, profiles, toml: join(codex, 'config.toml'), shim: join(dataDir, 'integrations', 'bin', 'xaibo-notify') };
}
async function ask(deps: IntegrationsDeps, m: object, owner: object): Promise<R> {
  const out = await answerIntegrations(deps, { v: 1, id: 9, ...m } as never, owner) as PortMessage & { result: R };
  assert.ok(parsePortMessage(out), 'parsePortMessage accepts ' + JSON.stringify(out).slice(0, 300));
  return out.result;
}
const A = {};

test('preview and apply answer the Connect shapes through the shared parser; removal is route-limited; no argv in replies', async () => {
  const w = await world();
  const pv = await ask(w.deps, { type: 'notifyPreview', profileId: CX }, A);
  assert.equal(pv.status, 'preview');
  assert.deepEqual((pv['steps'] as { route: string }[]).map((s) => s.route), ['codex-notify']);
  assert.equal(pv['retention'], null);
  assert.deepEqual(pv['trustSteps'], []);
  const ap = await ask(w.deps, { type: 'notifyApply', previewId: pv['previewId'] }, A);
  assert.equal(ap.status, 'applied');
  assert.equal((ap['entries'] as string[]).length, 1);
  assert.ok(!JSON.stringify([pv, ap]).includes('Other.app'));
  const rm = await ask(w.deps, { type: 'notifyRemovalPreview', profileId: CX }, A);
  assert.equal(rm.status, 'preview');
  assert.deepEqual((rm['items'] as { route: string }[]).map((i) => i.route), ['codex-notify']);
  assert.equal((await ask(w.deps, { type: 'removalApply', previewId: rm['previewId'] }, A)).status, 'disconnected');
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN);
});

test('refusals: a non-Codex profile is unsupported; requests are exact', async () => {
  const w = await world();
  assert.deepEqual(await ask(w.deps, { type: 'notifyPreview', profileId: P1 }, A), { status: 'refused', code: 'unsupported' });
  assert.deepEqual(await ask(w.deps, { type: 'notifyRemovalPreview', profileId: P1 }, A), { status: 'refused', code: 'unsupported' });
  assert.ok(parsePortRequest({ v: 1, type: 'notifyPreview', id: 1, profileId: CX }));
  assert.equal(parsePortRequest({ v: 1, type: 'notifyPreview', id: 1, profileId: CX, confirmed: true }), null, 'no confirmed flag from a renderer');
  assert.equal(parsePortRequest({ v: 1, type: 'notifyPreview', id: 1 }), null);
  assert.ok(parsePortRequest({ v: 1, type: 'notifyApply', id: 1, previewId: CX }));
  assert.equal(parsePortRequest({ v: 1, type: 'notifyApply', id: 1, previewId: CX, confirmed: true }), null);
  assert.equal(parsePortRequest({ v: 1, type: 'notifyApply', id: 1, previewId: 'not-a-uuid' }), null);
  assert.ok(parsePortRequest({ v: 1, type: 'notifyRemovalPreview', id: 1, profileId: CX }));
});

test('a real-class profile only through main: the offer names file and helper, never the original argv; the confirmed apply runs', async () => {
  const w = await world({ real: true });
  const pv = await ask(w.deps, { type: 'notifyPreview', profileId: CX }, A);
  assert.equal(pv.status, 'preview');
  assert.deepEqual(await ask(w.deps, { type: 'notifyApply', previewId: pv['previewId'] }, A), { status: 'refused', code: 'needs-confirmation' });
  const o = w.c.applyOffer('notify', pv['previewId'] as string, w.profiles) as { status: string; offer: { items: [string, string][]; binding: string } };
  assert.equal(o.status, 'offer');
  assert.ok(o.offer.items.some(([l, v]) => l === 'value' && v === '/notify = ' + JSON.stringify([w.shim, CX])), 'design review 9: what is written');
  assert.ok(o.offer.items.some(([l, v]) => l === 'change' && v.startsWith('Wraps the existing notifier')), 'the kept original is said');
  assert.ok(!JSON.stringify(o.offer.items).includes('Other.app'), 'never the original argv');
  const d = applyDialog({ kind: 'notify', previewId: pv['previewId'] as string, items: o.offer.items as never, binding: o.offer.binding })!;
  assert.deepEqual(d.buttons, ['Cancel', 'Apply']);
  assert.equal(d.title, 'Set up Codex notify');
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN, 'nothing written before the confirmation');
  assert.deepEqual(await w.c.applyConfirmed('notify', pv['previewId'] as string, 'f'.repeat(64), w.profiles), { status: 'refused', code: 'stale' });
  const done = await w.c.applyConfirmed('notify', pv['previewId'] as string, o.offer.binding, w.profiles) as { status: string; reply: R };
  assert.equal(done.status, 'done');
  assert.equal(done.reply.status, 'applied');
  assert.match(readFileSync(w.toml, 'utf8'), /xaibo-notify/);
  const d2 = await world();
  const p2 = await ask(d2.deps, { type: 'notifyPreview', profileId: CX }, A);
  assert.deepEqual(d2.c.applyOffer('notify', p2['previewId'] as string, d2.profiles), { status: 'refused', code: 'not-real' }, 'a disposable profile never goes to main');
  assert.equal(w.c.notifyView(w.profiles[1]!, () => { throw new Error('store'); })?.data, null, 'design review 10: a receipt error never fails the detail');
});

test('diff review 4: main\'s applyOffer / applyConfirm for kind notify round-trip through answerApply and the shared apply parsers', async () => {
  const w = await world({ real: true });
  const pv = await ask(w.deps, { type: 'notifyPreview', profileId: CX }, A);
  const offer = await answerApply(w.deps, { type: 'applyOffer', ask: { kind: 'notify', previewId: pv['previewId'] as string } }) as { status: string; offer: { binding: string } };
  assert.equal(offer.status, 'offer');
  const done = await answerApply(w.deps, { type: 'applyConfirm', ask: { kind: 'notify', previewId: pv['previewId'] as string }, binding: offer.offer.binding }) as { status: string; kind: string; reply: R };
  assert.deepEqual([done.status, done.kind, done.reply.status], ['done', 'notify', 'applied']);
  assert.match(readFileSync(w.toml, 'utf8'), /xaibo-notify/);
});

test('port messages: a notify preview answered with an outcome, or a removal preview without a profile, is refused; an apply partial is accepted', () => {
  const m = (type: string, result: unknown) => ({ v: 1, type, id: 1, result });
  assert.equal(parsePortMessage(m('notifyPreview', { status: 'applied', entries: [CX], trustSteps: [] })), null);
  assert.ok(parsePortMessage(m('notifyApply', { status: 'partial', reverted: [], conflicts: [], remaining: [], code: 'failed' })));
  assert.equal(parsePortMessage(m('notifyRemovalPreview', { status: 'preview', previewId: CX, profileId: null, ttlMs: 1, items: [] })), null);
});

const detail = (agent: string, notify: unknown) => ({ v: 1, type: 'integrationDetail', id: 1, result: { status: 'ready', observedAt: 1, value: {
  row: { key: { agent, profileId: CX }, name: agent, profileLabel: 'Default profile', version: '0.160.0', state: 'detected', reasons: [], lifecycleGaps: [], receipt: null,
    content: { mode: 'unavailable', assurance: 'unavailable', evidence: null, gaps: [] } },
  profiles: [{ id: CX, label: 'Default profile' }], entries: [], trustSteps: [], boundary: null, compatibility: [], grants: null, telemetry: null, notify } } });

test('the detail notify view is parsed strictly and only on a Codex profile row; a receipt only with an entry', () => {
  const ok = { offer: { state: 'connected' }, entry: { id: CX, state: 'configured', original: true }, data: { source: 'hook', event: 'notify', receivedAt: 5 } };
  assert.ok(parsePortMessage(detail('codex', ok)));
  assert.ok(parsePortMessage(detail('codex', null)));
  assert.ok(parsePortMessage(detail('codex', { offer: { state: 'existing', layout: 'unsupported' }, entry: null, data: null })));
  for (const bad of [{ ...ok, extra: 1 }, { ...ok, offer: { state: 'bogus' } }, { ...ok, entry: { id: CX, state: 'configured', original: 'yes' } },
    { ...ok, entry: { id: CX, state: 'configured', original: true, argv: ['x'] } }, { ...ok, entry: null }, { ...ok, data: { ...ok.data, event: 'Stop' } }]) {
    assert.equal(parsePortMessage(detail('codex', bad)), null, JSON.stringify(bad));
  }
  assert.equal(parsePortMessage(detail('claude', ok)), null, 'never on another agent');
  assert.ok(parsePortMessage(detail('codex', { offer: { state: 'unverified' }, entry: { id: CX, state: 'configured', original: false }, data: null })), 'an entry after a Codex upgrade');
  const agentRow = detail('codex', ok) as { result: { value: { row: { key: { profileId: string | null } } } } };
  agentRow.result.value.row.key.profileId = null;
  assert.equal(parsePortMessage(agentRow), null, 'never on an agent row');
  const old = detail('codex', null) as { result: { value: Record<string, unknown> } };
  delete old.result.value['notify'];
  assert.ok(parsePortMessage(old), 'a detail without the key (older fixtures) still parses');
});

test('receipt: a notify delivery of this profile strictly after the entry counts; another profile, another event or an earlier one never', async () => {
  const h = await hookStore();
  const OTHER = '00000000-0000-4000-8000-0000000e9003';
  for (const id of [CX, OTHER]) h.db.prepare("INSERT INTO profiles (id, agent, root, origin) VALUES (?, 'codex', ?, 'manual')").run(id, join(h.dir, id));
  const at = 1_000;
  const deliver = (o: Partial<Parameters<typeof envelope>[0]>) => h.intake.deliver(envelope({ agent: 'codex', profile_key: CX, event: 'notify', session_id: '00000000-0000-4000-8000-0000000e90aa',
    payload: { hook_event_name: 'notify', type: 'agent-turn-complete', session_id: '00000000-0000-4000-8000-0000000e90aa' }, ...o }));
  await deliver({ received_ts: at - 1 });
  await deliver({ session_id: null, received_ts: at + 4 }); // diff review 4: a notify without a session never counts
  await deliver({ profile_key: OTHER, received_ts: at + 5 });
  await deliver({ event: 'Stop', received_ts: at + 6 });
  assert.equal(lastReceipt(h.db, 'codex', CX, at, ['notify']), null, 'nothing of this profile after the entry yet');
  await deliver({ received_ts: at + 10 });
  assert.deepEqual(lastReceipt(h.db, 'codex', CX, at, ['notify']), { source: 'hook', event: 'notify', receivedAt: at + 10 });
  h.db.close();
});
