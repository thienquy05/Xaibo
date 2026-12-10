// XAIBO-PROD-772 (V1C-J-E1; record M r2.1 section 3 [N1]-[N8], [P1]-[P3]; security review J-E1 H1-H3, M1-M4, L3, L4): the Claude MCP
// plugin route's engine. A separate marketplace and plugin (xaibo-mcp@xaibo-mcp) built in <dataDir>/integrations/claude-mcp-plugin/<key>/;
// install: pending 'prepare' entry (owned-file hashes, snapshot ids) before the dir, evidence snapshots holding no bytes, marketplace add,
// install, a strict effect check (the cached .mcp.json names our command and registration), applied; removal never restores a Claude
// file: the CLI's removal stands, residue naming the plugin keeps the entry, other residue and unknown-cause changes are reported; a
// durable 'cleanup' phase deletes only files matching their recorded hashes. Ownership, owned-file hashes and confinement are rechecked
// before every CLI step. A fake claude plays 2.1.340's verbs (test/helpers/fake-claude.ts). Synthetic temp profiles only.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deployShim, installMcpPlugin, installPlugin, MCP_MARKETPLACE, MCP_PLUGIN_REF, previewMcpPlugin, previewPlugin, PLUGIN_REF, uninstallMcpPlugin, uninstallPlugin, writePlugin,
  type PluginOptions,
} from '../../src/service/adapters/claude/setup.ts';
import { mcpCommand } from '../../src/service/integrations/mcp.ts';
import { apply, checkEntry, ConfigError, plan, readManifest, recordEntry, revert, type Bounds, type ManifestEntry } from '../../src/service/config/transaction.ts';
import { writeFakeClaude } from '../helpers/fake-claude.ts';

const REPO = join(import.meta.dirname, '..', '..');
const REF = 'xaibo-mcp@xaibo-mcp';
const OWNED = ['.claude-plugin/marketplace.json', 'xaibo-mcp/.claude-plugin/plugin.json', 'xaibo-mcp/.mcp.json'];
const SETTINGS_SENTINEL = 'xaibo-fixture-settings-sentinel-7f3a';
const ACCOUNT_SENTINEL = 'xaibo-fixture-account-sentinel-91c2';
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
type Step = 'before-entry' | 'written' | 'marketplace-add' | 'install' | 'uninstall' | 'marketplace-remove' | 'cleanup' | 'cleanup-file' | 'dispose';
/** Test-only hook (the implementation adds it to PluginOptions): runs after each named step; a throw simulates a crash there (no
 *  compensation runs), a write simulates another writer. */
type Opts = PluginOptions & { afterStep?: (step: Step) => void };
interface Removal { result: string; residue: string[]; conflicts: { pointer: string }[]; kept: string[]; changes: string[] }

const bases: string[] = [];
after(() => { for (const b of bases) rmSync(b, { recursive: true, force: true }); });

function sandbox(o: { settings?: object | null; claudeJson?: object | null } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'xcm-')));
  bases.push(base);
  const profile = join(base, 'profile');
  const configDir = join(profile, '.claude');
  const dataDir = join(base, 'data');
  mkdirSync(configDir, { recursive: true });
  mkdirSync(dataDir);
  const settings = o.settings === undefined ? { model: 'claude-fixture', fixtureNote: SETTINGS_SENTINEL } : o.settings;
  if (settings) writeFileSync(join(configDir, 'settings.json'), JSON.stringify(settings, null, 2));
  const claudeJson = o.claudeJson === undefined ? { fixtureAccount: { note: ACCOUNT_SENTINEL }, numStartups: 1 } : o.claudeJson;
  if (claudeJson) writeFileSync(join(configDir, '.claude.json'), JSON.stringify(claudeJson, null, 2));
  const claude = join(base, 'fake-claude');
  writeFakeClaude(claude);
  const fwd = join(base, 'forwarder-build');
  writeFileSync(fwd, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const shim = deployShim(dataDir, { hook: join(REPO, 'src', 'forwarder', 'xaibo-hook'), forwarder: fwd, mcp: fwd, mcpServer: fwd });
  const bounds: Bounds = { root: profile, denied: [join(base, 'denied')] };
  const opts: Opts = { dataDir, profileKey: 'p1', configDir, claude, bounds, path: '/usr/bin:/bin' };
  writeFileSync(join(profile, 'fake-claude.data'), dataDir);
  writeFileSync(join(profile, 'fake-claude.trees'), ''); // the fake records the config dir's tree around every call
  const lines = (f: string) => (existsSync(join(profile, f)) ? readFileSync(join(profile, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown) : []);
  const log = () => lines('fake-claude.log') as { argv: string[]; dir: string }[];
  const calls = () => log().map((l) => l.argv.slice(0, 3).join(' '));
  const trees = () => lines('fake-claude.trees') as { argv: string[]; before: Record<string, string>; after: Record<string, string> }[];
  const setMode = (m: string) => writeFileSync(join(profile, 'fake-claude.mode'), m);
  const dir = join(dataDir, 'integrations', 'claude-mcp-plugin', 'p1');
  const outside = join(base, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'sentinel'), 'outside-sentinel');
  return {
    base, profile, configDir, dataDir, claude, shim, bounds, o: opts, log, calls, trees, setMode, dir, outside, reg: randomUUID(),
    settings: join(configDir, 'settings.json'), claudeJson: join(configDir, '.claude.json'),
    known: join(configDir, 'plugins', 'known_marketplaces.json'), installed: join(configDir, 'plugins', 'installed_plugins.json'),
    backups: join(dataDir, 'integrations', 'backups'),
  };
}
type S = ReturnType<typeof sandbox>;

const codeOf = async (p: Promise<unknown> | (() => unknown)) => {
  try { await (typeof p === 'function' ? p() : p); } catch (e) { return e instanceof ConfigError ? e.code : String(e); }
  return 'no error';
};
/** A ConfigError refusal (any fixed code), not a crash. */
const refusal = (code: string) => code !== 'no error' && /^[a-z-]+$/.test(code);
const install = async (s: S, extra: Partial<Opts> = {}) => {
  const o = { ...s.o, ...extra } as Opts;
  return installMcpPlugin(o, previewMcpPlugin(o), s.reg);
};
const uninstall = (s: S, extra: Partial<Opts> = {}) => uninstallMcpPlugin({ ...s.o, ...extra } as Opts) as Promise<Removal>;
const crashAt = (at: Step): Partial<Opts> => ({ afterStep: (step: Step) => { if (step === at) throw new Error('simulated crash at ' + at); } });
const mine = (s: S) => readManifest(s.dataDir).filter((e) => e.route === ('claude-mcp-plugin' as ManifestEntry['route']));
const field = (e: ManifestEntry | undefined, k: string) => (e as unknown as Record<string, unknown> | undefined)?.[k];

/** Every regular file, link and dir under root (relative path -> content hash and mode, 'dir' or 'link'). */
function tree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string, rel: string) => {
    let names: string[];
    try { names = readdirSync(d).sort(); } catch { return; }
    for (const n of names) {
      const p = join(d, n), r = rel ? rel + '/' + n : n;
      const st = lstatSync(p);
      if (st.isSymbolicLink()) out[r] = 'link';
      else if (st.isDirectory()) { out[r] = 'dir'; walk(p, r); }
      else { let h = 'unreadable'; try { h = sha(readFileSync(p)); } catch { /* chmod 000 */ } out[r] = h + ':' + (st.mode & 0o777); }
    }
  };
  walk(root, '');
  return out;
}
/** Everything in the sandbox outside the config dir, the data dir and the fake's own side files. */
const outsideTree = (s: S) => Object.fromEntries(Object.entries(tree(s.base)).filter(([k]) =>
  !k.startsWith('profile/.claude/') && k !== 'profile/.claude' && !k.startsWith('data/') && k !== 'data' && !/^profile\/fake-claude\./.test(k) && k !== 'fake-claude'));
/** [N1]: only "claude plugin" wrote the config dir: its tree before the first call is the initial one, each call starts where the
 *  previous ended, and nothing changed after the last call. */
function onlyCli(s: S, initial: Record<string, string>) {
  let cur = initial;
  for (const c of s.trees()) { assert.deepEqual(c.before, cur, 'changed before ' + c.argv.join(' ')); cur = c.after; }
  assert.deepEqual(tree(s.configDir), cur, 'nothing changed the config dir after the last CLI call');
}
/** Files under dir whose bytes contain needle. */
const holding = (dir: string, needle: string) => Object.keys(tree(dir)).filter((r) => {
  try { return lstatSync(join(dir, r)).isFile() && readFileSync(join(dir, r)).includes(needle); } catch { return false; }
});
const files = (dir: string) => (existsSync(dir) ? Object.entries(tree(dir)).filter(([, v]) => v !== 'dir').map(([k]) => k).sort() : []);
const json = (f: string) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown> : {});
const registryNames = (s: S) => {
  const set = json(s.settings), inst = json(s.installed);
  const plugins = (inst['plugins'] ?? inst) as Record<string, unknown>;
  return [...Object.keys((set['enabledPlugins'] ?? {}) as object), ...Object.keys(plugins), ...Object.keys(json(s.known))].filter((k) => k.includes('xaibo-mcp'));
};
const mutate = (f: string) => writeFileSync(f, readFileSync(f, 'utf8') + '\n');

// --- hooks spec unchanged (smoke; the full hooks suite is test/unit/claude-plugin-setup.test.ts) -------------------------------

test('hooks spec unchanged: same layout, argv and restore; a hooks-only profile has no .mcp.json', async () => {
  const s = sandbox();
  const pre = readFileSync(s.settings);
  const hooksDir = writePlugin(s.dataDir, 'p1', s.shim);
  assert.deepEqual(files(hooksDir), ['.claude-plugin/marketplace.json', 'xaibo-hooks/.claude-plugin/plugin.json', 'xaibo-hooks/hooks/hooks.json']);
  rmSync(hooksDir, { recursive: true });
  await installPlugin(s.o, previewPlugin(s.o));
  assert.deepEqual(s.log().map((l) => l.argv), [['plugin', 'marketplace', 'add', hooksDir], ['plugin', 'install', PLUGIN_REF, '-s', 'user']]);
  assert.deepEqual(holding(s.dataDir, 'mcpServers'), []);
  assert.deepEqual(await uninstallPlugin(s.o), { result: 'restored', preHashRestored: true, residue: [], conflicts: [] });
  assert.deepEqual(readFileSync(s.settings), pre);
});

// --- preview, install, removal ----------------------------------------------------------------------------------------------

test('preview: the names and argv of the MCP route; nothing runs, nothing written', () => {
  const s = sandbox();
  assert.equal(MCP_MARKETPLACE, 'xaibo-mcp');
  assert.equal(MCP_PLUGIN_REF, REF);
  const pv = previewMcpPlugin(s.o);
  assert.equal(pv.target, s.settings);
  assert.deepEqual(pv.argv, [['plugin', 'marketplace', 'add', s.dir], ['plugin', 'install', REF, '-s', 'user'], ['plugin', 'marketplace', 'remove', 'xaibo-mcp']]);
  assert.deepEqual(s.log(), []);
  assert.ok(!existsSync(s.dir));
  assert.deepEqual(readManifest(s.dataDir), []);
});

for (const variant of ['settings present', 'settings absent'] as const) {
  test('round trip (' + variant + '): only claude plugin writes Claude files, never a Xaibo restore; hashes recorded; residue reported; no bytes kept', async () => {
    const s = sandbox(variant === 'settings absent' ? { settings: null } : {});
    const initial = tree(s.configDir), out0 = outsideTree(s);
    const pre = existsSync(s.settings) ? readFileSync(s.settings) : null;
    const entry = await install(s);
    assert.deepEqual(s.log().map((l) => l.argv), [['plugin', 'marketplace', 'add', s.dir], ['plugin', 'install', REF, '-s', 'user']]);
    assert.ok(s.log().every((l) => l.dir === s.configDir));
    assert.equal(entry.route, 'claude-mcp-plugin');
    assert.equal(entry.state, 'applied');
    assert.equal(entry.target, s.settings);
    assert.equal(entry.registration, s.reg);
    assert.equal(entry.profileKey, 'p1');
    assert.deepEqual([entry.backup, entry.owned, entry.created], [null, [], []]);
    assert.deepEqual(mine(s).map((e) => e.id), [entry.id]);
    // the plugin dir: exactly the three owned files, private
    assert.deepEqual(files(s.dir), [...OWNED].sort());
    assert.equal(statSync(s.dir).mode & 0o777, 0o700);
    for (const f of OWNED) assert.equal(statSync(join(s.dir, f)).mode & 0o777, 0o600, f);
    const mp = json(join(s.dir, OWNED[0]!)) as { name?: string; plugins?: { name?: string }[] };
    assert.equal(mp.name, 'xaibo-mcp');
    assert.deepEqual(mp.plugins?.map((p) => p.name), ['xaibo-mcp']);
    const pj = json(join(s.dir, OWNED[1]!));
    assert.equal(pj['name'], 'xaibo-mcp');
    assert.ok(!('mcpServers' in pj), 'the server is declared in .mcp.json only');
    assert.deepEqual(json(join(s.dir, OWNED[2]!)), { mcpServers: { xaibo: { command: mcpCommand(s.dataDir), args: ['--registration', s.reg] } } });
    // [N3]: owned-file hashes in the entry; H3: in their own field
    const hashes = field(entry, 'files') as Record<string, string>;
    assert.deepEqual(Object.keys(hashes).sort(), [...OWNED].sort());
    for (const f of OWNED) assert.equal(hashes[f], sha(readFileSync(join(s.dir, f))), f);
    // M1: evidence snapshots hold key names and hashes, never bytes
    assert.ok((field(entry, 'snapshots') as string[]).length > 0);
    assert.deepEqual(holding(s.dataDir, ACCOUNT_SENTINEL), [], '.claude.json bytes never stored');
    assert.deepEqual(holding(s.dataDir, SETTINGS_SENTINEL), [], 'settings.json bytes never stored');
    assert.ok(holding(s.dataDir, 'fixtureAccount').length > 0, '.claude.json top-level key names are kept');
    onlyCli(s, initial);

    const r = await uninstall(s);
    assert.deepEqual(s.calls().slice(2), ['plugin uninstall xaibo-mcp@xaibo-mcp', 'plugin marketplace remove']);
    assert.equal(r.result, 'removed');
    assert.deepEqual([r.conflicts, r.kept, r.changes], [[], [], []]);
    for (const label of ['plugins/cache', 'backups']) assert.ok(r.residue.includes(label), label);
    assert.ok(r.residue.some((x) => x.startsWith('.claude.json')), 'the .claude.json key is reported');
    assert.ok(!JSON.stringify(r).includes(SETTINGS_SENTINEL) && !JSON.stringify(r).includes(ACCOUNT_SENTINEL));
    assert.deepEqual(registryNames(s), []);
    assert.ok(existsSync(join(s.configDir, 'plugins', 'cache')), 'residue is never deleted by Xaibo');
    if (pre) assert.notDeepEqual(readFileSync(s.settings), pre, 'settings.json is never restored: the CLI result stands');
    else assert.ok(existsSync(s.settings), 'a settings.json the CLI created is never removed by Xaibo');
    onlyCli(s, initial);
    assert.deepEqual(mine(s), []);
    assert.ok(!existsSync(s.dir));
    assert.deepEqual(readdirSync(s.backups), [], 'snapshots disposed with the record');
    assert.deepEqual(holding(s.dataDir, ACCOUNT_SENTINEL), []);
    assert.deepEqual(holding(s.dataDir, SETTINGS_SENTINEL), []);
    assert.deepEqual(outsideTree(s), out0, 'nothing written outside the config dir and the data dir');
    assert.equal(await codeOf(uninstall(s)), 'not-installed');
  });
}

test('a registration that is not a uuid is refused before anything runs', async () => {
  const s = sandbox();
  assert.equal(await codeOf(installMcpPlugin(s.o, previewMcpPlugin(s.o), 'not-a-uuid')), 'ops');
  assert.deepEqual(s.log(), []);
  assert.deepEqual(readManifest(s.dataDir), []);
});

test('a failed install is compensated (marketplace remove): CLI failure drops entry and dir; no enable or a wrong cached registration (M3) fail too', async () => {
  for (const mode of ['mcp-fail-install', 'mcp-no-enable', 'mcp-cache-wrong']) {
    const s = sandbox();
    const initial = tree(s.configDir);
    s.setMode(mode);
    assert.equal(await codeOf(install(s)), 'cli', mode);
    assert.deepEqual(s.calls(), ['plugin marketplace add', 'plugin install xaibo-mcp@xaibo-mcp', 'plugin marketplace remove'], mode);
    onlyCli(s, initial);
    if (mode === 'mcp-fail-install') {
      assert.deepEqual(mine(s), [], mode);
      assert.ok(!existsSync(s.dir), mode);
      assert.deepEqual(readdirSync(s.backups), [], mode);
    } else assert.equal(mine(s).length, 1, mode + ': the installed registry entry is residue naming the plugin: kept');
  }
});

test('the executable changes between CLI steps: nothing more runs (not even the compensation); entry kept', async () => {
  const s = sandbox();
  s.setMode('mcp-touch-self');
  assert.equal(await codeOf(install(s)), 'changed');
  assert.deepEqual(s.calls(), ['plugin marketplace add']);
  assert.equal(field(mine(s)[0], 'phase'), 'marketplace');
});

// --- owned files [N3], H2, M4 --------------------------------------------------------------------------------------------------

test('M4: an owned file changed between the write and marketplace add: conflict, no CLI call; cleanup keeps it and reports it', async () => {
  for (const rel of OWNED) {
    const s = sandbox();
    assert.equal(await codeOf(install(s, { afterStep: (st: Step) => { if (st === 'written') mutate(join(s.dir, rel)); } })), 'changed', rel);
    assert.deepEqual(s.log(), [], rel);
    assert.equal(field(mine(s)[0], 'phase'), 'prepare', rel);
    const changed = readFileSync(join(s.dir, rel));
    const r = await uninstall(s);
    assert.equal(r.result, 'removed', rel);
    assert.deepEqual(r.kept, [rel], rel);
    assert.deepEqual(readFileSync(join(s.dir, rel)), changed, rel + ': never deleted');
    assert.deepEqual(files(s.dir), [rel], rel + ': the matching files deleted');
    assert.deepEqual(s.log(), [], rel + ': a prepare entry is cleaned without the CLI');
    assert.deepEqual(mine(s), []);
  }
});

test('M4: an owned file changed between marketplace add and plugin install: no install, no compensation; entry kept', async () => {
  const s = sandbox();
  assert.equal(await codeOf(install(s, { afterStep: (st: Step) => { if (st === 'marketplace-add') mutate(join(s.dir, 'xaibo-mcp/.mcp.json')); } })), 'changed');
  assert.deepEqual(s.calls(), ['plugin marketplace add']);
  assert.equal(field(mine(s)[0], 'phase'), 'marketplace');
});

test('[N3]: an owned file changed, missing or extra before uninstall: conflict, no CLI call, nothing deleted, entry kept', async () => {
  const cases: [string, string, (s: S) => void][] = [
    ...OWNED.map((rel) => ['changed', rel, (s: S) => mutate(join(s.dir, rel))] as [string, string, (s: S) => void]),
    ['missing', 'xaibo-mcp/.mcp.json', (s) => unlinkSync(join(s.dir, 'xaibo-mcp/.mcp.json'))],
    ['extra', 'xaibo-mcp/extra.json', (s) => writeFileSync(join(s.dir, 'xaibo-mcp/extra.json'), '{}')],
  ];
  for (const [how, rel, change] of cases) {
    const name = how + ' ' + rel;
    const s = sandbox();
    await install(s);
    change(s);
    const initial = tree(s.configDir), dir0 = tree(s.dir);
    const r = await uninstall(s);
    assert.equal(r.result, 'unchanged', name);
    assert.deepEqual(r.conflicts, [{ pointer: 'file:' + rel }], name);
    assert.equal(s.log().length, 2, name + ': no CLI call after the install');
    assert.deepEqual(tree(s.configDir), initial, name);
    assert.deepEqual(tree(s.dir), dir0, name);
    assert.equal(mine(s).length, 1, name);
  }
});

test('[P3]/H2: an owned file changed before the cleanup deletion is kept and reported; a later install refuses to rebuild over it', async () => {
  for (const rel of OWNED) {
    const s = sandbox();
    await install(s);
    const r = await uninstall(s, { afterStep: (st: Step) => { if (st === 'cleanup') mutate(join(s.dir, rel)); } });
    assert.equal(r.result, 'removed', rel);
    assert.deepEqual(r.kept, [rel], rel);
    assert.deepEqual(files(s.dir), [rel], rel);
    assert.deepEqual(mine(s), [], rel + ': the record is disposed of');
    const kept = readFileSync(join(s.dir, rel));
    const n = s.log().length;
    assert.equal(await codeOf(install(s)), 'duplicate', rel + ': never rebuilt over an unrecorded file');
    assert.equal(s.log().length, n, rel);
    assert.deepEqual(readFileSync(join(s.dir, rel)), kept, rel);
  }
});

test('H2: a foreign file in the plugin dir survives a prepare cleanup and is reported; owned files deleted one by one', async () => {
  const s = sandbox();
  const plant = (st: Step) => { if (st === 'written') { writeFileSync(join(s.dir, 'xaibo-mcp', 'foreign.txt'), 'not Xaibo'); throw new Error('simulated crash at written'); } };
  assert.match(await codeOf(install(s, { afterStep: plant })), /simulated crash/);
  const r = await uninstall(s);
  assert.equal(r.result, 'removed');
  assert.deepEqual(r.kept, ['xaibo-mcp/foreign.txt']);
  assert.deepEqual(files(s.dir), ['xaibo-mcp/foreign.txt']);
  assert.equal(readFileSync(join(s.dir, 'xaibo-mcp', 'foreign.txt'), 'utf8'), 'not Xaibo');
  assert.deepEqual(mine(s), []);
});

// --- ownership [P2], H1 ----------------------------------------------------------------------------------------------------------

test('[P2]: ownership changed between plugin uninstall and marketplace remove: conflict, marketplace remove not run, entry kept', async () => {
  const writers: [string, (s: S) => void][] = [
    ['foreign marketplace path', (s) => { const k = json(s.known) as Record<string, unknown>; k['xaibo-mcp'] = { source: { source: 'directory', path: join(s.base, 'other-marketplace') } }; writeFileSync(s.known, JSON.stringify(k)); }],
    ['foreign plugin on it', (s) => { const i = json(s.installed) as { plugins: Record<string, unknown> }; i.plugins['other@xaibo-mcp'] = [{ scope: 'user' }]; writeFileSync(s.installed, JSON.stringify(i)); }],
  ];
  for (const [name, write] of writers) {
    const s = sandbox();
    await install(s);
    const r = await uninstall(s, { afterStep: (st: Step) => { if (st === 'uninstall') write(s); } });
    assert.equal(r.result, 'unchanged', name);
    assert.ok(r.conflicts.length > 0, name);
    assert.deepEqual(s.calls().slice(2), ['plugin uninstall xaibo-mcp@xaibo-mcp'], name + ': marketplace remove not run');
    assert.equal(mine(s).length, 1, name);
    assert.ok(existsSync(s.dir), name);
  }
});

test('[P2]: ownership changed before the install compensation: the compensation does not run; entry kept', async () => {
  const s = sandbox();
  s.setMode('mcp-fail-install');
  const foreign = (st: Step) => { if (st === 'install') { mkdirSync(join(s.configDir, 'plugins'), { recursive: true }); writeFileSync(s.installed, JSON.stringify({ version: 2, plugins: { 'other@xaibo-mcp': [{ scope: 'user' }] } })); } };
  assert.ok(refusal(await codeOf(install(s, { afterStep: foreign }))));
  assert.deepEqual(s.calls(), ['plugin marketplace add', 'plugin install xaibo-mcp@xaibo-mcp']);
  assert.equal(mine(s).length, 1);
});

test('H1: a foreign xaibo-mcp marketplace, a foreign plugin on it, or the xaibo-mcp plugin under another marketplace is refused before any CLI call', async () => {
  const cases: [string, (s: S) => void][] = [
    ['foreign marketplace', (s) => writeFileSync(s.known, JSON.stringify({ 'xaibo-mcp': { source: { source: 'directory', path: join(s.base, 'other-marketplace') } } }))],
    ['enabled other@xaibo-mcp', (s) => writeFileSync(s.settings, JSON.stringify({ enabledPlugins: { 'other@xaibo-mcp': true } }))],
    ['installed other@xaibo-mcp', (s) => writeFileSync(s.installed, JSON.stringify({ version: 2, plugins: { 'other@xaibo-mcp': [{ scope: 'user' }] } }))],
    ['enabled xaibo-mcp@evil', (s) => writeFileSync(s.settings, JSON.stringify({ enabledPlugins: { 'xaibo-mcp@evil': true } }))],
    ['installed xaibo-mcp@evil', (s) => writeFileSync(s.installed, JSON.stringify({ version: 2, plugins: { 'xaibo-mcp@evil': [{ scope: 'user' }] } }))],
  ];
  for (const [name, change] of cases) {
    const s = sandbox();
    mkdirSync(join(s.configDir, 'plugins'));
    change(s);
    assert.equal(await codeOf(() => previewMcpPlugin(s.o)), 'duplicate', name);
    assert.deepEqual(s.log(), [], name);
    assert.deepEqual(readManifest(s.dataDir), [], name);
  }
});

test('ownership not proven at removal: owner-changed enabled value, foreign plugin, xaibo-mcp@evil -> conflict, no CLI call, entry kept', async () => {
  const cases: [string, (s: S) => void, string][] = [
    ['disabled', (s) => { const d = json(s.settings) as { enabledPlugins: Record<string, unknown> }; d.enabledPlugins[REF] = false; writeFileSync(s.settings, JSON.stringify(d)); }, '/enabledPlugins/' + REF],
    ['foreign plugin', (s) => { const i = json(s.installed) as { plugins: Record<string, unknown> }; i.plugins['other@xaibo-mcp'] = [{}]; writeFileSync(s.installed, JSON.stringify(i)); }, 'marketplace:xaibo-mcp'],
    ['xaibo-mcp@evil', (s) => { const i = json(s.installed) as { plugins: Record<string, unknown> }; i.plugins['xaibo-mcp@evil'] = [{}]; writeFileSync(s.installed, JSON.stringify(i)); }, 'marketplace:xaibo-mcp'],
  ];
  for (const [name, change, pointer] of cases) {
    const s = sandbox();
    await install(s);
    change(s);
    const r = await uninstall(s);
    assert.equal(r.result, 'unchanged', name);
    assert.deepEqual(r.conflicts, [{ pointer }], name);
    assert.equal(s.log().length, 2, name);
    assert.equal(mine(s).length, 1, name);
  }
});

// --- residue and registry evidence [N6] ---------------------------------------------------------------------------------------------

test('residue naming xaibo-mcp keeps the entry (unchanged); a retry finishes the removal', async () => {
  const s = sandbox();
  await install(s);
  s.setMode('mcp-residue');
  const r = await uninstall(s);
  assert.equal(r.result, 'unchanged');
  for (const label of [REF, 'installed:' + REF]) assert.ok(r.residue.includes(label), label);
  assert.equal(mine(s).length, 1);
  assert.deepEqual(files(s.dir), [...OWNED].sort(), 'nothing of the plugin dir deleted while residue names it');
  s.setMode('');
  const n = s.log().length;
  assert.equal((await uninstall(s)).result, 'removed');
  assert.deepEqual(s.calls().slice(n), ['plugin uninstall xaibo-mcp@xaibo-mcp']);
  assert.deepEqual(mine(s), []);
});

test('[P2]/M1: an unrelated change during the transaction is reported as a change of unknown cause (key pointer only), never blocking', async () => {
  const s = sandbox({ settings: { theme: 'dark', fixtureNote: SETTINGS_SENTINEL } });
  s.setMode('mcp-unrelated');
  await install(s);
  s.setMode('');
  const r = await uninstall(s);
  assert.equal(r.result, 'removed');
  assert.ok(r.changes.includes('settings.json#/theme'), JSON.stringify(r.changes));
  assert.ok(!JSON.stringify(r).includes('cli-changed') && !JSON.stringify(r).includes(SETTINGS_SENTINEL), 'pointers only, never values');
  assert.equal(json(s.settings)['theme'], 'cli-changed', 'never restored');
});

test('L3: an unreadable .claude.json or an oversized registry before the first CLI step is refused', async () => {
  const s = sandbox();
  chmodSync(s.claudeJson, 0o000);
  assert.ok(refusal(await codeOf(install(s))));
  chmodSync(s.claudeJson, 0o600);
  const t = sandbox();
  mkdirSync(join(t.configDir, 'plugins'));
  writeFileSync(t.known, JSON.stringify({ pad: 'x'.repeat(5 << 20) }));
  assert.ok(refusal(await codeOf(install(t))));
  assert.deepEqual([...s.log(), ...t.log()], []);
  assert.deepEqual([...mine(s), ...mine(t)], []);
});

// --- crash windows ---------------------------------------------------------------------------------------------------------------

test('install crash windows: each leaves a state the removal recovers; a fresh install then works', async () => {
  const windows: [Step, string | null, string[]][] = [
    ['before-entry', null, []],
    ['written', 'prepare', []],
    ['marketplace-add', 'marketplace', ['plugin marketplace remove']],
    ['install', 'install', ['plugin uninstall xaibo-mcp@xaibo-mcp', 'plugin marketplace remove']],
  ];
  for (const [at, phase, retry] of windows) {
    const s = sandbox();
    assert.match(await codeOf(install(s, crashAt(at))), /simulated crash/, at);
    const [e] = mine(s);
    if (phase === null) {
      assert.equal(e, undefined, at + ': no entry');
      assert.ok(!existsSync(s.dir), at + ': the dir is written after the pending entry');
      assert.deepEqual(readdirSync(s.backups), [], at + ': no snapshot');
      assert.deepEqual(s.log(), [], at);
    } else {
      assert.equal(e?.state, 'pending', at);
      assert.equal(field(e, 'phase'), phase, at);
      assert.equal(e?.registration, s.reg, at);
      assert.equal(await codeOf(install(s)), 'duplicate', at + ': L4 one entry per target');
      const n = s.log().length;
      assert.equal((await uninstall(s)).result, 'removed', at);
      assert.deepEqual(s.calls().slice(n), retry, at);
    }
    assert.deepEqual(mine(s), [], at);
    assert.deepEqual(files(s.dir), [], at);
    assert.deepEqual(readdirSync(s.backups), [], at + ': snapshots disposed');
    assert.deepEqual(registryNames(s), [], at);
    assert.equal((await install(s)).state, 'applied', at + ': recovered');
  }
});

test('removal crash windows: the entry and evidence stay until the last step; a retry finishes without repeating CLI steps', async () => {
  const windows: [Step, string | null, string[]][] = [
    ['uninstall', null, ['plugin marketplace remove']],
    ['marketplace-remove', null, []],
    ['cleanup', 'cleanup', []],
    ['cleanup-file', 'cleanup', []],
    ['dispose', 'cleanup', []],
  ];
  for (const [at, phase, retry] of windows) {
    const s = sandbox();
    await install(s);
    assert.match(await codeOf(uninstall(s, crashAt(at))), /simulated crash/, at);
    const [e] = mine(s);
    assert.ok(e, at + ': entry kept');
    assert.ok((field(e, 'snapshots') as string[]).every((id) => existsSync(join(s.backups, id))) || at === 'dispose', at + ': evidence kept');
    if (phase) assert.equal(field(e, 'phase'), phase, at);
    if (at === 'cleanup-file') assert.equal(files(s.dir).length, OWNED.length - 1, 'crashed after one deletion');
    if (phase) assert.equal(await codeOf(install(s)), 'duplicate', at + ': L4');
    const n = s.log().length;
    const r = await uninstall(s);
    assert.equal(r.result, 'removed', at);
    assert.deepEqual(r.kept, [], at);
    assert.deepEqual(s.calls().slice(n), retry, at);
    assert.deepEqual(mine(s), [], at);
    assert.ok(!existsSync(s.dir), at);
    assert.deepEqual(readdirSync(s.backups), [], at);
  }
});

test('L4: a cleanup resume never follows a plugin dir replaced by a link; the outside copy is untouched', async () => {
  const s = sandbox();
  await install(s);
  assert.match(await codeOf(uninstall(s, crashAt('cleanup'))), /simulated crash/);
  const copy = join(s.outside, 'p1');
  cpSync(s.dir, copy, { recursive: true });
  rmSync(s.dir, { recursive: true });
  symlinkSync(copy, s.dir);
  const before = tree(s.outside);
  assert.ok(refusal(await codeOf(uninstall(s))));
  assert.deepEqual(tree(s.outside), before);
  assert.equal(mine(s).length, 1);
});

// --- confinement [N4], M2; repository [N5] ---------------------------------------------------------------------------------------

test('[N4]: a backups or plugins/cache link to an outside folder is refused before any CLI call; the outside sentinel stays', async () => {
  for (const which of ['backups', 'plugins/cache']) {
    const s = sandbox();
    mkdirSync(join(s.configDir, 'plugins'), { recursive: true });
    symlinkSync(s.outside, join(s.configDir, which));
    const before = tree(s.outside);
    assert.equal(await codeOf(() => previewMcpPlugin(s.o)), 'symlink', which);
    assert.deepEqual(s.log(), [], which);
    assert.deepEqual(tree(s.outside), before, which);
    // the hooks route shares the hardening
    assert.equal(await codeOf(() => previewPlugin(s.o)), 'symlink', 'hooks: ' + which);
  }
  const t = sandbox(); // a backups link appearing after install: the removal refuses before any CLI call
  await install(t);
  renameSync(join(t.configDir, 'backups'), join(t.profile, 'backups-moved'));
  symlinkSync(t.outside, join(t.configDir, 'backups'));
  assert.equal(await codeOf(uninstall(t)), 'symlink');
  assert.equal(t.log().length, 2);
  assert.deepEqual(readdirSync(t.outside), ['sentinel']);
  assert.equal(mine(t).length, 1);
});

test('[N4]: a link appearing between CLI steps stops the next step; nothing reached outside', async () => {
  const s = sandbox();
  const link = (st: Step) => { if (st === 'marketplace-add') { mkdirSync(join(s.configDir, 'plugins'), { recursive: true }); symlinkSync(s.outside, join(s.configDir, 'plugins', 'cache')); } };
  assert.equal(await codeOf(install(s, { afterStep: link })), 'symlink');
  assert.deepEqual(s.calls(), ['plugin marketplace add']);
  assert.deepEqual(readdirSync(s.outside), ['sentinel']);
  assert.equal(mine(s).length, 1);
});

test('M2: a linked top-level entry of the config dir, or a hard-linked settings.json, .claude.json or registry, is refused', async () => {
  const cases: [string, (s: S) => void][] = [
    ['sibling link', (s) => symlinkSync(s.outside, join(s.configDir, 'projects'))],
    ['hardlinked settings.json', (s) => linkSync(s.settings, join(s.profile, 'settings-hardlink'))],
    ['hardlinked .claude.json', (s) => linkSync(s.claudeJson, join(s.profile, 'claude-json-hardlink'))],
    ['hardlinked registry', (s) => { mkdirSync(join(s.configDir, 'plugins')); writeFileSync(s.known, '{}'); linkSync(s.known, join(s.profile, 'known-hardlink')); }],
  ];
  for (const [name, change] of cases) {
    const s = sandbox();
    change(s);
    assert.ok(refusal(await codeOf(install(s))), name);
    assert.deepEqual(s.log(), [], name);
    assert.deepEqual(readManifest(s.dataDir), [], name);
  }
});

test('[N5]: a config dir inside a repository (.git dir or file, at it or an ancestor) is refused at preview and at install', async () => {
  for (const [where, kind] of [['profile', 'dir'], ['profile/.claude', 'file']] as const) {
    const s = sandbox();
    const git = join(s.base, where, '.git');
    if (kind === 'dir') mkdirSync(git); else writeFileSync(git, 'gitdir: /tmp/xaibo-fixture-repo\n');
    assert.equal(await codeOf(() => previewMcpPlugin(s.o)), 'repository', where);
    assert.deepEqual(s.log(), []);
  }
  const t = sandbox();
  const pv = previewMcpPlugin(t.o);
  mkdirSync(join(t.profile, '.git'));
  assert.equal(await codeOf(installMcpPlugin(t.o, pv, t.reg)), 'repository');
  assert.deepEqual(t.log(), []);
  assert.deepEqual(readManifest(t.dataDir), []);
});

// --- both plugins in one profile -----------------------------------------------------------------------------------------------

test('both orders with the hooks plugin: each installs beside the other and is removed alone, the other intact', async () => {
  for (const order of ['hooks then MCP', 'MCP then hooks'] as const) {
    const s = sandbox();
    if (order === 'hooks then MCP') { await installPlugin(s.o, previewPlugin(s.o)); await install(s); } else { await install(s); await installPlugin(s.o, previewPlugin(s.o)); }
    const enabled = () => (json(s.settings)['enabledPlugins'] ?? {}) as Record<string, unknown>;
    assert.deepEqual([enabled()[PLUGIN_REF], enabled()[REF]], [true, true], order);
    if (order === 'hooks then MCP') {
      assert.notEqual((await uninstallPlugin(s.o)).result, 'unchanged', order);
      assert.equal(enabled()[REF], true, order + ': MCP plugin intact');
      assert.equal(mine(s).length, 1, order);
      assert.deepEqual(files(s.dir), [...OWNED].sort(), order);
      assert.equal((await uninstall(s)).result, 'removed', order);
    } else {
      assert.equal((await uninstall(s)).result, 'removed', order);
      assert.equal(enabled()[PLUGIN_REF], true, order + ': hooks plugin intact');
      assert.ok(existsSync(join(s.dataDir, 'integrations', 'claude-plugin', 'p1')), order);
      assert.equal(readManifest(s.dataDir).filter((e) => e.route === 'claude-plugin').length, 1, order);
      assert.notEqual((await uninstallPlugin(s.o)).result, 'unchanged', order);
    }
    assert.deepEqual(readManifest(s.dataDir), [], order);
    assert.deepEqual(Object.keys(enabled()), [], order);
  }
});

// --- transaction.ts ----------------------------------------------------------------------------------------------------------------

test('transaction: apply() and revert() refuse the claude-mcp-plugin route; checkEntry accepts the real entry and rejects malformed ones', async () => {
  const s = sandbox();
  const entry = await install(s);
  const route = 'claude-mcp-plugin' as ManifestEntry['route'];
  assert.equal(await codeOf(() => apply(plan(s.settings, route, [{ op: 'set', pointer: '/x', value: 1 }], s.bounds), { dataDir: s.dataDir, bounds: s.bounds })), 'route');
  assert.equal(await codeOf(() => revert(entry, { dataDir: s.dataDir, bounds: s.bounds })), 'route');
  assert.deepEqual(mine(s), [entry], 'nothing changed');
  checkEntry(entry);
  const hashes = field(entry, 'files') as Record<string, string>;
  const bad: [string, Record<string, unknown>][] = [
    ['a missing owned hash', { files: { [OWNED[0]!]: hashes[OWNED[0]!], [OWNED[1]!]: hashes[OWNED[1]!] } }],
    ['an extra owned name', { files: { ...hashes, '../escape.json': hashes[OWNED[0]!] } }],
    ['a hash that is not hex64', { files: { ...hashes, [OWNED[2]!]: 'abc' } }],
    ['a traversing snapshot id', { snapshots: ['../../outside/sentinel'] }],
    ['a snapshot id not matching BACKUP_NAME', { snapshots: ['snapshot.json'] }],
    ['no registration', { registration: undefined }],
    ['a registration that is not a uuid', { registration: 'nope' }],
    ['an unknown phase', { phase: 'bogus' }],
    ['a backup', { backup: randomUUID() + '.bak' }],
    ['owned values', { owned: [{ pointer: '/x', value: 1 }] }],
    ['created containers', { created: ['/x'] }],
    ['a text edit', { text: { block: '', kept: [], prefix: '' } }],
    ['a traversing profile key', { profileKey: '../p1' }],
  ];
  for (const [name, change] of bad) assert.equal(await codeOf(() => checkEntry({ ...entry, ...change } as ManifestEntry)), 'manifest', name);
  for (const phase of ['prepare', 'marketplace', 'install', 'cleanup']) checkEntry({ ...entry, phase } as ManifestEntry);
});

test('H3: a tampered entry (traversing snapshot id or profile key) is refused at removal; nothing outside the data dir touched, no CLI call', async () => {
  for (const change of [{ snapshots: ['../../outside/sentinel'] }, { profileKey: '../../outside' }]) {
    const s = sandbox();
    const entry = await install(s);
    recordEntry(s.dataDir, { ...entry, ...change } as ManifestEntry);
    const before = tree(s.outside);
    assert.ok(refusal(await codeOf(uninstall(s))), JSON.stringify(change));
    assert.equal(s.log().length, 2);
    assert.deepEqual(tree(s.outside), before);
    assert.deepEqual(files(s.dir), [...OWNED].sort());
  }
});

// --- Codex code review of J-E1 (findings 1-6) -------------------------------------------------------------------------------------

test('review 1: a marketplace whose source is not exactly ours is foreign even when installLocation names our dir: conflict, no CLI call', async () => {
  const cases: [string, (s: S) => unknown][] = [
    ['source.path elsewhere', (s) => ({ source: { source: 'directory', path: join(s.base, 'other-marketplace') }, installLocation: s.dir })],
    ['source.source not a directory', (s) => ({ source: { source: 'github', path: s.dir }, installLocation: s.dir })],
    ['installLocation elsewhere', (s) => ({ source: { source: 'directory', path: s.dir }, installLocation: join(s.base, 'other-marketplace') })],
  ];
  for (const [name, record] of cases) {
    const s = sandbox();
    await install(s);
    writeFileSync(s.known, JSON.stringify({ 'xaibo-mcp': record(s) }));
    const r = await uninstall(s);
    assert.equal(r.result, 'unchanged', name);
    assert.deepEqual(r.conflicts, [{ pointer: 'marketplace:xaibo-mcp' }], name);
    assert.equal(s.log().length, 2, name + ': no CLI call');
    assert.equal(mine(s).length, 1, name);
  }
});

test('review 2: registry ownership is rechecked before plugin install and before the effect check; a redirect or a foreign name stops it, no compensation', async () => {
  const redirect = (s: S) => { const k = json(s.known) as Record<string, Record<string, unknown>>; k['xaibo-mcp'] = { ...k['xaibo-mcp'], source: { source: 'directory', path: join(s.base, 'other-marketplace') } }; writeFileSync(s.known, JSON.stringify(k)); };
  const evilEnabled = (s: S) => { const d = json(s.settings); d['enabledPlugins'] = { 'xaibo-mcp@evil': true }; writeFileSync(s.settings, JSON.stringify(d)); };
  const evilInstalled = (s: S) => { const i = json(s.installed) as { plugins: Record<string, unknown> }; i.plugins['xaibo-mcp@evil'] = [{ scope: 'user' }]; writeFileSync(s.installed, JSON.stringify(i)); };
  const cases: [string, Step, (s: S) => void, string[]][] = [
    ['redirected after marketplace add', 'marketplace-add', redirect, ['plugin marketplace add']],
    ['xaibo-mcp@evil enabled after marketplace add', 'marketplace-add', evilEnabled, ['plugin marketplace add']],
    ['xaibo-mcp@evil installed after plugin install', 'install', evilInstalled, ['plugin marketplace add', 'plugin install xaibo-mcp@xaibo-mcp']],
  ];
  for (const [name, at, write, calls] of cases) {
    const s = sandbox();
    const code = await codeOf(install(s, { afterStep: (st: Step) => { if (st === at) write(s); } }));
    assert.ok(refusal(code), name + ': ' + code);
    assert.deepEqual(s.calls(), calls, name + ': nothing more runs, not even the compensation');
    assert.equal(mine(s)[0]?.state, 'pending', name + ': entry kept');
  }
});

test('review 3: a prepare entry never runs a CLI step; registry traces beside it are a conflict kept for review', async () => {
  const s = sandbox();
  assert.match(await codeOf(install(s, crashAt('written'))), /simulated crash/);
  mkdirSync(join(s.configDir, 'plugins'), { recursive: true });
  writeFileSync(s.known, JSON.stringify({ 'xaibo-mcp': { source: { source: 'directory', path: s.dir }, installLocation: s.dir } }));
  writeFileSync(s.settings, JSON.stringify({ enabledPlugins: { [REF]: true } }));
  const r = await uninstall(s);
  assert.equal(r.result, 'unchanged');
  assert.ok(r.conflicts.length > 0);
  assert.deepEqual(s.log(), [], 'no CLI call for a prepare entry');
  assert.equal(field(mine(s)[0], 'phase'), 'prepare');
  assert.deepEqual(files(s.dir), [...OWNED].sort(), 'nothing deleted');
});

test('review 4: the final report survives a crash before the record disposal; missing evidence is explicit, never empty', async () => {
  const a = sandbox();
  await install(a);
  const r0 = await uninstall(a) as Removal & { evidence?: string };
  assert.equal(r0.evidence, 'complete');
  const b = sandbox();
  await install(b);
  assert.match(await codeOf(uninstall(b, crashAt('dispose'))), /simulated crash/);
  const r1 = await uninstall(b) as Removal & { evidence?: string };
  assert.equal(r1.result, 'removed');
  assert.equal(r1.evidence, 'complete', 'the report persisted in the cleanup entry');
  assert.deepEqual([r1.residue, r1.changes], [r0.residue, r0.changes]);
  const c = sandbox();
  const e = await install(c);
  unlinkSync(join(c.backups, (field(e, 'snapshots') as string[])[0]!));
  const r2 = await uninstall(c) as Removal & { evidence?: string };
  assert.equal(r2.result, 'removed');
  assert.equal(r2.evidence, 'missing');
});

test('review 5: a successful install retains the unrelated changes it saw (pointers only)', async () => {
  const s = sandbox({ settings: { theme: 'dark', fixtureNote: SETTINGS_SENTINEL } });
  s.setMode('mcp-unrelated');
  const entry = await install(s);
  assert.ok((field(entry, 'changes') as string[] | undefined)?.includes('settings.json#/theme'), JSON.stringify(field(entry, 'changes')));
  assert.deepEqual(field(mine(s)[0], 'changes'), field(entry, 'changes'));
  assert.deepEqual(holding(s.dataDir, 'cli-changed'), [], 'never the value');
  const t = sandbox();
  assert.deepEqual(field(await install(t), 'changes'), [], 'nothing unrelated changed');
});

test('review 6: a settings file the CLI creates is compared key by key; only the exact route-owned pointers are excluded', async () => {
  const s = sandbox({ settings: null });
  s.setMode('mcp-unrelated');
  await install(s);
  s.setMode('');
  const r = await uninstall(s);
  assert.equal(r.result, 'removed');
  assert.ok(r.changes.includes('settings.json#/theme'), JSON.stringify(r));
  const t = sandbox({ settings: { 'xaibo-mcp-note': 'a' } });
  await install(t, { afterStep: (st: Step) => { if (st === 'install') { const d = json(t.settings); d['xaibo-mcp-note'] = 'b'; writeFileSync(t.settings, JSON.stringify(d)); } } });
  const u = await uninstall(t);
  assert.equal(u.result, 'removed');
  assert.ok(u.changes.includes('settings.json#/xaibo-mcp-note'), JSON.stringify(u));
  assert.ok(!JSON.stringify(u).includes('"b"'));
});

// --- Codex fix-check of J-E1 (two Medium findings): generated evidence always fits the entry schema; overflow is never "complete" ----

const LONG = 'k'.repeat(600);
const longOk = (list: unknown) => Array.isArray(list) && list.some((x) => typeof x === 'string' && x.startsWith('settings.json#/kkkk') && x.length <= 512);

test('fix-check 1: a changed key longer than the label limit keeps the entry valid at install and at removal (a crash at dispose included)', async () => {
  const s = sandbox({ settings: { [LONG]: 'a' } });
  const bump = (st: Step) => { if (st === 'install') { const d = json(s.settings); d[LONG] = 'b'; writeFileSync(s.settings, JSON.stringify(d)); } };
  const entry = await install(s, { afterStep: bump });
  assert.ok(longOk(field(entry, 'changes')), JSON.stringify(field(entry, 'changes')).slice(0, 200));
  checkEntry(mine(s)[0]!);
  const r = await uninstall(s);
  assert.equal(r.result, 'removed');
  assert.ok(longOk(r.changes));
  const t = sandbox({ settings: { [LONG]: 'a' } }); // changed only after install: the cleanup report carries it
  await install(t);
  const d = json(t.settings); d[LONG] = 'b'; writeFileSync(t.settings, JSON.stringify(d));
  assert.match(await codeOf(uninstall(t, crashAt('dispose'))), /simulated crash/);
  checkEntry(mine(t)[0]!);
  const u = await uninstall(t);
  assert.equal(u.result, 'removed');
  assert.ok(longOk(u.changes));
  assert.deepEqual(mine(t), []);
});

test('fix-check 2: more changes than the report holds are counted as omitted, never claimed complete (install entry and cleanup report)', async () => {
  const many = Object.fromEntries(Array.from({ length: 257 }, (_, i) => ['k' + i, 0]));
  const bumpAll = (s: S) => { const d = json(s.settings); for (const k of Object.keys(many)) d[k] = 1; writeFileSync(s.settings, JSON.stringify(d)); };
  const s = sandbox({ settings: many });
  const entry = await install(s, { afterStep: (st: Step) => { if (st === 'install') bumpAll(s); } });
  const kept = field(entry, 'changes') as string[], omitted = field(entry, 'changesOmitted') as number;
  assert.ok(kept.length <= 256);
  assert.equal(kept.length + omitted, 257, 'every change kept or counted');
  checkEntry(mine(s)[0]!);
  const t = sandbox({ settings: many });
  await install(t);
  bumpAll(t);
  assert.match(await codeOf(uninstall(t, crashAt('dispose'))), /simulated crash/);
  checkEntry(mine(t)[0]!);
  const r = await uninstall(t) as Removal & { evidence?: string; omitted?: number };
  assert.equal(r.result, 'removed');
  assert.equal(r.evidence, 'truncated');
  assert.equal(r.changes.length + r.residue.length + (r.omitted ?? 0) >= 257, true);
  assert.ok((r.omitted ?? 0) > 0);
  const u = sandbox({ settings: many });
  await install(u);
  bumpAll(u);
  const v = await uninstall(u) as Removal & { evidence?: string; omitted?: number };
  assert.deepEqual([v.evidence, (v.omitted ?? 0) > 0], ['truncated', true], 'without a crash too');
});

// --- Gate C round 1 (R-b1-1, b13) -------------------------------------------------------------------------------------------------

/** The owner removed the plugin through Claude itself: no trace naming it is left in settings.json or either registry. */
const forgetInClaude = (s: S) => {
  const drop = (o: unknown) => { if (o && typeof o === 'object') for (const k of Object.keys(o)) if (k.includes('xaibo-mcp')) delete (o as Record<string, unknown>)[k]; };
  const set = json(s.settings); drop(set['enabledPlugins']); drop(set['extraKnownMarketplaces']); writeFileSync(s.settings, JSON.stringify(set));
  const known = json(s.known); drop(known); writeFileSync(s.known, JSON.stringify(known));
  const inst = json(s.installed); drop(inst['plugins'] ?? inst); writeFileSync(s.installed, JSON.stringify(inst));
};

test('R-b1-1: with no Claude trace left, a missing plugin dir or a changed owned file never blocks removal: removed, no CLI call, changed files kept', async () => {
  const cases: [string, (s: S) => void, string[]][] = [
    ['plugin dir missing', (s) => rmSync(s.dir, { recursive: true }), []],
    ...OWNED.map((rel) => ['changed ' + rel, (s: S) => mutate(join(s.dir, rel)), [rel]] as [string, (s: S) => void, string[]]),
  ];
  for (const [name, change, kept] of cases) {
    const s = sandbox();
    await install(s);
    forgetInClaude(s);
    change(s);
    const n = s.log().length;
    const r = await uninstall(s);
    assert.equal(r.result, 'removed', name + ' ' + JSON.stringify(r));
    assert.equal(s.log().length, n, name + ': no CLI call (nothing left for Claude to remove)');
    assert.deepEqual(r.kept, kept, name + ': a changed owned file is kept and reported, never deleted');
    assert.deepEqual(mine(s), [], name + ': the record is disposed of');
  }
});

test('b13: an existing .claude.json key whose value changes beside the key the install adds is reported by pointer (install entry and removal)', async () => {
  const s = sandbox();
  const bump = (st: Step) => { if (st === 'install') { const d = json(s.claudeJson); d['numStartups'] = 2; writeFileSync(s.claudeJson, JSON.stringify(d)); } };
  const entry = await install(s, { afterStep: bump });
  const seen = field(entry, 'changes') as string[];
  assert.ok(seen.includes('.claude.json#/numStartups'), JSON.stringify(seen));
  assert.ok(!seen.some((c) => c.includes('fakeCliPluginState')), 'the one key the install added is residue, not a change');
  const t = sandbox();
  await install(t);
  const d = json(t.claudeJson); d['numStartups'] = 3; writeFileSync(t.claudeJson, JSON.stringify(d));
  const r = await uninstall(t);
  assert.equal(r.result, 'removed');
  assert.ok(r.changes.includes('.claude.json#/numStartups'), JSON.stringify(r.changes));
  assert.ok(!r.changes.some((c) => c.includes('fakeCliPluginState')), JSON.stringify(r.changes));
  assert.deepEqual(holding(t.dataDir, ACCOUNT_SENTINEL), [], 'names and hashes only, never .claude.json bytes');
});
