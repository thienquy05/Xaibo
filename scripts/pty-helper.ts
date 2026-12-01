// XAIBO-PROD-688 (V1A-T03a; S2 finding, D-A-02; review L3): node-pty 1.1.0 publishes its macOS spawn-helper with mode 0644, and every
// spawn then fails with "posix_spawnp failed". `fix` (postinstall) sets 0755 on the darwin helpers; `--check <node-pty dir>` (dist:mac,
// on the packaged app.asar.unpacked copy) fails unless every darwin helper is a regular file with mode exactly 0755. No-op off macOS.
import { chmodSync, existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const helpers = (root: string) => {
  const dir = join(root, 'prebuilds');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((a) => a.startsWith('darwin-')).map((arch) => ({ arch, path: join(dir, arch, 'spawn-helper') }));
};

export function fixHelpers(root: string): string[] {
  const done: string[] = [];
  for (const h of helpers(root)) {
    const st = existsSync(h.path) ? lstatSync(h.path) : null;
    if (st?.isFile()) { chmodSync(h.path, 0o755); done.push(h.arch); }
  }
  return done;
}

export function checkHelpers(root: string): { ok: boolean; problems: string[] } {
  const hs = helpers(root);
  const problems: string[] = hs.length ? [] : ['no darwin spawn-helper found'];
  for (const h of hs) {
    const st = existsSync(h.path) ? lstatSync(h.path) : null;
    if (!st) problems.push(`${h.arch}: missing`);
    else if (!st.isFile()) problems.push(`${h.arch}: not a regular file`);
    else if ((st.mode & 0o777) !== 0o755) problems.push(`${h.arch}: mode ${(st.mode & 0o777).toString(8)}`);
  }
  return { ok: problems.length === 0, problems };
}

if (import.meta.main) {
  if (process.platform !== 'darwin') process.exit(0);
  const i = process.argv.indexOf('--check');
  if (i > 0) {
    const r = checkHelpers(process.argv[i + 1] ?? '');
    if (!r.ok) { console.error(`pty-helper: ${r.problems.join('; ')}`); process.exit(1); }
  } else {
    fixHelpers(join(process.cwd(), 'node_modules', 'node-pty'));
  }
}
