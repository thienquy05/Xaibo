// V1C-T03 (XAIBO-PROD-751; plan v1-C setup record B2, D-C-01/D-C-02; security review 2026-12-08 #4/#5): bundles src/mcp/main.ts
// into one ESM file for the xaibo-mcp SEA with rolldown (exact-pinned devDependency) and refuses any import outside the allowlist
// (node: built-ins the server needs; T06 adds node:net explicitly). Run by scripts/build-forwarder.sh; writes out/mcp/xaibo-mcp.mjs.
//   node scripts/build-mcp.ts
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { rolldown } from 'rolldown';

const REPO = path.resolve(import.meta.dirname, '..');
// V1C-T05a (record C r4): node:os for sanitize()'s home directory, node:crypto for the cursor selector digest only
// V1C-T06 (record D r3 section 3): node:net for src/mcp/live.ts only, a client of the private Unix socket (bundle test: connect({ path }) form)
export const ALLOWED_IMPORTS = ['node:crypto', 'node:fs', 'node:net', 'node:os', 'node:path', 'node:sqlite'];

export async function bundleMcp(): Promise<{ code: string; imports: string[] }> {
  const bundle = await rolldown({ input: path.join(REPO, 'src', 'mcp', 'main.ts'), platform: 'node', external: /^node:/, logLevel: 'silent' });
  try {
    const { output } = await bundle.generate({ format: 'esm' });
    if (output.length !== 1 || output[0].type !== 'chunk') throw new Error('build-mcp: expected exactly one chunk');
    const chunk = output[0];
    const imports = [...chunk.imports, ...chunk.dynamicImports];
    const bad = imports.filter((i) => !ALLOWED_IMPORTS.includes(i));
    if (bad.length > 0) throw new Error(`build-mcp: imports outside the allowlist: ${bad.join(', ')}`);
    return { code: chunk.code, imports };
  } finally {
    await bundle.close();
  }
}

if (import.meta.main) {
  const { code } = await bundleMcp();
  mkdirSync(path.join(REPO, 'out', 'mcp'), { recursive: true });
  writeFileSync(path.join(REPO, 'out', 'mcp', 'xaibo-mcp.mjs'), code);
}
