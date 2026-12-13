// XAIBO-PROD-796 (V1D Linux follow-ups): L05a-F1 Compare waits for the query in flight; L05c-F4 Linux copy (terminal words,
// grant dialog, a launch refusal shown once).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneInFlight } from '../../src/renderer/compare/compare-view.ts';
import { terminalWords } from '../../src/shared/terminal-words.ts';
import { launchDialog } from '../../src/main/launch/flow.ts';
import { linuxUA, previewText, REFUSAL_TEXT } from '../../src/renderer/workspace/launch.ts';

const tick = () => new Promise((r) => setImmediate(r));

test('L05a-F1: oneInFlight starts a job only after the one in flight settles, also after a rejection; a skipped job sends nothing', async () => {
  const q = oneInFlight(), log: string[] = [];
  let release!: () => void;
  void q(() => new Promise<void>((r) => { log.push('a'); release = r; }));
  const b = q(() => { log.push('b'); return Promise.reject(new Error('busy')); });
  const c = q(() => undefined); // superseded while waiting: the job returns nothing
  const d = q(async () => { log.push('d'); });
  await tick();
  assert.deepEqual(log, ['a'], 'b waits for a');
  release();
  await b; await c; await d;
  assert.deepEqual(log, ['a', 'b', 'd']);
});

test('L05c-F4: terminal words: macOS keeps Terminal, Linux never names it', () => {
  assert.deepEqual(terminalWords(false), { in: 'in Terminal', name: 'Terminal', Name: 'Terminal' });
  assert.deepEqual(terminalWords(true), { in: 'in a terminal window', name: 'the terminal', Name: 'The terminal' });
});

test('L05c-F4 review 4: Linux is read from the user agent', () => {
  assert.equal(linuxUA('Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Xaibo/0.0.0 Chrome/140.0.0.0 Electron/39.0.0 Safari/537.36'), true);
  assert.equal(linuxUA('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Electron/39.0.0 Safari/537.36'), false);
});

test('L05c-F4: the grant dialog says Terminal on macOS and a terminal window on Linux', () => {
  const fp = { exeReal: '/srv/xb-bin/claude', exeSha256: 'a'.repeat(64), entry: null } as never, check = { ok: true } as never;
  const mac = launchDialog('Claude Code', 'claude-code', fp, [], check, '/srv/xb-p', [], false, false);
  assert.match(mac.message, /start this agent in Terminal\?/);
  assert.match(mac.detail!, /Terminal keeps control/);
  const lin = launchDialog('Claude Code', 'claude-code', fp, [], check, '/srv/xb-p', [], false, true);
  assert.match(lin.message, /start this agent in a terminal window\?/);
  assert.match(lin.detail!, /in a terminal window\. Xaibo observes the session; the terminal keeps control\./);
  assert.ok(!/Terminal/.test(lin.message + lin.detail));
});

test('L05c-F4: a refused preview leaves the command region empty (the reason shows once, in the status line)', () => {
  assert.equal(previewText(null), 'No command yet.');
  assert.equal(previewText({ status: 'refused', code: 'no-terminal' } as never), 'No command yet.');
  assert.equal(previewText({ status: 'ok', command: 'claude --x' } as never), 'claude --x');
  assert.equal(previewText({ status: 'refused', code: 'cwd' } as never), REFUSAL_TEXT.cwd, 'review 1: the status line holds a folder refusal back');
});
