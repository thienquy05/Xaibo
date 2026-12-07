// V1B-T11 step 0 probe (plan v1-B "Metrics": M1, M2, M14, M16 with OTLP ingestion and category jobs enabled, EC-100 conditions): a
// generic OTLP producer registered before launch posts log batches to the loopback receiver through the live load (the receiver
// listens only while a registration exists, so the registration comes first); the caller switches the open session workspace between
// Conversation and Context so the category composition job runs in the service. Test-only; synthetic records, loopback only.
import { addRegistration } from '../../src/service/receivers/registrations.ts';
import { OTLP_PORTS } from '../../src/service/receivers/otlp.ts';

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

/** One batch every OTLP_EVERY_MS until endAt; every status counted (a restart mid-load answers with errors, reported, not a check). */
export async function otlpLoop(port: number, token: string, endAt: number, stopped: () => boolean) {
  const out = { batches: 0, records: 0, ok: 0, statuses: {} as Record<string, number>, ms: [] as number[] };
  for (let seq = 0; !stopped() && Date.now() < endAt; seq++) {
    const t = Date.now();
    let key = 'error';
    try { const r = await post(port, token, batch(seq)); key = String(r.status); out.ms.push(r.ms); if (r.status === 200) { out.ok++; out.records += OTLP_RECORDS; } } catch { /* down: counted */ }
    out.batches++;
    out.statuses[key] = (out.statuses[key] ?? 0) + 1;
    const wait = OTLP_EVERY_MS - (Date.now() - t);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  return out;
}
