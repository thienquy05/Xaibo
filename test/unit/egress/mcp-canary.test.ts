// V1C-T10 (XAIBO-PROD-758, run 397; PRD M9, EC-35; plan V1C-T10): the MCP output path in the egress canary set. Per-class canaries
// (secrets, a home path, an email) are planted in every unconstrained stored text field a read tool returns: session titles (own and
// AI), cwd, repository key and project name (the project label), model, native id, message text, kind and role (also reached through
// search), turn outcome and model, tool name and server, usage model, money gaps, reasons and price revision label and date, usage
// scope agent and stream id. (Agent and profile ids are constrained by the grant and profile ids, so they cannot carry them.) Each
// successful call must return its planted rows, masked; each error must be a fixed string; protocol errors, internal errors (a
// throwing grant read, a rejecting live source) and the fatal stderr lines are checked too. No raw, JSON-escaped or URI-encoded form
// of any canary may appear anywhere. Canaries are generated in memory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { after, test } from 'node:test';
import { readDb } from '../../../src/mcp/db.ts';
import { serve } from '../../../src/mcp/server.ts';
import { mcpTools, type Tools } from '../../../src/mcp/tools.ts';
import { EGRESS } from '../../../src/shared/egress.ts';
import { canaries } from '../../helpers/canary.ts';
import { closeAll, grantOf, mcpStore, R1 } from '../mcp/helpers.ts';

after(closeAll);

const forms = (c: Record<string, string>) => Object.values(c).flatMap((v) => [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v)]);
const leaks = (text: string, c: Record<string, string>) => forms(c).filter((f) => text.includes(f));
const FIXED = ['Invalid arguments', 'Outside this grant', 'Session not found', 'Xaibo access not granted', 'Not implemented', 'Xaibo app not running'];
const MASK = '[REDACTED:secret-';

/** Frames a server answers for these lines (a malformed last line closes the channel). */
async function frames(tools: Tools, lines: string[]): Promise<{ id: unknown; result?: { content?: { text: string }[]; isError?: boolean }; error?: { code: number; message: string } }[]> {
  const input = new PassThrough(), output = new PassThrough();
  let out = '';
  output.on('data', (d) => { out += String(d); });
  serve({ input, output, tools, exit: () => undefined });
  input.write(lines.map((l) => `${l}\n`).join(''));
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 10));
  return out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
const up = [JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'canary', version: '1' } } }),
  JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })];

test('canary: mcp', { timeout: 30_000 }, async () => {
  assert.ok(EGRESS.some((e) => e.id === 'mcp' && e.test === 'test/unit/egress/mcp-canary.test.ts'), 'registered egress path');
  const c = canaries(), all = Object.values(c).join(' ');
  const s = await mcpStore();
  const cwd = `/tmp/xaibo-fixture/canary ${all}`, repo = `/tmp/xaibo-fixture/repo ${all}`;
  const a = s.session({ title: all, model: all, native: `native ${all}`, cwd, repo: null });
  const b = s.session({ title: null, model: all, native: 'n-b' }); // repo R1, its AI title carries the canaries
  s.db.prepare('UPDATE sessions SET ai_title = ? WHERE id IN (?, ?)').run(all, a, b);
  const r = s.session({ native: 'n-repo', title: 'repo', repo });
  const p = s.project(`project ${c['secret-github']} ${c.email}`.slice(0, 200)); // project names are at most 200 characters
  const moved = s.session({ native: 'n-moved', title: 'moved' });
  s.overlay(moved, 'project_id', p.id);
  const e1 = s.event(a, `hello canary ${all}`), e2 = s.event(a, `result canary ${all}`, { role: all, kind: `kind ${all}` });
  s.db.prepare("INSERT INTO turns (session_id, schema_version, source, native_turn_id, started_at, ended_at, outcome, model_id) VALUES (?, 1, 'transcript', 't1', 1, 2, ?, ?)").run(a, all, all);
  s.db.prepare("INSERT INTO tool_calls (session_id, schema_version, sources, native_call_id, tool, server, args_event_id, result_event_id) VALUES (?, 1, 'transcript', 'c1', ?, ?, ?, ?)").run(a, all, all, e1, e2);
  s.db.prepare("INSERT INTO usage (session_id, schema_version, source, identity, scope, model_id, uncached_input, cache_read, cache_write, output, source_ts) VALUES (?, 1, 'transcript', 'u1', 'message', ?, 1, 0, 0, 1, 1)").run(a, all);
  const rev = Number(s.db.prepare("INSERT INTO price_revisions (schema_version, source, revision, prices_as_of, content_hash, body, accepted_at) VALUES (1, 'override', ?, ?, 'h-canary', '{}', 1)").run(all, all).lastInsertRowid);
  const cost = s.db.prepare(`INSERT INTO cost_estimates (session_id, schema_version, source, covered_scope, amount_usd, basis, coverage, price_revision_id, unavailable_reason, as_of)
    VALUES (?, 1, 'transcript', ?, ?, 'token_table', ?, ?, ?, 100)`);
  cost.run(a, 'usage:transcript:r1', 0.1, JSON.stringify({ coverage: 'partial', gaps: [all], model: 'm-a', child: false }), rev, null);
  cost.run(a, 'usage:transcript:r2', null, JSON.stringify({ coverage: 'full', gaps: [], model: 'm-a', child: false }), null, all);
  const scope = Number(s.db.prepare("INSERT INTO usage_scopes (scope_key, profile_id, agent, epoch, verified) VALUES ('scope-c', 'p1', ?, 'e', 1)").run(all).lastInsertRowid);
  const stream = all.slice(0, 128);
  s.db.prepare(`INSERT INTO usage_history (schema_version, usage_scope_id, limit_id, kind, minute, used_percent, window_minutes, resets_at, as_of, first_observed_at, observed_at, measured_at, source, source_locator)
    VALUES (1, ?, ?, 'sample', 1, 10, 300, 2, 1, 1, 1, 1, 'synthetic', 'synthetic')`).run(scope, stream);
  const grant = { ...grantOf({ profiles: [{ agent: 'claude', profile: 'p1' }], projects: [{ kind: 'cwd', path: cwd }, { kind: 'repo', key: R1 }, { kind: 'repo', key: repo }, { kind: 'project', uid: p.uid }] }, ['scope-c']), control: true };
  const db = readDb(s.file);
  try {
    const tools = mcpTools({ db, grant: () => grant });
    const json = (x: unknown) => { try { return JSON.parse((x as { content: { text: string }[] }).content[0]!.text) as Record<string, unknown>; } catch { return null; } };
    // successful calls: [tool, arguments, at least this many items (null: a single object), planted text expected (masked)]
    const ok: [string, Record<string, unknown>, number | null, boolean][] = [
      ['sessions', {}, 4, true], ['search', { query: 'canary' }, 2, true], ['search', { query: all.slice(0, 200) }, 0, false], ['search', { query: c['secret-github']! }, 0, false],
      ['usage', { kind: 'sessions' }, null, true], ['usage', { kind: 'scopes' }, 1, true], ['usage', { kind: 'history', scope: `u${scope}`, stream }, 1, true],
      ['session', { ref: `s${a}` }, null, true], ['session', { ref: `s${a}`, view: 'messages' }, 2, true], ['session', { ref: `s${a}`, view: 'turns' }, 1, true],
      ['session', { ref: `s${a}`, view: 'tools' }, 1, true], ['session', { ref: `s${a}`, view: 'usage' }, 1, true],
      ['session', { ref: `s${b}` }, null, true], ['session', { ref: `s${r}` }, null, true], ['session', { ref: `s${moved}` }, null, true],
    ];
    for (const [name, args, min, planted] of ok) {
      const res = tools.call(name, args);
      const text = JSON.stringify(res), j = json(res), what = `${name} ${JSON.stringify(args).slice(0, 50)}`;
      assert.equal((res as { isError?: boolean }).isError, undefined, `${what}: ${text.slice(0, 120)}`);
      if (min !== null) assert.ok(((j?.items as unknown[]) ?? []).length >= min, `${what}: items`);
      if (planted) assert.ok(text.includes(MASK), `${what}: the planted text came back masked`);
      assert.deepEqual(leaks(text, c), [], what);
    }
    const money = json(tools.call('session', { ref: `s${a}` }))!.cost as Record<string, unknown>;
    assert.ok((money.gaps as unknown[]).length === 1 && (money.reasons as unknown[]).length >= 1 && (money.revisions as unknown[]).length === 1, 'money gaps, reasons and revision returned');
    // errors with canaries in every kind of argument: fixed strings only
    const bad: [string, Record<string, unknown>][] = [
      ['session', { ref: all }], ['session', { ref: `s${a}`, view: all }], ['session', { ref: `s${a}`, view: 'messages', cursor: all.slice(0, 500) }],
      ['sessions', { agents: [all] }], ['sessions', { profiles: [{ agent: 'claude', profile: all }] }], ['sessions', { projects: [{ kind: 'cwd', path: all }] }],
      ['sessions', { [all]: 1 }], ['usage', { kind: all }], ['usage', { kind: 'history', scope: all, stream }], ['control', { why: all }],
    ];
    for (const [name, args] of bad) {
      const res = tools.call(name, args) as { isError?: boolean; content: { text: string }[] };
      assert.equal(res.isError, true, name);
      assert.ok(FIXED.includes(res.content[0]!.text), `${name}: ${res.content[0]!.text}`);
    }
    // protocol: a canary tool name, method and argument name; then a malformed line, which closes the channel
    const f = await frames(tools, [...up,
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: all.slice(0, 200), arguments: {} } }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: all.slice(0, 200) }),
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'sessions', arguments: { [c.email!]: c['secret-aws'] } } }),
      `{"jsonrpc":"2.0","id":5,"method":${JSON.stringify(c['secret-anthropic'])}`]);
    assert.deepEqual(f.map((x) => [x.id, x.error?.code ?? (x.result?.isError ? 'isError' : 'ok')]), [[1, 'ok'], [2, -32602], [3, -32601], [4, 'isError'], [null, -32700]]);
    assert.equal(f[3]!.result!.content![0]!.text, 'Invalid arguments');
    assert.deepEqual(leaks(JSON.stringify(f), c), []);
    // internal errors carrying canaries: a throwing grant read and a rejecting live source answer the fixed -32603
    const boom = () => { throw new Error(all); };
    const thrown = await frames(mcpTools({ db, grant: boom }), [...up, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sessions', arguments: {} } })]);
    const rejected = await frames(mcpTools({ db, grant: () => grant, live: { ask: () => Promise.reject(new Error(all)), running: () => Promise.reject(new Error(all)), control: () => Promise.reject(new Error(all)) } }),
      [...up, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'sessions', arguments: {} } })]);
    for (const x of [thrown, rejected]) {
      assert.deepEqual(x.at(-1)!.error, { code: -32603, message: 'Internal error' });
      assert.deepEqual(leaks(JSON.stringify(x), c), []);
    }
  } finally { db.close(); }
  // stderr: one fixed code line, never the argument or the data dir it refused
  const main = join(import.meta.dirname, '..', '..', '..', 'src', 'mcp', 'main.ts');
  for (const [args, env, line] of [[['--registration', all], { XAIBO_DATA_DIR: s.dir }, 'xaibo-mcp: argv\n'], [['--registration', '00000000-0000-4000-8000-000000000091'], { XAIBO_DATA_DIR: all }, 'xaibo-mcp: data-dir\n']] as [string[], Record<string, string>, string][]) {
    const run = spawnSync(process.execPath, [main, ...args], { env: { PATH: '/usr/bin:/bin', ...env }, input: '', encoding: 'utf8' });
    assert.deepEqual([run.status, run.stdout, run.stderr], [2, '', line]);
  }
});
