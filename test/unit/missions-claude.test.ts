// XAIBO-PROD-638 (V1M-T07; design .handoff/v1m-t07-design.md and its security review): the pinned Claude Code 2.1.332 author
// contract. Launcher-built argv and inline settings (claimed paths rendered by the launcher from an allowlist), dual-form deny rules,
// a settings-loaded hook proof, pre-launch refusals (symlinks, memory imports, local settings, managed settings), a contract digest
// over everything bound at launch, and a stream monitor that stops the task on any deviation. The monitor only detects: the
// permission engine and the OS user prevent; the post-exit content diff (T09/T10) is authoritative. Claude-side behaviour is a T17
// live case, never verified here. Synthetic events only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tempDir } from '../helpers/tmp.ts'; // GM-6 h4: removed when the test process exits
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { AUTHOR_ENV, AUTHOR_TOOLS, CLAUDE_VERSION, DENY, SETTINGS_TEMPLATE, authorArgs, bindLaunch, claimable, contractDigest, contractLineDigest, createMonitor, managedState, readContract, renderSettings, startAuthor, worktreeProblems, type DigestFields } from '../../src/main/missions/claude.ts';
import { launcherConfig, MISSION_ROOT } from '../../src/main/missions/setup.ts';
import type { ModelList } from '../../src/service/usage/models.ts';
const TABLE: ModelList = { schemaVersion: 1, revision: 'fixture', currency: 'USD', prices_as_of: '2026-11-01', sources: [], models: [] };
import { hold } from '../../src/service/spawn.ts';

const WT = '/opt/mission/wt';
const S = '00000000-0000-4000-8000-0000000000aa';

test('the launcher-built argv is the S18 8a author contract, prompt on stdin, settings inline with the claimed-rules marker', () => {
  const a = authorArgs('0.50');
  assert.deepEqual(a.slice(0, 13), ['-p', '--output-format', 'stream-json', '--verbose', '--include-hook-events', '--session-id', '{session}', '--permission-mode', 'dontAsk',
    '--setting-sources', 'local', '--strict-mcp-config', '--mcp-config']);
  assert.equal(a[13], '{"mcpServers":{}}');
  assert.deepEqual(a.slice(14, 16), ['--tools', 'Read,Edit,Write,Glob,Grep']);
  assert.equal(a[16], '--settings');
  assert.ok(a[17]!.includes('{claimed-rules}'));
  assert.deepEqual(a.slice(18), ['--max-budget-usd', '0.50']);
  assert.ok(!a.includes('-p') || a.indexOf('-p') === 0, 'no prompt argument: it comes on stdin');
  assert.deepEqual(AUTHOR_TOOLS, ['Read', 'Edit', 'Write', 'Glob', 'Grep']);
  assert.deepEqual(AUTHOR_ENV, ['DISABLE_AUTOUPDATER=1', 'DISABLE_TELEMETRY=1', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1']);
  assert.equal(CLAUDE_VERSION, '2.1.332');
  assert.throws(() => authorArgs('lots'));
});

test('settings: Read(./**), exact 8a Edit/Write per claimed path, dual-form denies, one SessionStart hook, nothing else', () => {
  const s = JSON.parse(renderSettings(['src/a.ts', 'test/.config.ts'])!);
  assert.deepEqual(Object.keys(s).sort(), ['hooks', 'permissions']);
  assert.deepEqual(s.permissions.allow, ['Read(./**)', 'Edit(src/a.ts)', 'Write(src/a.ts)', 'Edit(test/.config.ts)', 'Write(test/.config.ts)']);
  assert.deepEqual(s.permissions.deny, DENY);
  for (const p of ['.env', '.git', '.aws/**', '**/id_ed25519*']) { assert.ok(DENY.includes('Read(./' + p + ')'), p); assert.ok(DENY.includes('Read(' + p + ')'), p); }
  assert.ok(DENY.some((r) => r.startsWith('Edit(') && r.includes('.claude')) && DENY.some((r) => r.startsWith('Write(') && r.includes('CLAUDE.md')));
  assert.ok(!DENY.some((r) => /^(Bash|WebFetch|WebSearch|Task|NotebookEdit|mcp__)/.test(r)), 'no rules for tools --tools already removes (review H2)');
  assert.deepEqual(s.hooks, { SessionStart: [{ matcher: 'startup', hooks: [{ type: 'command', command: '/usr/bin/true' }] }] }, 'XAIBO-PROD-672 review 1: the proof hook runs once, not again on compact');
  assert.deepEqual(JSON.parse(renderSettings([])!).permissions.allow, ['Read(./**)']);
  for (const bad of ['package.json', 'index.ts', 'a b.ts', '/abs.ts', '-x.ts', 'a/../b.ts', 'a/./b.ts', 'a//b.ts', 'a/', 'a(b).ts', 'a*.ts', 'a,b.ts', 'a"b.ts', '~/x', '.', '..', 'x\n']) {
    assert.equal(claimable(bad), false, bad);
    assert.equal(renderSettings(['src/a.ts', bad]), null, bad);
  }
  assert.equal(renderSettings(Array.from({ length: 513 }, (_, i) => 'd/f' + i + '.ts')), null, 'at most 512 paths');
  // code review F2: a rule without a slash matches at any depth (gitignore semantics), so a top-level file cannot be granted yet
});

test('pre-launch: symlinks, memory imports, local settings and a .claude link refuse the launch; a clean worktree passes', () => {
  const mk = () => realpathSync(tempDir('cwt-'));
  const clean = mk();
  mkdirSync(path.join(clean, 'src'));
  writeFileSync(path.join(clean, 'src', 'a.ts'), 'x\n');
  writeFileSync(path.join(clean, 'CLAUDE.md'), '# Notes\nMail user@example.invalid about it.\n');
  writeFileSync(path.join(clean, '.git'), 'gitdir: /somewhere\n');
  assert.equal(worktreeProblems(clean), null);
  const link = mk(); symlinkSync('/etc', path.join(link, 'docs'));
  assert.equal(worktreeProblems(link), 'worktree-symlink');
  const imp = mk(); mkdirSync(path.join(imp, 'sub')); writeFileSync(path.join(imp, 'sub', 'claude.md'), 'see\n  @~/.claude/.credentials.json\n');
  assert.equal(worktreeProblems(imp), 'memory-import');
  const imp2 = mk(); writeFileSync(path.join(imp2, 'CLAUDE.local.md'), '@.env\n');
  assert.equal(worktreeProblems(imp2), 'memory-import');
  const local = mk(); mkdirSync(path.join(local, '.claude')); writeFileSync(path.join(local, '.claude', 'settings.local.json'), '{}');
  assert.equal(worktreeProblems(local), 'local-settings');
  const dlink = mk(); symlinkSync(path.join(dlink, 'nowhere'), path.join(dlink, '.claude'));
  assert.equal(worktreeProblems(dlink), 'local-settings', 'a dangling .claude link counts (review M2)');
  const dfile = mk(); writeFileSync(path.join(dfile, '.claude'), 'x');
  assert.equal(worktreeProblems(dfile), 'local-settings');
  const rules = mk(); mkdirSync(path.join(rules, 'pkg', '.claude', 'rules'), { recursive: true }); writeFileSync(path.join(rules, 'pkg', '.claude', 'rules', 'style.md'), 'Style\n@../../secret.md\n');
  assert.equal(worktreeProblems(rules), 'memory-import', 'code review F4: any .md under .claude is memory');
  const nested = mk(); mkdirSync(path.join(nested, 'vendor', 'lib'), { recursive: true }); writeFileSync(path.join(nested, 'vendor', 'lib', '.git'), 'gitdir: /x\n');
  assert.equal(worktreeProblems(nested), 'nested-git', 'code review: a nested repository below the top');
  const parent = mk(); writeFileSync(path.join(parent, 'CLAUDE.md'), 'notes\n'); mkdirSync(path.join(parent, 'wt'));
  assert.equal(worktreeProblems(path.join(parent, 'wt')), 'memory-ancestor', 'code review F4: memory above the worktree');
  const upper = mk(); mkdirSync(path.join(upper, '.Claude', 'rules'), { recursive: true }); writeFileSync(path.join(upper, '.Claude', 'rules', 'x.md'), '@/etc/hosts\n');
  assert.equal(worktreeProblems(upper), 'local-settings', 're-review R4: .Claude is .claude on this disk (a folder that is not exactly .claude is refused)');
  const ngit = mk(); mkdirSync(path.join(ngit, 'vendor', '.GIT'), { recursive: true });
  assert.equal(worktreeProblems(ngit), 'nested-git', 're-review R4');
  const anc = mk(); mkdirSync(path.join(anc, '.claude', 'rules'), { recursive: true }); mkdirSync(path.join(anc, 'wt'));
  assert.equal(worktreeProblems(path.join(anc, 'wt')), 'memory-ancestor', 're-review R5: rules above the worktree');
});

test('managed settings state: none, or a digest of every present file (review M1)', () => {
  const d = realpathSync(tempDir('cms-'));
  const cc = path.join(d, 'ClaudeCode');
  const files = [cc, path.join(d, 'com.anthropic.claudecode.plist')];
  assert.equal(managedState(files), 'none');
  mkdirSync(path.join(cc, 'managed-settings.d', 'deep'), { recursive: true });
  writeFileSync(path.join(cc, 'managed-settings.json'), '{"hooks":{}}');
  const one = managedState(files);
  assert.match(one, /^[0-9a-f]{64}$/);
  writeFileSync(path.join(cc, 'managed-settings.d', 'deep', 'x.json'), '{}');
  const two = managedState(files);
  assert.notEqual(two, one, 'code review F10: the whole folder, recursively');
  writeFileSync(path.join(cc, 'CLAUDE.md'), 'managed memory');
  assert.notEqual(managedState(files), two);
});

test('the contract digest binds every field and ignores key order (review M3)', () => {
  const f: DigestFields = { agent: 'claude-code', version: '2.1.332', exeRealpath: '/usr/local/xaibo/claude', exeSha: 'a'.repeat(64), launcherSha: 'b'.repeat(64),
    configSha: 'c'.repeat(64), contractLine: 'contract\tclaude-author\t...', envLines: AUTHOR_ENV, settingsRendered: renderSettings(['src/a.ts'])!, claimedPaths: ['src/a.ts'],
    promptSha: 'd'.repeat(64), cwd: WT, worktreeId: 'w1', base: 'e'.repeat(40), head: 'e'.repeat(40), principal: 'xaibo-author-1', leaseId: 'L1', attemptId: 'A1',
    session: S, scopeSha: 'f'.repeat(64), managedSha: 'none' };
  const d = contractDigest(f);
  assert.match(d, /^[0-9a-f]{64}$/);
  assert.throws(() => contractDigest({ ...f, head: undefined } as unknown as DigestFields), 'code review F11: a missing field never digests');
  assert.throws(() => contractDigest({ ...f, head: '' }));
  const { head: _drop, ...missing } = f;
  assert.throws(() => contractDigest(missing as unknown as DigestFields), 're-review R1: a left-out key never digests');
  assert.throws(() => contractDigest({ ...f, extra: 'x' } as unknown as DigestFields), 'nor an unknown one');
  const shuffled = Object.fromEntries(Object.entries(f).reverse()) as DigestFields;
  assert.equal(contractDigest(shuffled), d);
  for (const k of Object.keys(f) as (keyof DigestFields)[]) {
    const v = f[k];
    const changed = { ...f, [k]: Array.isArray(v) ? [...v, 'x'] : v + 'x' } as DigestFields;
    assert.notEqual(contractDigest(changed), d, k);
  }
});

const init = (o: Record<string, unknown> = {}) => JSON.stringify({ type: 'system', subtype: 'init', session_id: S, cwd: WT, tools: AUTHOR_TOOLS, mcp_servers: [], permissionMode: 'dontAsk',
  claude_code_version: '2.1.332', plugins: [], agents: [], skills: [], output_style: 'default', ...o });
const hook = (name = 'SessionStart') => JSON.stringify({ type: 'system', subtype: 'hook_response', hook_event_name: name });
const use = (name: string, input: Record<string, unknown>) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const mon = () => createMonitor({ session: S, cwd: WT, writePaths: ['src/a.ts'] });

test('monitor: a qualified run passes; the settings hook must come before any tool use (review H2)', () => {
  const m = mon();
  for (const l of [init(), JSON.stringify({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup' }), hook(), use('Read', { file_path: WT + '/src/b.ts' }), use('Edit', { file_path: WT + '/src/a.ts' }), use('Write', { file_path: WT + '/src/a.ts' })]) assert.equal(m.line(l), null, l);
  assert.deepEqual(m.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, permission_denials: [] })), null);
  assert.deepEqual(m.end({ code: 0, signal: null }), { terminal: 'ended-unverified', native: 'success' });
  const early = mon();
  early.line(init());
  assert.deepEqual(early.line(use('Read', { file_path: WT + '/x' })), { stop: 'settings-not-loaded' });
});

test('monitor: init deviations, foreign hooks, tools and writes stop the task; a denial is final (reviews H2/M5/L3)', () => {
  const cases: [string[], string][] = [
    [[init({ claude_code_version: '2.1.333' })], 'contract-mismatch'], [[init({ tools: [...AUTHOR_TOOLS, 'Bash'] })], 'contract-mismatch'],
    [[init({ permissionMode: 'default' })], 'contract-mismatch'], [[init({ session_id: 'other' })], 'contract-mismatch'], [[init({ cwd: '/elsewhere' })], 'contract-mismatch'],
    [[init({ mcp_servers: [{ name: 'x' }] })], 'contract-mismatch'], [[init({ plugins: [{ name: 'p' }] })], 'contract-mismatch'], [[init({ output_style: 'x' })], 'contract-mismatch'], [[init({ agents: ['general-purpose'] })], 'contract-mismatch'], [[init({ skills: ['x'] })], 'contract-mismatch'],
    [[init(), hook('PreToolUse')], 'foreign-hook'], [[init(), JSON.stringify({ type: 'system', subtype: 'hook_progress', hook_event_name: 'SessionStart' })], 'foreign-hook'],
    [[init(), JSON.stringify({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart' }), use('Read', { file_path: WT + '/x' })], 'settings-not-loaded'], [[init(), hook(), hook()], 'foreign-hook'], [[init(), hook(), use('Read', { file_path: WT + '/x' }), hook()], 'foreign-hook'],
    [[init(), JSON.stringify({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart' }), JSON.stringify({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup' })], 'foreign-hook'], [[init(), hook(), use('Bash', { command: 'ls' })], 'foreign-tool'],
    [[init(), hook(), use('Edit', { file_path: WT + '/src/b.ts' })], 'unclaimed-write'], [[init(), hook(), use('Write', { file_path: WT + '/src/../src/a.ts' })], 'unclaimed-write'],
    [[init(), hook(), use('Edit', { file_path: WT + '/SRC/a.ts' })], 'unclaimed-write'], [[init(), hook(), use('Edit', { file_path: 'src/a.ts' })], 'unclaimed-write'],
    [[init(), hook(), JSON.stringify({ type: 'result', subtype: 'success', permission_denials: [{ tool_name: 'Read' }] })], 'denied'],
    [['not json'], 'stream'], [[init(), JSON.stringify({ type: 'control_request', request: {} })], 'unexpected'], [[use('Read', {})], 'settings-not-loaded'],
  ];
  for (const [lines, want] of cases) {
    const m = mon();
    let got: unknown = null;
    for (const l of lines) { got = m.line(l); if (got) break; }
    assert.deepEqual(got, { stop: want }, lines.join(' | '));
  }
  assert.deepEqual(mon().overflow(), { stop: 'stream' }, 'review M4');
  const h = mon(); h.line(init());
  assert.equal(h.line(JSON.stringify({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup' })), null, 'code review F6: hook_name with a matcher suffix');
  assert.equal(h.line(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'EACCES: permission denied' }] } })), null, 'code review F8: only result.permission_denials is the authority');
  assert.equal(h.hints, 1);
  const two = mon(); two.line(init()); two.line(hook()); two.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
  assert.deepEqual(two.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: false })), { stop: 'stream' }, 'V1M-T08 review H2: exactly one result');
  const after = mon(); after.line(init()); after.line(hook()); after.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
  assert.deepEqual(after.line(use('Read', { file_path: WT + '/x' })), { stop: 'stream' }, 'nothing after the result');
  assert.deepEqual(after.result()?.subtype, 'success', 'the monitor keeps the result for verdict validation');
  assert.deepEqual(mon().line(JSON.stringify({ type: 'result', subtype: 'success', is_error: false })), { stop: 'settings-not-loaded' }, 'V1M-T08 code review M-5: no result before the contract was confirmed');
  const e = mon(); e.line(init()); e.line(hook()); e.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: true }));
  assert.equal(e.end({ code: 0, signal: null }).terminal, 'error', 'a provider stop under a success subtype (S18 8b)');
  const c = mon(); c.line(init()); c.line(hook()); c.line(JSON.stringify({ type: 'result', subtype: 'success', is_error: false }));
  assert.equal(c.end({ code: 1, signal: null }).terminal, 'crashed', 'a success record with a bad exit is not a clean end');
});

function launchKit() {
  const d = realpathSync(tempDir('csa-'));
  const wt = path.join(d, 'wt');
  mkdirSync(path.join(wt, 'src'), { recursive: true });
  writeFileSync(path.join(wt, 'src', 'a.ts'), 'x\n');
  const exe = path.join(d, 'claude'); writeFileSync(exe, 'fake claude binary');
  const launcher = path.join(d, 'mission-exec'); writeFileSync(launcher, 'fake launcher');
  const conf = path.join(d, 'mission-exec.conf');
  const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
  writeFileSync(conf, launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [{ id: 'claude-author', sha256: sha(exe), exe, args: authorArgs('0.50'), env: AUTHOR_ENV }] }));
  const binding = { worktreeId: 'w1', base: 'e'.repeat(40), head: 'e'.repeat(40), principal: 'xaibo-author-1', leaseId: 'L1', attemptId: 'A1', session: S, scopeSha: 'f'.repeat(64) };
  const base = { configPath: conf, launcherPath: launcher, managedFiles: [path.join(d, 'no-managed')], approvedManaged: 'none', contract: 'claude-author', cwd: wt, paths: ['src/a.ts'], prompt: 'do it', binding };
  return { d, wt, exe, conf, base };
}

test('code review F1: bindLaunch recomputes the digest from the config, the executable, the launcher, managed settings and the worktree', () => {
  const k = launchKit();
  const b = bindLaunch(k.base);
  assert.ok(b.ok, JSON.stringify(b));
  assert.equal(b.fields.settingsRendered, renderSettings(['src/a.ts']));
  assert.equal(b.fields.promptSha, createHash('sha256').update('do it').digest('hex'));
  const again = bindLaunch(k.base);
  assert.ok(again.ok && again.digest === b.digest, 'stable');
  writeFileSync(k.exe, 'changed binary');
  assert.deepEqual(bindLaunch(k.base), { ok: false, code: 'exe-changed' });
  const k2 = launchKit();
  writeFileSync(path.join(k2.wt, 'CLAUDE.md'), '@~/.ssh/id_rsa\n');
  assert.deepEqual(bindLaunch(k2.base), { ok: false, code: 'memory-import' });
  const k3 = launchKit();
  writeFileSync(path.join(k3.d, 'no-managed'), '{}');
  assert.deepEqual(bindLaunch(k3.base), { ok: false, code: 'managed-settings' });
  const k4 = launchKit();
  writeFileSync(k4.conf, readFileSync(k4.conf, 'utf8').replaceAll(SETTINGS_TEMPLATE, () => SETTINGS_TEMPLATE.replaceAll('Read(./.env)', () => 'Read(./.envx)')));
  assert.deepEqual(bindLaunch(k4.base), { ok: false, code: 'contract-changed' }, 'code review F3: the config template must be the code template');
  assert.deepEqual(bindLaunch({ ...launchKit().base, contract: 'other' }), { ok: false, code: 'contract-changed' });
  assert.deepEqual(bindLaunch({ ...launchKit().base, paths: ['top.ts'] }), { ok: false, code: 'paths' });
  for (const [args, env] of [[authorArgs('0.50').map((a) => (a === 'Read,Edit,Write,Glob,Grep' ? 'Read,Edit,Write,Glob,Grep,Bash' : a)), AUTHOR_ENV], [authorArgs('0.50'), [...AUTHOR_ENV, 'NODE_OPTIONS=--x']],
    [authorArgs('0.50').map((a) => (a === 'local' ? 'user' : a)), AUTHOR_ENV]] as [string[], string[]][]) {
    const k5 = launchKit();
    const exeSha = createHash('sha256').update(readFileSync(k5.exe)).digest('hex');
    writeFileSync(k5.conf, launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [{ id: 'claude-author', sha256: exeSha, exe: k5.exe, args, env }] }));
    assert.deepEqual(bindLaunch(k5.base), { ok: false, code: 'contract-changed' }, 're-review R3: the whole line is the qualified contract');
  }
});

test('startAuthor: refuses before launch on any binding change; otherwise prompt once, stdin closed; monitor built from the same paths (F1/F9/M6)', () => {
  const calls: string[] = [];
  let onLine: (l: string) => void = () => {};
  let onExit: (c: number | null, s: NodeJS.Signals | null) => void = () => {};
  const held = { write: (s: string) => { calls.push('write:' + s.length); return true; }, end: () => { calls.push('end'); } };
  const sup = { launch: (_id: string, c: { paths: string[]; onLine: (l: string) => void; onExit: (c: number | null, s: NodeJS.Signals | null) => void }) => { calls.push('launch:' + c.paths.join(',')); onLine = c.onLine; onExit = c.onExit; return { ok: true as const, value: { held } }; },
    stop: async (id: string) => { calls.push('stop:' + id); return { ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] } }; } };
  const k = launchKit();
  const b = bindLaunch(k.base);
  assert.ok(b.ok);
  const stops: string[] = [];
  const ends: unknown[] = [];
  assert.deepEqual(startAuthor({ ...k.base, supervisor: sup, intentDigest: 'a'.repeat(64), table: TABLE, onStop: (w) => stops.push(w), onEnd: (e) => ends.push(e) }), { ok: false, code: 'contract-changed' });
  assert.equal(calls.length, 0, 'nothing launched');
  const r = startAuthor({ ...k.base, supervisor: sup, intentDigest: b.digest, table: TABLE, onStop: (w) => stops.push(w), onEnd: (e) => ends.push(e) });
  assert.ok(r.ok);
  assert.deepEqual(calls, ['launch:src/a.ts', 'write:5', 'end']);
  onLine(init({ cwd: k.wt }));
  onLine(hook());
  onLine(use('Edit', { file_path: k.wt + '/src/a.ts' }));
  assert.deepEqual(stops, []);
  onLine(use('Edit', { file_path: k.wt + '/src/b.ts' }));
  assert.deepEqual(stops, ['unclaimed-write']);
  assert.ok(calls.includes('stop:L1'));
  onExit(0, null);
  assert.equal(ends.length, 1);
  assert.equal((ends[0] as { hints: number }).hints, 0, 're-review R6: hints reach the audit');
  assert.deepEqual([(ends[0] as { stopped: boolean }).stopped, (ends[0] as { stopReason: string }).stopReason], [true, 'unclaimed-write'], 'V1M-T08 review H2: onEnd says whether the monitor stopped the run');
  const end0 = ends[0] as { exit: unknown; usage: { gaps: string[]; amountUsd: number | null } };
  assert.deepEqual(end0.exit, { code: 0, signal: null }, 'V1M-T10 review M1: the observed exit reaches the usage record');
  // V1M-T10 review M8/L4: the accountant saw the whole stream; these fixture hook and tool events carry no session_id, so the strict rule
  // makes the launch's spend unavailable (never zero)
  assert.deepEqual([end0.usage.gaps, end0.usage.amountUsd], [['spoofed'], null]);
  const bad = { ...sup, launch: (_id: string, c: { onLine: (l: string) => void }) => { onLine = c.onLine; return { ok: true as const, value: { held: { write: () => false, end: () => {} } } }; } };
  const s2: string[] = [];
  startAuthor({ ...k.base, supervisor: bad, intentDigest: b.digest, table: TABLE, onStop: (w) => s2.push(w), onEnd: () => {} });
  assert.deepEqual(s2, ['prompt']);
});

test('V1M-T10 review L3: hold reports a trailing line without a newline at close', async () => {
  let partial = 0;
  const lines: string[] = [];
  await new Promise<void>((resolve) => {
    hold('/bin/sh', ['-c', 'echo ok; printf tail'], { env: { PATH: '/usr/bin:/bin' }, onLine: (l) => lines.push(l), onPartial: () => { partial++; }, onExit: () => resolve() });
  });
  assert.deepEqual([lines, partial], [['ok'], 1]);
});

test('hold reports an overlong line sent in several chunks once, then continues (review M4; ceiling streamLineChars)', async () => {
  let over = 0;
  const lines: string[] = [];
  await new Promise<void>((resolve) => {
    hold('/bin/sh', ['-c', 'printf aaaaaaaaaa; sleep 0.1; printf aaaaaaaaaa; sleep 0.1; printf aaaaaaaaaa; echo; echo ok'], { env: { PATH: '/usr/bin:/bin' }, maxLine: 15, onLine: (l) => lines.push(l), onOverflow: () => { over++; }, onExit: () => resolve() });
  });
  assert.equal(over, 1);
  assert.deepEqual(lines, ['ok']);
});

test('hold reports an overlong line instead of splitting it (review M4)', async () => {
  let over = 0;
  const lines: string[] = [];
  await new Promise<void>((resolve) => {
    hold('/bin/sh', ['-c', 'head -c 3000 /dev/zero | tr "\\0" a; echo; echo ok'], { env: { PATH: '/usr/bin:/bin' }, maxLine: 1000, onLine: (l) => lines.push(l), onOverflow: () => { over++; }, onExit: () => resolve() });
  });
  assert.equal(over, 1);
  assert.deepEqual(lines, ['ok'], 'the cut line is dropped, never passed on as fragments');
});

test('readContract: the contract line and env lines as the root config holds them now, with the file digest (review M3)', () => {
  const d = realpathSync(tempDir('crc-'));
  const conf = path.join(d, 'mission-exec.conf');
  writeFileSync(conf, launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256,
    contracts: [{ id: 'claude-author', sha256: 'a'.repeat(64), exe: '/usr/local/xaibo/claude', args: authorArgs('0.50'), env: AUTHOR_ENV }] }));
  const r = readContract(conf, 'claude-author');
  assert.ok(r);
  assert.equal(r.exe, '/usr/local/xaibo/claude');
  assert.equal(r.exeSha, 'a'.repeat(64));
  assert.deepEqual(r.envLines, AUTHOR_ENV);
  assert.ok(r.line.endsWith('\t--max-budget-usd\t0.50'));
  assert.match(r.configSha, /^[0-9a-f]{64}$/);
  assert.equal(readContract(conf, 'other'), null);
  assert.equal(readContract(path.join(d, 'missing'), 'claude-author'), null);
});

test('V1M-T08: bindLaunch for the reviewer role requires the reviewer contract line and no claimed paths; the author line is refused', async () => {
  const { reviewerArgs, REVIEW_SETTINGS_TEMPLATE } = await import('../../src/main/missions/review.ts');
  const d = realpathSync(tempDir('crv-'));
  const wt = path.join(d, 'snap'); mkdirSync(path.join(wt, 'src'), { recursive: true }); writeFileSync(path.join(wt, 'src', 'a.ts'), 'x\n');
  const exe = path.join(d, 'claude'); writeFileSync(exe, 'fake claude binary');
  const launcher = path.join(d, 'mission-exec'); writeFileSync(launcher, 'fake launcher');
  const conf = path.join(d, 'mission-exec.conf');
  const exeSha = createHash('sha256').update(readFileSync(exe)).digest('hex');
  writeFileSync(conf, launcherConfig({ root: MISSION_ROOT, ownerPaths: [], daemons: [], nproc: 256, contracts: [
    { id: 'claude-reviewer', sha256: exeSha, exe, args: reviewerArgs('0.50'), env: AUTHOR_ENV }, { id: 'claude-author', sha256: exeSha, exe, args: authorArgs('0.50'), env: AUTHOR_ENV }] }));
  const binding = { worktreeId: 'w1', base: 'e'.repeat(40), head: 'e'.repeat(40), principal: 'xaibo-reviewer-1', leaseId: 'L2', attemptId: 'A1', session: S, scopeSha: 'f'.repeat(64) };
  const base = { configPath: conf, launcherPath: launcher, managedFiles: [path.join(d, 'none')], approvedManaged: 'none', contract: 'claude-reviewer', cwd: wt, paths: [] as string[], prompt: 'review', binding, role: 'reviewer' as const };
  const b = bindLaunch(base);
  assert.ok(b.ok, JSON.stringify(b));
  assert.equal(b.fields.settingsRendered, REVIEW_SETTINGS_TEMPLATE);
  assert.deepEqual(bindLaunch({ ...base, contract: 'claude-author' }), { ok: false, code: 'contract-changed' }, 'the author line is not the reviewer contract');
  assert.deepEqual(bindLaunch({ ...base, paths: ['src/a.ts'] }), { ok: false, code: 'paths' }, 'a reviewer has no claimed paths');
  assert.deepEqual(bindLaunch({ ...base, role: 'author' as const, contract: 'claude-reviewer' }), { ok: false, code: 'contract-changed' });
});

test('V1M-T08 re-review: the reviewer monitor stops on any write tool and on an init with the author tool set', async () => {
  const { REVIEWER_TOOLS } = await import('../../src/main/missions/claude.ts');
  const rm = () => createMonitor({ session: S, cwd: WT, writePaths: [], tools: REVIEWER_TOOLS });
  const ok1 = rm();
  assert.equal(ok1.line(init({ tools: REVIEWER_TOOLS })), null);
  assert.equal(ok1.line(hook()), null);
  assert.deepEqual(ok1.line(use('Edit', { file_path: WT + '/src/a.ts' })), { stop: 'foreign-tool' });
  assert.deepEqual(rm().line(init()), { stop: 'contract-mismatch' }, 'an init offering Edit/Write is not the reviewer contract');
});

test('V1M-T10 code review: a clean stream reaches onEnd with its reported cost; overflow and a trailing partial line reach the accountant', () => {
  const k = launchKit();
  const b = bindLaunch(k.base);
  assert.ok(b.ok);
  type Cb = { onLine: (l: string) => void; onOverflow?: () => void; onPartial?: () => void; onExit: (c: number | null, s: NodeJS.Signals | null) => void };
  let cb: Cb | null = null;
  const sup = { launch: (_id: string, c: Cb) => { cb = c; return { ok: true as const, value: { held: { write: () => true, end: () => {} } } }; },
    stop: async () => ({ ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] } }) };
  const ends: { usage: { amountUsd: number | null; basis: string; gaps: string[] }; stopped: boolean; stopReason: string | null }[] = [];
  const ev = (o: Record<string, unknown>) => JSON.stringify({ session_id: S, ...o });
  const msgLine = ev({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', model: 'fixture', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  startAuthor({ ...k.base, supervisor: sup, intentDigest: b.digest, table: TABLE, onStop: () => {}, onEnd: (e) => ends.push(e) });
  const c1 = cb as unknown as Cb;
  // GM-6 h3: a clean stream carries the settings-loaded proof (hook_started + hook_response), so nothing stops it
  c1.onLine(init({ cwd: k.wt })); c1.onLine(ev({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart:startup' })); c1.onLine(ev({ type: 'system', subtype: 'hook_response', hook_event_name: 'SessionStart' }));
  c1.onLine(msgLine); c1.onLine(ev({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01 }));
  c1.onExit(0, null);
  assert.deepEqual([ends[0]!.usage.amountUsd, ends[0]!.usage.basis, ends[0]!.usage.gaps], [0.01, 'agent_reported', []]);
  assert.deepEqual([ends[0]!.stopped, ends[0]!.stopReason], [false, null], 'GM-6 h3: the clean stream ends without a stop');
  startAuthor({ ...k.base, supervisor: sup, intentDigest: b.digest, table: TABLE, onStop: () => {}, onEnd: (e) => ends.push(e) });
  const c2 = cb as unknown as Cb;
  c2.onLine(init({ cwd: k.wt })); c2.onLine(msgLine); c2.onOverflow!(); c2.onPartial!(); c2.onLine(ev({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01 }));
  c2.onExit(0, null);
  assert.ok(ends[1]!.usage.gaps.includes('overflow') && ends[1]!.usage.gaps.includes('partial-line'), JSON.stringify(ends[1]!.usage.gaps));
});

test('V1M-T11 review L4/M7: a limit guard stops the launch through the stop path; the live spend reading is exposed while it runs', async () => {
  const { createLimitGuard } = await import('../../src/service/missions/limits.ts');
  const k = launchKit();
  const b = bindLaunch(k.base);
  assert.ok(b.ok);
  type Cb = { onLine: (l: string) => void; onExit: (c: number | null, s: NodeJS.Signals | null) => void };
  let cb: Cb | null = null;
  const stops: string[] = [];
  const sup = { launch: (_id: string, c: Cb) => { cb = c; return { ok: true as const, value: { held: { write: () => true, end: () => {} } } }; },
    stop: async (_id: string, why: string) => { stops.push(why); return { ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] } }; } };
  const guard = createLimitGuard({ session: S, turns: 1, minutes: 60, now: () => 0 });
  const r = startAuthor({ ...k.base, supervisor: sup, intentDigest: b.digest, table: TABLE, guard, onStop: () => {}, onEnd: () => {} });
  assert.ok(r.ok);
  const c = cb as unknown as Cb;
  const msg = (id: string) => JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id, model: 'fixture', usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } });
  c.onLine(init({ cwd: k.wt })); c.onLine(msg('m1'));
  assert.deepEqual(r.ok && r.value.live(), { usd: 0, tokens: 10 }, 'unpriced model: tokens known, no dollars invented');
  c.onLine(msg('m2'));
  assert.ok(stops.includes('turn-limit'), JSON.stringify(stops));
  c.onExit(0, null);
});

test('V1M-T15b (D-M-12): startAuthor refuses unless the freshly read contract line is the granted one (expectContract), before anything launches', () => {
  const calls: string[] = [];
  const sup = { launch: () => { calls.push('launch'); return { ok: true as const, value: { held: { write: () => true, end: () => {} } } }; }, stop: async () => ({ ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] } }) };
  const k = launchKit();
  const b = bindLaunch(k.base);
  assert.ok(b.ok);
  const line = readContract(k.base.configPath, k.base.contract)!.line;
  assert.deepEqual(startAuthor({ ...k.base, supervisor: sup, intentDigest: b.digest, expectContract: 'e'.repeat(64), table: TABLE, onStop: () => {}, onEnd: () => {} }), { ok: false, code: 'contract-changed' });
  assert.equal(calls.length, 0, 'nothing launched');
  assert.equal(contractLineDigest(line), createHash('sha256').update(line).digest('hex'));
  assert.ok(startAuthor({ ...k.base, supervisor: sup, intentDigest: b.digest, expectContract: contractLineDigest(line), table: TABLE, onStop: () => {}, onEnd: () => {} }).ok);
  assert.deepEqual(calls, ['launch']);
});

test('V1M-T17a3 (review H1/L6): startAuthor feeds and ticks the detector; a finding stop is replaced by a later stop (onStop again, one supervisor stop); nothing after exit', async () => {
  const { createFindingDetector } = await import('../../src/service/missions/findings.ts');
  const k = launchKit();
  const b = bindLaunch(k.base);
  assert.ok(b.ok);
  type Cb = { onLine: (l: string) => void; onExit: (c: number | null, s: NodeJS.Signals | null) => void };
  let cb: Cb | null = null;
  const sup: string[] = [], reasons: string[] = [], asked: string[] = [];
  const supervisor = { launch: (_id: string, c: Cb) => { cb = c; return { ok: true as const, value: { held: { write: () => true, end: () => {} } } }; },
    stop: async (_id: string, why: string) => { sup.push(why); return { ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] } }; } };
  const findings = createFindingDetector({ session: S, now: () => 0 });
  const r = startAuthor({ ...k.base, supervisor, intentDigest: b.digest, table: TABLE, findings, onFinding: async (rule: string) => { asked.push(rule); return 'finding-retry'; }, onStop: (w: string) => reasons.push(w), onEnd: () => {} } as never);
  assert.ok(r.ok);
  const c = cb as unknown as Cb;
  c.onLine(init({ cwd: k.wt })); c.onLine(hook());
  for (let i = 0; i < 4; i++) {
    const id = 'tu' + i;
    c.onLine(JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id: 'm' + i, content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: k.wt + '/src/a.ts' } }] } }));
    c.onLine(JSON.stringify({ type: 'user', session_id: S, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: 'same' }] } }));
  }
  await new Promise((res) => setTimeout(res, 10));
  assert.deepEqual(asked, ['R2']);
  assert.deepEqual([reasons, sup], [['finding-retry'], ['finding-retry']]);
  c.onLine(use('Edit', { file_path: k.wt + '/src/other.ts' }));
  assert.deepEqual([reasons, sup], [['finding-retry', 'unclaimed-write'], ['finding-retry']], 'the later reason replaces it; the supervisor is stopped once');
  c.onExit(0, null);
});

test('V1M-T17a3 (code review L2, security N5): the detector is ticked; a decision that resolves after exit is ignored', async () => {
  const { createFindingDetector } = await import('../../src/service/missions/findings.ts');
  const k = launchKit();
  const b = bindLaunch(k.base);
  assert.ok(b.ok);
  type Cb = { onLine: (l: string) => void; onExit: (c: number | null, s: NodeJS.Signals | null) => void };
  let cb: Cb | null = null;
  const sup: string[] = [], reasons: string[] = [], asked: string[] = [];
  let release!: (v: string | null) => void;
  const supervisor = { launch: (_id: string, c: Cb) => { cb = c; return { ok: true as const, value: { held: { write: () => true, end: () => {} } } }; },
    stop: async (_id: string, why: string) => { sup.push(why); return { ok: true as const, value: { stopped: true, elapsedMs: 1, survivors: [] } }; } };
  const clock = { t: 0 };
  const findings = createFindingDetector({ session: S, now: () => clock.t });
  const r = startAuthor({ ...k.base, supervisor, intentDigest: b.digest, table: TABLE, findings, onFinding: (rule: string) => { asked.push(rule); return new Promise<string | null>((res) => { release = res; }); }, onStop: (w: string) => reasons.push(w), onEnd: () => {} } as never);
  assert.ok(r.ok);
  const c = cb as unknown as Cb;
  c.onLine(init({ cwd: k.wt })); c.onLine(hook());
  clock.t = 300_000;
  await new Promise((res) => setTimeout(res, 1_150));
  assert.deepEqual(asked, ['R1'], 'the 1 s ticker asked the detector');
  c.onExit(0, null);
  release('finding-pause');
  await new Promise((res) => setTimeout(res, 10));
  assert.deepEqual([reasons, sup], [[], []], 'nothing after exit');
});
