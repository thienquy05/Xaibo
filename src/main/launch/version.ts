// XAIBO-PROD-706 (V1A D-A-15 shared piece; design .handoff/v1a-d15-design.md with review A-L1, A-L2): the exact version of the
// granted executable bytes, for allowlists that name an agent version (the OSC 7501 probe answer; ACP and app-server later). Called
// only after revalidate proved exeReal and sha256. One run of `exe --version` (no shell, cwd '/', 3 s, 64 KiB) with an environment
// ptyEnv built for the launch (never main's own: none given = not run); the version token of the first line, followed only by the
// end of the line, whitespace or "(" (a prerelease suffix stays part of it, so it never equals the release); kept only when the bytes
// still hash to that sha256 after the run. Cached by realpath + sha256 (at most 16). Any failure is null and not cached. Output is
// never logged. ponytail: trusts the agent's own --version output for those bytes (design residual); no Electron import.
import { fingerprint } from './grants.ts';
import { isPtyEnv } from '../pty/env.ts';
import { run, succeeded, type RunOptions, type RunResult } from '../../service/spawn.ts';
import { VERSION } from '../../service/catalog/detect.ts';

const MAX_CACHED = 16;
const AFTER = /^(?:$|[\s(])/;

export function createExactVersion(d: { run(file: string, args: readonly string[], o: RunOptions): Promise<RunResult> }) {
  const cache = new Map<string, string>();
  return async (exeReal: string, sha256: string, env: Record<string, string>): Promise<string | null> => {
    if (!isPtyEnv(env)) return null;
    const key = `${exeReal}\0${sha256}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let r: RunResult;
    try { r = await d.run(exeReal, ['--version'], { timeoutMs: 3_000, maxBytes: 64 * 1024, env, cwd: '/' }); } catch { return null; }
    if (!succeeded(r)) return null;
    const line = r.stdout.toString('utf8').split('\n')[0]!;
    const m = VERSION.exec(line);
    if (!m || !AFTER.test(line.slice(m.index + m[0].length))) return null;
    if ((await fingerprint(exeReal).catch(() => null))?.exeSha256 !== sha256) return null; // other bytes than the grant proved
    cache.set(key, m[0]);
    if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value!);
    return m[0];
  };
}

export const exactVersion = createExactVersion({ run });
