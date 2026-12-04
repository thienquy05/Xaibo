// V1A-ACP-T1 step 2: initialize-only ACP discovery. Starts one agent's documented ACP entry point inside its
// disposable profile (in-profile.sh keeps the version-freeze check), sends a single `initialize` advertising no
// client fs/terminal service (same params as src/service/adapters/generic/acp.ts), prints a reduced result, ends.
// No session/new, no prompt, no authenticate. Advertised capabilities are recorded as advertised, not verified.
// Usage: node spikes/acp/initialize.ts gemini|agy
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const entry: Record<string, string[]> = { gemini: ['gemini', '--acp'], agy: ['agy', 'acp'] };
const agent = process.argv[2] ?? '';
const argv = entry[agent];
if (!argv) { console.error('usage: initialize.ts gemini|agy'); process.exit(2); }

const child = spawn('bash', [new URL('../shared/in-profile.sh', import.meta.url).pathname, agent, 'a', '--', ...argv],
  { stdio: ['pipe', 'pipe', 'pipe'] });
let stderrBytes = 0;
child.stderr.on('data', (b: Buffer) => { stderrBytes += b.length; });
const keys = (o: unknown) => (o && typeof o === 'object' ? Object.keys(o).sort() : o);
const reduce = (r: any) => ({
  protocolVersion: r?.protocolVersion,
  agentCapabilities: r?.agentCapabilities,
  authMethodIds: Array.isArray(r?.authMethods) ? r.authMethods.map((m: any) => m?.id) : r?.authMethods,
  agentInfo: r?.agentInfo ? { name: r.agentInfo.name, version: r.agentInfo.version } : undefined,
  resultKeys: keys(r),
});
const finish = (out: object) => {
  console.log(JSON.stringify({ agent, ...out, stderrBytes }, null, 2));
  child.stdin.end();
  setTimeout(() => child.kill('SIGTERM'), 2000).unref();
};
const timer = setTimeout(() => finish({ outcome: 'timeout-15s' }), 15000);
let done = false;
createInterface({ input: child.stdout }).on('line', (line) => {
  if (done) return;
  let m: any;
  try { m = JSON.parse(line); } catch { console.log(JSON.stringify({ nonJsonLineBytes: line.length })); return; }
  if (m?.id !== 1) { console.log(JSON.stringify({ unexpected: m?.method ?? 'response', id: m?.id })); return; }
  done = true; clearTimeout(timer);
  finish(m.error ? { outcome: 'error', code: m.error.code, message: String(m.error.message).slice(0, 200) }
    : { outcome: 'ok', ...reduce(m.result) });
});
child.on('exit', (code, sig) => { if (!done) { clearTimeout(timer); console.log(JSON.stringify({ agent, outcome: 'exited', code, sig, stderrBytes })); } });
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } }) + '\n');
