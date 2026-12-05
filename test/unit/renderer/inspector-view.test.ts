// XAIBO-PROD-727 (V1B-T09b; S-17, FR-35, design §6.16.3, §6.16.6, copy rows §8, D-B-07): the Tools and skills view model in
// agent-map/inspector-view.ts. Facets read Observed with source, scope and read time, or Unknown with the reason the service
// gave; the per-kind facet labels (Loaded/Connected, Activated/Called); the filter and the 50-item client pages; gap texts;
// per-agent source limits; and the empty, failure and absence wording. Nothing is inferred from a name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INSPECTOR_GAP_REASONS, INSPECTOR_GAP_SOURCES, INSPECTOR_REASONS, INSPECTOR_SOURCES, type InspectorItem } from '../../../src/shared/ipc.ts';
import { ABSENCE_NOTE, EMPTY, facetLabels, facetSpoken, facetText, FILTER_LABEL, FILTERS, gapText, kindText, limits, PAGE, READ_FAILED, REASON, shown } from '../../../src/renderer/agent-map/inspector-view.ts';
import { formatTime } from '../../../src/renderer/model.ts';

const AT = Date.UTC(2030, 3, 18, 9, 30);
const item = (kind: 'skill' | 'server', name: string): InspectorItem => ({ kind, name,
  configured: { state: 'observed', source: kind === 'skill' ? 'skill-manifest' : 'user-config', scope: 'profile', at: AT },
  loaded: { state: 'unknown', reason: 'runtime-unverified' }, called: { state: 'unknown', reason: 'no-invocation-mapping' } });

test('facet labels follow the item kind; the placeholder row names both', () => {
  assert.deepEqual(facetLabels('skill'), ['Configured', 'Loaded', 'Activated']);
  assert.deepEqual(facetLabels('server'), ['Configured', 'Connected', 'Called']);
  assert.deepEqual(facetLabels(null), ['Configured', 'Loaded / Connected', 'Called / Activated']);
  assert.equal(kindText('skill'), 'Skill · This profile');
  assert.equal(kindText('server'), 'Tool server · This profile');
});

test('an observed facet keeps its own source, scope and time; config sources read "read [time]"', () => {
  assert.equal(facetText(item('server', 'a').configured), `Observed · User config · This profile · read ${formatTime(AT)}`);
  assert.equal(facetText(item('skill', 'a').configured), `Observed · Skill manifest · This profile · read ${formatTime(AT)}`);
  assert.equal(facetText({ state: 'observed', source: 'tool-call', scope: 'profile', at: AT }), `Observed · Tool call · This profile · ${formatTime(AT)}`);
});

test('an unknown facet reads Unknown — [reason]; every service reason and source has words', () => {
  assert.equal(facetText({ state: 'unknown', reason: 'runtime-unverified' }), 'Unknown — runtime inventory not verified');
  assert.equal(facetText({ state: 'unknown', reason: 'no-runtime-status' }), 'Unknown — no collected runtime status');
  assert.equal(facetText({ state: 'unknown', reason: 'no-invocation-mapping' }), 'Unknown — no verified invocation mapping');
  assert.equal(facetText({ state: 'unknown', reason: 'no-inventory' }), 'Unknown — no verified inventory evidence');
  assert.equal(facetText({ state: 'unknown', reason: 'gemini-deferred' }), 'Unknown — Gemini qualification deferred');
  for (const r of INSPECTOR_REASONS) assert.ok(REASON[r] && !/undefined/.test(facetText({ state: 'unknown', reason: r })), r);
  for (const s of INSPECTOR_SOURCES) assert.ok(!/undefined/.test(facetText({ state: 'observed', source: s, scope: 'profile', at: AT })), s);
});

test('review L2: a facet is spoken as [item], [facet]: [value]; source, scope, observed time (copy row §8)', () => {
  assert.equal(facetSpoken('srv', 'Configured', item('server', 'srv').configured), `srv, Configured: Observed; source User config, scope This profile, observed ${formatTime(AT)}`);
  assert.equal(facetSpoken('srv', 'Connected', item('server', 'srv').loaded), 'srv, Connected: Unknown — runtime inventory not verified; observed unavailable');
});

test('filter All / Skills / Tool servers and 50-item pages, over the order the service gave', () => {
  assert.deepEqual(FILTERS.map((f) => FILTER_LABEL[f]), ['All', 'Skills', 'Tool servers']);
  assert.equal(PAGE, 50);
  const items = [...Array.from({ length: 60 }, (_, i) => item('skill', `s${i}`)), ...Array.from({ length: 3 }, (_, i) => item('server', `m${i}`))];
  const all = shown(items, 'all', PAGE);
  assert.equal(all.rows.length, 50);
  assert.equal(all.total, 63);
  assert.equal(all.rows[0]!.name, 's0');
  assert.equal(shown(items, 'all', PAGE * 2).rows.length, 63);
  assert.deepEqual(shown(items, 'server', PAGE).rows.map((r) => r.name), ['m0', 'm1', 'm2']);
  assert.equal(shown(items, 'skill', PAGE).total, 60);
  assert.deepEqual(shown([], 'all', PAGE), { rows: [], total: 0 });
});

test('gap texts name the source and why; every gap source and reason has words', () => {
  assert.equal(gapText({ source: 'claude-user-config', reason: 'too-large' }), 'Claude user config not read: too large');
  assert.equal(gapText({ source: 'claude-skills', reason: 'unreadable' }), 'Claude personal skills not read: unreadable');
  assert.equal(gapText({ source: 'codex-config', reason: 'location-unverified' }), 'Codex config not read: location not verified');
  for (const s of INSPECTOR_GAP_SOURCES) for (const r of INSPECTOR_GAP_REASONS) assert.ok(!/undefined/.test(gapText({ source: s, reason: r })));
});

test('source limits per agent; the empty, failure and absence wording', () => {
  assert.deepEqual(limits('claude'), ['Plugin-provided servers and skills are not read.', 'Project and local scopes are not read.']);
  assert.deepEqual(limits('codex'), ['Codex skills are not read: location not verified.', 'Enabled flags are not read.', 'Project scopes are not read.']);
  assert.deepEqual(limits('agy'), []);
  assert.deepEqual(limits(null), []);
  assert.equal(EMPTY, 'No eligible inventory observations');
  assert.equal(READ_FAILED, 'Unknown — evidence read failed');
  assert.equal(ABSENCE_NOTE, 'Missing evidence does not prove absence.');
});
