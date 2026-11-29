// XAIBO-PROD-647 (V1M-T15b; design .handoff/v1m-t15b-design.md v2 B): the service end of the mission port on the parent channel.
// Called only from the parent-channel command handler (src/service/index.ts), never from the hub or a renderer port (review L9): only
// main holds process.parentPort. One reply per id; an unknown op, a thrown error or a value that cannot cross the channel is a refusal.
import { MISSION_OPS, MISSION_VALUE_MAX, missionJson, type MissionOp, type ServiceEvent } from '../../shared/ipc.ts';
import type { MissionPort } from './port.ts';

type Reply = Extract<ServiceEvent, { type: 'mission' }>;
export async function answerMission(port: MissionPort, c: { v?: 1; type?: 'mission'; id: number; op: MissionOp; args: unknown[] }): Promise<Reply> {
  const no = (code: string): Reply => ({ v: 1, type: 'mission', id: c.id, ok: false, code });
  if (!(MISSION_OPS as readonly string[]).includes(c.op) || !Object.hasOwn(port, c.op)) return no('failed');
  try {
    const fn = port[c.op] as (...a: unknown[]) => Promise<unknown>;
    const value: unknown = JSON.parse(JSON.stringify((await fn(...c.args)) ?? null)); // code review 6: undefined keys drop, as on the wire
    return missionJson(value, MISSION_VALUE_MAX) ? { v: 1, type: 'mission', id: c.id, ok: true, value } : no('too-large');
  } catch { return no('failed'); }
}
