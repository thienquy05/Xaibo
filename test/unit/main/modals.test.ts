// V1C-CL T-Rc4/P30 (XAIBO-PROD-781; R-c-4, security review M1): every native sheet main opens is counted, so an MCP interrupt offer waits
// while one is showing. counted() raises the count for the sheet's whole life and lowers it in finally (resolve or reject); busy() reads
// that same count; the save sheet without a window is counted too; and no dialog.show* call in src/main sits outside src/main/modals.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { busy, counted, sheets } from '../../../src/main/modals.ts';

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: Error) => void;
  const p = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { p, resolve, reject };
}

test('R-c-4: counted() is busy while a sheet shows and back to idle after it resolves or rejects', async () => {
  assert.equal(busy(), false);
  const a = deferred<string>();
  const r = counted(() => a.p);
  assert.equal(busy(), true);
  a.resolve('done');
  assert.equal(await r, 'done');
  assert.equal(busy(), false);
  const b = deferred<string>();
  const q = counted(() => b.p);
  assert.equal(busy(), true);
  b.reject(new Error('synthetic'));
  await assert.rejects(q, /synthetic/);
  assert.equal(busy(), false);
});

test('R-c-4: message, open and save sheets (the save sheet with and without a window) are counted', async () => {
  const pending: { name: string; args: unknown[]; d: ReturnType<typeof deferred<unknown>> }[] = [];
  const show = (name: string) => (...args: unknown[]) => { const d = deferred<unknown>(); pending.push({ name, args, d }); return d.p; };
  const s = sheets({ showMessageBox: show('box'), showOpenDialog: show('open'), showSaveDialog: show('save') } as never);
  const win = {} as never;
  const calls = [s.box(win, { message: 'x' }), s.openSheet(win, {}), s.saveSheet(win, {}), s.saveSheet(null, { title: 't' })];
  assert.equal(busy(), true);
  assert.deepEqual(pending.map((p) => [p.name, p.args.length]), [['box', 2], ['open', 2], ['save', 2], ['save', 1]], 'no window: the window-less overload');
  for (const [i, p] of pending.entries()) {
    if (i === 1) p.d.reject(new Error('synthetic')); else p.d.resolve({});
    await calls[i]!.catch(() => undefined);
    assert.equal(busy(), i < pending.length - 1, `after sheet ${i}`);
  }
});

test('T-Rc4 static: no dialog.show* call in src/main outside src/main/modals.ts', () => {
  const root = path.join(import.meta.dirname, '../../../src/main');
  const hits: string[] = [];
  for (const f of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(c|m)?tsx?$/.test(f) || f === 'modals.ts') continue;
    readFileSync(path.join(root, f), 'utf8').split('\n').forEach((l, i) => { if (/\bshow[A-Z]\w*(Dialog|Box)\b|\[\s*['"`]show/.test(l)) /* review L1: any show*Dialog/Box name, bracket access or destructured alias */ hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});
