// XAIBO-PROD-691 (V1A-T12a; design §4 DD5 rev 2, D-A-04): every icon is a Lucide icon from lucide-react 1.85.0 per the §4 map; the
// legacy icon ids stay the API. Each mapped name exists as a real Lucide module (never redrawn paths).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { ICON_IDS, LUCIDE } from '../../../src/renderer/status/icons.ts';

const MAP: Record<string, string> = {
  dashboard: 'layout-dashboard', session: 'messages-square', map: 'network', settings: 'settings', missions: 'target',
  busy: 'activity', permission: 'shield-alert', input: 'message-circle-question-mark', idle: 'circle-pause', hourglass: 'hourglass', ended: 'circle-check',
  error: 'circle-x', unknown: 'circle-help', 'clock-gap': 'clock-alert', 'evidence-solid': 'dot', 'evidence-open': 'circle-dashed', 'evidence-dashed': 'circle-dashed',
  check: 'check', link: 'link', unlink: 'unlink', external: 'square-arrow-out-up-right', control: 'shield-check', settle: 'list-end', branch: 'git-branch',
  finding: 'triangle-alert', close: 'x', back: 'arrow-left', more: 'ellipsis', information: 'info', search: 'search', chevron: 'chevron-right',
  'chevron-down': 'chevron-down', first: 'chevrons-up', latest: 'chevrons-down', 'panel-close': 'panel-bottom-close', 'panel-open': 'panel-bottom-open',
  accessibility: 'accessibility', terminal: 'terminal', stop: 'square', folder: 'folder', file: 'file', pin: 'pin', trash: 'trash-2', restore: 'undo-2',
  loading: 'loader-circle', resume: 'play', fork: 'git-fork', filter: 'list-filter', agent: 'bot', tokens: 'coins', cost: 'dollar-sign', refresh: 'rotate-cw', launch: 'rocket',
  deny: 'ban', interrupt: 'circle-pause', send: 'play', // XAIBO-PROD-709 (V1A-T05b; §4 rows, mock D-A-14)
};

test('the §4 map: each icon id names its Lucide icon', () => {
  assert.deepEqual(LUCIDE, MAP);
  assert.deepEqual([...ICON_IDS].sort(), Object.keys(MAP).sort());
});

test('every mapped name is a real lucide-react 1.85.0 icon module', () => {
  for (const name of new Set(Object.values(LUCIDE))) {
    assert.ok(existsSync(new URL(`../../../node_modules/lucide-react/dist/esm/icons/${name}.mjs`, import.meta.url)), name);
  }
});

test('the rendered component map in StatusBadge.tsx draws exactly the mapped Lucide icon for every id (code review 9)', () => {
  const src = readFileSync(new URL('../../../src/renderer/status/StatusBadge.tsx', import.meta.url), 'utf8');
  const pascal = (k: string) => k.split('-').map((w) => w[0]!.toUpperCase() + w.slice(1)).join('');
  for (const [id, name] of Object.entries(LUCIDE)) {
    const key = /^[a-z]+$/.test(id) ? id : `'${id}'`;
    assert.match(src, new RegExp(`[{ ,]${key.replace(/[-']/g, (c) => (c === '-' ? '\\-' : c))}: ${pascal(name)}[,\\n]`), `${id} -> ${pascal(name)}`);
  }
});
