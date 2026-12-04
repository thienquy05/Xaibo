// XAIBO-PROD-719 (v1-A post-gate cleanup B; .handoff/v1a-cleanup-findings.md #19, #20, #21, D DL-A12): the renderer helpers the
// cleanup introduces exist and behave as the copies they replace: one window-wide list store factory (#19), one card-timing hook (#20)
// and the shared ipc validators (#21); the Details resume line with and without the Agent protocol part (DL-A12). Namespace and dynamic
// imports keep each case failing on its own until it lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as ipc from '../../../src/shared/ipc.ts';

const loader = registerHooks({ load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText };
} });
const { resumeLine } = await import(new URL('../../../src/renderer/workspace/SessionActions.tsx', import.meta.url).href);
loader.deregister();

type Fn = (...a: never[]) => unknown;
const fn = <T extends Fn>(mod: object, name: string): T => {
  const f = (mod as Record<string, unknown>)[name];
  assert.equal(typeof f, 'function', `${name} is exported`);
  return f as T;
};
const tick = () => new Promise<void>((r) => setImmediate(r));

// ---- #21 renderer models use the ipc validators ----

test('#21: oneOf from shared/ipc: a string in the list', () => {
  const oneOf = fn<(list: readonly string[], v: unknown) => boolean>(ipc, 'oneOf');
  assert.equal(oneOf(['a', 'b'], 'a'), true);
  for (const bad of ['c', '', 1, null, undefined, ['a'], {}]) assert.equal(oneOf(['a', 'b'], bad), false, JSON.stringify(bad));
});

test('#21: count from shared/ipc: a non-negative safe integer', () => {
  const count = fn<(v: unknown) => boolean>(ipc, 'count');
  for (const ok of [0, 1, 2 ** 53 - 1]) assert.equal(count(ok), true, String(ok));
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '1', null, undefined]) assert.equal(count(bad), false, String(bad));
});

test('#21: exactKeys from shared/ipc: a plain object with exactly these own keys (acp-model only semantics)', () => {
  const exactKeys = fn<(v: unknown, keys: string[]) => boolean>(ipc, 'exactKeys');
  assert.equal(exactKeys({ a: 1, b: 2 }, ['a', 'b']), true);
  assert.equal(exactKeys({ a: 1, b: undefined }, ['a', 'b']), true, 'an own key set to undefined is present');
  for (const [why, v] of [['missing', { a: 1 }], ['extra', { a: 1, b: 2, c: 3 }], ['other', { a: 1, c: 2 }], ['inherited', Object.create({ a: 1, b: 2 })],
    ['array', ['a', 'b']], ['null', null], ['string', 'ab']] as const) assert.equal(exactKeys(v, ['a', 'b']), false, why);
});

// ---- #19 one window-wide list store ----

type Item = { id: string; cards: string[] };
type Reply = { tag: 'ok'; channels?: Item[]; result?: string };
type List = { use: () => Item[]; seenAt: Map<string, number>; call: (request: object) => Promise<Reply | null>; subscribe: (f: () => void) => () => void };
type Shared = (o: { call: (request: object) => unknown; parse: (raw: unknown) => Reply | null; listOf: (r: Reply) => Item[] | null; onPush: (set: (list: Item[]) => void) => unknown;
  cardsOf: (item: Item) => string[] }) => List;
const sharedList = async () => fn<Shared>(await import('../../../src/renderer/shared-list.ts'), 'sharedList');
/** A synthetic bridge: call answers with `answer`, parse keeps { tag: 'ok' } replies, onPush hands the listener to the test. */
function bridge(reply: unknown = { tag: 'ok', channels: [] }) {
  const w = { calls: [] as object[], listeners: 0, answer: (_q: object): unknown => Promise.resolve(reply), push: (_l: Item[]) => {} };
  const opts = {
    call: (q: object) => { w.calls.push(q); return w.answer(q); },
    parse: (raw: unknown) => (typeof raw === 'object' && raw !== null && (raw as Reply).tag === 'ok' ? raw as Reply : null),
    listOf: (r: Reply) => r.channels ?? null,
    onPush: (set: (list: Item[]) => void) => { w.listeners++; w.push = set; },
    cardsOf: (x: Item) => x.cards,
  };
  return { w, opts };
}
/** What a component reading list.use() renders (the server snapshot is the current list). */
const shown = (l: List) => renderToStaticMarkup(createElement(function Probe() { return createElement('i', null, l.use().map((x) => x.id).join(',')); })).replace(/<\/?i>/g, '');

test('#19: sharedList starts nothing before the first subscriber, then one push listener and one parsed list read', async () => {
  const { w, opts } = bridge({ tag: 'ok', channels: [{ id: 'a', cards: [] }] });
  const l = (await sharedList())(opts);
  assert.equal(shown(l), '', 'empty before any read');
  assert.deepEqual([w.listeners, w.calls.length], [0, 0], 'render stays pure');
  const heard: number[] = [];
  l.subscribe(() => heard.push(1));
  l.subscribe(() => heard.push(2));
  await tick();
  assert.deepEqual([w.listeners, w.calls], [1, [{ op: 'list' }]], 'one listener and one read for the whole window');
  assert.equal(shown(l), 'a');
  assert.deepEqual(heard, [1, 2]);
});

test('#19: a push updates subscribers; an equal list notifies nobody (L9); an unsubscribed listener hears nothing', async () => {
  const { w, opts } = bridge();
  const l = (await sharedList())(opts);
  let heard = 0;
  const off = l.subscribe(() => heard++);
  await tick();
  assert.equal(heard, 0, 'an empty read equals the empty start');
  w.push([{ id: 'a', cards: ['c1'] }]);
  assert.deepEqual([heard, shown(l)], [1, 'a']);
  w.push([{ id: 'a', cards: ['c1'] }]);
  assert.equal(heard, 1, 'same list: no re-render');
  off();
  w.push([{ id: 'b', cards: [] }]);
  assert.deepEqual([heard, shown(l)], [1, 'b']);
});

test('#19: only the newest answer lands: a push supersedes a list read still in flight', async () => {
  const { w, opts } = bridge();
  let release: (v: unknown) => void = () => {};
  w.answer = () => new Promise((r) => { release = r; });
  const l = (await sharedList())(opts);
  l.subscribe(() => {});
  w.push([{ id: 'pushed', cards: [] }]);
  release({ tag: 'ok', channels: [{ id: 'stale', cards: [] }] });
  await tick();
  assert.equal(shown(l), 'pushed');
});

test('#19: call parses main\'s reply; null with no bridge, a throw, a rejection or an unreadable reply', async () => {
  const { w, opts } = bridge();
  const l = (await sharedList())(opts);
  w.answer = () => Promise.resolve({ tag: 'ok', result: 'sent' });
  assert.deepEqual(await l.call({ op: 'prompt' }), { tag: 'ok', result: 'sent' });
  assert.deepEqual(w.calls.at(-1), { op: 'prompt' });
  for (const [why, a] of [['no bridge', () => undefined], ['throw', () => { throw new Error('gone'); }], ['rejection', () => Promise.reject(new Error('gone'))],
    ['unreadable', () => Promise.resolve({ tag: 'bad' })]] as const) {
    w.answer = a;
    assert.equal(await l.call({ op: 'prompt' }), null, why);
  }
});

test('#19: seenAt is kept only for cards main still lists; each store has its own state', async () => {
  const one = bridge(), two = bridge();
  const make = await sharedList();
  const a = make(one.opts), b = make(two.opts);
  a.subscribe(() => {}); b.subscribe(() => {});
  await tick();
  a.seenAt.set('c1', 1); a.seenAt.set('c2', 2);
  one.w.push([{ id: 'x', cards: ['c1'] }]);
  assert.deepEqual([...a.seenAt], [['c1', 1]]);
  assert.deepEqual([shown(a), shown(b), b.seenAt.size], ['x', '', 0]);
});

// ---- #20 one card-timing hook ----

type Timing = (cards: readonly { card: string; outcome: string | null }[], seenAt: Map<string, number>) => { armed: ReadonlySet<string> };
const cardTiming = async () => fn<Timing>(await import('../../../src/renderer/owned/card-timing.ts'), 'useCardTiming');

test('#20: useCardTiming stamps first sight in the shared seenAt (it survives a remount) and arms nothing on first render', async () => {
  const use = await cardTiming();
  const seen = new Map([['c1', 1]]);
  const cards = [{ card: 'c1', outcome: null }, { card: 'c2', outcome: null }];
  const got: { armed?: ReadonlySet<string> } = {};
  const mount = () => renderToStaticMarkup(createElement(function Probe() { got.armed = use(cards, seen).armed; return null; }));
  const before = Date.now();
  mount();
  const c2 = seen.get('c2');
  assert.equal(seen.get('c1'), 1, 'an earlier first sight is kept');
  assert.ok(c2 !== undefined && c2 >= before && c2 <= Date.now(), 'a new card is stamped now');
  assert.deepEqual([got.armed?.has('c1'), got.armed?.has('c2')], [false, false], 'choices off for 300 ms (L9 mirror)');
  mount();
  assert.equal(seen.get('c2'), c2, 'a remount keeps the first sight');
});

// ---- DL-A12 the Details resume line (passes today; the flow stops sending three NO_VERIFIED reasons) ----

test('DL-A12: resumeLine without protocol has no Agent protocol part; with it, one shared reason or one part per action', () => {
  const NV = 'No verified agent protocol support';
  const base = { status: 'ok', resume: 'Print mode (-p) needs a prompt', fork: 'Fork not verified for this agent', vscode: 'VS Code history visibility: unverified', liveness: 'not-live' };
  const head = 'Transcript only, not resumable. Resume: Print mode (-p) needs a prompt; Fork: Fork not verified for this agent; Open in VS Code: VS Code history visibility: unverified';
  assert.equal(resumeLine(base), head);
  assert.equal(resumeLine({ ...base, protocol: { load: NV, resume: NV, fork: NV } }), `${head}; Agent protocol: ${NV}`);
  assert.equal(resumeLine({ ...base, resume: null, fork: null, vscode: null, protocol: { load: 'Agent protocol load unsupported', resume: null, fork: null } }),
    'Resume: available; Fork: available; Open in VS Code: available; Load with agent protocol: Agent protocol load unsupported; Resume with agent protocol: available; Fork with agent protocol: available');
});
