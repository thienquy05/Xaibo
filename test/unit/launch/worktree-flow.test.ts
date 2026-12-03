// XAIBO-PROD-702 (V1A-T09; design .handoff/v1a-t09-t10-design.md Part A, review fixes H1, M6, M7, M8, M9, L7): main's worktree
// routing behind the renderer's launch asks. Main mints every command and preview id (L7) and keeps previews single use with the
// digest the service routed (the renderer only echoes it). One creation at a time, GAP_MS apart, COOLDOWN_MS after a refusal; one
// options/preview/measure job at a time (M8). The picked parent stays in main under one slot id. Creation, and any hard or
// symbolic link selection, is confirmed in a main-owned native sheet (M7), never a launch grant. Removal is confirmed in a native
// sheet built from the routed service reply (M6), refused while a live embedded terminal is inside the worktree, checked again
// just before the removal is forwarded (H1). A cwd inside a pending, partial or unknown worktree blocks launch (M9).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from '../../helpers/tmp.ts';
import { q } from '../../../src/main/grants.ts';
import { COOLDOWN_MS, GAP_MS, launchFlow } from '../../../src/main/launch/flow.ts';
import { worktreeFlow, type WorktreeDialog } from '../../../src/main/launch/worktree.ts';
import { parseWorktreeAsk, type LaunchAgentInfo } from '../../../src/shared/ipc.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const D1 = 'a'.repeat(64), D2 = 'b'.repeat(64), DR = 'c'.repeat(64);
type Cmd = Record<string, unknown> & { id: string; op: string };

function world(over: Partial<{ confirm: boolean; clickMs: number; pick: string | null; create: unknown; removal: unknown; rows: unknown[] }> = {}) {
  const root = realpathSync(tempDir('xwtflow-'));
  const parent = path.join(root, 'parent'); mkdirSync(parent);
  const destination = path.join(root, 'proj-feat');
  const sent: Cmd[] = [], dialogs: WorktreeDialog[] = [], logs: string[] = [];
  let mono = 0, ids = 0, ptys: string[] = [], hold: Promise<void> | null = null;
  const replies: Record<string, (c: Cmd) => unknown> = {
    options: () => ({ available: true, branches: ['main'], defaultBranchName: 'xaibo/wt-1', defaultFolder: 'proj-xaibo-wt-1' }),
    preview: (c) => ({ status: 'ok', previewId: c.previewId, digest: D1, repo: { key: path.join(root, 'proj', '.git'), top: path.join(root, 'proj') },
      base: { ref: 'HEAD', oid: '1'.repeat(40) }, destination, branch: 'feat', writes: [], setup: [], candidates: { total: 0, complete: true, items: [] }, selections: [] }),
    measure: (c) => ({ status: 'ok', previewId: c.newPreviewId, digest: D2, destination, branch: 'feat', authorizes: true, totals: { bytes: 30, entries: 3 },
      selections: (c.selections as { rel: string; policy: string }[]).map((s) => ({ ...s, bytes: 10, entries: 1, state: 'measured', reason: null, fallback: null })) }),
    create: () => over.create ?? { status: 'created', worktreeId: 'w1', cwd: destination },
    removalPreview: (c) => over.removal ?? ({ status: 'ok', removalId: c.removalId, digest: DR, directory: destination, checkoutFiles: 2, deletions: ['secret.env'], links: [], branch: 'feat' }),
    remove: () => ({ status: 'removed' }),
    list: () => over.rows ?? [],
  };
  const flow = worktreeFlow({
    send: async (c) => { sent.push(c as Cmd); if (hold) await hold; return replies[(c as Cmd).op]!(c as Cmd); },
    uuid: () => `00000000-0000-4000-8000-${(++ids).toString(16).padStart(12, '0')}`,
    mono: () => mono,
    confirm: async (d) => { dialogs.push(d); mono += over.clickMs ?? 1_000; return over.confirm ?? true; },
    pickFolder: async () => (over.pick === undefined ? parent : over.pick),
    ptyCwds: () => ptys,
    log: (event: string, fields?: Record<string, unknown>) => { logs.push(JSON.stringify({ event, fields })); },
  } as Parameters<typeof worktreeFlow>[0]);
  let release = () => {};
  return { flow, sent, dialogs, logs, root, parent, destination, ops: () => sent.map((c) => c.op), tick: (ms: number) => { mono += ms; }, setPtys: (p: string[]) => { ptys = p; },
    hold: () => { hold = new Promise((r) => { release = () => { hold = null; r(); }; }); }, release: () => release() };
}
const ask = { cwd: '/tmp/xaibo-fixture/proj', base: 'HEAD', branch: 'feat', folder: 'proj-feat', parentId: null };
const ok = <T extends { status: string }>(r: T) => { assert.equal(r.status, 'ok', JSON.stringify(r)); return r as Extract<T, { status: 'ok' }>; };

test('single-use preview: main mints the preview and command ids; a second create, an unknown or an expired id is refused without a send', async () => {
  const w = world();
  const p = ok(await w.flow.preview(ask)) as { previewId: string; digest: string };
  assert.match(p.previewId, UUID);
  assert.equal(w.sent[0]!.previewId, p.previewId, 'the service holds it under the id main minted');
  assert.match(w.sent[0]!.id, UUID);
  assert.notEqual(w.sent[0]!.id, p.previewId);
  assert.equal((await w.flow.create({ previewId: p.previewId, digest: D1 })).status, 'created');
  w.tick(GAP_MS);
  assert.deepEqual(await w.flow.create({ previewId: p.previewId, digest: D1 }), { status: 'refused', code: 'expired' });
  assert.deepEqual(await w.flow.create({ previewId: '00000000-0000-4000-8000-00000000ffff', digest: D1 }), { status: 'refused', code: 'expired' });
  const old = ok(await w.flow.preview(ask)) as { previewId: string };
  w.tick(10 * 60_000 + 1);
  assert.deepEqual(await w.flow.create({ previewId: old.previewId, digest: D1 }), { status: 'refused', code: 'expired' });
  assert.deepEqual(w.ops(), ['preview', 'create', 'preview']);
});

test('digest echo: a create whose digest is not the one main routed is refused changed and sends nothing; the forwarded create carries it', async () => {
  const w = world();
  const p = ok(await w.flow.preview(ask)) as { previewId: string };
  assert.deepEqual(await w.flow.create({ previewId: p.previewId, digest: D2 }), { status: 'refused', code: 'changed' });
  assert.deepEqual(w.ops(), ['preview']);
  w.tick(GAP_MS); // review L-4: previews are GAP_MS apart
  const p2 = ok(await w.flow.preview(ask)) as { previewId: string };
  await w.flow.create({ previewId: p2.previewId, digest: D1 });
  const c = w.sent.at(-1)!;
  assert.deepEqual([c.op, c.previewId, c.digest], ['create', p2.previewId, D1]);
  assert.match(c.id, UUID);
});

test('busy, gap and cooldown: one creation in flight, GAP_MS between creations, COOLDOWN_MS after a cancelled sheet or a refusal', async () => {
  const w = world();
  const a = ok(await w.flow.preview(ask)) as { previewId: string };
  w.tick(GAP_MS); // review L-4
  const b = ok(await w.flow.preview({ ...ask, branch: 'feat2', folder: 'proj-feat2' })) as { previewId: string };
  w.hold();
  const first = w.flow.create({ previewId: a.previewId, digest: D1 });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await w.flow.create({ previewId: b.previewId, digest: D1 }), { status: 'refused', code: 'busy' }, 'one in flight; the preview is kept');
  w.release();
  assert.equal((await first).status, 'created');
  assert.deepEqual(await w.flow.create({ previewId: b.previewId, digest: D1 }), { status: 'refused', code: 'busy' }, 'within GAP_MS');
  w.tick(GAP_MS);
  assert.equal((await w.flow.create({ previewId: b.previewId, digest: D1 })).status, 'created');

  const c = world({ confirm: false });
  const p = ok(await c.flow.preview(ask)) as { previewId: string };
  assert.deepEqual(await c.flow.create({ previewId: p.previewId, digest: D1 }), { status: 'refused', code: 'cancelled' });
  c.tick(GAP_MS); // review L-4 (still inside the cooldown below)
  const p2 = ok(await c.flow.preview(ask)) as { previewId: string };
  c.tick(GAP_MS);
  assert.deepEqual(await c.flow.create({ previewId: p2.previewId, digest: D1 }), { status: 'refused', code: 'busy' }, 'cooldown after a cancel');
  c.tick(COOLDOWN_MS);
  assert.deepEqual(await c.flow.create({ previewId: p2.previewId, digest: D1 }), { status: 'refused', code: 'cancelled' }, 'the sheet opens again after the cooldown');
  assert.ok(!c.ops().includes('create'), 'a cancelled sheet sends nothing');

  const r = world({ create: { status: 'refused', code: 'branch-exists' } });
  const rp = ok(await r.flow.preview(ask)) as { previewId: string };
  assert.deepEqual(await r.flow.create({ previewId: rp.previewId, digest: D1 }), { status: 'refused', code: 'branch-exists' });
  r.tick(GAP_MS); // review L-4 (still inside the cooldown below)
  const rp2 = ok(await r.flow.preview(ask)) as { previewId: string };
  r.tick(GAP_MS);
  assert.deepEqual(await r.flow.create({ previewId: rp2.previewId, digest: D1 }), { status: 'refused', code: 'busy' }, 'cooldown after a service refusal');
});

test('M8: one options, preview or measure job at a time; a concurrent second ask is busy and is not forwarded', async () => {
  const w = world();
  const p = ok(await w.flow.preview(ask)) as { previewId: string };
  w.tick(GAP_MS); // review L-4
  w.hold();
  const m = w.flow.measure({ previewId: p.previewId, selections: [{ rel: 'secret.env', policy: 'copy' }] });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(await w.flow.measure({ previewId: p.previewId, selections: [{ rel: 'secret.env', policy: 'copy' }] }), { status: 'refused', code: 'busy' });
  assert.deepEqual(await w.flow.preview(ask), { status: 'refused', code: 'busy' });
  assert.deepEqual(await w.flow.options({ cwd: ask.cwd }), { status: 'refused', code: 'busy' });
  w.release();
  const mr = ok(await m) as { previewId: string; digest: string };
  assert.notEqual(mr.previewId, p.previewId, 'a measurement is a new preview with a new main-minted id');
  assert.match(mr.previewId, UUID);
  assert.equal(w.sent.at(-1)!.newPreviewId, mr.previewId);
  assert.deepEqual(w.ops(), ['preview', 'measure']);
});

test('picker slot: the realpath stays in main under one parent id; a newer pick replaces it; the renderer never sends a raw parent', async () => {
  const w = world();
  const a = await w.flow.pickParent();
  assert.equal(a.status, 'ok');
  const id1 = (a as { parentId: string }).parentId;
  assert.match(id1, UUID);
  await w.flow.preview({ ...ask, parentId: id1 });
  assert.equal(w.sent.at(-1)!.parent, w.parent, "the service gets main's realpath");
  const b = await w.flow.pickParent();
  const id2 = (b as { parentId: string }).parentId;
  assert.notEqual(id2, id1);
  const n = w.sent.length;
  w.tick(GAP_MS); // review L-4
  assert.deepEqual(await w.flow.preview({ ...ask, parentId: id1 }), { status: 'refused', code: 'parent' }, 'one slot: the older id is gone');
  assert.equal(w.sent.length, n);
  w.tick(GAP_MS); // review L-4
  await w.flow.preview(ask);
  assert.equal(w.sent.at(-1)!.parent, null, 'no picked parent: the service uses the sibling of the repository');
  assert.deepEqual(await world({ pick: null }).flow.pickParent(), { status: 'cancelled' });
  const good = { op: 'preview', cwd: '/tmp/xaibo-fixture/proj', base: 'HEAD', branch: 'feat', folder: 'proj-feat', parentId: null };
  assert.deepEqual(parseWorktreeAsk(good), good);
  assert.equal(parseWorktreeAsk({ ...good, parent: '/tmp/xaibo-fixture' }), null, 'a raw destination parent is refused');
  assert.equal(parseWorktreeAsk({ ...good, extra: 1 }), null, 'unknown keys are refused');
});

test('L7: command ids are main-minted 128-bit randoms, all distinct; an ask that carries its own id or preview id is refused by the parser', async () => {
  const w = world();
  const p = ok(await w.flow.preview(ask)) as { previewId: string };
  w.tick(GAP_MS); // review L-4
  await w.flow.measure({ previewId: p.previewId, selections: [{ rel: 'secret.env', policy: 'copy' }] });
  await w.flow.list();
  assert.ok(w.sent.every((c) => UUID.test(c.id)));
  assert.equal(new Set(w.sent.map((c) => c.id)).size, w.sent.length);
  assert.equal(parseWorktreeAsk({ op: 'list', id: '00000000-0000-4000-8000-000000000001' }), null);
  assert.equal(parseWorktreeAsk({ op: 'preview', cwd: '/tmp/xaibo-fixture/proj', base: 'HEAD', branch: 'feat', folder: 'proj-feat', parentId: null, previewId: 'x' }), null);
  assert.equal(parseWorktreeAsk({ op: 'remove', removalId: '00000000-0000-4000-8000-000000000001', digest: DR, directory: '/tmp/xaibo-fixture/evil' }), null);
});

test('no grant dialog in the create path; M7: creation is confirmed in a main-owned Cancel-default sheet naming destination, branch and any links', async () => {
  const w = world();
  const p = ok(await w.flow.preview(ask)) as { previewId: string };
  assert.equal((await w.flow.create({ previewId: p.previewId, digest: D1 })).status, 'created');
  assert.equal(w.dialogs.length, 1);
  const d = w.dialogs[0]!;
  assert.deepEqual([d.type, d.title, d.buttons, d.defaultId, d.cancelId], ['warning', 'Create worktree', ['Cancel', 'Create worktree'], 0, 0]);
  assert.ok(d.detail.includes(q(w.destination)) && d.detail.includes(q('feat')), d.detail);
  assert.doesNotMatch(d.detail, /Hard link|Symbolic link/);
  assert.ok(w.dialogs.every((x) => !/grant/i.test(x.title)), 'creation consent is never a launch grant');

  const l = world();
  const lp = ok(await l.flow.preview(ask)) as { previewId: string };
  l.tick(GAP_MS); // review L-4
  const m = ok(await l.flow.measure({ previewId: lp.previewId, selections: [{ rel: 'secret.env', policy: 'hardlink' }, { rel: 'cache', policy: 'symlink' }, { rel: 'x.log', policy: 'copy' }] })) as { previewId: string };
  l.tick(GAP_MS);
  await l.flow.create({ previewId: m.previewId, digest: D2 });
  const ld = l.dialogs[0]!.detail;
  assert.match(ld, /Hard links: 1/);
  assert.match(ld, /Shared contents: edits affect the source/);
  assert.match(ld, /Symbolic links: 1/);
  assert.match(ld, /Depends on the source path/);

  const quick = world({ clickMs: 100 });
  const qp = ok(await quick.flow.preview(ask)) as { previewId: string };
  assert.deepEqual(await quick.flow.create({ previewId: qp.previewId, digest: D1 }), { status: 'refused', code: 'cancelled' }, 'a click within the guard counts as Cancel');
  assert.ok(!quick.ops().includes('create'));
});

test('M6: the removal sheet is built in main from the routed reply; a digest main did not route is refused and nothing is sent', async () => {
  const w = world();
  const r = ok(await w.flow.removalPreview({ worktreeId: 'w1' })) as { removalId: string; digest: string };
  assert.match(r.removalId, UUID);
  assert.equal(w.sent[0]!.removalId, r.removalId);
  assert.deepEqual(await w.flow.remove({ removalId: r.removalId, digest: D1 }), { status: 'refused', code: 'changed' });
  assert.deepEqual(w.ops(), ['removalPreview']);
  const r2 = ok(await w.flow.removalPreview({ worktreeId: 'w1' })) as { removalId: string };
  assert.deepEqual(await w.flow.remove({ removalId: r2.removalId, digest: DR }), { status: 'removed' });
  const d = w.dialogs.at(-1)!;
  assert.deepEqual([d.type, d.title, d.buttons, d.defaultId, d.cancelId], ['warning', 'Remove worktree', ['Cancel', 'Remove worktree'], 0, 0]);
  assert.ok(d.detail.includes(q(w.destination)), d.detail);
  assert.match(d.detail, /Branch retained/);
  assert.ok(d.detail.includes(q('feat')));
  assert.match(d.detail, /Checkout files: 2/);
  assert.match(d.detail, /Ignored or copied files: 1/);
  const sent = w.sent.at(-1)!;
  assert.deepEqual([sent.op, sent.removalId, sent.digest], ['remove', r2.removalId, DR]);
  assert.deepEqual(await w.flow.remove({ removalId: r2.removalId, digest: DR }), { status: 'refused', code: 'expired' }, 'single use');
  const c = world({ confirm: false });
  const cr = ok(await c.flow.removalPreview({ worktreeId: 'w1' })) as { removalId: string };
  assert.deepEqual(await c.flow.remove({ removalId: cr.removalId, digest: DR }), { status: 'refused', code: 'cancelled' });
  assert.deepEqual(c.ops(), ['removalPreview']);
});

test('H1: a live embedded terminal inside the worktree refuses the removal preview and, checked again after the sheet, the removal itself', async () => {
  const w = world();
  w.setPtys([path.join(w.destination, 'sub')]);
  assert.deepEqual(await w.flow.removalPreview({ worktreeId: 'w1' }), { status: 'refused', code: 'in-use' });
  w.setPtys([w.root, path.join(w.root, 'proj-feat-other')]);
  const r = ok(await w.flow.removalPreview({ worktreeId: 'w1' })) as { removalId: string };
  w.setPtys([w.destination]);
  assert.deepEqual(await w.flow.remove({ removalId: r.removalId, digest: DR }), { status: 'refused', code: 'in-use' });
  assert.ok(!w.ops().includes('remove'));
});

test('M9: a cwd inside a pending (outcome unknown), partial or removing worktree blocks launch; a created one does not', async () => {
  const root = realpathSync(tempDir('xwtblock-'));
  const wt = (s: string) => ({ id: s, path: path.join(root, s), branch: s, state: s });
  for (const s of ['pending', 'partial', 'removing', 'created', 'failed']) mkdirSync(path.join(root, s));
  const w = world({ rows: ['pending', 'partial', 'removing', 'created', 'failed'].map(wt) });
  for (const s of ['pending', 'partial', 'removing']) assert.equal(await w.flow.blocksLaunch(path.join(root, s, 'deep')), true, s);
  for (const s of ['created', 'failed']) assert.equal(await w.flow.blocksLaunch(path.join(root, s)), false, s);
  assert.equal(await w.flow.blocksLaunch(root), false);

  const bin = path.join(root, 'bin'); mkdirSync(bin);
  const exe = path.join(bin, 'claude');
  writeFileSync(exe, '#!/bin/sh\necho synthetic\n'); chmodSync(exe, 0o755);
  const info: LaunchAgentInfo[] = [{ agent: 'claude', name: 'Claude Code', version: '2.1.332', executable: exe, names: ['claude'], launch: { args: ['--session-id', '{id}'], preallocatedId: true },
    profiles: [{ id: 'p1', label: 'Default profile', default: true, envKey: null }] }];
  const dataDir = path.join(root, 'data'); mkdirSync(dataDir, { mode: 0o700 });
  const lf = launchFlow({ dataDir, info: async () => info, uuid: () => '00000000-0000-4000-8000-0000000d0001', now: () => 5_000, mono: () => 0, confirm: async () => true,
    spawner: { open: async () => true }, register: async () => true, remove: () => {}, target: async () => null, openExternal: async () => {},
    worktreeBlocked: (cwd) => w.flow.blocksLaunch(cwd) });
  assert.deepEqual(await lf.preview({ agent: 'claude', profileId: 'p1', cwd: path.join(root, 'partial'), destination: 'external' }), { status: 'refused', code: 'worktree' });
  assert.equal((await lf.preview({ agent: 'claude', profileId: 'p1', cwd: path.join(root, 'created'), destination: 'external' })).status, 'ok');
});

test('review L-4: options, preview and measure are GAP_MS apart; inside the gap they are busy and not forwarded', async () => {
  const w = world();
  ok(await w.flow.preview(ask));
  assert.deepEqual(await w.flow.preview(ask), { status: 'refused', code: 'busy' });
  assert.deepEqual(await w.flow.options({ cwd: ask.cwd }), { status: 'refused', code: 'busy' });
  w.tick(GAP_MS);
  const p = ok(await w.flow.preview(ask)) as { previewId: string };
  assert.deepEqual(await w.flow.measure({ previewId: p.previewId, selections: [{ rel: 'secret.env', policy: 'copy' }] }), { status: 'refused', code: 'busy' });
  w.tick(GAP_MS);
  ok(await w.flow.measure({ previewId: p.previewId, selections: [{ rel: 'secret.env', policy: 'copy' }] }));
  assert.deepEqual(w.ops(), ['preview', 'preview', 'measure']);
});

test('M9 privacy canary (main): create and remove outcomes are logged by the flow as fixed codes; service-supplied text, paths and names never reach the log', async () => {
  const w = world({ create: { status: 'refused', code: 'zq-canary-code' } });
  const p = ok(await w.flow.preview({ ...ask, branch: 'zq-canary-branch', folder: 'zq-canary-folder' })) as { previewId: string };
  await w.flow.create({ previewId: p.previewId, digest: D1 });
  const r = world();
  const rp = ok(await r.flow.removalPreview({ worktreeId: 'w1' })) as { removalId: string };
  await r.flow.remove({ removalId: rp.removalId, digest: DR });
  const all = [...w.logs, ...r.logs];
  assert.ok(w.logs.length >= 1 && r.logs.length >= 1, 'each outcome is logged: ' + JSON.stringify(all));
  for (const l of all) {
    assert.match((JSON.parse(l) as { event: string }).event, /^worktree_(create|remove)_[a-z_]+$/);
    for (const canary of ['zq', 'canary', w.root, r.root, 'proj-feat']) assert.ok(!l.includes(canary), canary + ' in ' + l);
  }
});

// ---- v1-A gate round 1, GA-3 (.handoff/gateA-r1-triage.md) ----

test('GA-3 d1 wiring: the worktree in-use check covers Agent protocol and app-server channels, not only embedded terminals', () => {
  const index = readFileSync(new URL('../../../src/main/index.ts', import.meta.url), 'utf8');
  const line = index.split('\n').find((l) => /^\s*ptyCwds:/.test(l)) ?? '';
  assert.match(line, /ptys\.cwds\(\)/);
  assert.match(line, /acp\.cwds\(\)/, 'a protocol channel cwd inside the worktree is in use');
  assert.match(line, /owned\.cwds\(\)/, 'an app-server channel cwd inside the worktree is in use');
});
