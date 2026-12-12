// XAIBO-PROD-793 (V1D-T05a; decision E positive controls): one TCP connect, one UDP send and one DNS query, each to a reserved TEST-NET-1
// address (RFC 5737, never routed), from this process's main thread. trace-launch.sh runs it first in every trace, and trace.ts counts them as
// controls only from the pid written to argv[2]. Exits 0 once all three have reported (they fail at once under --network none), 3 after 3 s.
import { Resolver } from 'node:dns';
import { createSocket } from 'node:dgram';
import { writeFileSync } from 'node:fs';
import { connect } from 'node:net';

writeFileSync(process.argv[2]!, `${process.pid}\n`);
let left = 3;
const once = () => { let done = false; return () => { if (!done && (done = true) && --left === 0) process.exit(0); }; };
setTimeout(() => process.exit(3), 3000);
const tcp = once();
connect(9, '192.0.2.1').on('error', tcp).on('connect', tcp);
const udp = once();
const u = createSocket('udp4');
u.send('x', 9, '192.0.2.2', () => { u.close(); udp(); });
const dns = new Resolver({ timeout: 500, tries: 1 });
dns.setServers(['192.0.2.3']);
dns.resolve4('canary.invalid', once());
