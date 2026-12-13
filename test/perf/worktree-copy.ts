// V1A-T10 evidence (App. E #29; plan V1A-T10 "Evidence"): worktree creation time and clone/copy/link availability and cost on
// SYNTHETIC trees in a temp folder under os.tmpdir() (never a real repository; HOME and git config isolated, no hooks).
// - git worktree add (the product's arguments: --lock --reason --no-track -b) on synthetic repos of 1,000 / 10,000 / 50,000 tracked
//   entries, checked against interactive.ts ADD_MS (120 s).
// - For ignored trees of 1,000 / 10,000 / 50,000 entries (2 KiB files) and ~200 MiB / 2 GiB logical bytes (the 2 GiB / 50,000 shapes
//   sit exactly at copy.ts CAP), every policy through the product's own measure() and copyInto() (journal callbacks accept every
//   batch): availability (the clone probe: the product's copyFileSync COPYFILE_FICLONE_FORCE on the same volume), measure and copy
//   elapsed, logical bytes, entries, item outcomes and fallbacks, allocation of the new inodes (st_blocks * 512; hard links and the
//   source's inodes excluded; a clone's shared extents are not visible to stat, so its allocation would read as unavailable).
// - darwin only, a reference outside the product path: `cp -c -R` (native clonefile, OQ5) elapsed on the cap shapes.
// Checks: worktree add <= ADD_MS; at the cap, measure completes within MEASURE_MS (else nothing at the cap can be authorized) and every
// available policy copies everything within BOUND_MS. Volume type from mount(8): evidence on one volume type is labelled as such.
// Limits: one sample per shape (no percentiles); one machine and volume; warm page cache (the source was just written).
// Disk: at most one source tree and one copy at a time (~4 GiB peak at the 2 GiB shape). Aggregates only.
//   npm run perf -- --tier T0 --only wt-copy
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CAP, copyInto, measure, MEASURE_MS } from '../../src/service/worktrees/copy.ts';
import { WORKTREE_POLICIES } from '../../src/shared/ipc.ts';

const ADD_MS = 120_000; // interactive.ts ADD_MS, the creation timeout this evidence sizes
// The copy runs inside the same creation (one creation at a time with the mission engine), so a copy at the cap gets the same budget
// as the checkout it sits beside: longer would hold the creation lock past the git step's own timeout.
const BOUND_MS = 120_000;
const MiB = 2 ** 20;
const ms = (t0: number) => Math.round(performance.now() - t0);
const CHUNK = randomBytes(MiB);

/** entries in total (the top folder included): folders of up to 1,000 files, each fileBytes long. */
function plant(top: string, entries: number, fileBytes: number) {
  mkdirSync(top, { recursive: true });
  const dirs = Math.max(1, Math.ceil((entries - 1) / 1001)), files = entries - 1 - dirs;
  for (let d = 0; d < dirs; d++) mkdirSync(path.join(top, `d${d}`));
  for (let f = 0; f < files; f++) {
    const file = path.join(top, `d${f % dirs}`, `f${f}.bin`);
    if (fileBytes <= MiB) { writeFileSync(file, CHUNK.subarray(0, fileBytes)); continue; }
    const fd = openSync(file, 'wx');
    try { for (let left = fileBytes; left > 0; left -= MiB) writeSync(fd, CHUNK, 0, Math.min(MiB, left)); } finally { closeSync(fd); }
  }
}

function gitIn(home: string) {
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'perf', GIT_AUTHOR_EMAIL: 'perf@example.invalid', GIT_COMMITTER_NAME: 'perf', GIT_COMMITTER_EMAIL: 'perf@example.invalid' };
  return (cwd: string, args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, env, stdio: 'pipe', maxBuffer: 64 * MiB });
}

function repo(root: string, name: string, git: ReturnType<typeof gitIn>, plantTracked?: (top: string) => void) {
  const top = path.join(root, name);
  mkdirSync(top);
  git(top, ['init', '-q', '--template=', '-b', 'main']);
  writeFileSync(path.join(top, 'README.md'), 'synthetic\n');
  writeFileSync(path.join(top, '.gitignore'), 'ignored/\n');
  plantTracked?.(top);
  git(top, ['add', '-A']);
  git(top, ['commit', '-q', '--no-verify', '-m', 'synthetic']);
  return top;
}

/** st_blocks * 512 of inodes under dir that are not the source's (hard links share the source inode: nothing new). */
function allocated(dir: string, srcInodes: Set<bigint>): number {
  let sum = 0;
  const stack = [dir];
  while (stack.length) {
    const p = stack.pop()!;
    const st = lstatSync(p, { bigint: true });
    if (!srcInodes.has(st.ino)) sum += Number(st.blocks) * 512;
    if (st.isDirectory()) for (const n of readdirSync(p)) stack.push(path.join(p, n));
  }
  return sum;
}

function volumeType(p: string): string {
  try {
    const real = realpathSync(p);
    // V1D-T05c: Linux mount lines read 'X on / type overlay (rw,...)'; findmnt names the filesystem of the path itself
    if (process.platform === 'linux') return execFileSync('findmnt', ['-no', 'FSTYPE', '-T', real], { encoding: 'utf8' }).trim() || 'unavailable';
    let best = { at: '', type: 'unavailable' };
    for (const line of execFileSync('mount', { encoding: 'utf8' }).split('\n')) {
      const m = / on (.+) \(([^,)]+)/.exec(line);
      if (m && (real === m[1] || real.startsWith(m[1] === '/' ? '/' : m[1] + '/')) && m[1]!.length > best.at.length) best = { at: m[1]!, type: m[2]! };
    }
    return best.type;
  } catch { return 'unavailable'; }
}

/** The product's clone probe primitive on this volume (interactive.ts cloneProbe). */
function cloneProbe(dir: string): { ok: boolean; code: string | null } {
  const a = path.join(dir, '.clone-probe'), b = a + '-clone';
  try { writeFileSync(a, 'x', { flag: 'wx', mode: 0o600 }); copyFileSync(a, b, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE); return { ok: true, code: null }; }
  catch (e) { return { ok: false, code: (e as NodeJS.ErrnoException).code ?? 'unknown' }; }
  finally { for (const f of [a, b]) rmSync(f, { force: true }); }
}

async function policyRun(top: string, wt: string, policy: (typeof WORKTREE_POLICIES)[number], clone: boolean) {
  const sels = [{ rel: 'ignored', policy }];
  const t0 = performance.now();
  const m = await measure(top, sels, { sameDevice: true, cloneOk: clone, deadline: Date.now() + MEASURE_MS, cap: CAP });
  const measureMs = ms(t0);
  const s = m.selections[0]!;
  const base = { policy, measureMs, state: s.state, reason: s.reason, fallback: s.fallback, logicalBytes: s.bytes, entries: s.entries };
  if (!m.authorizes) return { ...base, available: false, copyMs: null, partial: null, outcomes: null, allocatedBytes: null }; // not copied
  const t1 = performance.now();
  const r = await copyInto({ top, wt, sels, entries: m.entries, ancestors: m.ancestors, clone, cap: CAP, seams: {}, intend: () => true, settle: () => true });
  const copyMs = ms(t1);
  const outcomes: Record<string, number> = {};
  for (const i of r.items) { const k = i.state + (i.reason ? ':' + i.reason : '') + (i.fallback ? ':fallback-' + i.fallback : ''); outcomes[k] = (outcomes[k] ?? 0) + 1; }
  const allocatedBytes = allocated(path.join(wt, 'ignored'), new Set(m.entries.map((e) => e.ino)));
  rmSync(path.join(wt, 'ignored'), { recursive: true, force: true });
  return { ...base, available: true, copyMs, partial: r.partial, outcomes, allocatedBytes };
}

export async function worktreeCopy() {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'xaibo-wt-copy-')));
  try {
    const home = path.join(root, 'home');
    mkdirSync(home);
    const git = gitIn(home);
    const volume = volumeType(root);
    const probe = cloneProbe(root);

    const worktreeAdd = [];
    for (const n of [1_000, 10_000, CAP.entries]) {
      const top = repo(root, `tracked-${n}`, git, (t) => plant(path.join(t, 'src'), n, 2048));
      const dest = path.join(root, `tracked-${n}-wt`), t0 = performance.now();
      git(top, ['worktree', 'add', '--lock', '--reason', 'xaibo-perf', '--no-track', '-b', 'perf', dest, 'HEAD']);
      worktreeAdd.push({ trackedEntries: n, addMs: ms(t0) });
      rmSync(dest, { recursive: true, force: true });
      rmSync(top, { recursive: true, force: true });
    }

    const top = repo(root, 'copy-repo', git), wt = path.join(root, 'copy-wt');
    git(top, ['worktree', 'add', '--lock', '--reason', 'xaibo-perf', '--no-track', '-b', 'perf', wt, 'HEAD']);
    const shapes = [
      { name: 'entries-1000', entries: 1_000, fileBytes: 2048, atCap: false },
      { name: 'entries-10000', entries: 10_000, fileBytes: 2048, atCap: false },
      { name: 'entries-50000', entries: CAP.entries, fileBytes: 2048, atCap: true },
      { name: 'bytes-200MiB', entries: 10, fileBytes: 25 * MiB, atCap: false }, // top + one folder + 8 files
      { name: 'bytes-2GiB', entries: 18, fileBytes: CAP.bytes / 16, atCap: true }, // 16 files: exactly CAP.bytes
    ];
    const copies = [];
    for (const sh of shapes) {
      const src = path.join(top, 'ignored');
      const t0 = performance.now();
      plant(src, sh.entries, sh.fileBytes);
      const plantMs = ms(t0);
      const policies = [];
      for (const p of WORKTREE_POLICIES) policies.push(await policyRun(top, wt, p, probe.ok));
      let nativeClone: { ms: number; allocatedBytes: 'unavailable' } | 'unavailable' = 'unavailable';
      if (process.platform === 'darwin' && sh.atCap) {
        const dst = path.join(root, 'native-clone'), t1 = performance.now();
        try { execFileSync('cp', ['-c', '-R', src, dst], { stdio: 'pipe' }); nativeClone = { ms: ms(t1), allocatedBytes: 'unavailable' }; } catch { /* unavailable */ }
        rmSync(dst, { recursive: true, force: true });
      }
      rmSync(src, { recursive: true, force: true });
      copies.push({ shape: sh.name, atCap: sh.atCap, plantMs, policies, nativeCloneReference: nativeClone });
    }

    const atCap = copies.filter((c) => c.atCap).flatMap((c) => c.policies.map((p) => ({ shape: c.shape, ...p })));
    const checks = {
      worktreeAddWithinAddMs: { bound: ADD_MS, pass: worktreeAdd.every((w) => w.addMs <= ADD_MS) },
      // gate r1 j2: every policy measured at the cap (not over-cap, refused or incomplete); only clone may be unavailable, when the probe failed
      measureAtCapWithinMeasureMs: { bound: MEASURE_MS, pass: atCap.every((p) => (p.state === 'measured' || (p.policy === 'clone' && !probe.ok && p.state === 'unavailable')) && p.measureMs <= MEASURE_MS) },
      copyAtCapWithinBound: { bound: BOUND_MS, pass: atCap.every((p) => !p.available || (p.copyMs !== null && p.copyMs <= BOUND_MS)) },
      everyAvailablePolicyAtCapCopiedAll: { pass: atCap.every((p) => !p.available || p.partial === false) },
    };
    const pass = Object.values(checks).every((c) => c.pass);
    return {
      pass, cap: CAP, volume: { type: volume, evidence: volume === 'apfs' ? 'APFS only' : `${volume} only` }, platform: process.platform, node: process.version,
      cloneProbe: probe, worktreeAdd, copies, checks,
      capJustified: pass, // every policy fits the bounds at the cap; the copy's disk cost is its allocatedBytes
    };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
