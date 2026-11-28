// XAIBO-PROD-643 (V1M-T12; review M8): PR text is prepared locally from facts only, bounded in UTF-8 bytes, with every invisible or
// active character neutralized, tier and limitations first. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preparePr, MAX_BODY, MAX_TITLE } from '../../src/service/missions/pr.ts';

const facts = (o: Record<string, unknown> = {}) => ({ slug: 'm1', tier: 'small' as const, candidateHead: 'a'.repeat(40), targetHead: 'b'.repeat(40), branch: 'mission/m1/integration-12345678',
  tasks: [{ id: 'T1', title: 'Fix the parser' }], checks: [{ id: 'unit', exit: 0 }], review: { verdict: 'approve', sameFamily: false }, notes: 'present' as const, excluded: [] as string[], ...o });

test('limitations and tier come first and always include merge disabled; same-family is a limitation; a large tier without notes is incomplete', () => {
  const p = preparePr(facts());
  assert.ok(p.title.length <= MAX_TITLE && p.title.startsWith('Mission m1'));
  const lim = p.body.indexOf('merge disabled');
  assert.ok(lim >= 0 && lim < p.body.indexOf('Fix the parser'), 'limitations before the task list');
  assert.ok(p.body.includes('a'.repeat(40)) && p.body.includes('b'.repeat(40)), 'candidate and pinned target heads');
  assert.ok(preparePr(facts({ review: { verdict: 'approve', sameFamily: true } })).body.includes('same-family review'));
  assert.ok(preparePr(facts({ tier: 'large', notes: 'absent' })).body.includes('incomplete'));
});

test('free text is neutralized: controls, bidi, zero-width, line separators stripped; no live mentions, links or images; bounded in bytes on code points', () => {
  const evil = 'Fix @owner [x](https://x.invalid) ![i](y) <b>\u{202E}gnp.exe\u{200B}\u{2028}\u{7} ' + '\u{1F600}'.repeat(10);
  const p = preparePr(facts({ tasks: [{ id: 'T1', title: evil }] }));
  for (const bad of ['\u{202E}', '\u{200B}', '\u{2028}', '\u{7}']) assert.ok(!p.body.includes(bad) && !p.title.includes(bad), JSON.stringify(bad));
  const outside = p.body.replace(/\x60[^\x60]*\x60/g, '');
  assert.ok(!outside.includes('@owner'), 'no live mention outside code');
  assert.ok(!/\]\(https?:/.test(outside), 'no live link outside code');
  const many = preparePr(facts({ tasks: Array.from({ length: 2000 }, (_, i) => ({ id: 'T' + i, title: 'task ' + '\u{1F600}'.repeat(20) })) }));
  assert.ok(Buffer.byteLength(many.body, 'utf8') <= MAX_BODY);
  assert.ok(many.body.includes('merge disabled'), 'truncation keeps the limitations');
  assert.match(many.body, /\d+ more/);
  assert.ok(!many.body.includes('\u{FFFD}'), 'cut on a code-point boundary');
});

test('re-review: a long excluded list never pushes the heads and review out of the head', () => {
  const p = preparePr(facts({ excluded: Array.from({ length: 3000 }, (_, i) => 'T' + i) }));
  assert.ok(p.body.includes('a'.repeat(40)) && p.body.includes('Review:'), 'heads and review survive');
  assert.match(p.body, /\d+ more/);
});
