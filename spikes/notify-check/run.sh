#!/bin/bash
# O-T06-1 notify live check (V1B-T06, D-B-12; owner choice "Live check first", 2026-12-06). The OWNER runs this in their own
# terminal (unsandboxed) with the disposable codex-a profile signed in (Phase 0). guard snapshot -> block start -> the profile's
# root notify set to spikes/notify-check/recorder.mjs -> start 1: one `codex exec` prompt -> only if exec recorded no notify, start
# 2: the same prompt in the TUI (type /exit after the reply) -> on any exit (Ctrl-C too) the trap restores the profile config byte for
# byte (after every owned Codex process has exited), compares the guard and ends the block; ROW lines (key names, enums and booleans
# only) after a clean finish. At most 2 prompts; any failed start stops the block.
# Usage: bash spikes/notify-check/run.sh
set -euo pipefail
umask 077
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
n() { node "$repo/spikes/notify-check/notify.ts" "$@"; }
guard() { node "$repo/spikes/shared/guard.ts" "$@"; }
ipts() { node "$repo/spikes/shared/in-profile.ts" "$@"; }
ip="$repo/spikes/shared/in-profile.sh"
raw="$repo/.cache/spike-results/notify-check/raw"
ok="Reply with the single word OK."
snap=0; started=0; prepared=0; finished=0
finish() {
  local rc=$?
  trap '' INT TERM # review 4: a second Ctrl-C never cuts the restore short
  set +e
  ipts cleanup codex a > /dev/null 2>&1
  if [ "$prepared" = 1 ]; then
    # review 1 (S8 r3-1): never restore while an owned Codex process may still rewrite the config; the backup stays
    if node "$repo/spikes/s8-otlp/collect.ts" waitsup codex a; then n restore || { echo "RESTORE FAILED: tell Claude, and do not send rows" >&2; rc=1; }
    else echo "STOP: an owned Codex process is still running, so the profile config was NOT restored (backup kept). Tell Claude." >&2; rc=1; fi
  fi
  if [ "$snap" = 1 ]; then guard compare notify-check-codex || { echo "STOP: guard did not MATCH. Tell Claude the line above." >&2; rc=1; }; fi
  if [ "$started" = 1 ]; then ipts block-end notify-check > /dev/null 2>&1 || { echo "block-end found a leftover process: tell Claude" >&2; rc=1; }; fi
  if [ "$rc" = 0 ] && [ "$finished" = 1 ]; then n reduce || rc=1; [ "$rc" = 0 ] && echo "DONE: send Claude the MATCH line and the ROW lines above."; fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM
mkdir -p "$raw"; rm -f "$raw/notify.jsonl" "$raw/label.txt"
project="$(n project)"
trust="projects.\"$project\".trust_level=\"trusted\""
guard snapshot notify-check-codex; snap=1
ipts block-start notify-check > /dev/null; started=1
prepared=1; n prepare # review 3: flagged first (restore without a backup is a no-op)

# one <label> <deadline s> <tty|log> <codex args...>: one prompt through the runner, then cleanup and a 5 s window for a late notify
one() {
  local label=$1 limit=$2 io=$3 code=0
  shift 3
  n label "$label"
  set +e
  if [ "$io" = tty ]; then (cd "$project" && /usr/bin/perl -e 'alarm shift; exec @ARGV' "$limit" bash "$ip" --spike notify-check codex a -- codex "$@"); code=$?
  else (cd "$project" && /usr/bin/perl -e 'alarm shift; exec @ARGV' "$limit" bash "$ip" --spike notify-check codex a -- codex "$@") > "$raw/$label.log" 2>&1; code=$?; fi
  set -e
  ipts cleanup codex a > /dev/null 2>&1 || true
  sleep 5
  echo "== $label: exit $code, notify calls recorded: $(n count "$label")"
  case "$code" in
    124) echo "STOP: the Codex version changed during the start. Tell Claude." >&2; exit 1 ;;
    142) echo "STOP: the start passed its ${limit} s deadline (login screen or hang?). Tell Claude." >&2; exit 1 ;;
    3|125|126|127) echo "STOP: the profile runner refused or could not run the start. Tell Claude." >&2; exit 1 ;;
    0) ;;
    *) echo "STOP: the start exited $code (Ctrl-C, sign-in or another error). No further prompt is spent. Tell Claude." >&2; exit 1 ;; # review 2
  esac
}

echo "Start 1 of at most 2: codex exec (runs on its own, up to 2 minutes)."
one exec 120 log exec -c "$trust" "$ok"
if [ "$(n count exec)" = 0 ]; then
  echo "exec ran no notify. Start 2: Codex opens with the prompt already sent. If it asks whether to trust the folder, answer yes."
  echo "After the reply (OK), type /exit. Do not type anything else."
  one tui 300 tty --no-daemon -c "$trust" "$ok"
fi
finished=1
