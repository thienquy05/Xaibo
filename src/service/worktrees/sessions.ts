// XAIBO-PROD-702 (V1A-T09, review H1; GA-6 R-S1): the service's worktree session view, out of index.ts so tests drive the real
// wiring. A worktree is in use while a stored session inside it is live, or while a launch recorded into it is still Starting… or
// bound to a live session; it is only uncertain (refused as uncertain-session, never "in use by an owned launch") while what holds
// it is not known live or ended: an idle or unknown stored session, a launch with no session id, or a pre-allocated session that was
// never stored once its provisional row is gone (a restart). Whether the owner may remove such a worktree after confirming is DL-A20.
// ponytail: a launch without a pre-allocated session id binds by folder only, so it stays uncertain (removal refused; the owner can
// still unlock and remove it with git); record the bound session on the launch row if that is too strict.
import type { DatabaseSync } from 'node:sqlite';
import { cwdKey } from '../paths.ts';
import type { Health, Lifecycle } from '../status/engine.ts';
import { resumeLiveness } from '../status/resume-liveness.ts';
import type { InteractiveOptions, LaunchState } from './interactive.ts';

const WORST = { 'not-live': 0, uncertain: 1, live: 2 } as const;
const likeUnder = (p: string) => `${p.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}/%`;

export function worktreeSessions(o: {
  db: () => DatabaseSync;
  status: (agent: string, sessionId: string, profileId: string) => { lifecycle: Lifecycle; health: Health } | null;
  provisional: { list(): readonly { key: string; state: string }[] };
}): InteractiveOptions['sessions'] {
  const livenessOf = (rows: { agent: string; p: string; n: string }[]) => rows.reduce<keyof typeof WORST>((w, r) => {
    const st = o.status(r.agent, r.n, r.p);
    const l = resumeLiveness({ status: st ? { lifecycle: st.lifecycle, health: st.health } : null });
    return WORST[l] > WORST[w] ? l : w;
  }, 'not-live');
  return {
    cwdInUse: (p) => {
      try {
        const db = o.db(), key = cwdKey(p);
        if (!db.isOpen) return true;
        const rows = db.prepare("SELECT agent, profile_id AS p, native_session_id AS n FROM sessions WHERE cwd_key = ? OR cwd_key LIKE ? ESCAPE '\\' LIMIT 257").all(key, likeUnder(key)) as { agent: string; p: string; n: string }[];
        if (rows.length > 256) return true;
        const w = livenessOf(rows);
        return w === 'live' ? true : w === 'uncertain' ? 'uncertain' : false;
      } catch { return true; }
    },
    launchState: (l): LaunchState => {
      const row = o.provisional.list().find((r) => r.key === l.key);
      if (row) return row.state === 'failed' ? 'ended' : 'unbound';
      if (!l.nativeId) return 'uncertain';
      try {
        const db = o.db();
        if (!db.isOpen) return 'uncertain';
        const rows = db.prepare('SELECT agent, profile_id AS p, native_session_id AS n FROM sessions WHERE native_session_id = ? LIMIT 8').all(l.nativeId) as { agent: string; p: string; n: string }[];
        if (!rows.length) return 'uncertain'; // GA-6 R-S1: pre-allocated, never stored, and no provisional row any more
        const w = livenessOf(rows);
        return w === 'not-live' ? 'ended' : w;
      } catch { return 'uncertain'; }
    },
  };
}
