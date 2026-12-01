// XAIBO-PROD-632 (V1M-T01; plan v1-M, design .handoff/v1m-t01-design.md): the mission transition table. The service owns every
// change; 'owner' appears only on widening edges, which the store binds to a single-use owner approval and the run's current
// grant digest (security review H1). Run state, task state, attempt (native) lifecycle, evidence validity and publication
// are separate (journal.ts).
export const RUN_STATES = ['draft', 'approved', 'running', 'paused', 'stopping', 'stopped', 'completed', 'failed'] as const;
export const TASK_STATES = ['pending', 'ready', 'claimed', 'running', 'awaiting-evidence', 'verified', 'parked', 'failed'] as const;
export const ATTEMPT_STATES = ['intent', 'launched', 'ended', 'abandoned'] as const;
export const ACTORS = ['owner', 'service', 'supervisor'] as const;
export type RunState = typeof RUN_STATES[number];
export type TaskState = typeof TASK_STATES[number];
export type AttemptState = typeof ATTEMPT_STATES[number];
export type Actor = typeof ACTORS[number];
export type Kind = 'run' | 'task' | 'attempt';

const S = ['service'] as const;
const SYS = ['service', 'supervisor'] as const;
const OWNER = ['owner'] as const;
const edges = (rows: [string, readonly Actor[]][]) => new Map(rows);

const TABLE: Record<Kind, Map<string, readonly Actor[]>> = {
  run: edges([
    ['draft>approved', OWNER], ['draft>stopped', SYS],
    ['approved>running', S], ['approved>paused', S], ['approved>stopped', SYS],
    ['running>paused', SYS], ['paused>running', OWNER],
    ['running>stopping', SYS], ['paused>stopping', SYS], ['stopping>stopped', SYS],
    ['running>completed', S], ['running>failed', S],
  ]),
  task: edges([
    ['pending>ready', S], ['ready>claimed', S], ['claimed>ready', S], ['claimed>running', S],
    ['running>awaiting-evidence', S], ['awaiting-evidence>verified', S], ['awaiting-evidence>running', S],
    ['awaiting-evidence>ready', S], // V1M-T08: a revision round returns the task to the scheduler (claims released in decideRound)
    ['verified>awaiting-evidence', S], ['parked>ready', OWNER],
    ['verified>parked', S], // V1M-T13 review H1: a conflict or escalation parks even verified work (journal parkTask restricts the reasons)
    ...(['pending', 'ready', 'claimed', 'running', 'awaiting-evidence'] as const).map((f): [string, readonly Actor[]] => [`${f}>parked`, S]),
    ...(['claimed', 'running', 'awaiting-evidence'] as const).map((f): [string, readonly Actor[]] => [`${f}>failed`, S]),
  ]),
  attempt: edges([['intent>launched', ['supervisor']], ['intent>abandoned', S], ['launched>ended', ['supervisor']]]),
};

/** Edges that move work forward (security review H2): refused unless the run is running and not stop-latched. Recording
 *  intent -> launched is not one: the spawn already happened, and its pid must be on record for Stop (code review M4); the
 *  gate before a spawn is recordIntent plus the latch. */
export const DISPATCH = new Set(['run:approved>running', 'task:ready>claimed', 'task:claimed>running', 'task:awaiting-evidence>running']);

export function permitted(kind: Kind, from: string, to: string, actor: Actor): boolean {
  return TABLE[kind].get(`${from}>${to}`)?.includes(actor) ?? false;
}
