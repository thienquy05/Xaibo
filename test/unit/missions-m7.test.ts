// XAIBO-PROD-671 (V1M-T17c3, owner split D-M-36; plan GM-M7/M16): Xaibo's reporting channels add 0 bytes, 0 decisions and 0 context
// tokens to mission agents, and no synchronous hook wait. The production launcher config (setupPlan) gives the author and reviewer only
// local setting sources and inline settings whose one hook is /usr/bin/true (the settings-loaded proof: no output, no decision), no
// statusLine, plugin or MCP server; no env line or launcher-fixed variable is one the forwarder reads; the owner's profile and data dir
// (where Xaibo's hooks, statusLine tee and socket live) are owner paths the launcher keeps from mission users; and the stream monitor
// stops the task on any other hook event or a plugin. Claude-side behaviour stays a T17e live case. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLAUDE_BIN, setupPlan } from '../../src/main/missions/provision.ts';
import { AUTHOR_TOOLS, CLAUDE_VERSION, REVIEWER_TOOLS, REVIEW_SETTINGS_TEMPLATE, SETTINGS_TEMPLATE, createMonitor, renderSettings } from '../../src/main/missions/claude.ts';
import { CLAUDE_HOOK_EVENTS } from '../../src/service/adapters/claude/hooks.ts';
import { tempDir } from '../helpers/tmp.ts';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const SYSTEM_TOOLS = ['/usr/bin/sandbox-exec', '/bin/ls', '/usr/bin/mktemp'];
const CLAUDE_BYTES = Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.from('claude-bytes')]);
const PROOF_HOOK = { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: '/usr/bin/true' }] }] };
const HELPERS = /xaibo-(hook|forwarder|statusline|report)|integrations\/bin/;

function draft() {
  const dir = realpathSync(tempDir('xm7-'));
  const home = join(dir, 'home'), data = join(dir, 'data'), resources = join(dir, 'res');
  for (const d of [home, data, join(resources, 'bin')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(resources, 'bin', 'mission-exec'), 'launcher-bytes');
  const claude = join(dir, 'claude-bin');
  writeFileSync(claude, CLAUDE_BYTES);
  const read = (p: string) => { try { return readFileSync(p); } catch { return null; } };
  const inspect = (p: string) => { const b = p === CLAUDE_BIN ? null : read(p); return b ? { sha: sha(b), macho: b.readUInt32BE(0) === 0xcffaedfe || SYSTEM_TOOLS.includes(p), rootOwned: SYSTEM_TOOLS.includes(p) } : null; };
  const p = setupPlan({ home, dataDir: data, resources, owner: 'fixture', claude: { executable: claude, version: CLAUDE_VERSION }, read, inspect, realpath: realpathSync, platform: 'darwin' });
  assert.ok(p.ok, JSON.stringify(p));
  return { home, data, lines: p.configDraft.trimEnd().split('\n').map((l) => l.split('\t')) };
}
const macSkip = process.platform !== 'darwin' && 'macOS-only: the launcher needs CommonCrypto and the setup plan pins /usr/bin/sandbox-exec (missions are macOS-only until v1-D)';
const after = (argv: string[], flag: string) => { const at = argv.indexOf(flag); assert.ok(at >= 0 && argv.indexOf(flag, at + 1) < 0, flag + ' exactly once'); return argv[at + 1]!; };

test('GM-M7/M16: the drafted author and reviewer contracts load only local settings and the inline proof hook; no statusLine, plugin, MCP server or Xaibo helper', { skip: macSkip }, () => {
  const d = draft();
  const contracts = d.lines.filter((l) => l[0] === 'contract');
  assert.deepEqual(contracts.map((l) => l[1]).sort(), ['claude-author', 'claude-reviewer']);
  for (const l of contracts) {
    const argv = l.slice(4);
    assert.equal(after(argv, '--setting-sources'), 'local', 'no user or project settings: the owner-side hook, statusLine and plugin installs live there');
    assert.equal(after(argv, '--mcp-config'), '{"mcpServers":{}}');
    assert.ok(argv.includes('--strict-mcp-config'));
    const template = after(argv, '--settings');
    assert.equal(template, l[1] === 'claude-author' ? SETTINGS_TEMPLATE : REVIEW_SETTINGS_TEMPLATE);
    const settings = JSON.parse(l[1] === 'claude-author' ? renderSettings(['src/a.ts'])! : template) as Record<string, unknown>;
    assert.deepEqual(Object.keys(settings).sort(), ['hooks', 'permissions'], 'no statusLine, enabledPlugins, marketplaces, env or apiKeyHelper');
    assert.deepEqual(settings['hooks'], PROOF_HOOK);
  }
  for (const l of d.lines) assert.ok(!HELPERS.test(l.join('\t')), 'no Xaibo reporting helper in the launcher config: ' + l[0]);
  const envNames = d.lines.filter((l) => l[0] === 'env').map((l) => l[2]!.split('=')[0]!);
  assert.ok(envNames.length > 0 && envNames.every((n) => !n.startsWith('XAIBO_')), 'no Xaibo variable in the agents\' env lines');
  // the owner's agent profiles and data dir (hooks, tee, socket, spool) are owner paths the launcher keeps from mission users
  const owner = d.lines.filter((l) => l[0] === 'owner-path').map((l) => l[2]);
  for (const p of [join(d.home, '.claude'), join(d.home, '.codex'), d.data]) assert.ok(owner.includes(p), p);
});

test('GM-M7: the one hook a mission agent runs prints 0 bytes and makes no decision', () => {
  const r = spawnSync('/usr/bin/true', [], { input: JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'synthetic' }), encoding: 'utf8' });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
});

test('GM-M7: the launcher-fixed environment shares no variable with what the forwarder, hook shim or tee read', () => {
  const c = readFileSync('src/native/mission-exec.c', 'utf8');
  const fixed = /static const char \*fixed\[\] = \{([^}]*)\}/.exec(c)?.[1]?.match(/"([A-Z_]+)=/g)?.map((s) => s.slice(1, -1));
  assert.deepEqual(fixed, ['HOME', 'PATH', 'TMPDIR', 'XAIBO_LEASE']);
  assert.match(c, /envp\[ne\+\+\] = home; envp\[ne\+\+\] = "PATH=\/usr\/bin:\/bin"; envp\[ne\+\+\] = tmpdir; envp\[ne\+\+\] = lv;\n\s*for \(int i = 0; i < k->nenv; i\+\+\) envp\[ne\+\+\] = k->env\[i\];/, 'the agent env is exactly the fixed names plus the contract env lines');
  const read = new Set(['src/forwarder/forwarder.ts', 'src/forwarder/statusline-tee.ts', 'src/forwarder/xaibo-hook', 'src/forwarder/xaibo-report']
    .flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/XAIBO_[A-Z_]+/g)].map((m) => m[0])));
  assert.ok(read.has('XAIBO_DATA_DIR'), 'positive control: the scan finds the forwarder\'s variable');
  assert.deepEqual(fixed.filter((n) => read.has(n)), []);
});

// Review 8 / XAIBO-PROD-672 (D-M-38 item 4): the monitor accepts exactly one SessionStart proof hook (its started and response events,
// matcher startup); a second one (a Xaibo or any other SessionStart hook) stops the task, besides --setting-sources local (first test).
test('GM-M7/M16: any hook event other than the one SessionStart proof hook, or a plugin, in a mission agent stops the task (author and reviewer monitors)', () => {
  const S = '00000000-0000-4000-8000-0000000000a7', WT = '/opt/mission/wt';
  const roles = [{ tools: AUTHOR_TOOLS, writePaths: ['src/a.ts'] }, { tools: REVIEWER_TOOLS, writePaths: [] }];
  const init = (tools: string[], o: Record<string, unknown> = {}) => JSON.stringify({ type: 'system', subtype: 'init', session_id: S, cwd: WT, tools, mcp_servers: [],
    permissionMode: 'dontAsk', claude_code_version: CLAUDE_VERSION, plugins: [], agents: [], skills: [], output_style: 'default', ...o });
  const hook = (name: string) => JSON.stringify({ type: 'system', subtype: 'hook_response', hook_event_name: name });
  const others = CLAUDE_HOOK_EVENTS.filter((e) => e !== 'SessionStart');
  assert.ok(others.length >= 17);
  for (const r of roles) {
    const m = () => createMonitor({ session: S, cwd: WT, writePaths: r.writePaths, tools: r.tools });
    for (const e of others) {
      const a = m();
      assert.equal(a.line(init(r.tools)), null);
      assert.equal(a.line(hook('SessionStart')), null);
      assert.deepEqual(a.line(hook(e)), { stop: 'foreign-hook' }, e);
    }
    const twice = m();
    assert.equal(twice.line(init(r.tools)), null);
    assert.equal(twice.line(hook('SessionStart')), null);
    assert.deepEqual(twice.line(hook('SessionStart')), { stop: 'foreign-hook' }, 'a second SessionStart hook response');
    assert.deepEqual(m().line(init(r.tools, { plugins: [{ name: 'xaibo-hooks' }] })), { stop: 'contract-mismatch' });
  }
});
