// XAIBO-PROD-792 (V1D-T04c; L01-F2, design review R1): no child started through the shared spawn module sees a descriptor of this
// process beyond 0-2. Under Electron on Linux (test:electron, ELECTRON_RUN_AS_NODE) the parent holds descriptors without close-on-exec
// and libuv closes none beyond stdio (measured 10, 15, 16), so this fails there without the wrapper. Linux only: the wrapper is
// Linux only (measured on macOS: the packaged app's children see 0-2, but node --test hands its own fd 10 to every child).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hold, run, runSync } from '../../src/service/spawn.ts';

const skip = process.platform !== 'linux' && 'Linux only (the descriptor-closing wrapper)';

const FDS = ['-c', 'for f in /dev/fd/*; do echo "FD:${f##*/}"; done'];
const env = { PATH: '/usr/bin:/bin' };
const above2 = (out: string) => [...out.matchAll(/FD:(\d+)/g)].map((m) => Number(m[1])).filter((n) => n > 2);
const ok = (fds: number[]) => assert.ok(fds.length <= 1, String(fds)); // at most the glob's own directory descriptor

test('run(), liveness run() and runSync(): the child sees no descriptor above 2', { timeout: 20_000, skip }, async () => {
  ok(above2((await run('/bin/sh', FDS, { timeoutMs: 5_000, maxBytes: 1 << 16, env })).stdout.toString()));
  ok(above2((await run('/bin/sh', FDS, { timeoutMs: 5_000, maxBytes: 1 << 16, env, liveness: true })).stdout.toString()));
  ok(above2(runSync('/bin/sh', FDS, { timeoutMs: 5_000, maxBytes: 1 << 16, env })!.toString()));
});

test('hold(): the child sees no descriptor above 2', { timeout: 20_000, skip }, async () => {
  const lines: string[] = [];
  await new Promise<void>((resolve) => { hold('/bin/sh', FDS, { env, onLine: (l) => lines.push(l), onExit: () => resolve() }); });
  ok(above2(lines.join('\n')));
});
