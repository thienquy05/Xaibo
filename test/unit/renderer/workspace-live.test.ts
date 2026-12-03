// v1-A gate round 2, GA-6 (Renderer): WorktreeSection and the Session area's orphan terminal, driven without a DOM. A second copy of each
// component (?ga6) loads under a stand-in 'react' whose state survives re-renders and whose effects run after each render (deps compared
// as React does; timers are real), so replies, debounces and handlers can be exercised; handlers are called straight from the element
// tree. Workspace's child components and its list subscriptions are stubbed (its effects are not run). Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import ts from 'typescript';

type Hook = { v?: unknown; deps?: readonly unknown[]; fn?: () => unknown; cleanup?: unknown; pending?: boolean };
const fake = { hooks: [] as Hook[], i: 0 };
const stubs: Record<string, unknown> = {
  useState: (v: unknown) => { const h = (fake.hooks[fake.i++] ??= { v: typeof v === 'function' ? (v as () => unknown)() : v }); return [h.v, (n: unknown) => { h.v = typeof n === 'function' ? (n as (x: unknown) => unknown)(h.v) : n; }]; },
  useRef: (v: unknown) => (fake.hooks[fake.i++] ??= { v: { current: v } }).v,
  useEffect: (fn: () => unknown, deps?: readonly unknown[]) => {
    const h = (fake.hooks[fake.i++] ??= {});
    if (!h.deps || !deps || deps.some((d, j) => !Object.is(d, h.deps![j]))) Object.assign(h, { deps, fn, pending: true });
  },
  useCallback: (f: unknown) => f, useId: () => 'ga6',
  terms: [] as unknown[],
  useTerminalList: () => stubs.terms, useOwnedList: () => [], useAcpList: () => [], useLaunchTerminal: () => null, callOwned: async () => null, callAcp: async () => null,
  OpenSession: () => null, SessionBrowser: () => null, SuppressedPane: () => null, LaunchDialog: () => null, OwnershipBadge: () => null, TerminalPanel: () => null,
  OwnedControls: () => null, AcpControls: () => null,
};
Object.assign(globalThis, { __xaiboGa6: stubs });
const STUB: Record<string, string[]> = {
  react: ['useState', 'useRef', 'useEffect', 'useCallback', 'useId'],
  './OpenSession.tsx': ['OpenSession'], '../history/SessionBrowser.tsx': ['SessionBrowser'], '../history/SuppressedPane.tsx': ['SuppressedPane'],
  './LaunchDialog.tsx': ['LaunchDialog'], '../status/Ownership.tsx': ['OwnershipBadge'], '../terminal/TerminalPanel.tsx': ['TerminalPanel', 'useLaunchTerminal'],
  '../owned/OwnedControls.tsx': ['OwnedControls'], '../owned/AcpControls.tsx': ['AcpControls'], '../terminal/terminal-list.ts': ['useTerminalList'],
  '../owned/owned-list.ts': ['useOwnedList', 'callOwned'], '../owned/acp-list.ts': ['useAcpList', 'callAcp'],
};
const loader = registerHooks({
  resolve: (spec, context, nextResolve) => {
    const names = context.parentURL?.endsWith('.tsx?ga6') ? STUB[spec] : undefined;
    if (!names || (spec !== 'react' && !context.parentURL!.includes('/Workspace.tsx'))) return nextResolve(spec, context);
    return { url: 'data:text/javascript,' + encodeURIComponent('export const { ' + names.join(', ') + ' } = globalThis.__xaiboGa6;'), shortCircuit: true };
  },
  load: (url, context, nextLoad) => (url.endsWith('.tsx?ga6') ? { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText } : nextLoad(url, context)),
});
const { WorktreeSection, REASON } = await import(new URL('../../../src/renderer/workspace/WorktreeSection.tsx?ga6', import.meta.url).href);
const { Workspace } = await import(new URL('../../../src/renderer/workspace/Workspace.tsx?ga6', import.meta.url).href);
loader.deregister();

type El = { type: unknown; key: string | null; props: Record<string, unknown> & { children?: unknown } };
const els = (n: unknown): El[] => (Array.isArray(n) ? n.flatMap(els) : n && typeof n === 'object' && 'props' in n ? [n as El, ...els((n as El).props.children)] : []);
const textOf = (n: unknown): string => (typeof n === 'string' ? n : typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('')
  : n && typeof n === 'object' && 'props' in n ? textOf((n as El).props.children) : '');
const find = (t: El[], pred: (e: El) => boolean, what: string) => { const e = t.find(pred); assert.ok(e, what); return e; };
const button = (t: El[], name: string) => find(t, (e) => e.type === 'button' && textOf(e) === name, 'button ' + name);
const click = (t: El[], name: string) => (button(t, name).props.onClick as () => void)();
const check = (t: El[], label: string, on = true) => {
  const l = find(t, (e) => e.type === 'label' && textOf(e) === label, 'checkbox ' + label);
  (els(l.props.children).find((e) => e.type === 'input')!.props.onChange as (e: object) => void)({ target: { checked: on } });
};
/** The whole tree's text (els lists every element, so the root alone holds it once). */
const all = (t: El[]) => textOf(t[0]);
const region = (t: El[], name: string) => find(t, (e) => e.props['aria-label'] === name, 'region ' + name);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Rep = Record<string, unknown>;
type Op = (a: Rep) => unknown;
const ID = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const refused = (code: string, more: Rep = {}) => ({ status: 'refused', code, ...more });
const HELD = { id: ID(77), state: 'partial', path: '/w/proj', reason: 'copy', branch: 'feature/ga6' };

/** Main and the service as the renderer sees them: main mints an id per preview and per measurement and keeps at most 8 (PREVIEWS_MAX,
 *  oldest dropped first); measure, page and create need a kept id; create takes it (single use) and creates with that preview's selections. */
function fakeMain(over: Record<string, Op> = {}, o: { first?: number; total?: number; sel?: (rel: string) => Rep } = {}) {
  const kept = new Map<string, { digest: string; sels: unknown[] }>();
  const replies: { op: unknown; reply: Rep }[] = [], created: unknown[][] = [];
  let n = 0;
  const keep = (sels: unknown[]) => { const id = ID(++n); while (kept.size >= 8) kept.delete(kept.keys().next().value!); kept.set(id, { digest: 'digest-' + n, sels }); return id; };
  const total = o.total ?? 12, rels = Array.from({ length: total }, (_, i) => 'f' + String(i).padStart(2, '0') + '.log');
  const ops: Record<string, Op> = {
    options: () => ({ available: true, branches: [], defaultBranchName: 'feature/ga6', repoFolder: '/w/proj' }),
    list: () => [],
    preview: () => {
      const id = keep([]);
      return { status: 'ok', previewId: id, digest: kept.get(id)!.digest, repo: { top: '/w/proj' }, base: { ref: 'HEAD', oid: '0'.repeat(40) }, destination: '/w/proj-feature-ga6',
        branch: 'feature/ga6', writes: [{ category: 'checkout', count: 1 }], setup: [], candidates: { items: rels.slice(0, o.first ?? total).map((rel) => ({ rel, kind: 'file' })), total, complete: true } };
    },
    page: (a) => (kept.has(String(a.previewId)) ? { status: 'ok', items: rels.slice(Number(a.cursor), Number(a.cursor) + 100), next: null } : refused('expired')),
    measure: (a) => {
      if (!kept.has(String(a.previewId))) return refused('expired');
      const sels = a.selections as { rel: string; policy: string }[], id = keep(sels);
      const ms = sels.map((s) => ({ ...s, bytes: 4, entries: 1, state: 'measured', reason: null, fallback: null, ...o.sel?.(s.rel) }));
      return { status: 'ok', previewId: id, digest: kept.get(id)!.digest, selections: ms, totals: { bytes: 4 * sels.length, entries: sels.length },
        authorizes: ms.length > 0 && ms.every((m) => m.state === 'measured') };
    },
    create: (a) => {
      const h = kept.get(String(a.previewId));
      kept.delete(String(a.previewId));
      if (!h || h.digest !== a.digest) return refused('expired');
      created.push(h.sels);
      return { status: 'created', cwd: '/w/proj-feature-ga6', worktreeId: ID(900) };
    },
    ...over,
  };
  const worktree = async (a: Rep) => { const r = (ops[String(a.op)] ?? (() => refused('unavailable')))(a) as Rep; replies.push({ op: a.op, reply: r }); return r; };
  return { worktree, replies, created, of: (op: string) => replies.filter((r) => r.op === op).map((r) => r.reply) };
}

function mount(main: ReturnType<typeof fakeMain>) {
  fake.hooks = [];
  const created: string[] = [];
  const props = { open: 1, cwd: '/w/proj', api: { worktree: main.worktree }, busy: false, onMode: () => {}, onCreated: (c: string) => { created.push(c); } };
  const ui = () => {
    fake.i = 0;
    const tree = els(WorktreeSection(props));
    for (const h of fake.hooks) if (h?.pending) { h.pending = false; if (typeof h.cleanup === 'function') (h.cleanup as () => void)(); h.cleanup = h.fn!(); }
    return tree;
  };
  /** Renders (so effects see the last change), waits for debounces and replies, then renders until state settles. */
  const settle = async (ms = 20) => { ui(); await sleep(ms); ui(); ui(); return ui(); };
  return { ui, settle, created };
}
async function previewed(main: ReturnType<typeof fakeMain>) {
  const m = mount(main);
  check(await m.settle(400), 'New worktree'); // past the options debounce
  click(await m.settle(), 'Preview worktree');
  region(await m.settle(), 'Writes');
  return m;
}
/** Selects f00.log..f08.log one at a time, each measured before the next (paced). */
async function nineMeasured(m: ReturnType<typeof mount>) { for (let i = 0; i < 9; i++) { check(m.ui(), 'f0' + i + '.log'); await m.settle(450); } }

test('GA-6 R-R1: nine paced selection changes measure against the newest preview; More and Create still work (main keeps 8 previews)', async () => {
  const main = fakeMain({}, { first: 10, total: 12 });
  const m = await previewed(main);
  await nineMeasured(m);
  assert.deepEqual(main.of('measure').map((r) => r.status === 'ok' ? 'ok' : r.code), Array(9).fill('ok'), 'every selection change measured, none expired');
  let t = m.ui();
  assert.doesNotMatch(all(t), /expired/i);
  click(t, 'More');
  t = await m.settle();
  assert.equal(main.of('page').at(-1)?.status, 'ok', 'More pages against a kept preview');
  find(t, (e) => e.type === 'label' && textOf(e) === 'f11.log', 'the second page arrived');
  assert.notEqual(button(t, 'Create worktree').props['aria-disabled'], true, 'Create worktree available');
  click(t, 'Create worktree');
  await m.settle();
  assert.deepEqual(m.created, ['/w/proj-feature-ga6'], 'created');
  assert.equal(main.created[0]?.length, 9, 'with the nine measured selections');
});

test('GA-6 R-R1: after nine measurements a cleared selection still creates, copying nothing', async () => {
  const main = fakeMain();
  const m = await previewed(main);
  await nineMeasured(m);
  for (let i = 0; i < 9; i++) check(m.ui(), 'f0' + i + '.log', false);
  const t = await m.settle(450);
  assert.match(all(t), /Nothing selected\./);
  click(t, 'Create worktree');
  await m.settle();
  assert.deepEqual(main.created, [[]], 'Nothing selected creates the worktree, without an earlier selection');
  assert.deepEqual(m.created, ['/w/proj-feature-ga6']);
});

test('GA-6 R-R2: a busy Create refusal keeps the still-valid preview and Create worktree', async () => {
  const main = fakeMain({ create: () => refused('busy') });
  const m = await previewed(main);
  click(m.ui(), 'Create worktree');
  const t = await m.settle();
  assert.match(all(t), /Xaibo is busy with another worktree step\. Try again\./);
  region(t, 'Writes');
  assert.notEqual(button(t, 'Create worktree').props['aria-disabled'], true, 'Create worktree can be tried again');
});

test('GA-6 R-R3: unmeasured selections say size unavailable, an incomplete one says at least', async () => {
  const states: Record<string, Rep> = { 'f00.log': { state: 'unavailable', reason: 'volume', bytes: 0, entries: 0 }, 'f01.log': { state: 'refused', reason: 'link', bytes: 0, entries: 0 },
    'f02.log': { state: 'incomplete', reason: 'time', bytes: 2048, entries: 7 } };
  const m = await previewed(fakeMain({}, { sel: (rel) => states[rel] ?? {} }));
  for (const rel of Object.keys(states)) check(m.ui(), rel);
  const t = await m.settle(450);
  const line = (rel: string) => textOf(find(t, (e) => e.type === 'div' && e.key === rel, 'candidate ' + rel));
  for (const rel of ['f00.log', 'f01.log']) {
    assert.match(line(rel), /size unavailable/, rel);
    assert.doesNotMatch(line(rel), /0 B · 0 entries/, rel);
  }
  assert.match(line('f02.log'), /at least 2\.0 KiB/);
});

test('GA-6 R-R4: a removal refusal naming more than 10 paths says how many more', async () => {
  const paths = Array.from({ length: 13 }, (_, i) => 'dirty-' + i + '.txt');
  const m = mount(fakeMain({ list: () => [HELD], removalPreview: () => refused('dirty', { paths }) }));
  click(await m.settle(400), 'Preview removal');
  const text = all(await m.settle());
  assert.match(text, /dirty-9\.txt/);
  assert.match(text, /and 3 more/);
});

test('GA-6 R-R4: a partial copy list over 50 items says how many more', async () => {
  const items = Array.from({ length: 55 }, (_, i) => ({ rel: 'c' + i, state: 'skipped', reason: 'unmeasured' }));
  const m = await previewed(fakeMain({ create: () => ({ status: 'partial', worktreeId: ID(78), reason: 'copy', copies: { partial: true, items } }) }));
  click(m.ui(), 'Create worktree');
  const text = all(await m.settle());
  assert.match(text, /Ignored files: may be partial/);
  assert.match(text, /and 5 more/);
});

test('GA-6 f3: the removal inventory can be read in full (Show all / More) before Remove worktree', async () => {
  const deletions = Array.from({ length: 120 }, (_, i) => 'del-' + String(i).padStart(3, '0'));
  const m = mount(fakeMain({ list: () => [HELD], removalPreview: () => ({ status: 'ok', removalId: ID(79), digest: 'removal-digest', directory: '/w/proj', checkoutFiles: 3,
    deletions, links: [], branch: 'feature/ga6' }) }));
  click(await m.settle(400), 'Preview removal');
  let t = await m.settle();
  assert.match(textOf(region(t, 'Removal preview')), /and 70 more/);
  for (let i = 0; i < 20; i++) { // bounded continuation: each step shows more of the same complete list
    const more = els(region(t, 'Removal preview')).find((e) => e.type === 'button' && /^(show all|show more|more)\b/i.test(textOf(e)));
    if (!more) break;
    (more.props.onClick as () => void)();
    t = await m.settle();
  }
  const inv = textOf(region(t, 'Removal preview'));
  for (const d of deletions) assert.ok(inv.includes(d), d + ' readable before confirming');
  assert.doesNotMatch(inv, /and \d+ more/);
  button(t, 'Remove worktree');
});

test('GA-6 R-R6: ending the open orphan terminal keeps it listed and its pane (output, focus) until another row is chosen', () => {
  const term = (o: Rep = {}) => ({ handle: 'pty-orphan-1', title: 'claude · proj', session: null, authority: 'unbound', running: true, exit: null, cols: 80, rows: 24, launch: ID(5), ...o });
  stubs.terms = [term()];
  fake.hooks = [];
  const props = { list: { rows: [], next: null, capacity: 50, loaded: true }, changes: { n: 0, resync: 0 }, browse: {}, agents: [], live: { rows: [] }, lastKnown: false, api: {},
    request: null, onRequestDone: () => {}, returnFor: null, onReturn: () => {}, onListOpen: () => {}, launch: {}, removeProvisional: () => {} };
  const ui = () => { fake.i = 0; return els(Workspace(props)); }; // effects not run (they need a document)
  const row = (t: El[]) => t.find((e) => e.type === 'button' && textOf(e).startsWith('Embedded terminal'));
  const pane = (t: El[]) => t.find((e) => (e.type as { name?: string }).name === 'ProvisionalPane');
  (row(ui())!.props.onClick as () => void)();
  assert.equal((pane(ui())?.props.term as Rep | undefined)?.handle, 'pty-orphan-1', 'the orphan opens in its pane');
  stubs.terms = [term({ running: false, exit: { code: 0, signal: null } })];
  const t = ui();
  assert.equal((pane(t)?.props.term as Rep | undefined)?.handle, 'pty-orphan-1', 'its pane stays with the exited terminal (output kept, focus not dropped)');
  assert.ok(row(t), 'the open orphan stays listed until another row is chosen');
});

// ---- v1-A gate round 4, GA-8 (Codex round 4: the GA-7 inline comment cut three refusal texts) ----

test('GA-8: every removal refusal code has its own explanation (in-use names all three causes)', () => {
  const r = REASON as Record<string, string> | undefined;
  assert.ok(r, 'WorktreeSection exports its refusal texts');
  assert.match(r['uncertain-session'] ?? '', /^A session in this worktree may still be running/);
  assert.equal(r['dirty'], 'The worktree has uncommitted or untracked changes');
  assert.equal(r['gitlink'], 'The worktree has submodules');
  assert.equal(r['in-use'], 'Worktree in use by an owned launch, a live session or an embedded terminal');
});
