// XAIBO V1A-T06 (design .handoff/v1a-t06-design.md, test plan; PRD S-30, EC-88): a fake Agent protocol (ACP, protocolVersion 1)
// agent for the client tests. JSON-RPC 2.0, one object per line on stdio. Its behaviour is chosen by the scenario argument
// (argv[2], the catalog row's acp.args the tests inject); fake-acp.json in its cwd may add synthetic data (session id, canary,
// paths). It appends its pid and environment, then every message it receives, to acp-log.jsonl in its cwd, so the tests see
// exactly what Xaibo sent. Synthetic only: no network, no real agent, no real store. stdout is written with writeSync on fd 1
// (process.stdout is never touched, so the pipe stays blocking and a large frame is written whole).
// XAIBO-PROD-708 (D-A-15 Part B): started as agy (argv ["acp"], the bundled declaration's arguments) it answers in agy 1.5.6's shape
// (phase0_spikes.md ACP 2.4, 2.4b: camelCase capabilities with snake_case duplicates and a vendor _meta; load replays without the
// live tool_call_updates; resume replays nothing) and takes its scenario from fake-acp.json; `--version` prints 1.5.6 and exits
// before anything is logged (main's exact-version read runs it in cwd /).
import { appendFileSync, existsSync, readFileSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

type Id = string | number;
interface Msg { jsonrpc?: string; id?: Id; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown }

if (process.argv[2] === '--version') { writeSync(1, '1.5.6\n'); process.exit(0); }
const data = (existsSync('fake-acp.json') ? JSON.parse(readFileSync('fake-acp.json', 'utf8')) : {}) as Record<string, string | boolean | undefined>;
const AGY = process.argv[2] === 'acp';
const scenario = AGY ? String(data.scenario ?? 'basic') : process.argv[2] ?? 'basic';
const SESSION = typeof data.sessionId === 'string' ? data.sessionId : 'sess-0001';
const log = (x: unknown) => appendFileSync('acp-log.jsonl', `${JSON.stringify(x)}\n`);
const line = (s: string | Buffer) => { writeSync(1, typeof s === 'string' ? Buffer.from(s) : s); };
// V1A-T08 (perf --only owned): with timestamps in fake-acp.json, `<Date.now()> <method>` goes to acp-sent.log before each message is written
const send = (x: object) => { if (data.timestamps) appendFileSync('acp-sent.log', `${Date.now()} ${(x as Msg).method ?? '-'}\n`); line(`${JSON.stringify({ jsonrpc: '2.0', ...x })}\n`); };
const waiting = new Map<Id, (m: Msg) => void>();
const ask = (id: Id, method: string, params: object) => new Promise<Msg>((r) => { waiting.set(id, r); send({ id, method, params }); });
const update = (u: object, sessionId = SESSION) => send({ method: 'session/update', params: { sessionId, update: u } });
const chunk = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const thought = (text: string) => ({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } });
const tool = (id: string) => ({ sessionUpdate: 'tool_call', toolCallId: id, title: 'Read file', kind: 'read', status: 'pending' });
const toolDone = (id: string) => ({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' });
const permission = (sessionId = SESSION, title = 'Write file') => ({
  sessionId,
  toolCall: { toolCallId: 'T-2', title, kind: 'edit', locations: [{ path: 'notes.txt' }], rawInput: { path: 'notes.txt' } },
  options: [{ optionId: 'opt-allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'opt-deny', name: 'Deny', kind: 'reject_once' }],
});
// The same updates live (a prompt) and replayed (session/load): one id-less message, one tool call with a native id, a thought.
const HISTORY = [chunk('Hello'), tool('T-1'), toolDone('T-1'), thought('thinking')];
// agy 1.5.6 (ACP 2.4b): the user message, the reply, a thought and the tool_call; the live tool_call_updates are not replayed.
const AGY_HISTORY = [{ sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Write the file' } }, chunk('Hello'), thought('thinking'), tool('T-1')];
const SESSION_CAPS = { resume: {}, close: {}, load: {}, list: {}, additionalDirectories: {} };
const AGY_INIT = {
  protocolVersion: 1,
  agentCapabilities: { loadSession: true, load_session: true, sessionCapabilities: SESSION_CAPS, session_capabilities: SESSION_CAPS,
    promptCapabilities: { image: true, embeddedContext: true, embedded_context: true }, _meta: { 'vendor.example/auth': { logout: {} } } },
  authMethods: ['oauth-personal', 'oauth-business', 'gemini-api-key', 'agent-platform'].map((id) => ({ id, name: id })),
  _meta: { 'vendor.example/agent': { name: 'synthetic' } },
};

log({ pid: process.pid, env: process.env, argv: process.argv.slice(2) });
let prompt: Msg | null = null;
const end = (stopReason: string) => { if (prompt) { send({ id: prompt.id, result: { stopReason } }); prompt = null; } };

function initialize(m: Msg) {
  if (AGY) { send({ id: m.id, result: AGY_INIT }); return; }
  const result = {
    protocolVersion: scenario === 'proto2' ? 2 : 1,
    agentCapabilities: { loadSession: scenario !== 'no-load', ...(data.resume ? { sessionCapabilities: { resume: {} } } : {}) },
    authMethods: scenario === 'auth' ? [{ id: 'fake-login', name: 'Fake login' }] : [],
  };
  switch (scenario) {
    case 'silent-init': return; // never answers (initialize deadline)
    case 'oversize': send({ id: m.id, result: { ...result, pad: 'x'.repeat((1 << 20) + 16) } }); return; // a valid answer, too long to parse
    case 'bad-json': line('{"jsonrpc":"2.0","id":\n'); return;
    case 'wrong-jsonrpc': line(`${JSON.stringify({ jsonrpc: '1.0', id: m.id, result })}\n`); return;
    case 'bad-utf8': { // a valid answer whose string holds invalid UTF-8 bytes (review L1)
      const [a, b] = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { ...result, note: 'MARK' } }).split('MARK');
      line(Buffer.concat([Buffer.from(a!), Buffer.from([0xff, 0xfe]), Buffer.from(`${b!}\n`)]));
      return;
    }
    case 'stray-responses': send({ id: 999_999, result: {} }); send({ id: m.id, result }); send({ id: m.id, result }); return;
    default: send({ id: m.id, result });
  }
}

function load(m: Msg) {
  for (const u of AGY ? AGY_HISTORY : HISTORY) update(u);
  // a request during replay (before the load response): Xaibo must answer it with an error, never list it (review L2)
  if (data.replayPermission) send({ id: 'replay-perm', method: 'session/request_permission', params: permission() });
  send({ id: m.id, result: {} });
}

async function turn() {
  switch (scenario) {
    case 'permission': {
      update(tool('T-2'));
      const r = await ask('perm-1', 'session/request_permission', permission());
      log({ answer: r });
      update(toolDone('T-2'));
      end((r.result as { outcome?: { outcome?: string } } | undefined)?.outcome?.outcome === 'cancelled' ? 'cancelled' : 'end_turn');
      return;
    }
    case 'dup-request': // the same request id twice while the first is pending
      send({ id: 7, method: 'session/request_permission', params: permission() });
      send({ id: 7, method: 'session/request_permission', params: permission() });
      return;
    case 'host-requests': {
      const rs = await Promise.all([
        ask('fs-1', 'fs/read_text_file', { sessionId: SESSION, path: data.canaryFile }),
        ask('term-1', 'terminal/create', { sessionId: SESSION, command: '/usr/bin/touch', args: [data.marker] }),
        ask('x-1', 'x/unknown', { sessionId: SESSION }),
      ]);
      log({ hostAnswers: rs });
      end('end_turn');
      return;
    }
    case 'foreign': {
      update(chunk('FOREIGN-TEXT'), 'sess-foreign');
      log({ foreignAnswer: await ask('f-1', 'session/request_permission', permission('sess-foreign')) });
      update(chunk('own text'));
      end('end_turn');
      return;
    }
    case 'exit-mid-turn':
      update(chunk('partial'));
      process.exit(0);
      break;
    case 'privacy': { // the canary in stderr, an update, an unknown method name, a permission request and an error message
      const canary = String(data.canary);
      writeSync(2, `${canary}\n`);
      update(chunk(`reply ${canary}`));
      send({ id: 'u-1', method: canary, params: {} });
      send({ id: 'p-1', method: 'session/request_permission', params: permission(SESSION, `Write ${canary}`) });
      if (prompt) { send({ id: prompt.id, error: { code: -32000, message: canary } }); prompt = null; }
      return;
    }
    default:
      for (const u of HISTORY.slice(0, 3)) update(u);
      end('end_turn');
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (text) => {
  let m: Msg;
  try { m = JSON.parse(text) as Msg; } catch { return; }
  log({ in: m });
  if (m.method === undefined && m.id !== undefined) { const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } return; }
  switch (m.method) {
    case 'initialize': initialize(m); break;
    case 'session/new':
      if (scenario === 'fork') { const c = spawn('/bin/sleep', ['1000'], { stdio: 'ignore' }); log({ descendant: c.pid }); }
      send({ id: m.id, result: { sessionId: SESSION, ...(AGY ? { modes: {}, models: {}, configOptions: [], _meta: {} } : {}) } });
      break;
    case 'session/load': load(m); break;
    case 'session/resume': send({ id: m.id, result: {} }); break; // no history replayed (ACP 2.4b)
    case 'session/prompt': prompt = m; void turn(); break;
    case 'session/cancel': end('cancelled'); break;
    default: if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'method not found' } });
  }
});
rl.on('close', () => process.exit(0));
