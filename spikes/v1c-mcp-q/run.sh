#!/bin/bash
# V1C SG block (record H r5; D-C-06, D-C-07). The OWNER runs this in their own terminal (unsandboxed), one part at a time, with that
# disposable profile signed in (Phase 0 profiles, ~/.xaibo-spike-profiles) and every session of that agent closed.
#   bash spikes/v1c-mcp-q/run.sh codex     Part Q: Codex MCP check (1 prompt, zero-token CLI reads, audited direct-client start A)
#   bash spikes/v1c-mcp-q/run.sh claude    Part C1: Claude CLI primitive qualification (0 prompts; 1 optional, asked y/N)
#   bash spikes/v1c-mcp-q/run.sh recover   after a run that was killed or stopped before its own cleanup finished
# The EXIT trap is set before anything changes: it stops owned processes, waits for them fail-closed, then block.ts finish measures the
# production removal if it was not measured, restores anything still differing (emergency: no pass), compares every journaled guard
# label and clears the run. A guard DIFF, a version change, a deadline, a cwd mismatch or a runner refusal stops the block.
set -euo pipefail
umask 077
part="${1:-}"
case "$part" in codex|claude|recover) ;; *) echo "usage: run.sh codex|claude|recover" >&2; exit 2 ;; esac
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
b() { node "$repo/spikes/v1c-mcp-q/block.ts" "$@"; }
ip=("$repo/spikes/shared/in-profile.sh" --spike v1c-mcp-q)
raw="$repo/.cache/spike-results/v1c-mcp-q/raw"
proj="$repo/.cache/spike-projects/v1c-mcp-q"
cap_blocks=8192 # ulimit -f (1 KiB blocks): 8 MiB per file a start writes
wait_owned() { # in-profile cleanup, then a fail-closed wait on the recorded supervisors (pid + start time)
  node "$repo/spikes/shared/in-profile.ts" cleanup "$1" a > /dev/null 2>&1 || true
  node "$repo/spikes/s8-otlp/collect.ts" waitsup "$1" a
}
nularr() { argv=(); local x_; while IFS= read -r -d '' x_; do argv+=("$x_"); done < <("$@"); } # bash 3.2: no mapfile -d
stop() { echo "STOP: $1 Tell Claude." >&2; exit 1; }
judge() { # the exit code of one in-profile call
  case "$1" in
    99) stop "the start did not run in its expected folder (cwd check)." ;;
    142) stop "a call passed its deadline (login screen, prompt or hang?)." ;;
    3|124|125|126|127) stop "the profile runner refused or could not run a call (code $1)." ;;
    153) stop "a file a call wrote reached the 8 MiB cap." ;;
  esac
}

if [ "$part" = recover ]; then
  active="$(b active)"
  [ -n "$active" ] || { echo "nothing to recover"; exit 0; }
  wait_owned "$active" || stop "an owned $active process is still running; let it exit, then run recover again."
  if b recover; then echo "RECOVERED: every changed file matched its recorded original again; this run gives no rows."; else stop "recover did not finish; do not delete the raw dir."; fi
  exit 0
fi

started=0; finished=0; spid=""
finish() {
  local rc=$?
  set +e
  if [ -n "$spid" ]; then kill "$spid" 2> /dev/null; wait "$spid" 2> /dev/null; fi
  if [ "$started" = 1 ]; then
    if wait_owned "$part"; then b finish || { echo "FINISH: a guard did not MATCH or a restore failed: tell Claude, do not send rows" >&2; rc=1; }
    else echo "STOP: an owned agent process is still running, so nothing was restored. When it has exited run: bash spikes/v1c-mcp-q/run.sh recover" >&2; rc=1; fi
    node "$repo/spikes/shared/in-profile.ts" block-end v1c-mcp-q > /dev/null 2>&1 || { echo "block-end found a leftover process: tell Claude" >&2; rc=1; }
  fi
  if [ "$rc" = 0 ] && [ "$finished" = 1 ]; then
    echo "== reduce (numberless rows; raw captures stay in .cache/spike-results/v1c-mcp-q/raw)"
    b reduce || rc=1
    [ "$rc" = 0 ] && echo "DONE: send Claude the MATCH lines and the rows above."
  fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM
[ -z "$(b active)" ] || { echo "an earlier run did not finish: run  bash spikes/v1c-mcp-q/run.sh recover  first" >&2; exit 4; }
node "$repo/spikes/shared/in-profile.ts" block-start v1c-mcp-q > /dev/null
started=1
b init "$part"

if [ "$part" = codex ]; then
  "${ip[@]}" codex a -- codex --version > /dev/null
  b version codex pre
  b snap-guard q-codex-p
  echo "== install through the production codex-mcp route (explicit verified list in the spike only)"
  b q-install
  echo "== parse check (no model call)"
  set +e
  "${ip[@]}" codex a -- codex mcp get xaibo --json > "$raw/codex/parse.out" 2> /dev/null; pc=$?
  if [ "$pc" = 0 ]; then "${ip[@]}" codex a -- codex --strict-config mcp list --json > /dev/null 2>&1; pc=$?; fi
  set -e
  judge "$pc"
  b q-parse "$pc"
  echo "== start P: one prompt (deadline 120 s, no typing)"
  nularr b q-argv
  node "$repo/spikes/v1c-mcp-q/block.ts" lsof 150 & # node itself, not the b() function: kill must reach the sampler
  spid=$!
  set +e
  (ulimit -f "$cap_blocks"; cd "$proj" && /usr/bin/perl -e 'alarm shift; exec @ARGV' 120 "${ip[@]}" codex a -- "${argv[@]}") > "$raw/codex/p.jsonl" 2> "$raw/codex/p.err"; code=$?
  set -e
  kill "$spid" 2> /dev/null || true; wait "$spid" 2> /dev/null || true; spid=""
  [ "$(wc -c < "$raw/codex/p.jsonl")" -lt 8388608 ] || : > "$raw/codex/p.jsonl.truncated"
  wait_owned codex || stop "an owned agent process outlived cleanup."
  judge "$code"
  "${ip[@]}" codex a -- codex --version > /dev/null
  b version codex post
  echo "== production removal (revoke first), measured before anything else"
  b q-remove
  b guard-compare q-codex-p || stop "guard did not MATCH after start P."
  b snap-guard q-codex-a
  echo "== audited start A: the deployed helper under one combined profile, driven directly (no agent, no prompt)"
  b q-audit
  b guard-compare q-codex-a || stop "guard did not MATCH after start A."
  b done codex
  finished=1
  exit 0
fi

claude_bin="$(command -v claude)" || { echo "claude is not on PATH" >&2; exit 2; }
claude_bin="$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$claude_bin")" # no realpath(1) on this macOS
node_bin="$(command -v node)"
cli="$raw/claude/data/integrations/cli-home"
"${ip[@]}" claude a -- claude --version > /dev/null
b version claude pre
b snap-guard c1-claude
controls() { # TCP and DNS positive controls under the same combined profile (in-profile deny rules + audit network rules)
  local k x
  for k in tcp dns; do
    set +e; "${ip[@]}" --audit-net claude a -- "$node_bin" "$repo/spikes/s10/control.ts" "$k" > /dev/null 2>&1; x=$?; set -e
    b control "$1" "$k" "$x"
  done
}
c1() { # <add|remove|prompt> <capture name>: one claude call; add/remove run audited in the production CLI environment
  local dir="$cli" audit=(--audit-net)
  if [ "$1" = prompt ]; then dir="$proj"; audit=(); fi
  nularr b c1-argv "$1" "$claude_bin"
  set +e
  (ulimit -f "$cap_blocks"; cd "$dir" && /usr/bin/perl -e 'alarm shift; exec @ARGV' 120 "${ip[@]}" ${audit[@]+"${audit[@]}"} claude a -- "${argv[@]}") > "$raw/claude/$2.out" 2> "$raw/claude/$2.err"; x=$?
  set -e
  wait_owned claude || stop "an owned agent process outlived cleanup."
  judge "$x"
}
controls before
set +e; "${ip[@]}" --audit-net claude a -- "$claude_bin" --version > /dev/null 2>&1; q=$?; set -e
b control before quiet "$q"
echo "== C1 add / remove (user scope, audited, production CLI environment)"
c1 add add; b op add "$x" s0
c1 remove remove; b op remove "$x" add
b restore-s0
echo "== C1-F foreign entry (from the init state)"
if b seed foreign; then c1 add foreign; b op foreign "$x" f0; else echo "C1-F not run (no single file to seed)"; fi
b restore-s0
echo "== C1-X changed entry (from the init state)"
c1 add add2; b op add2 "$x" s0
if b seed change; then c1 remove changed; b op changed "$x" x0; else echo "C1-X not run (no single file to seed)"; fi
b restore-s0
controls after
read -r -p "Run the optional start C1-A (one prompt on claude-a)? [y/N] " yn
if [ "${yn:-N}" = y ]; then
  c1 add optadd; b op optadd "$x" s0
  c1 prompt a
  [ "$(wc -c < "$raw/claude/a.out")" -lt 8388608 ] || : > "$raw/claude/a.out.truncated"
  b step optional
  c1 remove optremove; b op optremove "$x" optadd
  b restore-s0
fi
"${ip[@]}" claude a -- claude --version > /dev/null
b version claude post
b guard-compare c1-claude || stop "guard did not MATCH after C1."
b done claude
finished=1
