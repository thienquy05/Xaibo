// XAIBO V1A-T05 (OQ-V1A-2; design .handoff/v1a-t05-design.md "Bindings", review L2): vendors the Codex app-server TypeScript bindings.
// Runs the detected `codex` (refused unless --version prints exactly the pin) with `app-server generate-ts` (no --experimental) under
// the zero-network audit profile (test/e2e/audit.sb) with fresh temp HOME, CODEX_HOME and XDG dirs and a fixed PATH (never a
// sign-in, never the owner's profile), then copies only the `import type` closure of the allowlisted roots into generated/, with
// `.ts` added to each relative specifier (nodenext) and the doc-comment lines FR-44's static guard over src/ forbids dropped (a
// URL, a headless command name), and writes STAMP.json { codex, command, codexSha256, files }. --check regenerates
// and compares instead (owner/gate step). sandbox-exec does not nest: run it outside any other sandbox.
// Usage: node scripts/gen-appserver-bindings.ts [--check]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const PIN = '0.160.0';
const COMMAND = 'codex app-server generate-ts --out <tmp>';
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT = join(ROOT, 'src/service/adapters/codex/appserver/generated');
const PROFILE = join(ROOT, 'test/e2e/audit.sb');
/** The allowlisted methods' params and responses, the server requests Xaibo answers, the notifications it reads, and RequestId.
 *  thread/resume, thread/fork and thread/read stay as types only (review M3: unreachable at runtime until the live check). */
const ROOTS = ['InitializeParams', 'InitializeResponse', 'RequestId',
  ...['ThreadStart', 'ThreadResume', 'ThreadFork', 'ThreadRead', 'ThreadLoadedList', 'TurnStart', 'TurnInterrupt'].flatMap((m) => [`v2/${m}Params`, `v2/${m}Response`]),
  ...['CommandExecutionRequestApproval', 'FileChangeRequestApproval', 'PermissionsRequestApproval', 'ToolRequestUserInput'].flatMap((m) => [`v2/${m}Params`, `v2/${m}Response`]),
  ...['ErrorNotification', 'ThreadStartedNotification', 'ThreadStatusChangedNotification', 'TurnStartedNotification', 'TurnCompletedNotification',
    'ServerRequestResolvedNotification', 'ItemStartedNotification'].map((n) => `v2/${n}`)];
const URL_COMMENT = /^\s*(?:\/\/|\/?\*).*(?:\b[a-z]+:\/\/|codex\s+exec\b|claude\s+-p\b|count_tokens|get_context_usage)/i;
const IMPORT = /(\bimport\s+type\s+[^;]*?\s+from\s+")(\.{1,2}\/[^"]+)(")/g;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
// review L-5: a failure throws, so the temp folder is removed before the exit code is set
const fail = (msg: string): never => { throw new Error(msg); };

function which(name: string): string | null {
  for (const d of (process.env.PATH ?? '').split(':')) {
    if (!d.startsWith('/')) continue;
    try { accessSync(join(d, name), constants.X_OK); return realpathSync(join(d, name)); } catch { /* next */ }
  }
  return null;
}

const exe = which('codex');
if (!exe) { process.stderr.write('gen-appserver-bindings: codex not found on PATH\n'); process.exit(1); }
const tmp = mkdtempSync(join(tmpdir(), 'xaibo-appserver-gen-'));
const dirs = Object.fromEntries(['home', 'codex-home', 'config', 'data', 'cache', 'state', 'out'].map((d) => { mkdirSync(join(tmp, d)); return [d, join(tmp, d)]; }));
const env = { HOME: dirs['home']!, CODEX_HOME: dirs['codex-home']!, XDG_CONFIG_HOME: dirs['config']!, XDG_DATA_HOME: dirs['data']!, XDG_CACHE_HOME: dirs['cache']!,
  XDG_STATE_HOME: dirs['state']!, PATH: '/usr/bin:/bin', TMPDIR: tmp };
const codex = (args: string[]) => execFileSync('/usr/bin/sandbox-exec', ['-f', PROFILE, exe, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000 });
try {
  const version = codex(['--version']).trim();
  if (version !== `codex-cli ${PIN}`) fail(`codex is not ${PIN}`);
  codex(['app-server', 'generate-ts', '--out', dirs['out']!]);
  // the import type closure of the roots, specifiers rewritten to name the .ts file
  const files = new Map<string, string>();
  const todo = ROOTS.map((r) => `${r}.ts`);
  for (let f = todo.pop(); f !== undefined; f = todo.pop()) {
    if (files.has(f)) continue;
    const text = readFileSync(join(dirs['out']!, f), 'utf8').split('\n').filter((l) => !URL_COMMENT.test(l)).join('\n');
    files.set(f, text.replace(IMPORT, (_m, a: string, spec: string, b: string) => {
      const target = posix.normalize(posix.join(posix.dirname(f!), `${spec}.ts`));
      if (target.startsWith('..')) fail(`${f} imports outside the output`);
      todo.push(target);
      return `${a}${spec}.ts${b}`;
    }));
  }
  // one line: the scanner's allow marker covers the hashes (sha256 of the executable and each vendored file, not identifiers)
  const stamp = { note: 'privacy-scan:allow sha256 digests of the pinned executable and the vendored files', codex: PIN, command: COMMAND, codexSha256: sha(readFileSync(exe)), files: Object.fromEntries([...files].sort(([a], [b]) => a.localeCompare(b)).map(([f, t]) => [f, sha(t)])) };
  if (process.argv.includes('--check')) {
    const have = (readdirSync(OUT, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).sort();
    const want = Object.keys(stamp.files).sort();
    const vendored = JSON.parse(readFileSync(join(OUT, 'STAMP.json'), 'utf8')) as typeof stamp;
    const same = JSON.stringify(have) === JSON.stringify(want) && JSON.stringify(vendored) === JSON.stringify(stamp)
      && have.every((f) => sha(readFileSync(join(OUT, f))) === stamp.files[f]);
    if (!same) fail('vendored bindings differ from a fresh generation');
    process.stdout.write(`bindings match codex ${PIN} (${want.length} files)\n`);
  } else {
    rmSync(OUT, { recursive: true, force: true });
    for (const [f, t] of files) { mkdirSync(dirname(join(OUT, f)), { recursive: true }); writeFileSync(join(OUT, f), t); }
    writeFileSync(join(OUT, 'STAMP.json'), `${JSON.stringify(stamp)}\n`);
    process.stdout.write(`wrote ${files.size} files to ${relative(ROOT, OUT)}\n`);
  }
} catch (err) {
  process.stderr.write(`gen-appserver-bindings: ${err instanceof Error ? err.message : 'failed'}\n`);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
