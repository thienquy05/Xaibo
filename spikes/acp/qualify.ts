// V1A-ACP-T1 functional stage on agy (owner budget D-A-14: exactly the two prompts below). Through in-profile.sh in the
// disposable agy profile; the client advertises no fs/terminal service and never sends authenticate; fs/* and terminal/*
// requests get -32601 (fail closed); a permission request is answered with a reject option (the owner's Deny).
// Run A: initialize, session/new, prompt 1, prompt 2. Run B (new process): session/list, session/load (replay counted).
// Run C (new process): session/resume, session/close. Prints a reduced JSON record; no reply text, no paths.
// Usage: node spikes/acp/qualify.ts <synthetic project dir>
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const PROMPTS = ['Reply with the single word OK.', 'Create a file named ok.txt containing OK.'];
const cwd = process.argv[2];
if (!cwd) { console.error('usage: qualify.ts <project dir>'); process.exit(2); }
const runner = new URL('../shared/in-profile.sh', import.meta.url).pathname;
const init = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } };

function open(rec: any) {
  const child = spawn('bash', [runner, '--spike', 'p2-agy', 'agy', 'a', '--', 'agy', 'acp'], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stderr.on('data', (b: Buffer) => { rec.stderrBytes = (rec.stderrBytes ?? 0) + b.length; });
  let next = 1; const wait = new Map<number, (m: any) => void>();
  const send = (m: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const bump = (k: string) => { rec.counts[k] = (rec.counts[k] ?? 0) + 1; };
  createInterface({ input: child.stdout }).on('line', (line) => {
    let m: any; try { m = JSON.parse(line); } catch { bump('non-json-line'); return; }
    if (m.id !== undefined && !m.method) { wait.get(m.id)?.(m); wait.delete(m.id); return; }
    if (m.method === 'session/update') {
      const u = m.params?.update; bump('update:' + (u?.sessionUpdate ?? '?'));
      if (u?.sessionUpdate === 'agent_message_chunk' && typeof u.content?.text === 'string') rec.reply += u.content.text;
      return;
    }
    if (m.method === 'session/request_permission') {
      const opts = Array.isArray(m.params?.options) ? m.params.options : [];
      rec.permission.push({ toolKind: m.params?.toolCall?.kind, optionKinds: opts.map((o: any) => o.kind) });
      const rej = opts.find((o: any) => o.kind === 'reject_once') ?? opts.find((o: any) => String(o.kind).startsWith('reject'));
      send({ id: m.id, result: { outcome: rej ? { outcome: 'selected', optionId: rej.optionId } : { outcome: 'cancelled' } } });
      return;
    }
    bump('agent-request:' + m.method);
    if (m.id !== undefined) send({ id: m.id, error: { code: -32601, message: 'Method not supported' } });
  });
  const call = (method: string, params: object, ms: number) => new Promise<any>((res) => {
    const id = next++; const t = setTimeout(() => { wait.delete(id); res({ timeout: ms }); }, ms);
    wait.set(id, (m) => { clearTimeout(t); res(m); }); send({ id, method, params });
  });
  const end = () => new Promise<void>((res) => { child.on('exit', () => res()); child.stdin.end(); setTimeout(() => child.kill('SIGTERM'), 3000).unref(); });
  return { call, end };
}
const brief = (m: any) => m.timeout ? { timeout: m.timeout } : m.error ? { error: m.error.code, message: String(m.error.message).slice(0, 160) } : { ok: true, keys: Object.keys(m.result ?? {}).sort() };
const fresh = () => ({ counts: {} as Record<string, number>, permission: [] as object[], reply: '' });

const out: any = {};
// Run A
{
  const rec = fresh(); const c = open(rec); const steps: any = {};
  steps.initialize = brief(await c.call('initialize', init, 15000));
  const s = await c.call('session/new', { cwd, mcpServers: [] }, 30000); steps.new = brief(s);
  const sid = s.result?.sessionId;
  if (sid) {
    for (const [i, text] of PROMPTS.entries()) {
      rec.reply = '';
      const p = await c.call('session/prompt', { sessionId: sid, prompt: [{ type: 'text', text }] }, 180000);
      steps['prompt' + (i + 1)] = { ...brief(p), stopReason: p.result?.stopReason, replyChars: rec.reply.length, replyIsOK: rec.reply.trim().replace(/\.$/, '') === 'OK' };
    }
  }
  steps.okTxtExists = existsSync(join(cwd, 'ok.txt'));
  await c.end();
  out.A = { ...steps, counts: rec.counts, permission: rec.permission, stderrBytes: (rec as any).stderrBytes ?? 0 };
  out.sid = sid;
}
// Run B: list + load
if (out.sid) {
  const rec = fresh(); const c = open(rec); const steps: any = {};
  steps.initialize = brief(await c.call('initialize', init, 15000));
  const l = await c.call('session/list', {}, 30000); steps.list = brief(l);
  if (Array.isArray(l.result?.sessions)) { steps.listCount = l.result.sessions.length; steps.listHasOurs = l.result.sessions.some((x: any) => x.sessionId === out.sid); steps.listEntryKeys = Object.keys(l.result.sessions[0] ?? {}).sort(); }
  steps.load = brief(await c.call('session/load', { sessionId: out.sid, cwd, mcpServers: [] }, 60000));
  await new Promise((r) => setTimeout(r, 1500));
  await c.end();
  out.B = { ...steps, replayCounts: rec.counts, stderrBytes: (rec as any).stderrBytes ?? 0 };
}
// Run C: resume + close
if (out.sid) {
  const rec = fresh(); const c = open(rec); const steps: any = {};
  steps.initialize = brief(await c.call('initialize', init, 15000));
  steps.resume = brief(await c.call('session/resume', { sessionId: out.sid, cwd, mcpServers: [] }, 60000));
  await new Promise((r) => setTimeout(r, 1500));
  steps.close = brief(await c.call('session/close', { sessionId: out.sid }, 30000));
  await c.end();
  out.C = { ...steps, counts: rec.counts, stderrBytes: (rec as any).stderrBytes ?? 0 };
}
out.sid = out.sid ? 'present' : 'none';
console.log(JSON.stringify(out, null, 2));
