// XAIBO-PROD-702/703 (V1A-T09/T10; design §6.15.3, §6.15.5): New worktree in the launch dialog. Starts unchecked; disabled with
// its reason outside a verified git repository, without git or with checkout filters. Choosing it shows branch, folder, base and
// parent fields and Preview worktree; nothing is created on toggle. The preview is a consent surface (paths shown): repository,
// base, destination and branch, then Writes (every category), Ignored files (all unchecked; each selection measured by the service
// and shown with its policy, fallback and warnings), Setup script (shown only, never run; control and bidi characters visible),
// then the outcome and Create worktree. Main confirms creation and removal in native sheets and mints every id; this view only
// echoes the digest it was given. A worktree that may be partial says so, keeps Launch blocked (main refuses it) and offers
// Preview removal; removal shows what it deletes and Branch retained.
import { useEffect, useRef, useState } from 'react';
import { visible, visibleBlock } from '../text.ts';
import type { LaunchApi } from './launch.ts';
import type { WORKTREE_POLICIES } from '../../shared/ipc.ts';

type Rep = Record<string, unknown> & { status?: string; code?: string };
interface Opts { available: boolean; reason?: string; branches?: string[]; defaultBranchName?: string; repoFolder?: string }
interface Sel { rel: string; policy: Policy }
type Policy = (typeof WORKTREE_POLICIES)[number]; // XAIBO-PROD-719 (cleanup B #5)
const POLICY_TEXT: Record<Policy, string> = { 'clone-or-copy': 'Clone if supported; otherwise copy', clone: 'Clone only', copy: 'Copy', hardlink: 'Hard link', symlink: 'Symbolic link' };
const WARN: Partial<Record<Policy, string>> = { hardlink: 'Shared contents: edits affect the source', symlink: 'Depends on the source path' };
export const REASON: Record<string, string> = {
  'not-repository': 'cwd is not in a verified git repository', 'no-git': 'git unavailable', filter: 'Checkout filters (filter=) are configured; Xaibo cannot check out safely',
  submodules: 'The base has submodules, which Xaibo does not check out', hook: 'Repository configuration runs hooks', include: 'Repository configuration includes other files',
  fsmonitor: 'Repository configuration runs a file monitor', extension: 'The repository uses an unknown git extension', config: 'Repository configuration runs commands',
  'branch-exists': 'A branch with this name already exists', 'path-exists': 'That folder already exists', parent: 'Choose a private folder you own (no symbolic links)',
  inside: 'The folder must be outside the repository, its worktrees, Xaibo data and agent stores', invalid: 'Check the branch, folder and base', denied: 'Protected folders are unknown; try again shortly',
  expired: 'The preview expired. Preview again.', changed: 'The repository changed since the preview. Preview again.', busy: 'Xaibo is busy with another worktree step. Try again.',
  cancelled: 'Creation not confirmed. Nothing was written.', measure: 'Measure the selected ignored files first', 'too-large': 'The checkout list is too large to preview',
  'in-use': 'Worktree in use by an owned launch, a live session or an embedded terminal', /* GA-7: all three return in-use */ 'uncertain-session': 'A session in this worktree may still be running: Xaibo cannot tell that it ended', dirty: 'The worktree has uncommitted or untracked changes', gitlink: 'The worktree has submodules',
  'not-ours': 'Xaibo does not own this worktree', uncertain: 'Some copied files are uncertain after a restart', foreign: 'Ignored files Xaibo did not copy would be deleted',
  'only-copy': 'A hard link is now the only copy of its file', unavailable: 'Worktrees are unavailable right now.',
};
const reasonOf = (c: unknown) => (typeof c === 'string' ? REASON[c] ?? `Refused (${visible(c)})` : 'Refused');
const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KiB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MiB` : `${(n / (1 << 30)).toFixed(2)} GiB`);
const arr = <T,>(x: unknown) => (Array.isArray(x) ? (x as T[]) : []);
/** GA-6 R-R3: an unmeasured selection has no size; an incomplete one is a lower bound. */
const unsized = (m: Rep) => m.state === 'unavailable' || m.state === 'refused';
const andMore = (n: number, shown: number) => (n > shown ? `, and ${n - shown} more` : '');
const str = (x: unknown) => (typeof x === 'string' ? x : '');

export function WorktreeSection({ open, cwd, api, busy, onMode, onCreated }: {
  open: number; cwd: string; api: LaunchApi; busy: boolean;
  /** true while New worktree replaces the ordinary launch step (§6.15.3). */
  onMode: (on: boolean) => void;
  /** A reconciled created worktree: the launch continues in its cwd. */
  onCreated: (cwd: string) => void;
}) {
  const ask = (a: Record<string, unknown>) => (api.worktree ? api.worktree(a) : Promise.resolve({ status: 'refused', code: 'unavailable' } as Rep));
  const [opts, setOpts] = useState<Opts | null>(null), [on, setOn] = useState(false);
  const [branch, setBranch] = useState(''), [folder, setFolder] = useState(''), [base, setBase] = useState('HEAD'), [parent, setParent] = useState<string | null>(null);
  const [preview, setPreview] = useState<Rep | null>(null), [sels, setSels] = useState<Sel[]>([]), [measured, setMeasured] = useState<Rep | null>(null);
  const [result, setResult] = useState<Rep | null>(null), [removal, setRemoval] = useState<Rep | null>(null), [held, setHeld] = useState<Rep | null>(null);
  const [note, setNote] = useState(''), [working, setWorking] = useState(false);
  const [more, setMore] = useState<{ items: string[]; next: number | null } | null>(null); // GA-3 f3: candidate pages after the first
  const [rmShown, setRmShown] = useState(50); // GA-6 f3: removal inventory lines shown; Show more reads the rest before confirming
  const folderEdited = useRef(false), seq = useRef(0), mseq = useRef(0), pseq = useRef(0);
  // GA-6 R-R1: the newest preview id main still keeps (set by Preview and each measurement; main keeps 8), used to measure, page and create
  const latest = useRef('');
  // GA-3 f1: pseq drops preview and page replies made for an earlier preview or folder
  const reset = () => { ++pseq.current; setPreview(null); setSels([]); setMeasured(null); setMore(null); setNote(''); };
  useEffect(() => { setOn(false); setResult(null); setRemoval(null); setHeld(null); reset(); folderEdited.current = false; setParent(null); }, [open]);
  useEffect(() => onMode(on && result?.status !== 'created'), [on, result]); // GA-3 f2: failed or partial keeps Launch unavailable
  useEffect(() => { // options and any partial worktree for this cwd (debounced; busy retries)
    const n = ++seq.current;
    setOpts(null); setHeld(null); reset(); // GA-3 f1: a preview belongs to the folder it was made for
    if (!cwd.startsWith('/')) return;
    let t = setTimeout(function go() {
      void ask({ op: 'options', cwd }).then((r) => {
        if (n !== seq.current) return;
        if (r.status === 'refused' && r.code === 'busy') { t = setTimeout(go, 500); return; }
        const o = r as unknown as Opts;
        setOpts(typeof o.available === 'boolean' ? o : { available: false, reason: str(r.code) || 'unavailable' });
        if (o.available && !branch) setBranch(str(o.defaultBranchName));
      });
      void ask({ op: 'list' }).then((rows) => {
        if (n !== seq.current) return;
        const c = cwd.normalize('NFC').toLowerCase();
        const w = arr<Rep>(rows).find((x) => ['pending', 'partial', 'removing'].includes(str(x.state)) && (c === str(x.path).toLowerCase() || c.startsWith(str(x.path).toLowerCase() + '/')));
        setHeld(w ?? null);
      });
    }, 300);
    return () => clearTimeout(t);
  }, [cwd, open]);
  useEffect(() => { if (!folderEdited.current && opts?.repoFolder && branch) setFolder(`${opts.repoFolder}-${branch.replaceAll('/', '-')}`); }, [branch, opts]);
  useEffect(() => { // every selection change is measured by the service before it can authorize (M2)
    const n = ++mseq.current;
    setMeasured(null);
    // GA-6 R-R1: a selection cleared after a measurement is measured too, so Create has a kept preview with nothing selected
    if (preview?.status !== 'ok' || (!sels.length && latest.current === preview.previewId)) return;
    let t = setTimeout(function go() {
      void ask({ op: 'measure', previewId: latest.current, selections: sels }).then((r) => {
        if (n !== mseq.current) return;
        if (r.status === 'refused' && r.code === 'busy') { t = setTimeout(go, 400); return; }
        if (r.status === 'ok') latest.current = str(r.previewId);
        setMeasured(r);
        if (r.status !== 'ok') setNote(reasonOf(r.code));
      });
    }, 300);
    return () => clearTimeout(t);
  }, [sels, preview]);

  const doPreview = async () => {
    reset(); setWorking(true);
    const n = pseq.current;
    let r = await ask({ op: 'preview', cwd, base, branch, folder, parentId: parent });
    for (let i = 0; i < 10 && r.status === 'refused' && r.code === 'busy'; i++) { await new Promise((res) => setTimeout(res, 500)); r = await ask({ op: 'preview', cwd, base, branch, folder, parentId: parent }); } // main spaces worktree steps (review L-4)
    setWorking(false);
    if (n !== pseq.current) return;
    latest.current = r.status === 'ok' ? str(r.previewId) : '';
    setPreview(r);
    if (r.status !== 'ok') setNote(reasonOf(r.code));
  };
  const loadMore = async (cursor: number) => {
    if (preview?.status !== 'ok') return;
    const n = pseq.current;
    const r = await ask({ op: 'page', previewId: latest.current, list: 'candidates', cursor });
    if (n !== pseq.current) return;
    if (r.status !== 'ok') { setNote(reasonOf(r.code)); return; }
    // review round 1 #7: a repeated More (same cursor) is dropped once the first reply moved the cursor on
    setMore((m) => (m && m.next !== cursor ? m : { items: [...(m?.items ?? []), ...arr<unknown>(r.items).map(str)], next: typeof r.next === 'number' ? r.next : null }));
  };
  const pickParent = async () => {
    const r = await ask({ op: 'pickParent' });
    if (r.status === 'ok') { setParent(str(r.parentId)); reset(); } else if (r.status === 'refused') setNote(reasonOf(r.code));
  };
  const target = sels.length || latest.current !== preview?.previewId ? measured : preview;
  const canCreate = preview?.status === 'ok' && target?.status === 'ok' && (!sels.length || measured?.authorizes === true) && !working && !busy;
  const create = async () => {
    if (!canCreate || !target) return;
    setWorking(true); setNote('Creating worktree…');
    const r = await ask({ op: 'create', previewId: target.previewId, digest: target.digest });
    setWorking(false);
    if (r.status === 'created') { setResult({ ...r, branch }); setNote(''); onCreated(str(r.cwd)); return; }
    if (r.status === 'partial' || r.status === 'failed') { setResult({ ...r, branch }); setNote(''); return; }
    setNote(r.status === 'changed' ? REASON.changed! : reasonOf(r.code));
    if (r.code !== 'busy') setPreview(null); // GA-6 R-R2: main keeps the preview on busy, so Create can be tried again
  };
  const previewRemoval = async (worktreeId: string) => {
    setWorking(true);
    const r = await ask({ op: 'removalPreview', worktreeId });
    setWorking(false); setRemoval(r); setRmShown(50);
    const paths = arr<string>(r.paths);
    if (r.status !== 'ok') setNote(`${reasonOf(r.code)}${paths.length ? `: ${paths.slice(0, 10).map(visible).join(', ')}${andMore(paths.length, 10)}` : ''}`);
  };
  const remove = async () => {
    if (removal?.status !== 'ok') return;
    setWorking(true);
    const r = await ask({ op: 'remove', removalId: removal.removalId, digest: removal.digest });
    setWorking(false);
    if (r.status === 'removed') { setNote(`Worktree removed. Branch retained: ${visible(str(removal.branch))}`); setRemoval(null); setResult(null); setHeld(null); return; }
    setNote(r.status === 'changed' ? 'The worktree changed since the removal preview. Preview removal again.' : reasonOf(r.code));
    setRemoval(null);
  };
  const toggle = (rel: string, checked: boolean) => setSels((s) => (checked ? [...s, { rel, policy: 'clone-or-copy' }] : s.filter((x) => x.rel !== rel)));
  const setPolicy = (rel: string, policy: Policy) => setSels((s) => s.map((x) => (x.rel === rel ? { ...x, policy } : x)));
  const msel = (rel: string) => arr<Rep>(measured?.selections).find((x) => x.rel === rel);
  const off = opts === null ? 'Checking the folder…' : !opts.available ? reasonOf(opts.reason) : null;
  const cands = preview?.candidates as Rep | undefined;
  const rels = [...arr<Rep>(cands?.items).map((c) => str(c.rel)), ...(more?.items ?? [])];
  const total = typeof cands?.total === 'number' ? cands.total : rels.length;
  const nextAt = more ? more.next : rels.length < total ? rels.length : null;
  const shown = result ?? (held ? { status: 'partial', worktreeId: held.id, reason: held.reason, branch: held.branch } : null);

  const removalView = removal?.status === 'ok' ? (
    <div role="region" aria-label="Removal preview" className="x-field">
      <span>Folder: {visible(str(removal.directory))}</span>
      <span>Checkout files: {String(removal.checkoutFiles)}</span>
      <span>Ignored or copied files deleted: {arr<string>(removal.deletions).length}</span>
      <ul className="x-no-list">{arr<string>(removal.deletions).slice(0, rmShown).map((d) => <li key={d}>{visible(d)}</li>)}
        {arr<string>(removal.deletions).length > rmShown ? <li>and {arr<string>(removal.deletions).length - rmShown} more
          {' '}<button type="button" className="x-btn x-btn-quiet" onClick={() => setRmShown((n) => n + 500)}>Show more</button></li> : null}</ul>
      {arr<Rep>(removal.links).map((l) => <span key={str(l.rel)}>Link removed, target kept: {visible(str(l.rel))} → {visible(str(l.target))}</span>)}
      <span>Shared worktree metadata is removed.</span>
      <strong>Branch retained: refs/heads/{visible(str(removal.branch))}</strong>
      <button type="button" className="x-btn x-btn-danger" aria-disabled={working || undefined} onClick={() => { if (!working) void remove(); }}>Remove worktree</button>
    </div>) : null;

  if (shown) {
    const copies = shown.copies as { partial?: boolean; items?: Rep[] } | undefined;
    const ok = shown.status === 'created';
    return (
      <div className="x-field" role="group" aria-labelledby="wt-result">
        <strong id="wt-result">{ok ? `Worktree created: ${visible(str(shown.branch))}` : 'Worktree may be partial'}</strong>
        {ok ? <span className="x-hint">In: {visible(str(shown.cwd))}</span> : <span className="x-hint">Reason: {visible(str(shown.reason) || 'unknown')}. Launch stays blocked until it is reviewed or removed.</span>}
        {copies?.partial ? <>
          <span>Ignored files: may be partial</span>
          <ul className="x-no-list">{arr<Rep>(copies.items).filter((x) => x.state !== 'done').slice(0, 50).map((x) => <li key={str(x.rel)}>{visible(str(x.rel))}: {str(x.state)} ({visible(str(x.reason))})</li>)}
            {arr<Rep>(copies.items).filter((x) => x.state !== 'done').length > 50 ? <li>and {arr<Rep>(copies.items).filter((x) => x.state !== 'done').length - 50} more</li> : null}</ul>
        </> : null}
        <button type="button" className="x-btn x-btn-secondary" aria-disabled={working || undefined} onClick={() => { if (!working) void previewRemoval(str(shown.worktreeId)); }}>Preview removal</button>
        {removalView}
        <p aria-live="polite">{note}</p>
      </div>);
  }
  return (
    <div className="x-field">
      <label className="x-radio"><input type="checkbox" checked={on} disabled={!!off || busy} aria-describedby={off ? 'wt-off' : undefined}
        onChange={(e) => { setOn(e.target.checked); reset(); }} />New worktree</label>
      {off ? <span id="wt-off" className="x-hint">{off}</span> : null}
      {on && !off ? <>
        <div className="x-field"><label htmlFor="wt-branch">Branch</label>
          <input id="wt-branch" className="x-input" value={branch} spellCheck={false} autoComplete="off" onChange={(e) => { setBranch(e.target.value); reset(); }} /></div>
        <div className="x-field"><label htmlFor="wt-folder">Folder</label>
          <input id="wt-folder" className="x-input" value={folder} spellCheck={false} autoComplete="off" onChange={(e) => { folderEdited.current = true; setFolder(e.target.value); reset(); }} />
          <span className="x-hint">{parent ? 'In the folder you chose.' : 'Next to the repository.'} <button type="button" className="x-btn x-btn-quiet" onClick={() => { void pickParent(); }}>Choose folder…</button></span></div>
        <div className="x-field"><label htmlFor="wt-base">Base</label>
          <select id="wt-base" className="x-input" value={base} onChange={(e) => { setBase(e.target.value); reset(); }}>
            <option value="HEAD">Current commit (HEAD)</option>
            {(opts?.branches ?? []).map((b) => <option key={b} value={b}>{visible(b)}</option>)}
          </select></div>
        <button type="button" className="x-btn x-btn-secondary" aria-disabled={working || undefined} onClick={() => { if (!working) void doPreview(); }}>Preview worktree</button>
        {preview?.status === 'ok' ? <>
          <span>Repository: {visible(str((preview.repo as Rep).top))} · Base: {visible(str((preview.base as Rep).ref))} ({str((preview.base as Rep).oid).slice(0, 12)})</span>
          <span>Destination: {visible(str(preview.destination))} · Branch: {visible(str(preview.branch))}</span>
          <div role="region" aria-label="Writes" className="x-field">
            <ul className="x-no-list">
              {arr<Rep>(preview.writes).map((w) => <li key={str(w.category)}>{
                w.category === 'checkout' ? `Worktree folder ${visible(str(preview.destination))} and ${String(w.count)} checkout files`
                  : w.category === 'git-file' ? `.git file: ${visible(str(w.path))}`
                  : w.category === 'branch' ? `New branch ${visible(str(w.ref))} and its reflog`
                  : w.category === 'metadata' ? `Shared worktree metadata in ${visible(str(w.path))}`
                  : w.category === 'manifest' ? "Xaibo's worktree record (pending, then its owner lock)"
                  : `Copied or linked ignored files: ${sels.length}`}</li>)}
            </ul>
          </div>
          <div role="region" aria-label="Ignored files" className="x-field">
            {cands?.complete === false ? <span>Candidate list incomplete: may be partial</span> : null}
            {total ? <span>Ignored files: {total}{rels.length < total ? ` (showing ${rels.length})` : ''}</span> : null}
            {rels.map((rel) => {
              const s = sels.find((x) => x.rel === rel), m = msel(rel);
              return <div key={rel}>
                <label className="x-radio"><input type="checkbox" checked={!!s} onChange={(e) => toggle(rel, e.target.checked)} />{visible(rel)}</label>
                {s ? <>
                  <select className="x-input" aria-label={`Policy for ${rel}`} value={s.policy} onChange={(e) => setPolicy(rel, e.target.value as Policy)}>
                    {(Object.keys(POLICY_TEXT) as Policy[]).map((p) => <option key={p} value={p}>{POLICY_TEXT[p]}</option>)}
                  </select>
                  <span className="x-hint">{m ? `${unsized(m) ? 'size unavailable' : `${m.state === 'incomplete' ? 'at least ' : ''}${bytes(Number(m.bytes))} · ${String(m.entries)} entries`} · ${str(m.state)}${m.reason ? ` (${str(m.reason)})` : ''}${m.fallback ? ' · will copy' : ''}` : 'Measuring…'}{WARN[s.policy] ? ` · ${WARN[s.policy]}` : ''}</span>
                </> : null}
              </div>;
            })}
            {nextAt !== null ? <button type="button" className="x-btn x-btn-quiet" onClick={() => { void loadMore(nextAt); }}>More</button> : null}
            {sels.length ? <span>{measured?.status === 'ok' ? `Selected: ${arr<Rep>(measured.selections).some(unsized) ? 'size unavailable' : `${arr<Rep>(measured.selections).some((x) => x.state === 'incomplete') ? 'at least ' : ''}${bytes(Number((measured.totals as Rep).bytes))}, ${String((measured.totals as Rep).entries)} entries of the 2 GiB / 50,000 entries cap`}${measured.authorizes ? '' : ' · cannot be copied as measured'}` : 'Measuring…'}</span> : <span className="x-hint">Nothing selected.</span>}
          </div>
          <div role="region" aria-label="Setup script — shown only, never run" className="x-field">
            {arr<Rep>(preview.setup).length ? arr<Rep>(preview.setup).map((s) => <div key={str(s.path)}>
              <span>{visible(str(s.path))}</span>
              <pre className="x-code x-code-region" tabIndex={0}>{typeof s.text === 'string' ? visibleBlock(s.text) : 'Unavailable (unreadable or over 64 KiB)'}</pre>
            </div>) : <span className="x-hint">No setup script at the base commit.</span>}
          </div>
        </> : null}
        <button type="button" className="x-btn x-btn-primary" aria-disabled={!canCreate || undefined} onClick={() => { void create(); }}>Create worktree</button>
      </> : null}
      <p aria-live="polite">{note}</p>
    </div>
  );
}
