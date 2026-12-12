#!/bin/sh
# S2 spike build: compile spikes, package XaiboS2 (dir target, unsigned, then ad-hoc signed), caches in .cache/.
# S2_HELPER_FIX=0 skips the spawn-helper executable-bit fix to reproduce the as-installed result.
set -eu
cd "$(dirname "$0")/../.."
npm run spike:build
export electron_config_cache="$PWD/.cache/electron" ELECTRON_CACHE="$PWD/.cache/electron" ELECTRON_BUILDER_CACHE="${ELECTRON_BUILDER_CACHE:-$PWD/.cache/electron-builder}"
# V1D-T04c: S2 on Linux (headless, in the scripts/linux container): unpacked dir, node-pty built from source, no signing
if [ "$(uname)" = Linux ]; then exec node_modules/.bin/electron-builder --linux dir --config spikes/s2-pty/electron-builder.json; fi
node_modules/.bin/electron-builder --mac dir --config spikes/s2-pty/electron-builder.json
APP=dist/spike-s2/mac-arm64/XaiboS2.app
H="$APP/Contents/Resources/app.asar.unpacked/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper"
ls -l "$H"
if [ "${S2_HELPER_FIX:-1}" = 1 ]; then chmod 755 "$H"; fi
codesign --force --deep --sign - "$APP"
