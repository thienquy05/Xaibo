// XAIBO-PROD-625 (P7-T06; design §3.2, §6.9, C27): the ownership badge's view model. Each state has its design icon and exact
// words; every MVP session is Observed externally (no authoritative control or detached evidence exists yet); a provisional
// launch row is Ownership unavailable until evidence binds it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OWNERSHIP_ICON, ownershipOf, spokenPrefix } from '../../../src/renderer/status/ownership-view.ts';
import { OWNERSHIP_TEXT } from '../../../src/service/status/ownership.ts';
import { ICON_IDS } from '../../../src/renderer/status/icons.ts';
import type { SessionRow } from '../../../src/shared/ipc.ts';

test('ownership view: icons from the design set, exact words, sessions observed externally', () => {
  assert.deepEqual(OWNERSHIP_ICON, { 'observed-externally': 'external', 'controlled-here': 'control', detached: 'unlink', unavailable: 'unknown', 'control-lost': 'unknown' });
  for (const id of Object.values(OWNERSHIP_ICON)) assert.ok(ICON_IDS.includes(id), id);
  assert.deepEqual([OWNERSHIP_TEXT['observed-externally'], OWNERSHIP_TEXT['controlled-here'], OWNERSHIP_TEXT.detached, OWNERSHIP_TEXT.unavailable],
    ['Observed externally', 'Controlled here', 'Ownership: Detached', 'Ownership unavailable — awaiting session evidence']);
  const row = { id: 1, agent: 'claude', live: { lifecycle: 'idle', confidence: 'confirmed', health: 'detached' } } as unknown as SessionRow;
  assert.equal(ownershipOf(row), 'observed-externally', 'health Detached never becomes ownership');
});

test('625 a11y review: every badge reads as the Ownership field (a hidden prefix where the words lack it)', () => {
  assert.deepEqual([spokenPrefix('observed-externally'), spokenPrefix('controlled-here'), spokenPrefix('detached'), spokenPrefix('unavailable')], ['Ownership: ', 'Ownership: ', '', '']);
});

// XAIBO-PROD-705 (V1A-T07 follow-up): every badge follows the bound embedded terminal through one rule
test('ownership follows a running, controlled terminal bound to the session; lost is unavailable; anything else is observation', async () => {
  const { ownershipOf } = await import('../../../src/renderer/status/ownership-view.ts');
  const t = (session: number | null, authority: 'controlled' | 'unbound' | 'lost', running = true) => ({ handle: `h-${session}-${authority}`, title: 'T', session, authority, running, exit: running ? null : { code: 0, signal: null }, cols: 80, rows: 24, launch: null });
  assert.equal(ownershipOf({ id: 4 }, [t(4, 'controlled')]), 'controlled-here');
  assert.equal(ownershipOf({ id: 4 }, [t(4, 'lost')]), 'control-lost');
  const { OWNERSHIP_VIEW_TEXT } = await import('../../../src/renderer/status/ownership-view.ts');
  assert.equal(OWNERSHIP_VIEW_TEXT['control-lost'], 'Ownership unavailable', '705 review M1: a lost session is not awaiting session evidence (design §6.15.2)');
  assert.equal(OWNERSHIP_VIEW_TEXT.unavailable, 'Ownership unavailable — awaiting session evidence');
  assert.equal(ownershipOf({ id: 4 }, [t(4, 'controlled', false)]), 'observed-externally', 'an exited terminal holds nothing');
  assert.equal(ownershipOf({ id: 4 }, [t(5, 'controlled'), t(null, 'unbound')]), 'observed-externally');
  assert.equal(ownershipOf({ id: 4 }), 'observed-externally');
  assert.equal(ownershipOf({ id: 4 }, [t(4, 'controlled', false), t(4, 'controlled')]), 'controlled-here', 'the running one counts');
});
