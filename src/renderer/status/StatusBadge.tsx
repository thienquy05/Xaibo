// Status badge (design §3.1–§3.2, §4; P4-T01; XAIBO-PROD-691 DD5-01/DD5-05): a tinted status pill with one leading Lucide icon and the
// word, then reasons as inline glyph + words. Icons are aria-hidden: the text says it all.
import type { LiveStatus } from '../../shared/ipc.ts';
import { findingBadges, statusExtras } from '../model.ts';
import { Accessibility, Activity, ArrowLeft, Ban, Bot, Coins, DollarSign, Rocket, RotateCw, Check, ChevronDown, ChevronRight, ChevronsDown, ChevronsUp, CircleCheck, CircleDashed, CircleHelp, CirclePause, CircleX, ClockAlert, Dot, Ellipsis, File, Folder, GitBranch, GitFork, Hourglass, Info, LayoutDashboard, Link, ListEnd, ListFilter, LoaderCircle, MessageCircleQuestionMark, MessagesSquare, Network, PanelBottomClose, PanelBottomOpen, Pin, Play, Search, Settings, ShieldAlert, ShieldCheck, Square, SquareArrowOutUpRight, Target, Terminal, Trash2, TriangleAlert, Undo2, Unlink, X, type LucideIcon } from 'lucide-react';
import type { IconId } from './icons.ts';
import { statusPresentation } from './presentation.ts';

/** One §4 Lucide icon (XAIBO-PROD-691): 16 px, stroke 2, aria-hidden (the control or text names the meaning). */
const DRAWN: Record<IconId, LucideIcon> = {
  dashboard: LayoutDashboard, session: MessagesSquare, map: Network, settings: Settings, missions: Target, busy: Activity, permission: ShieldAlert, input: MessageCircleQuestionMark, idle: CirclePause, hourglass: Hourglass, ended: CircleCheck, error: CircleX, unknown: CircleHelp, 'clock-gap': ClockAlert, 'evidence-solid': Dot, 'evidence-open': CircleDashed, 'evidence-dashed': CircleDashed, check: Check, link: Link, unlink: Unlink, external: SquareArrowOutUpRight, control: ShieldCheck, settle: ListEnd, branch: GitBranch, finding: TriangleAlert, close: X, back: ArrowLeft, more: Ellipsis, information: Info, search: Search, chevron: ChevronRight, 'chevron-down': ChevronDown, first: ChevronsUp, latest: ChevronsDown, 'panel-close': PanelBottomClose, 'panel-open': PanelBottomOpen, accessibility: Accessibility, terminal: Terminal, stop: Square, folder: Folder, file: File, pin: Pin, trash: Trash2, restore: Undo2, loading: LoaderCircle, resume: Play, fork: GitFork, filter: ListFilter, agent: Bot, tokens: Coins, cost: DollarSign, refresh: RotateCw, launch: Rocket,
  deny: Ban, interrupt: CirclePause, send: Play, // XAIBO-PROD-709 (V1A-T05b)
};
export function Icon({ id }: { id: IconId }) {
  const C = DRAWN[id];
  return <C className={id === 'loading' ? 'x-icon x-loading' : 'x-icon'} size={16} strokeWidth={2} aria-hidden="true" focusable="false" />;
}

/** DD5-05: a tinted pill: the lifecycle icon, the word and its evidence glyph; the evidence tier is spoken, and printed only when not the
 *  confirmed default. */
export function StatusPill({ p }: { p: { label: string; accessible: string; icon: IconId; evidence: IconId | null; tone: string } }) {
  return <span className={`x-pill x-tone-${p.tone}`}><Icon id={p.icon} /><span aria-hidden="true" data-field="pill-label">{p.label}</span>{p.evidence ? <Icon id={p.evidence} /> : null}<span className="x-sr-only">{p.accessible}</span></span>;
}

export function StatusBadge({ status }: { status: LiveStatus | null }) {
  const p = statusPresentation(status?.lifecycle ?? null, status?.confidence ?? null, status?.reason ? [status.reason] : []);
  return (
    <span className="x-status">
      <StatusPill p={p} />
      {p.reasons.map((r) => <span key={r.label} className={`x-status-item x-tone-${r.tone}`}> <Icon id={r.icon} /><span>{r.label}</span></span>)}
      {p.detail ? <span className="x-status-item x-tone-muted"> {p.detail}</span> : null}
    </span>
  );
}

/** A record's status line (design §3.2): the last-known qualifier, the badge, health/last-turn words and §6.4 finding
 *  badges. Workspace's compact list row has its own shorter form. */
export function StatusLine({ status, lastKnown }: { status: LiveStatus | null; lastKnown: boolean }) {
  return (
    <>
      {lastKnown ? <span>Last known: </span> : null}
      <StatusBadge status={status} />
      {status ? statusExtras(status).map((t) => <span key={t}> · {t}</span>) : null}
      {findingBadges(status).map((t) => <span key={t}> <Icon id="finding" /> {t}</span>)}
    </>
  );
}
