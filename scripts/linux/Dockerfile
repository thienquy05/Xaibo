# V1D-L01 (v1-D Linux setup record, decision A): the Linux host for v1-D. Every OS package lives only in this disposable
# image, never on the host. Node is the official build (same version as the SEA runtime, D-P0-21), checksum-verified
# against nodejs.org SHASUMS256. Built and run by scripts/linux/run.sh; the build context is this folder only.
FROM ubuntu:24.04
# iproute2 (owner 2026-12-12, V1D-T05d WebRTC probe): a dummy interface inside the --network none namespace, so WebRTC gathers candidates
# while nothing can leave (the dummy device drops every packet; the namespace has no other link).

RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils git build-essential python3 procps strace iproute2 xvfb xauth dbus \
      libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libxss1 libxtst6 libnotify4 libsecret-1-0 libatk-bridge2.0-0t64 \
      libdrm2 libxkbcommon0 libcups2t64 libxrandr2 libxcomposite1 libxdamage1 \
 && rm -rf /var/lib/apt/lists/*

ARG NODE_VERSION=26.10.0
RUN set -eu; \
    case "$(dpkg --print-architecture)" in amd64) a=x64 ;; arm64) a=arm64 ;; *) echo "unsupported arch" >&2; exit 1 ;; esac; \
    f="node-v${NODE_VERSION}-linux-${a}.tar.xz"; cd /tmp; \
    curl -fsSLO "https://nodejs.org/dist/v${NODE_VERSION}/${f}"; \
    curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt" | grep "  ${f}$" | sha256sum -c -; \
    mkdir /opt/node; tar -xJf "${f}" -C /opt/node --strip-components=1; rm "${f}"
# npm_config_nodedir: node-gyp (node-pty has no linux prebuild) takes the headers from the official build, no download.
ENV PATH=/opt/node/bin:$PATH npm_config_nodedir=/opt/node

# Two plain users, uid 1001 (tests run as it) and uid 1002 (the second uid for the private socket and folder
# checks, V1D-T04a). Their names are random per image: privacy-scan flags the current username and hostname anywhere in
# the repo, so a fixed name written here would flag this very file. run.sh starts as root under --init (tini, a root PID 1
# that reaps orphans, as on a real host) and drops to uid 1001 with setpriv.
RUN rnd() { od -An -N4 -tx1 /dev/urandom | tr -d ' \n'; }; \
    useradd -m -u 1001 "t$(rnd)" && useradd -m -u 1002 "o$(rnd)" \
 && mkdir -p /w/node_modules && chown -R 1001:1001 /w
WORKDIR /w
