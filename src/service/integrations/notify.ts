// XAIBO-PROD-736 (V1B-T06a; EC-29, S-18, US-7; design .handoff/v1b-t06-design.md r1 §2, §6): the Codex notify wrapper setup over the FR-32
// engine for one Codex profile (runtime T06b, Connect and UI T06c). The wrapper argv is [<dataDir>/integrations/bin/xaibo-notify, <profile
// key>]: the entry id does not exist at plan time, so the runtime finds its entry by that owned value (review r1 #4). An existing notifier is
// wrapped, never replaced: its argv is the owned old value. A config.toml that already names the wrapper without an entry is refused
// (wrapping it would chain the wrapper to itself). installNotify replans and compares with the confirmed preview (owned values and file
// identity); removeNotify limits revert() to codex-notify entries; the engine records the retired original on every revert.
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { isProfileKey } from '../../shared/hook-protocol.ts';
import { codexNotifyEdit, isWrapperArgv } from '../config/toml-notify.ts';
import { apply, ConfigError, planText, readManifest, resolveTarget, revert, type Bounds, type ManifestEntry, type Plan, type RevertResult } from '../config/transaction.ts';

export interface NotifyOptions {
  dataDir: string; profileKey: string;
  /** The profile's CODEX_HOME, inside `bounds`. */
  dir: string; bounds: Bounds;
  afterRename?: (file: string) => void;
}
const fail = (code: ConfigError['code']): never => { throw new ConfigError(code); };
export const notifyArgv = (dataDir: string, profileKey: string): string[] => [path.join(dataDir, 'integrations', 'bin', 'xaibo-notify'), profileKey];

export function notifyPlan(o: NotifyOptions): Plan {
  if (!isProfileKey(o.profileKey)) fail('ops');
  const target = resolveTarget(path.join(o.dir, 'config.toml'), o.bounds);
  if (readManifest(o.dataDir).some((e) => e.target === target && e.route === 'codex-notify')) fail('duplicate');
  const argv = notifyArgv(o.dataDir, o.profileKey);
  return planText(target, 'codex-notify', (text) => {
    let cur: unknown;
    try { cur = text === null ? undefined : (parseToml(text) as Record<string, unknown>)['notify']; } catch { cur = undefined; } // the edit reports it
    if (isWrapperArgv(cur)) fail('duplicate'); // already the wrapper, without an entry (one predicate with the offer, review L3)
    return codexNotifyEdit(text, argv);
  }, o.bounds);
}

const identity = (p: Plan) => ({ route: p.route, owned: p.owned, target: p.target, preHash: p.preHash, dev: p.dev, ino: p.ino, mode: p.mode });

/** XAIBO-PROD-738 (design r1 #10, T06c1 review 5): what the xaibo-notify shim itself requires before it runs anything, for the shim and its
 *  forwarder (and their bin dir): of our own, executable, not group- or other-writable. Without it the wrapper would silently drop the original. */
function deployed(p: string, dir = false): boolean {
  let st;
  try { st = lstatSync(p); } catch { return false; }
  // the bin dir too (diff review 2): the shim checks its own dir is ours and not group- or other-writable
  return (dir ? st.isDirectory() : st.isFile()) && (process.getuid === undefined || st.uid === process.getuid()) && (st.mode & 0o022) === 0 && (st.mode & 0o100) !== 0;
}

/** `preview`: the exact plan the owner confirmed (EC-48); an edit since then is `changed`. The caller holds the operation lock and has
 *  deployed the notify shim (Connect: deployShim with notify), else shim-missing. */
export function installNotify(o: NotifyOptions, preview: Plan): ManifestEntry {
  const now = notifyPlan(o);
  if (!isDeepStrictEqual(identity(now), identity(preview))) fail('changed');
  const bin = path.dirname(notifyArgv(o.dataDir, o.profileKey)[0]!);
  if (!deployed(bin, true) || !deployed(path.join(bin, 'xaibo-notify')) || !deployed(path.join(bin, 'xaibo-forwarder'))) fail('shim-missing');
  return apply(now, { dataDir: o.dataDir, bounds: o.bounds, profileKey: o.profileKey, ...(o.afterRename ? { afterRename: o.afterRename } : {}) });
}

export function removeNotify(entry: ManifestEntry, o: { dataDir: string; bounds: Bounds }): RevertResult {
  if (entry.route !== 'codex-notify') fail('route');
  return revert(entry, o);
}

