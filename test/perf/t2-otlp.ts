// V1B-T11 step 0 probe (plan v1-B "Metrics": M1, M2, M14, M16 with OTLP ingestion and category jobs enabled, EC-100 conditions): a
// generic OTLP producer registered before launch posts log batches to the loopback receiver through the live load (the receiver
// listens only while a registration exists, so the registration comes first); the caller switches the open session workspace between
// Conversation and Context so the category composition job runs in the service. Test-only; synthetic records, loopback only.
import { addRegistration } from '../../src/service/receivers/registrations.ts';
import { OTLP_PORTS } from '../../src/service/receivers/otlp.ts';
import { now } from './emitter.ts';

export const OTLP_EVERY_MS = 200, OTLP_RECORDS = 20, CATEGORY_EVERY_MS = 20_000;
export const registerOtlp = (dataDir: string) => addRegistration(dataDir, { agent: 'perf-otlp', profileKey: 'perf-otlp-1', channel: 'otlp' }).token;

const attr = (key: string, value: object) => ({ key, value });
const batch = (seq: number) => JSON.stringify({ resourceLogs: [{ resource: { attributes: [attr('service.name', { stringValue: 'perf-otlp' })] }, scopeLogs: [{
  logRecords: Array.from({ length: OTLP_RECORDS }, (_, i) => ({ timeUnixNano: String(BigInt(Date.now()) * 1_000_000n), body: { stringValue: 'perf.event' },
    attributes: [attr('event.name', { stringValue: 'perf_event' }), attr('event.sequence', { intValue: seq * OTLP_RECORDS + i })] })) }] }] });

async function post(port: number, token: string, json: string): Promise<{ status: number; ms: number }> {
  const t0 = performance.now();
  const r = await fetch('http://127.0.0.1:' + port + '/v1/logs', { method: 'POST', headers: { 'content-type': 'application/json', 'x-xaibo-token': token }, body: json, signal: AbortSignal.timeout(5000) });
  await r.arrayBuffer();
  return { status: r.status, ms: performance.now() - t0 };
}

/** The receiver's port: the first of the eight candidates that answers our token with 200. */
export async function findPort(token: string, timeoutMs = 30_000): Promise<number | null> {
  for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
    for (const p of OTLP_PORTS) { try { if ((await post(p, token, '{"resourceLogs":[]}')).status === 200) return p; } catch { /* not this one */ } }
  }
  return null;
}

/** One batch every OTLP_EVERY_MS until endAt; every status counted. okAt / failedAt: when each accepted / non-200 post ended, on
 *  the restart window's clock (emitter now()), so otlpChecks can place them against the planned restart. After a failed post the
 *  port is looked up again (the receiver may come back on another candidate after the restart). */
export async function otlpLoop(port: number, token: string, endAt: number, stopped: () => boolean) {
  const out = { batches: 0, records: 0, ok: 0, statuses: {} as Record<string, number>, ms: [] as number[], okAt: [] as bigint[], failedAt: [] as bigint[] };
  for (let seq = 0; !stopped() && Date.now() < endAt; seq++) {
    const t = Date.now();
    let key = 'error';
    try { const r = await post(port, token, batch(seq)); key = String(r.status); out.ms.push(r.ms); if (r.status === 200) { out.ok++; out.records += OTLP_RECORDS; } } catch { /* down: counted */ }
    if (key === '200') out.okAt.push(now());
    else { out.failedAt.push(now()); port = (await findPort(token, 3_000)) ?? port; } // gate B review R4: re-find the port
    out.batches++;
    out.statuses[key] = (out.statuses[key] ?? 0) + 1;
    const wait = OTLP_EVERY_MS - (Date.now() - t);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  return out;
}

/** Gate B r1 e3: the --otlp run fails when its extra workload did not run. Stored: some batch accepted; every record accepted
 *  outside the restart window stored, and never more than were accepted (review R4: those accepted inside the window may be lost
 *  with the restart). Accepted: every failed post ended inside the planned restart window. Category jobs (gate B r3 e3): a successful
 *  composition (categoryOkAt, on the emitter now() clock) outside the restart window in each third of the load window, so one early
 *  success followed by failures never qualifies. */
export function otlpChecks(s: { ok: number; records: number; okAt: bigint[]; failedAt: bigint[] } | null, storedRecords: number, restart: { from: bigint; to: bigint } | null,
  categoryOkAt: bigint[], load: { from: bigint; to: bigint }) {
  const inside = (t: bigint) => restart !== null && t >= restart.from && t <= restart.to;
  const mayLose = s ? s.okAt.filter(inside).length * OTLP_RECORDS : 0;
  const third = (load.to - load.from) / 3n;
  return {
    otlpStored: s !== null && s.ok > 0 && storedRecords >= s.records - mayLose && storedRecords <= s.records,
    otlpAccepted: s !== null && s.failedAt.every(inside),
    categoryJobs: third > 0n && [0n, 1n, 2n].every((i) => {
      const from = load.from + i * third, to = i === 2n ? load.to : from + third;
      return categoryOkAt.some((t) => t >= from && t <= to && !inside(t));
    }),
  };
}
