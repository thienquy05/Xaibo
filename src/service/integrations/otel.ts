// XAIBO-PROD-730 (V1B-T04a; EC-30, S-19, SEC2, D-B-08, D-B-09; design .handoff/v1b-t04-design.md r1): the OTel exporter setup
// lifecycle over the FR-32 engine, for one agent profile (Connect wiring, the receiver hold and the UI are T04b/T04c). otelPlan builds
// the claude-otel (settings.json env keys) or codex-otel (config.toml marker block) plan; an existing exporter is refused as
// `existing` unless the owner explicitly chose to replace it, and an unsupported layout as `layout`. Previews use the placeholder
// token. installOtel (caller holds the operation lock) rebuilds with the placeholder and compares with the preview (owned values and
// file identity, again for the real-token plan), then creates the otlp registration with a fresh token, applies the plan with the
// real token and the registration id in the pending entry, and removes the registration on any throw; a crash is the sweep's.
// Revocation happens in the engine's revert() for every caller (Disconnect, Uninstall, the dev CLI; review M1); removeOtel only
// limits it to otel entries. sweepOtlp revokes every otlp registration that no applied otel entry names (pending entries and
// orphans); boot runs it under the service lock before each receiver listen decision; an unreadable manifest revokes nothing.
// XAIBO-PROD-734 (V1B-T05b, design review r1 F6): only otlp registrations of the agents owning a Connect OTel route are swept
// (derived from OTEL_ROUTES, so a new route is swept too); a generic producer's (dev-cli --channel otlp) lives until revoked.
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isProfileKey } from '../../shared/hook-protocol.ts';
import { claudeExisting, claudeOtelOps, TOKEN_PLACEHOLDER } from '../catalog/setup-plans.ts';
import { codexOtelEdit, codexOtelLayout } from '../config/toml-otel.ts';
import {
  apply, ConfigError, OTEL_ROUTES, plan, planText, readFile, readManifest, resolveTarget, revert,
  type Bounds, type ManifestEntry, type Plan, type RevertResult,
} from '../config/transaction.ts';
import { OTLP_PORTS } from '../receivers/otlp.ts';
import { addRegistration, readRegistrations, removeRegistration } from '../receivers/registrations.ts';

export interface OtelOptions {
  dataDir: string; agent: 'claude' | 'codex'; profileKey: string;
  /** The profile's Claude config dir or CODEX_HOME, inside `bounds`. */
  dir: string; bounds: Bounds;
  /** The receiver's bound port (one of OTLP_PORTS). */
  port: number;
  /** The owner's explicit choice to replace an existing exporter (EC-30); never a default. */
  replace?: boolean;
  afterRename?: (file: string) => void;
}

const fail = (code: ConfigError['code']): never => { throw new ConfigError(code); };

export function otelPlan(o: OtelOptions, token = TOKEN_PLACEHOLDER): Plan {
  if (!isProfileKey(o.profileKey) || !OTLP_PORTS.includes(o.port)) fail('ops');
  const route = o.agent === 'claude' ? 'claude-otel' : 'codex-otel';
  const target = resolveTarget(path.join(o.dir, o.agent === 'claude' ? 'settings.json' : 'config.toml'), o.bounds);
  if (readManifest(o.dataDir).some((e) => e.target === target && e.route === route)) fail('duplicate');
  const guard = (layout: 'none' | 'supported' | 'unsupported') => {
    if (layout === 'none') return;
    if (!o.replace) fail('existing');
    if (layout === 'unsupported') fail('layout');
  };
  if (o.agent === 'codex') {
    return planText(target, 'codex-otel', (text) => {
      const l = text === null ? 'absent' : codexOtelLayout(text);
      guard(l === 'absent' ? 'none' : l === 'table' ? 'supported' : 'unsupported');
      return codexOtelEdit(text, { port: o.port, token });
    }, o.bounds);
  }
  const cur = readFile(target);
  let doc: unknown = {};
  if (cur) { try { doc = JSON.parse(cur.bytes.toString('utf8')); } catch { fail('invalid-json'); } }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return fail('not-object');
  const x = claudeExisting(doc as Record<string, unknown>);
  guard(x === 'none' ? 'none' : x.layout);
  return plan(target, 'claude-otel', claudeOtelOps(o.port, token), o.bounds);
}

const file = (p: Plan) => ({ target: p.target, preHash: p.preHash, dev: p.dev, ino: p.ino, mode: p.mode });
const identity = (p: Plan) => ({ route: p.route, owned: p.owned, created: p.created, ...file(p) });

/** \`preview\`: the exact plan the owner confirmed (required, G3a-2, EC-48); an edit since then is \`changed\`. The returned entry holds
 *  the token in its owned values: never log it or send it over IPC (T04b returns entry ids only). */
export function installOtel(o: OtelOptions, preview: Plan): ManifestEntry {
  if (!isDeepStrictEqual(identity(otelPlan(o)), identity(preview))) fail('changed');
  const token = randomBytes(32).toString('base64url'), id = randomUUID();
  const real = otelPlan(o, token);
  if (!isDeepStrictEqual(file(real), file(preview))) fail('changed'); // review L2: no edit between the two reads
  addRegistration(o.dataDir, { agent: o.agent, profileKey: o.profileKey, channel: 'otlp', id, token });
  try {
    return apply(real, { dataDir: o.dataDir, bounds: o.bounds, registration: id, ...(o.afterRename ? { afterRename: o.afterRename } : {}) });
  } catch (e) {
    try { removeRegistration(o.dataDir, id); } catch { /* the sweep revokes it; the original error wins (review L2) */ }
    throw e;
  }
}

export function removeOtel(entry: ManifestEntry, o: { dataDir: string; bounds: Bounds }): RevertResult {
  if (!OTEL_ROUTES.has(entry.route)) fail('route');
  return revert(entry, o); // revokes first (transaction.ts)
}

/** The agents whose otlp registrations Connect owns ('claude-otel' -> 'claude'). */
export const OTLP_CONNECT_AGENTS: ReadonlySet<string> = new Set([...OTEL_ROUTES].map((r) => r.slice(0, r.indexOf('-'))));
/** A generic OTLP producer agent: not a Connect one, and not agy or gemini (no verified telemetry contract; setup record). */
export const genericOtlpAgent = (agent: string) => !OTLP_CONNECT_AGENTS.has(agent) && agent !== 'agy' && agent !== 'gemini';

/** The number of otlp registrations revoked, or null when the manifest cannot be read (nothing revoked: a transient read error
 *  never destroys valid registrations; the caller keeps the receiver closed, review L1). The caller holds the operation lock. */
export function sweepOtlp(dataDir: string): number | null {
  let keep: Set<string>;
  try { keep = new Set(readManifest(dataDir).flatMap((e) => (e.state === 'applied' && OTEL_ROUTES.has(e.route) && e.registration ? [e.registration] : []))); } catch { return null; }
  let n = 0;
  for (const r of readRegistrations(dataDir) ?? []) if (r.channel === 'otlp' && OTLP_CONNECT_AGENTS.has(r.agent) && !keep.has(r.id) && removeRegistration(dataDir, r.id)) n++;
  return n;
}
