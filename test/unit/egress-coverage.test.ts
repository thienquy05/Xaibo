// XAIBO-PROD-111 (P1-T13, EC-35): every shipped egress path in the registry has its canary test, titled
// `canary: <id>`, in the test file the registry names. Export joins the registry when it ships (V1C-T10: MCP joined).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EGRESS } from '../../src/shared/egress.ts';

const root = join(import.meta.dirname, '..', '..');

test('the registry lists the shipped egress paths (V1M-T02 adds mission-artifacts; GM-2 mission-report; V1B-T12a local-metrics; V1B-T10 otlp; V1C-T10 mcp)', () => {
  assert.deepEqual(EGRESS.map((e) => e.id).sort(), ['diagnostics', 'error-records', 'local-metrics', 'logs', 'mcp', 'mission-artifacts', 'mission-report', 'otlp', 'test-artifacts', 'usage-account']);
});

test('each registered path has a canary test', () => {
  for (const e of EGRESS) {
    const src = readFileSync(join(root, e.test), 'utf8');
    assert.ok(src.includes(`test('canary: ${e.id}'`), `${e.test} has no "canary: ${e.id}" test`);
  }
});
