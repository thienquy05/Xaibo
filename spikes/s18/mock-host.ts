// S18-T2/T9 (plan v1-M "S18 spike plan", D-M-02): a loopback git-hosting mock. Fake tokens scoped to one repository, a set of
// operations and an expiry; branches, pull requests, checks bound to a head commit; merge only with the expected head, a passing
// check on that head and the base unchanged (EC-128); no host auto-merge. Every mutation carries an intent id: a repeated intent
// returns the recorded outcome (no duplicate), and GET /intents/<id> reconciles after a lost reply. Fault injection: drop the
// connection before a mutation is applied, or after it is applied (the client sees an error, the host has the change). Listens on
// 127.0.0.1 only. Spike code, never imported by src/.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Op = 'push' | 'pr' | 'merge' | 'checks';
export interface Token { repo: string; ops: Op[]; expires: number }
interface Pr { id: number; branch: string; base: string; head: string; state: 'open' | 'merged' }
interface Repo { branches: Map<string, string>; prs: Map<number, Pr>; checks: Map<string, 'success' | 'failure'> }
export interface Fault { op: Op; when: 'before' | 'after' }

export interface Mock { url: string; server: Server; repos: Map<string, Repo>; tokens: Map<string, Token>; intents: Map<string, { status: number; body: unknown }>;
  log: { method: string; path: string; status: number }[]; fault: Fault | null; close(): Promise<void> }

export async function startMock(now: () => number = Date.now): Promise<Mock> {
  const repos = new Map<string, Repo>(), tokens = new Map<string, Token>(), intents = new Map<string, { status: number; body: unknown }>();
  const log: Mock['log'] = [];
  const mock = { repos, tokens, intents, log, fault: null as Fault | null } as Mock;
  const read = (req: IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => {
    let s = ''; req.on('data', (c: Buffer) => { if (s.length < 65_536) s += c; }); req.on('end', () => { try { resolve(s ? JSON.parse(s) as Record<string, unknown> : {}); } catch { resolve({}); } });
  });
  const server = createServer(async (req, res: ServerResponse) => {
    const send = (status: number, body: unknown) => { log.push({ method: req.method ?? '', path: req.url ?? '', status }); res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const m = /^\/repos\/([a-z0-9-]+)\/(branches|pulls|checks|intents)(?:\/([^/]+))?(?:\/(merge))?$/.exec(req.url ?? '');
    if (!m) return send(404, { error: 'not-found' });
    const [, name, kind, id, merge] = m as unknown as [string, string, string, string | undefined, string | undefined];
    const op: Op | null = req.method === 'GET' ? null : kind === 'branches' ? 'push' : kind === 'checks' ? 'checks' : merge ? 'merge' : kind === 'pulls' ? 'pr' : null;
    const token = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (!token || token.expires <= now()) return send(401, { error: 'token' });
    if (token.repo !== name) return send(403, { error: 'repo' });
    if (op && !token.ops.includes(op)) return send(403, { error: 'op' });
    const repo = repos.get(name);
    if (!repo) return send(404, { error: 'repo' });
    if (kind === 'intents' && req.method === 'GET') { const r = id ? intents.get(id) : undefined; return r ? send(200, { known: true, ...r }) : send(200, { known: false }); }
    if (req.method !== 'POST' || !op) return send(405, { error: 'method' });
    const body = await read(req);
    const intent = typeof body['intent'] === 'string' ? body['intent'] : '';
    if (!intent) return send(400, { error: 'intent' });
    const seen = intents.get(intent);
    if (seen) return send(seen.status, seen.body); // a repeated intent never applies twice
    if (mock.fault?.op === op && mock.fault.when === 'before') { mock.fault = null; log.push({ method: req.method, path: req.url ?? '', status: 0 }); return req.socket.destroy(); }
    const apply = (): { status: number; body: unknown } => {
      if (op === 'push') { const b = String(body['branch'] ?? ''), sha = String(body['sha'] ?? ''); if (!b || !sha) return { status: 400, body: { error: 'branch' } }; repo.branches.set(b, sha); return { status: 200, body: { branch: b, sha } }; }
      if (op === 'checks') { const sha = String(body['sha'] ?? ''), state = body['state']; if (!sha || (state !== 'success' && state !== 'failure')) return { status: 400, body: { error: 'check' } }; repo.checks.set(sha, state); return { status: 200, body: { sha, state } }; }
      if (op === 'pr') {
        const branch = String(body['branch'] ?? ''), base = String(body['base'] ?? ''), head = repo.branches.get(branch);
        if (!head || !repo.branches.has(base)) return { status: 422, body: { error: 'branch' } };
        const pr: Pr = { id: repo.prs.size + 1, branch, base, head, state: 'open' }; repo.prs.set(pr.id, pr); return { status: 201, body: pr };
      }
      const pr = repo.prs.get(Number(id));
      if (!pr || pr.state !== 'open') return { status: 404, body: { error: 'pr' } };
      const head = repo.branches.get(pr.branch);
      if (head !== body['expectedHead'] || head !== pr.head) return { status: 409, body: { error: 'head-changed' } };
      if (repo.branches.get(pr.base) !== body['expectedBase']) return { status: 409, body: { error: 'base-changed' } };
      if (repo.checks.get(head) !== 'success') return { status: 409, body: { error: 'checks' } };
      pr.state = 'merged'; repo.branches.set(pr.base, head); return { status: 200, body: { merged: true, sha: head } };
    };
    const out = apply();
    intents.set(intent, out);
    if (mock.fault?.op === op && mock.fault.when === 'after') { mock.fault = null; log.push({ method: req.method, path: req.url ?? '', status: -out.status }); return req.socket.destroy(); }
    send(out.status, out.body);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { address, port } = server.address() as AddressInfo;
  mock.url = `http://${address}:${port}`;
  mock.server = server;
  mock.close = () => new Promise<void>((r) => server.close(() => r()));
  return mock;
}

export const addRepo = (m: Mock, name: string, mainSha: string) => m.repos.set(name, { branches: new Map([['main', mainSha]]), prs: new Map(), checks: new Map() });
