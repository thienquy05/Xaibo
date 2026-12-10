// Sandboxed preload, one CommonJS file (R-P1-08): forwards the brokered service port and main's health messages into
// the page (P1-T06), which validates what it receives (src/shared/ipc.ts). The page's calls into main are
// `xaibo.setAgentPath(agent)`, which opens the native file dialog (P1-T12; main checks the sender and the agent id), and
// `xaibo.revealPriceOverride()` (P6-T11), which takes no argument and asks Finder to select the price override file, and
// `xaibo.startup(request)` (P6-T10 unit 1), Start at login read/save, parsed again in main.
const { contextBridge, ipcRenderer } = require('electron') as typeof import('electron');

ipcRenderer.on('port', (e) => window.postMessage('xaibo-port', '*', e.ports));
ipcRenderer.on('health', (_e, health: unknown) => window.postMessage(health, '*'));
// P4-T02: main's window hide/show (src/main/window.ts; page visibility does not follow hide() on macOS).
ipcRenderer.on('visible', (_e, on: unknown) => window.postMessage({ xaiboVisible: on === true }, '*'));
// P3-T10: `paintAck(delta)` reports a painted delta id; main records it only under XAIBO_PERF_TRACE=1.
contextBridge.exposeInMainWorld('xaibo', {
  setAgentPath: (agent: string) => ipcRenderer.send('set-agent-path', String(agent)),
  importCatalog: () => ipcRenderer.send('import-catalog'), // XAIBO-PROD-595: no argument; main opens the native dialog
  paintAck: (delta: number) => ipcRenderer.send('paint-ack', Number(delta)),
  paintStats: (stats: unknown) => ipcRenderer.send('paint-stats', stats), // V1B-T12a (XAIBO-PROD-720): numbers only; parsed in main
  revealPriceOverride: () => ipcRenderer.invoke('reveal-price-override') as Promise<unknown>,
  startup: (request: unknown) => ipcRenderer.invoke('startup', request) as Promise<unknown>,
  metrics: (request: unknown) => ipcRenderer.invoke('metrics', request) as Promise<unknown>, // XAIBO-PROD-721 (V1B-T12b): Diagnostics page or export; parsed in main
  grant: (request: unknown) => ipcRenderer.invoke('grant', request) as Promise<unknown>, // XAIBO-PROD-597: ids only; main parses and confirms natively
  confirmApply: (request: unknown) => ipcRenderer.invoke('confirm-apply', request) as Promise<unknown>, // XAIBO-PROD-600: kind and preview id only
  launch: (request: unknown) => ipcRenderer.invoke('launch', request) as Promise<unknown>, // XAIBO-PROD-623: options, preview, launch; parsed in main
  worktree: (request: unknown) => ipcRenderer.invoke('worktree', request) as Promise<unknown>, // XAIBO-PROD-702: New worktree asks; parsed in main, ids minted there
  mission: (request: unknown) => ipcRenderer.invoke('mission', request) as Promise<unknown>, // XAIBO-PROD-648: run ids only; parsed in main, approve/resume confirmed natively
  // XAIBO-PROD-689 (V1A-T03b): terminal ops on opaque handles, parsed in main; main's terminal messages, validated by the page
  pty: (request: unknown) => ipcRenderer.invoke('pty', request) as Promise<unknown>,
  onPty: (fn: (m: unknown) => void) => { const l = (_e: unknown, m: unknown) => fn(m); ipcRenderer.on('pty', l); return () => { ipcRenderer.removeListener('pty', l); }; },
  // XAIBO-PROD-709 (V1A-T05b): Owned controls ops on opaque handles, parsed in main (start refused there); main's channel list, validated by the page
  owned: (request: unknown) => ipcRenderer.invoke('owned', request) as Promise<unknown>,
  onOwned: (fn: (m: unknown) => void) => { const l = (_e: unknown, m: unknown) => fn(m); ipcRenderer.on('owned', l); return () => { ipcRenderer.removeListener('owned', l); }; },
  // XAIBO-PROD-710 (V1A-T06b): Agent protocol ops on opaque handles and tokens, parsed in main; main's channel list, validated by the page
  acp: (request: unknown) => ipcRenderer.invoke('acp', request) as Promise<unknown>,
  onAcp: (fn: (m: unknown) => void) => { const l = (_e: unknown, m: unknown) => fn(m); ipcRenderer.on('acp', l); return () => { ipcRenderer.removeListener('acp', l); }; },
  // V1C-T08c: MCP interrupt requests: list, Review and dismiss by request id only (parsed in main); main's list, validated by the page
  mcpControl: (request: unknown) => ipcRenderer.invoke('mcp-control', request) as Promise<unknown>,
  onMcpControl: (fn: (m: unknown) => void) => { const l = (_e: unknown, m: unknown) => fn(m); ipcRenderer.on('mcpControl', l); return () => { ipcRenderer.removeListener('mcpControl', l); }; },
});
