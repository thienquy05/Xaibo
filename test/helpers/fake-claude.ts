// XAIBO-PROD-560 (P6-T03 part 2b; moved from the P3-T05 plugin test): a fake `claude` for the plugin route. It records each
// argv (fake-claude.log), its whole environment and cwd (fake-claude.env), and plays the S4 effects on the temp profile:
// marketplace add/remove edit plugins/known_marketplaces.json, install/uninstall edit plugins/installed_plugins.json and
// settings.json enabledPlugins. Modes (fake-claude.mode beside the config dir): fail-install, fail-dirty, no-enable,
// bump-retention (install also sets cleanupPeriodDays 50), slow (install waits 400 ms), touch-self (marketplace add edits
// this executable), snapshot (copies the manifest named in fake-claude.data at marketplace add), residue, empty-left,
// keep-registries; part 2c: uninstall deletes only our enabledPlugins key and rewrites settings compactly (a formatting
// change: byte identity must come from Xaibo's restore), install-0600 (install leaves settings at 0600), realpath-source (the
// marketplace registry stores the realpath of the plugin dir), drop-foreign / add-benign (uninstall also deletes `theme` /
// adds `cliAdded`). Synthetic temp profiles only.
// V1C-J-E1 (record M r2.1 section 1, discovery D-W/D-K/D-B/D-U): the `xaibo-mcp` marketplace (named by the added dir's
// marketplace.json) plays Claude 2.1.340's MCP plugin verbs: marketplace add writes known_marketplaces and a settings source key;
// install copies the plugin into plugins/cache, writes the v2 installed_plugins registry, enables the plugin, adds one top-level
// .claude.json key and a backups/ file; uninstall and marketplace remove leave residue (empty structures, cache, .claude.json key,
// backups). MCP modes: mcp-fail-install, mcp-no-enable, mcp-cache-wrong (the cached .mcp.json names another registration),
// mcp-residue (uninstall changes nothing), mcp-unrelated (install also changes the unrelated settings key `theme`), mcp-touch-self.
// When fake-claude.trees exists beside the config dir, every call appends the config dir's tree before and after it.
import { writeFileSync } from 'node:fs';

// Gate 6 step 0: under test:electron process.execPath is Electron, which the CLI's explicit environment (no
// ELECTRON_RUN_AS_NODE) starts as an app that never exits; the fake runs on the Node that npm ran instead.
const NODE = process.versions['electron'] ? (process.env['npm_node_execpath'] || process.env['NODE'] || process.execPath) : process.execPath;
export const FAKE_CLAUDE = `#!${NODE}
const fs = require('fs'), path = require('path');
// without CLAUDE_CONFIG_DIR the config dir is HOME/.claude and .claude.json sits in HOME (2.1.340, the J-Q claude no-relocation runs)
const a = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude'), side = path.dirname(dir);
fs.appendFileSync(path.join(side, 'fake-claude.log'), JSON.stringify({ argv: a, dir }) + '\\n');
fs.appendFileSync(path.join(side, 'fake-claude.env'), JSON.stringify({ keys: Object.keys(process.env).sort(), env: process.env, cwd: process.cwd() }) + '\\n');
const mode = fs.existsSync(path.join(side, 'fake-claude.mode')) ? fs.readFileSync(path.join(side, 'fake-claude.mode'), 'utf8').trim() : '';
const s = path.join(dir, 'settings.json'), plugins = path.join(dir, 'plugins');
const traces = path.join(side, 'fake-claude.trees');
const tree = () => { const out = {}; const walk = (d, rel) => { let names; try { names = fs.readdirSync(d).sort(); } catch { return; } for (const n of names) { const p = path.join(d, n), r = rel ? rel + '/' + n : n; const st = fs.lstatSync(p); if (st.isSymbolicLink()) out[r] = 'link:' + fs.readlinkSync(p); else if (st.isDirectory()) { out[r] = 'dir'; walk(p, r); } else { let h = 'unreadable'; try { h = require('crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex'); } catch {} out[r] = h + ':' + (st.mode & 0o777); } } }; walk(dir, ''); return out; };
if (fs.existsSync(traces)) { const before = tree(); process.on('exit', () => fs.appendFileSync(traces, JSON.stringify({ argv: a, before, after: tree() }) + '\\n')); }
// the hooks verbs write into a v2 registry's plugins object when one exists (the MCP verbs create that layout)
const reg = (f, k, v) => { if (mode === 'keep-registries') return; fs.mkdirSync(plugins, { recursive: true }); const p = path.join(plugins, f); const o = fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}; const t = f === 'installed_plugins.json' && o.plugins && typeof o.plugins === 'object' ? o.plugins : o; if (v === undefined) delete t[k]; else t[k] = v; fs.writeFileSync(p, JSON.stringify(o)); };
const cmd = a.join(' ');
const mpName = (d) => { try { return JSON.parse(fs.readFileSync(path.join(d, '.claude-plugin', 'marketplace.json'), 'utf8')).name; } catch { return null; } };
if (a[0] === 'plugin' && a[1] === 'marketplace' && a[2] === 'add' && mpName(a[3]) !== 'xaibo-mcp') {
  if (mode === 'snapshot') { const m = path.join(fs.readFileSync(path.join(side, 'fake-claude.data'), 'utf8'), 'integrations', 'manifest.json'); if (fs.existsSync(m)) fs.copyFileSync(m, path.join(side, 'fake-claude.manifest')); }
  reg('known_marketplaces.json', 'xaibo', { source: { source: 'directory', path: mode === 'realpath-source' ? fs.realpathSync(a[3]) : a[3] } });
  if (mode === 'touch-self') fs.appendFileSync(process.argv[1], '// touched\\n');
}
if (cmd === 'plugin marketplace remove xaibo') reg('known_marketplaces.json', 'xaibo', undefined);
if (cmd === 'plugin install xaibo-hooks@xaibo -s user') {
  if (mode === 'fail-install') process.exit(1);
  if (mode === 'slow') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
  reg('installed_plugins.json', 'xaibo-hooks@xaibo', [{ scope: 'user' }]);
  const o = fs.existsSync(s) ? JSON.parse(fs.readFileSync(s, 'utf8')) : {};
  if (mode !== 'no-enable') o.enabledPlugins = { ...(o.enabledPlugins || {}), 'xaibo-hooks@xaibo': true };
  if (mode === 'bump-retention') o.cleanupPeriodDays = 50;
  fs.writeFileSync(s, JSON.stringify(o, null, 2));
  if (mode === 'install-0600') fs.chmodSync(s, 0o600);
  if (mode === 'fail-dirty') process.exit(1); // failed after changing the profile
}
if (cmd === 'plugin uninstall xaibo-hooks@xaibo -s user') {
  if (mode === 'residue') process.exit(0);
  reg('installed_plugins.json', 'xaibo-hooks@xaibo', undefined);
  if (fs.existsSync(s)) {
    const o = JSON.parse(fs.readFileSync(s, 'utf8'));
    if (o.enabledPlugins) delete o.enabledPlugins['xaibo-hooks@xaibo'];
    if (mode === 'drop-foreign') delete o.theme;
    if (mode === 'add-benign') o.cliAdded = true;
    fs.writeFileSync(s, JSON.stringify(o)); // compact: the CLI's own formatting
  }
}
const MP = 'xaibo-mcp', REF = 'xaibo-mcp@xaibo-mcp';
const km = path.join(plugins, 'known_marketplaces.json'), ip = path.join(plugins, 'installed_plugins.json'), cj = process.env.CLAUDE_CONFIG_DIR ? path.join(dir, '.claude.json') : path.join(process.env.HOME, '.claude.json');
const readJ = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : d);
const writeJ = (p, o) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2)); };
const pluginsOf = (r) => (r.plugins && typeof r.plugins === 'object' ? r.plugins : r);
if (a[0] === 'plugin' && a[1] === 'marketplace' && a[2] === 'add' && mpName(a[3]) === MP) {
  const src = { source: 'directory', path: a[3] };
  const k = readJ(km, {}); k[MP] = { source: src, installLocation: a[3], lastUpdated: '2026-01-01T00:00:00.000Z' }; writeJ(km, k);
  fs.mkdirSync(path.join(plugins, 'marketplaces'), { recursive: true });
  const o = readJ(s, {}); o.extraKnownMarketplaces = Object.assign({}, o.extraKnownMarketplaces, { [MP]: { source: src } }); writeJ(s, o);
  if (mode === 'mcp-touch-self') fs.appendFileSync(process.argv[1], '// touched\\n');
}
if (cmd === 'plugin install ' + REF + ' -s user') {
  if (mode === 'mcp-fail-install') process.exit(1);
  const from = readJ(km, {})[MP].source.path;
  const cache = path.join(plugins, 'cache', MP, 'xaibo-mcp', '1.0.0');
  fs.cpSync(path.join(from, 'xaibo-mcp'), cache, { recursive: true });
  if (mode === 'mcp-cache-wrong') { const m = path.join(cache, '.mcp.json'); const j = JSON.parse(fs.readFileSync(m, 'utf8')); j.mcpServers.xaibo.args = ['--registration', '00000000-0000-4000-8000-000000000000']; fs.writeFileSync(m, JSON.stringify(j)); }
  const r = readJ(ip, { version: 2, plugins: {} });
  pluginsOf(r)[REF] = [{ scope: 'user', installPath: cache, version: '1.0.0', installedAt: '2026-01-01T00:00:00.000Z', lastUpdated: '2026-01-01T00:00:00.000Z' }];
  writeJ(ip, r);
  const o = readJ(s, {});
  if (mode !== 'mcp-no-enable') o.enabledPlugins = Object.assign({}, o.enabledPlugins, { [REF]: true });
  if (mode === 'mcp-unrelated') o.theme = 'cli-changed';
  writeJ(s, o);
  fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'backups', '.claude.json.backup.1767225600000'), fs.existsSync(cj) ? fs.readFileSync(cj) : '{}');
  const c = readJ(cj, {}); c.fakeCliPluginState = { installs: 1 }; writeJ(cj, c);
}
if (cmd === 'plugin uninstall ' + REF + ' -s user') {
  if (mode === 'mcp-residue') process.exit(0);
  const r = readJ(ip, null); if (r) { delete pluginsOf(r)[REF]; writeJ(ip, r); }
  if (fs.existsSync(s)) { const o = readJ(s, {}); if (o.enabledPlugins) delete o.enabledPlugins[REF]; writeJ(s, o); }
}
if (cmd === 'plugin marketplace remove ' + MP) {
  const k = readJ(km, null); if (k) { delete k[MP]; writeJ(km, k); }
  if (fs.existsSync(s)) { const o = readJ(s, {}); if (o.extraKnownMarketplaces) delete o.extraKnownMarketplaces[MP]; writeJ(s, o); }
}
`;

/** Writes the fake as an executable file. */
export const writeFakeClaude = (file: string) => writeFileSync(file, FAKE_CLAUDE, { mode: 0o755 });

/** The Connect context's route inputs for synthetic worlds: `fallback` (the default) qualifies only the settings fallback from
 *  2.1.319 (so the part 1 cases keep their route), `plugin` uses the bundled catalog (D-P6-07); `exe` is the detected
 *  executable (its stat identity is recorded as detection does); version null = no version read. */
export async function claudeContext(o: { route?: 'plugin' | 'fallback'; version?: string | null; exe?: string; manual?: boolean } = {}) {
  const { realpathSync, statSync } = await import('node:fs');
  const { loadCatalog } = await import('../../src/service/catalog/validate.ts');
  const cat = loadCatalog();
  const catalog = o.route === 'plugin' ? cat : {
    ...cat, agents: cat.agents.map((a) => (a.id === 'claude' ? { ...a, connectRoutes: [{ route: 'claude-settings-fallback' as const, versions: { min: '2.1.319' }, evidence: 'fixture' }] } : a)),
  };
  const exe = o.exe ?? process.execPath;
  const st = statSync(exe);
  const det = { agent: 'claude', state: 'detected' as const, path: realpathSync(exe), manual: o.manual ?? false, version: o.version === undefined ? (o.route === 'plugin' ? '2.1.319' : '2.1.320') : o.version,
    id: { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs } };
  return { catalog, detection: (agent: string) => (agent === 'claude' ? det : undefined), cliPath: '/usr/bin:/bin' as string | null };
}
