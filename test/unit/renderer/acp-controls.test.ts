// XAIBO-PROD-710 (V1A-T06b; design .handoff/v1a-t06b-design.md, §6.15.4): the Owned controls region of an Agent protocol (ACP) channel rendered
// from synthetic channels: named region, identity, Native identity, authority notice and coverage notes, prompt with Interrupt and Send
// prompt (disabled without control or during a turn; no Enter-to-send), End, permission cards (title, tool kind, locations, input,
// options by kind: Deny first, Allow always outlined, nothing answerable on first render), hidden count, plain-text agent content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { parseAcpList } from '../../../src/renderer/owned/acp-model.ts';
import { hhmm } from '../../../src/renderer/owned/owned-model.ts';

const loader = registerHooks({ load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText };
} });
const { AcpControls } = await import(new URL('../../../src/renderer/owned/AcpControls.tsx', import.meta.url).href);
loader.deregister();

const H = '00000000-0000-4000-8000-0000000ac001', T1 = '00000000-0000-4000-8000-0000000ac0a1';
const opt = (id: string, kind: string) => ({ id, kind, label: 'x', name: id, enabled: true });
const req = (o: Record<string, unknown> = {}) => ({ card: '00000000-0000-4000-8000-0000000acc01', token: T1, outcome: null, kind: 'permission', title: 'Write file', toolKind: 'edit', locations: ['notes.txt'], input: '{"path":"notes.txt"}', incomplete: false,
  options: [opt('o-allow', 'allow_once'), opt('o-always', 'allow_always'), opt('o-deny', 'reject_once')], ...o });
const chan = (o: Record<string, unknown> = {}) => parseAcpList([{ handle: H, title: 'Antigravity CLI · proj', session: null, agent: 'agy', profile: 'default', nativeId: 'sess-0001',
  authority: 'controlled', active: false, permission: true, pending: [req()], coverage: [], ...o }])[0]!;
const render = (c = chan(), row: unknown = null) => renderToStaticMarkup(createElement(AcpControls, { channel: c, row, call: async () => null }));
const btn = (html: string, name: string) => { const m = html.match(new RegExp(`<button([^>]*)>(?:<svg(?:(?!<button)[\\s\\S])*?</svg>)?${name}</button>`)); assert.ok(m, `button ${name}`); return m[1]!; };
const off = (html: string, name: string) => /aria-disabled="true"/.test(btn(html, name));

test('region: heading, identity, Native identity, no Codex-only visibility line', () => {
  const html = render();
  assert.match(html, /<section[^>]*aria-labelledby="owned-heading-[^"]+"/);
  assert.match(html, /<h2[^>]*>Owned controls<\/h2>/);
  assert.match(html, />Antigravity CLI · proj</);
  assert.match(html, /<summary[^>]*>Native identity<\/summary>[\s\S]*Session sess-0001 · Agent protocol/);
  assert.doesNotMatch(html, /Codex|app-server/, '710 code review L8: no Codex text in the ACP region');
  assert.match(render(chan(), { title: 'Release notes' }), />Antigravity CLI · proj · Release notes</);
});

test('prompt: Send prompt and Interrupt follow authority and the running turn; End named', () => {
  const idle = render();
  assert.ok(!off(idle, 'Send prompt') && off(idle, 'Interrupt'));
  const busy = render(chan({ active: true }));
  assert.ok(off(busy, 'Send prompt') && !off(busy, 'Interrupt'));
  const lost = render(chan({ authority: 'lost', pending: [] }));
  assert.ok(off(lost, 'Send prompt') && off(lost, 'Interrupt'));
  assert.match(lost, /role="alert"[^>]*>[\s\S]*Control unavailable — connection lost/);
  assert.match(render(chan({ authority: 'pending' })), /Control pending/);
  assert.match(idle, /<button[^>]*aria-label="End agent"/);
  assert.doesNotMatch(readFileSync(new URL('../../../src/renderer/owned/AcpControls.tsx', import.meta.url), 'utf8'), /key === 'Enter'/);
});

test('permission card: title, tool kind, locations, input; Deny, Allow once, Allow always (outlined); nothing answerable on first render', () => {
  const html = render();
  assert.match(html, /<article[\s\S]*<h3[^>]*>Permission requested<\/h3>/);
  assert.match(html, />Write file</);
  assert.match(html, /Tool: edit/);
  assert.match(html, /Location: notes\.txt/);
  assert.match(html, /Input: \{&quot;path&quot;:&quot;notes\.txt&quot;\}/);
  const card = html.slice(html.indexOf('<article'));
  assert.ok(card.indexOf('>Deny<') < card.indexOf('>Allow once<') && card.indexOf('>Allow once<') < card.indexOf('>Allow always<'));
  assert.match(btn(html, 'Allow always'), /x-btn-secondary/, 'never the filled style');
  assert.ok(off(html, 'Deny') && off(html, 'Allow once') && off(html, 'Allow always'));
  assert.match(html, />Agent&#x27;s words: o-always</, 'review L3: the agent\'s own option text only as a hint');
});

test('incomplete detail says so; coverage notes and hidden requests are said; agent text is plain text', () => {
  const html = render(chan({ coverage: ['Conversation may repeat: agent history could not be matched'], pending: [req({ incomplete: true, title: '<b>x</b> [l](https://example.invalid)' }), { token: 'bad' }] }));
  assert.match(html, />Allow once is off: Request detail incomplete</);
  assert.match(html, />Conversation may repeat: agent history could not be matched</);
  assert.match(html, />1 further request not shown</);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt; \[l\]\(https:\/\/example\.invalid\)/);
  assert.doesNotMatch(html, /<a /);
});

test('review M2: outcomes come from main\'s list; a resolved card stays readable with Dismiss', () => {
  for (const [o, w] of [['sent', 'Response sent'], ['expired', 'Request expired — response not sent'], ['disconnected', 'Request disconnected — response not sent']]) {
    const html = render(chan({ pending: [req({ outcome: o })] }));
    assert.match(html, new RegExp(`>${w}<`), o);
    assert.match(html, /<button[^>]*aria-label="Dismiss"/, o);
    assert.match(html, />Write file</, 'still readable');
  }
});

test('710 code review L6: Allow always is described by its "Agent\'s words" hint', () => {
  const html = render();
  const d = btn(html, 'Allow always').match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(d, 'aria-describedby on Allow always');
  const at = html.indexOf(`id="${d}"`);
  assert.ok(at > 0, 'the described element exists');
  assert.match(html.slice(at, at + 200), /^id="[^"]+"[^>]*>Agent&#x27;s words: o-always</);
});

// GA-4 f4: unit tests have no DOM, so a second copy of the region (?f4) runs under a stand-in 'react' whose state survives re-renders
// (effects do not run) and its handlers are called straight from the element tree.
const fake = { state: [] as unknown[], i: 0 };
Object.assign(globalThis, { __xaiboFakeReact: {
  useState: (v: unknown) => { const k = fake.i++; if (!(k in fake.state)) fake.state[k] = v; return [fake.state[k], (n: unknown) => { fake.state[k] = typeof n === 'function' ? (n as (x: unknown) => unknown)(fake.state[k]) : n; }]; },
  useRef: (v: unknown) => { const k = fake.i++; if (!(k in fake.state)) fake.state[k] = { current: v }; return fake.state[k]; },
  useEffect: () => {}, useId: () => 'f4',
} });
const FAKE_REACT = `data:text/javascript,${encodeURIComponent('export const { useState, useRef, useEffect, useId } = globalThis.__xaiboFakeReact;')}`;
const f4Loader = registerHooks({
  // XAIBO-PROD-719 (cleanup B #20): the region's hook module (card-timing.ts) runs under the same stand-in 'react'
  resolve: (spec, context, nextResolve) => (!context.parentURL?.endsWith('?f4') ? nextResolve(spec, context) : spec === 'react' ? { url: FAKE_REACT, shortCircuit: true }
    : spec === './card-timing.ts' ? { url: new URL('../../../src/renderer/owned/card-timing.ts?f4', import.meta.url).href, shortCircuit: true } : nextResolve(spec, context)),
  load: (url, context, nextLoad) => (url.endsWith('.tsx?f4') ? { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText } : nextLoad(url, context)),
});
const { AcpControls: Live } = await import(new URL('../../../src/renderer/owned/AcpControls.tsx?f4', import.meta.url).href);
f4Loader.deregister();
type El = { type: unknown; props: Record<string, unknown> & { children?: unknown } };
const els = (n: unknown): El[] => (Array.isArray(n) ? n.flatMap(els) : n && typeof n === 'object' && 'props' in n ? [n as El, ...els((n as El).props.children)] : []);
const textOf = (n: unknown): string => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(textOf).join('') : n && typeof n === 'object' && 'props' in n ? textOf((n as El).props.children) : '');
/** Types 'first prompt', sends it, optionally types 'second draft' while the send is in flight, then main replies sent: the draft after. */
async function draftAfterSent(props: Record<string, unknown>, sent: unknown, typeDuring: boolean) {
  fake.state = [];
  let reply!: (r: unknown) => void;
  const all = { ...props, row: null, call: (q: { op: string }) => (q.op === 'prompt' ? new Promise((r) => { reply = r; }) : Promise.resolve(null)) };
  const ui = () => { fake.i = 0; return els(Live(all)); };
  const box = () => ui().find((e) => e.type === 'textarea')!;
  (box().props.onChange as (e: object) => void)({ target: { value: 'first prompt' } });
  (ui().find((e) => e.type === 'button' && textOf(e) === 'Send prompt')!.props.onClick as () => void)();
  if (typeDuring) (box().props.onChange as (e: object) => void)({ target: { value: 'second draft' } });
  reply(sent);
  await new Promise((r) => setImmediate(r));
  return box().props.value;
}

test('GA-4 f4: a sent reply clears only the prompt it sent; a draft typed while it was in flight is kept', async () => {
  assert.equal(await draftAfterSent({ channel: chan({ pending: [] }) }, { ok: true, result: 'sent' }, false), '', 'the sent prompt itself is cleared');
  assert.equal(await draftAfterSent({ channel: chan({ pending: [] }) }, { ok: true, result: 'sent' }, true), 'second draft');
});

test('GA-2 f5: the region names the profile: main\'s channel carries its profile label and the identity line shows it', () => {
  const c = chan({ profileLabel: 'Work profile' });
  assert.ok(c, 'a channel with its profile label parses');
  assert.match(render(c), /<span class="x-hint">[^<]*Antigravity CLI[^<]*Work profile[^<]*<\/span>/);
});

// GA-6 R-R5: as Owned controls, the provenance time survives a remount
test('GA-6 R-R5: "requested hh:mm" keeps the first-seen time when the region mounts again', () => {
  const real = Date.now, t0 = new Date(2026, 0, 5, 10, 0).getTime(), later = t0 + 7 * 60_000;
  const card = req({ card: '00000000-0000-4000-8000-0000000acca5' });
  try {
    Date.now = () => t0;
    assert.match(render(chan({ pending: [card] })), new RegExp(`requested ${hhmm(t0)} by`));
    Date.now = () => later;
    assert.match(render(chan({ pending: [card] })), new RegExp(`requested ${hhmm(t0)} by`), 'a new mount shows when the card was first seen, not now');
  } finally { Date.now = real; }
});
