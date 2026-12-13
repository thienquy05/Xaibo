#!/bin/sh
# V1D-L01 (v1-D Linux setup record, decision A): run a step on the Linux host (Docker, image scripts/linux/Dockerfile).
#   scripts/linux/run.sh image          build the image (network: apt, nodejs.org)
#   scripts/linux/run.sh deps           npm ci into the node_modules volume (network: npm registry, Electron download)
#   scripts/linux/run.sh <npm script>.. e.g. typecheck, lint, test, test:electron: run under --network none
#   scripts/linux/run.sh root-test <test files>  the same, as root with XB_UIDS=1001,1002 (V1D-T04a)
#   scripts/linux/run.sh e2e <spec files>       V1D-T04c: dist:linux, then those Playwright specs under xvfb
#   scripts/linux/run.sh e2e-net <spec files>   V1D-T05e: as e2e, with a dummy interface (no default route) inside --network none, so WebRTC gathers
#                                         candidates while nothing can leave (rtc-names.spec); NET_ADMIN only as root, before the drop
#   scripts/linux/run.sh s2                     V1D-T04c: the S2 PTY checklist on Linux (headless)
#   scripts/linux/run.sh audit <script> [args]  V1D-T05b: dist:linux, then node scripts/<script>.ts (gate-audit, helper-audit) under xvfb
#   scripts/linux/run.sh perf <corpora|-> '<perf args>'..  V1D-T05c: dist:linux, the seed-1 corpora (comma list: t1,t1mix,ec15,tp), then each
#                                         argument string as npm run perf -- <args> under xvfb (untraced, non-binding)
# The source goes in as a tar of the tracked and untracked-but-not-ignored files (never .git, node_modules, .cache, .handoff
# or anything git-ignored), extracted into a fresh --rm container; no host folder is mounted, so no real agent store is
# reachable. HOME is uid 1001's empty home from /etc/passwd (useradd's default; no home path is written here, privacy-scan flags them). Only node_modules persists, in the named volume.
# .git is never copied (its config can hold credentials): a bundle of the refs (objects only, no config) goes in with the
# tar and becomes a fresh .git with HEAD on the host's commit, so git-based checks (privacy-scan) see real objects.
# Docker needs the host daemon: run outside the command sandbox.
set -eu
# V1D-T05c (decision B): XB_ARCH=amd64 builds and runs the x64 image under Docker's emulation, with its own image and node_modules volume
case ${XB_ARCH:-} in '') PLAT= ;; amd64) PLAT="--platform linux/amd64" ;; *) echo "run.sh: XB_ARCH is empty or amd64" >&2; exit 2 ;; esac
IMAGE=xaibo-linux${XB_ARCH:+-$XB_ARCH}:26.10.0
NM=xaibo-linux-nm${XB_ARCH:+-$XB_ARCH}
cd "$(dirname "$0")/../.."
[ $# -ge 1 ] || { echo "usage: scripts/linux/run.sh image|deps|<npm script>..." >&2; exit 2; }

BUNDLE=.cache/linux-src.bundle
# every step runs as uid 1001, except root-test. V1D-T04c (decision F): Docker's default seccomp profile refuses unprivileged user
# namespaces, which Chromium's sandbox needs; with SYS_ADMIN added to the container that profile allows them, and the drop clears
# every capability set of uid 1001 (bounding and inheritable too), so the tests hold no capability at all (measured: all sets 0).
DROP="setpriv --reuid=1001 --regid=1001 --init-groups --bounding-set=-all --inh-caps=-all --no-new-privs"
# V1D-T05e (L05a-F2): the E2E steps get two 32 MiB tmpfs volumes of uid 1001's own (Docker --tmpfs: no capability), for disk-full.spec
VOLS=""
E2E_VOLS="--tmpfs /xb-vol/0:rw,exec,size=32m,uid=1001,gid=1001,mode=0700 --tmpfs /xb-vol/1:rw,exec,size=32m,uid=1001,gid=1001,mode=0700"
CAPS="" # design review R3: SYS_ADMIN only for the steps that start Chromium (e2e, s2); each dropped step checks it holds nothing
rnd() { od -An -N4 -tx1 /dev/urandom | tr -d ' \n'; }
files() { git ls-files -co --exclude-standard | while IFS= read -r f; do [ -e "$f" ] && printf '%s\n' "$f"; done; echo "$BUNDLE"; }
in_box() { # $1: docker network flag; the rest: the command run in /w after extraction
  net=$1; shift
  mkdir -p .cache && git bundle create -q "$BUNDLE" --all
  head=$(git rev-parse HEAD); branch=$(git symbolic-ref -q --short HEAD || true)
  files | COPYFILE_DISABLE=1 tar -c --no-mac-metadata -f - -T - \
    | docker run --rm -i --init $PLAT --user root --hostname "h$(rnd)" $net $CAPS -e XB_HEAD="$head" -e XB_BRANCH="$branch" \
        -e ELECTRON_BUILDER_CACHE=/w/node_modules/.cache/electron-builder -e XAIBO_SEA_NODE=/opt/node/bin/node \
        -e XB_UIDS="${XB_UIDS:-}" -e XB_DUMMY="${XB_DUMMY:-}" $VOLS -v "$NM:/w/node_modules" "$IMAGE" sh -c '[ -z "$XB_DUMMY" ] || { ip link add d0 type dummy && ip addr add 10.99.0.2/24 dev d0 && ip -6 addr add fd00:99::2/64 dev d0 nodad && ip link set d0 up; } && exec "$@"' sh $DROP sh -c '
      set -e; HOME=$(getent passwd "$(id -u)" | cut -d: -f6); export HOME
      [ "$(id -u)" = 0 ] || { grep -q "^CapBnd:[[:space:]]*0*$" /proc/self/status && grep -q "^NoNewPrivs:[[:space:]]*1$" /proc/self/status; } || { echo "run.sh: capabilities left" >&2; exit 97; }
      tar -x -C /w --warning=no-unknown-keyword -f -; cd /w
      git init -q; git fetch -q --update-head-ok '"$BUNDLE"' "+refs/*:refs/*"; rm '"$BUNDLE"'
      if [ -n "$XB_BRANCH" ]; then git symbolic-ref HEAD "refs/heads/$XB_BRANCH"; else git update-ref --no-deref HEAD "$XB_HEAD"; fi
      git reset -q; exec "$@"' sh "$@"
  rm -f "$BUNDLE"
}

case $1 in
  image) docker build $PLAT -t "$IMAGE" scripts/linux ;;
  # npm 11 skips install scripts that allowScripts does not cover (node-pty, electron): run the two this repo needs explicitly.
  # node-pty has no linux prebuild: node-gyp builds it from the official headers (npm_config_nodedir, offline).
  sh) in_box "--network none" sh -c "$2" ;; # ad hoc probe: run.sh sh '<command>'
  # V1D-T04a: tests that need root to act as two uids (second-uid socket, root-owned git); everything else stays uid 1001
  root-test) shift; CAPS=""; DROP="env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/w" XB_UIDS=1001,1002 in_box "--network none" node --import ./test/helpers/tmp-root.ts --test "$@" ;;
  # V1D-T04c: also electron-builder's AppImage toolset (its own download, sha256 pinned in app-builder-lib) into the volume's cache
  deps) in_box "" sh -c 'npm ci && (cd node_modules/node-pty && node /opt/node/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js rebuild) && node node_modules/electron/install.js && node -e "const { Arch } = require(\"builder-util\"); require(\"app-builder-lib/out/toolsets/linux.js\").getAppImageTools(require(\"./electron-builder.json\").toolsets.appimage, Arch[process.arch]).then(() => {}, (e) => { console.error(e.message); process.exit(1); })"' ;;
  # V1D-T04c: Electron needs a display: xvfb-run; Playwright launches pass chromiumSandbox: true (the app refuses --no-sandbox)
  # V1D-T05a (L04a-F3): a private 0700 TMPDIR (dev/E2E builds refuse the shared /tmp as a disposable root); no spec files = the full suite
  e2e) shift; CAPS="--cap-add SYS_ADMIN"; VOLS="$E2E_VOLS"; in_box "--network none" sh -c 'TMPDIR=$(mktemp -d) && export TMPDIR && npm run dist:linux && xvfb-run -a npx playwright test -c test/e2e/playwright.config.ts "$@"' sh "$@" ;;
  e2e-net) shift; CAPS="--cap-add SYS_ADMIN --cap-add NET_ADMIN"; XB_DUMMY=1; VOLS="$E2E_VOLS"; in_box "--network none" sh -c 'TMPDIR=$(mktemp -d) && export TMPDIR && npm run dist:linux && xvfb-run -a npx playwright test -c test/e2e/playwright.config.ts "$@"' sh "$@" ;;
  # V1D-T05b: the S10-style audits on the packaged app through the T05a tracer (Chromium needs SYS_ADMIN, as e2e); aggregates on stdout
  # (review 12): a fixed list of scripts; SYS_ADMIN only for gate-audit, which starts Chromium
  audit) shift; case ${1:-} in gate-audit) CAPS="--cap-add SYS_ADMIN" ;; helper-audit) ;; *) echo "usage: scripts/linux/run.sh audit gate-audit|helper-audit [args]" >&2; exit 2 ;; esac
    in_box "--network none" sh -c 'TMPDIR=$(mktemp -d) && export TMPDIR && npm run dist:linux && s=$1 && shift && xvfb-run -a node "scripts/$s.ts" "$@"' sh "$@" ;;
  # V1D-T05c: perf on the packaged app, untraced (strace would distort the timings; M6 is the traced E2E and audits), Chromium needs
  # SYS_ADMIN (as e2e); a fixed 1280x800x24 screen; a miss or failure in one argument string does not stop the next; aggregates on stdout
  perf) shift; [ $# -ge 2 ] || { echo "usage: scripts/linux/run.sh perf <corpora|-> '<perf args>'..." >&2; exit 2; }; CAPS="--cap-add SYS_ADMIN"
    in_box "--network none" sh -c 'TMPDIR=$(mktemp -d) && export TMPDIR && npm run dist:linux > "$TMPDIR/dist.log" 2>&1 || { tail -40 "$TMPDIR/dist.log"; exit 1; }
      c=$1; shift; for k in $(echo "$c" | tr , " "); do [ "$k" = - ] || node scripts/gen-perf-corpus.ts --seed 1 --case "$k" > /dev/null || exit 1; done
      for a in "$@"; do echo "=== perf $a"; xvfb-run -a -s "-screen 0 1280x800x24" npm run -s perf -- $a; echo "=== exit $? ($a)"; done' sh "$@" ;;
  # V1D-T04c: the S2 checklist (spikes/s2-pty) on Linux, headless, with the Chromium sandbox on
  s2) CAPS="--cap-add SYS_ADMIN"; in_box "--network none" sh -c 'sh spikes/s2-pty/build.sh && xvfb-run -a node --test spikes/s2-pty/s2.unsandboxed-test.ts' ;;
  *) in_box "--network none" npm run "$@" ;;
esac
