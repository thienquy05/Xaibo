// Gate M round 2 (Codex chunk m): a failed process enumeration is never read as zero processes. Synthetic results only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { psLines } from './ps.ts';

const res = (o: Partial<{ error: Error; signal: NodeJS.Signals | null; status: number | null; stdout: string; stderr: string }>) => ({ signal: null, status: 0, stdout: '', stderr: '', ...o });

test('ps listing: lines on success; no process of the user (exit 1, no output) is zero; any failure throws', () => {
  assert.deepEqual(psLines(res({ stdout: '1 1 /bin/sleep\n' })).filter(Boolean), ['1 1 /bin/sleep']);
  assert.deepEqual(psLines(res({ status: 1 })).filter(Boolean), [], 'ps -U with no matching process');
  assert.throws(() => psLines(res({ error: new Error('spawn EPERM'), status: null })), /enumeration failed/);
  assert.throws(() => psLines(res({ signal: 'SIGKILL', status: null })), /enumeration failed/);
  assert.throws(() => psLines(res({ status: 1, stderr: 'ps: unknown user' })), /enumeration failed/);
  assert.throws(() => psLines(res({ status: 2 })), /enumeration failed/);
});
