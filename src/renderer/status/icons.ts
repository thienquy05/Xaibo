// Design §4 icons (XAIBO-PROD-691, V1A-T12a; DD5 rev 2, D-A-04): every icon is a Lucide icon from lucide-react 1.85.0, drawn by
// StatusBadge.tsx's Icon. The legacy ids stay the API, so a call site names a meaning and this map names its §4 Lucide icon. The pixel
// logo is the only hand-drawn exception. One icon per meaning: add an id here (with its §4 row) when a surface needs a new meaning.
export const LUCIDE = {
  dashboard: 'layout-dashboard', session: 'messages-square', map: 'network', settings: 'settings', missions: 'target',
  busy: 'activity', permission: 'shield-alert', input: 'message-circle-question-mark', idle: 'circle-pause', hourglass: 'hourglass', ended: 'circle-check',
  error: 'circle-x', unknown: 'circle-help', 'clock-gap': 'clock-alert', 'evidence-solid': 'dot', 'evidence-open': 'circle-dashed', 'evidence-dashed': 'circle-dashed',
  check: 'check', link: 'link', unlink: 'unlink', external: 'square-arrow-out-up-right', control: 'shield-check', settle: 'list-end', branch: 'git-branch',
  finding: 'triangle-alert', close: 'x', back: 'arrow-left', more: 'ellipsis', information: 'info', search: 'search', chevron: 'chevron-right',
  'chevron-down': 'chevron-down', first: 'chevrons-up', latest: 'chevrons-down', 'panel-close': 'panel-bottom-close', 'panel-open': 'panel-bottom-open',
  accessibility: 'accessibility', terminal: 'terminal', stop: 'square', folder: 'folder', file: 'file', pin: 'pin', trash: 'trash-2', restore: 'undo-2',
  loading: 'loader-circle', resume: 'play', fork: 'git-fork', filter: 'list-filter', agent: 'bot', tokens: 'coins', cost: 'dollar-sign', refresh: 'rotate-cw', launch: 'rocket',
  deny: 'ban', interrupt: 'circle-pause', send: 'play', // XAIBO-PROD-709 (V1A-T05b; §4 rows, mock D-A-14)
} as const;

export type IconId = keyof typeof LUCIDE;
export const ICON_IDS = Object.keys(LUCIDE) as IconId[];
