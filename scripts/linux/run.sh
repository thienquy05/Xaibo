#!/bin/sh
# V1D-L01 (v1-D Linux setup record, decision A): run a step on the Linux host (Docker, image scripts/linux/Dockerfile).
#   scripts/linux/run.sh image          build the image (network: apt, nodejs.org)
#   scripts/linux/run.sh deps           npm ci into the node_modules volume (network: npm registry, Electron download)
#   scripts/linux/run.sh <npm script>.. e.g. typecheck, lint, test, test:electron: run under --network none
#   scripts/linux/run.sh root-test <test files>  the same, as root with XB_UIDS=1001,1002 (V1D-T04a)
# The source goes in as a tar of the tracked and untracked-but-not-ignored files (never .git, node_modules, .cache, .handoff
# or anything git-ignored), extracted into a fresh --rm container; no host folder is mounted, so no real agent store is
# reachable. HOME is uid 1001's empty home from /etc/passwd (useradd's default; no home path is written here, privacy-scan flags them). Only node_modules persists, in the named volume.
# .git is never copied (its config can hold credentials): a bundle of the refs (objects only, no config) goes in with the
# tar and becomes a fresh .git with HEAD on the host's commit, so git-based checks (privacy-scan) see real objects.
# Docker needs the host daemon: run outside the command sandbox.
set -eu
IMAGE=xaibo-linux:26.10.0
NM=xaibo-linux-nm
cd "$(dirname "$0")/../.."
[ $# -ge 1 ] || { echo "usage: scripts/linux/run.sh image|deps|<npm script>..." >&2; exit 2; }

BUNDLE=.cache/linux-src.bundle
DROP="setpriv --reuid=1001 --regid=1001 --init-groups" # every step runs as uid 1001, except root-test
rnd() { od -An -N4 -tx1 /dev/urandom | tr -d ' \n'; }
files() { git ls-files -co --exclude-standard | while IFS= read -r f; do [ -e "$f" ] && printf '%s\n' "$f"; done; echo "$BUNDLE"; }
in_box() { # $1: docker network flag; the rest: the command run in /w after extraction
  net=$1; shift
  mkdir -p .cache && git bundle create -q "$BUNDLE" --all
  head=$(git rev-parse HEAD); branch=$(git symbolic-ref -q --short HEAD || true)
  files | COPYFILE_DISABLE=1 tar -c --no-mac-metadata -f - -T - \
    | docker run --rm -i --init --user root --hostname "h$(rnd)" $net -e XB_HEAD="$head" -e XB_BRANCH="$branch" \
        -e XB_UIDS="${XB_UIDS:-}" -v "$NM:/w/node_modules" "$IMAGE" $DROP sh -c '
      set -e; HOME=$(getent passwd "$(id -u)" | cut -d: -f6); export HOME
      tar -x -C /w --warning=no-unknown-keyword -f -; cd /w
      git init -q; git fetch -q --update-head-ok '"$BUNDLE"' "+refs/*:refs/*"; rm '"$BUNDLE"'
      if [ -n "$XB_BRANCH" ]; then git symbolic-ref HEAD "refs/heads/$XB_BRANCH"; else git update-ref --no-deref HEAD "$XB_HEAD"; fi
      git reset -q; exec "$@"' sh "$@"
  rm -f "$BUNDLE"
}

case $1 in
  image) docker build -t "$IMAGE" scripts/linux ;;
  # npm 11 skips install scripts that allowScripts does not cover (node-pty, electron): run the two this repo needs explicitly.
  # node-pty has no linux prebuild: node-gyp builds it from the official headers (npm_config_nodedir, offline).
  sh) in_box "--network none" sh -c "$2" ;; # ad hoc probe: run.sh sh '<command>'
  # V1D-T04a: tests that need root to act as two uids (second-uid socket, root-owned git); everything else stays uid 1001
  root-test) shift; DROP="env GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/w" XB_UIDS=1001,1002 in_box "--network none" node --import ./test/helpers/tmp-root.ts --test "$@" ;;
  deps) in_box "" sh -c 'npm ci && (cd node_modules/node-pty && node /opt/node/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js rebuild) && node node_modules/electron/install.js' ;;
  *) in_box "--network none" npm run "$@" ;;
esac
