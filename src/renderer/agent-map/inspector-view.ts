// XAIBO-PROD-727 (V1B-T09b; S-17, FR-35, design §6.16.3, §6.16.6, copy rows §8, D-B-07): the Tools and skills view model over
// the T09a inspector reply. Each facet reads Observed with its own source, scope and read time, or Unknown with the reason the
// service gave; nothing is inferred from a name. Filter All / Skills / Tool servers and 50-item pages are client-side over the
// at most 200 items the service sends, in its order. Rendering lives in ToolsAndSkills.tsx.
import type { InspectorFacet, InspectorGap, InspectorItem, InspectorReason } from '../../shared/ipc.ts';
import { formatTime } from '../model.ts';

export const FILTERS = ['all', 'skill', 'server'] as const;
export type Filter = (typeof FILTERS)[number];
export const FILTER_LABEL: Record<Filter, string> = { all: 'All', skill: 'Skills', server: 'Tool servers' };
export const PAGE = 50;
export const EMPTY = 'No eligible inventory observations';
export const READ_FAILED = 'Unknown — evidence read failed';
export const ABSENCE_NOTE = 'Missing evidence does not prove absence.';

export const REASON: Record<InspectorReason, string> = {
  'runtime-unverified': 'runtime inventory not verified', 'no-runtime-status': 'no collected runtime status', 'no-invocation-mapping': 'no verified invocation mapping',
  'no-inventory': 'no verified inventory evidence', 'no-runtime-inventory': 'no verified runtime inventory', 'gemini-deferred': 'Gemini qualification deferred',
  'no-validated-mapping': 'no validated mapping',
};
const SOURCE = { 'user-config': 'User config', 'skill-manifest': 'Skill manifest', 'tool-call': 'Tool call' } as const;
const GAP_SOURCE: Record<InspectorGap['source'], string> = { 'claude-user-config': 'Claude user config', 'claude-skills': 'Claude personal skills', 'codex-config': 'Codex config' };
const GAP_REASON: Record<InspectorGap['reason'], string> = { 'too-large': 'too large', unreadable: 'unreadable', 'location-unverified': 'location not verified' };

/** Configured, then Loaded (skill) or Connected (server), then Activated (skill) or Called (server); null = the placeholder row. */
export const facetLabels = (kind: InspectorItem['kind'] | null): [string, string, string] =>
  (kind === 'skill' ? ['Configured', 'Loaded', 'Activated'] : kind === 'server' ? ['Configured', 'Connected', 'Called'] : ['Configured', 'Loaded / Connected', 'Called / Activated']);
export const kindText = (kind: InspectorItem['kind']) => `${kind === 'skill' ? 'Skill' : 'Tool server'} · This profile`;
/** A config time is when it was read (observed then, not current health). */
export const facetText = (f: InspectorFacet) =>
  (f.state === 'unknown' ? `Unknown — ${REASON[f.reason]}` : `Observed · ${SOURCE[f.source]} · This profile · ${f.source === 'tool-call' ? '' : 'read '}${formatTime(f.at)}`);
/** Copy row §8 (review L2): the facet as a screen reader hears it, with the item and the words source, scope and observed. */
export const facetSpoken = (name: string, label: string, f: InspectorFacet) =>
  (f.state === 'unknown' ? `${name}, ${label}: Unknown — ${REASON[f.reason]}; observed unavailable`
    : `${name}, ${label}: Observed; source ${SOURCE[f.source]}, scope This profile, observed ${formatTime(f.at)}`);
export const gapText = (g: InspectorGap) => `${GAP_SOURCE[g.source]} not read: ${GAP_REASON[g.reason]}`;

export function shown(items: readonly InspectorItem[], filter: Filter, count: number): { rows: InspectorItem[]; total: number } {
  const all = filter === 'all' ? items : items.filter((i) => i.kind === filter);
  return { rows: all.slice(0, count), total: all.length };
}

/** What the v1-B readers never look at (T09 design §1, review r1 items 5 and 9), said once per profile. */
export function limits(agent: string | null): string[] {
  if (agent === 'claude') return ['Plugin-provided servers and skills are not read.', 'Project and local scopes are not read.'];
  if (agent === 'codex') return ['Codex skills are not read: location not verified.', 'Enabled flags are not read.', 'Project scopes are not read.'];
  return [];
}
