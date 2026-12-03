// XAIBO-PROD-702/703 (V1A-T09/T10; design .handoff/v1a-t09-t10-design.md, design §6.15.3 and §6.15.5; review fixes H1, M6, M7, M8,
// L7): main's routing of the renderer's worktree asks to the service. Main mints every command, preview and removal id (random
// UUIDs, L7) and keeps each preview's digest as the service routed it: the renderer only echoes it, and a create or remove with any
// other digest is refused without a send. Previews are single use and expire like launch previews. One options, preview or measure
// job at a time (M8); one creation at a time, GAP_MS apart, none within COOLDOWN_MS of a cancelled sheet or a refused creation. The
// picked parent stays here under one slot id. Creation is confirmed in a main-owned native sheet naming the destination, the branch
// and any hard or symbolic links (M7; Cancel first and default; a click within CLICK_MS counts as Cancel); it is never a launch
// grant. Removal is confirmed in a sheet built here from the routed service reply (M6), refused while a live embedded terminal is
// inside the worktree, checked again just before the removal is forwarded (H1). A cwd inside a pending, partial or removing worktree
// blocks launch (M9). No Electron import (index.ts wires it).
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { q, type GrantDialog } from '../grants.ts';
import { CLICK_MS, COOLDOWN_MS, GAP_MS, PREVIEW_MS, PREVIEWS_MAX } from './flow.ts';
import type { WorktreeAsk } from '../../shared/ipc.ts';

export type WorktreeDialog = GrantDialog;
export interface WorktreeDeps {
  /** One ask to the service (id: main's command id); resolves the service's reply, or a refusal when it did not answer. */
  send(c: { id: string; op: string } & Record<string, unknown>): Promise<unknown>;
  uuid(): string;
  /** Monotonic clock (ms). */
  mono(): number;
  /** The native message box; true only for the confirming button. */
  confirm(d: WorktreeDialog): Promise<boolean>;
  /** The native folder picker; null when cancelled. */
  pickFolder(): Promise<string | null>;
  /** The cwd of every live embedded terminal (main's PTY host). */
  ptyCwds(): string[];
  /** Main's log: one fixed outcome code per create and remove (privacy: never a path, a name or service text). */
  log?(event: string): void;
}
type Refused = { status: 'refused'; code: string };
type Reply = Record<string, unknown> & { status: string };
const refused = (code: string): Refused => ({ status: 'refused', code });
const fold = (s: string) => s.normalize('NFC').toLowerCase();
const realOr = (p: string) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const within = (p: string, dir: string) => { const a = fold(p), b = fold(dir); return a === b || a.startsWith(b + '/'); };
const str = (x: unknown) => (typeof x === 'string' ? x : '');
const BLOCKING = new Set(['pending', 'partial', 'removing']);
/** The outcome codes main logs; anything else (a service reply main does not know) is logged as other. */
const LOGGED = new Set(['created', 'partial', 'failed', 'changed', 'removed', 'cancelled', 'busy', 'expired', 'invalid', 'unavailable', 'duplicate', 'conflict', 'measure',
  'in-use', 'uncertain-session', 'dirty', 'gitlink', 'not-ours', 'uncertain', 'foreign', 'only-copy', 'git-failed', 'no-git', 'parent', 'inside', 'path-exists', 'branch-exists', 'denied',
  'filter', 'submodules', 'setup', 'too-large', 'worktree']);
const SANDBOX_NOTE = 'Nothing runs in it: setup scripts are shown, never run.';

interface Held { at: number; digest: string; destination: string; branch: string; links: { hard: number; symbolic: number }; copies: number }
interface Removal { at: number; digest: string; directory: string; branch: string; checkoutFiles: number; deletions: number; links: { rel: string; target: string }[] }

export function createDialog(h: Held): WorktreeDialog {
  const detail = [
    `Folder: ${q(h.destination)}`, `New branch: ${q(h.branch)}`, `Ignored files copied or linked: ${h.copies}`,
    ...(h.links.hard ? [`Hard links: ${h.links.hard} (Shared contents: edits affect the source)`] : []),
    ...(h.links.symbolic ? [`Symbolic links: ${h.links.symbolic} (Depends on the source path)`] : []),
    '', 'Xaibo creates the folder, the branch and its git metadata.', SANDBOX_NOTE,
  ].join('\n');
  return { type: 'warning', title: 'Create worktree', message: 'Create this worktree?', detail, buttons: ['Cancel', 'Create worktree'], defaultId: 0, cancelId: 0, noLink: true };
}
export function removeDialog(r: Removal): WorktreeDialog {
  const detail = [
    `Folder: ${q(r.directory)}`, `Checkout files: ${r.checkoutFiles}`, `Ignored or copied files: ${r.deletions}`,
    ...(r.links.length ? [`Links removed, targets kept: ${r.links.length}`, ...r.links.slice(0, 5).map((l) => `  ${q(l.rel)} -> ${q(l.target)}`)] : []),
    'Shared worktree metadata is removed.', `Branch retained: ${q(r.branch)}`,
  ].join('\n');
  return { type: 'warning', title: 'Remove worktree', message: 'Remove this worktree? Its folder and the files listed are deleted.', detail, buttons: ['Cancel', 'Remove worktree'], defaultId: 0, cancelId: 0, noLink: true };
}

export function worktreeFlow(d: WorktreeDeps) {
  const previews = new Map<string, Held>(), removals = new Map<string, Removal>();
  let job = false, creating = false, removing = false, lastCreate = -Infinity, cooldownUntil = -Infinity, lastJob = -Infinity;
  let parent: { id: string; path: string } | null = null;
  const send = (op: string, args: Record<string, unknown> = {}) => d.send({ id: d.uuid(), op, ...args }) as Promise<Reply>;
  const keep = <T extends { at: number }>(m: Map<string, T>, id: string, v: T) => {
    const now = d.mono();
    for (const [k, x] of m) if (now - x.at > PREVIEW_MS) m.delete(k);
    while (m.size >= PREVIEWS_MAX) m.delete(m.keys().next().value!);
    m.set(id, v);
  };
  /** Single use: taken, then checked for expiry. */
  const take = <T extends { at: number }>(m: Map<string, T>, id: string): T | null => { const v = m.get(id); m.delete(id); return v && d.mono() - v.at <= PREVIEW_MS ? v : null; };
  /** M8: one options, preview or measure job at a time; review L-4: GAP_MS apart. */
  const exclusive = async (fn: () => Promise<Reply | Refused>): Promise<Reply | Refused> => {
    if (job || d.mono() - lastJob < GAP_MS) return refused('busy');
    job = true;
    try { return await fn(); } finally { job = false; lastJob = d.mono(); }
  };
  const logged = <T extends Reply | Refused>(op: 'create' | 'remove', r: T): T => {
    const code = r.status === 'refused' ? (r as { code?: unknown }).code : r.status;
    d.log?.(`worktree_${op}_${typeof code === 'string' && LOGGED.has(code) ? code.replaceAll('-', '_') : 'other'}`);
    return r;
  };
  const ptyInside = (dir: string) => d.ptyCwds().some((c) => within(realOr(c), dir));
  const confirmed = async (dialog: WorktreeDialog) => {
    const opened = d.mono();
    const yes = await d.confirm(dialog);
    return yes && d.mono() - opened >= CLICK_MS;
  };
  const held = (r: Reply, sels: { policy: string }[]): Held => ({ at: d.mono(), digest: str(r.digest), destination: str(r.destination), branch: str(r.branch), copies: sels.length,
    links: { hard: sels.filter((s) => s.policy === 'hardlink').length, symbolic: sels.filter((s) => s.policy === 'symlink').length } });

  const api = {
    options: (a: { cwd: string }) => exclusive(() => send('options', { cwd: a.cwd })),

    async pickParent(): Promise<{ status: 'ok'; parentId: string } | { status: 'cancelled' } | Refused> {
      const picked = await d.pickFolder();
      if (!picked) return { status: 'cancelled' };
      let real: string;
      try { real = realpathSync.native(picked); } catch { return refused('parent'); }
      parent = { id: d.uuid(), path: real }; // one slot: a newer pick replaces the older id
      return { status: 'ok', parentId: parent.id };
    },

    async preview(a: Omit<Extract<WorktreeAsk, { op: 'preview' }>, 'op'>) {
      if (a.parentId !== null && a.parentId !== parent?.id) return refused('parent');
      const parentPath = a.parentId === null ? null : parent!.path;
      return exclusive(async () => {
        const previewId = d.uuid();
        const r = await send('preview', { previewId, cwd: a.cwd, base: a.base, branch: a.branch, folder: a.folder, parent: parentPath });
        if (r.status === 'ok' && r.previewId === previewId) keep(previews, previewId, held(r, []));
        return r;
      });
    },

    async page(a: Omit<Extract<WorktreeAsk, { op: 'page' }>, 'op'>) {
      const h = previews.get(a.previewId);
      if (!h || d.mono() - h.at > PREVIEW_MS) return refused('expired');
      return send('page', { previewId: a.previewId, list: a.list, cursor: a.cursor });
    },

    /** A measurement is a new preview with a new main-minted id (M2). */
    measure: (a: Omit<Extract<WorktreeAsk, { op: 'measure' }>, 'op'>) => exclusive(async () => {
      const h = previews.get(a.previewId);
      if (!h || d.mono() - h.at > PREVIEW_MS) return refused('expired');
      const newPreviewId = d.uuid();
      const r = await send('measure', { previewId: a.previewId, newPreviewId, selections: a.selections });
      if (r.status === 'ok' && r.previewId === newPreviewId) keep(previews, newPreviewId, held(r, a.selections)); // links named from what main forwarded
      return r;
    }),

    async create(a: { previewId: string; digest: string }): Promise<Reply | Refused> {
      const t = d.mono();
      if (creating || t - lastCreate < GAP_MS || t < cooldownUntil) return refused('busy'); // the preview is kept
      const h = take(previews, a.previewId);
      if (!h) return refused('expired');
      if (a.digest !== h.digest) return refused('changed');
      creating = true;
      try {
        if (!(await confirmed(createDialog(h)))) { cooldownUntil = d.mono() + COOLDOWN_MS; return refused('cancelled'); } // M7
        const r = await send('create', { previewId: a.previewId, digest: h.digest });
        lastCreate = d.mono();
        if (r.status === 'refused') cooldownUntil = d.mono() + COOLDOWN_MS;
        return r;
      } finally { creating = false; }
    },

    list: () => send('list'),

    /** M9: true when cwd is inside a pending (outcome unknown), partial or removing worktree; an unreadable list blocks. */
    async blocksLaunch(cwd: string): Promise<boolean> {
      const rows = await send('list').catch(() => null) as unknown;
      if (!Array.isArray(rows)) return true;
      const c = realOr(cwd);
      return rows.some((w: { state?: unknown; path?: unknown }) => typeof w?.path === 'string' && BLOCKING.has(str(w.state)) && within(c, w.path));
    },

    async removalPreview(a: { worktreeId: string }): Promise<Reply | Refused> {
      if (removing) return refused('busy');
      const removalId = d.uuid();
      const r = await send('removalPreview', { removalId, worktreeId: a.worktreeId });
      if (r.status !== 'ok' || r.removalId !== removalId) return r;
      if (ptyInside(str(r.directory))) return refused('in-use'); // H1: a live embedded terminal inside it
      keep(removals, removalId, { at: d.mono(), digest: str(r.digest), directory: str(r.directory), branch: str(r.branch),
        checkoutFiles: Number(r.checkoutFiles) || 0, deletions: Array.isArray(r.deletions) ? r.deletions.length : 0,
        links: Array.isArray(r.links) ? (r.links as { rel: unknown; target: unknown }[]).map((l) => ({ rel: str(l?.rel), target: str(l?.target) })) : [] });
      return r;
    },

    async remove(a: { removalId: string; digest: string }): Promise<Reply | Refused> {
      if (removing) return refused('busy');
      const h = take(removals, a.removalId);
      if (!h) return refused('expired');
      if (a.digest !== h.digest) return refused('changed');
      if (ptyInside(h.directory)) return refused('in-use');
      removing = true;
      try {
        if (!(await confirmed(removeDialog(h)))) return refused('cancelled'); // M6: built here from the routed reply
        if (ptyInside(h.directory)) return refused('in-use'); // H1: again, just before forwarding
        return await send('remove', { removalId: a.removalId, digest: h.digest });
      } finally { removing = false; }
    },
  };
  return { ...api, create: async (a: { previewId: string; digest: string }) => logged('create', await api.create(a)), remove: async (a: { removalId: string; digest: string }) => logged('remove', await api.remove(a)) };
}
