// XAIBO-PROD-736 (V1B-T06a; EC-29, US-7; design .handoff/v1b-t06-design.md r1 §6): the Codex notify wrapper setup on synthetic disposable
// profiles through the service functions (runtime T06b, Connect T06c). The wrapper argv is [<dataDir>/integrations/bin/xaibo-notify, <profile
// key>]; an existing notifier is wrapped, never replaced: its argv is the entry's owned old value. Unsupported layouts and a changed file
// refuse; removal restores the original bytes and records the retired original for running sessions; an edited block is a conflict that
// writes nothing. The offer derives from entries: a wrapper argv without an entry needs review. Synthetic data only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, readManifest, type Bounds } from '../../../src/service/config/transaction.ts';
const readRetired = (dataDir: string) => JSON.parse(readFileSync(join(dataDir, 'integrations', 'notify-retired.json'), 'utf8')) as unknown;
import { codexNotifyOffer } from '../../../src/service/catalog/setup-plans.ts';
import { installNotify, notifyArgv, notifyPlan, removeNotify, type NotifyOptions } from '../../../src/service/integrations/notify.ts';

const dirs: string[] = [];
after(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const iso = mkdtempSync(join(tmpdir(), 'xnotify-env-'));
dirs.push(iso);
for (const k of ['HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'XAIBO_DATA_DIR']) process.env[k] = join(iso, k.toLowerCase());

const KEY = 'p-notify-1', V = '0.160.0';
function world(opt: { shim?: boolean } = {}) {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xnotify-')));
  dirs.push(base);
  const codex = join(base, 'c', '.codex'), dataDir = join(base, 'data');
  for (const d of [codex, dataDir]) mkdirSync(d, { recursive: true, mode: 0o755 });
  // XAIBO-PROD-738: installNotify needs the deployed notify shim (Connect deploys it first); a stand-in here
  if (opt.shim !== false) { // with its forwarder: the shim runs nothing without one (design review 5)
    mkdirSync(join(dataDir, 'integrations', 'bin'), { recursive: true, mode: 0o700 });
    for (const f of ['xaibo-notify', 'xaibo-forwarder']) writeFileSync(join(dataDir, 'integrations', 'bin', f), '#!/bin/sh\n', { mode: 0o755 });
  }
  const bounds: Bounds = { root: base, denied: [join(base, 'real')] };
  const o: NotifyOptions = { dataDir, profileKey: KEY, dir: codex, bounds };
  return { dataDir, codex, bounds, o, toml: join(codex, 'config.toml') };
}
const code = (fn: () => unknown) => { try { fn(); } catch (e) { return e instanceof ConfigError ? e.code : String(e); } return 'none'; };
const FOREIGN = 'model = "o3"\nnotify = ["/Applications/Other.app/notifier", "--codex"]\n\n[tui]\nx = 1\n';

test('XAIBO-PROD-738 (design r1 #10): installNotify refuses shim-missing until the notify shim is deployed; nothing written', () => {
  const w = world({ shim: false });
  writeFileSync(w.toml, FOREIGN);
  assert.equal(code(() => installNotify(w.o, notifyPlan(w.o))), 'shim-missing');
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN);
  assert.deepEqual(readManifest(w.dataDir), []);
  // T06c1 diff review 2: what the shim itself refuses to run with: a non-executable shim, a group-writable bin
  const x = world();
  writeFileSync(x.toml, FOREIGN);
  const bin = join(x.dataDir, 'integrations', 'bin');
  chmodSync(join(bin, 'xaibo-notify'), 0o644);
  assert.equal(code(() => installNotify(x.o, notifyPlan(x.o))), 'shim-missing');
  chmodSync(join(bin, 'xaibo-notify'), 0o755);
  chmodSync(bin, 0o770);
  assert.equal(code(() => installNotify(x.o, notifyPlan(x.o))), 'shim-missing');
  chmodSync(bin, 0o700);
  assert.equal(installNotify(x.o, notifyPlan(x.o)).route, 'codex-notify');
});

test('EC-29: an existing notifier is wrapped, its argv recorded as owned old; removal restores the bytes and retires the original', () => {
  const w = world();
  writeFileSync(w.toml, FOREIGN);
  assert.deepEqual(codexNotifyOffer(w.codex, V, readManifest(w.dataDir)), { state: 'existing', layout: 'supported' });
  const preview = notifyPlan(w.o);
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN, 'a preview writes nothing');
  const e = installNotify(w.o, preview);
  assert.equal(e.route, 'codex-notify');
  assert.equal(e.profileKey, KEY);
  assert.deepEqual(e.owned, [{ pointer: '/notify', value: notifyArgv(w.dataDir, KEY), old: ['/Applications/Other.app/notifier', '--codex'] }]);
  assert.deepEqual(notifyArgv(w.dataDir, KEY), [join(w.dataDir, 'integrations', 'bin', 'xaibo-notify'), KEY]);
  assert.match(readFileSync(w.toml, 'utf8'), /xaibo-notify/);
  assert.deepEqual(codexNotifyOffer(w.codex, V, readManifest(w.dataDir)), { state: 'connected' });
  assert.equal(code(() => notifyPlan(w.o)), 'duplicate');
  assert.equal(removeNotify(e, { dataDir: w.dataDir, bounds: w.bounds }).result, 'restored');
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN, 'byte-identical');
  assert.deepEqual(readRetired(w.dataDir), [{ argv: notifyArgv(w.dataDir, KEY), original: ['/Applications/Other.app/notifier', '--codex'] }]);
  assert.equal(statSync(join(w.dataDir, 'integrations', 'notify-retired.json')).mode & 0o777, 0o600);
});

test('absent notify: the block is inserted; removal of a file Xaibo created removes it; no original is retired', () => {
  const w = world();
  const e = installNotify(w.o, notifyPlan(w.o));
  assert.equal(e.existed, false);
  assert.equal(removeNotify(e, { dataDir: w.dataDir, bounds: w.bounds }).result, 'removed');
  assert.deepEqual(readRetired(w.dataDir), [{ argv: notifyArgv(w.dataDir, KEY), original: null }]);
});

test('unsupported layout, a changed file and an edited block refuse or conflict without writing', () => {
  const w = world();
  writeFileSync(w.toml, 'notify = "not an array"\n');
  assert.deepEqual(codexNotifyOffer(w.codex, V, []), { state: 'existing', layout: 'unsupported' });
  assert.equal(code(() => notifyPlan(w.o)), 'layout');
  writeFileSync(w.toml, FOREIGN);
  const preview = notifyPlan(w.o);
  writeFileSync(w.toml, FOREIGN + '# edit\n');
  assert.equal(code(() => installNotify(w.o, preview)), 'changed');
  const e = installNotify(w.o, notifyPlan(w.o));
  writeFileSync(w.toml, readFileSync(w.toml, 'utf8').replace(KEY + '"]', 'p-other"]'));
  const before = readFileSync(w.toml, 'utf8');
  const r = removeNotify(readManifest(w.dataDir).find((x) => x.id === e.id)!, { dataDir: w.dataDir, bounds: w.bounds });
  assert.equal(r.result, 'structural');
  assert.deepEqual(r.conflicts, [{ pointer: '/notify' }]);
  assert.equal(readFileSync(w.toml, 'utf8'), before, 'a conflict writes nothing');
});

test('offer: unverified version, unknown when unreadable, and a wrapper argv without an entry needs review (never connected)', () => {
  const w = world();
  assert.deepEqual(codexNotifyOffer(w.codex, '0.159.0', []), { state: 'unverified' });
  assert.deepEqual(codexNotifyOffer(w.codex, V, []), { state: 'absent' });
  writeFileSync(w.toml, 'notify = [' + JSON.stringify(notifyArgv(w.dataDir, KEY)[0]) + ', "p-notify-1"]\n');
  assert.deepEqual(codexNotifyOffer(w.codex, V, []), { state: 'conflict' });
  writeFileSync(w.toml, 'notify = [\n');
  assert.deepEqual(codexNotifyOffer(w.codex, V, []), { state: 'unknown' });
});

test('diff review: a failed retired write never blocks removal; a wrapper argv in config without an entry is refused (bare name too)', () => {
  const w = world();
  writeFileSync(w.toml, FOREIGN);
  const e = installNotify(w.o, notifyPlan(w.o));
  mkdirSync(join(w.dataDir, 'integrations', 'notify-retired.json')); // a directory: the write fails
  assert.equal(removeNotify(e, { dataDir: w.dataDir, bounds: w.bounds }).result, 'restored');
  assert.equal(readFileSync(w.toml, 'utf8'), FOREIGN);
  for (const prog of ['xaibo-notify', '/elsewhere/bin/xaibo-notify']) {
    writeFileSync(w.toml, `notify = [${JSON.stringify(prog)}, "p"]\n`);
    assert.deepEqual(codexNotifyOffer(w.codex, V, readManifest(w.dataDir)), { state: 'conflict' }, prog);
    assert.equal(code(() => notifyPlan(w.o)), 'duplicate', prog);
  }
});

test('diff review L5: a tampered codex-notify entry is refused before anything is reverted', () => {
  const w = world();
  writeFileSync(w.toml, FOREIGN);
  const e = installNotify(w.o, notifyPlan(w.o));
  const after = readFileSync(w.toml, 'utf8');
  for (const bad of [{ ...e, owned: [{ ...e.owned[0]!, old: notifyArgv(w.dataDir, KEY) }] }, { ...e, text: { ...e.text!, kept: [] } }, { ...e, created: ['/x'] }, { ...e, profileKey: 'other' }]) {
    assert.equal(code(() => removeNotify(bad, { dataDir: w.dataDir, bounds: w.bounds })), 'manifest');
  }
  assert.equal(readFileSync(w.toml, 'utf8'), after, 'nothing reverted');
});
