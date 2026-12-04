// P4-T01 (design §3.1–§3.2, §4), XAIBO-PROD-691 (V1A-T12a; design delta 5 DD5-01, DD5-05, §3.1 rev 2 palette): status presentation.
// Exceptions, not defaults: confirmed prints no suffix (its evidence stays in the accessible text); inferred and heuristic print
// "· inferred"; the lifecycle icon always leads and the evidence glyph follows (dot confirmed, dashed otherwise); assistive tech hears the
// state and its exact tier ("Busy, heuristic evidence"); heuristic waits read "Probably waiting"; missing evidence is Unknown, never Idle;
// Ended is success.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusPresentation } from '../../../src/renderer/status/presentation.ts';
import { ICON_IDS } from '../../../src/renderer/status/icons.ts';
import { LIFECYCLES } from '../../../src/shared/ipc.ts';

const CONF = ['confirmed', 'inferred', 'heuristic'] as const;
const NAME = { idle: 'Idle', busy: 'Busy', 'waiting-for-permission': 'Waiting for permission', 'needs-input': 'Needs input', error: 'Error', ended: 'Ended', unknown: 'Unknown' } as const;
const ICON = { idle: 'idle', busy: 'busy', 'waiting-for-permission': 'permission', 'needs-input': 'input', error: 'error', ended: 'ended', unknown: 'unknown' } as const;
const TONE = { idle: 'muted', busy: 'accent', 'waiting-for-permission': 'warning', 'needs-input': 'warning', error: 'danger', ended: 'success', unknown: 'muted' } as const;

test('all 21 lifecycle × confidence pairs: DD5-01 label, one leading icon, complete accessible evidence, rev 2 tone', () => {
  let n = 0;
  for (const l of LIFECYCLES) for (const c of CONF) {
    const p = statusPresentation(l, c);
    const wait = c === 'heuristic' && (l === 'waiting-for-permission' || l === 'needs-input');
    const label = wait ? 'Probably waiting' : c === 'confirmed' ? NAME[l] : `${NAME[l]} · inferred`;
    assert.equal(p.label, label, `${l}/${c}`);
    assert.equal(p.accessible, `${wait ? 'Probably waiting' : NAME[l]}, ${c} evidence`, `${l}/${c}`);
    assert.equal(p.icon, ICON[l], 'the lifecycle icon always leads (§3.1 rev 2)');
    assert.equal(p.evidence, c === 'confirmed' ? null : c === 'inferred' ? 'evidence-open' : 'evidence-dashed', 'uncertain evidence adds the dashed glyph; confirmed adds no dot (DD5-05, owner default 2026-12-02)');
    assert.equal(p.tone, TONE[l]);
    assert.ok(ICON_IDS.includes(p.icon) && (p.evidence === null || ICON_IDS.includes(p.evidence)), 'only designed icons');
    assert.doesNotMatch(p.label, /confirmed|heuristic/, 'the default and the internal tier word are not printed');
    n++;
  }
  assert.equal(n, 21);
});

test('a heuristic wait names its underlying lifecycle in the detail and never claims an observed prompt', () => {
  const p = statusPresentation('waiting-for-permission', 'heuristic', ['Probably waiting']);
  assert.equal(p.label, 'Probably waiting');
  assert.equal(p.detail, 'Underlying state: Waiting for permission (heuristic, no observed prompt)');
  assert.deepEqual(p.reasons, [], '"Probably waiting" is the label, not a separate reason');
  assert.equal(statusPresentation('needs-input', 'heuristic').detail, 'Underlying state: Needs input (heuristic, no observed prompt)');
  assert.equal(statusPresentation('waiting-for-permission', 'confirmed').detail, null);
});

test('missing lifecycle or confidence is Unknown with heuristic evidence and "No eligible state evidence", never Idle or a hidden confirmed', () => {
  for (const [l, c] of [[null, null], [null, 'confirmed'], ['idle', null]] as const) {
    const p = statusPresentation(l, c);
    assert.equal(p.label, 'Unknown · inferred');
    assert.equal(p.accessible, 'Unknown, heuristic evidence');
    assert.equal(p.icon, 'unknown');
    assert.equal(p.evidence, 'evidence-dashed');
    assert.equal(p.tone, 'muted');
    assert.equal(p.detail, 'No eligible state evidence');
    assert.doesNotMatch(p.label, /Idle/);
  }
});

test('reasons: Finishing… (settle, muted) and Background work (branch, accent) stay inline words after the pill; unknown reasons dropped', () => {
  const p = statusPresentation('busy', 'confirmed', ['Finishing…', 'Background work', 'something else']);
  assert.equal(p.label, 'Busy', 'a reason never changes lifecycle or confidence');
  assert.deepEqual(p.reasons, [
    { label: 'Finishing…', icon: 'settle', tone: 'muted' },
    { label: 'Background work', icon: 'branch', tone: 'accent' },
  ]);
});
