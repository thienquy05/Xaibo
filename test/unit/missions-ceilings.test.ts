// XAIBO-PROD-666 (V1M-T17b3; design .handoff/v1m-t17b3-design.md v2): the declared mission ceilings. Every ceiling in the table has
// an exceed test tagged "ceiling <key>" somewhere under test/, the modules take their limits from the table, and the launcher's pid
// bound matches it. The pure exceed tests live here; the others sit next to their module's tests. Synthetic data only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, realpathSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CEILINGS } from '../../src/service/missions/ceilings.ts';
import { MAX_ARTIFACT_BYTES, MAX_INPUT_BYTES } from '../../src/service/missions/artifacts.ts';
import { MAX_TASKS_BYTES } from '../../src/service/missions/tasks.ts';
import { MAX_BRIEF } from '../../src/service/missions/scheduler.ts';
import { freeze, SNAP_LIMITS } from '../../src/service/missions/snapshot.ts';
import { MAX_DIFF } from '../../src/service/missions/review.ts';
import { MAX_REPORT, renderReport, type Facts } from '../../src/service/missions/report.ts';
import { createFindingDetector } from '../../src/service/missions/findings.ts';
import { validateVerdict } from '../../src/main/missions/review.ts';
import { tempDir } from '../helpers/tmp.ts';

const KiB = 1024;
const testFiles = (dir: string): string[] => (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.test.ts')).map((f) => path.join(dir, f));

test('every declared ceiling is a positive integer with a unit and a stated outcome, and has a test tagged with its key', () => {
  const titles = testFiles('test').flatMap((f) => readFileSync(f, 'utf8').split('\n').filter((l) => /^\s*test\(/.test(l)));
  for (const [key, c] of Object.entries(CEILINGS)) {
    assert.ok(Number.isSafeInteger(c.max) && c.max > 0, key);
    assert.ok(['bytes', 'chars', 'items'].includes(c.unit), key);
    assert.ok(typeof c.onExceed === 'string' && c.onExceed.length > 0, key);
    assert.ok(titles.some((t) => new RegExp('ceiling ' + key + '\\b').test(t)), 'no test tagged "ceiling ' + key + '"');
  }
  assert.ok(Object.isFrozen(CEILINGS));
});

test('the modules take their limits from the table; the launcher pid bound matches it', () => {
  assert.equal(MAX_ARTIFACT_BYTES, CEILINGS.artifactBytes.max);
  assert.equal(MAX_INPUT_BYTES, CEILINGS.inputBytes.max);
  assert.equal(MAX_TASKS_BYTES, CEILINGS.tasksBytes.max);
  assert.equal(MAX_BRIEF, CEILINGS.briefBytes.max);
  assert.equal(SNAP_LIMITS.maxEntries, CEILINGS.snapshotEntries.max);
  assert.equal(SNAP_LIMITS.maxBytes, CEILINGS.snapshotBytes.max);
  assert.equal(MAX_DIFF, CEILINGS.reviewDiffBytes.max);
  assert.equal(MAX_REPORT, CEILINGS.reportBytes.max);
  assert.equal(CEILINGS.structuredResultBytes.max, 8 * KiB, 'plan V1M-T17: <= 8 KiB structured result');
  assert.equal(CEILINGS.tasks.max, 256, 'plan V1M-T17: <= 256 tasks');
  const c = readFileSync('src/native/mission-exec.c', 'utf8');
  assert.equal(Number(/#define MAX_PIDS (\d+)/.exec(c)?.[1]), CEILINGS.launcherPids.max);
});

const END = { stopped: false, stopReason: null, terminal: 'ended-unverified', exit: { code: 0, signal: null } };
const HEAD = 'a'.repeat(40);
const SESSION = '00000000-0000-4000-8000-0000000000c1';
const files = Array.from({ length: 10 }, (_, i) => ('src/f' + i + '/').padEnd(256, 'x'));
const verdict = (summary: string) => validateVerdict({ end: END, expectedHead: HEAD, session: SESSION, changedPaths: files,
  result: { subtype: 'success', is_error: false, session_id: SESSION, structured_output: { head: HEAD, verdict: 'request_changes', findings: files.map((file) => ({ file, summary })) } } });

test('ceiling structuredResultBytes: the full ASCII schema maximum passes; an escaped or multibyte verdict over 8 KiB is no verdict', () => {
  const ascii = verdict('a'.repeat(300));
  assert.equal(ascii.ok, true, JSON.stringify(ascii).slice(0, 200));
  assert.deepEqual(verdict('"'.repeat(300)), { ok: false, code: 'too-large' }, 'each quote is escaped: about 8.9 KB');
  assert.deepEqual(verdict(String.fromCodePoint(0x6f22).repeat(300)), { ok: false, code: 'too-large' }, '3 bytes per character');
});

test('ceiling findingsPending: a tool call arriving with the pending set full is reported as R5 at once (never dropped untimed)', () => {
  const line = (n: number, from = 0) => JSON.stringify({ type: 'assistant', session_id: 's1', parent_tool_use_id: null,
    message: { content: Array.from({ length: n }, (_, i) => ({ type: 'tool_use', id: 'tu-' + (from + i), name: 'Read', input: { file_path: 'a' + (from + i) } })) } });
  const at = createFindingDetector({ session: 's1', now: () => 0 });
  assert.equal(at.line(line(CEILINGS.findingsPending.max)), null, 'exactly at the bound');
  assert.equal(at.line(line(1, 1000)), 'R5');
  assert.equal(at.line(line(1, 2000)), null, 'each rule once per attempt');
});

const facts = (o: Partial<Facts> = {}): Facts => ({ runState: 'running', pauseReason: null, recovered: false, expired: false, keptUntil: null, asOf: 1, tasks: [], escalations: [], defaults: [],
  spend: { usd: null, coverage: 'unavailable', tokenCoverage: 'unavailable', tokens: 0, unpriced: 0, limitUsd: null, limitTokens: null, overshoot: 'unavailable' }, integrations: [], latency: [],
  complete: false, mergeEligible: false, audit: [], auditEarlier: 0, leftoverBranches: [], branchesEarlier: 0, packages: [], ...o });

test('ceiling commentaryChars: owner commentary past 2048 characters ends with a cut marker inside the fence; exactly 2048 has none', () => {
  const cut = renderReport(facts(), { slug: 'm1', commentary: 'a'.repeat(3000), now: 1 });
  assert.ok(cut.includes('[commentary cut at 2048 characters]'), cut);
  assert.ok(!cut.includes('a'.repeat(2049)));
  assert.ok(!renderReport(facts(), { slug: 'm1', commentary: 'a'.repeat(2048), now: 1 }).includes('commentary cut'));
});

test('ceiling reportAudit: the report lists the newest 20 audit references and says how many earlier ones are in the app (D-M-33 item 5)', () => {
  const audit = Array.from({ length: CEILINGS.reportAudit.max }, (_, i) => i.toString(16).padStart(16, '0'));
  const out = renderReport(facts({ audit, auditEarlier: 5 }), { slug: 'm1', now: 1 });
  assert.ok(out.includes('- 5 earlier in the app'), out);
  assert.ok(!renderReport(facts({ audit: audit.slice(0, 3) }), { slug: 'm1', now: 1 }).includes('earlier in the app'));
});

test('ceiling reportBranches: the report lists the newest 20 superseded integration branches, says how many more, and sanitizes each name (V1M-T17f4b code review 2, 5)', () => {
  const refs = Array.from({ length: CEILINGS.reportBranches.max }, (_, i) => 'mission/m1/_integration-0000000' + (i % 10));
  const out = renderReport(facts({ leftoverBranches: refs, branchesEarlier: 3 }), { slug: 'm1', now: 1 });
  assert.ok(out.includes('- 3 earlier integration branches not listed here'), out);
  const rlo = String.fromCharCode(0x202e);
  const odd = renderReport(facts({ leftoverBranches: ['mission/m1/a' + String.fromCharCode(96) + 'b', 'mission/' + rlo + 'x', ['sk', 'ant', 'api03', 'SYNTHETICSYNTHETIC0000'].join('-')] }), { slug: 'm1', now: 1 });
  assert.ok(!odd.includes(rlo), 'bidi controls removed');
  assert.ok(odd.includes('[withheld]'), 'a secret-shaped name is withheld');
  assert.ok(odd.includes(String.fromCharCode(96).repeat(2) + ' mission/m1/a' + String.fromCharCode(96) + 'b ' + String.fromCharCode(96).repeat(2)), 'a backtick stays inside its code span');
});

test('ceiling reportBytes: a report over 64 KiB keeps its head and says the rest is in the app', () => {
  const tasks = Array.from({ length: 4000 }, (_, i) => ({ id: 'T' + i, state: 'ready', blocked: null, checked: false, reviewed: false }));
  const out = renderReport(facts({ tasks }), { slug: 'm1', now: 1 });
  assert.ok(Buffer.byteLength(out) <= CEILINGS.reportBytes.max);
  assert.ok(out.includes('- more in the app'));
});

test('ceiling snapshotFileBytes: one file over 64 MiB refuses the freeze as too-large (checked from the size, never read)', () => {
  const wt = realpathSync(tempDir('ceil-'));
  writeFileSync(path.join(wt, 'big.bin'), '');
  truncateSync(path.join(wt, 'big.bin'), CEILINGS.snapshotFileBytes.max + 1); // sparse
  assert.deepEqual(freeze({ worktree: wt, into: realpathSync(tempDir('ceil-')), allowedUids: [process.getuid!()], oidFormat: 'sha1' }), { ok: false, code: 'too-large' });
});
