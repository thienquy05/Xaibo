// XAIBO-PROD-793 (V1D-T05a; plan v1-D Linux setup record, decision E, [R1-1]): the strace parser of the traced Linux E2E launch. Lines are
// real strace 6.8 output from the Linux image (scripts/linux/Dockerfile; the flags of trace-launch.sh), pids renumbered and addresses set to
// TEST-NET (RFC 5737, RFC 3849) values; the unknown-family and split-sendmmsg lines follow strace's documented shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { controlSeen, parseTrace, programExit } from '../e2e/trace.ts';

const IDS = { root: 100, canary: 101 };
const CANARY = [
  '101   connect(18, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("192.0.2.3")}, 16) = -1 ENETUNREACH (Network is unreachable)',
  '101   connect(18, {sa_family=AF_INET, sin_port=htons(9), sin_addr=inet_addr("192.0.2.1")}, 16) = -1 ENETUNREACH (Network is unreachable)',
  '101   sendmsg(18, {msg_name={sa_family=AF_INET, sin_port=htons(9), sin_addr=inet_addr("192.0.2.2")}, msg_namelen=16, msg_iov=[{iov_base=""..., iov_len=1}], msg_iovlen=1, msg_controllen=0, msg_flags=0}, 0) = -1 ENETUNREACH (Network is unreachable)',
  '101   +++ exited with 0 +++',
];
const trace = (...lines: string[]) => `${[...CANARY, ...lines, '100   +++ exited with 0 +++'].join('\n')}\n`;
const all = { tcp: true, udp: true, dns: true };
const found = (t: string) => parseTrace(t, IDS).findings.map((f) => `${f.call} ${f.family} ${f.addr}:${f.port ?? '-'}${f.dns ? ' dns' : ''}`);

test('loopback, Unix, netlink and a connect with AF_UNSPEC are clean; the canary sets all three controls', () => {
  assert.deepEqual(parseTrace(trace(
    '102   connect(5, {sa_family=AF_INET, sin_port=htons(4000), sin_addr=inet_addr("127.0.0.1")}, 16) = 0',
    '102   connect(6, {sa_family=AF_INET6, sin6_port=htons(4000), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::1", &sin6_addr), sin6_scope_id=0}, 28) = 0',
    '102   connect(7, {sa_family=AF_INET6, sin6_port=htons(4000), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::ffff:127.0.0.1", &sin6_addr), sin6_scope_id=0}, 28) = 0',
    '103   connect(32, {sa_family=AF_UNIX, sun_path=@"/tmp/.X11-unix/X99"}, 21) = 0',
    '103   connect(32, {sa_family=AF_UNIX, sun_path="/var/run/nscd/socket"}, 110) = -1 ENOENT (No such file or directory)',
    '104   sendto(42, [{nlmsg_len=17, nlmsg_type=RTM_GETADDR, nlmsg_flags=NLM_F_REQUEST|NLM_F_DUMP, nlmsg_seq=0, nlmsg_pid=0}, {ifa_family=AF_UNSPEC, ...}], 17, 0, {sa_family=AF_NETLINK, nl_pid=0, nl_groups=00000000}, 12) = 17',
    '104   sendmsg(9, {msg_name=NULL, msg_namelen=0, msg_iov=[{iov_base=""..., iov_len=8}], msg_iovlen=1, msg_controllen=0, msg_flags=0}, MSG_NOSIGNAL) = 8',
    '104   sendto(14, ""..., 1, MSG_NOSIGNAL, NULL, 0) = 1',
    '105   connect(4, {sa_family=AF_UNSPEC, sa_data="\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0\\0"}, 16) = 0',
    '102   +++ exited with 0 +++', '103   +++ exited with 0 +++', '104   +++ exited with 0 +++', '105   +++ exited with 0 +++',
  ), IDS), { parsed: true, complete: true, findings: [], controls: all, rings: 0, unreturnedUndecoded: 0 });
});

test('each non-loopback destination is a finding, failed calls included', () => {
  assert.deepEqual(found(trace(
    '102   connect(3, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("192.0.2.50")}, 16) = -1 ENETUNREACH (Network is unreachable)',
    '102   connect(5, {sa_family=AF_INET6, sin6_port=htons(443), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "2001:db8::5", &sin6_addr), sin6_scope_id=0}, 28) = -1 ENETUNREACH (Network is unreachable)',
    '102   connect(5, {sa_family=AF_INET6, sin6_port=htons(80), sin6_flowinfo=htonl(0), inet_pton(AF_INET6, "::ffff:192.0.2.9", &sin6_addr), sin6_scope_id=0}, 28) = -1 ENETUNREACH (Network is unreachable)',
    '102   sendto(4, ""..., 1, 0, {sa_family=AF_INET, sin_port=htons(9999), sin_addr=inet_addr("198.51.100.7")}, 16) = -1 ENETUNREACH (Network is unreachable)',
    '102   sendmsg(4, {msg_name={sa_family=AF_INET, sin_port=htons(5000), sin_addr=inet_addr("203.0.113.4")}, msg_namelen=16, msg_iov=[{iov_base=""..., iov_len=1}], msg_iovlen=1, msg_controllen=0, msg_flags=0}, 0) = -1 ENETUNREACH (Network is unreachable)',
    '102   sendmmsg(4, [{msg_hdr={msg_name={sa_family=AF_INET, sin_port=htons(5000), sin_addr=inet_addr("127.0.0.1")}, msg_namelen=16, msg_iov=[{iov_base=""..., iov_len=1}], msg_iovlen=1, msg_controllen=0, msg_flags=0}, msg_len=1}, {msg_hdr={msg_name={sa_family=AF_INET, sin_port=htons(5000), sin_addr=inet_addr("203.0.113.5")}, msg_namelen=16, msg_iov=[{iov_base=""..., iov_len=1}], msg_iovlen=1, msg_controllen=0, msg_flags=0}}], 2, 0) = 1',
    '102   connect(3, {sa_family=AF_QIPCRTR, sq_node=0, sq_port=0}, 16) = -1 EAFNOSUPPORT (Address family not supported by protocol)',
    '102   connect(3, {sa_family=0x2e /* AF_??? */, sa_data="\\0\\0"}, 16) = -1 EAFNOSUPPORT (Address family not supported by protocol)',
    '102   +++ exited with 0 +++',
  )), [
    'connect AF_INET 192.0.2.50:443', 'connect AF_INET6 2001:db8::5:443', 'connect AF_INET6 ::ffff:192.0.2.9:80', 'sendto AF_INET 198.51.100.7:9999',
    'sendmsg AF_INET 203.0.113.4:5000', 'sendmmsg AF_INET 203.0.113.5:5000', 'connect AF_QIPCRTR -:-', 'connect 0x2e -:-',
  ]);
});

test('a send with AF_UNSPEC and an address strace could not decode are findings', () => {
  assert.deepEqual(found(trace(
    '102   sendto(4, ""..., 1, 0, {sa_family=AF_UNSPEC, sa_data="\'\\17\\3063d\\10\\0\\0\\0\\0\\0\\0\\0\\0"}, 16) = -1 ENETUNREACH (Network is unreachable)',
    '102   connect(3, 0x10, 16)              = -1 EFAULT (Bad address)',
    '102   sendto(4, ""..., 1, 0, 0x10, 16)  = -1 EFAULT (Bad address)',
    '102   sendmsg(4, 0x10, 0)               = -1 EFAULT (Bad address)',
    '102   +++ exited with 0 +++',
  )), ['sendto AF_UNSPEC -:-', 'connect undecoded -:-', 'sendto undecoded -:-', 'sendmsg undecoded -:-']);
});

test('port 53 is DNS on any address, loopback included', () => {
  assert.deepEqual(found(trace(
    '102   connect(4, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("127.0.0.53")}, 16) = 0',
    '102   connect(4, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("198.51.100.53")}, 16) = -1 ENETUNREACH (Network is unreachable)',
    '102   +++ exited with 0 +++',
  )), ['connect AF_INET 127.0.0.53:53 dns', 'connect AF_INET 198.51.100.53:53 dns']);
});

test('split calls are joined per thread; a thread that ends inside a call still counts', () => {
  const t = trace(
    '103   connect(83, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("198.51.100.53")}, 16 <unfinished ...>',
    '104   connect(9, {sa_family=AF_INET, sin_port=htons(4000), sin_addr=inet_addr("127.0.0.1")}, 16 <unfinished ...>',
    '104   <... connect resumed>)            = 0',
    '103   <... connect resumed>)            = -1 ENETUNREACH (Network is unreachable)',
    '106   sendmmsg(9,  <unfinished ...>',
    '106   <... sendmmsg resumed>[{msg_hdr={msg_name={sa_family=AF_INET, sin_port=htons(5000), sin_addr=inet_addr("203.0.113.6")}, msg_namelen=16, msg_iov=[{iov_base=""..., iov_len=1}], msg_iovlen=1, msg_controllen=0, msg_flags=0}, msg_len=1}], 1, 0) = 1',
    '105   connect(10, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("192.0.2.78")}, 16 <unfinished ...>',
    '105   +++ exited with 0 +++', '103   +++ exited with 0 +++', '104   +++ exited with 0 +++', '106   +++ exited with 0 +++',
  );
  assert.equal(parseTrace(t, IDS).parsed, true);
  assert.deepEqual(found(t), ['connect AF_INET 198.51.100.53:53 dns', 'sendmmsg AF_INET 203.0.113.6:5000', 'connect AF_INET 192.0.2.78:443']);
});

test('canary destinations are controls only from the canary thread', () => {
  const t = (canary: number | null, ...l: string[]) => parseTrace([...l, '100   +++ exited with 0 +++'].join('\n'), { root: 100, canary });
  assert.deepEqual(t(101, CANARY[0]!, CANARY[2]!).controls, { tcp: false, udp: true, dns: true });
  const other = CANARY.slice(0, 3).map((l) => l.replace(/^101/, '102'));
  const r = t(101, ...other, '102   +++ exited with 0 +++');
  assert.deepEqual([r.controls, r.findings.length], [{ tcp: false, udp: false, dns: false }, 3]);
  assert.equal(t(null, ...CANARY).findings.length, 3); // no canary pid: nothing is a control
  // a canary address on the wrong call does not satisfy its control
  const wrong = t(101, '101   sendto(7, ""..., 1, 0, {sa_family=AF_INET, sin_port=htons(9), sin_addr=inet_addr("192.0.2.1")}, 16) = -1 ENETUNREACH (Network is unreachable)');
  assert.deepEqual([wrong.controls.tcp, wrong.findings.length], [false, 1]);
});

test('complete needs the root exit line (a thread without one does not count); unknown or cut lines are unparsed', () => {
  assert.equal(parseTrace(CANARY.join('\n'), IDS).complete, false); // root never exited
  // measured: threads of zygote-forked processes can end without an exit line; --kill-on-exit ends whatever strace still traces
  assert.equal(parseTrace(trace('107   connect(5, {sa_family=AF_UNIX, sun_path="/run/x"}, 110) = 0'), IDS).complete, true);
  assert.equal(parseTrace(`${CANARY.join('\n')}\n100   +++ killed by SIGKILL +++\n`, IDS).complete, true);
  assert.equal(parseTrace(trace('108   +++ superseded by execve in pid 100 +++'), IDS).parsed, true);
  assert.equal(parseTrace(trace('strace: Process 102 attached'), IDS).parsed, false);
  assert.equal(parseTrace(trace('102   connect(5, {sa_family=AF_INET, sin_port=htons(4000), sin_addr=inet_addr("127.0.0.1")}, 16'), IDS).parsed, false);
  assert.deepEqual([parseTrace('', IDS).parsed, parseTrace('', IDS).complete], [false, false]);
});

test('??? (strace could not read the call: the task was gone) is ignored when it never returned, undecoded when it did', () => {
  assert.deepEqual(found(trace('109   ???( <unfinished ...>', '109   +++ killed by SIGKILL +++')), []);
  assert.deepEqual(found(trace('111   ???()                = ?', '111   +++ killed by SIGKILL +++')), []); // = ?: no result, the task was gone
  assert.deepEqual(found(trace('110   ???( <unfinished ...>', '110   <... ??? resumed>) = 0', '110   +++ exited with 0 +++')), ['??? undecoded -:-']);
});

test('a successful io_uring_setup is a ring; EPERM is not', () => {
  assert.equal(parseTrace(trace('104   io_uring_setup(256, {flags=IORING_SETUP_NO_SQARRAY, sq_thread_cpu=0, sq_thread_idle=0}) = -1 EPERM (Operation not permitted)', '104   +++ exited with 0 +++'), IDS).rings, 0);
  assert.equal(parseTrace(trace(
    '104   io_uring_setup(256, {flags=0, sq_thread_cpu=0, sq_thread_idle=0 <unfinished ...>',
    '104   <... io_uring_setup resumed>, sq_entries=256, cq_entries=512, features=IORING_FEAT_SINGLE_MMAP}) = 7', '104   +++ exited with 0 +++',
  ), IDS).rings, 1);
});

// V1D-T05b: the program's exit from strace's exit line, the control check on findings only, and the thread of each finding
test('programExit reads the exit line of that pid; a missing line is null and a longer pid never matches', () => {
  const t = ['300   +++ exited with 143 +++', '30   +++ killed by SIGTERM +++', '3000  +++ killed by SIGKILL (core dumped) +++'].join('\n');
  assert.deepEqual([programExit(t, 300), programExit(t, 30), programExit(t, 3000), programExit(t, 3)],
    [{ code: 143, signal: null }, { code: null, signal: 'SIGTERM' }, { code: null, signal: 'SIGKILL' }, null]);
});

test('controlSeen uses findings only: the canary never counts, a canary-like destination from another thread is not the control', () => {
  const r = parseTrace(trace('102   connect(9, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("192.0.2.3")}, 16) = -1 ENETUNREACH (Network is unreachable)',
    '102   connect(9, {sa_family=AF_INET, sin_port=htons(9), sin_addr=inet_addr("192.0.2.1")}, 16) = -1 ENETUNREACH (Network is unreachable)', '102   +++ exited with 0 +++'), IDS);
  assert.deepEqual([controlSeen(r.findings, 'tcp'), controlSeen(r.findings, 'dns'), r.findings.map((f) => f.tid)], [false, false, [102, 102]]);
  const c = parseTrace(trace('103   connect(9, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("192.0.2.1")}, 16) = -1 ENETUNREACH (Network is unreachable)',
    '104   connect(9, {sa_family=AF_INET, sin_port=htons(53), sin_addr=inet_addr("198.51.100.53")}, 16) = -1 ENETUNREACH (Network is unreachable)', '103   +++ exited with 0 +++', '104   +++ exited with 0 +++'), IDS);
  assert.deepEqual([controlSeen(c.findings, 'tcp'), controlSeen(c.findings, 'dns'), controlSeen(parseTrace(trace(), IDS).findings, 'dns')], [true, true, false]);
});

test('an undecoded address counts when the call returned; in a call its thread ended before it returned it is ignored (and counted), a decoded one still counts', () => {
  const ended = parseTrace(trace('120   sendmsg(10, 0xfffb1d6151d0, MSG_NOSIGNAL <unfinished ...>', '120   +++ exited with 0 +++'), IDS);
  assert.deepEqual([ended.findings, ended.unreturnedUndecoded], [[], 1]);
  // implementation review 1: sendmmsg's vector prints only on exit, so its entry half is never exempt; nor is a call cut off only by the
  // end of the trace (no exit line for its thread); an unfinished sendto with an unreadable address is undecoded too
  assert.deepEqual(found(trace('123   sendmmsg(9,  <unfinished ...>', '123   +++ killed by SIGKILL +++')), ['sendmmsg undecoded -:-']);
  assert.deepEqual(found(trace('124   sendmsg(10, 0xfffb1d6151d0, MSG_NOSIGNAL <unfinished ...>')), ['sendmsg undecoded -:-']);
  assert.deepEqual(found(trace('125   sendto(7, ""..., 1, MSG_NOSIGNAL, 0xfffb1d6151d0, 16 <unfinished ...>')), ['sendto undecoded -:-']);
  assert.deepEqual(found(trace('126   connect(9, NULL, 16 <unfinished ...>', '126   +++ exited with 0 +++')), ['connect undecoded -:-']);
  assert.deepEqual(found(trace('121   sendmsg(10, 0xfffb1d6151d0, MSG_NOSIGNAL) = -1 EFAULT (Bad address)', '121   +++ exited with 0 +++')), ['sendmsg undecoded -:-']);
  assert.deepEqual(found(trace('122   connect(9, {sa_family=AF_INET, sin_port=htons(443), sin_addr=inet_addr("203.0.113.9")}, 16 <unfinished ...>', '122   +++ killed by SIGKILL +++')),
    ['connect AF_INET 203.0.113.9:443']);
});
