// XAIBO-PROD-688 (V1A-T03a; S2 finding, D-A-02; review L3): node-pty 1.1.0 publishes its macOS spawn-helper with mode 0644, and every
// spawn then fails with "posix_spawnp failed". `fix` (postinstall) sets 0755 on the darwin helpers; `--check <node-pty dir>...` (dist:mac,
// on the packaged app.asar.unpacked copy) fails unless every darwin helper is a regular file with mode exactly 0755.
// XAIBO-PROD-792 (V1D-T04c): on Linux node-pty has no prebuild and no helper; `--check` (dist:linux) fails unless the source-built
// build/Release/pty.node (the path node-pty loads first) is unpacked as a regular file of this uid nobody else can write. Every other OS: no-op.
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

export function checkLinux(root: string): { ok: boolean; problems: string[] } {
  const p = join(root, 'build', 'Release', 'pty.node');
  const st = existsSync(p) ? lstatSync(p) : null;
  const problems = !st ? ['linux: pty.node missing'] : !st.isFile() ? ['linux: pty.node not a regular file']
    : (st.mode & 0o022) !== 0 ? [`linux: pty.node mode ${(st.mode & 0o777).toString(8)}`] : st.uid !== process.getuid!() ? ['linux: pty.node owned by another uid'] : [];
  return { ok: problems.length === 0, problems };
}

if (import.meta.main) {
  const i = process.argv.indexOf('--check');
  const check = process.platform === 'darwin' ? checkHelpers : process.platform === 'linux' ? checkLinux : null;
  if (i > 0 && check) {
    const dirs = process.argv.slice(i + 1); // a shell glob that matched nothing arrives literally and fails as missing
    const problems = dirs.length ? dirs.flatMap((d) => check(d).problems) : ['no node-pty dir given'];
    if (problems.length) { console.error(`pty-helper: ${problems.join('; ')}`); process.exit(1); }
  } else if (i < 0 && process.platform === 'darwin') {
    fixHelpers(join(process.cwd(), 'node_modules', 'node-pty'));
  }
}
