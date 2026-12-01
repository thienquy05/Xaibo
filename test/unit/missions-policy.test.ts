// XAIBO-PROD-634 (V1M-T03; plan v1-M, design .handoff/v1m-t03-design.md and its security review): effective mission policy.
// Finite required limits and presets (Q35..Q38); strict parsing of the ceiling and of narrowing overrides; the intersection with
// D-M-03 capabilities and the admitted principals; widening refused explicitly; merge capped to PR only (Q39 unmet); dispatch
// disallowed with reasons; routing; additive checks; tier classification. Synthetic values only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentFor, CAPABILITIES, DISABLED, effective, effectiveChecks, INITIAL_PRESET, parsePartialPolicy, parsePolicy, PRESETS, tierFor,
  type Admission, type Policy } from '../../src/service/missions/policy.ts';

const T = { tokens: 120_000, costUsd: 30 };
const pol = (o: Record<string, unknown> = {}, preset: keyof typeof PRESETS = 'balanced'): Policy => {
  const r = parsePolicy({ ...PRESETS[preset], ...T, ...o });
  assert.equal(r.ok, true, JSON.stringify(r));
  return (r as { policy: Policy }).policy;
};
const ADMIT: Admission = { authorSlots: 1, reviewerPrincipal: true, checkPrincipal: true, verified: ['claude-code'] };
const eff = (global: Policy | null, mission?: unknown, admission: Admission = ADMIT) => effective({ global, mission, admission });
const okEff = (r: ReturnType<typeof eff>) => { assert.equal(r.ok, true, JSON.stringify(r)); return r as Extract<typeof r, { ok: true }>; };
const probs = (r: { ok: boolean; problems?: { code: string; at?: string }[] }) => (r.problems ?? []).map((p) => `${p.code}:${p.at}`);
const task = (o: Record<string, unknown> = {}) => ({ id: 'T1', title: 'x', role: 'code' as const, tier: 'small' as const, deps: [], claims: ['src/a.ts'], acceptance: ['AC-1'],
  agent: 'claude-code', tags: [] as string[], checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 60 }], ...o });

test('presets: Balanced initially; Q35..Q38 values; thresholds have no default', () => {
  assert.equal(INITIAL_PRESET, 'balanced');
  assert.deepEqual([PRESETS.cautious.workers, PRESETS.cautious.wallMinutes, PRESETS.cautious.merge], [1, 60, 'pr-only']);
  assert.deepEqual([PRESETS.balanced.workers, PRESETS.balanced.wallMinutes, PRESETS.balanced.merge], [2, 120, 'small-auto']);
  assert.deepEqual([PRESETS.overnight.workers, PRESETS.overnight.wallMinutes, PRESETS.overnight.merge], [2, 480, 'small-auto']);
  const b = PRESETS.balanced;
  assert.deepEqual([b.small, b.retries, b.rounds, b.attempt, b.integrator, b.graceSec], [{ lines: 200, files: 5 }, 1, 2, { turns: 30, minutes: 30 }, { turns: 15, minutes: 15 }, 60]);
  assert.ok(!('tokens' in b) && !('costUsd' in b));
  assert.deepEqual(probs(parsePolicy(PRESETS.balanced)).sort(), ['limit-missing:costUsd', 'limit-missing:tokens']);
});

test('parsePolicy: finite, integral where integral, in range, no unknown fields, agents and routes only qualified capability keys', () => {
  for (const [o, at] of [[{ tokens: Number.NaN }, 'tokens'], [{ tokens: Infinity }, 'tokens'], [{ tokens: 1.5 }, 'tokens'], [{ costUsd: -1 }, 'costUsd'],
    [{ costUsd: 0 }, 'costUsd'], [{ workers: 0 }, 'workers'], [{ workers: 9 }, 'workers'], [{ wallMinutes: 1441 }, 'wallMinutes'], [{ graceSec: '60' }, 'graceSec'],
    [{ small: { lines: 200 } }, 'small'], [{ attempt: { turns: 30, minutes: 0 } }, 'attempt.minutes'], [{ merge: 'auto' }, 'merge'], [{ providerTransport: 1 }, 'providerTransport'],
    [{ agents: ['codexx'] }, 'agents'], [{ routing: { ui: 'unknown-agent' } }, 'routing'], [{ sensitivePaths: ['../x'] }, 'sensitivePaths'],
    [{ requiredChecks: [{ executable: '/bin/sh', args: [], cwd: '.', timeoutSec: 60 }] }, 'requiredChecks'], [{ extra: 1 }, 'extra'], [{ preset: 'custom' }, 'preset']] as const) {
    const r = parsePolicy({ ...PRESETS.balanced, ...T, ...o });
    assert.equal(r.ok, false, JSON.stringify(o));
    assert.ok(probs(r).some((p) => p.endsWith(`:${at}`)), `${JSON.stringify(o)} -> ${probs(r)}`);
  }
  assert.equal(parsePolicy(null).ok, false);
  assert.equal(parsePolicy({ ...PRESETS.balanced, ...T, schema: 2 }).ok, false);
});

test('code review M1: a getter is read once; the validated value is the returned value', () => {
  let reads = 0;
  const x = { ...PRESETS.balanced, tokens: 1000, costUsd: 5 } as Record<string, unknown>;
  Object.defineProperty(x, 'workers', { enumerable: true, get: () => (++reads === 1 ? 2 : 1_000_000) });
  const r = parsePolicy(x);
  if (r.ok) assert.ok(r.policy.workers <= 8, 'never a value that was not validated');
});

test('re-review L1: arrays with holes are refused', () => {
  const holes = (v: string) => { const a: string[] = new Array(2); a[1] = v; return a; };
  assert.equal(parsePolicy({ ...PRESETS.balanced, ...T, agents: holes('claude-code') }).ok, false);
  assert.equal(parsePolicy({ ...PRESETS.balanced, ...T, sensitivePaths: holes('x/') }).ok, false);
  assert.equal(parsePolicy({ ...PRESETS.balanced, ...T, requiredChecks: [{ executable: 'npm', args: holes('test'), cwd: '.', timeoutSec: 60 }] }).ok, false);
});

test('code review L7: additive lists that would exceed their caps are refused as limit-exceeded', () => {
  const g = pol({ sensitivePaths: Array.from({ length: 64 }, (_, i) => `p${i}/`) });
  assert.deepEqual(probs(eff(g, { sensitivePaths: ['extra/'] })), ['limit-exceeded:sensitivePaths']);
});

test('overrides only narrow; each widening field is refused explicitly; NaN and unknown fields never pass', () => {
  const g = pol();
  for (const [o, at] of [[{ workers: 3 }, 'workers'], [{ wallMinutes: 121 }, 'wallMinutes'], [{ tokens: 120_001 }, 'tokens'], [{ costUsd: 31 }, 'costUsd'],
    [{ graceSec: 61 }, 'graceSec'], [{ small: { lines: 201, files: 5 } }, 'small.lines'], [{ retries: 2 }, 'retries'], [{ rounds: 3 }, 'rounds'],
    [{ attempt: { turns: 31, minutes: 30 } }, 'attempt.turns'], [{ integrator: { turns: 15, minutes: 16 } }, 'integrator.minutes']] as const) {
    assert.deepEqual(probs(eff(g, o)), [`widening:${at}`], JSON.stringify(o));
  }
  assert.deepEqual(probs(eff(pol({ merge: 'pr-only' }), { merge: 'small-auto' })), ['widening:merge']);
  assert.deepEqual(probs(eff(pol({ providerTransport: false }), { providerTransport: true })), ['widening:providerTransport']);
  assert.deepEqual(probs(eff(pol({ agents: [] }), { agents: ['claude-code'] })), ['widening:agents']);
  assert.deepEqual(probs(eff(pol({ agents: [] }), { routing: { ui: 'claude-code' } })), ['widening:routing']);
  assert.equal(eff(g, { wallMinutes: Number.NaN }).ok, false, 'NaN never narrows (review H1)');
  assert.equal(eff(g, { bogus: 1 }).ok, false);
  const n = okEff(eff(g, { workers: 1, wallMinutes: 30, tokens: 1000, costUsd: 5, sensitivePaths: ['infra/'] }));
  assert.deepEqual([n.policy.workers, n.policy.wallMinutes, n.policy.tokens, n.policy.costUsd], [1, 30, 1000, 5]);
  assert.ok(n.policy.sensitivePaths.includes('infra/'));
});

test('additive lists: an override adds sensitive paths and required checks but can never remove one', () => {
  const chk = { executable: 'npm', args: ['run', 'lint'], cwd: '.', timeoutSec: 120 };
  const g = pol({ sensitivePaths: ['infra/'], requiredChecks: [chk] });
  const n = okEff(eff(g, { sensitivePaths: [], requiredChecks: [] }));
  assert.deepEqual(n.policy.sensitivePaths, ['infra/']);
  assert.deepEqual(n.policy.requiredChecks, [chk]);
});

test('merge is always PR only in v1-M (Q39 unmet), shown as a narrowing', () => {
  const n = okEff(eff(pol()));
  assert.equal(n.policy.merge, 'pr-only');
  assert.ok(n.narrowed.some((x) => x.field === 'merge' && x.reason === 'q39-unmet'));
  assert.ok(!okEff(eff(pol({}, 'cautious'))).narrowed.some((x) => x.field === 'merge'), 'nothing to narrow when already PR only');
});

test('workers never exceed admitted author slots; dispatch needs author, reviewer and check principals and a verified agent', () => {
  const n = okEff(eff(pol()));
  assert.equal(n.policy.workers, 1);
  assert.ok(n.narrowed.some((x) => x.field === 'workers' && x.reason === 'author-slots'));
  assert.deepEqual(n.dispatch, { allowed: true, reasons: [] });
  const why = (a: Partial<Admission>, g = pol()) => okEff(eff(g, undefined, { ...ADMIT, ...a })).dispatch;
  assert.deepEqual(why({ authorSlots: 0 }), { allowed: false, reasons: ['no-author-slot'] });
  assert.deepEqual(why({ reviewerPrincipal: false }), { allowed: false, reasons: ['no-reviewer-principal'] });
  assert.deepEqual(why({ checkPrincipal: false }), { allowed: false, reasons: ['no-check-principal'] });
  assert.deepEqual(why({ verified: [] }), { allowed: false, reasons: ['no-author-agent', 'no-reviewer-agent'] });
  assert.deepEqual(why({}, pol({ providerTransport: false })), { allowed: false, reasons: ['network-off'] });
  assert.equal(okEff(eff(pol(), undefined, { ...ADMIT, verified: [] })).policy.agents.length, 0, 'not verified = not allowed (review H2)');
  assert.equal(eff(null).ok, false);
});

test('D-M-03 capabilities: only the pinned Claude author and reviewer qualify; every other route is disabled with a reason', () => {
  assert.equal(CAPABILITIES['claude-code'].pin, '2.1.332');
  assert.deepEqual([CAPABILITIES['claude-code'].author, CAPABILITIES['claude-code'].reviewer], ['qualified', 'qualified']);
  assert.equal(CAPABILITIES.codex.author, 'disabled');
  assert.equal(CAPABILITIES.agy.author, 'disabled');
  for (const w of ['codex', 'agy', 'research', 'lead', 'integrator', 'web', 'mcp', 'plugins', 'publication', 'author-commands']) {
    assert.ok(DISABLED.some((d) => d.what === w && d.reason.length > 0), w);
  }
  const n = okEff(eff(pol({ agents: ['claude-code', 'codex'], routing: { ui: 'codex', docs: 'claude-code' } }), undefined, { ...ADMIT, verified: ['claude-code', 'codex'] }));
  assert.deepEqual(n.policy.agents, ['claude-code']);
  assert.deepEqual(n.policy.routing, { docs: 'claude-code' });
  assert.ok(n.disabled.some((d) => d.what === 'route:ui'));
});

test('agentFor: routed tags first, a route to a disabled agent disables the task, task.agent only when effective', () => {
  const n = okEff(eff(pol({ agents: ['claude-code', 'codex'], routing: { ui: 'codex', docs: 'claude-code' } }), undefined, { ...ADMIT, verified: ['claude-code', 'codex'] }));
  assert.deepEqual(agentFor(task({ tags: ['docs'] }), n.policy), { agent: 'claude-code' });
  assert.ok('disabled' in agentFor(task({ tags: ['ui'] }), { ...n.policy, routing: { ui: 'codex' } }));
  assert.deepEqual(agentFor(task(), n.policy), { agent: 'claude-code' });
  assert.ok('disabled' in agentFor(task({ agent: 'codex' }), n.policy));
  assert.deepEqual(agentFor(task({ tags: ['constructor'] }), n.policy), { agent: 'claude-code' }, 'code review L2: own routes only');
});

test('effectiveChecks: task checks plus every required check, deduplicated; a task can never drop one', () => {
  const lint = { executable: 'npm', args: ['run', 'lint'], cwd: '.', timeoutSec: 120 };
  const p = pol({ requiredChecks: [lint] });
  assert.deepEqual(effectiveChecks(task(), p).map((c) => c.args.join(' ')), ['test', 'run lint']);
  assert.equal(effectiveChecks(task({ checks: [lint] }), p).length, 1);
  assert.equal(effectiveChecks(task({ checks: [] }), p).length, 1);
});

test('tierFor: size, files, binary, unmeasurable, modes, sensitive (any depth, case, renames), tests, declared large, security state', () => {
  const p = pol({ sensitivePaths: ['infra/'] });
  const f = (o: Record<string, unknown> = {}) => ({ path: 'src/a.ts', added: 1, deleted: 0, mode: '100644', oldMode: '100644', ...o });
  const tier = (files: unknown[], o: Record<string, unknown> = {}) => tierFor({ files, declared: 'small', securityCheck: 'pass', ...o } as never, p, 'docs/missions/m1');
  assert.deepEqual(tier([f({ added: 150, deleted: 50 })]), { tier: 'small', reasons: [] });
  assert.ok(tier([f({ added: 150, deleted: 51 })]).reasons.includes('lines'));
  assert.equal(tier([1, 2, 3, 4, 5].map((i) => f({ path: `src/${i}.ts` }))).tier, 'small');
  assert.ok(tier([1, 2, 3, 4, 5, 6].map((i) => f({ path: `src/${i}.ts` }))).reasons.includes('files'));
  assert.ok(tier([f({ binary: true })]).reasons.includes('binary'));
  assert.ok(tier([f({ added: null })]).reasons.includes('unmeasurable'));
  assert.ok(tier([f({ path: '../x' })]).reasons.includes('unmeasurable'));
  assert.ok(tier([f({ mode: '100755' })]).reasons.includes('mode'), 'chmod');
  assert.ok(tier([f({ mode: '120000', oldMode: null })]).reasons.includes('mode'), 'new symlink');
  assert.ok(tier([f({ mode: '160000' })]).reasons.includes('mode'), 'gitlink');
  for (const path of ['.github/workflows/ci.yml', 'pkg/a/package.json', 'apps/web/pnpm-lock.yaml', 'svc/.ENV.local', 'py/requirements-dev.txt', 'x/.gitattributes',
    'Cargo.lock', 'infra/main.tf', '.GitHub/x.yml', 'docs/missions/m1/plan.md', 'tools/pyproject.toml', 'a/build.gradle.kts']) {
    assert.ok(tier([f({ path })]).reasons.includes('sensitive'), path);
  }
  assert.ok(tier([f({ path: 'docs/ci.yml', oldPath: '.github/workflows/ci.yml' })]).reasons.includes('sensitive'), 'rename out of .github');
  assert.ok(tier([f({ path: 'src/a.test.ts', deleted: 3 })]).reasons.includes('test-weakened'));
  assert.ok(tier([f({ path: 'tests/test_a.py', removed: true, added: 0, deleted: 10 })]).reasons.includes('test-weakened'));
  assert.ok(tier([f({ path: 'x.ts.bak', oldPath: 'src/x.spec.ts', deleted: 0 })]).reasons.includes('test-weakened'), 'rename away from a test');
  assert.equal(tier([f({ path: 'src/a.test.ts', added: 5, deleted: 0 })]).tier, 'small', 'adding tests is fine');
  assert.ok(tier([f()], { declared: 'large' }).reasons.includes('declared'));
  assert.ok(tier([f()], { securityCheck: 'fail' }).reasons.includes('security'));
  assert.ok(tier([f()], { securityCheck: undefined }).reasons.includes('unmeasurable'), 'missing security state is large (review M10)');
  assert.ok(tier([f({ mode: undefined })]).reasons.includes('unmeasurable'));
  assert.ok(tier([f({ mode: null, oldMode: null })]).reasons.includes('unmeasurable'), 'code review L4');
  const p2 = pol({ sensitivePaths: ['infra'] });
  assert.ok(tierFor({ files: [f({ path: 'infra/main.tf' })], declared: 'small', securityCheck: 'pass' } as never, p2, 'docs/missions/m1').reasons.includes('sensitive'), 'code review L3: a path without "/" covers its subtree');
  for (const path of ['bun.lock', 'a/.yarnrc', 'tests/conftest.py', 'jest.config.js', 'vitest.config.ts', 'pytest.ini', '.mocharc.yml', 'Dockerfile.dev', '.gitlab/ci.yml',
    '.devcontainer/devcontainer.json', '.vscode/tasks.json', '.pre-commit-config.yaml']) {
    assert.ok(tier([f({ path })]).reasons.includes('sensitive'), `code review L5: ${path}`);
  }
  for (const path of ['karma.conf.js', 'Containerfile', 'docker-compose.yml', 'compose.yaml', 'Makefile', 'justfile', 'babel.config.js', '.babelrc', 'noxfile.py',
    'cypress.json', 'vitest.workspace.ts']) assert.ok(tier([f({ path })]).reasons.includes('sensitive'), `re-review L2: ${path}`);
  const p3 = pol({ requiredChecks: [{ executable: 'scripts/check.sh', args: [], cwd: '.', timeoutSec: 60 }] });
  assert.ok(tierFor({ files: [f({ path: 'scripts/check.sh' })], declared: 'small', securityCheck: 'pass' } as never, p3, 'docs/missions/m1').reasons.includes('sensitive'), 're-review L3: a required check script');
});
