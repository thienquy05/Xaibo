// XAIBO V1A-T05 (OQ-V1A-2; design .handoff/v1a-t05-design.md "Bindings", review L2, M3): the app-server bindings are vendored from
// `codex app-server generate-ts` on the pinned Codex 0.160.0 (only the type closure of the allowlisted roots) and stamp-tested, so
// npm test never needs the CLI. They are type-only and never imported at runtime; regeneration (--check) is the owner/gate step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALLOWED_METHODS, NOTIFICATIONS, SERVER_REQUESTS } from '../../../src/service/adapters/codex/appserver/rpc.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GEN = join(ROOT, 'src/service/adapters/codex/appserver/generated');
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const files = () => (readdirSync(GEN, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts')).sort();
const stamp = () => JSON.parse(readFileSync(join(GEN, 'STAMP.json'), 'utf8')) as { codex: string; command: string; codexSha256: string; files: Record<string, string> };
const IMPORT = /^\s*import\s+(type\s+)?[^;]*?\s+from\s+["']([^"']+)["']/gm;

test('every vendored file hashes to STAMP.json; no extra or missing file', () => {
  const s = stamp();
  assert.deepEqual(files(), Object.keys(s.files).sort());
  for (const f of files()) assert.equal(sha(join(GEN, f)), s.files[f], f);
});

test('STAMP.json pins Codex 0.160.0, records the generation command (no --experimental) and the executable\'s sha256 (review L2)', () => {
  const s = stamp();
  assert.equal(s.codex, '0.160.0');
  assert.match(s.command, /app-server generate-ts/);
  assert.doesNotMatch(s.command, /--experimental/);
  assert.match(s.codexSha256, /^[0-9a-f]{64}$/, 'a version string is not identity');
});

test('every relative import resolves to a vendored file inside generated/', () => {
  for (const f of files()) {
    for (const m of readFileSync(join(GEN, f), 'utf8').matchAll(IMPORT)) {
      const spec = m[2]!;
      assert.ok(spec.startsWith('.'), `${f}: ${spec} is not relative`);
      const target = resolve(dirname(join(GEN, f)), spec.endsWith('.ts') ? spec : `${spec}.ts`);
      assert.equal(relative(GEN, target).startsWith('..'), false, `${f}: ${spec} leaves generated/`);
      assert.equal(existsSync(target), true, `${f}: ${spec} is missing`);
    }
  }
});

test('generated files are type-only: nothing but type imports, type exports and comments', () => {
  for (const f of files()) {
    const code = readFileSync(join(GEN, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const stmt of code.split(/;\s*\n|\n(?=\s*(?:import|export)\b)/).map((x) => x.trim()).filter(Boolean))
      assert.match(stmt, /^(?:import type |export type )/, `${f}: ${stmt.slice(0, 60)}`);
  }
});

test('no vendored type names a method outside the client\'s method sets (review M3: resume, fork and read types stay, unreachable at runtime)', () => {
  const typed = new Set([...ALLOWED_METHODS, ...NOTIFICATIONS, ...SERVER_REQUESTS, 'initialized', 'thread/resume', 'thread/fork', 'thread/read']);
  for (const f of files())
    for (const m of readFileSync(join(GEN, f), 'utf8').matchAll(/"method":\s*"([^"]+)"/g)) assert.equal(typed.has(m[1]!), true, `${f}: ${m[1]}`);
});

test('src/ imports generated/ only with import type, never at runtime (review L2)', () => {
  const src = join(ROOT, 'src');
  const all = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|tsx|cts|mts)$/.test(f) && !f.includes('/generated/'));
  let uses = 0;
  for (const f of all) {
    const text = readFileSync(join(src, f), 'utf8');
    for (const m of text.matchAll(IMPORT)) if (m[2]!.includes('/generated/')) { uses++; assert.ok(m[1], `${f}: a value import of ${m[2]}`); }
    assert.doesNotMatch(text, /(?:import\(|require\()\s*["'][^"']*\/generated\//, `${f}: a dynamic load of generated/`);
    assert.doesNotMatch(text, /^\s*export\s+(?!type\b)[^;]*from\s+["'][^"']*\/generated\//m, `${f}: a value re-export of generated/`);
  }
  assert.ok(uses > 0, 'the runtime guards are typed against the vendored bindings');
});
