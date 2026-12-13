# Xaibo on Linux (v1-D, unsigned build)

What the unsigned Linux build needs and does, and what is not verified yet. Measured in the Linux container (Ubuntu image, Docker on
Apple silicon, linux/arm64; x64 under emulation), plan v1-D "Linux setup record". Items not measured are marked.

## What ships

- One AppImage per architecture (`npm run dist:linux` -> `release/Xaibo-<version>.AppImage`), unsigned, with no auto-updater.
- The data dir is `${XDG_CONFIG_HOME:-~/.config}/Xaibo`, created 0700 (test `linux-sandbox.spec`).

## Requirements

- **Chromium sandbox: unprivileged user namespaces.** Xaibo never starts without the Chromium sandbox. When it would run without it
  (`--no-sandbox`, `ELECTRON_DISABLE_SANDBOX`, or user namespaces refused), it exits and prints on stderr:
  `xaibo: refusing to start without the Chromium sandbox (Linux needs unprivileged user namespaces)`.
  Measured: Docker's default seccomp profile refuses user namespaces, and Xaibo refuses to start there.
  Not measured on a desktop host: Ubuntu 23.10 and later restrict unprivileged user namespaces through AppArmor, which can refuse them
  for an AppImage. Allow them for Xaibo (an AppArmor profile for the AppImage), not by turning the restriction off system-wide.
- **FUSE for the AppImage.** An AppImage mounts itself with FUSE. Without FUSE, extract it and start the extracted binary:
  `./Xaibo-<version>.AppImage --appimage-extract`, then `squashfs-root/xaibo`. (Under x64 emulation `--appimage-extract` exited 2, L05c-F3;
  not seen on arm64.)
- **A refused desktop launch shows nothing.** The refusal goes to stderr only. If Xaibo does not open from a desktop launcher, start it
  from a terminal to see why.

## Behaviour that differs from macOS

- **External terminal.** Launch opens `x-terminal-emulator`. Without one, external launch shows "Unavailable: no terminal found" and
  the embedded terminal stays available. Not measured: a live launch into a real GUI terminal (headless container, L04b-F3).
- **Missions.** Unavailable on Linux: check containment is Seatbelt-only (decision D). Settings -> Mission setup says
  "Unavailable on Linux: no check containment", and no containment check is offered.
- **Zero network.** As on macOS. Measured under the Linux trace (decision E): no non-loopback attempt in the full E2E, S10 and helper
  audits. WebRTC is locked down (`disable_non_proxied_udp`, a loopback dead-end proxy) and the network service resolves no names
  (`--host-resolver-rules`, XAIBO-PROD-797): with STUN/TURN servers by name and a `.local` candidate, no lookup reaches the nameserver
  (`rtc-names.spec` under `scripts/linux/run.sh e2e-net`; bare Electron without the rule: 32 lookups and a 49-byte mDNS query carrying the label).

## Limits (for the gate record)

- WebRTC (L05d-F1, L05d-F2): Chromium's connect-only default-route probes (8.8.8.8 and 2001:4860:4860::8888, no data) and a constant
  27-byte mDNS query for `~NOTFOUND` (no label) remain. The policy is enforced in the renderer, so a renderer running native code can
  still ask for UDP sockets (TCP still goes through the proxy). Only the default session is proxied (the app creates no other).
- Trace (L05a-F4, L05b-F3): DNS through an nss module over a Unix socket (nscd, systemd-resolved) is not counted (neither runs in the
  image); another thread can rewrite an address after strace reads it, so `--network none` stays the enforcement and the trace the
  detection; listening sockets are not traced (as macOS checks outbound only); processes started outside the tree (D-Bus activation) are out
  of scope; the IPv6-probe and WebRTC exceptions are sound only under `--network none`.
- Full disk: the disk-full E2E runs on Linux on a 32 MiB tmpfs volume that `scripts/linux/run.sh e2e` gives the container (L05a-F2, V1D-T05e).
  helper-audit `enospc` and perf `m16 enospc` stay macOS-only (L05b-F2): their full volume must hold the helper's own data dir, which
  those tools create elsewhere; ENOSPC handling is covered off macOS by unit and integration fault injection.
- Not measured on real hardware: memory (M4, M5) and M3 list latency (L05c-F1, L05c-F2, non-binding on the VM), and the traced x64 E2E
  (L05c-F3: needs a real x64 host or the CI runner).
