// V1C-T08b (XAIBO-PROD-760, run 399; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 section 4; design §6.17.4): main's
// MCP interrupt confirmation. An admitted request (the service's mcpControl, ids only) is resolved here to the channel holding its
// generation, and the turn running at that moment becomes its target: never one found at Review. Review (the renderer sends the
// request id only) fetches the authoritative offer, checks it against the entry and opens one native warning at a time (Cancel
// default, 750 ms click guard, escaped consent facts, over budget refused, never cut). The service's go is handled in one synchronous
// step: the entry is confirming, its service epoch is current, admission is open and no dispatch record holds the session; then the
// record is taken and the channel compares and writes on the bound turn. A dispatch record lives in main (a service restart keeps it)
// and blocks new requests for that session from any registration until evidence from the originating channel reconciles it: the
// bound turn ended (stopped when interrupted) or the channel's process ended. Every result goes back as mcpControlDone. No Electron.
import { IPC_VERSION, type McpControlChannel, type McpControlOffer, type McpControlResult, type ServiceCommand, type ServiceEvent } from '../shared/ipc.ts';
import { esc, q } from './grants.ts';

type Key = { agent: string; profile: string; sessionId: string };
/** One channel kind's adapter (appserver/control.ts, acp.ts mcp): turns are opaque strings. */
export interface McpChannels {
  target(gen: string, k: Key): { handle: string; turn: string | null } | null;
  controlled(handle: string, gen: string): boolean;
  evidence(handle: string, turn: string): 'current' | 'stopped' | 'ended' | 'lost';
  /** uncertain: some frames went out but the interrupt itself was not written (kept as a dispatch, outcome unavailable). */
  interrupt(handle: string, gen: string, turn: string): 'written' | 'changed' | 'refused' | 'uncertain';
}
export type McpControlState = 'pending' | 'confirming' | 'requested' | 'unavailable' | 'stopped' | 'ended' | 'cancelled' | 'expired' | 'failed';
/** What the renderer gets (ids and state only; T08c shows it). */
export interface McpControlEntry { req: string; agent: string; profile: string; session: string; channel: McpControlChannel; state: McpControlState }
export interface InterruptDialog { type: 'warning'; title: string; message: string; detail: string; buttons: [string, string]; defaultId: 0; cancelId: 0; noLink: true }
export interface McpControlDeps {
  channels: Record<McpControlChannel, McpChannels>;
  send(c: ServiceCommand): void;
  /** The native warning; true only for Interrupt. Aborting the signal closes it. */
  confirm(d: InterruptDialog, signal: AbortSignal): Promise<boolean>;
  push(list: McpControlEntry[]): void;
  /** True while another native sheet is open on our window (a queued dialog would start the click guard before it is seen). */
  busy(): boolean;
  /** A monotonic clock (ms). */
  now(): number;
  log(event: string): void;
}

const DETAIL_MAX = 6_000;
const CLICK_MS = 750; // a click this soon after the dialog opened counts as Cancel (as grants.ts)
const REPLY_MS = 10_000;
const KEPT = 8; // settled, reconciled entries kept for the renderer
const PENDING_MAX = 32; // the service holds at most 4; this only bounds main against a misbehaving service
const SETTLED = new Set<McpControlState>(['stopped', 'ended', 'cancelled', 'expired', 'failed']);

/** The native confirmation (design §6.17.4): three rows and one consequence; null when its escaped detail is over the budget. */
export function interruptDialog(o: McpControlOffer, turn: string): InterruptDialog | null {
  const detail = [
    `Session: ${o.title === null ? 'Untitled' : q(o.title)} · ${q(o.agent)} / ${q(o.profile)} · Controlled here · ID ${q(o.session)}`,
    `Turn: ${o.channel === 'acp' ? `Prompt request ${esc(turn)}` : q(turn)}`,
    `Requested by: ${q(o.registration.label)} · ${q(o.registration.agent)} / ${q(o.registration.profile)} · Registration ${esc(o.registration.id)}`,
    '', 'Only this turn stops.'].join('\n');
  if (detail.length > DETAIL_MAX) return null;
  return { type: 'warning', title: 'Interrupt this turn?', message: 'Interrupt this turn?', detail, buttons: ['Cancel', 'Interrupt'], defaultId: 0, cancelId: 0, noLink: true };
}

type Reply = Extract<ServiceEvent, { type: 'mcpControlReply' }>['result'];
interface Entry extends McpControlEntry { readonly gen: string; readonly handle: string; readonly turn: string; epoch: number; ac: AbortController | null; wait: number | null }

export function createMcpControl(d: McpControlDeps) {
  const entries = new Map<string, Entry>();
  const records = new Map<string, { req: string; channel: McpControlChannel; handle: string; turn: string }>();
  const waits = new Map<number, (r: Reply | null) => void>();
  let nextId = 0, epoch = 0, admission = true, open = false, scheduled = false;
  const sk = (agent: string, profile: string, session: string) => `${agent}\0${profile}\0${session}`;
  const list = (): McpControlEntry[] => [...entries.values()].map((e) => ({ req: e.req, agent: e.agent, profile: e.profile, session: e.session, channel: e.channel, state: e.state }));
  const push = () => { if (!scheduled) { scheduled = true; setImmediate(() => { scheduled = false; d.push(list()); }); } };
  const done = (req: string, outcome: McpControlResult) => { d.send({ v: IPC_VERSION, type: 'mcpControlDone', req, outcome }); d.log(`mcp_control_${outcome}`); };
  const prune = () => {
    const old = [...entries.values()].filter((e) => SETTLED.has(e.state));
    for (const e of old.slice(0, Math.max(0, old.length - KEPT))) entries.delete(e.req);
  };
  /** Ends a pre-dispatch entry: aborts its dialog, releases its outstanding offer or confirm wait, reports `outcome` when given. */
  const settle = (e: Entry, state: McpControlState, outcome?: McpControlResult) => {
    if (e.state !== 'pending' && e.state !== 'confirming') return;
    e.state = state;
    e.ac?.abort();
    if (e.wait !== null) waits.get(e.wait)?.(null);
    if (outcome) done(e.req, outcome);
    prune();
    push();
  };
  const ask = (e: Entry, make: (id: number) => ServiceCommand, onReply: (r: Reply | null) => void) => {
    const id = ++nextId;
    const timer = setTimeout(() => { waits.get(id)?.(null); }, REPLY_MS);
    timer.unref?.();
    e.wait = id;
    waits.set(id, (r) => { waits.delete(id); clearTimeout(timer); if (e.wait === id) e.wait = null; onReply(r); });
    d.send(make(id));
  };
  /** The service committed: one synchronous step from the checks to the write (record F r4 section 4). */
  const dispatch = (e: Entry) => {
    if (e.state !== 'confirming') return;
    const key = sk(e.agent, e.profile, e.session);
    if (e.epoch !== epoch || !admission || records.has(key)) { settle(e, 'expired', 'expired'); return; }
    records.set(key, { req: e.req, channel: e.channel, handle: e.handle, turn: e.turn });
    e.state = 'requested';
    const r = d.channels[e.channel].interrupt(e.handle, e.gen, e.turn);
    if (r === 'uncertain') { e.state = 'unavailable'; done(e.req, 'unavailable'); push(); return; } // the record stays until evidence
    if (r === 'written') {
      done(e.req, 'requested');
      for (const x of [...entries.values()]) if (x !== e && sk(x.agent, x.profile, x.session) === key) settle(x, 'expired', 'expired'); // one interrupt per turn
      push();
      return;
    }
    records.delete(key);
    e.state = 'confirming'; // settle() ends only pre-dispatch entries: nothing was written
    settle(e, r === 'changed' ? 'expired' : 'failed', r === 'changed' ? 'expired' : 'failed');
  };

  return {
    list,
    receive(ev: Extract<ServiceEvent, { type: 'mcpControl' | 'mcpControlGone' | 'mcpControlReply' }>): void {
      if (ev.type === 'mcpControlReply') { waits.get(ev.id)?.(ev.result); return; }
      if (ev.type === 'mcpControlGone') { const e = entries.get(ev.req); if (e) settle(e, 'expired'); return; }
      if (entries.has(ev.req)) return;
      if (!admission) { done(ev.req, 'expired'); return; }
      if (records.has(sk(ev.agent, ev.profile, ev.session)) || [...entries.values()].filter((e) => e.state === 'pending' || e.state === 'confirming').length >= PENDING_MAX) { done(ev.req, 'busy'); return; }
      const t = d.channels[ev.channel].target(ev.gen, { agent: ev.agent, profile: ev.profile, sessionId: ev.session });
      if (!t) { done(ev.req, 'not-controlled'); return; }
      if (t.turn === null) { done(ev.req, 'no-turn'); return; }
      entries.set(ev.req, { req: ev.req, agent: ev.agent, profile: ev.profile, session: ev.session, channel: ev.channel, state: 'pending', gen: ev.gen, handle: t.handle, turn: t.turn,
        epoch, ac: null, wait: null });
      push();
    },
    /** The owner's Review of one entry (one dialog at a time). Resolves the entry's state afterwards, or busy / unknown. */
    async review(req: string): Promise<McpControlState | 'busy' | 'unknown'> {
      const e = entries.get(req);
      if (!e) return 'unknown';
      if (e.state !== 'pending') return e.state;
      if (open || d.busy()) return 'busy'; // security review M1: never queued behind another sheet
      open = true;
      try {
        const r = await new Promise<Reply | null>((resolve) => { ask(e, (id) => ({ v: IPC_VERSION, type: 'mcpControlOffer', id, req }), resolve); });
        if (e.state !== 'pending') return e.state;
        const o = r?.status === 'offer' ? r.offer : null;
        const dialog = o && o.req === req && o.gen === e.gen && o.channel === e.channel && o.agent === e.agent && o.profile === e.profile && o.session === e.session
          ? interruptDialog(o, e.turn) : null;
        if (!dialog) { settle(e, 'expired', 'expired'); return e.state; }
        if (d.busy()) return 'busy'; // another sheet opened while the offer was fetched; the entry stays
        const ac = new AbortController();
        e.ac = ac;
        const opened = d.now();
        const yes = await d.confirm(dialog, ac.signal).catch(() => false);
        e.ac = null;
        if (e.state !== 'pending' || ac.signal.aborted) return e.state;
        if (!yes || d.now() - opened < CLICK_MS) { settle(e, 'cancelled', 'cancelled'); return e.state; }
        e.state = 'confirming';
        e.epoch = epoch;
        push();
        await new Promise<void>((resolve) => {
          ask(e, (id) => ({ v: IPC_VERSION, type: 'mcpControlConfirm', id, req, gen: e.gen, target: e.turn }), (res) => {
            if (res?.status === 'go') dispatch(e); // synchronous, in the reply handler
            else settle(e, 'expired', 'expired');
            resolve();
          });
        });
        return e.state;
      } finally { open = false; }
    },
    /** A channel registry changed: pre-dispatch entries whose binding no longer holds expire; dispatch records reconcile. */
    changed(): void {
      for (const e of [...entries.values()]) {
        if (e.state !== 'pending' && e.state !== 'confirming') continue;
        const ch = d.channels[e.channel];
        if (!ch.controlled(e.handle, e.gen) || ch.evidence(e.handle, e.turn) !== 'current') settle(e, 'expired', 'expired');
      }
      for (const [key, r] of [...records]) {
        const ev = d.channels[r.channel].evidence(r.handle, r.turn);
        const e = entries.get(r.req);
        if (ev === 'stopped' || ev === 'ended') { records.delete(key); if (e) e.state = ev; prune(); } else if (e) e.state = ev === 'lost' ? 'unavailable' : 'requested';
      }
      push();
    },
    /** The service exited: its requests are gone (nothing reported to it); dispatch records stay. */
    serviceExit(): void {
      epoch++;
      for (const e of [...entries.values()]) settle(e, 'expired');
      for (const w of [...waits.values()]) w(null);
    },
    /** Quit closes admission: pre-dispatch entries expire. */
    admission(isOpen: boolean): void {
      admission = isOpen;
      if (!isOpen) for (const e of [...entries.values()]) settle(e, 'expired', 'expired');
    },
    /** Removes a settled, reconciled entry from the list; false for anything still pending or unresolved. */
    dismiss(req: string): boolean {
      const e = entries.get(req);
      if (!e || !SETTLED.has(e.state)) return false;
      entries.delete(req);
      push();
      return true;
    },
  };
}
export type McpControl = ReturnType<typeof createMcpControl>;
