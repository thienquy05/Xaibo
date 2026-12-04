// Read-only session list (P1-T12, OQ-P1-04; P4-T03 virtualized record list, design §5.1): one record per session with
// title, agent and folder first, then status and the remaining fields as labeled detail. Every transcript-derived string
// is a React text node run through visible() (EC-55). P4-T05d: the Session area's list is the workspace's compact list
// (workspace/Workspace.tsx); this full record stays for the Dashboard's live sessions, opened from its title (XAIBO-PROD-694).
import { useState, type ReactNode } from 'react';
import type { SessionRow } from '../shared/ipc.ts';
import { IconButton } from './components/IconButton.tsx';
import { folderLabel } from './history/browse.ts';
import { contextText, costText, formatTime, markers, originText } from './model.ts';
import { Icon, StatusLine } from './status/StatusBadge.tsx';
import { OwnershipBadge } from './status/Ownership.tsx';
import { ownershipOf } from './status/ownership-view.ts';
import { useTerminalList } from './terminal/terminal-list.ts';
import { useOwnedList } from './owned/owned-list.ts'; // XAIBO-PROD-709
import { useAcpList } from './owned/acp-list.ts'; // XAIBO-PROD-710
import { show, visible } from './text.ts';

/** XAIBO-PROD-509 (EC-66): the native title, else "Untitled" followed by a muted first-prompt excerpt (in-app only). */
export function Title({ row }: { row: Pick<SessionRow, 'title' | 'excerpt'> }) {
  if (row.title) return <>{visible(row.title)}</>;
  return <>Untitled{row.excerpt ? <span className="x-excerpt" data-field="excerpt"> · {visible(row.excerpt)}</span> : null}</>;
}

/** XAIBO-PROD-694: a record's primary-button content: the title, then the agent and place (review L: one copy for both lists). */
export function RecordHead({ row, titleId, children }: { row: Pick<SessionRow, 'title' | 'excerpt'>; titleId?: string; children: ReactNode }) {
  return <><span className="x-record-title" data-field="title" id={titleId}><Title row={row} /></span><span className="x-record-sub">{children}</span></>;
}

/** One session record; `lastKnown` qualifies its status while the collector is not running (design §3.2, §6.0).
 *  XAIBO-PROD-694 (design §6.1 DD5): one primary button (title, agent · folder label) opens the session; a sibling Session
 *  details icon shows the full path, origin, context and cost in place; coverage markers show only when there are some.
 *  Review M1: visible names can repeat, so the button is described by the full path and Session details by the title. */
export function Record({ row, lastKnown = false, onOpen }: { row: SessionRow; lastKnown?: boolean; onOpen?: (row: SessionRow) => void }) {
  const terms = useTerminalList(); // XAIBO-PROD-705
  const owned = useOwnedList(); // XAIBO-PROD-709: Owned controls channels (ownership by agent, profile, native id)
  const acp = useAcpList(); // XAIBO-PROD-710: Agent protocol channels (by stored session, or agent, profile, native id)
  const m = markers(row);
  const [details, setDetails] = useState(false);
  const id = `record-details-${row.id}`;
  const head = <RecordHead row={row} titleId={`record-title-${row.id}`}><span data-field="agent">{visible(row.agent)}</span> · <span data-field="folder">{visible(folderLabel(row.cwd))}</span></RecordHead>;
  return (
    <article className="x-record">
      <div className="x-record-top">
        {onOpen ? <button type="button" className="x-record-main" data-open-id={row.id} aria-describedby={`record-path-${row.id}`} onClick={() => onOpen(row)}>{head}</button> : <p className="x-record-main">{head}</p>}
        <IconButton icon="information" label="Session details" aria-expanded={details} aria-controls={id} aria-describedby={`record-title-${row.id}`} onClick={() => setDetails((d) => !d)} />
      </div>
      <p className="x-record-status" data-field="status">
        <StatusLine status={row.live} lastKnown={lastKnown} /> <OwnershipBadge kind={ownershipOf(row, terms, owned, acp)} />
      </p>
      <p className="x-record-meta">
        <span data-field="model">{visible(row.model)}</span> · <span data-field="activity">{formatTime(row.lastActivity)}</span>
        {m.map((x) => <span key={x} className="x-tone-warning" data-field="coverage"> · <Icon id="finding" /> {x}</span>)}
      </p>
      {/* ponytail: the expanded state lives in the record, so a record the virtual list unmounts closes again */}
      <dl id={id} className="x-record-fields" hidden={!details}>
        <div><dt>Folder</dt><dd className="x-record-path" data-field="path" id={`record-path-${row.id}`}>{show(row.cwd, 'Unknown')}</dd></div>
        <div><dt>Origin</dt><dd data-field="origin">{originText(row)}</dd></div>
        <div><dt>Context</dt><dd data-field="context">{contextText(row.contextPct)}</dd></div>
        <div><dt>Cost</dt><dd data-field="cost">{costText(row.costUsd, row.costCoverage)}</dd></div>
      </dl>
    </article>
  );
}
