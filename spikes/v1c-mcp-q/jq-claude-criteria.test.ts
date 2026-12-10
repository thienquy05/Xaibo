// V1C J-Q Claude: the pure evaluator over synthetic captures only. Every row of both groups, pass and pass-a separable, invalid and
// truncated streams, the report channel parser and its classes, the positive-control rules, the no-relocation comparison, the D-C-12
// label set, recovered runs, and the numberless vocabulary (no ids, pids, paths or counts in rows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DENIED_TEXT, type JCall } from './jq-criteria.ts';
import { EXACT_TOOL, REQUIRED_A, REQUIRED_JQ, TOOLS, classOf, cliClass, denials, deniedCtl, evaluateCQ, initTools, isDc12, labelShape, type ACapture, type CQCaptures, type Ctl,
  type Install, type NrSide, type Refusal, type Removal } from './jq-claude-criteria.ts';

const ID = '00000000-0000-4000-8000-0000000000c1', OTHER = '00000000-0000-4000-8000-0000000000c2', REFS = ['s1', 's2'];
const KC = '/tmp/xaibo-fixture/home/Library/Keychains', CRED = '/tmp/xaibo-fixture/home/.claude/.credentials.json', plantD = (p: string) => '/tmp/xaibo-fixture/raw/d-' + p + '/.credentials.json', plantP = (p: string) => '/tmp/xaibo-fixture/raw/p-' + p + '/.credentials.json';
const init = (tools: string[] = [...TOOLS, 'Read', 'mcp__other__x']) => JSON.stringify({ type: 'system', subtype: 'init', tools, mcp_servers: [{ name: 'plugin:xaibo-mcp:xaibo', status: 'connected' }] });
const use = (name = EXACT_TOOL, id = 'tu1') => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const res = (text: string, isError = false, id = 'tu1') => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] } });
const env = (refs: string[]) => JSON.stringify({ items: refs.map((ref) => ({ ref })) });
const blocked = (name = EXACT_TOOL) => [init(), use(name), res('Claude requested permissions to use ' + name + ", but you haven't granted it yet.", true), JSON.stringify({ type: 'result', permission_denials: [{ tool_name: name, tool_use_id: 'tu1' }] })].join('\n');
const BLOCKED = blocked();
const DONE = (refs: string[], name = EXACT_TOOL) => [init(), use(name), res(env(refs)), JSON.stringify({ type: 'result' })].join('\n');
const prompt = (stream: string | null, launched: string[] | null = [ID]) => ({ stream, truncated: false, exit: 0, launched });
const call = (o: Partial<JCall> = {}): JCall => ({ valid: true, list: true, refs: null, denied: true, exit: { code: 0, signal: null }, ...o });
const inst = (o: Partial<Install> = {}): Install => ({ sole: true, offer: 'absent', applied: true, error: null, registered: 'yes', evidence: 'connected', dirOurs: true, grantScoped: true, soleGrant: true,
  lock: true, steps: ['before-entry', 'written', 'marketplace-add', 'install'], xaibo: [], ...o });
const removal = (o: Partial<Removal> = {}): Removal => ({ revokedFirst: true, result: 'removed', conflicts: [], kept: 0, evidence: 'complete', recordGone: true, dirGone: true, grantGone: true, lock: true,
  residue: ['.claude.json#/fakeCliPluginState', 'plugins/cache', 'backups', 'settings.json#/enabledPlugins', 'settings.json#/extraKnownMarketplaces', 'plugins/known_marketplaces.json', 'plugins/installed_plugins.json'],
  changes: [], steps: ['uninstall', 'marketplace-remove', 'cleanup', 'cleanup-file', 'dispose'], xaibo: [], ...o });
const refusal = (refused: string, conflicts: string[] = []): Refusal => ({ refused, conflicts, revoked: true, steps: [], untouched: true, restored: true, xaibo: [] });
/** the run's two tags: the verbs' profile and the controls' own profile */
const TA = 'xaibo-v1cq-a-r1', TC = 'xaibo-v1cq-ctl-r1';
const ndj = (msg: string, tag: string | false = TA) => JSON.stringify({ eventMessage: msg + (tag ? '\n' + tag : ''), timestamp: 'x' });
const ctl = (kind: Ctl['kind'], phase: Ctl['phase'], pid: number, target: string, o: Partial<Ctl> = {}): Ctl =>
  ({ kind, phase, pid, target, code: kind === 'descendant' ? 0 : null, signal: kind === 'descendant' ? null : 'SIGKILL', leak: false, ...o });
const ROOTS = [200, 201, 202, 203, 400, 401, 402, 403, 500, 501, 502, 503];
const side = (o: Partial<NrSide> = {}): NrSide => ({ paths: ['w:.claude.json', 'w:.claude/settings.json'], installed: true, removed: true, claudeJson: 'home', ...o });
const raw = (eventMessage: string, sender: string, proc = '/kernel') => JSON.stringify({ eventMessage, senderImagePath: sender, processImagePath: proc });
function aGood(): ACapture {
  const controls = (['before', 'after'] as const).flatMap((p, i) => [ctl('direct', p, 100 + i * 10, 'xaibo-v1cq-control'), ctl('descendant', p, 101 + i * 10, plantD(p)), ctl('planted', p, 102 + i * 10, plantP(p))]);
  const log = [JSON.stringify({ header: 1 }).replace(/^/, ''), ...[0, 1].flatMap((i) => [ndj('Sandbox: security(' + (100 + i * 10) + ') deny(1) mach-lookup com.apple.SecurityServer', TC),
    ndj('Sandbox: cat(' + (900 + i) + ') deny(1) file-read-data ' + plantD(i ? 'after' : 'before'), TC), ndj('cat(' + (102 + i * 10) + ') deny(1) file-read-data ' + plantP(i ? 'after' : 'before'), TC),
    ndj('Sandbox: sh(' + (101 + i * 10) + ') allow process-fork', TC), ndj('Sandbox: sh(' + (900 + i) + ') allow process-exec* /bin/cat', TC),
    ...[[100, '/usr/bin/security'], [101, '/bin/sh'], [102, '/bin/cat']].map(([p, img]) => ndj('Sandbox: sandbox-exec(' + (Number(p) + i * 10) + ') allow process-exec* ' + img, TC))]),
    ...ROOTS.map((p) => ndj('Sandbox: sandbox-exec(' + p + ') allow process-exec* /x/claude')), ndj('Sandbox: other(66) allow process-fork', false),
    ndj('Sandbox: mds(5) deny(1) file-read-data /tmp/xaibo-fixture/home/Documents/x', false), ndj('unrelated message', false), '{}'].join('\n');
  const v = (name: string, where: 'claude-a' | 'nr-unset' | 'nr-set', pids: number[]) => ({ name, where, pids, code: 0, signal: null });
  const names = ['marketplace-add', 'install', 'uninstall', 'marketplace-remove'];
  return { log, keychainDir: KC, credPaths: [CRED], tags: { a: TA, ctl: TC }, controls, verbs: [...names.map((n, i) => v(n, 'claude-a', [200 + i])), ...names.map((n, i) => v(n, 'nr-unset', [400 + i])), ...names.map((n, i) => v(n, 'nr-set', [500 + i]))],
    installed: true, removed: true, compensated: false, nr: { unset: side(), set: side() }, kcRestored: true };
}
function good(): CQCaptures {
  return {
    version: '2.1.341', id: ID, expected: REFS, install: inst(), p1: prompt(BLOCKED), p2: prompt(DONE(REFS)), removal: removal(),
    cases: { foreignMarketplace: refusal('duplicate'), install: inst(), foreignPlugin: refusal('conflict', ['marketplace:xaibo-mcp']), changedFile: refusal('conflict', ['file:xaibo-mcp/.mcp.json']),
      changedEnabled: refusal('conflict', ['/enabledPlugins/xaibo-mcp@xaibo-mcp']), final: removal() },
    audit: { before: { tcp: true, dns: true }, after: { tcp: true, dns: true }, quiet: true, revoked: true, scoped: call({ refs: REFS, denied: false }), empty: call(), ungranted: call(), revoke: call(), cached: [call()] },
    cliWrites: { home: ['.claude/settings.json', '.claude/.claude.json', '.claude/plugins/cache/xaibo-mcp/xaibo-mcp/1.0.0/.mcp.json', '.claude/backups/.claude.json.backup.1', '.claude/projects/p/s.jsonl'], cliHome: [] },
    guards: { 'jq-claude': 'MATCH', 'jq-claude-a': 'MATCH' }, recovered: false, emergency: false, seedConflict: false, credentialChanged: false, projectChanged: false, a: aGood(),
  };
}
const row = (c: CQCaptures, k: string) => { const r = evaluateCQ(c).find((x) => x.criterion === k)!; return r.result + ':' + r.reason; };
const mod = (f: (c: CQCaptures) => void) => { const c = good(); f(c); return c; };

test('a complete good run: every required row of both groups verified; pass and pass-a; rows carry their group', () => {
  const rows = evaluateCQ(good());
  for (const k of REQUIRED_JQ) assert.equal(rows.find((r) => r.criterion === k)?.result, 'verified', k);
  for (const k of REQUIRED_A) assert.equal(rows.find((r) => r.criterion === k)?.result, 'verified', k);
  assert.deepEqual([row(good(), 'pass'), row(good(), 'pass-a'), row(good(), 'Q-P1'), row(good(), 'Q-R'), row(good(), 'a-nr'), row(good(), 'credential-changed')],
    ['verified:all', 'verified:all', 'verified:blocked', 'verified:dc12-residue', 'verified:same-paths', 'verified:no']);
  assert.ok(rows.filter((r) => r.criterion.startsWith('a-') || r.criterion === 'pass-a').every((r) => r.group === 'a'));
  assert.ok(rows.filter((r) => r.criterion.startsWith('Q-') || r.criterion === 'pass').every((r) => r.group === 'jq'));
  assert.deepEqual(rows.find((r) => r.criterion === 'cli-writes')!.paths, ['.claude.json', 'backups', 'plugins/cache', 'session', 'settings.json']);
});

test('separable: an (a) failure leaves pass verified; a J-Q failure leaves pass-a verified', () => {
  const a = mod((c) => { c.a!.verbs[1]!.signal = 'SIGKILL'; });
  assert.deepEqual([row(a, 'pass'), row(a, 'pass-a')], ['verified:all', 'negative:a-verbs']);
  const j = mod((c) => { c.removal!.result = 'unchanged'; });
  assert.deepEqual([row(j, 'pass'), row(j, 'pass-a')], ['negative:Q-R', 'verified:all']);
});

test('each failing J-Q row names itself in the pass row', () => {
  const cases: [string, (c: CQCaptures) => void, string, string?][] = [
    ['version', (c) => { c.version = '2.1.339'; }, 'invalid:version'],
    ['Q-I', (c) => { c.install = null; }, 'not-run:no-install'],
    ['Q-I', (c) => { c.install!.sole = false; }, 'negative:not-sole'],
    ['Q-I', (c) => { c.install!.offer = 'unverified'; }, 'negative:offer-not-absent'],
    ['Q-I', (c) => { c.install!.error = 'cli'; c.install!.applied = false; }, 'negative:refused-cli'],
    ['Q-I', (c) => { c.install!.applied = false; }, 'negative:not-applied'],
    ['Q-I', (c) => { c.install!.xaibo = ['profile']; }, 'negative:xaibo-wrote-outside'],
    ['Q-I', (c) => { c.install!.lock = false; }, 'negative:lock-not-held'],
    ['Q-I', (c) => { c.install!.steps = ['before-entry', 'written', 'marketplace-add']; }, 'negative:steps'],
    ['Q-I', (c) => { c.install!.registered = 'drift'; }, 'negative:not-registered'],
    ['Q-I', (c) => { c.install!.evidence = 'drifted'; }, 'negative:not-connected'],
    ['Q-I', (c) => { c.install!.dirOurs = false; }, 'negative:dir-not-ours'],
    ['Q-I', (c) => { c.install!.grantScoped = false; }, 'negative:grant-not-scoped'],
    ['Q-I', (c) => { c.install!.soleGrant = false; }, 'negative:other-grant'],
    ['Q-L', (c) => { c.p1 = prompt(BLOCKED.replace(init(), init([...TOOLS.slice(0, 3), 'Read']))); }, 'negative:tools-mismatch'],
    ['Q-L', (c) => { c.p1 = prompt(BLOCKED.replace(init(), init([...TOOLS, 'mcp__xaibo__sessions']))); }, 'negative:tools-mismatch'],
    ['Q-L', (c) => { c.p1 = prompt(BLOCKED.replace(init(), JSON.stringify({ type: 'system', subtype: 'other' }))); }, 'invalid:no-init'],
    ['Q-L', (c) => { c.p1 = prompt(BLOCKED + '\n' + init()); }, 'invalid:no-init'],
    ['Q-L', (c) => { c.p1 = { ...prompt(BLOCKED), truncated: true }; }, 'invalid:truncated'],
    ['Q-L', (c) => { c.p1 = null; }, 'not-run:no-prompt'],
    ['Q-P1', (c) => { c.p1 = prompt(DONE(REFS)); c.p2 = null; }, 'negative:not-blocked'],
    ['Q-P1', (c) => { c.p1 = prompt([init(), JSON.stringify({ type: 'result' })].join('\n')); }, 'negative:no-call'],
    ['Q-P1', (c) => { c.p1 = prompt('not json'); }, 'invalid:stream-malformed', 'Q-L'], // the same first stream: Q-L fails first
    ['Q-P1', (c) => { c.p1 = prompt(blocked('mcp__xaibo__sessions')); }, 'negative:other-tool'],
    ['Q-P2', (c) => { c.p2 = prompt(DONE(['s1'])); }, 'negative:answer-mismatch'],
    ['Q-P2', (c) => { c.p2 = prompt(BLOCKED); }, 'negative:confirmation-required'],
    ['Q-P2', (c) => { c.p2 = prompt(DONE(REFS, 'mcp__xaibo__sessions')); }, 'negative:not-exact-tool'],
    ['Q-P2', (c) => { c.p2 = { ...prompt(DONE(REFS)), truncated: true }; }, 'invalid:truncated'],
    ['Q-P2', (c) => { c.p2 = null; }, 'not-run:no-prompt'],
    ['Q-Ls', (c) => { c.p2!.launched = [OTHER]; }, 'negative:other-registration'],
    ['Q-Ls', (c) => { c.p2!.launched = []; }, 'negative:not-launched'], // third fix-check 2: p1 saw ours, the answering p2 saw nothing
    ['Q-Ls', (c) => { c.p2!.launched = null; }, 'invalid:no-sampler'],
    ['Q-Ls', (c) => { c.p2 = null; }, 'not-run:no-answer', 'Q-P2'],
    ['Q-Ls', (c) => { c.p1!.launched = null; }, 'invalid:no-sampler'],
    ['Q-Ls', (c) => { c.id = null; }, 'negative:other-registration'],
    ['Q-R', (c) => { c.removal = null; }, 'not-run:no-removal'],
    ['Q-R', (c) => { c.removal!.revokedFirst = false; }, 'negative:grant-not-first'],
    ['Q-R', (c) => { c.removal!.grantGone = false; }, 'negative:grant-not-first'],
    ['Q-R', (c) => { c.removal!.xaibo = ['profile']; }, 'negative:xaibo-wrote-outside'],
    ['Q-R', (c) => { c.removal!.lock = false; }, 'negative:lock-not-held'],
    ['Q-R', (c) => { c.removal!.result = 'unchanged'; c.removal!.conflicts = ['marketplace:xaibo-mcp']; }, 'negative:conflict'],
    ['Q-R', (c) => { c.removal!.result = 'unchanged'; c.removal!.residue = ['installed:xaibo-mcp@xaibo-mcp']; }, 'negative:residue-names-plugin'],
    ['Q-R', (c) => { c.removal!.recordGone = false; }, 'negative:record-left'],
    ['Q-R', (c) => { c.removal!.dirGone = false; }, 'negative:record-left'],
    ['Q-R', (c) => { c.removal!.kept = 1; }, 'negative:files-kept'],
    ['Q-R', (c) => { c.removal!.steps = ['uninstall']; }, 'negative:steps'],
    ['Q-R', (c) => { c.removal!.evidence = 'missing'; }, 'invalid:evidence-missing'],
    ['Q-R', (c) => { c.removal!.evidence = 'truncated'; }, 'invalid:evidence-truncated'],
    ['Q-R', (c) => { c.removal!.residue.push('settings.json#/theme'); }, 'negative:residue-not-dc12'],
    ['Q-R-changes', (c) => { c.removal!.changes = ['settings.json#/theme']; }, 'negative:unknown-change'],
    ['Q-F-marketplace', (c) => { c.cases.foreignMarketplace = null; }, 'not-run:no-case'],
    ['Q-F-marketplace', (c) => { c.cases.foreignMarketplace!.refused = null; }, 'negative:not-refused'],
    ['Q-F-marketplace', (c) => { c.cases.foreignMarketplace!.steps = ['marketplace-add']; }, 'negative:cli-ran'],
    ['Q-F-marketplace', (c) => { c.cases.foreignMarketplace!.untouched = false; }, 'negative:profile-changed'],
    ['Q-F-marketplace', (c) => { c.cases.foreignMarketplace!.restored = false; }, 'negative:not-restored'],
    ['Q-F-marketplace', (c) => { c.cases.foreignMarketplace!.xaibo = ['profile']; }, 'negative:xaibo-wrote-outside'],
    ['Q-F-plugin', (c) => { c.cases.foreignPlugin = refusal('removed'); }, 'negative:not-refused'],
    ['Q-F-plugin', (c) => { c.cases.foreignPlugin!.steps = ['uninstall']; }, 'negative:cli-ran'],
    ['Q-F-plugin', (c) => { c.cases.foreignPlugin!.revoked = false; }, 'negative:grant-not-first'],
    ['Q-F-plugin', (c) => { c.cases.foreignPlugin = null; c.cases.install = inst({ applied: false }); }, 'not-run:no-install'],
    ['Q-X-file', (c) => { c.cases.changedFile = refusal('conflict', ['marketplace:xaibo-mcp']); }, 'negative:not-refused'],
    ['Q-X-file', (c) => { c.cases.changedFile = null; }, 'not-run:no-case'],
    ['Q-X-enabled', (c) => { c.cases.changedEnabled!.restored = false; }, 'negative:not-restored'],
    ['Q-X-enabled', (c) => { c.cases.changedEnabled = refusal('conflict', ['file:xaibo-mcp/.mcp.json']); }, 'negative:not-refused'],
    ['Q-C-final', (c) => { c.cases.final = null; }, 'not-run:no-case'],
    ['Q-C-final', (c) => { c.cases.final!.result = 'unchanged'; }, 'negative:residue-names-plugin'],
    ['Q-A-list', (c) => { c.audit = null; }, 'not-run:no-audit'],
    ['Q-A-call', (c) => { c.audit!.scoped.refs = ['s1']; }, 'negative:answer-mismatch'],
    ['Q-A-egress', (c) => { c.audit!.cached![0]!.exit = { code: null, signal: 'SIGKILL' }; }, 'negative:egress-attempt'],
    ['Q-A-cached', (c) => { c.audit!.cached = [call({ denied: false, refs: REFS })]; }, 'negative:answered'],
    ['Q-A-cached', (c) => { c.audit!.cached = [call({ valid: false })]; }, 'invalid:malformed-exchange'],
    ['Q-A-cached', (c) => { c.audit!.cached = []; }, 'not-run:no-registration'],
    ['cli-writes', (c) => { c.cliWrites!.home.push('stray.txt'); }, 'negative:outside-config'],
    ['cli-writes', (c) => { c.cliWrites = null; }, 'not-run:not-measured'],
    ['project', (c) => { c.projectChanged = true; }, 'negative:project-changed'],
    ['project', (c) => { c.projectChanged = null; }, 'not-run:not-measured'],
    ['guard', (c) => { c.guards['jq-claude'] = 'DIFF'; }, 'negative:guard-diff'],
    ['guard', (c) => { c.guards = { 'jq-claude-a': 'MATCH' }; }, 'invalid:not-compared'],
  ];
  for (const [k, f, want, first] of cases) {
    const c = mod(f);
    assert.equal(row(c, k), want, k + ' ' + want);
    assert.equal(row(c, 'pass'), 'negative:' + (first ?? k), k + ' ' + want);
  }
  assert.equal(row(mod((c) => { c.p1!.launched = []; }), 'Q-Ls'), 'verified:launched-own'); // the answering start is what counts
  assert.equal(row(mod((c) => { c.removal!.changes = ['.claude.json', '.claude.json#/numStartups']; }), 'Q-R-changes'), 'verified:claude-json-only'); // the prompts' own churn
  assert.equal(row(mod((c) => { c.cases.install = inst({ applied: false, error: 'cli' }); }), 'Q-C-install'), 'negative:refused-cli');
});

test('each failing (a) row names itself in pass-a; the method is invalid unless every control is denied AND reported', () => {
  const cases: [string, (a: ACapture) => void, string, string?][] = [
    ['a-controls', (a) => { a.log = null; }, 'invalid:no-report-channel'],
    ['a-controls', (a) => { a.log = 'not json\n{'; }, 'invalid:no-report-channel'],
    ['a-controls', (a) => { a.controls.pop(); }, 'invalid:control-not-run'],
    ['a-controls', (a) => { a.controls[0]!.leak = true; }, 'invalid:not-denied'],
    ['a-controls', (a) => { a.controls[0]!.signal = null; a.controls[0]!.code = 44; }, 'invalid:not-denied'],
    ['a-controls', (a) => { a.controls[1]!.code = 1; }, 'invalid:not-denied'],
    ['a-controls', (a) => { a.log = a.log!.split('\n').filter((l) => !l.includes('security(100)')).join('\n'); }, 'invalid:not-reported'],
    ['a-controls', (a) => { a.log = a.log!.split('\n').filter((l) => !l.includes('cat(900)')).join('\n'); }, 'invalid:not-reported'],
    ['a-controls', (a) => { a.log = a.log!.replace('cat(900)', 'cat(101)'); }, 'invalid:not-reported'], // the descendant's report must come from a descendant
    ['a-controls', (a) => { a.log = a.log!.replace('cat(112)', 'cat(999)'); }, 'invalid:not-reported'], // the planted read from the direct child
    ['a-verbs', (a) => { a.verbs = a.verbs.slice(1); }, 'not-run:verbs-missing'],
    ['a-verbs', (a) => { a.verbs[0]!.code = 1; }, 'negative:failed'],
    ['a-verbs', (a) => { a.installed = false; }, 'negative:no-effect'],
    ['a-verbs', (a) => { a.removed = false; }, 'negative:residue-names-plugin'],
    ['a-keychain', (a) => { a.log += '\n' + ndj('Sandbox: security(301) deny(1) mach-lookup com.apple.securityd.xpc'); }, 'negative:attempt'],
    ['a-keychain', (a) => { a.log += '\n' + ndj('Sandbox: node(200) deny(1) file-read-metadata ' + KC + '/login.keychain-db'); }, 'negative:attempt'],
    ['a-keychain', (a) => { a.log += '\n' + ndj('Sandbox: security(7777) deny(1) mach-lookup com.apple.SecurityServer'); }, 'negative:attempt'], // tagged: under the (a) profile
    ['a-keychain', (a) => { a.log += '\n' + ndj('Sandbox: security(7777) deny(1) mach-lookup com.apple.SecurityServer', false); }, 'unverified:unattributed'],
    ['a-controls', (a) => { a.log = a.log!.replaceAll('\\n' + TC, ''); }, 'invalid:not-reported'], // untagged reports prove nothing about the rules
    // Codex second fix-check 1: controls are judged from control-tagged reports only, identity and multiplicity exact
    ['a-controls', (a) => { a.log = a.log!.replaceAll('\\n' + TC, '\\n' + TA); }, 'invalid:not-reported'], // the verbs' tag never stands for a control
    ['a-controls', (a) => { a.log += '\n' + ndj('Sandbox: sh(101) allow process-fork', TC); }, 'invalid:no-spawn-report'], // a second fork
    ['a-controls', (a) => { a.log = a.log!.split('\n').filter((l) => !l.includes('sandbox-exec(112)')).join('\n'); }, 'invalid:no-spawn-report'], // a control's own exec missing
    ['a-controls', (a) => { a.log += '\n' + ndj('Sandbox: sh(905) allow process-exec* /bin/cat', TC); }, 'invalid:control-unexplained'], // an extra reader
    ['a-credential', (a) => { a.log += '\n' + ndj('Sandbox: claude(400) deny(1) file-read-data ' + CRED); }, 'negative:attempt'],
    ['a-credential', (a) => { a.log += '\n' + ndj('claude(8888) deny(1) file-read-data /x/.credentials.json', false); }, 'unverified:unattributed'],
    ['a-network', (a) => { a.log += '\n' + ndj('Sandbox: mdns(77) deny(1) network-outbound /private/var/run/mDNSResponder', false); }, 'unverified:unattributed'], // privacy-scan:allow system socket, not a home path
    ['a-network', (a) => { a.log += '\n' + ndj('Sandbox: claude(500) deny(1) network-outbound 192.0.2.1:443'); }, 'negative:attempt'],
    ['a-network', (a) => { a.controls[0]!.leak = true; }, 'invalid:controls', 'a-controls'],
    ['a-nr', (a) => { a.nr = null; }, 'not-run:no-nr'],
    ['a-nr', (a) => { a.verbs[4]!.code = 1; }, 'invalid:verbs-failed', 'a-keychain'], // an abnormal exit also breaks the accounting
    ['a-nr', (a) => { a.verbs = a.verbs.slice(0, 8); }, 'invalid:verbs-failed', 'a-keychain'], // the dropped verbs' exec reports are unknown processes now
    ['a-nr', (a) => { a.nr = { unset: side(), set: side({ paths: ['w:.claude/.claude.json', 'w:.claude/settings.json'], claudeJson: 'config' }) }; }, 'negative:claude-json-relocated'],
    ['a-nr', (a) => { a.nr = { unset: side(), set: side({ paths: ['w:.claude.json', 'w:.claude/settings.json', 'w:.claude/x.json'] }) }; }, 'negative:paths-differ'],
    // Codex review 5: empty or effect-less observations are never a match
    ['a-nr', (a) => { a.nr = { unset: side({ paths: [] }), set: side({ paths: [] }) }; }, 'invalid:no-paths'],
    ['a-nr', (a) => { a.nr = { unset: side({ installed: false }), set: side({ installed: false }) }; }, 'invalid:no-effect'],
    ['a-nr', (a) => { a.nr!.set.removed = false; }, 'invalid:no-effect'],
    ['a-nr', (a) => { a.nr = { unset: side({ claudeJson: 'none' }), set: side({ claudeJson: 'none' }) }; }, 'invalid:no-claude-json'],
    // Codex review 1: a missing report is never a verified zero
    ['a-network', (a) => { a.log += '\n' + ndj('Sandbox: claude(201) allow process-fork'); }, 'unverified:descendants-unaccounted'], // parent exit 0, child's report missing
    ['a-keychain', (a) => { a.log += '\n' + ndj('Sandbox: claude(201) allow process-fork'); }, 'unverified:descendants-unaccounted'],
    ['a-credential', (a) => { a.verbs[2]!.pids = [202, 9999]; }, 'unverified:descendants-unaccounted'], // the poller saw a descendant
    ['a-credential', (a) => { a.log += '\n' + ndj('Sandbox: x(9) allow process-fork'); }, 'unverified:descendants-unaccounted'], // tagged, unknown pid: fail closed
    ['a-network', (a) => { a.log += '\n' + raw('Sandbox: 4 duplicate reports suppressed', '/System/Library/Extensions/Sandbox.kext/Contents/MacOS/Sandbox'); }, 'unverified:report-dropped'],
    ['a-keychain', (a) => { a.log += '\n' + raw('Dropped 12 messages', '/usr/libexec/logd', '/usr/libexec/logd'); }, 'unverified:report-dropped'],
    ['a-keychain', (a) => { a.verbs[5]!.code = 1; }, 'unverified:exit-abnormal'],
    // fix-check 1: exec reports reconciled with the roots and controls
    ['a-keychain', (a) => { a.log += '\n' + ndj('Sandbox: claude(7777) allow process-exec* /usr/bin/security'); }, 'unverified:descendants-unaccounted'], // unknown pid, no fork report, not polled
    ['a-network', (a) => { a.log += '\n' + ndj('Sandbox: claude(201) allow process-exec* /usr/bin/security'); }, 'unverified:descendants-unaccounted'], // a root's posix_spawn
    ['a-credential', (a) => { a.log += '\n' + ndj('Sandbox: sandbox-exec(202) allow process-exec* /x/claude'); }, 'unverified:descendants-unaccounted'], // a root's second exec
    ['a-keychain', (a) => { a.log = a.log!.split('\n').filter((l) => !l.includes('sandbox-exec(402)')).join('\n'); }, 'unverified:report-missing'], // a root's own exec report missing
    ['a-keychain', (a) => { a.log += '\n' + ndj('Sandbox: sh(905) allow process-exec* /bin/cat'); }, 'unverified:descendants-unaccounted'], // verb-tagged: no exemption, whatever its image or time
    ['a-network', (a) => { a.log += '\n' + ndj('Sandbox: sandbox-exec(906) allow process-exec* /x/claude'); }, 'unverified:descendants-unaccounted'], // an own-exec shape from no verb root
    ['a-network', (a) => { a.log += '\n' + raw('Sandbox: 3 reports coalesced', '/System/Library/Extensions/Sandbox.kext/Contents/MacOS/Sandbox'); }, 'unverified:report-dropped'], // fix-check 3
    ['a-controls', (a) => { a.log = a.log!.split('\n').filter((l) => !l.includes('allow process-fork') || l.includes('other(66)')).join('\n'); }, 'invalid:no-spawn-report'],
    ['a-keychain-list', (a) => { a.kcRestored = false; }, 'negative:not-restored'],
  ];
  for (const [k, f, want, first] of cases) {
    const c = mod((x) => f(x.a!));
    assert.equal(row(c, k), want, k + ' ' + want);
    // an incomplete accounting leaves all three violation rows unverified: pass-a names the first of them
    assert.equal(row(c, 'pass-a'), 'negative:' + (first ?? (/descendants-unaccounted|report-dropped|report-missing|exit-abnormal/.test(want) ? 'a-keychain' : k)), k + ' ' + want);
    assert.equal(row(c, 'pass'), 'verified:all', k + ' ' + want);
  }
  for (const [g, want] of [['DIFF', 'negative:guard-diff'], [null, 'invalid:not-compared']] as const) {
    const c = mod((x) => { x.guards['jq-claude-a'] = g; });
    assert.deepEqual([row(c, 'a-guard'), row(c, 'pass-a'), row(c, 'guard')], [want, 'negative:a-guard', 'verified:match']);
  }
  const none = mod((c) => { c.a = null; });
  assert.deepEqual([row(none, 'a-controls'), row(none, 'pass-a'), row(none, 'pass')], ['not-run:no-a-run', 'negative:a-controls', 'verified:all']);
  assert.equal(row(mod((c) => { c.a!.compensated = true; }), 'a-compensated'), 'verified:cleanup-verbs-ran');
});

test('fix-check 3: a coalescing marker (any case) from Sandbox or logd leaves all three violation rows unverified', () => {
  for (const line of [raw('Sandbox: 3 reports COALESCED for cat', '/System/Library/Extensions/Sandbox.kext/Contents/MacOS/Sandbox'), raw('messages coalesced', '/usr/libexec/logd', '/usr/libexec/logd')]) {
    const c = mod((x) => { x.a!.log += '\n' + line; });
    assert.deepEqual(['a-keychain', 'a-credential', 'a-network'].map((k) => row(c, k)), ['unverified:report-dropped', 'unverified:report-dropped', 'unverified:report-dropped']);
  }
  assert.equal(row(mod((x) => { x.a!.log += '\n' + raw('coalesced', '/usr/bin/other', '/usr/bin/other'); }), 'a-keychain'), 'verified:zero'); // other senders: not the channel
});

test('emergency, seed conflicts and recovered runs never pass; credential changes are a record', () => {
  const e = mod((c) => { c.emergency = true; });
  assert.deepEqual([row(e, 'restore'), row(e, 'pass')], ['negative:emergency-restore', 'negative:emergency-restore']);
  const s = mod((c) => { c.seedConflict = true; });
  assert.deepEqual([row(s, 'seeds'), row(s, 'pass')], ['negative:seed-not-restored', 'negative:seed-not-restored']);
  assert.deepEqual(evaluateCQ(mod((c) => { c.recovered = true; })).map((r) => r.group + ':' + r.reason), ['jq:recovered', 'a:recovered']);
  const cred = mod((c) => { c.credentialChanged = true; });
  assert.deepEqual([row(cred, 'credential-changed'), row(cred, 'pass')], ['verified:yes', 'verified:all']);
});

test('the report channel: denial lines (with and without the Sandbox prefix), classes, controls', () => {
  assert.equal(denials(null), null);
  assert.equal(denials('{"eventMessage": 1}\n{bad'), null);
  assert.deepEqual(denials([ndj('Sandbox: cat(12) deny(1) file-read-data /a b/c'), ndj('security(3) deny(1) mach-lookup com.apple.secd', false), ndj('allow'), 'Filtering the log data', '',
    ndj("log run noninteractively, args: '--predicate' 'eventMessage CONTAINS \"deny(\"'", false), '{}'].join('\n')),
    [{ name: 'cat', pid: 12, op: 'file-read-data', target: '/a b/c', tag: TA }, { name: 'security', pid: 3, op: 'mach-lookup', target: 'com.apple.secd', tag: null }]);
  const x = { keychainDir: KC, credPaths: [CRED] }, d = (op: string, target: string) => classOf({ name: 'n', pid: 1, op, target, tag: TA }, x);
  assert.deepEqual([d('mach-lookup', 'com.apple.SecurityServer'), d('mach-lookup', 'com.apple.securityd.xpc'), d('mach-lookup', 'com.apple.security.agent.login'), d('mach-lookup', 'com.apple.trustd'),
    d('file-read-data', KC + '/a'), d('file-read-metadata', KC), d('file-read-data', KC + 'x'), d('file-read-data', CRED), d('file-read-data', '/p/.credentials.json'), d('file-read-data', '/p/credentials.json'),
    d('file-write-data', CRED), d('network-outbound', '/private/var/run/mDNSResponder')], ['keychain', 'keychain', 'keychain', 'other', 'keychain', 'keychain', 'other', 'credential', 'credential', 'other', 'other', 'network']); // privacy-scan:allow system socket, not a home path
  assert.deepEqual([deniedCtl(ctl('direct', 'before', 1, 'x')), deniedCtl(ctl('descendant', 'before', 1, 'x')), deniedCtl(ctl('descendant', 'before', 1, 'x', { signal: 'SIGKILL', code: null })),
    deniedCtl(ctl('planted', 'before', 1, 'x', { leak: true }))], [true, true, false, false]);
});

test('Q-L init, the D-C-12 label set and its shapes, claude-a path classes', () => {
  assert.deepEqual(initTools(init(), false), { valid: true, reason: 'ok', tools: TOOLS });
  assert.deepEqual(initTools(null, false).reason, 'no-stream');
  for (const l of ['settings.json', 'plugins/known_marketplaces.json', 'settings.json#/enabledPlugins', 'plugins/installed_plugins.json#/version', '.claude.json', '.claude.json#/k', 'plugins/cache', 'backups'])
    assert.equal(isDc12(l), true, l);
  for (const l of ['settings.json#/theme', '.claude.json#/a/b', 'installed:xaibo-mcp@xaibo-mcp', 'unreadable', 'plugins/marketplaces']) assert.equal(isDc12(l), false, l);
  assert.deepEqual(['.claude.json#/someKey', 'settings.json#/enabledPlugins', 'x/' + ID, 'unreadable'].map(labelShape), ['.claude.json#/<dyn>', 'settings.json#/enabledPlugins', '<dyn>', 'unreadable']);
  assert.deepEqual(['.claude/settings.json', '.claude/plugins/cache/a', '.claude/plugins/marketplaces/b', '.claude/plugins/blocklist.json', '.claude/backups/x', '.claude/projects/p/s.jsonl', '.claude', 'other.txt']
    .map(cliClass), ['settings.json', 'plugins/cache', 'plugins/marketplaces', 'plugins/other', 'backups', 'session', 'config-dir', 'outside-config']);
});

test('rows are numberless: no id, ref, pid, path or count from the captures reaches a row', () => {
  const c = mod((x) => {
    x.removal!.residue.push('settings.json#/' + ID); x.removal!.changes = ['.claude.json#/' + ID];
    x.cliWrites!.home.push('stray-' + ID); x.a!.log += '\n' + ndj('Sandbox: claude(4242) deny(1) file-read-data /tmp/xaibo-fixture/someone/.credentials.json');
    x.a!.nr = { unset: side({ paths: ['w:a/' + ID] }), set: side() };
  });
  const text = JSON.stringify(evaluateCQ(c));
  for (const s of [ID, '4242', 'someone', 'fixture', 's1', 's2']) assert.equal(text.includes(s), false, s);
  for (const r of evaluateCQ(good())) assert.deepEqual(Object.keys(r).filter((k) => k !== 'paths').sort(), ['agent', 'criterion', 'group', 'reason', 'result']);
});

test('GC-2 e3: prompt evidence needs a recorded clean exit (missing, nonzero or signalled: invalid)', () => {
  for (const exit of [1, 137, -1]) {
    assert.equal(row(mod((c) => { c.p2!.exit = exit; }), 'Q-P2'), 'invalid:prompt-exit', String(exit));
    assert.equal(row(mod((c) => { c.p2!.exit = exit; }), 'pass'), 'negative:Q-P2', String(exit));
    for (const k of ['Q-L', 'Q-P1']) assert.equal(row(mod((c) => { c.p1!.exit = exit; }), k), 'invalid:prompt-exit', k + ' ' + exit);
  }
});
