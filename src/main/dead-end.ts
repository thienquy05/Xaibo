// XAIBO-PROD-794 (V1D-T05d, L05b-F1): the loopback dead end WebRTC's TCP is proxied to (policy.ts proxyConfig). The only main module
// that may import node:net, and only its server API by name (eslint.config.js DEAD_END_MODULE): it listens, never connects.
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

/** A TCP listener on 127.0.0.1 that closes every connection unread: the only proxy WebRTC's TCP may use. Resolves its bound port and
 *  address; rejects when it cannot listen (the caller fails closed). Unref'd; a permanent error handler so an accept error (EMFILE) cannot
 *  crash main. `port` is 0 (any free port) except in tests. */
export function deadEndProxy(port = 0): Promise<{ port: number; address: string }> {
  return new Promise((resolve, reject) => {
    const srv = createServer((s) => s.destroy());
    srv.once('error', reject);
    srv.listen({ host: '127.0.0.1', port }, () => {
      srv.off('error', reject).on('error', () => {}).unref();
      const a = srv.address() as AddressInfo;
      resolve({ port: a.port, address: a.address });
    });
  });
}
