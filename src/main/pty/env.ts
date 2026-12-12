// XAIBO-PROD-688 (V1A-T03a; plan v1-A setup B24; review H1, L2; PRD v1.5 CRED14): the environment of a process Xaibo starts in a PTY.
// A NEW object: BASE_ENV keys present in main's trusted environment, the grant's approved keys, TERM, and for a non-default profile
// its root resolved by main. Never spreads the trusted environment (it keeps provider credentials) and never takes a profile key
// from it. Loader, runtime and Xaibo keys are refused even when granted (grants.json is writable by any same-user process).
import { BASE_ENV, ENV_KEY } from '../../shared/ipc.ts';

export type Profile = { default: true } | { key: string; root: string | null };
export const PROFILE_KEYS = new Set(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME']);
// code review M-f (PRD v1.5 CRED14): provider and credential keys too, even when a (possibly tampered) grant names them
// XAIBO-PROD-791 (V1D-T04b): exported for the Linux terminal's environment; LD_ is the Linux loader's DYLD_
export const REFUSED = /^(DYLD_|LD_|NODE_OPTIONS$|ELECTRON_|XAIBO_|ANTHROPIC_|OPENAI_|GEMINI_|GOOGLE_|CLAUDE_CODE_OAUTH)|(_API_KEY|_TOKEN|_SECRET|_CREDENTIALS?|OAUTH)/i;
// code review M-e: the host starts a PTY only with an object built here, never main's own environment or the trusted environment
const built = new WeakSet<object>();
export const isPtyEnv = (o: unknown): o is Record<string, string> => typeof o === 'object' && o !== null && built.has(o);
const MAX_VALUE = 32 * 1024;
const usable = (v: unknown): v is string => typeof v === 'string' && v.length <= MAX_VALUE && !v.includes(String.fromCharCode(0));

export function ptyEnv(o: { trusted: Record<string, string | undefined>; envKeys: readonly string[]; profile: Profile; loginPath?: string | null }):
  { ok: true; env: Record<string, string> } | { ok: false; reason: 'profile' } {
  const env: Record<string, string> = {};
  for (const k of [...BASE_ENV, ...o.envKeys]) {
    if (!ENV_KEY.test(k) || REFUSED.test(k) || PROFILE_KEYS.has(k)) continue;
    const v = o.trusted[k];
    if (usable(v)) env[k] = v;
  }
  // T07 re-review N5: only absolute entries (an empty, relative or "." entry would put the agent's working folder on PATH)
  if (usable(o.loginPath) && o.loginPath) { const p = o.loginPath.split(':').filter((x) => x.startsWith('/')).join(':'); if (p) env.PATH = p; }
  if (!('default' in o.profile)) {
    const { key, root } = o.profile;
    if (!PROFILE_KEYS.has(key) || !usable(root) || !root.startsWith('/')) return { ok: false, reason: 'profile' };
    env[key] = root;
  }
  env.TERM = 'xterm-256color';
  Object.freeze(env); // fix re-review L-3: nothing can be added after the brand
  built.add(env);
  return { ok: true, env };
}
