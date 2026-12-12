// XAIBO-PROD-791 (V1D-T04b; review H1, cf. [L01-F2]): the external terminal Xaibo starts on Linux, and the agent it runs, must not
// inherit main's descriptors beyond 0-2 (Chromium IPC, the hook socket). Runs under node (npm test) and Electron (test:electron),
// where L01-F2 showed PTY children inheriting them. A synthetic terminal and script record every open descriptor above 2, each from
// an sh -c that the file exec'd into (a shell reading a script file holds that file open itself: dash at 10, bash at 255).
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linuxTerminalSpawner } from '../../src/main/launch/terminal-linux.ts';

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'xtermfd-')));
after(() => rmSync(base, { recursive: true, force: true }));
// collected first, written after: during a redirected compound command bash parks the old stdout on fd 10
const FDS = 'o=; n=3; while [ $n -lt 1024 ]; do [ -e /dev/fd/$n ] && o="$o $n"; n=$((n+1)); done';

test('positive control: the probe sees a descriptor a child does inherit', () => {
  const r = spawnSync('/bin/sh', ['-c', `${FDS}; printf "%s" "$o"`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore', 'pipe'] });
  assert.ok(r.stdout.trim().split(' ').includes('3'), r.stdout); // under Electron on Linux main's own leaked descriptors show too
});

test('neither the terminal nor the script it runs sees a descriptor above 2, even with descriptors open here', async () => {
  const held = [openSync(join(base, 'held-a'), 'w'), openSync(join(base, 'held-b'), 'w')]; // a descriptor without O_CLOEXEC would leak
  try {
    const term = join(base, 'fake-terminal'), script = join(base, 'run.command'), done = join(base, 'script.fds');
    writeFileSync(term, `#!/bin/sh\nexec /bin/sh -c '${FDS}; printf "%s" "$o" > "$0.fds"; [ "$1" = -e ] && exec "$2"' '${term}' "$@"\n`, { mode: 0o755 });
    writeFileSync(script, `#!/bin/sh\nexec /bin/sh -c '${FDS}; printf "%s" "$o" > "$0.tmp" && mv "$0.tmp" "$0"' '${done}'\n`, { mode: 0o700 });
    const s = linuxTerminalSpawner({ trusted: { PATH: '/usr/bin:/bin' }, dataDir: base, resolve: () => term, settleMs: 300 });
    assert.equal(await s.open(script, { envKeys: [], profileRoot: null }), true);
    for (let i = 0; i < 50 && !existsSync(done); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(readFileSync(`${term}.fds`, 'utf8').trim(), '', 'terminal');
    assert.equal(readFileSync(done, 'utf8').trim(), '', 'script');
  } finally { for (const fd of held) closeSync(fd); }
});
