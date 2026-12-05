#!/bin/bash
# V1B-S8-T1 live block (design .handoff/s8-design.md, Codex; Claude review R1-R4; Codex first review r1 fixes 2/3/11).
# The OWNER runs this in their own terminal (unsandboxed), one agent at a time, with that disposable profile already
# signed in (Phase 0 profiles). Each start: guard snapshot -> receiver mode -> one prompt in the disposable profile under a
# deadline -> drain -> guard compare. A guard DIFF, a version change, a deadline or a runner refusal stops the block. On
# any exit (Ctrl-C too) the trap stops owned children, judges an interrupted start's guard, restores the profile config
# byte for byte, stops the receiver and checks for leftovers; rows are reduced only after a clean finish.
# Usage: bash spikes/s8-otlp/run.sh claude      then      bash spikes/s8-otlp/run.sh codex
set -euo pipefail
umask 077
agent="${1:-}"; slot=a
case "$agent" in claude|codex) ;; *) echo "usage: run.sh claude|codex" >&2; exit 2 ;; esac
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
raw="$repo/.cache/spike-results/s8/raw/$agent"
c() { node "$repo/spikes/s8-otlp/collect.ts" "$@"; }
guard() { node "$repo/spikes/shared/guard.ts" "$@"; }
ip="$repo/spikes/shared/in-profile.sh"
cap_blocks=8192 # ulimit -f blocks (bash: 1 KiB each): 8 MiB per file a start writes
ok="Reply with the single word OK."
tool="Read README.txt using a file-reading tool, then reply with the single word OK."
c init "$agent"
project="$(c project claude)" # r3-N1: created behind the collector's link checks
projdir="$project"
rpid=""; started=0; active=""; cur=(); finished=0
finish() {
  local rc=$? restored=0
  set +e
  node "$repo/spikes/shared/in-profile.ts" cleanup "$agent" "$slot" > /dev/null 2>&1
  if c waitsup "$agent" "$slot"; then
    if [ -n "$active" ]; then # interrupted inside a start: its guard is still compared and recorded
      if guard compare "s8-$agent-$active"; then c meta "$agent" "$active" "${cur[@]}" || rc=1
      else c meta "$agent" "$active" "${cur[0]}" DIFF "${cur[2]}" "${cur[3]}"; rc=1; fi
    fi
    c restore "$agent" "$slot" || restored=1
  else # r3-1: never restore while an owned process may still use the config; the backup stays
    echo "STOP: an owned agent process is still running, so the profile config was NOT restored (backup kept)." >&2
    echo "When it has exited, run: node spikes/s8-otlp/collect.ts restore $agent $slot   and tell Claude." >&2
    rc=1
  fi
  if [ -n "$rpid" ]; then kill "$rpid" 2> /dev/null; wait "$rpid" 2> /dev/null; fi
  if [ "$started" = 1 ]; then node "$repo/spikes/shared/in-profile.ts" block-end s8 > /dev/null 2>&1 || { echo "block-end found a leftover process: tell Claude" >&2; rc=1; }; fi
  if [ "$restored" != 0 ]; then echo "RESTORE FAILED: tell Claude, and do not send rows" >&2; rc=1; fi
  if [ "$rc" = 0 ] && [ "$finished" = 1 ]; then
    echo "== reduce (numberless rows; raw captures stay in .cache/spike-results/s8/raw)"
    c reduce || rc=1
    [ "$rc" = 0 ] && echo "DONE: send Claude the MATCH lines and the rows above."
  fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM
node "$repo/spikes/s8-otlp/receiver.ts" "$raw" &
rpid=$!
node "$repo/spikes/shared/in-profile.ts" block-start s8 > /dev/null
started=1
for _ in $(seq 50); do [ -f "$raw/endpoint.json" ] && break; sleep 0.2; done
grep -q '"port"' "$raw/endpoint.json" 2> /dev/null || { echo "STOP: the receiver did not start (all candidates busy or bind failed)" >&2; exit 1; }
c prepare "$agent" "$slot" base

# one <label> <mode> <failMs> <surface> <versions.log lines> <tty|log> <deadline s> <command...>
one() {
  local label=$1 mode=$2 fail=$3 surface=$4 n=$5 io=$6 limit=$7 code=0
  shift 7
  echo "== $label: guard snapshot"
  guard snapshot "s8-$agent-$label"
  c mode "$agent" "$label" "$mode" "$fail"
  active=$label; cur=("$surface" MATCH "$n" "$io")
  set +e
  # no capture pipe (r2-D2): the shell waits for the wrapper only, so a deadline is never held up by a child keeping output open.
  # r4-2: ulimit -f is a kernel cap on every file the start writes (its capture included), whatever the agent does while it
  # shuts down; a capture at the cap marks the start truncated below and stops the block.
  if [ "$io" = tty ]; then # interactive, kept on screen; script(1) keeps a private copy for config errors
    (ulimit -f "$cap_blocks"; cd "$project" && script -q "$raw/$label/agent.log" /usr/bin/perl -e 'alarm shift; exec @ARGV' "$limit" "$@"); code=$?
  else
    (ulimit -f "$cap_blocks"; cd "$project" && /usr/bin/perl -e 'alarm shift; exec @ARGV' "$limit" "$@") > "$raw/$label/agent.log" 2>&1; code=$?
  fi
  set -e
  c mark "$agent" "$label" exit "$code"
  [ "$(wc -c < "$raw/$label/agent.log")" -lt 8388608 ] || : > "$raw/$label/truncated" # at the cap: an overflow invalidates the start
  node "$repo/spikes/shared/in-profile.ts" cleanup "$agent" "$slot" > /dev/null 2>&1
  c waitsup "$agent" "$slot" || { echo "STOP: an owned agent process outlived cleanup. Tell Claude." >&2; exit 1; }
  echo "== $label: waiting for the drain window (up to 45 s)"
  c wait "$agent" "$label" 15000
  c mark "$agent" "$label" end
  echo "== $label: guard compare"
  active=""
  if guard compare "s8-$agent-$label"; then c meta "$agent" "$label" "$surface" MATCH "$n" "$io"
  else
    c meta "$agent" "$label" "$surface" DIFF "$n" "$io"
    echo "STOP: guard did not MATCH. Tell Claude the result line above; do not continue." >&2
    exit 1
  fi
  if [ -f "$raw/$label/truncated" ]; then echo "STOP: the start's capture passed its size limit. Tell Claude." >&2; exit 1; fi
  case "$code" in
    124) echo "STOP: the agent version changed during the start. Tell Claude." >&2; exit 1 ;;
    142) echo "STOP: the start passed its ${limit} s deadline (login screen, prompt or hang?). Tell Claude." >&2; exit 1 ;;
    3|125|126|127) echo "STOP: the profile runner refused or could not run the start. Tell Claude." >&2; exit 1 ;;
    153) echo "STOP: a file the start wrote reached the 8 MiB cap. Tell Claude." >&2; exit 1 ;;
  esac
}

if [ "$agent" = claude ]; then
  echo "Start 1 of 6 (hold): Claude opens with the prompt already sent. If it asks to trust the folder, press Enter."
  echo "After the reply (OK), leave Claude open. Type /exit at or after $(date -v+90S +%H:%M:%S)."
  one hold hold 0 claude-cli 1 tty 300 bash "$ip" --spike s8 claude "$slot" -- claude "$tool"
  c check claude hold || { echo "STOP: no telemetry arrived from start 1 (config not accepted?). No more prompts are spent. Tell Claude." >&2; exit 1; }
  echo "Starts 2-6 run on their own (about 4 minutes)."
  one quick quick 0 claude-cli 1 log 120 bash "$ip" --spike s8 claude "$slot" -- claude -p "$ok"
  one fail503 fail503 30000 claude-cli 1 log 120 bash "$ip" --spike s8 claude "$slot" -- claude -p "$ok"
  one fail400 fail400 30000 claude-cli 1 log 120 bash "$ip" --spike s8 claude "$slot" -- claude -p "$ok"
  one down down 30000 claude-cli 1 log 120 bash "$ip" --spike s8 claude "$slot" -- claude -p "$ok"
  c prepare claude "$slot" exporter
  one exporter exporter 0 claude-cli 1 log 120 bash "$ip" --spike s8 claude "$slot" -- claude -p "$ok"
else
  trust="projects.\"$projdir\".trust_level=\"trusted\""
  echo "Six Codex starts run on their own (about 5 minutes)."
  one hold hold 0 codex-exec 1 log 120 bash "$ip" --spike s8 codex "$slot" -- codex exec -c "$trust" "$tool"
  c check codex hold || { echo "STOP: no telemetry arrived from start 1 (config not accepted?). No more prompts are spent. Tell Claude." >&2; exit 1; }
  one quick quick 0 codex-exec 1 log 120 bash "$ip" --spike s8 codex "$slot" -- codex exec -c "$trust" "$ok"
  one fail503 fail503 30000 codex-exec 1 log 120 bash "$ip" --spike s8 codex "$slot" -- codex exec -c "$trust" "$ok"
  one fail400 fail400 30000 codex-exec 1 log 120 bash "$ip" --spike s8 codex "$slot" -- codex exec -c "$trust" "$ok"
  one down down 30000 codex-exec 1 log 120 bash "$ip" --spike s8 codex "$slot" -- codex exec -c "$trust" "$ok"
  # app-server: one OK turn through the S6 probe client (it is not the agent, so version probes bracket it; its
  # printed turnCompleted fact decides completion)
  one app-server quick 0 codex-app-server 2 log 180 bash -c 'bash "$1" --spike s8 codex "$3" -- codex --version > /dev/null && bash "$1" --spike s8 codex "$3" -- node "$2" basic && bash "$1" --spike s8 codex "$3" -- codex --version > /dev/null' _ "$ip" "$repo/spikes/s6/app-server-probe.ts" "$slot"
fi
finished=1
