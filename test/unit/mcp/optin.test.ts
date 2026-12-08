// V1C-T09b (XAIBO-PROD-763; plan V1C-T09 record G sections 3, 5, 6; design §6.17.1-2, 6.17.5): the Xaibo MCP row in Optional sources, the
// opt-in sheet's selection-aware disclosure and overhead line, the renderer port requests (exact keys, bounds) and the service answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMcpView, parsePortMessage, parsePortRequest, type IntegrationDetail, type McpView } from '../../../src/shared/ipc.ts';
import { mcpRows } from '../../../src/renderer/agent-map/integration-panel.ts';
import { accessOf, allowReason, capability, CAUTION, DETAILS, MEASURED, overheadText, scopeLine, TOO_MANY } from '../../../src/renderer/agent-map/mcp-optin.ts';
import { answerIntegrations, type Connect } from '../../../src/service/integrations-ipc.ts';

const P = '00000000-0000-4000-8000-0000000f9101', E = '00000000-0000-4000-8000-0000000f91e1', PV = '00000000-0000-4000-8000-0000000f91a1';
const EST = { read: 870, control: 1002 };
const view = (o: Partial<McpView> = {}): McpView => ({ offer: { state: 'absent' }, entry: null, grant: null, estimates: EST, ...o });
const detail = (mcp: McpView | null | undefined, agent = 'codex'): IntegrationDetail => ({
  row: { key: { agent, profileId: P }, name: 'Codex', profileLabel: 'Default profile', version: '0.160.0', state: 'connected', reasons: [], lifecycleGaps: [],
    receipt: null, content: { mode: 'native-transcript', assurance: 'verified', evidence: 'S9', gaps: [] } },
  profiles: [{ id: P, label: 'Default profile' }], entries: [], trustSteps: [], boundary: 1_000, compatibility: [], grants: null, ...(mcp === undefined ? {} : { mcp }),
});
const ON = { revision: 2, sessions: { profiles: 1, projects: 2 }, usage: 0, control: false };
const one = (v: McpView | null | undefined, agent?: string) => { const r = mcpRows(detail(v, agent)); assert.equal(r.length, 1); return r[0]!; };

test('row states (design §6.17.1): Off/Preview, On only with a verified registration and a non-empty grant, Needs attention reasons, Unavailable', () => {
  assert.deepEqual(mcpRows(detail(undefined)), []);
  assert.deepEqual(mcpRows(detail(null)), []);
  const off = one(view());
  assert.deepEqual([off.source, off.state, off.coverage, off.action?.kind, off.action?.target], ['Xaibo MCP', 'Off', 'Read selected history.', 'preview', 'mcp']);
  const on = one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON }));
  assert.deepEqual([on.state, on.action?.kind, on.revoke], ['On', 'removal', 2]);
  assert.equal(one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: { ...ON, control: true } })).state, 'On · Interrupts on');
  const attention: [Partial<McpView>, string][] = [
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'pending' }, grant: 'missing' }, 'Setup interrupted'],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'drift' }, grant: ON }, 'Configuration changed — review'],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'unknown' }, grant: ON }, "Couldn't read configuration"],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: 'missing' }, 'Access removed; configuration needs review'],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: 'unknown' }, "Couldn't read grants"],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: { revision: 1, sessions: null, usage: 0, control: false } }, 'Access not set'],
  ];
  for (const [v, why] of attention) {
    const r = one(view(v));
    assert.deepEqual([r.state, r.coverage, r.action?.kind], ['Needs attention', why, 'removal'], why);
  }
  assert.equal(one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: 'missing' })).revoke, undefined, 'nothing to revoke');
  assert.deepEqual([one(view({ estimates: null })).state, one(view({ estimates: null })).coverage, one(view({ estimates: null })).action], ['Needs attention', 'Token overhead unavailable — tool definitions unavailable', null]);
  assert.deepEqual([one(view({ offer: { state: 'conflict' } })).state, one(view({ offer: { state: 'conflict' } })).action], ['Needs attention', null]);
  assert.deepEqual([one(view({ offer: { state: 'layout' } })).coverage, one(view({ offer: { state: 'layout' } })).action], ['Cannot safely edit this configuration', null]);
  const u = one(view({ offer: { state: 'unverified' } }));
  assert.deepEqual([u.state, u.coverage, u.action], ['Unavailable', 'Not verified for this version', null]);
  const c = one(view({ offer: { state: 'pending-qualification' } }), 'claude');
  assert.deepEqual([c.state, c.coverage, c.details, c.action], ['Unavailable', 'Not verified: Claude, Gemini CLI, agy', 'Claude support not verified yet', null]);
  assert.match(one(view({ offer: { state: 'not-verified' } }), 'gemini').details, /Gemini CLI: MCP registration not verified/);
  assert.match(one(view({ offer: { state: 'not-verified' } }), 'agy').details, /agy: MCP registration not verified/);
  assert.ok(!JSON.stringify(mcpRows(detail(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON })))).includes(E), 'no entry id in the row');
});

test('opt-in sheet copy (design §6.17.2): Can/Cant follow the selection; overhead leads with the selected total; Allow needs a valid scope', () => {
  assert.deepEqual(capability({ sessions: true, usage: false, control: false }), {
    can: ['In the projects you pick:', 'Read session titles, project names and paths', 'Read short excerpts (up to 500 characters) of prompts, responses, thinking and tool input/output',
      'Read usage and cost, agent/profile names, models, times and live status'],
    cant: ['Change anything', 'See projects you did not pick', 'Interrupt unless you allow it'] });
  const all = capability({ sessions: true, usage: true, control: true });
  assert.ok(all.can.includes('Read selected account usage history across projects') && all.can.includes('Request an interrupt after your confirmation'));
  assert.deepEqual(all.cant, ['Change configuration or grants', 'See projects you did not pick', 'Interrupt without your confirmation or resume a session']);
  assert.deepEqual(capability({ sessions: false, usage: true, control: false }).can, ['Read selected account usage history across projects']);
  assert.equal(CAUTION, "Results go to the agent's model provider. Masking is best effort; agents may act on text in results.");
  assert.equal(overheadText(EST, false), '~870 tokens ~est per request (~1002 with interrupts)');
  assert.equal(overheadText(EST, true), '~1002 tokens ~est per request (~870 read-only)');
  assert.equal(overheadText(null, false), 'Token overhead unavailable — tool definitions unavailable');
  assert.equal(MEASURED, 'Measured prompt-token delta unavailable — not qualified');
  assert.ok(DETAILS.includes('4 read tools: sessions, session, search, usage.') && DETAILS.includes('Registration grants do not isolate other programs running as your OS user.')
    && DETAILS.includes('Xaibo itself makes no model calls or non-loopback connections.'));
  assert.equal(scopeLine('Codex', 'Default profile'), 'Codex / Default profile · Until revoked');
  const base = { agent: 'codex', profile: P, projects: [], usageOn: false, usage: [], control: false };
  assert.equal(allowReason(base), 'Select session access or a usage scope.');
  assert.equal(accessOf(base), null);
  assert.equal(allowReason({ ...base, usageOn: true }), 'Select session access or a usage scope.', 'usage on without a scope is no grant');
  assert.deepEqual(accessOf({ ...base, projects: [{ kind: 'repo', key: '/r/.git' }] }), { sessions: { profiles: [{ agent: 'codex', profile: P }], projects: [{ kind: 'repo', key: '/r/.git' }] }, usage: [], control: false });
  assert.deepEqual(accessOf({ ...base, usageOn: true, usage: ['k1'] }), { sessions: null, usage: ['k1'], control: false });
  assert.equal(accessOf({ ...base, usageOn: true, usage: ['k1'], control: true })?.control, false, 'interrupts need session access');
  assert.deepEqual(accessOf({ ...base, usageOn: false, usage: ['k1'], projects: [{ kind: 'cwd', path: '/x' }] })?.usage, [], 'usage off sends none');
});

test('port requests and replies: exact keys and bounds; no credential or registration id can ride along', () => {
  const access = { sessions: { profiles: [{ agent: 'codex', profile: P }], projects: [{ kind: 'repo', key: '/r/.git' }] }, usage: [], control: false };
  assert.deepEqual(parsePortRequest({ v: 1, type: 'mcpPreview', id: 1, profileId: P, access }), { v: 1, type: 'mcpPreview', id: 1, profileId: P, access });
  for (const bad of [{ ...access, credential: 'x' }, { ...access, control: 'yes' }, { ...access, sessions: { ...access.sessions, projects: [{ kind: 'cwd', path: 'x'.repeat(1025) }] } },
    { ...access, sessions: { ...access.sessions, profiles: Array.from({ length: 65 }, () => ({ agent: 'codex', profile: P })) } }, { ...access, usage: ['k'.repeat(1025)] }]) {
    assert.equal(parsePortRequest({ v: 1, type: 'mcpPreview', id: 1, profileId: P, access: bad }), null, JSON.stringify(bad).slice(0, 80));
  }
  assert.deepEqual(parsePortRequest({ v: 1, type: 'mcpRevoke', id: 2, profileId: P, revision: 3 }), { v: 1, type: 'mcpRevoke', id: 2, profileId: P, revision: 3 });
  assert.equal(parsePortRequest({ v: 1, type: 'mcpRevoke', id: 2, profileId: P, revision: 0 }), null);
  assert.deepEqual(parsePortRequest({ v: 1, type: 'mcpRemovalPreview', id: 3, profileId: P }), { v: 1, type: 'mcpRemovalPreview', id: 3, profileId: P });
  assert.deepEqual(parsePortRequest({ v: 1, type: 'mcpCandidates', id: 4, list: 'projects', cursor: null, filter: null }), { v: 1, type: 'mcpCandidates', id: 4, list: 'projects', cursor: null, filter: null });
  assert.equal(parsePortRequest({ v: 1, type: 'mcpCandidates', id: 4, list: 'grants', cursor: null, filter: null }), null);
  assert.equal(parsePortRequest({ v: 1, type: 'mcpCandidates', id: 4, list: 'projects', cursor: 'x'.repeat(2049), filter: null }), null);
  assert.equal(parsePortRequest({ v: 1, type: 'mcpCandidates', id: 4, list: 'projects', cursor: null, filter: 'f'.repeat(129) }), null);
  const page = { status: 'page', items: [{ kind: 'repo', key: '/r/.git', label: 'r', why: 'Repository /r/.git' }, { kind: 'profile', agent: 'codex', profile: P, label: 'Default' },
    { kind: 'usage', key: 'k1', agent: 'codex', profile: P, label: 'Default', at: null }], next: null };
  assert.deepEqual(parsePortMessage({ v: 1, type: 'mcpCandidates', id: 4, result: page }), { v: 1, type: 'mcpCandidates', id: 4, result: page });
  assert.equal(parsePortMessage({ v: 1, type: 'mcpCandidates', id: 4, result: { ...page, items: [{ ...page.items[0], credential: 'x' }] } }), null);
  assert.deepEqual(parsePortMessage({ v: 1, type: 'mcpRevoke', id: 2, result: { status: 'revoked' } }), { v: 1, type: 'mcpRevoke', id: 2, result: { status: 'revoked' } });
  assert.equal(parsePortMessage({ v: 1, type: 'mcpRevoke', id: 2, result: { status: 'revoked', id: E } }), null);
  const pv = { status: 'preview', previewId: PV, profileId: P, ttlMs: 1000, steps: [{ route: 'codex-mcp', target: '/c/config.toml', diff: [{ pointer: '/mcp_servers/xaibo', new: { command: '/x', args: ['--registration', '<registration id>'] } }] }], retention: null, trustSteps: [] };
  assert.equal(parsePortMessage({ v: 1, type: 'mcpPreview', id: 1, result: pv })?.type, 'mcpPreview');
  assert.equal(parsePortMessage({ v: 1, type: 'mcpPreview', id: 1, result: { status: 'applied', entries: [E], trustSteps: [] } }), null, 'a preview request never answers an outcome');
  assert.deepEqual(parseMcpView(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON })), view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON }));
  for (const bad of [{ ...view(), credential: 'x' }, view({ grant: 'gone' as never }), view({ entry: { id: 'x', state: 'configured' } }), view({ estimates: { read: -1, control: 2 } })]) assert.equal(parseMcpView(bad), undefined);
});

test('service answers: preview in the telemetry shapes, revoke, removal preview; a missing profile and a read-only store are refused', async () => {
  const calls: string[] = [];
  const c = { previewMcp: (_p: unknown, a: unknown) => { calls.push('preview:' + JSON.stringify(a)); return { status: 'preview', previewId: PV, profileId: P, ttlMs: 1000, step: { route: 'codex-mcp', target: '/c/config.toml', diff: [] }, offer: { state: 'absent' }, estimates: EST }; },
    revokeMcp: (_p: unknown, rev: number) => { calls.push('revoke:' + rev); return { status: 'revoked' }; },
    previewRemoval: (_ps: unknown, _p: unknown, _o: unknown, _h: unknown, route: string) => { calls.push('removal:' + route); return { status: 'refused', code: 'not-connected' }; } } as unknown as Connect;
  const prof = { id: P, agent: 'codex', root: '/c', origin: 'manual' as const };
  const d = { readOnly: false, connect: () => c, profile: (id: string) => (id === P ? prof : undefined), profiles: () => [prof] };
  const access = { sessions: null, usage: ['k1'], control: false };
  const r1 = await answerIntegrations(d, { v: 1, type: 'mcpPreview', id: 1, profileId: P, access }, {}) as { result: { status: string; steps?: unknown[] } };
  assert.equal(r1.result.status, 'preview');
  assert.equal(r1.result.steps?.length, 1);
  assert.deepEqual((await answerIntegrations(d, { v: 1, type: 'mcpRevoke', id: 2, profileId: P, revision: 3 }, {}) as { result: unknown }).result, { status: 'revoked' });
  assert.deepEqual((await answerIntegrations(d, { v: 1, type: 'mcpRemovalPreview', id: 3, profileId: P }, {}) as { result: unknown }).result, { status: 'refused', code: 'not-connected' });
  assert.deepEqual(calls, ['preview:' + JSON.stringify(access), 'revoke:3', 'removal:codex-mcp']);
  const Q = '00000000-0000-4000-8000-0000000f9199';
  assert.deepEqual((await answerIntegrations(d, { v: 1, type: 'mcpPreview', id: 4, profileId: Q, access }, {}) as { result: unknown }).result, { status: 'refused', code: 'profile-not-found' });
  assert.deepEqual((await answerIntegrations({ ...d, readOnly: true }, { v: 1, type: 'mcpRevoke', id: 5, profileId: P, revision: 3 }, {}) as { result: unknown }).result, { status: 'refused', code: 'read-only' });
});

test('code/security reviews T09b: a readable grant stays revocable in every recorded state; layout and unknown need attention; readable profiles and bounds', () => {
  for (const state of ['pending', 'drift', 'unknown'] as const) assert.equal(one(view({ offer: { state: 'connected' }, entry: { id: E, state }, grant: ON })).revoke, 2, state);
  assert.equal(one(view({ offer: { state: 'layout' } })).state, 'Needs attention');
  assert.equal(one(view({ offer: { state: 'unknown' } })).state, 'Needs attention');
  const base = { agent: 'codex', profile: P, projects: [{ kind: 'repo' as const, key: '/r/.git' }], usageOn: false, usage: [], control: false };
  const Q = '00000000-0000-4000-8000-0000000f9102';
  assert.deepEqual(accessOf({ ...base, readable: [{ agent: 'claude', profile: Q }, { agent: 'codex', profile: P }] })?.sessions?.profiles, [{ agent: 'claude', profile: Q }, { agent: 'codex', profile: P }]);
  assert.equal(accessOf({ ...base, readable: [] }), null, 'no readable profile: no session scope');
  assert.equal(allowReason({ ...base, projects: Array.from({ length: 257 }, (_, i) => ({ kind: 'cwd' as const, path: '/p' + i })) }), TOO_MANY);
  assert.equal(allowReason({ ...base, usageOn: true, usage: Array.from({ length: 65 }, (_, i) => 'k' + i) }), TOO_MANY);
  assert.equal(allowReason({ ...base, usageOn: false, usage: Array.from({ length: 65 }, (_, i) => 'k' + i) }), null, 'usage off sends none');
});
