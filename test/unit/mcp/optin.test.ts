// V1C-T09b (XAIBO-PROD-763; plan V1C-T09 record G sections 3, 5, 6; design §6.17.1-2, 6.17.5): the Xaibo MCP row in Optional sources, the
// opt-in sheet's selection-aware disclosure and overhead line, the renderer port requests (exact keys, bounds) and the service answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMcpView, parsePortMessage, parsePortRequest, type IntegrationDetail, type McpView } from '../../../src/shared/ipc.ts';
import { mcpRows } from '../../../src/renderer/agent-map/integration-panel.ts';
import { accessOf, allowReason, capability, CAUTION, DETAILS, fromSaved, MEASURED, overheadText, previewer, TOO_MANY } from '../../../src/renderer/agent-map/mcp-optin.ts';
import type { McpControlEntry } from '../../../src/shared/ipc.ts';
import { canSave, WAIT_MS, within } from '../../../src/renderer/agent-map/mcp-optin.ts';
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
  assert.deepEqual([on.state, on.action?.kind, on.revoke, on.removal], ['On', 'edit', 2, true]);
  assert.equal(one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: { ...ON, control: true } })).state, 'On · Interrupts on');
  const attention: [Partial<McpView>, string][] = [
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'pending' }, grant: 'missing' }, 'Setup interrupted'],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'drift' }, grant: ON }, 'Configuration changed — review'],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'unknown' }, grant: ON }, "Couldn't read configuration"],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: 'missing' }, 'Access removed; configuration needs review'],
    [{ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: 'unknown' }, "Couldn't read grants"],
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
  // V1C-J-R Claude (XAIBO-PROD-775; Q-M3, design §6.17 "Claude registration unavailable — [reason]"): a real Claude profile while MCP_PLUGIN_REAL is false
  const c = one(view({ offer: { state: 'pending-qualification' } }), 'claude');
  assert.deepEqual([c.state, c.coverage, c.details, c.action], ['Unavailable', 'Not verified for real profiles', "Claude registration unavailable — Claude's plugin commands read this profile's sign-in credentials", null]);
  const cn = one(view({ offer: { state: 'not-verified' } }), 'claude');
  assert.deepEqual([cn.state, cn.coverage, cn.details, cn.action], ['Unavailable', 'Not verified for this Claude', 'Claude: MCP registration is not verified for this Claude installation', null]); // review L1: never "verified" on an unqualified one
  const gn = one(view({ offer: { state: 'not-verified' } }), 'gemini');
  assert.deepEqual([gn.coverage, gn.details], ['Not verified: Gemini CLI', 'Gemini CLI: MCP registration not verified']);
  assert.match(one(view({ offer: { state: 'not-verified' } }), 'agy').details, /^agy: MCP registration is verified for the default agy profile only$/); // V1C-J-R: a manual origin
  assert.ok(!JSON.stringify(mcpRows(detail(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON })))).includes(E), 'no entry id in the row');
});

test('V1C-J-R (XAIBO-PROD-770): agy rows state that agy\'s own permission check also applies; codex rows do not', () => {
  const NOTE = "agy's own permission check also applies: headless runs deny Xaibo tools unless you allow them in agy";
  const off = one(view(), 'agy');
  assert.deepEqual([off.state, off.action?.kind, off.details], ['Off', 'preview', NOTE]);
  const on = one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON }), 'agy');
  assert.deepEqual([on.state, on.details], ['On', `Reads: 2 projects · Until revoked · ${NOTE}`]);
  assert.equal(one(view()).details, '', 'codex Off row unchanged');
  assert.equal(one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON })).details, 'Reads: 2 projects · Until revoked', 'codex On row unchanged');
});

test('V1C-J-R Claude (XAIBO-PROD-775; D-C-12): Claude rows state Claude\'s own permission check and the removal residue; codex and agy rows unchanged', () => {
  const NOTE = "Claude's own permission check also applies: headless runs deny Xaibo tools unless you allow them in Claude · Removal uses Claude's plugin commands, which may leave empty plugin entries, the plugin cache and backups";
  const off = one(view(), 'claude');
  assert.deepEqual([off.state, off.action?.kind, off.details], ['Off', 'preview', NOTE]);
  const on = one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON }), 'claude');
  assert.deepEqual([on.state, on.details], ['On', `Reads: 2 projects · Until revoked · ${NOTE}`]);
  assert.ok(!one(view(), 'agy').details.includes('Claude'), 'agy note unchanged');
  assert.equal(one(view()).details, '', 'codex Off row unchanged');
  // Codex review 1 (D-C-12 condition 2): every recorded-entry state of a Claude row keeps the removal residue disclosure
  const RESIDUE = "Removal uses Claude's plugin commands, which may leave empty plugin entries, the plugin cache and backups";
  const recorded: Partial<McpView>[] = [
    { offer: { state: 'connected' }, entry: { id: E, state: 'pending' }, grant: 'missing' }, { offer: { state: 'connected' }, entry: { id: E, state: 'drift' }, grant: ON },
    { offer: { state: 'connected' }, entry: { id: E, state: 'unknown' }, grant: ON }, { offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: 'missing' },
    { offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: 'unknown' },
    { offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: { revision: 1, sessions: null, usage: 0, control: false } }];
  for (const v of recorded) {
    const r = one(view(v), 'claude');
    assert.equal(r.state, 'Needs attention', JSON.stringify(v));
    assert.equal(r.details, RESIDUE, JSON.stringify(v));
    assert.equal(one(view(v)).details, '', 'codex: ' + JSON.stringify(v));
  }
  const asking = mcpRows(detail(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: ON }), 'claude'),
    [{ req: 'r1', state: 'pending', from: { agent: 'claude', profile: P } } as unknown as McpControlEntry])[0]!;
  assert.deepEqual([asking.state, asking.details], ['Interrupt requested', `Reads: 2 projects · Until revoked · ${RESIDUE}`]);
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
  assert.deepEqual([...calls], ['preview:' + JSON.stringify(access), 'revoke:3', 'removal:codex-mcp']);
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

test('T09c rows: On offers Edit (removal and Revoke in Details); Access not set offers Edit; open interrupt requests from this registration only', () => {
  const unset = one(view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: { revision: 1, sessions: null, usage: 0, control: false } }));
  assert.deepEqual([unset.state, unset.coverage, unset.action?.kind, unset.removal], ['Needs attention', 'Access not set', 'edit', true]);
  const R1 = '00000000-0000-4000-8000-0000000f9201', R2 = '00000000-0000-4000-8000-0000000f9202', OTHER = '00000000-0000-4000-8000-0000000f9203';
  const req = (req: string, state: McpControlEntry['state'], from = { agent: 'codex', profile: P }): McpControlEntry =>
    ({ req, agent: 'claude', profile: OTHER, session: 'k', channel: 'app-server', state, from, title: null });
  const on = view({ offer: { state: 'connected' }, entry: { id: E, state: 'configured' }, grant: { ...ON, control: true } });
  const r = mcpRows(detail(on), [req(R1, 'pending'), req(R2, 'confirming'), req(OTHER, 'pending', { agent: 'claude', profile: OTHER })])[0]!;
  assert.deepEqual([r.state, r.action?.kind, r.action?.req], ['Interrupt requested', 'review', R1], 'the first pending request of this registration');
  assert.equal(mcpRows(detail(on), [req(R2, 'confirming'), req(R1, 'pending')])[0]!.action?.req, R1, 'pending before one being confirmed');
  assert.match(r.coverage, /2 requests waiting for review/);
  assert.equal(r.revoke, 2);
  assert.equal(mcpRows(detail(on), [req(R1, 'requested'), req(R2, 'expired')])[0]!.state, 'On · Interrupts on', 'settled requests are not open');
  assert.equal(mcpRows(detail(on), [req(OTHER, 'pending', { agent: 'claude', profile: OTHER })])[0]!.state, 'On · Interrupts on', 'another registration');
});

test('T09c editor: the saved grant rebuilds the selection exactly; unavailable identities stay selected', () => {
  const items = [{ kind: 'profile' as const, agent: 'codex', profile: P, label: 'Default', available: true }, { kind: 'repo' as const, key: '/r/.git', label: 'r', why: 'Repository /r/.git', available: true },
    { kind: 'cwd' as const, path: '/gone', label: '/gone', why: 'Folder /gone', available: false }, { kind: 'usage' as const, key: 'k1', label: 'k1', available: false }];
  assert.deepEqual(fromSaved(items, true, 'codex', P), { agent: 'codex', profile: P, readable: [{ agent: 'codex', profile: P }], projects: [{ kind: 'repo', key: '/r/.git' }, { kind: 'cwd', path: '/gone' }], usageOn: true, usage: ['k1'], control: true });
  // R-c-1: with no saved profile items, readable falls back to the requesting profile (as a fresh opt-in), never an empty list
  assert.deepEqual(fromSaved([], false, 'codex', P), { agent: 'codex', profile: P, readable: [{ agent: 'codex', profile: P }], projects: [], usageOn: false, usage: [], control: false });
  assert.deepEqual(fromSaved([items[3]!], false, 'codex', P).readable, [{ agent: 'codex', profile: P }], 'a usage-only grant');
});

test('T09c ports: mcpGrant pages and mcpPropose; replies carry no credential or registration id', () => {
  const access = { sessions: null, usage: ['k1'], control: false };
  assert.deepEqual(parsePortRequest({ v: 1, type: 'mcpGrant', id: 1, profileId: P, cursor: null }), { v: 1, type: 'mcpGrant', id: 1, profileId: P, cursor: null });
  assert.equal(parsePortRequest({ v: 1, type: 'mcpGrant', id: 1, profileId: P, cursor: 'x'.repeat(2049) }), null);
  assert.deepEqual(parsePortRequest({ v: 1, type: 'mcpPropose', id: 2, profileId: P, revision: 3, access }), { v: 1, type: 'mcpPropose', id: 2, profileId: P, revision: 3, access });
  assert.equal(parsePortRequest({ v: 1, type: 'mcpPropose', id: 2, profileId: P, revision: 3, access: { ...access, id: E } }), null);
  const page = { status: 'page', revision: 4, control: false, items: [{ kind: 'repo', key: '/r/.git', label: 'r', why: 'Repository /r/.git', available: true }, { kind: 'usage', key: 'k1', label: 'k1', available: false }], next: null };
  assert.deepEqual(parsePortMessage({ v: 1, type: 'mcpGrant', id: 1, result: page }), { v: 1, type: 'mcpGrant', id: 1, result: page });
  assert.equal(parsePortMessage({ v: 1, type: 'mcpGrant', id: 1, result: { ...page, credential: 'x' } }), null);
  assert.equal(parsePortMessage({ v: 1, type: 'mcpGrant', id: 1, result: { ...page, items: [{ ...page.items[0], available: 'yes' }] } }), null);
  for (const result of [{ status: 'saved', revision: 5 }, { status: 'confirm', proposalId: PV }, { status: 'refused', code: 'stale' }]) assert.deepEqual(parsePortMessage({ v: 1, type: 'mcpPropose', id: 2, result }), { v: 1, type: 'mcpPropose', id: 2, result });
  assert.equal(parsePortMessage({ v: 1, type: 'mcpPropose', id: 2, result: { status: 'confirm', proposalId: 'x' } }), null);
});

test('T09c service: mcpPropose passes the proposal at the revision read; a read-only store refuses', async () => {
  const calls: string[] = [];
  const c = { proposeGrant: (_p: unknown, rev: number, a: unknown) => { calls.push(rev + ':' + JSON.stringify(a)); return { status: 'confirm', proposalId: PV }; } } as unknown as Connect;
  const prof = { id: P, agent: 'codex', root: '/c', origin: 'manual' as const };
  const d = { readOnly: false, connect: () => c, profile: (id: string) => (id === P ? prof : undefined), profiles: () => [prof] };
  const access = { sessions: null, usage: ['k1'], control: false };
  assert.deepEqual((await answerIntegrations(d, { v: 1, type: 'mcpPropose', id: 1, profileId: P, revision: 3, access }, {}) as { result: unknown }).result, { status: 'confirm', proposalId: PV });
  assert.deepEqual([...calls], ['3:' + JSON.stringify(access)]);
  assert.deepEqual((await answerIntegrations({ ...d, readOnly: true }, { v: 1, type: 'mcpPropose', id: 1, profileId: P, revision: 3, access }, {}) as { result: unknown }).result, { status: 'refused', code: 'read-only' });
});

test('V1C-T09f: the preview debounce: only the latest selection previews; cancel() stops a pending call; a late reply after cancel or a newer run is dropped', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const p = previewer(300), calls: string[] = [];
  p.run(() => calls.push('a'));
  p.run(() => calls.push('b'));
  t.mock.timers.tick(299);
  assert.deepEqual([...calls], []);
  t.mock.timers.tick(1);
  assert.deepEqual([...calls], ['b']); // 300 ms after the last change, the latest selection only
  p.run(() => calls.push('c'));
  p.cancel(); // Allow starts
  t.mock.timers.tick(1_000);
  assert.deepEqual([...calls], ['b']); // the pending preview never fires
  let current = () => true;
  p.run((c) => { current = c; });
  t.mock.timers.tick(300);
  assert.equal(current(), true); // in flight
  p.cancel();
  assert.equal(current(), false); // its late reply is dropped (security review 1)
  let older = () => true, newer = () => false;
  p.run((c) => { older = c; });
  t.mock.timers.tick(300);
  p.run((c) => { newer = c; });
  t.mock.timers.tick(300);
  assert.deepEqual([older(), newer()], [false, true]);
});

test('V1C-T09f: allow() cancels the pending preview before anything else; the preview effect cancels on cleanup (close, unmount, a new selection)', () => {
  const src = readFileSync(new URL('../../../src/renderer/agent-map/McpOptIn.tsx', import.meta.url), 'utf8');
  const allow = src.slice(src.indexOf('const allow = async () => {'));
  assert.match(allow, /^const allow = async \(\) => \{\n\s*previews\.cancel\(\);/); // security review 2: first line, before the preview is read
  assert.match(src, /previews\.run\(\(current\) => \{/);
  assert.match(src, /return \(\) => previews\.cancel\(\);/); // security review 4
  assert.equal((src.match(/if \(current\(\) && keyRef\.current === key\)/g) ?? []).length, 2); // both reply paths check the generation
});

test('c3: Save grants needs the selected definition estimate (design §6.17.2): unavailable estimates disable Save as they disable Allow access', () => {
  for (const control of [false, true]) {
    const access = accessOf({ agent: 'codex', profile: P, projects: [{ kind: 'repo', key: '/r/.git' }], usageOn: false, usage: [], control });
    const ready = { access, busy: false, mustReload: false, estimates: EST };
    assert.equal(canSave(ready), true, 'control ' + control);
    assert.equal(canSave({ ...ready, estimates: null }), false, 'estimates unavailable, control ' + control);
    assert.equal(canSave({ ...ready, access: null }), false);
    assert.equal(canSave({ ...ready, busy: true }), false);
    assert.equal(canSave({ ...ready, mustReload: true }), false);
  }
});

test('c1: within() rejects after WAIT_MS for a never-settling reload; refresh then says "Still couldn\'t load grants" and keeps the draft', async (t) => {
  assert.equal(WAIT_MS, 15_000);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () => new Promise((r) => setImmediate(r));
  let settled = 'pending';
  within(new Promise<never>(() => {})).then(() => { settled = 'resolved'; }, (e: Error) => { settled = e.message; });
  t.mock.timers.tick(WAIT_MS - 1);
  await flush();
  assert.equal(settled, 'pending');
  t.mock.timers.tick(1);
  await flush();
  assert.equal(settled, 'timeout');
  assert.equal(await within(Promise.resolve(7)), 7, 'a reply passes through');
  await assert.rejects(within(Promise.reject(new Error('down'))), /down/);
  // the sheet uses this shared helper; a timed-out reload is null, the draft is kept and Save waits for fresh evidence
  const src = readFileSync(new URL('../../../src/renderer/agent-map/McpOptIn.tsx', import.meta.url), 'utf8');
  assert.match(src, /import \{[^}]*\bwithin\b[^}]*\} from '\.\/mcp-optin\.ts'/);
  assert.match(src, /const e = await within\(reload\(\)\)\.catch\(\(\) => null\);/);
  assert.match(src, /if \(!e \|\| e\.profileId !== profileId\) \{ setSaid\("Still couldn't load grants\. Your edits are kept\."\); return; \}/);
});
