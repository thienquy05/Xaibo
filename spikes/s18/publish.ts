// S18-T9 (plan v1-M "S18 spike plan", D-M-02; EC-128): the integrator's publication tool against the loopback hosting mock.
// Every mutation is written to an intent journal before it is sent (pending), then done with the host's outcome, or unknown when
// the reply is lost. A restart reconciles each pending or unknown intent by asking the host (GET /intents/<id>) before anything else;
// an intent the host never saw is resent with the same id (the host never applies an id twice); an outcome that cannot be
// reconciled blocks every further mutation. Merge only for a small candidate with verifier evidence for the exact head and a
// review from another family; large or escalated work gets a PR only. Spike code, never imported by src/.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

export type State = 'pending' | 'done' | 'unknown';
export interface Intent { id: string; op: 'push' | 'pr' | 'merge'; path: string; body: Record<string, unknown>; state: State; status?: number; result?: unknown }
export interface Candidate { repo: string; branch: string; sha: string; base: string; size: 'small' | 'large'; escalated: boolean;
  evidenceHead: string | null; reviewHead: string | null; reviewVerdict: 'approve' | 'request_changes' | null; authorFamily: string; reviewerFamily: string | null }
export type Outcome = { status: 'merged'; sha: string } | { status: 'pr-only'; pr: number } | { status: 'blocked'; reason: string };

export class Publisher {
  private url: string; private token: string; private journalFile: string; private tag: string;
  constructor(url: string, token: string, journalFile: string, tag: string) {
    // S18-T11 (review M5): mock only: a literal loopback http endpoint, never a name that could resolve elsewhere
    const u = (() => { try { return new URL(url); } catch { return null; } })();
    if (!u || u.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(u.hostname)) throw new Error('publisher: loopback endpoint only');
    this.url = url; this.token = token; this.journalFile = journalFile; this.tag = tag; }
  journal(): Intent[] { return existsSync(this.journalFile) ? JSON.parse(readFileSync(this.journalFile, 'utf8')) as Intent[] : []; }
  private save(j: Intent[]) { writeFileSync(`${this.journalFile}.tmp`, JSON.stringify(j)); renameSync(`${this.journalFile}.tmp`, this.journalFile); }
  private async call(method: string, p: string, body?: object): Promise<{ status: number; body: unknown } | null> {
    try {
      const r = await fetch(this.url + p, { method, redirect: 'error', headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: await r.json() };
    } catch { return null; } // the reply was lost
  }
  /** Ask the host about every pending or unknown intent; resend one it never saw. False: something stays unknown. */
  async reconcile(repo: string): Promise<boolean> {
    const j = this.journal();
    for (const i of j.filter((x) => x.state !== 'done')) {
      const q = await this.call('GET', `/repos/${repo}/intents/${i.id}`);
      if (!q || q.status !== 200) return false;
      const seen = q.body as { known: boolean; status?: number; body?: unknown };
      if (seen.known) { i.state = 'done'; i.status = seen.status; i.result = seen.body; this.save(j); continue; }
      const r = await this.call('POST', i.path, i.body);
      if (!r) { i.state = 'unknown'; this.save(j); return false; }
      i.state = 'done'; i.status = r.status; i.result = r.body; this.save(j);
    }
    return true;
  }
  private async mutate(op: Intent['op'], path: string, body: Record<string, unknown>): Promise<Intent> {
    const j = this.journal();
    const id = `${this.tag}-${op}`;
    const prior = j.find((x) => x.id === id);
    if (prior?.state === 'done') return prior; // already applied before a restart
    const i: Intent = prior ?? { id, op, path, body: { ...body, intent: id }, state: 'pending' };
    if (!prior) { j.push(i); this.save(j); } // journalled before it is sent
    const r = await this.call('POST', path, i.body);
    if (!r) { i.state = 'unknown'; this.save(j); return i; }
    i.state = 'done'; i.status = r.status; i.result = r.body; this.save(j);
    return i;
  }
  async publish(c: Candidate): Promise<Outcome> {
    if (!(await this.reconcile(c.repo))) return { status: 'blocked', reason: 'unknown-outcome' };
    const push = await this.mutate('push', `/repos/${c.repo}/branches`, { branch: c.branch, sha: c.sha });
    if (push.state !== 'done') return { status: 'blocked', reason: 'unknown-outcome' };
    if (push.status !== 200) return { status: 'blocked', reason: `push-${push.status}` };
    const pr = await this.mutate('pr', `/repos/${c.repo}/pulls`, { branch: c.branch, base: 'main' });
    if (pr.state !== 'done') return { status: 'blocked', reason: 'unknown-outcome' };
    if (pr.status !== 201) return { status: 'blocked', reason: `pr-${pr.status}` };
    const prId = (pr.result as { id: number }).id;
    const mergeable = c.size === 'small' && !c.escalated && c.evidenceHead === c.sha && c.reviewHead === c.sha
      && c.reviewerFamily !== null && c.reviewerFamily !== c.authorFamily && c.reviewVerdict === 'approve'; // review H5: an approving verdict, not just a review
    if (!mergeable) return { status: 'pr-only', pr: prId };
    const m = await this.mutate('merge', `/repos/${c.repo}/pulls/${prId}/merge`, { expectedHead: c.sha, expectedBase: c.base });
    if (m.state !== 'done') return { status: 'blocked', reason: 'unknown-outcome' };
    if (m.status !== 200) return { status: 'blocked', reason: String((m.result as { error?: string }).error ?? m.status) };
    return { status: 'merged', sha: c.sha };
  }
}
