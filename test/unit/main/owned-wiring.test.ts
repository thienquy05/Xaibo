// XAIBO-PROD-709 (V1A-T05b; design .handoff/v1a-t05b-design.md review L5): the preload exposes exactly the owned invoke and its push
// listener (removable); main's 'owned' handler takes our window only and never a start from the renderer (the launch flow starts in process).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');

test('preload: owned(request) invokes the owned channel; onOwned subscribes to it and returns its removal', () => {
  const pre = read('src/main/preload.cts');
  assert.match(pre, /owned: \(request: unknown\) => ipcRenderer\.invoke\('owned', request\)/);
  assert.match(pre, /onOwned: \(fn: \(m: unknown\) => void\) => \{[^\n]*ipcRenderer\.on\('owned', l\)[^\n]*removeListener\('owned', l\)/);
});

test('index: the owned handler checks our window and refuses start from the renderer', () => {
  const idx = read('src/main/index.ts');
  const line = idx.split('\n').find((l) => l.includes("ipcMain.handle('owned'")) ?? '';
  assert.match(line, /fromOurWindow\(e, win\)/);
  assert.match(line, /owned\.fromRenderer\(e\.sender\.id, request\)/, 'code review L4: the behaviourally tested renderer entry (never start)');
  assert.match(idx, /homeOf\(/, 'code review L5: the tested profile-to-home step');
});
