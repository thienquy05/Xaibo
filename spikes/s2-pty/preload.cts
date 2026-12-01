// S2 spike preload: the renderer's only PTY surface (sandboxed, context-isolated).
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('pty', {
  spawn: (cols: number, rows: number) => ipcRenderer.invoke('s2:spawn', cols, rows),
  attach: () => ipcRenderer.invoke('s2:attach'),
  input: (id: number, data: string) => ipcRenderer.send('s2:input', id, data),
  resize: (id: number, cols: number, rows: number) => ipcRenderer.send('s2:resize', id, cols, rows),
  onData: (f: (m: unknown) => void) => { ipcRenderer.on('s2:data', (_e, m) => f(m)); },
  onExit: (f: (m: unknown) => void) => { ipcRenderer.on('s2:exit', (_e, m) => f(m)); },
});
