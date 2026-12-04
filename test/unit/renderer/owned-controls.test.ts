// XAIBO-PROD-709 (V1A-T05b; design .handoff/v1a-t05b-design.md with its adopted review fixes; §6.15.4, DD5; mock D-A-14): the Owned controls
// region rendered from synthetic entries without a browser or main. Named region, destination identity, Native identity disclosure,
// the EC-68 visibility line, prompt with Interrupt and Send prompt (disabled without control or while a turn runs; no Enter-to-send),
// End, warnings and notices, request cards (all pending in arrival order, fixed labels Deny then Allow once, every field labelled, scope,
// disabled reasons as text, Deny only for an unreadable card, no preselected answer, password input for secrets, outcomes from main's
// list, Dismiss), hidden count, one polite announcement region, and agent text only as escaped text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { hhmm, parseOwnedList } from '../../../src/renderer/owned/owned-model.ts';

const loader = registerHooks({ load(url, context, nextLoad) {
  if (!url.endsWith('.tsx')) return nextLoad(url, context);
  return { format: 'module', shortCircuit: true, source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024 },
  }).outputText };
} });
const { OwnedControls } = await import(new URL('../../../src/renderer/owned/OwnedControls.tsx', import.meta.url).href);
loader.deregister();

const H = '00000000-0000-4000-8000-0000000b5001', TH = '00000000-0000-4000-8000-00000000b001';
const C = (n: number) => `00000000-0000-4000-8000-0000000c000${n}`;
const both = [{ choice: 'accept', label: 'Allow once', disabled: false }, { choice: 'decline', label: 'Deny', disabled: false }];
const fileCard = (o: Record<string, unknown> = {}) => ({ card: C(1), kind: 'permission', action: 'fileChange', outcome: null, fields: { reason: 'Update the notes' },
  paths: [{ path: 'CHANGELOG.md', change: 'update' }, { path: 'docs/parser.md', change: 'add' }], choices: both, ...o });
const cmdCard = (o: Record<string, unknown> = {}) => ({ card: C(2), kind: 'permission', action: 'command', outcome: null,
  fields: { command: 'npm run docs:build', cwd: '~/projects/example-app', kind: 'Input to a running command' }, choices: both, ...o });
const inputCard = (o: Record<string, unknown> = {}) => ({ card: C(3), kind: 'input', action: 'input', outcome: null, fields: {},
  questions: [{ id: 'q1', header: 'Version', question: 'Which version heading should the notes use?', options: ['1.4.0', 'Unreleased'], other: false, secret: false },
    { id: 'q2', header: 'Token', question: 'Paste the token', options: [], other: false, secret: true }],
  choices: [{ choice: 'answer', label: 'Send answers', disabled: false }], ...o });
const entry = (o: Record<string, unknown> = {}) => parseOwnedList([{ handle: H, session: TH, title: 'Codex · example-app', profile: 'p-codex', profileLabel: 'Default',
  state: 'controlled', active: false, prompt: 'idle', requests: [fileCard(), inputCard()], visibility: 'Codex Desktop / VS Code visibility not verified for this thread', warnings: [],
  notice: null, hidden: 0, ...o }])[0]!;
const row = { id: 9, agent: 'codex', profileId: 'p-codex', nativeId: TH, title: 'Release notes draft', live: { lifecycle: 'waiting-for-permission', confidence: 'confirmed', health: 'connected' } };
const render = (e = entry(), r: unknown = row) => renderToStaticMarkup(createElement(OwnedControls, { entry: e, row: r, call: async () => null }));
const btn = (html: string, name: string) => { const m = html.match(new RegExp(`<button([^>]*)>(?:<svg(?:(?!<button)[\\s\\S])*?</svg>)?${name}</button>`)); assert.ok(m, `button ${name}`); return m[1]!; };
const disabledButton = (html: string, name: string) => /aria-disabled="true"/.test(btn(html, name));

test('region: named heading, identity, Native identity disclosure, visibility line', () => {
  const html = render();
  assert.match(html, /<section[^>]*aria-labelledby="owned-heading-[^"]+"/);
  assert.match(html, /<h2[^>]*id="owned-heading-[^"]+"[^>]*>Owned controls<\/h2>/);
  assert.match(html, />Codex · Default · Release notes draft</);
  assert.match(html, /<details[^>]*><summary[^>]*>Native identity<\/summary>[\s\S]*Thread 00000000-0000-4000-8000-00000000b001 · app-server 0\.160\.0/);
  assert.match(html, />Codex Desktop \/ VS Code visibility not verified for this thread</);
  assert.match(render(entry(), null), />Codex · example-app · Default</, 'before a row matches: main\'s title, never Codex twice');
});

test('prompt: labelled textarea, Send prompt and Interrupt; no Enter-to-send; disabled without control or during a turn', () => {
  const html = render();
  assert.match(html, /<label[^>]*for="owned-prompt-[^"]+"[^>]*>Prompt<\/label>/);
  assert.match(html, /<textarea[^>]*id="owned-prompt-[^"]+"/);
  assert.ok(!disabledButton(html, 'Send prompt'), 'controlled and idle: Send prompt available');
  assert.ok(disabledButton(html, 'Interrupt'), 'no active turn: Interrupt disabled');
  const busy = render(entry({ active: true }));
  assert.ok(disabledButton(busy, 'Send prompt'));
  assert.ok(!disabledButton(busy, 'Interrupt'));
  const lost = render(entry({ state: 'unavailable', notice: 'Control unavailable — connection lost' }));
  assert.ok(disabledButton(lost, 'Send prompt') && disabledButton(lost, 'Interrupt'));
  assert.match(lost, /Sending needs current control\./);
  assert.match(lost, /role="alert"[^>]*>[\s\S]*Control unavailable — connection lost[\s\S]*Last known: Waiting for permission/);
  assert.doesNotMatch(readFileSync(new URL('../../../src/renderer/owned/OwnedControls.tsx', import.meta.url), 'utf8'), /key === 'Enter'/, 'no Enter-to-send or Enter-to-approve');
});

test('End, warnings and hidden requests are said', () => {
  const html = render(entry({ warnings: ['approvals-never', 'reviewer-not-user'], hidden: 2 }));
  assert.match(html, /<button[^>]*aria-label="End agent"[^>]*>(?:<svg[\s\S]*?<\/svg>)?End<\/button>/);
  assert.match(html, />Codex approves nothing here: approval policy is never</);
  assert.match(html, />Approvals are reviewed by Codex, not by you</);
  assert.match(html, />2 further requests not shown</);
});

test('permission card: heading, action, provenance, every field labelled, paths, scope; Deny then Allow once, both disabled on first render (300 ms guard)', () => {
  const html = render(entry({ requests: [fileCard(), cmdCard()] }));
  assert.match(html, /<h3[^>]*>Permission requested<\/h3>/);
  assert.match(html, />Edit files</);
  assert.match(html, />Codex · Default · Release notes draft · requested \d{2}:\d{2} by this connection</);
  assert.match(html, /Reason: Update the notes/);
  assert.match(html, /CHANGELOG\.md \(update\)/);
  assert.match(html, /docs\/parser\.md \(add\)/);
  assert.match(html, />Scope: this change only</);
  assert.match(html, />1 more request after this one</);
  assert.match(html, /Command: npm run docs:build/);
  assert.match(html, /Working directory: ~\/projects\/example-app/);
  assert.match(html, /Kind: Input to a running command/);
  assert.match(html, />Scope: this command only</);
  const card = html.slice(html.indexOf('Edit files'));
  assert.ok(card.indexOf('>Deny<') < card.indexOf('>Allow once<'), 'Deny first');
  assert.ok(disabledButton(html, 'Deny') && disabledButton(html, 'Allow once'), 'nothing answerable before the owner could see it');
});

test('a card\'s own disabled reason is text; an unreadable card shows no detail and offers Deny only', () => {
  const blind = render(entry({ requests: [fileCard({ paths: [], choices: [{ choice: 'accept', label: 'Allow once', disabled: 'File list unavailable' }, { choice: 'decline', label: 'Deny', disabled: false }] })] }));
  assert.match(blind, />Allow once is off: File list unavailable</);
  const bad = render(entry({ requests: [fileCard({ fields: { surprise: 'x' } })] }));
  assert.match(bad, />Allow once is off: Request detail unreadable</);
  assert.doesNotMatch(bad, /Update the notes/);
});

test('input card: Input requested, questions as radio groups with nothing chosen, secret as a password field, Send answer', () => {
  const html = render(entry({ requests: [inputCard()] }));
  assert.match(html, /<h3[^>]*>Input requested<\/h3>/);
  assert.match(html, /<fieldset[^>]*><legend[^>]*>Which version heading should the notes use\?<\/legend>/);
  assert.equal((html.match(/type="radio"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /type="radio"[^>]*checked/, 'no default answer');
  assert.match(html, /<input[^>]*type="password"[^>]*maxLength="4096"|<input[^>]*maxLength="4096"[^>]*type="password"/);
  assert.ok(disabledButton(html, 'Send answer'));
  assert.doesNotMatch(html, /type="password"[^>]*value=|value=[^>]*type="password"/, 'code review L1: a secret answer never reaches a DOM attribute');
  assert.doesNotMatch(html, /Send answers/, 'the renderer ignores main\'s label');
});

test('outcomes come from main\'s list; a resolved card stays readable with Dismiss', () => {
  const words = { sent: 'Response sent', expired: 'Request expired — response not sent', disconnected: 'Request disconnected — response not sent',
    rejected: 'Response rejected — request no longer current', unknown: 'Response outcome unavailable' };
  for (const [o, w] of Object.entries(words)) {
    const html = render(entry({ requests: [cmdCard({ outcome: o })] }));
    assert.match(html, new RegExp(`>${w}<`), o);
    assert.match(html, /<button[^>]*aria-label="Dismiss"/, o);
    assert.match(html, /npm run docs:build/, 'still readable');
  }
});

test('one polite announcement region (empty on first render); agent text is plain text', () => {
  const html = render(entry({ requests: [fileCard({ fields: { reason: '<b>bold</b> [link](https://example.invalid)' } })] }));
  assert.equal((html.match(/aria-live="polite"/g) ?? []).length >= 1, true);
  assert.match(html, /&lt;b&gt;bold&lt;\/b&gt; \[link\]\(https:\/\/example\.invalid\)/);
  assert.doesNotMatch(html, /<a /);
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
const { OwnedControls: Live } = await import(new URL('../../../src/renderer/owned/OwnedControls.tsx?f4', import.meta.url).href);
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
  assert.equal(await draftAfterSent({ entry: entry({ requests: [] }) }, { status: 'sent' }, false), '', 'the sent prompt itself is cleared');
  assert.equal(await draftAfterSent({ entry: entry({ requests: [] }) }, { status: 'sent' }, true), 'second draft');
});

// GA-6 R-R5: the card's provenance time is when this window first saw it, so a remount (section switch, reopened session) keeps it
test('GA-6 R-R5: "requested hh:mm" keeps the first-seen time when the region mounts again', () => {
  const real = Date.now, t0 = new Date(2026, 0, 5, 10, 0).getTime(), later = t0 + 7 * 60_000;
  const card = cmdCard({ card: '00000000-0000-4000-8000-0000000c0a65' });
  try {
    Date.now = () => t0;
    assert.match(render(entry({ requests: [card] })), new RegExp(`requested ${hhmm(t0)} by`));
    Date.now = () => later;
    assert.match(render(entry({ requests: [card] })), new RegExp(`requested ${hhmm(t0)} by`), 'a new mount shows when the card was first seen, not now');
  } finally { Date.now = real; }
});
