// V1C-T08b (security review M1), R-c-4, V1C-CL T-Rc4/P30: every native sheet main opens goes through here and is counted, so an MCP
// interrupt dialog never queues behind another one (busy()). The count goes down in finally, whether the sheet resolves or rejects.
// Type imports only: the caller passes Electron's dialog.
import type { BrowserWindow, Dialog, MessageBoxOptions, OpenDialogOptions, SaveDialogOptions } from 'electron';

let open = 0;
export const busy = (): boolean => open > 0;
export async function counted<T>(f: () => Promise<T>): Promise<T> {
  open++;
  try { return await f(); } finally { open--; }
}

/** Message, open and save sheets on our window; the save sheet without a window (tray, menu) is counted too. */
export const sheets = (dialog: Pick<Dialog, 'showMessageBox' | 'showOpenDialog' | 'showSaveDialog'>) => ({
  box: (w: BrowserWindow, o: MessageBoxOptions) => counted(() => dialog.showMessageBox(w, o)),
  openSheet: (w: BrowserWindow, o: OpenDialogOptions) => counted(() => dialog.showOpenDialog(w, o)),
  saveSheet: (w: BrowserWindow | null, o: SaveDialogOptions) => counted(() => (w ? dialog.showSaveDialog(w, o) : dialog.showSaveDialog(o))),
});
