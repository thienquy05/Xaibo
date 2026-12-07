// XAIBO-PROD-111 (P1-T13; EC-33, EC-35, M9): the diagnostics bundle, crash/error records and test artifacts carry no
// canary of any class; files are 0600; the log tail is bounded. Canaries are generated at run time (never committed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerMetrics, buildBundle, foldMetrics, readLogTail, writeBundle } from '../../src/main/diagnostics.ts';
import { errorCode, installCrashPolicy } from '../../src/shared/crash.ts';
import { createLogger } from '../../src/shared/log.ts';
import { sanitizeTree, saveArtifact } from '../e2e/artifacts.ts';
import { canaries } from '../helpers/canary.ts';

const forms = (c: Record<string, string>) => Object.values(c).flatMap((v) => [v, JSON.stringify(v).slice(1, -1)]);
const hits = (text: string, c: Record<string, string>) => forms(c).filter((f) => text.includes(f));
const temp = (p: string) => mkdtempSync(join(tmpdir(), p));

test('canary: diagnostics', () => {
  const c = canaries();
  const all = Object.values(c).join(' ');
  const json = buildBundle({
    app: { version: `0.0.0 ${c.email}`, electron: '45.2.3', node: c['secret-aws'] },
    os: { platform: 'darwin', release: c.home, arch: 'arm64' },
    health: { v: 1, type: 'health', state: 'running', attempt: 0, readOnly: null },
    counters: { requestsBlocked: 2, ipcDropped: 0 },
    logTail: [`{"event":"x","note":"${all}"}`, all],
  });
  assert.deepEqual(hits(json, c), []);
  const parsed = JSON.parse(json) as { app: { electron: string }; counters: Record<string, number>; logTail: string[] };
  assert.equal(parsed.app.electron, '45.2.3');
  assert.deepEqual(parsed.counters, { requestsBlocked: 2, ipcDropped: 0 });
  assert.equal(parsed.logTail.length, 2);
  const file = join(temp('xdiag-'), 'bundle.json');
  writeBundle(file, json);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, 'utf8'), json);
});

test('readLogTail: last lines of the app and service logs, bounded in lines and bytes', () => {
  const dir = join(temp('xtail-'), 'logs');
  mkdirSync(join(dir, 'service'), { recursive: true });
  writeFileSync(join(dir, 'xaibo.log'), Array.from({ length: 500 }, (_, i) => `{"event":"main_${i}"}`).join('\n') + '\n');
  writeFileSync(join(dir, 'service', 'xaibo.log'), '{"event":"svc_1"}\n');
  const tail = readLogTail(dir, { lines: 50, bytes: 64 * 1024 });
  assert.equal(tail.length, 51);
  assert.equal(tail[0], '{"event":"main_450"}');
  assert.equal(tail.at(-1), '{"event":"svc_1"}');
  assert.ok(readLogTail(dir, { lines: 1000, bytes: 1024 }).join('\n').length <= 2048);
  assert.deepEqual(readLogTail(join(dir, 'missing'), { lines: 10, bytes: 1024 }), []);
});

test('canary: error-records', () => {
  const c = canaries();
  const dir = join(temp('xcrash-'), 'logs');
  const proc = new EventEmitter();
  let exits = 0;
  installCrashPolicy(proc, createLogger({ dir, secret: Buffer.alloc(32, 1) }), { exitOnUncaught: () => { exits++; } });
  for (const v of Object.values(c)) {
    proc.emit('uncaughtException', Object.assign(new Error(`failed on ${v}`), { code: v }));
    proc.emit('unhandledRejection', v);
  }
  proc.emit('uncaughtException', Object.assign(new Error('x'), { code: 'ENOENT' }));
  const text = readFileSync(join(dir, 'xaibo.log'), 'utf8');
  assert.deepEqual(hits(text, c), []);
  const lines = text.trim().split('\n').map((l) => JSON.parse(l) as { event: string; error?: string });
  assert.equal(lines.filter((l) => l.event === 'uncaught_exception').length, Object.keys(c).length + 1);
  assert.equal(lines.filter((l) => l.event === 'unhandled_rejection').length, Object.keys(c).length);
  assert.equal(lines.at(-1)!.error, 'ENOENT');
  assert.equal(exits, Object.keys(c).length + 1, 'uncaught exceptions exit; rejections do not');
  assert.equal(errorCode(new TypeError('x')), 'TypeError');
  assert.equal(errorCode('text'), 'unknown');
});

test('canary: test-artifacts', () => {
  const c = canaries();
  const dir = temp('xart-');
  const file = saveArtifact(dir, 'page.txt', Object.values(c).join('\n'));
  assert.deepEqual(hits(readFileSync(file, 'utf8'), c), []);
  mkdirSync(join(dir, 'nested'));
  writeFileSync(join(dir, 'nested', 'error-context.md'), `snapshot: ${Object.values(c).join(' ')}`);
  writeFileSync(join(dir, 'nested', 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  sanitizeTree(dir);
  for (const f of readdirSync(dir, { recursive: true }).map(String)) {
    if (f.endsWith('.md') || f.endsWith('.txt')) assert.deepEqual(hits(readFileSync(join(dir, f), 'utf8'), c), [], f);
  }
  assert.deepEqual([...readFileSync(join(dir, 'nested', 'image.png'))], [0x89, 0x50, 0x4e, 0x47], 'binary files untouched');
});

test('P4-T10c2: the bundle carries the latest service metrics as numbers, or null before the first report', () => {
  const base = { app: {}, os: {}, health: { v: 1, type: 'health', state: 'running', attempt: 0, readOnly: null } as const, counters: {}, logTail: [] };
  const serviceMetrics = { writerQueueAgeMs: 3, parseLagMs: 90, walBytes: 8192, watchHandles: 4, statusSessions: 6, deltaResyncs: 1, diskFull: 0, metricsPaused: 1 };
  assert.deepEqual((JSON.parse(buildBundle({ ...base, serviceMetrics })) as { serviceMetrics: unknown }).serviceMetrics, serviceMetrics);
  assert.equal((JSON.parse(buildBundle({ ...base, serviceMetrics: null })) as { serviceMetrics: unknown }).serviceMetrics, null);
});

// Review M1: reports arrive every 5 s with the peaks of that interval; main keeps the largest peak since the service
// started, so a spike is still in a bundle saved later. Other values are the latest.
test('P4-T10c2 review M1: foldMetrics keeps the max of the *Ms peaks and the latest of everything else', () => {
  const a = { writerQueueAgeMs: 900, parseLagMs: 70_000, walBytes: 8192, watchHandles: 4, statusSessions: 6, deltaResyncs: 1, diskFull: 1, metricsPaused: 1 };
  const b = { writerQueueAgeMs: 0, parseLagMs: 120, walBytes: 4096, watchHandles: 2, statusSessions: 3, deltaResyncs: 2, diskFull: 0, metricsPaused: 0 };
  assert.deepEqual(foldMetrics(null, a), a);
  assert.deepEqual(foldMetrics(a, b), { ...b, writerQueueAgeMs: 900, parseLagMs: 70_000 });
});

// XAIBO-PROD-721 (V1B-T12b): main's answer to the Diagnostics query channel (no Electron): an invalid request reads nothing;
// a page reads METRICS_PAGE samples before the given t1; a read error is failed; export maps the save outcome; the paused
// reason comes from the latest service metrics.
test('V1B-T12b: answerMetrics: invalid, page (before, limit 50, more), read failure, paused, export outcomes', async () => {
  const s = { v: 1 as const, t0: 1_000, t1: 301_000, m: { hookN: 0 } };
  const reads: [number | undefined, number][] = [];
  const logs: string[] = [];
  let saves = 0;
  const deps = (o: { n?: number; throws?: boolean; save?: () => Promise<'saved' | 'canceled'>; paused?: 0 | 1 | 2 | null } = {}) => ({
    read: (before: number | undefined, limit: number) => { reads.push([before, limit]); if (o.throws) throw new Error('EACCES'); return { samples: Array(o.n ?? 1).fill(s), skipped: 2, bytes: 4_096, oldest: 1_000 }; },
    save: o.save ?? (() => { saves++; return Promise.resolve('saved' as const); }),
    paused: () => (o.paused === undefined ? 0 : o.paused),
    now: () => 500_000,
    lastInput: () => 499_000, // GB-2: a physical press 1 s ago (recent)
    log: (code: string) => { logs.push(code); },
  });
  assert.deepEqual(await answerMetrics({ op: 'page', limit: 999 }, deps()), { status: 'invalid' });
  assert.deepEqual(await answerMetrics('export', deps()), { status: 'invalid' });
  assert.deepEqual(reads, []);
  assert.equal(saves, 0);
  assert.deepEqual(await answerMetrics({ op: 'page' }, deps()), { status: 'ok', now: 500_000, samples: [s], more: false, skipped: 2, bytes: 4_096, oldest: 1_000, paused: 0 });
  assert.deepEqual(reads.pop(), [undefined, 50]);
  const full = await answerMetrics({ op: 'page', before: 123 }, deps({ n: 50, paused: 2 }));
  assert.deepEqual(reads.pop(), [123, 50]);
  assert.equal(full.status === 'ok' && full.more, true);
  assert.equal(full.status === 'ok' && full.paused, 2);
  assert.deepEqual(await answerMetrics({ op: 'page' }, deps({ throws: true })), { status: 'failed' });
  assert.deepEqual(await answerMetrics({ op: 'export' }, deps()), { status: 'saved' });
  assert.equal(saves, 1);
  assert.deepEqual(await answerMetrics({ op: 'export' }, deps({ save: () => Promise.resolve('canceled') })), { status: 'canceled' });
  assert.deepEqual(await answerMetrics({ op: 'export' }, deps({ save: () => Promise.reject(new Error('EACCES')) })), { status: 'failed' });
  // security review L4: failures are logged as fixed codes only, never the error text
  assert.deepEqual(logs, ['metrics_read_failed', 'diagnostics_failed']);
});

// Gate B r2 (GB-2, XAIBO-PROD-742): an export without a physical mouse or key press in our window within the last 2 s (lastInput) is
// canceled, never a failure: the save dialog does not open and diagnostics_failed is not logged.
test('answerMetrics: export without recent physical input replies canceled; nothing saved, no diagnostics_failed', async () => {
  const logs: string[] = [];
  let saves = 0;
  const d = (lastInput: number) => ({
    read: () => ({ samples: [], skipped: 0, bytes: 0, oldest: null }), save: () => { saves++; return Promise.resolve('saved' as const); },
    paused: () => 0 as const, now: () => 500_000, lastInput: () => lastInput, log: (code: string) => { logs.push(code); },
  });
  assert.deepEqual(await answerMetrics({ op: 'export' }, d(0)), { status: 'canceled' }, 'no input yet');
  assert.deepEqual(await answerMetrics({ op: 'export' }, d(498_000)), { status: 'canceled' }, 'exactly 2 s ago is not recent');
  assert.equal(saves, 0, 'the save dialog never opened');
  assert.deepEqual(logs, [], 'not a failure');
  assert.deepEqual(await answerMetrics({ op: 'export' }, d(498_001)), { status: 'saved' });
  assert.equal(saves, 1);
});

