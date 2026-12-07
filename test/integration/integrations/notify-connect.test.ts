// XAIBO-PROD-738 (V1B-T06c1; EC-29, §6.16.4, D-B-12, D-B-13; plan .handoff/v1b-t06c-design.md): Codex notify through Connect on synthetic
// disposable profiles, mirroring the T04b telemetry tests. previewNotify offers only an absent or supported notify on a verified version
// with the helpers present; applyNotify (under the lock) deploys the notify shim, installs the previewed plan and answers the entry id
// only; a changed file asks for a fresh preview; a real-class profile needs main's confirmation (T06c2). notifyView reports the entry,
// whether an original notifier is kept, and the first notify receipt. The route-scoped removal reverts notify alone; Disconnect both.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { claudeContext } from '../../helpers/fake-claude.ts';
import { createConnect, type ConnectContext } from '../../../src/service/integrations/connect.ts';
import { readManifest, recordEntry } from '../../../src/service/config/transaction.ts';
import { acquireLock } from '../../../src/service/config/lock.ts';
import { readRegistrations } from '../../../src/service/receivers/registrations.ts';
import type { Profile } from '../../../src/service/catalog/detect.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xnc-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const P1 = '00000000-0000-4000-8000-0000000d7101', CX = '00000000-0000-4000-8000-0000000d7102', AG = '00000000-0000-4000-8000-0000000d7103';
const FOREIGN = 'model = "o3"\nnotify = ["/Applications/Other.app/notifier", "--codex"]\n\n[tui]\nx = 1\n';
type R = { status: string; [k: string]: unknown };
async function world(o: { codexVersion?: string; real?: boolean; notifyHelper?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xnc-')));
  dirs.push(base);
  const helpers = join(base, 'helpers'), managed = join(base, 'managed'), dataDir = join(base, 'data');
  const claude = join(base, 'a', '.claude'), codex = join(base, 'c', '.codex');
  for (const d of [claude, codex, helpers, managed, dataDir, join(base, 'g', '.gemini', 'antigravity-cli')]) mkdirSync(d, { recursive: true, mode: 0o755 });
  for (const h of ['xaibo-hook', 'xaibo-report', 'xaibo-forwarder', 'xaibo-statusline', ...(o.notifyHelper === false ? [] : ['xaibo-notify'])]) writeFileSync(join(helpers, h), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const c = await claudeContext({ version: '2.1.337' });
  const codexDet = { agent: 'codex', state: 'detected' as const, path: join(helpers, 'xaibo-hook'), manual: false, version: o.codexVersion ?? '0.160.0', id: { dev: 1, ino: 1, size: 1, mtimeMs: 1, ctimeMs: 1 } };
  const rx = { port: 39318 };
  const otlp = { hold: async () => ({ port: rx.port, release: () => {} }), sync: async () => {}, receiver: () => ({ port: rx.port }) };
  if (o.real) chmodSync(codex, 0o700);
  let t = 1000;
  const ctx: ConnectContext = { dataDir, denied: [join(base, 'real'), ...(o.real ? [codex] : [])], allowed: [base], claudeManagedDir: managed, ...c,
    ...(o.real ? { realProfiles: true, realRoots: { codex: [codex] } } : {}),
    detection: (a) => (a === 'codex' ? codexDet : c.detection(a)), now: () => t,
    helpers: { hook: join(helpers, 'xaibo-hook'), forwarder: join(helpers, 'xaibo-forwarder'), statusline: join(helpers, 'xaibo-statusline'), notify: join(helpers, 'xaibo-notify') },
    otlp: () => otlp };
  const profiles: Profile[] = [{ id: P1, agent: 'claude', root: claude, origin: 'manual' }, { id: CX, agent: 'codex', root: codex, origin: o.real ? 'default' : 'manual' },
    { id: AG, agent: 'agy', root: join(base, 'g', '.gemini', 'antigravity-cli'), origin: 'manual' }];
  return { c: createConnect(ctx), dataDir, profiles, p: (id: string) => profiles.find((x) => x.id === id)!, toml: join(codex, 'config.toml'),
    shim: join(dataDir, 'integrations', 'bin', 'xaibo-notify'), helpers, tick: (ms: number) => { t += ms; } };
}
const notifyOf = (file: string) => (parse(readFileSync(file, 'utf8')) as Record<string, unknown>)['notify'];

test('absent notify: preview writes nothing; apply deploys the shim, inserts the wrapper and answers the entry id only', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal(pv.status, 'preview');
  assert.equal((pv['step'] as { route: string }).route, 'codex-notify');
  assert.equal(pv['original'], false);
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o3"\n', 'a preview writes nothing');
  assert.ok(!existsSync(w.shim), 'nothing deployed by a preview');
  const r = await w.c.applyNotify(pv['previewId'] as string, owner) as R;
  assert.equal(r.status, 'applied');
  assert.deepEqual(Object.keys(r).sort(), ['entry', 'status']);
  assert.ok(existsSync(w.shim), 'the notify shim is deployed');
  assert.deepEqual(notifyOf(w.toml), [w.shim, CX]);
  const e = readManifest(w.dataDir).find((x) => x.route === 'codex-notify')!;
  assert.equal(e.id, r['entry']);
  assert.ok(!('old' in e.owned[0]!), 'no original');
  assert.equal((await w.c.applyNotify(pv['previewId'] as string, owner) as R)['code'], 'preview-invalid', 'single use');
  assert.equal((await w.c.previewNotify(w.p(CX), owner) as R)['code'], 'connected');
});

test('EC-29: an existing supported notifier is wrapped and kept as the original; no reply carries its argv', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, FOREIGN);
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal(pv['original'], true);
  assert.deepEqual((pv['step'] as { diff: { replaced?: { type: string } }[] }).diff.map((d) => d.replaced?.type), ['array'], 'the replaced value as type and hash only');
  const ap = await w.c.applyNotify(pv['previewId'] as string, owner) as R;
  assert.equal(ap.status, 'applied');
  for (const x of [pv, ap, w.c.notifyState(w.p(CX)), w.c.notifyView(w.p(CX))]) assert.ok(!JSON.stringify(x).includes('Other.app'), 'design review: no original argv text');
  assert.deepEqual(notifyOf(w.toml), [w.shim, CX]);
  assert.deepEqual(readManifest(w.dataDir).find((x) => x.route === 'codex-notify')!.owned[0]!.old, ['/Applications/Other.app/notifier', '--codex']);
});

test('refusals: unsupported layout, unverified version, wrapper without entry, non-Codex, missing helper, wrong owner, other maps', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'notify = "not-an-array"\n');
  assert.equal((await w.c.previewNotify(w.p(CX), owner) as R)['code'], 'layout');
  writeFileSync(w.toml, 'notify = [\n');
  assert.equal((await w.c.previewNotify(w.p(CX), owner) as R)['code'], 'unknown', 'unreadable TOML');
  writeFileSync(w.toml, 'notify = ["' + w.shim + '", "' + CX + '"]\n');
  assert.equal((await w.c.previewNotify(w.p(CX), owner) as R)['code'], 'conflict');
  assert.equal((await w.c.previewNotify(w.p(AG), owner) as R)['code'], 'unsupported');
  assert.equal((await w.c.previewNotify(w.p(P1), owner) as R)['code'], 'unsupported');
  const u = await world({ codexVersion: '0.159.0' });
  assert.equal((await u.c.previewNotify(u.p(CX), owner) as R)['code'], 'unverified');
  const h = await world({ notifyHelper: false });
  assert.equal((await h.c.previewNotify(h.p(CX), owner) as R)['code'], 'helpers-unavailable');
  writeFileSync(w.toml, 'model = "o3"\n');
  const tp = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  assert.equal((await w.c.applyNotify(tp['previewId'] as string, owner) as R)['code'], 'preview-invalid', 'a telemetry id is not a notify id');
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal((await w.c.applyConnect(pv['previewId'] as string, owner) as R)['code'], 'preview-invalid', 'notify previews have their own map');
  assert.equal((await w.c.applyTelemetry(pv['previewId'] as string, owner) as R)['code'], 'preview-invalid');
  assert.equal((await w.c.applyNotify(pv['previewId'] as string, {}) as R)['code'], 'preview-invalid', 'a wrong owner consumes it');
  assert.equal((await w.c.applyNotify(pv['previewId'] as string, owner) as R)['code'], 'preview-invalid');
});

test('stale previews: a changed file asks for a fresh preview; an expired one is refused; nothing written', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  appendFileSync(w.toml, '# edited\n');
  const r = await w.c.applyNotify(pv['previewId'] as string, owner) as R;
  assert.equal(r.status, 'needs-preview');
  assert.equal((r['preview'] as R).status, 'preview');
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o3"\n# edited\n');
  assert.ok(!existsSync(join(w.dataDir, 'integrations', 'bin')), 'design review 3: the file is checked before any helper is deployed');
  const p2 = await w.c.previewNotify(w.p(CX), owner) as R;
  w.tick(6 * 60_000);
  assert.equal((await w.c.applyNotify(p2['previewId'] as string, owner) as R)['code'], 'preview-expired');
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o3"\n# edited\n');
});

test('design review: a helper gone since the preview refuses with nothing deployed; a held lock keeps the preview; dropOwner drops it', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  rmSync(join(w.helpers, 'xaibo-report'));
  assert.equal((await w.c.applyNotify(pv['previewId'] as string, owner) as R)['code'], 'helpers-unavailable');
  assert.ok(!existsSync(join(w.dataDir, 'integrations', 'bin')), 'nothing deployed');
  writeFileSync(join(w.helpers, 'xaibo-report'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const p2 = await w.c.previewNotify(w.p(CX), owner) as R;
  const lock = acquireLock(w.dataDir);
  try {
    assert.equal((await w.c.applyNotify(p2['previewId'] as string, owner) as R)['code'], 'busy');
    assert.equal((await w.c.previewNotify(w.p(CX), owner) as R)['code'], 'busy', 'diff review 1: a preview under a held lock');
  } finally { lock.release(); }
  assert.equal((await w.c.applyNotify(p2['previewId'] as string, owner) as R).status, 'applied', 'the lock is taken before the lookup: the preview was kept');
  const w2 = await world();
  writeFileSync(w2.toml, 'model = "o3"\n');
  const p3 = await w2.c.previewNotify(w2.p(CX), owner) as R;
  w2.c.dropOwner(owner);
  assert.equal((await w2.c.applyNotify(p3['previewId'] as string, owner) as R)['code'], 'preview-invalid', 'a closed port drops its notify previews');
});

test('a real-class profile is previewed but never applied without main\'s confirmation', async () => {
  const w = await world({ real: true }), owner = {};
  writeFileSync(w.toml, FOREIGN);
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal(pv.status, 'preview');
  assert.equal((await w.c.applyNotify(pv['previewId'] as string, owner) as R)['code'], 'needs-confirmation');
  assert.equal((await w.c.applyNotify(pv['previewId'] as string, owner) as R)['code'], 'needs-confirmation', 'diff review 1: the preview stays for main\'s confirmation');
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN, 'nothing written');
  assert.ok(!existsSync(w.shim), 'nothing deployed');
});

test('notifyState and notifyView: configured, original kept, first notify receipt after the entry; never argv; non-Codex null', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, FOREIGN);
  const before = w.c.notifyView(w.p(CX));
  assert.deepEqual(before, { offer: { state: 'existing', layout: 'supported' }, entry: null, data: null });
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  const id = (await w.c.applyNotify(pv['previewId'] as string, owner) as R)['entry'];
  const s = w.c.notifyState(w.p(CX)) as R;
  assert.deepEqual(s['entry'], { id, state: 'configured', original: true });
  let since: number | null = null;
  const receipt = (at: number) => { since = at; return null; };
  assert.deepEqual(w.c.notifyView(w.p(CX), receipt), { offer: { state: 'connected' }, entry: { id, state: 'configured', original: true }, data: null }, 'waiting for first data');
  assert.equal(since, Date.parse(readManifest(w.dataDir).find((x) => x.route === 'codex-notify')!.at), 'the receipt counts from the entry');
  const got = { source: 'hook' as const, event: 'notify', receivedAt: 5 };
  assert.deepEqual(w.c.notifyView(w.p(CX), () => got)?.data, got);
  assert.ok(!JSON.stringify(w.c.notifyView(w.p(CX))).includes('Other.app'), 'no argv in the view');
  assert.equal(w.c.notifyView(w.p(P1)), null);
  assert.equal(w.c.notifyView(w.p(AG)), null);
});

test('the route-scoped removal reverts notify alone (telemetry kept, original retired); Disconnect reverts both to the original bytes', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, FOREIGN);
  const tp = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  assert.equal((await w.c.applyTelemetry(tp['previewId'] as string, owner) as R).status, 'applied');
  const np = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal((await w.c.applyNotify(np['previewId'] as string, owner) as R).status, 'applied');
  const rm = w.c.previewRemoval(w.profiles, w.p(CX), owner, false, 'codex-notify') as R;
  assert.equal(rm.status, 'preview');
  assert.deepEqual((rm['items'] as { route: string }[]).map((x) => x.route), ['codex-notify']);
  assert.equal((await w.c.applyRemoval(rm['previewId'] as string, owner, w.profiles) as R).status, 'disconnected');
  assert.deepEqual(notifyOf(w.toml), ['/Applications/Other.app/notifier', '--codex'], 'the original notifier is back');
  assert.deepEqual(readManifest(w.dataDir).map((e) => e.route), ['codex-otel'], 'telemetry untouched');
  assert.ok(readFileSync(join(w.dataDir, 'integrations', 'notify-retired.json'), 'utf8').includes('Other.app'), 'the original is retired for running sessions');
  const np2 = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal((await w.c.applyNotify(np2['previewId'] as string, owner) as R).status, 'applied');
  const rt = w.c.previewRemoval(w.profiles, w.p(CX), owner, false, 'codex-otel') as R; // diff review 1: the other way round
  assert.deepEqual((rt['items'] as { route: string }[]).map((x) => x.route), ['codex-otel']);
  assert.equal((await w.c.applyRemoval(rt['previewId'] as string, owner, w.profiles) as R).status, 'disconnected');
  assert.deepEqual(readManifest(w.dataDir).map((e) => e.route), ['codex-notify'], 'notify untouched by the telemetry removal');
  assert.deepEqual(notifyOf(w.toml), [w.shim, CX]);
  const tp2 = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  assert.equal((await w.c.applyTelemetry(tp2['previewId'] as string, owner) as R).status, 'applied');
  const out = await w.c.disconnect(w.p(CX)) as { reverted: { route: string }[] };
  assert.deepEqual(out.reverted.map((x) => x.route).sort(), ['codex-notify', 'codex-otel']);
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN, 'byte-identical');
});

test('design review 8: Disconnect reverts newest first; a conflicted notify entry blocks the older telemetry entry on the same file', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, FOREIGN);
  const tp = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  await w.c.applyTelemetry(tp['previewId'] as string, owner);
  const np = await w.c.previewNotify(w.p(CX), owner) as R;
  await w.c.applyNotify(np['previewId'] as string, owner);
  writeFileSync(w.toml, readFileSync(w.toml, 'utf8').replace('"' + CX + '"]', '"' + CX + '", "edited"]'));
  const out = await w.c.disconnect(w.p(CX)) as { conflicts: { route: string }[]; remaining: { route: string; reason: string }[] };
  assert.deepEqual(out.conflicts.map((x) => x.route), ['codex-notify']);
  assert.deepEqual(out.remaining.map((x) => [x.route, x.reason]), [['codex-otel', 'blocked']]);
  // Gate B r1 b1 (XAIBO-PROD-741): the blocked telemetry entry's access is still revoked by the Disconnect
  assert.deepEqual(readRegistrations(w.dataDir)?.filter((x) => x.channel === 'otlp'), [], 'Disconnect revoked telemetry access');
});

// Gate B r1 b2 (XAIBO-PROD-741): cleanup of a codex-notify entry the owner restored by hand retires the original notifier first, so a
// running Codex session that cached the wrapper still reaches it.
test('cleanup of an externally restored notify entry retires the original notifier', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, FOREIGN);
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  const id = (await w.c.applyNotify(pv['previewId'] as string, owner) as R)['entry'] as string;
  writeFileSync(w.toml, FOREIGN); // the owner restores config.toml by hand
  const cp = w.c.previewCleanup(w.profiles, [id], owner) as R;
  assert.equal(cp.status, 'preview');
  assert.equal((await w.c.applyCleanup(cp['previewId'] as string, owner) as R).status, 'cleaned');
  assert.ok(!readManifest(w.dataDir).some((e) => e.id === id), 'the record is gone');
  const file = join(w.dataDir, 'integrations', 'notify-retired.json');
  const retired = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as { original: unknown }[] : [];
  assert.ok(retired.some((x) => isDeepStrictEqual(x.original, ['/Applications/Other.app/notifier', '--codex'])), 'the original is retired');
});

// XAIBO-PROD-749 (V1B-CL): T06c1 test gaps, as guards (they pass on the T06c1 code): clearLock and dropOwner drop notify previews, a
// report-setup entry on config.toml refuses the notify preview, and a preview id never crosses the telemetry and notify kinds.
const deadPid = () => { const alive = (p: number) => { try { process.kill(p, 0); return true; } catch { return false; } }; let p = 0; for (let i = 0; i < 5 && (!p || alive(p)); i++) p = Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout); return p; };

test('clearLock drops held notify previews (made under the old lock state)', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  const pv = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.equal(pv.status, 'preview');
  mkdirSync(join(w.dataDir, 'integrations'), { recursive: true, mode: 0o700 });
  writeFileSync(join(w.dataDir, 'integrations', 'operation.lock'), JSON.stringify({ v: 2, pid: deadPid(), token: 'crashed', at: 1, start: 'Thu Jan 1 00:00:00 2026', writer: 'service' }), { mode: 0o600 });
  const lc = w.c.previewLockClear() as R;
  assert.equal(lc.status, 'preview', JSON.stringify(lc));
  const id = lc['previewId'] as string;
  const o = w.c.applyOffer('lock-clear', id, w.profiles);
  assert.equal(o.status, 'offer');
  assert.deepEqual(await w.c.applyConfirmed('lock-clear', id, o.status === 'offer' ? o.offer.binding : '', w.profiles), { status: 'done', reply: { status: 'cleared' } });
  assert.equal((await w.c.applyNotify(pv['previewId'] as string, owner) as R)['code'], 'preview-invalid');
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o3"\n', 'nothing written');
});

test('review 2: a report-setup entry on config.toml refuses the notify preview as duplicate', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  recordEntry(w.dataDir, { id: randomUUID(), target: w.toml, route: 'report-setup', state: 'applied', existed: true, preHash: null, postHash: '0'.repeat(64), owned: [], created: [], backup: null, at: new Date(0).toISOString() });
  assert.deepEqual(await w.c.previewNotify(w.p(CX), owner), { status: 'refused', code: 'duplicate' });
  assert.equal(readFileSync(w.toml, 'utf8'), 'model = "o3"\n', 'nothing written');
});

test('dropOwner drops both the telemetry and the notify previews of a closed port', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  const tp = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  const np = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.deepEqual([tp.status, np.status], ['preview', 'preview']);
  w.c.dropOwner(owner);
  assert.equal((await w.c.applyTelemetry(tp['previewId'] as string, owner) as R)['code'], 'preview-invalid');
  assert.equal((await w.c.applyNotify(np['previewId'] as string, owner) as R)['code'], 'preview-invalid');
});

test('a preview id never crosses kinds: applyOffer and the applies refuse the other kind\'s id as preview-invalid', async () => {
  const w = await world(), owner = {};
  writeFileSync(w.toml, 'model = "o3"\n');
  const tp = await w.c.previewTelemetry(w.p(CX), false, owner) as R;
  const np = await w.c.previewNotify(w.p(CX), owner) as R;
  assert.deepEqual(w.c.applyOffer('telemetry', np['previewId'] as string, w.profiles), { status: 'refused', code: 'preview-invalid' });
  assert.deepEqual(w.c.applyOffer('notify', tp['previewId'] as string, w.profiles), { status: 'refused', code: 'preview-invalid' });
  assert.equal((await w.c.applyNotify(tp['previewId'] as string, owner) as R)['code'], 'preview-invalid');
  assert.equal((await w.c.applyTelemetry(np['previewId'] as string, owner) as R)['code'], 'preview-invalid');
});
