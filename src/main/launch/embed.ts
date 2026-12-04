// XAIBO-PROD-699 (V1A-T07; FR-24, EC-20, EC-76; design §6.15.3; plan v1-A setup record and shared security boundaries): the embedded
// launcher. Same as the external one up to the spawn: the grant revalidated immediately before (P7-T03), the command built from
// validated whole tokens (P7-T02) and argv[0] the realpath the grant bound. Then the PTY host instead of Terminal: the argv spawned
// directly (no shell), with an environment only ptyEnv built (BASE_ENV keys from main's trusted environment, the granted keys,
// TERM; never main's own or the trusted environment spread). T07 review M4: PATH and an env-chosen profile's root come from the
// login environment the service detected with (the external route gets the same from Terminal's login shell), never main's own
// values. Every outcome is a result, never a rejection.
import { buildCommand, type LaunchCommand, type Refusal } from './command.ts';
import { revalidate, type Field } from './grants.ts';
import { ptyEnv, type Profile } from '../pty/env.ts';
import { PROBE_ANSWER } from '../pty/osc7501.ts';
import type { StartRequest, StartResult } from '../pty/host.ts';

/** loginPath/profileRoot (T07 review M4): the login environment the service detected with; lock: a resumed session, locked from spawn. */
export interface EmbedRequest extends LaunchCommand { dataDir: string; grantKey: string; loginPath?: string | null; profileRoot?: string | null; lock?: number | null }
export type EmbedResult = { status: 'started'; handle: string } | { status: 'blocked'; blocked: 'grant required' }
  | { status: 'blocked'; blocked: 'renewal required'; field: Field } | { status: 'refused'; reason: Refusal | 'profile' | 'capacity' | 'closed' } | { status: 'failed' };
export interface EmbedDeps {
  trusted: Record<string, string | undefined>; start(q: StartRequest): StartResult;
  /** XAIBO-PROD-706 (D-A-15): the exact version of the granted bytes (version.ts exactVersion); absent = never answer the probe. */
  version?(exeReal: string, sha256: string, env: Record<string, string>): Promise<string | null>;
}

const PROFILE_KEYS = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME']);
const COLS = 80, ROWS = 24; // the panel refits after it attaches

export async function launchEmbedded(r: EmbedRequest, d: EmbedDeps): Promise<EmbedResult> {
  const spec = { exe: r.executable, template: r.args, envKeys: r.envKeys };
  const check = await revalidate(r.dataDir, r.grantKey, spec);
  if (!check.ok) return check.blocked === 'grant required' ? { status: 'blocked', blocked: 'grant required' } : { status: 'blocked', blocked: 'renewal required', field: check.field };
  const b = buildCommand(r);
  if (!b.ok) return { status: 'refused', reason: b.reason };
  if (b.argv[0] !== check.exeReal) return { status: 'blocked', blocked: 'renewal required', field: 'exe' }; // not what was granted
  const key = r.envKeys.find((k) => PROFILE_KEYS.has(k));
  const profile: Profile = key ? { key, root: r.profileRoot ?? null } : { default: true };
  const env = ptyEnv({ trusted: d.trusted, envKeys: r.envKeys.filter((k) => !PROFILE_KEYS.has(k)), profile, loginPath: r.loginPath ?? null });
  // ponytail: same-user code could swap the executable between the grant's hash check and the spawn (no MAC), as for Terminal launches
  // (terminal.ts, the threat model); a fd-based exec would close it if node-pty ever accepts one.
  if (!env.ok) return { status: 'refused', reason: 'profile' };
  // XAIBO-PROD-706 (D-A-15 Part A): answer the OSC 7501 probe only for an allowlisted agent id (the launch's, not the grant key, so
  // an embedded resume follows the same rule) at the exact version of the bytes revalidate just proved, read with this launch's
  // environment (review A-L2). Review A-L3: revalidated again after the check; the bytes must still be the ones it read.
  // ponytail (code review L5): a version-cache miss hashes the binary three times (revalidate, version.ts's post-run fingerprint, the
  // second revalidate) plus one --version run of up to 3 s; a hit hashes it twice. It all sits inside the launch flow's busy section,
  // so ACP and app-server reservations (C-M2) must cover it. Upgrade when launches feel slow: drop the duplicate hash (version.ts's
  // post-run fingerprint, which this second revalidate already covers, or the second revalidate on a cache hit, where nothing ran).
  let answerProbe = false;
  const want = PROBE_ANSWER.get(r.agent);
  if (want !== undefined && d.version) {
    let got: string | null = null;
    try { got = await d.version(check.exeReal, check.exeSha256, env.env); } catch { /* no answer */ }
    const last = await revalidate(r.dataDir, r.grantKey, spec);
    if (!last.ok) return last.blocked === 'grant required' ? { status: 'blocked', blocked: 'grant required' } : { status: 'blocked', blocked: 'renewal required', field: last.field };
    if (last.exeReal !== check.exeReal || last.exeSha256 !== check.exeSha256) return { status: 'blocked', blocked: 'renewal required', field: 'exe-hash' };
    answerProbe = got === want;
  }
  const s = d.start({ file: b.argv[0]!, args: b.argv.slice(1), cwd: r.cwd, env: env.env, cols: COLS, rows: ROWS, answerProbe });
  if (s.ok) return { status: 'started', handle: s.handle };
  return s.reason === 'capacity' || s.reason === 'closed' ? { status: 'refused', reason: s.reason } : s.reason === 'env' ? { status: 'refused', reason: 'profile' } : { status: 'failed' };
}
