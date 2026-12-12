// XAIBO-PROD-793 (V1D-T05a; plan v1-D Linux setup record, decision E, [R1-1]): reads the strace text of one traced Linux launch
// (trace-launch.sh). A call split by <unfinished ...> is joined with its <... resumed> half per thread id (sendmmsg prints its vector on exit).
// In connect/sendto/sendmsg/sendmmsg every sockaddr is one destination, whatever the call returned (an attempt counts when it fails, as under
// --network none): AF_UNIX and AF_NETLINK are local, AF_UNSPEC only in connect (a disconnect; a send with it goes to its inet address);
// AF_INET/AF_INET6 are local only for 127.0.0.0/8, ::1 and ::ffff:127.x on a port other than 53; port 53 on any address is DNS (a local
// resolver forwards); every other family, and an address strace could not decode, is a finding. The canary's three destinations
// (trace-canary.ts) are the positive controls only from the canary's own thread; from any other thread they are findings.
// complete: the root (trace-launch.sh's /bin/sh, which always exits normally) has its exit line (the fixture also needs strace to have ended on its own). Not every thread: threads of processes the
// unsandboxed zygote forks (GPU, utility) can lack one when strace ends (measured 4 of 28 seen), and --kill-on-exit ends anything still traced.
// A successful io_uring_setup is a ring (connects through it would not show).
// Limit: DNS through an nss module over a Unix socket (nscd, systemd-resolved) is not counted; neither runs in the Linux image.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export interface Destination { call: string; family: string; addr: string; port: number | null; dns: boolean;
  /** undecoded only: the call as strace printed it (cut; -s 0, so no payload) */
  raw?: string }
export interface TraceResult { parsed: boolean; complete: boolean; findings: Destination[]; controls: { tcp: boolean; udp: boolean; dns: boolean }; rings: number;
  /** the first line that did not parse (diagnosis) */
  bad?: string }

const LINE = /^(\d+) +(.*)$/;
const CALL = /^([a-z_0-9]+|\?\?\?)\(/;
const RESUMED = /^<\.\.\. ([a-z_0-9]+|\?\?\?) resumed>(.*)$/;
const DONE = /\)\s+= (-?\d+|\?)(?: .*)?$/;
const UNFINISHED = ' <unfinished ...>';
const EXIT = /^\+\+\+ (?:exited with \d+|killed by SIG[A-Z0-9]+(?: \(core dumped\))?|superseded by execve in pid \d+) \+\+\+$/;
const NET = new Set(['connect', 'sendto', 'sendmsg', 'sendmmsg']);
const SOCKADDR = /\{sa_family=([A-Za-z0-9_]+)([^}]*)\}/g;
const loopback = (a: string) => /^127\./.test(a) || a === '::1' || /^::ffff:127\./i.test(a);

function destinations(call: string, text: string): Destination[] {
  const out: Destination[] = [];
  const undecoded = () => out.push({ call, family: 'undecoded', addr: '-', port: null, dns: false, raw: text.slice(0, 200) });
  if (call === 'connect' && !/^connect\(\d+, \{sa_family=/.test(text)) undecoded();
  if (call === 'sendto' && /, 0x[0-9a-f]+, \d+\)\s+= /.test(text)) undecoded();
  if (call === 'sendmsg' || call === 'sendmmsg') {
    if (!text.includes('msg_name=')) undecoded();
    for (const _ of text.matchAll(/msg_name=0x/g)) undecoded();
  }
  for (const s of text.matchAll(SOCKADDR)) {
    const family = s[1]!;
    if (family === 'AF_UNIX' || family === 'AF_NETLINK' || (family === 'AF_UNSPEC' && call === 'connect')) continue;
    const m = family === 'AF_INET' ? /sin_port=htons\((\d+)\), sin_addr=inet_addr\("([^"]+)"\)/.exec(s[2]!)
      : family === 'AF_INET6' ? /sin6_port=htons\((\d+)\).*inet_pton\(AF_INET6, "([^"]+)"/.exec(s[2]!) : null;
    const port = m ? Number(m[1]) : null;
    out.push({ call, family, addr: m?.[2] ?? '-', port, dns: port === 53 });
  }
  return out;
}

export function parseTrace(text: string, ids: { root: number; canary: number | null }): TraceResult {
  const r: TraceResult = { parsed: true, complete: false, findings: [], controls: { tcp: false, udp: false, dns: false }, rings: 0 };
  const pending = new Map<number, string>();
  const exited = new Set<number>();
  // finished: the call returned. ???: strace could not read the syscall (the task was gone at entry): ignored unless it returned, then undecoded
  const handle = (tid: number, text: string, finished: boolean) => {
    const call = CALL.exec(text)?.[1] ?? '';
    if (call === '???') { if (finished && /^-?\d+$/.test(DONE.exec(text)?.[1] ?? '')) r.findings.push({ call, family: 'undecoded', addr: '-', port: null, dns: false, raw: text.slice(0, 200) }); return; }
    if (call === 'io_uring_setup' && Number(DONE.exec(text)?.[1]) >= 0) r.rings++;
    if (!NET.has(call)) return;
    for (const d of destinations(call, text)) {
      if (tid === ids.canary) {
        if (call === 'connect' && d.addr === '192.0.2.1' && d.port === 9) { r.controls.tcp = true; continue; }
        if (call !== 'connect' && d.addr === '192.0.2.2' && d.port === 9) { r.controls.udp = true; continue; }
        if (d.addr === '192.0.2.3' && d.port === 53) { r.controls.dns = true; continue; }
      }
      if (d.family.startsWith('AF_INET') && !d.dns && loopback(d.addr)) continue;
      r.findings.push(d);
    }
  };
  const lines = text.split('\n').filter((l) => l !== '');
  if (lines.length === 0) r.parsed = false;
  const bad = (line: string) => { r.parsed = false; r.bad ??= line.slice(0, 160); };
  for (const line of lines) {
    const m = LINE.exec(line);
    if (!m) { bad(line); continue; }
    const tid = Number(m[1]);
    const rest = m[2]!;
    if (EXIT.test(rest)) {
      const p = pending.get(tid);
      if (p !== undefined) { handle(tid, p, false); pending.delete(tid); } // a thread that ended inside a call: its entry half still counts
      exited.add(tid);
      continue;
    }
    if (rest.startsWith('--- ')) continue;
    const res = RESUMED.exec(rest);
    if (res) {
      if (!DONE.test(rest)) { bad(line); continue; }
      const p = pending.get(tid);
      pending.delete(tid);
      handle(tid, (p ?? `${res[1]}(`) + res[2]!, true);
    } else if (CALL.test(rest) && rest.endsWith(UNFINISHED)) {
      if (pending.has(tid)) bad(line);
      pending.set(tid, rest.slice(0, -UNFINISHED.length));
    } else if (CALL.test(rest) && DONE.test(rest)) handle(tid, rest, true);
    else bad(line);
  }
  for (const [tid, p] of pending) handle(tid, p, false);
  r.complete = exited.has(ids.root);
  return r;
}

/** The launcher and the environment of one traced launch of `program` (trace-launch.sh; its canary runs on this Node). */
export const TRACE_LAUNCH = path.join(import.meta.dirname, 'trace-launch.sh');
export const traceEnv = (trace: string, program: string): Record<string, string> => ({ XAIBO_TRACE: trace, XAIBO_TRACE_NODE: process.execPath, XAIBO_AUDIT_BIN: program });

/** What is wrong with one finished trace: missing evidence (no trace, no pids, unparsed, incomplete, a control missing, a ring), then one
 *  line per finding kind with its count. `stopped`: the fixture had to SIGKILL strace (its trace may be cut). */
export function traceProblems(trace: string, o: { stopped?: boolean } = {}): { evidence: string[]; findings: Destination[] } {
  const num = (f: string) => (existsSync(f) ? Number(readFileSync(f, 'utf8').trim()) : NaN);
  const root = num(`${trace}.root`);
  const canary = num(`${trace}.canary`);
  if (!existsSync(trace) || !Number.isInteger(root)) return { evidence: ['trace or its root pid missing'], findings: [] };
  const t = parseTrace(readFileSync(trace, 'utf8'), { root, canary: Number.isInteger(canary) ? canary : null });
  const evidence = [
    !t.parsed && `trace unparsable at: ${t.bad ?? '(empty)'}`, (!t.complete || o.stopped) && 'trace incomplete', t.rings > 0 && `${t.rings} io_uring rings`,
    ...Object.entries(t.controls).filter(([, v]) => !v).map(([k]) => `canary ${k} not seen`),
  ].filter(Boolean) as string[];
  return { evidence, findings: t.findings };
}

/** "AF_INET6 2001:db8::5:443 x2, dns 198.51.100.53:53 x1": counts per destination, no pids. */
export function describeFindings(findings: Destination[]): string {
  const n = new Map<string, number>();
  for (const f of findings) { const k = `${f.dns ? 'dns' : f.family} ${f.addr}:${f.port ?? '-'} (${f.call}${f.raw ? `: ${f.raw}` : ''})`; n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].map(([k, v]) => `${k} x${v}`).join(', ');
}
