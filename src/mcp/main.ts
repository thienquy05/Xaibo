// V1C-T03 (XAIBO-PROD-751; plan V1C-T03 record A, setup record B2; security review 2026-12-08 #1/#3): the xaibo-mcp entry point,
// bundled by scripts/build-mcp.ts into the xaibo-mcp-server SEA (execArgvExtension none) and run by the xaibo-mcp shim, which sets
// XAIBO_DATA_DIR from its own location. V1C-T04: argv is exactly `--registration <uuid>` (a selector), and every call re-reads
// that registration's grant record (control included) from <dataDir>/mcp-grants.json. stdout carries
// protocol frames only; console is silenced; any fatal path writes one fixed line to stderr, never a stack, path or id.
import { writeSync } from 'node:fs';
import path from 'node:path';
import { readDb } from './db.ts';
import { loadGrant, registrationArg } from './grants.ts';
import { liveClient } from './live.ts';
import { serve } from './server.ts';
import { mcpTools } from './tools.ts';

function fatal(code: string, exit: number): never {
  try { writeSync(2, `xaibo-mcp: ${code}\n`); } catch { /* nothing else to report to */ }
  process.exit(exit);
}

for (const k of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir'] as const) console[k] = () => undefined;
process.on('uncaughtException', () => fatal('internal', 70));
process.on('unhandledRejection', () => fatal('internal', 70));

const dataDir = process.env['XAIBO_DATA_DIR'] ?? '';
if (!path.isAbsolute(dataDir)) fatal('data-dir', 2);
const registration = registrationArg(process.argv.slice(2)) ?? fatal('argv', 2);
const db = readDb(path.join(dataDir, 'xaibo.db'));
process.stdin.on('error', () => fatal('stdin', 1));
serve({
  input: process.stdin,
  output: process.stdout,
  tools: mcpTools({ db, grant: () => loadGrant(dataDir, registration), live: liveClient(dataDir) }), // V1C-T06: live state from the running service
  exit(code) {
    db.close();
    process.exitCode = code;
    process.stdin.destroy();
    setTimeout(() => process.exit(code), 5000).unref(); // bounded flush when the client stops reading
  },
});
