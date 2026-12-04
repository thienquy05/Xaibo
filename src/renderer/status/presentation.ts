// Status presentation (design §3.1–§3.2; P4-T01; XAIBO-PROD-691 DD5-01, DD5-05, §3.1 rev 2): the lifecycle × confidence labels with one
// lifecycle icon, an evidence glyph and the semantic tone. Exceptions, not defaults: confirmed prints no suffix, inferred and heuristic print "· inferred"
// (heuristic waits "Probably waiting"), and the accessible text always carries the exact evidence tier. Pure; the service decides state.
import type { LiveStatus } from '../../shared/ipc.ts';
import type { IconId } from './icons.ts';

export type Tone = 'muted' | 'accent' | 'success' | 'warning' | 'danger';
export interface ReasonPresentation { label: string; icon: IconId; tone: Tone }
export interface StatusPresentation {
  /** Visible status text, e.g. "Busy" or "Busy · inferred". */
  label: string;
  /** The same with its evidence tier for assistive tech, e.g. "Busy, confirmed evidence". */
  accessible: string;
  /** The pill's leading lifecycle icon, and the dashed evidence glyph added for inferred/heuristic only (§3.1 rev 2; confirmed adds no dot,
   *  DD5-05, owner default 2026-12-02). */
  icon: IconId; evidence: IconId | null; tone: Tone;
  reasons: ReasonPresentation[];
  /** Evidence detail when the label alone could mislead (heuristic wait, missing evidence). */
  detail: string | null;
}

const LIFE: Record<LiveStatus['lifecycle'], { name: string; icon: IconId; tone: Tone }> = {
  idle: { name: 'Idle', icon: 'idle', tone: 'muted' },
  busy: { name: 'Busy', icon: 'busy', tone: 'accent' },
  'waiting-for-permission': { name: 'Waiting for permission', icon: 'permission', tone: 'warning' },
  'needs-input': { name: 'Needs input', icon: 'input', tone: 'warning' },
  error: { name: 'Error', icon: 'error', tone: 'danger' },
  ended: { name: 'Ended', icon: 'ended', tone: 'success' }, // DD5 rev 2: Ended / Passed are success
  unknown: { name: 'Unknown', icon: 'unknown', tone: 'muted' },
};
/** The lifecycle as the status badge words it ("Waiting for permission"). */
export const lifecycleName = (l: LiveStatus['lifecycle']): string => LIFE[l].name;
const REASON: Record<string, ReasonPresentation> = {
  'Finishing…': { label: 'Finishing…', icon: 'settle', tone: 'muted' },
  'Background work': { label: 'Background work', icon: 'branch', tone: 'accent' },
};

export function statusPresentation(
  lifecycle: LiveStatus['lifecycle'] | null, confidence: LiveStatus['confidence'] | null, reasons: readonly string[] = [],
): StatusPresentation {
  const shown = reasons.flatMap((r) => (REASON[r] ? [REASON[r]] : [])); // "Probably waiting" is part of the label
  if (lifecycle === null || confidence === null) { // §3.1: missing evidence is Unknown, never Idle, and never a hidden confirmed default
    return { label: 'Unknown · inferred', accessible: 'Unknown, heuristic evidence', icon: 'unknown', evidence: 'evidence-dashed', tone: 'muted', reasons: shown, detail: 'No eligible state evidence' };
  }
  const l = LIFE[lifecycle];
  const wait = confidence === 'heuristic' && (lifecycle === 'waiting-for-permission' || lifecycle === 'needs-input');
  const label = wait ? 'Probably waiting' : confidence === 'confirmed' ? l.name : `${l.name} · inferred`;
  return {
    label, accessible: `${wait ? 'Probably waiting' : l.name}, ${confidence} evidence`, // the state and its exact tier, no contradiction
    icon: l.icon, evidence: confidence === 'confirmed' ? null : confidence === 'inferred' ? 'evidence-open' : 'evidence-dashed', tone: l.tone, reasons: shown,
    detail: wait ? `Underlying state: ${l.name} (heuristic, no observed prompt)` : null,
  };
}
