// XAIBO-PROD-648 (V1M-T15c; design .handoff/v1m-t15c-design.md v2 F and review 1/3/5/10): the renderer asks for mission operations by run
// id only (parsed strictly in shared/ipc.ts); main owns the approve and resume confirmations: a native dialog that shows every bound
// policy field, the checks, the repo and slug (escaped, never cut), Cancel first and default, early clicks and post-Cancel repeats refused,
// one flow at a time, fresh facts at confirm, one retry for an unknown outcome. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMissionAsk } from '../../src/shared/ipc.ts';
import { approvalDialog, createApprovalFlow } from '../../src/main/missions/approve.ts';
import { GLOBAL } from '../helpers/mission-grant.ts';
import { CEILINGS } from '../../src/service/missions/ceilings.ts';

const RUN = 'run-0001';
const RLO = String.fromCodePoint(0x202e);
const summary = (o: Record<string, unknown> = {}) => ({
  slug: 'nav', repoKey: 'repo:synthetic', tasks: 2, may: ['Edit claimed files in task worktrees'], wont: ['Merge or publish anything'],
  limits: { workers: 1, wallMinutes: 120, tokens: 1000000, costUsd: 10, target: 'mission/nav', launchCapUsd: 2.5 }, managed: 'none', principals: { author: 1, reviewer: 1, check: 1 },
  checks: [{ executable: 'npm', args: ['test'], cwd: '.', timeoutSec: 600 }], pins: [{ name: 'npm', path: '/usr/local/bin/npm', sha: 'e'.repeat(64) }],
  policy: Object.entries(GLOBAL).map(([key, v]) => ({ key, value: JSON.stringify(v), changed: key === 'merge' })),
  questions: [{ id: 'q1', blocking: false, decision: 'default', text: 'use tabs' }],
  contracts: [{ role: 'author', digest: '111111111111', agent: 'claude-code', pin: '2.1.332' }],
  worktree: { root: '/opt/fixture/missions.noindex', base: 'a'.repeat(40), branchPrefix: 'mission/nav-tasks' },
  claims: { paths: 2 }, inputsDigest: 'c'.repeat(64), policyDigest: 'd'.repeat(64), expiresAt: 1_800_086_400_000, narrowed: [], disabled: [], ...o,
});

test('parseMissionAsk: exact keys, known ops, id-shaped run ids, bounded numbers; prototype keys, extras and oversized policies refused', () => {
  assert.deepEqual(parseMissionAsk({ op: 'view', runId: RUN }), { op: 'view', runId: RUN });
  assert.deepEqual(parseMissionAsk({ op: 'list', cursor: null, limit: 50 }), { op: 'list', cursor: null, limit: 50 });
  assert.deepEqual(parseMissionAsk({ op: 'tasks', runId: RUN, cursor: 0, limit: 10 }), { op: 'tasks', runId: RUN, cursor: 0, limit: 10 });
  assert.deepEqual(parseMissionAsk({ op: 'audit', runId: RUN, after: 7, limit: 10 }), { op: 'audit', runId: RUN, after: 7, limit: 10 });
  assert.deepEqual(parseMissionAsk({ op: 'artifact', runId: RUN, name: 'plan', offset: 0 }), { op: 'artifact', runId: RUN, name: 'plan', offset: 0 });
  for (const op of ['approve', 'resume', 'stop'] as const) assert.deepEqual(parseMissionAsk({ op, runId: RUN }), { op, runId: RUN });
  assert.deepEqual(parseMissionAsk({ op: 'autonomy' }), { op: 'autonomy' });
  assert.deepEqual(parseMissionAsk({ op: 'setAutonomy', policy: { preset: 'balanced' } }), { op: 'setAutonomy', policy: { preset: 'balanced' } });
  const bad: unknown[] = [null, 'view', [], { op: 'view' }, { op: 'view', runId: '' }, { op: 'view', runId: 'a b' }, { op: 'view', runId: 'x'.repeat(129) },
    { op: 'approve', runId: RUN, digest: 'e'.repeat(64) }, { op: 'approve', runId: RUN, facts: {} }, { op: 'stop', runId: RUN, extra: 1 }, { op: 'nope', runId: RUN },
    { op: 'list', cursor: -1, limit: 10 }, { op: 'list', cursor: null, limit: 0 }, { op: 'list', cursor: 1.5, limit: 10 }, { op: 'tasks', runId: RUN, cursor: 0, limit: 51 },
    { op: 'artifact', runId: RUN, name: 'report', offset: 0 }, { op: 'artifact', runId: RUN, name: 'prd', offset: -1 },
    JSON.parse('{"op":"view","runId":"run-1","__proto__":{"x":1}}'), { op: 'setAutonomy', policy: JSON.parse('{"__proto__":{"x":1}}') },
    { op: 'setAutonomy', policy: { big: 'x'.repeat(17 * 1024) } }, { op: 'setAutonomy' }];
  for (const b of bad) assert.equal(parseMissionAsk(b), null, JSON.stringify(b));
});

test('approvalDialog: Cancel first and default; repo, slug, limits, checks in the message; every policy key, questions, contracts and worktree in the detail; escaped; oversize refused, never cut (review 1, 5)', () => {
  const d = approvalDialog(summary({ slug: 'nav' + RLO + 'evil' }) as never);
  assert.ok(d);
  assert.deepEqual([d.buttons[0], d.defaultId, d.cancelId, d.type, d.noLink], ['Cancel', 0, 0, 'warning', true]);
  assert.equal(d.buttons[1], 'Approve run');
  assert.ok(d.message.includes('repo:synthetic') && d.message.includes('mission/nav') && d.message.includes('npm') && d.message.includes('"test"'));
  assert.ok(d.message.includes('\\u{202E}') && !d.message.includes(RLO), 'bidi controls shown as code points');
  for (const k of Object.keys(GLOBAL)) assert.ok(d.detail.includes(k + ':'), 'every policy key: ' + k);
  assert.ok(d.detail.includes('workers: 2') && !d.detail.includes('workers: "2"'), 'code review 3: escaped once, not re-quoted');
  assert.ok(d.detail.includes('merge: small-auto (changed from the preset)')); // GM-8: plain words;
  assert.ok(d.message.includes('~$2.5 per launch') && d.detail.includes('Managed settings: none') && d.detail.includes('Principals: 1 author, 1 reviewer, 1 check'));
  assert.ok(d.detail.includes('q1') && d.detail.includes('use tabs') && d.detail.includes('111111111111') && d.detail.includes('mission/nav-tasks'));
  assert.equal(approvalDialog(summary({ questions: Array.from({ length: 80 }, (_, i) => ({ id: 'q' + i, blocking: false, decision: 'answer', text: 'x'.repeat(200) })) }) as never), null);
});

function flowWorld(o: { offer?: unknown; approve?: unknown[]; confirm?: boolean | (() => Promise<boolean>); facts?: boolean; provisioned?: boolean; fast?: boolean } = {}) {
  const calls: string[] = [];
  let t = 0;
  const approves = [...(o.approve ?? [{ ok: true, grantDigest: 'e'.repeat(64) }])];
  const facts = { principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] }, contracts: { author: '1'.repeat(64), reviewer: '2'.repeat(64), check: '3'.repeat(64) }, managed: 'none', root: '/opt/fixture/missions.noindex' };
  let factsCalls = 0;
  const flow = createApprovalFlow({
    port: {
      approvalOffer: async (c: unknown) => { calls.push('offer:' + JSON.stringify(c)); return (o.offer ?? { ok: true, digest: 'e'.repeat(64), issuedAt: 5, summary: summary() }) as never; },
      approveRun: async (c: unknown) => { calls.push('approve:' + JSON.stringify(c)); const r = approves.shift(); if (r instanceof Error) throw r; return r as never; },
      resumeOffer: async (runId: string) => { calls.push('resumeOffer:' + runId); return { ok: true, grantDigest: 'f'.repeat(64), pauseReason: 'threshold' } as never; },
    },
    facts: () => { factsCalls++; return o.facts === false ? null : { ...facts, managed: factsCalls > 1 ? 'd'.repeat(64) : 'none' }; },
    confirm: async () => { calls.push('dialog'); t += o.fast ? 100 : 1000; return typeof o.confirm === 'function' ? o.confirm() : o.confirm ?? true; },
    now: () => t,
    uuid: () => 'uuid-1',
    runtime: { provisioned: o.provisioned ?? true, resume: async (runId: string, a: unknown) => { calls.push('resume:' + runId + ':' + JSON.stringify(a)); return { ok: true, value: [] } as never; } },
  } as never);
  return { flow, calls, advance: (ms: number) => { t += ms; } };
}

test('approve: offer, dialog, then approveRun with the run id, the offered digest and issue time, and FRESH facts; locked and unprovisioned never open a dialog', async () => {
  const w = flowWorld();
  assert.deepEqual(await w.flow.approve(RUN), { status: 'approved' });
  assert.equal(w.calls.length, 3);
  assert.ok(w.calls[0]!.startsWith('offer:') && w.calls[1] === 'dialog');
  const sent = JSON.parse(w.calls[2]!.slice('approve:'.length));
  assert.deepEqual([sent.runId, sent.digest, sent.issuedAt, sent.facts.managed], [RUN, 'e'.repeat(64), 5, 'd'.repeat(64)]);
  const l = flowWorld({ offer: { ok: false, locks: ['target-missing'] } });
  assert.deepEqual(await l.flow.approve(RUN), { status: 'locked', locks: ['target-missing'] });
  assert.ok(!l.calls.includes('dialog'));
  const u = flowWorld({ facts: false });
  assert.deepEqual(await u.flow.approve(RUN), { status: 'refused', code: 'unprovisioned' });
  assert.deepEqual(u.calls, []);
});

test('approve: Cancel and an early click send nothing; a repeat for the same run within the cooldown is refused (review 10); one flow at a time', async () => {
  const c = flowWorld({ confirm: false });
  assert.deepEqual(await c.flow.approve(RUN), { status: 'cancelled' });
  assert.ok(!c.calls.some((x) => x.startsWith('approve:')));
  assert.deepEqual(await c.flow.approve(RUN), { status: 'refused', code: 'cooldown' });
  c.advance(10_001);
  assert.equal((await c.flow.approve(RUN)).status, 'cancelled');
  const early = flowWorld({ fast: true });
  assert.deepEqual(await early.flow.approve(RUN), { status: 'cancelled' }, 'a click within 750 ms counts as Cancel');
  assert.ok(!early.calls.some((x) => x.startsWith('approve:')));
  let release: (v: boolean) => void = () => {};
  const busy = flowWorld({ confirm: () => new Promise<boolean>((r) => { release = r; }) });
  const first = busy.flow.approve(RUN);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(await busy.flow.approve('run-0002'), { status: 'refused', code: 'busy' });
  release(true);
  assert.equal((await first).status, 'approved');
});

test('approve: an unknown outcome retries approveRun once (duplicate -> approved, changed -> refused); two timeouts -> unknown (review 3)', async () => {
  const a = flowWorld({ approve: [new Error('timeout'), { ok: true, grantDigest: 'e'.repeat(64), duplicate: true }] });
  assert.deepEqual(await a.flow.approve(RUN), { status: 'approved' });
  assert.equal(a.calls.filter((x) => x.startsWith('approve:')).length, 2);
  const b = flowWorld({ approve: [new Error('restart'), { ok: false, code: 'changed' }] });
  assert.deepEqual(await b.flow.approve(RUN), { status: 'refused', code: 'changed' });
  const c = flowWorld({ approve: [new Error('timeout'), new Error('timeout')] });
  assert.deepEqual(await c.flow.approve(RUN), { status: 'unknown' });
});

test('resume: unprovisioned refuses before any dialog (review 10); otherwise a dialog, then the runtime resume with a fresh approval id bound to the grant digest', async () => {
  const u = flowWorld({ provisioned: false });
  assert.deepEqual(await u.flow.resume(RUN), { status: 'refused', code: 'unprovisioned' });
  assert.deepEqual(u.calls, []);
  const w = flowWorld();
  assert.deepEqual(await w.flow.resume(RUN), { status: 'resumed' });
  assert.deepEqual(w.calls, ['resumeOffer:' + RUN, 'dialog', 'resume:' + RUN + ':' + JSON.stringify({ approvalId: 'uuid-1', grantDigest: 'f'.repeat(64) })]);
  const c = flowWorld({ confirm: false });
  assert.deepEqual(await c.flow.resume(RUN), { status: 'cancelled' });
  assert.ok(!c.calls.some((x) => x.startsWith('resume:')));
});

test('parseMissionAsk intake ops (V1M-T15d): a slug only for open (no path field, <= 58), uuid intake ids, bounded answers, no digest on approve', () => {
  const I = '00000000-0000-4000-8000-000000000001';
  assert.deepEqual(parseMissionAsk({ op: 'intakeOpen', slug: 'nav' }), { op: 'intakeOpen', slug: 'nav' });
  assert.deepEqual(parseMissionAsk({ op: 'intakeReview', intakeId: I }), { op: 'intakeReview', intakeId: I });
  assert.deepEqual(parseMissionAsk({ op: 'intakeQuestions', intakeId: I, cursor: 25 }), { op: 'intakeQuestions', intakeId: I, cursor: 25 });
  assert.deepEqual(parseMissionAsk({ op: 'intakeText', intakeId: I, name: 'tasks', offset: 0 }), { op: 'intakeText', intakeId: I, name: 'tasks', offset: 0 });
  assert.deepEqual(parseMissionAsk({ op: 'intakeAnswer', intakeId: I, questionId: 'q1', text: 'Spaces' }), { op: 'intakeAnswer', intakeId: I, questionId: 'q1', text: 'Spaces' });
  assert.deepEqual(parseMissionAsk({ op: 'intakeDefault', intakeId: I, questionId: 'q1' }), { op: 'intakeDefault', intakeId: I, questionId: 'q1' });
  assert.deepEqual(parseMissionAsk({ op: 'intakeApprove', intakeId: I }), { op: 'intakeApprove', intakeId: I });
  assert.deepEqual(parseMissionAsk({ op: 'intakeClose', intakeId: I }), { op: 'intakeClose', intakeId: I });
  const bad: unknown[] = [{ op: 'intakeOpen', slug: 'nav', path: '/opt/repo' }, { op: 'intakeOpen', slug: 'a'.repeat(59) }, { op: 'intakeOpen', slug: 'Nav' }, { op: 'intakeOpen' },
    { op: 'intakeReview', intakeId: 'not-a-uuid' }, { op: 'intakeApprove', intakeId: I, reviewedDigest: 'e'.repeat(64) }, { op: 'intakeAnswer', intakeId: I, questionId: 'q1', text: '' },
    { op: 'intakeAnswer', intakeId: I, questionId: 'q1', text: 'x'.repeat(2001) }, { op: 'intakeAnswer', intakeId: I, questionId: 'a b', text: 'x' }, { op: 'intakeText', intakeId: I, name: 'report', offset: 0 },
    { op: 'intakeQuestions', intakeId: I, cursor: -1 }, { op: 'intakeClose', intakeId: I, extra: true }];
  for (const b of bad) assert.equal(parseMissionAsk(b), null, JSON.stringify(b));
});

test('parseMissionAsk setup ops (V1M-T15e): no arguments, nothing else accepted', () => {
  for (const op of ['missionSetup', 'missionSetupBaseline', 'missionSetupRecheck'] as const) {
    assert.deepEqual(parseMissionAsk({ op }), { op });
    assert.equal(parseMissionAsk({ op, labels: ['com.apple.x'] }), null);
  }
});


test('XAIBO-PROD-651 (V1M-T15f): parseMissionAsk missionChecks takes a run id only', () => {
  assert.deepEqual(parseMissionAsk({ op: 'missionChecks', runId: RUN }), { op: 'missionChecks', runId: RUN });
  for (const bad of [{ op: 'missionChecks' }, { op: 'missionChecks', runId: RUN, checks: [] }, { op: 'missionChecks', runId: 'a b' }]) assert.equal(parseMissionAsk(bad), null, JSON.stringify(bad));
});

test('XAIBO-PROD-651 security review L2: approvalDialog shows each check executable with its pinned path and hash', () => {
  const d = approvalDialog(summary() as never)!;
  assert.ok(d.detail.includes('Check executables:\n  "npm" -> "/usr/local/bin/npm" ' + 'e'.repeat(12)), d.detail);
});

// XAIBO-PROD-657 (V1M-T16b; .handoff/v1m-t16b-design.md v2): the read-only approval preview behind the approval sheet. A run id only;
// never a dialog, a grant or a cooldown; the offer digest and issue time never leave main; one preview at a time (design review 1);
// lock lists filtered and capped (review 6); pins cut to 12 (review 10); approve refuses 'changed' when the previewed offer moved (review 2).
function previewWorld(o: { facts?: boolean; offer?: () => unknown } = {}) {
  const calls: string[] = [];
  let t = 0;
  let current: unknown = { ok: true, digest: 'e'.repeat(64), issuedAt: 5, summary: summary() };
  const flow = createApprovalFlow({
    port: {
      approvalOffer: async () => { calls.push('offer'); return (o.offer ? o.offer() : current) as never; },
      approveRun: async () => { calls.push('approveRun'); return { ok: true, grantDigest: 'e'.repeat(64) } as never; },
      resumeOffer: async () => { calls.push('resumeOffer'); return { ok: false, code: 'not-paused' } as never; },
    },
    facts: () => (o.facts === false ? null : { principals: { author: ['xaibo-author-1'], reviewer: ['xaibo-reviewer-1'], check: ['xaibo-check-1'] }, contracts: { author: '1'.repeat(64), reviewer: '2'.repeat(64), check: '3'.repeat(64) }, managed: 'none', root: '/opt/fixture/missions.noindex' }),
    confirm: async () => { calls.push('dialog'); t += 1000; return true; },
    now: () => t, uuid: () => 'uuid-1',
    runtime: { provisioned: true, resume: async () => ({ ok: true }) as never },
  } as never);
  return { flow, calls, set: (x: unknown) => { current = x; } };
}

test('XAIBO-PROD-657: parseMissionAsk approvalPreview takes a run id only', () => {
  assert.deepEqual(parseMissionAsk({ op: 'approvalPreview', runId: RUN }), { op: 'approvalPreview', runId: RUN });
  for (const bad of [{ op: 'approvalPreview' }, { op: 'approvalPreview', runId: RUN, digest: 'e'.repeat(64) }, { op: 'approvalPreview', runId: 'a b' }]) assert.equal(parseMissionAsk(bad), null, JSON.stringify(bad));
});

test('XAIBO-PROD-657: preview returns the summary without the offer digest or issue time; never a dialog, approveRun or cooldown', async () => {
  const w = previewWorld();
  const r = await w.flow.preview(RUN) as { status: string; value: { summary: { pins: { sha: string }[]; slug: string } } };
  assert.equal(r.status, 'ok');
  assert.equal(r.value.summary.slug, 'nav');
  const json = JSON.stringify(r);
  assert.ok(!json.includes('issuedAt') && !json.includes('e'.repeat(64)), json);
  assert.deepEqual(Object.keys(r.value), ['summary'], 'the offer digest never leaves main');
  assert.equal(r.value.summary.pins[0]!.sha, 'e'.repeat(12));
  assert.deepEqual(w.calls, ['offer']);
  assert.equal((await w.flow.approve(RUN)).status, 'approved', 'a preview sets no cooldown and holds no lock');
  const u = previewWorld({ facts: false });
  assert.deepEqual(await u.flow.preview(RUN), { status: 'refused', code: 'unprovisioned' });
  assert.deepEqual(u.calls, []);
});

test('XAIBO-PROD-657: preview locks are filtered and capped; refusals pass their code; oversize is refused like the native dialog', async () => {
  const l = previewWorld({ offer: () => ({ ok: false, locks: ['target-missing', 'BAD LOCK', 7, 'widening:merge', ...Array.from({ length: 80 }, () => 'template')] }) });
  const r = await l.flow.preview(RUN) as { status: string; locks: string[] };
  assert.equal(r.status, 'locked');
  assert.deepEqual(r.locks.slice(0, 2), ['target-missing', 'widening:merge']);
  assert.ok(r.locks.length <= 64);
  assert.deepEqual(await previewWorld({ offer: () => ({ ok: false, code: 'not-draft' }) }).flow.preview(RUN), { status: 'refused', code: 'not-draft' });
  const big = summary({ questions: Array.from({ length: 80 }, (_, i) => ({ id: 'q' + i, blocking: false, decision: 'answer', text: 'x'.repeat(200) })) });
  assert.deepEqual(await previewWorld({ offer: () => ({ ok: true, digest: 'e'.repeat(64), issuedAt: 5, summary: big }) }).flow.preview(RUN), { status: 'refused', code: 'oversize' });
  const a = previewWorld({ offer: () => ({ ok: false, locks: ['ok-lock', 'BAD LOCK'] }) });
  assert.deepEqual(await a.flow.approve(RUN), { status: 'locked', locks: ['ok-lock'] }, 'approve filters locks too');
});

test('ceiling approvalLocks: a refused approval lists the first 64 locks and stays refused (D-M-33 item 5)', async () => {
  const many = Array.from({ length: CEILINGS.approvalLocks.max + 16 }, () => 'template');
  const p = await previewWorld({ offer: () => ({ ok: false, locks: many }) }).flow.preview(RUN) as { status: string; locks: string[] };
  assert.equal(p.status, 'locked');
  assert.equal(p.locks.length, CEILINGS.approvalLocks.max);
  const a = await previewWorld({ offer: () => ({ ok: false, locks: many }) }).flow.approve(RUN) as { status: string; locks: string[] };
  assert.equal(a.status, 'locked');
  assert.equal(a.locks.length, CEILINGS.approvalLocks.max);
});

test('XAIBO-PROD-657 (design review 1, security review 2/5): one preview at a time; the same run shares the pending preview, another run is busy; a reply is reused for 1 s', async () => {
  let release: (v: unknown) => void = () => {};
  let offers = 0;
  const w = previewWorld({ offer: () => { offers++; return new Promise((r) => { release = r; }); } });
  const first = w.flow.preview(RUN);
  await new Promise((r) => setTimeout(r, 5));
  const again = w.flow.preview(RUN);
  assert.deepEqual(await w.flow.preview('run-0002'), { status: 'refused', code: 'busy' });
  release({ ok: false, code: 'not-draft' });
  assert.deepEqual(await first, { status: 'refused', code: 'not-draft' });
  assert.deepEqual(await again, { status: 'refused', code: 'not-draft' }, 'the same run shares the pending preview');
  assert.equal(offers, 1);
  const c = previewWorld();
  await c.flow.preview(RUN);
  await c.flow.preview(RUN);
  assert.deepEqual(c.calls, ['offer'], 'a reply under 1 s old is reused');
});

test('XAIBO-PROD-657 (security review 3): the preview reply carries no expiry (the issue time is derivable from it)', async () => {
  const r = await previewWorld().flow.preview(RUN) as { value: { summary: Record<string, unknown> } };
  assert.ok(!Object.hasOwn(r.value.summary, 'expiresAt'));
});

test('XAIBO-PROD-657 (design review 2): approve refuses changed, before any dialog, when the previewed offer moved; an equal offer (other expiry) proceeds', async () => {
  const w = previewWorld();
  assert.equal((await w.flow.preview(RUN)).status, 'ok');
  w.set({ ok: true, digest: 'f'.repeat(64), issuedAt: 9, summary: summary({ tasks: 3 }) });
  assert.deepEqual(await w.flow.approve(RUN), { status: 'refused', code: 'changed' });
  assert.ok(!w.calls.includes('dialog') && !w.calls.includes('approveRun'));
  const same = previewWorld();
  assert.equal((await same.flow.preview(RUN)).status, 'ok');
  same.set({ ok: true, digest: 'f'.repeat(64), issuedAt: 9, summary: summary({ expiresAt: 1_900_000_000_000 }) });
  assert.deepEqual(await same.flow.approve(RUN), { status: 'approved' });
});

test('XAIBO-PROD-657 (re-review N3): only an ok preview is reused, and an approve refused changed drops it, so the sheet reloads fresh details', async () => {
  let offers = 0;
  const f = previewWorld({ offer: () => { offers++; return { ok: false, code: 'not-draft' }; } });
  await f.flow.preview(RUN);
  await f.flow.preview(RUN);
  assert.equal(offers, 2, 'a refusal is not reused');
  const w = previewWorld();
  await w.flow.preview(RUN);
  w.set({ ok: true, digest: 'f'.repeat(64), issuedAt: 9, summary: summary({ tasks: 3 }) });
  assert.deepEqual(await w.flow.approve(RUN), { status: 'refused', code: 'changed' });
  const again = await w.flow.preview(RUN) as { value: { summary: { tasks: number } } };
  assert.equal(again.value.summary.tasks, 3, 'the reload reads the new offer');
  assert.equal((await w.flow.approve(RUN)).status, 'approved', 'the reviewed offer now matches');
});

// Gate M second review (XAIBO-PROD-686): the native consent's policy lines are plain words for the real policy shape (objects, arrays)
test('GM-8: approvalDialog shows every policy value in plain words: no braces, brackets or JSON quotes', () => {
  const d = approvalDialog(summary() as never)!;
  const policy = d.detail.slice(d.detail.indexOf('Policy:'), d.detail.indexOf('Questions:'));
  assert.ok(policy.split('\n').length > 5, policy);
  assert.doesNotMatch(policy, /[{}[\]]|":/, policy);
});
