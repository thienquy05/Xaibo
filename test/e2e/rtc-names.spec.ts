// XAIBO-PROD-797 gate evidence (V1D-T05e, L05d-F1; design review 3 and 6): a renderer RTCPeerConnection with STUN and TURN servers by
// name, a remote .local candidate, and dns-prefetch / preconnect links, under the Linux trace (decision E). With host-resolver-rules the
// network service resolves none of them: no lookup to the resolv.conf nameserver on :53. What may remain (L05d-F2, measured in V1D-T05d):
// Chromium's connect-only default-route probes to 8.8.8.8 and 2001:4860:4860::8888 (no data) and a constant mDNS query for ~NOTFOUND.
// Linux only: macOS has no per-destination trace in the E2E (its kill-on-attempt profile would end the run at the first probe).
import { readFileSync } from 'node:fs';
import { expect, test } from './fixtures.ts';
import type { Destination } from './trace.ts';

const PROBE = new Set(['8.8.8.8', '2001:4860:4860::8888']);
const allowed = (d: Destination) => (d.call === 'connect' && PROBE.has(d.addr)) || (d.addr === '224.0.0.251' && d.port === 5353);

test.skip(process.platform !== 'linux', 'needs the Linux trace (decision E)');

test('WebRTC by name: no DNS lookup leaves the app; only the connect-only route probes and the constant mDNS query remain', async ({ xaibo }) => {
  test.setTimeout(90_000);
  const run = await xaibo.launch({ expectAttempt: true });
  const page = await xaibo.window(run);
  const states = await page.evaluate(async () => {
    for (const rel of ['dns-prefetch', 'preconnect']) {
      const l = document.createElement('link'); l.rel = rel; l.href = 'https://xb-prefetch.example.invalid/'; document.head.append(l);
    }
    const ice = [{ urls: 'stun:xb-stun.example.invalid:3478' }, { urls: 'turn:xb-turn.example.invalid:3478?transport=tcp', username: 'u', credential: 'p' }];
    const a = new RTCPeerConnection({ iceServers: ice }), b = new RTCPeerConnection();
    a.createDataChannel('x');
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription!);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription!);
    await a.addIceCandidate({ candidate: 'candidate:1 1 udp 2122260223 xb-label-0123456789abcdef.local 54400 typ host', sdpMid: '0', sdpMLineIndex: 0 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 5_000)); // gathering, the TURN/STUN lookups and the mDNS resolution all start within this
    const s = [a.iceGatheringState, a.iceConnectionState];
    a.close(); b.close();
    return s;
  });
  await xaibo.quit(run);
  const found = (await xaibo.audit(run)).trace?.findings ?? [];
  test.info().annotations.push({ type: 'destinations', description: [...new Set(found.map((d) => `${d.call} ${d.addr}:${d.port}`))].join('; ') }, { type: 'ice', description: states.join(' ') });
  console.log('rtc-names destinations:', test.info().annotations.map((a) => `${a.type}=${a.description}`).join(' | '));
  // the mDNS sends' sizes (strace's return value): 27 bytes is the constant query for ~NOTFOUND; this label makes it 49 (measured: bare Electron without the rule, 32 lookups to the nameserver too)
  const mdns = readFileSync(run.trace!, 'utf8').split('\n').filter((l) => l.includes('htons(5353)')).map((l) => /= (\d+)$/.exec(l)?.[1]).filter((n) => n !== undefined).map(Number);
  console.log('rtc-names mdns bytes:', mdns.join(',') || 'none');
  expect(mdns.every((n) => n === 27)).toBe(true);
  expect(found.filter((d) => !allowed(d)).map((d) => `${d.call} ${d.addr}:${d.port}`)).toEqual([]);
});
