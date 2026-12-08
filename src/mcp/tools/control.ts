// V1C-T08a (XAIBO-PROD-759, run 398; PRD FR-40, FR-42 narrowed by D-C-01 D1; plan V1C-T08 record F r4 section 1): the control tool.
// Listed and callable only while the current grant record enables it (tools.ts). Arguments are exactly {version: 1, action:
// "interrupt", ref} (D13: other versions and actions are refused; nothing is sent). The ref is looked up with the full grant
// predicate in one statement, so a ref outside the grant answers like a missing one; the row gives the selector the service checks
// again on its own connection. The service and the owner decide; this module only asks and maps the answer to a fixed text.
import type { DatabaseSync } from 'node:sqlite';
import { liveKey, type LiveKey } from '../../shared/hook-protocol.ts';
import { fail, int, only, type Json, type ToolResult } from '../envelope.ts';
import { GRANT_FROM, grantWhere, narrow, type Grant } from '../grants.ts';
import type { ControlAnswer } from '../live.ts';

export const CONTROL_TEXT = {
  requested: 'Interrupt requested. The owner confirmed it and Xaibo sent it to the agent; this does not prove the turn stopped.',
  cancelled: 'The owner declined. Nothing was interrupted.',
  expired: 'Request expired. Nothing was interrupted.',
  'not-controlled': 'This session is not controlled by Xaibo. Nothing was interrupted.',
  'no-turn': 'No turn is running in this session. Nothing was interrupted.',
  busy: 'Xaibo cannot take this interrupt request now. Nothing was interrupted.',
  failed: 'Xaibo could not send the interrupt. Nothing was interrupted.',
  denied: 'Xaibo access not granted',
  unavailable: 'Interrupt outcome unavailable.',
  down: 'Xaibo app not running — nothing interrupted',
  fail: 'Control unavailable — nothing interrupted',
} as const;

export const CONTROL_DEF = {
  name: 'control', title: 'Control',
  description: 'Ask the owner to interrupt the current turn of a session Xaibo controls. Xaibo shows each request to the owner; nothing happens unless the owner confirms. Waits for the answer.',
  inputSchema: { type: 'object', properties: { version: { const: 1 }, action: { enum: ['interrupt'] }, ref: { type: 'string' } }, required: ['version', 'action', 'ref'], additionalProperties: false },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

const REF = /^s[1-9][0-9]{0,15}$/;
/** The session a control call names, as the service's selector; or the fixed error result (nothing is sent). */
export function controlTarget(db: DatabaseSync, g: Grant, a: Json): LiveKey | ToolResult {
  if (!only(a, ['version', 'action', 'ref']) || a.version !== 1 || a.action !== 'interrupt' || typeof a.ref !== 'string' || !REF.test(a.ref) || !int(Number(a.ref.slice(1)))) {
    return fail('Invalid arguments');
  }
  const scope = narrow(g, {});
  if (scope === 'denied' || scope === 'outside') return fail(CONTROL_TEXT.denied);
  const id = Number(a.ref.slice(1));
  const w = grantWhere(db, scope);
  const r = db.prepare(`SELECT s.agent, s.profile_id, s.native_session_id FROM ${GRANT_FROM} WHERE s.id = ? AND ${w.where.join(' AND ')}`).get(id, ...w.args) as
    { agent: string; profile_id: string; native_session_id: string } | undefined;
  if (!r) return fail('Session not found');
  return { id, k: liveKey(r.agent, r.profile_id, r.native_session_id) };
}

/** The service's answer as the tool's result: requested is the only non-error. */
export function controlResult(a: ControlAnswer): ToolResult {
  const text = a.kind === 'done' ? CONTROL_TEXT[a.outcome] : CONTROL_TEXT[a.kind];
  return a.kind === 'done' && a.outcome === 'requested' ? { content: [{ type: 'text', text }] } : { content: [{ type: 'text', text }], isError: true };
}
