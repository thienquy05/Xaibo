// XAIBO-PROD-726 (V1B-T09a; S-17, FR-35; design §6.16.3, §6.16.6; plan v1-B setup record "Inspector evidence (T09)";
// .handoff design incl. "Review r1"): the Tools and skills inspector. Configured, Loaded/Connected and Called/Activated are
// independent facets, each Observed (source, scope, time) only from recorded evidence, else Unknown with a fixed reason. A
// text mention proves nothing. v1-B evidence: Claude user-scope mcpServers keys (.claude.json) and validated personal skill
// manifests; Codex config.toml mcp_servers keys. No verified runtime inventory or invocation mapping yet (all Unknown);
// the core still folds mapped calls. Keys only: config values and parser error text never leave the reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { answerInspector, inspect, inventory, readEvidence } from '../../../src/service/inspector.ts';
import { monthlyStore, session } from '../../helpers/monthly.ts';

const CANARY = 'xaibo-inspector-canary-q7';
const NOW = 1_900_000_000_000;
const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'xinspect-')));
const skill = (root: string, dir: string, body: string) => { mkdirSync(join(root, 'skills', dir), { recursive: true }); writeFileSync(join(root, 'skills', dir, 'SKILL.md'), body); };
const manifest = (name: string, extra = '') => `---\nname: ${name}\ndescription: Does a thing\n${extra}---\n\n# Body mentioning mcp__srv__tool and other-skill\n`;
const obs = (source: string, at: number) => ({ state: 'observed', source, scope: 'profile', at });
const unk = (reason: string) => ({ state: 'unknown', reason });

/** A Claude profile under an env-style root (root/.claude.json). */
function claudeEnv(o: { json?: string; skills?: [string, string][] } = {}) {
  const root = tmp();
  if (o.json !== undefined) writeFileSync(join(root, '.claude.json'), o.json);
  for (const [d, b] of o.skills ?? []) skill(root, d, b);
  return { agent: 'claude', root, origin: 'env' };
}

test('FR-35: a skill or server named only in text (instructions, settings, transcript content) is no item and no facet', async () => {
  const p = claudeEnv({ json: JSON.stringify({ numStartups: 3 }) });
  writeFileSync(join(p.root, 'CLAUDE.md'), 'Always use the deploy-helper skill and the mcp__srv__lookup tool.');
  writeFileSync(join(p.root, 'settings.json'), JSON.stringify({ note: 'mcpServers srv deploy-helper' }));
  const db = await monthlyStore();
  const id = randomUUID();
  db.prepare('INSERT INTO profiles (id, agent, root, origin) VALUES (?, ?, ?, ?)').run(id, 'claude', p.root, 'env');
  const sid = session(db, { sid: 'mention' });
  db.prepare(`UPDATE sessions SET profile_id = ? WHERE id = ?`).run(id, sid);
  db.prepare(`INSERT INTO events (session_id, schema_version, source, confidence, native_id, kind, source_seq, received_ts, content)
    VALUES (?, 1, 'transcript', 'confirmed', 'e1', 'message', 1, 1, ?)`).run(sid, 'please activate deploy-helper and call mcp__srv__lookup');
  const r = inventory(db, id, tmp(), NOW);
  assert.ok(r);
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.gaps, []);
  assert.equal(r.placeholder, null);
  assert.equal(r.agent, 'claude');
});

test('FR-35: configuration without runtime evidence is Configured only; Loaded and Called stay Unknown; values never kept', () => {
  const p = claudeEnv({
    json: JSON.stringify({ oauthAccount: { emailAddress: CANARY }, projects: { '/x': { mcpServers: { local: {} } } },
      mcpServers: { docs: { command: 'run', args: ['--token', CANARY], env: { API_KEY: CANARY } } } }),
    skills: [['deploy-helper', manifest('deploy-helper')]],
  });
  const ev = readEvidence(p, tmp());
  assert.deepEqual(ev, { servers: ['docs'], skills: ['deploy-helper'], gaps: [] }); // local-scope (projects.*) servers are not read
  const r = inspect('claude', { ...ev, calls: [] }, NOW);
  assert.deepEqual(r.items, [
    { kind: 'skill', name: 'deploy-helper', configured: obs('skill-manifest', NOW), loaded: unk('runtime-unverified'), called: unk('no-invocation-mapping') },
    { kind: 'server', name: 'docs', configured: obs('user-config', NOW), loaded: unk('runtime-unverified'), called: unk('no-invocation-mapping') },
  ]);
  assert.equal(r.truncated, false);
  assert.ok(!JSON.stringify({ ev, r }).includes(CANARY));
});

test('FR-35: a (verified, mapped) invocation record makes Called observed at its latest time; Configured stays separate', () => {
  const r = inspect('claude', { servers: ['docs'], skills: ['deploy-helper'], calls: [
    { kind: 'server', name: 'docs', at: 50 }, { kind: 'server', name: 'docs', at: 70 }, { kind: 'skill', name: 'deploy-helper', at: 60 },
    { kind: 'server', name: 'unconfigured', at: 80 }, // joins only a configured item
  ] }, NOW);
  assert.deepEqual(r.items.map((i) => [i.name, i.configured, i.called]), [
    ['deploy-helper', obs('skill-manifest', NOW), obs('tool-call', 60)],
    ['docs', obs('user-config', NOW), obs('tool-call', 70)],
  ]);
});

test('FR-35: Codex mcp_servers keys from config.toml (smol-toml); Connected and Called Unknown; skills not read (location unverified)', () => {
  const root = tmp();
  writeFileSync(join(root, 'config.toml'), `model = "m"\n# comment\n[mcp_servers.docs]\ncommand = "run"\nenv = { KEY = "${CANARY}" }\n\n[mcp_servers."two words"]\ncommand = "x"\nargs = ["--k", "${CANARY}"]\n`);
  skill(root, 'helper', manifest('helper'));
  const ev = readEvidence({ agent: 'codex', root, origin: 'default' }, tmp());
  assert.deepEqual(ev, { servers: ['docs', 'two words'], skills: [], gaps: [] });
  const r = inspect('codex', { ...ev, calls: [] }, NOW);
  assert.deepEqual(r.items[0], { kind: 'server', name: 'docs', configured: obs('user-config', NOW), loaded: unk('no-runtime-status'), called: unk('no-invocation-mapping') });
  assert.ok(!JSON.stringify({ ev, r }).includes(CANARY));
});

test('FR-35: agy, Gemini and generic agents get one placeholder row of Unknown reasons and no items', () => {
  const none = { servers: [], skills: [], calls: [] };
  assert.deepEqual(inspect('agy', none, NOW), { items: [], truncated: false, placeholder: { configured: 'no-inventory', loaded: 'no-runtime-inventory', called: 'no-invocation-mapping' } });
  assert.deepEqual(inspect('gemini', none, NOW).placeholder, { configured: 'gemini-deferred', loaded: 'gemini-deferred', called: 'gemini-deferred' });
  assert.deepEqual(inspect('acme-agent', none, NOW).placeholder, { configured: 'no-validated-mapping', loaded: 'no-validated-mapping', called: 'no-validated-mapping' });
  assert.equal(inspect('claude', none, NOW).placeholder, null);
  assert.deepEqual(readEvidence({ agent: 'agy', root: tmp(), origin: 'default' }, tmp()), { servers: [], skills: [], gaps: [] });
});

test('skill manifests: front matter needs name and description; quotes and CRLF ok; symlinks and other files skipped', () => {
  const p = claudeEnv({ json: '{}', skills: [
    ['good', manifest('good')], ['quoted', '---\r\nname: "quoted-name"\r\ndescription: \'d\'\r\n---\r\nbody'],
    ['noname', '---\ndescription: d\n---\n'], ['nodesc', '---\nname: nodesc\n---\n'], ['nofront', 'name: x\ndescription: y\n'],
    ['unclosed', '---\nname: unclosed\ndescription: d\n'],
  ] });
  const outside = tmp();
  skill(outside, 'linked', manifest('linked'));
  symlinkSync(join(outside, 'skills', 'linked'), join(p.root, 'skills', 'linked')); // a linked skill dir
  mkdirSync(join(p.root, 'skills', 'filelink'));
  symlinkSync(join(outside, 'skills', 'linked', 'SKILL.md'), join(p.root, 'skills', 'filelink', 'SKILL.md')); // a linked manifest
  writeFileSync(join(p.root, 'skills', 'README.md'), manifest('stray'));
  assert.deepEqual(readEvidence(p, tmp()).skills, ['good', 'quoted-name']);
});

test('names: control, bidi and over-long names dropped; duplicates once; skills then servers, each by name; cap 200 sets truncated', () => {
  const r = inspect('claude', { servers: ['b', 'a', 'a', 'bad\x07', 'x\u{202E}y', 'n'.repeat(129), 'n'.repeat(128), ''], skills: ['z'], calls: [] }, NOW);
  assert.deepEqual(r.items.map((i) => [i.kind, i.name]), [['skill', 'z'], ['server', 'a'], ['server', 'b'], ['server', 'n'.repeat(128)]]);
  const many = inspect('claude', { servers: Array.from({ length: 250 }, (_, i) => `s${String(i).padStart(3, '0')}`), skills: [], calls: [] }, NOW);
  assert.equal(many.items.length, 200);
  assert.equal(many.truncated, true);
});

test('review r1-2: malformed config gives a fixed gap; parser error text (which quotes the source) never escapes', () => {
  const p = claudeEnv({ json: `{"mcpServers": {"docs": {"env": {"K": "${CANARY}" ${CANARY}` });
  const a = readEvidence(p, tmp());
  assert.deepEqual(a, { servers: [], skills: [], gaps: [{ source: 'claude-user-config', reason: 'unreadable' }] });
  const root = tmp();
  writeFileSync(join(root, 'config.toml'), `[mcp_servers.docs]\nenv = { KEY = "${CANARY} \n`);
  const b = readEvidence({ agent: 'codex', root, origin: 'default' }, tmp());
  assert.deepEqual(b, { servers: [], skills: [], gaps: [{ source: 'codex-config', reason: 'unreadable' }] });
  assert.ok(!JSON.stringify({ a, b }).includes(CANARY));
  // a wrong type is unreadable; absent is nothing configured, not a gap
  assert.deepEqual(readEvidence(claudeEnv({ json: '{"mcpServers": ["docs"]}' }), tmp()).gaps, [{ source: 'claude-user-config', reason: 'unreadable' }]);
  assert.deepEqual(readEvidence(claudeEnv(), tmp()), { servers: [], skills: [], gaps: [] });
});

test('review r1-4: oversize configs are too-large; a symlinked config is unreadable, never followed', () => {
  const big = claudeEnv({ json: `{"mcpServers":{},"pad":"${'x'.repeat(8 * 1024 * 1024)}"}` });
  assert.deepEqual(readEvidence(big, tmp()).gaps, [{ source: 'claude-user-config', reason: 'too-large' }]);
  const root = tmp();
  writeFileSync(join(root, 'config.toml'), `a = "${'x'.repeat(1024 * 1024)}"\n`);
  assert.deepEqual(readEvidence({ agent: 'codex', root, origin: 'default' }, tmp()).gaps, [{ source: 'codex-config', reason: 'too-large' }]);
  const real = claudeEnv({ json: JSON.stringify({ mcpServers: { docs: {} } }) });
  const linked = claudeEnv();
  symlinkSync(join(real.root, '.claude.json'), join(linked.root, '.claude.json'));
  assert.deepEqual(readEvidence(linked, tmp()), { servers: [], skills: [], gaps: [{ source: 'claude-user-config', reason: 'unreadable' }] });
});

test('review r1-3: .claude.json location: default profile at <home>/.claude reads <home>/.claude.json; env/manual read root/.claude.json; other roots unverified', () => {
  const home = tmp();
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { homeserver: {} } }));
  writeFileSync(join(home, '.claude', '.claude.json'), JSON.stringify({ mcpServers: { inside: {} } }));
  assert.deepEqual(readEvidence({ agent: 'claude', root: join(home, '.claude'), origin: 'default' }, home).servers, ['homeserver']);
  assert.deepEqual(readEvidence({ agent: 'claude', root: join(home, '.claude'), origin: 'manual' }, home).servers, ['inside']);
  const imported = claudeEnv({ json: JSON.stringify({ mcpServers: { docs: {} } }) }); // imported roots are origin default too
  assert.deepEqual(readEvidence({ ...imported, origin: 'default' }, home), { servers: [], skills: [], gaps: [{ source: 'claude-user-config', reason: 'location-unverified' }] });
});

test('answerInspector: worker reply for a profile; unknown profile answers failed with a fixed log code only', async () => {
  const dir = tmp();
  const db: DatabaseSync = await monthlyStore(join(dir, 'xaibo.db'));
  const p = claudeEnv({ json: JSON.stringify({ mcpServers: { docs: {} } }) });
  const id = randomUUID();
  db.prepare('INSERT INTO profiles (id, agent, root, origin) VALUES (?, ?, ?, ?)').run(id, 'claude', p.root, 'env');
  db.close();
  const logs: string[] = [];
  const r = await answerInspector(join(dir, 'xaibo.db'), { v: 1, type: 'inspector', id: 3, profile: id }, (c) => logs.push(c), tmp());
  assert.equal(r.failed, undefined);
  assert.equal(r.agent, 'claude');
  assert.deepEqual(r.items.map((i) => i.name), ['docs']);
  assert.equal(typeof r.readAt, 'number');
  const gone = await answerInspector(join(dir, 'xaibo.db'), { v: 1, type: 'inspector', id: 4, profile: randomUUID() }, (c) => logs.push(c), tmp());
  assert.deepEqual(gone, { v: 1, type: 'inspector', id: 4, profile: gone.profile, agent: null, readAt: null, items: [], gaps: [], placeholder: null, truncated: false, failed: true });
  assert.deepEqual(logs, ['inspector_failed']);
});

test('security review: a padded front-matter line stays linear; look-alike names dropped; a bad stored agent id answers failed', async () => {
  const p = claudeEnv({ json: '{}', skills: [['padded', `---\nname: padded\ndescription: d\na:x${' '.repeat(65_000)}y\n---\n`]] });
  const t0 = performance.now();
  assert.deepEqual(readEvidence(p, tmp()).skills, ['padded']);
  assert.ok(performance.now() - t0 < 300, 'front matter parse must be linear');
  const r = inspect('claude', { servers: ['docs\u{200B}', '\u{FEFF}x', 'a\u{2028}b', 'x\u{E0041}', '\u{D800}', 'docs\u{FE0F}', 'x\u{34F}', '\u{3164}', 'y\u{E0100}', 'docs'], skills: [], calls: [] }, NOW);
  assert.deepEqual(r.items.map((i) => i.name), ['docs']);
  const db = await monthlyStore();
  const id = randomUUID();
  db.prepare('INSERT INTO profiles (id, agent, root, origin) VALUES (?, ?, ?, ?)').run(id, 'Bad Agent', p.root, 'env');
  assert.equal(inventory(db, id, tmp(), NOW), null);
});
