#!/bin/bash
# V1C SG block (record H r5; D-C-06, D-C-07). The OWNER runs this in their own terminal (unsandboxed), one part at a time, with that
# disposable profile signed in (Phase 0 profiles, ~/.xaibo-spike-profiles) and every session of that agent closed.
#   bash spikes/v1c-mcp-q/run.sh codex     Part Q: Codex MCP check (1 prompt, zero-token CLI reads, audited direct-client start A)
#   bash spikes/v1c-mcp-q/run.sh claude    Part C1: Claude CLI primitive qualification (0 prompts; 1 optional, asked y/N)
#   bash spikes/v1c-mcp-q/run.sh discover gemini|agy|claude   record K r2.1 J-D discovery: step R reference writes on a fresh <agent>-b
#                                          profile (audited, no credentials, no model call), then step L load proof on the signed-in <agent>-a
#                                          (Gemini 3-4 prompts, agy 1, Claude 2-4; --audit-net only for offline registration and list calls)
#   bash spikes/v1c-mcp-q/run.sh jq agy    J-Q production qualification of the agy-mcp route on agy-a (record J section 2, record L r2.1
#                                          section 4): production install/removal, 2 prompts, offline lists, audited direct-client start
#   bash spikes/v1c-mcp-q/run.sh jq claude J-Q production qualification of the claude-mcp-plugin route on claude-a (record M r2.1 section 5)
#                                          plus P6-T12 item 2 (a) (section 2): route install/removal under deny.sb, 2 prompts, refused cases,
#                                          audited direct-client start, the plugin verbs under the (a) profile with positive controls, no-relocation
#   bash spikes/v1c-mcp-q/run.sh t11 codex|claude|agy   record N r2.1 Part B (V1C-T11): b0 unregistered, the route's install, b1 registered,
#                                          b2 the four read tools under the exact allowance, the route's removal; 3 prompts, no retries (M10)
#   bash spikes/v1c-mcp-q/run.sh recover   after a run that was killed or stopped before its own cleanup finished
# The EXIT trap is set before anything changes: it stops owned processes, waits for them fail-closed, then block.ts finish measures the
# production removal if it was not measured, restores anything still differing (emergency: no pass), compares every journaled guard
# label and clears the run. A guard DIFF, a version change, a deadline, a cwd mismatch or a runner refusal stops the block.
set -euo pipefail
umask 077
part="${1:-}"
agent="${2:-}"
only="${3:-}" # discover: one trial of the agent only (D-C-11: claude mcp-json)
case "$part" in codex|claude|recover) ;; t11) case "$agent" in codex|claude|agy) ;; *) echo "usage: run.sh t11 codex|claude|agy" >&2; exit 2 ;; esac ;; jq) case "$agent" in agy|claude) ;; *) echo "usage: run.sh jq agy|claude" >&2; exit 2 ;; esac ;; discover) case "$agent" in gemini|agy|claude) ;; *) echo "usage: run.sh discover gemini|agy|claude" >&2; exit 2 ;; esac ;; *) echo "usage: run.sh codex|claude|recover|discover <agent>|jq agy|claude|t11 codex|claude|agy" >&2; exit 2 ;; esac
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
b() { node "$repo/spikes/v1c-mcp-q/block.ts" "$@"; }
d() { node "$repo/spikes/v1c-mcp-q/discover.ts" "$@"; }
j() { node "$repo/spikes/v1c-mcp-q/jq.ts" "$@"; }
jc() { node "$repo/spikes/v1c-mcp-q/jq-claude.ts" "$@"; }
t() { node "$repo/spikes/v1c-mcp-q/t11.ts" "$@"; }
deny_sb="$repo/.cache/spike-results/v1c-mcp-q/raw/jq/discover/claude/deny.sb"
sbx() { # jq claude: the route's engine (and the claude CLI it spawns) confined by claude-a's real-root deny rules, clean environment
  /usr/bin/env -i PATH="$PATH" HOME="$HOME" /usr/bin/sandbox-exec -f "$deny_sb" "$(command -v node)" "$repo/spikes/v1c-mcp-q/jq-claude.ts" "$@"
}
t11_deny="$repo/.cache/spike-results/v1c-mcp-q/raw/t11/jq/discover/claude/deny.sb"
tsbx() { # t11 claude: the route's install and removal confined as sbx() confines the J-Q claude part
  /usr/bin/env -i PATH="$PATH" HOME="$HOME" /usr/bin/sandbox-exec -f "$t11_deny" "$(command -v node)" "$repo/spikes/v1c-mcp-q/t11.ts" "$@"
}
ip=("$repo/spikes/shared/in-profile.sh" --spike v1c-mcp-q)
raw="$repo/.cache/spike-results/v1c-mcp-q/raw"
proj="$repo/.cache/spike-projects/v1c-mcp-q"
cap_blocks=8192 # ulimit -f (1 KiB blocks): 8 MiB per file a start writes
wait_owned() { # in-profile cleanup, then a fail-closed wait on the recorded supervisors (pid + start time)
  node "$repo/spikes/shared/in-profile.ts" cleanup "$1" a > /dev/null 2>&1 || true
  node "$repo/spikes/s8-otlp/collect.ts" waitsup "$1" a
}
dwait() { # discover: in-profile cleanup, then the same fail-closed supervisor wait for any agent and slot
  node "$repo/spikes/shared/in-profile.ts" cleanup "$1" "$2" > /dev/null 2>&1 || true
  d waitsup "$1" "$2"
}
nularr() { argv=(); local x_; while IFS= read -r -d '' x_; do argv+=("$x_"); done < <("$@"); } # bash 3.2: no mapfile -d
stop() { echo "STOP: $1 Tell Claude." >&2; exit 1; }
judge() { # the exit code of one in-profile call
  case "$1" in
    98|99) stop "the start did not run in its expected folder (cwd check)." ;;
    142) stop "a call passed its deadline (login screen, prompt or hang?)." ;;
    3|124|125|126|127) stop "the profile runner refused or could not run a call (code $1)." ;;
    153) stop "a file a call wrote reached the 8 MiB cap." ;;
  esac
}

if [ "$part" = recover ]; then
  tact="$(t active)"
  if [ -n "$tact" ]; then # a t11 run (record N Part B)
    if [ "$tact" = codex ]; then wait_owned codex || stop "an owned codex process is still running; let it exit, then run recover again."
    else dwait "$tact" a || stop "an owned $tact process is still running; let it exit, then run recover again."; fi
    if [ "$tact" = claude ]; then
      t stop || stop "a journaled helper group is still running or its record is damaged: nothing was restored; run recover again once it has exited."
      if [ -f "$t11_deny" ]; then tsbx cleanup || echo "cleanup through the route did not finish: tell Claude" >&2; fi
    fi
    if t recover; then echo "RECOVERED: the run's own changes matched their recorded originals again; this run gives no rows."; else stop "recover did not finish; do not delete the raw dir."; fi
    exit 0
  fi
  if [ "$(j active)" = claude ]; then
    dwait claude a || stop "an owned claude process is still running; let it exit, then run recover again."
    jc stop || stop "a journaled helper or verb group is still running or its record is damaged: nothing was restored; run recover again once it has exited."
    if [ -f "$deny_sb" ]; then sbx cleanup || echo "cleanup through the route did not finish: tell Claude" >&2; fi
    if jc recover; then echo "RECOVERED: the spike's own writes matched their recorded originals again (Claude's own files are classified, never restored); this run gives no rows."; else stop "recover did not finish; do not delete the raw dir."; fi
    exit 0
  fi
  if [ -n "$(j active)" ]; then
    dwait agy a || stop "an owned agy process is still running; let it exit, then run recover again."
    if j recover; then echo "RECOVERED: every changed file matched its recorded original again; this run gives no rows."; else stop "recover did not finish; do not delete the raw dir."; fi
    exit 0
  fi
  dactive="$(d active)"
  if [ -n "$dactive" ]; then
    { dwait "$dactive" a && dwait "$dactive" b; } || stop "an owned $dactive process is still running; let it exit, then run recover again."
    if d recover; then echo "RECOVERED: every changed file matched its recorded original again; this run gives no rows."; else stop "recover did not finish; do not delete the raw dir."; fi
    exit 0
  fi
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
    if [ "$part" = t11 ]; then
      tw=1
      if [ "$agent" = codex ]; then wait_owned codex || tw=0; else dwait "$agent" a || tw=0; fi
      if [ "$tw" = 1 ] && [ "$agent" = claude ]; then t stop || tw=0; fi
      if [ "$tw" = 1 ]; then
        if [ "$agent" = claude ] && [ -f "$t11_deny" ]; then tsbx cleanup || { echo "FINISH: the route cleanup did not finish: tell Claude" >&2; rc=1; }; fi
        t finish || { echo "FINISH: a guard did not MATCH, a restore failed, a route entry is left or a credential file changed: tell Claude, do not send rows" >&2; rc=1; }
      else echo "STOP: an owned agent process is still running, so nothing was restored. When it has exited run: bash spikes/v1c-mcp-q/run.sh recover" >&2; rc=1; fi
    elif [ "$part" = jq ] && [ "$agent" = claude ]; then
      if dwait claude a && jc stop; then # every journaled helper/verb group stopped and verified before any restore or cleanup
        if [ -f "$deny_sb" ]; then sbx cleanup || { echo "FINISH: the route cleanup did not finish: tell Claude" >&2; rc=1; }; fi
        jc finish || { echo "FINISH: a guard did not MATCH, a route entry is left, a seed could not be restored or a credential file changed: tell Claude, do not send rows" >&2; rc=1; }
      else echo "STOP: an owned agent process is still running, so nothing was restored. When it has exited run: bash spikes/v1c-mcp-q/run.sh recover" >&2; rc=1; fi
    elif [ "$part" = jq ]; then
      if dwait agy a; then j finish || { echo "FINISH: a guard did not MATCH, a restore failed or a credential file changed: tell Claude, do not send rows" >&2; rc=1; }
      else echo "STOP: an owned agent process is still running, so nothing was restored. When it has exited run: bash spikes/v1c-mcp-q/run.sh recover" >&2; rc=1; fi
    elif [ "$part" = discover ]; then
      if dwait "$agent" a && dwait "$agent" b; then d finish || { echo "FINISH: a guard did not MATCH, a restore failed or a credential file changed: tell Claude, do not send rows" >&2; rc=1; }
      else echo "STOP: an owned agent process is still running, so nothing was restored. When it has exited run: bash spikes/v1c-mcp-q/run.sh recover" >&2; rc=1; fi
    elif wait_owned "$part"; then b finish || { echo "FINISH: a guard did not MATCH or a restore failed: tell Claude, do not send rows" >&2; rc=1; }
    else echo "STOP: an owned agent process is still running, so nothing was restored. When it has exited run: bash spikes/v1c-mcp-q/run.sh recover" >&2; rc=1; fi
    node "$repo/spikes/shared/in-profile.ts" block-end v1c-mcp-q > /dev/null 2>&1 || { echo "block-end found a leftover process: tell Claude" >&2; rc=1; }
  fi
  if [ "$rc" = 0 ] && [ "$finished" = 1 ]; then
    echo "== reduce (numberless rows; raw captures stay in .cache/spike-results/v1c-mcp-q/raw)"
    if [ "$part" = t11 ]; then t reduce "$agent" || rc=1; elif [ "$part" = jq ] && [ "$agent" = claude ]; then jc reduce || rc=1; elif [ "$part" = jq ]; then j reduce || rc=1; elif [ "$part" = discover ]; then d reduce || rc=1; else b reduce || rc=1; fi
    [ "$rc" = 0 ] && echo "DONE: send Claude the MATCH lines and the rows above."
  fi
  exit "$rc"
}
trap finish EXIT
trap 'exit 130' INT TERM
[ -z "$(b active)$(d active)$(j active)$(t active)" ] || { echo "an earlier run did not finish: run  bash spikes/v1c-mcp-q/run.sh recover  first" >&2; exit 4; }
node "$repo/spikes/shared/in-profile.ts" block-start v1c-mcp-q > /dev/null
started=1
if [ "$part" = t11 ]; then
  # record N r2.1 Part B (V1C-T11, D-C-15). Prompts: exactly 3 on $agent-a (b0, b1, b2); the collector builds every argv and refuses a 4th
  # start (no retries). b0 runs on the agent's default model; b1 and b2 pass the model b0 reported. Everything else makes no model call.
  x=0
  tprompt() { # <b0|b1|b2>: one fresh normal start in the project (network available, never --audit-net); b2 samples launched registrations
    if [ "$1" = b2 ]; then node "$repo/spikes/v1c-mcp-q/t11.ts" watch 150 & spid=$!; fi # node itself, not t(): kill must reach the sampler
    set +e; t call "$1"; x=$?; set -e
    if [ -n "$spid" ]; then kill "$spid" 2> /dev/null || true; wait "$spid" 2> /dev/null || true; spid=""; fi
    if [ "$agent" = codex ]; then wait_owned codex || stop "an owned agent process outlived cleanup."; else dwait "$agent" a || stop "an owned agent process outlived cleanup."; fi
    judge "$x"
  }
  if [ "$agent" = claude ]; then
    claude_bin="$(command -v claude)" || { echo "claude is not on PATH" >&2; exit 2; }
    claude_bin="$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$claude_bin")" # no realpath(1) on this macOS
    t init claude "$claude_bin"
  else t init "$agent"; fi
  "${ip[@]}" "$agent" a -- "$agent" --version > /dev/null
  t version pre
  t snap-guard "t11-$agent"
  [ "$agent" = agy ] && t snap
  [ "$agent" = claude ] && t profiles
  echo "== sole source: no xaibo registration anywhere $agent-a reads"
  t sole || stop "a competing xaibo registration exists in $agent-a: refused."
  echo "== b0: one start, no registration, the agent's default model (deadline 120 s, no typing)"
  tprompt b0
  echo "== production install through Xaibo's route"
  if [ "$agent" = claude ]; then tsbx install; else t install; fi
  echo "== b1: the same prompt, registered, no allowance, the model b0 reported"
  tprompt b1
  if [ "$agent" = agy ]; then echo "== the four disposable permissions.allow rules (restored afterwards)"; t allow; fi
  echo "== b2: the four read tools once each under the narrowest exact allowance"
  tprompt b2
  echo "== production removal through Xaibo's route (revoke first)"
  if [ "$agent" = claude ]; then tsbx remove; else t remove; fi
  if [ "$agent" = agy ]; then echo "== restore agy-a, the project and the data dir to the recorded state"; t restore; fi
  "${ip[@]}" "$agent" a -- "$agent" --version > /dev/null
  t version post
  t guard-compare "t11-$agent" || stop "guard did not MATCH after T11."
  t done
  finished=1
  exit 0
fi
if [ "$part" = jq ] && [ "$agent" = claude ]; then
  # J-Q Claude (record M r2.1 section 5) + P6-T12 item 2 (a) (section 2). Prompts: 2 (budget 3): p1 without an allowance, p2 with the
  # disposable --allowedTools only when p1 was blocked. Everything else makes no model call.
  claude_bin="$(command -v claude)" || { echo "claude is not on PATH" >&2; exit 2; }
  claude_bin="$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$claude_bin")" # no realpath(1) on this macOS
  x=0
  ccall() { # <capture>: one in-profile claude-a prompt of the argv in $argv, in the project (network available, never --audit-net)
    set +e
    jc call "$1" -- "${argv[@]}"; x=$?
    set -e
    dwait claude a || stop "an owned agent process outlived cleanup."
    judge "$x"
  }
  cprompt() { # <p1|p2> <prompt|prompt-allow>: one model prompt, launched registrations sampled
    nularr jc argv "$2"
    node "$repo/spikes/v1c-mcp-q/jq-claude.ts" watch "$1" 150 & # node itself, not jc(): kill must reach the sampler
    spid=$!
    ccall "mcp-json-$1"
    kill "$spid" 2> /dev/null || true; wait "$spid" 2> /dev/null || true; spid=""
    jc prompt "$1" "$x"
  }
  jc init "$claude_bin"
  "${ip[@]}" claude a -- claude --version > /dev/null
  jc version pre
  jc snap-guard jq-claude
  jc profiles
  echo "== Q-I install through Xaibo's claude-mcp-plugin route (empty grant, external lock, preview, install, scope; the spike's own verified list)"
  sbx install
  echo "== Q-L / Q-P1: one fresh normal start, no allowance (init tools, the blocked call; deadline 120 s, no typing)"
  cprompt p1 prompt
  set +e; jc blocked; bl=$?; set -e
  case "$bl" in
    0) echo "== Q-P2: one prompt with the disposable --allowedTools <exact tool> (qualification only; Xaibo never passes it)"
       cprompt p2 prompt-allow ;;
    1) echo "== Q-P2 not run: the first stream shows no blocked call" ;;
    *) stop "the first stream could not be judged." ;;
  esac
  echo "== Q-R removal through Xaibo's route (revoke first; Claude's own residue classified, never restored)"
  sbx remove
  echo "== Q-F foreign marketplace / plugin, Q-X changed owned file / enabled value (refused before any CLI step), clean removal"
  set +e; sbx cases; q=$?; set -e
  case "$q" in 0) ;; 6) echo "== cases: not all run (rows say which)" ;; *) stop "the cases failed (code $q)." ;; esac
  echo "== Q-A audited direct-client start (the deployed helper, no agent, no prompt)"
  jc audit
  "${ip[@]}" claude a -- claude --version > /dev/null
  jc version post
  jc guard-compare jq-claude || stop "guard did not MATCH after J-Q."
  echo "== (a) the plugin verbs under the Keychain/credential/network audit profile, positive controls, no-relocation (no model call)"
  jc snap-guard jq-claude-a
  set +e; jc agroup; q=$?; set -e
  case "$q" in 0) ;; 6) echo "== (a) not run (rows say why)" ;; *) stop "the (a) group failed (code $q)." ;; esac
  jc guard-compare jq-claude-a || stop "guard did not MATCH after (a)."
  jc done
  finished=1
  exit 0
fi
if [ "$part" = jq ]; then
  x=0
  jcall() { # <audit 0|1> <capture>: one in-profile agy-a call of the argv in $argv, in the project. The collector opens the captures itself
    # (confined, O_CREAT|O_EXCL|O_NOFOLLOW); deadline 120 s, 8 MiB cap (153), cwd checked (98/99); a collector failure exits 3.
    set +e
    j call "$1" "$2" -- "${argv[@]}"; x=$?
    set -e
    dwait agy a || stop "an owned agent process outlived cleanup."
    judge "$x"
  }
  jprompt() { # <p1|p2> <prompt|prompt-allow>: one model prompt in plain in-profile (never --audit-net), launched registrations sampled
    nularr j argv "$2"
    node "$repo/spikes/v1c-mcp-q/jq.ts" watch "$1" 150 & # node itself, not j(): kill must reach the sampler
    spid=$!
    jcall 0 "agy-$1"
    kill "$spid" 2> /dev/null || true; wait "$spid" 2> /dev/null || true; spid=""
    j prompt "$1" "$x"
  }
  jcase() { # remove-other|foreign|changed: exit 6 = the case could not start from the pre-install state (row not-run); restore puts everything back
    local q
    set +e; j "$1"; q=$?; set -e
    case "$q" in 0) ;; 6) echo "== $1: case not run" ;; *) stop "the $1 case failed (code $q)." ;; esac
  }
  j init
  "${ip[@]}" agy a -- agy --version > /dev/null
  j version pre
  j snap-guard jq-agy
  echo "== record agy-a (complete inventory, backups of every non-credential file)"
  j snap
  echo "== Q-I install through the production agy-mcp route (the spike's explicit verified list, never MCP_VERIFIED)"
  j install
  echo "== Q-L agy mcp list (offline, audited)"
  nularr j argv list; jcall 1 agy-list; j list "$x"
  echo "== Q-P1 first prompt, no allowance (the native confirmation is recorded; deadline 120 s, no typing)"
  jprompt p1 prompt
  set +e; j blocked; bl=$?; set -e
  case "$bl" in
    0) echo "== Q-P2 the disposable permissions.allow rule (restored afterwards), one prompt"
       j allow
       jprompt p2 prompt-allow ;;
    1) echo "== Q-P2 not run: the first stream shows no blocked call" ;;
    *) stop "the first stream could not be judged." ;;
  esac
  echo "== Q-R production removal (revoke first), then agy mcp list (offline, audited)"
  j remove
  nularr j argv list; jcall 1 agy-list2; j unlisted "$x"
  echo "== Q-R pair: 0 bytes and {} (each the original was not), production install and removal, no prompt"
  jcase remove-other
  echo "== Q-F foreign entry refused; Q-X changed entry kept as a conflict"
  jcase foreign
  jcase changed
  echo "== restore agy-a, the project and the data dir to the recorded state"
  j restore
  echo "== Q-A audited direct-client start (the deployed helper, no agent, no prompt)"
  j audit
  "${ip[@]}" agy a -- agy --version > /dev/null
  j version post
  j guard-compare jq-agy || stop "guard did not MATCH after J-Q."
  j done
  finished=1
  exit 0
fi
if [ "$part" = discover ]; then
  bin=""
  if [ "$agent" = claude ]; then
    bin="$(command -v claude)" || { echo "claude is not on PATH" >&2; exit 2; }
    bin="$(node -e 'console.log(require("node:fs").realpathSync(process.argv[1]))' "$bin")"
  fi
  node_bin="$(command -v node)"
  lay=() # Gemini step R: --gemini-layout unset|custom
  x=0
  dcall() { # <slot> <audit 0|1> <proj|cli> <capture>: one in-profile call of the argv in $argv. The collector spawns it with stdout/stderr on
    # descriptors it opened itself (confined path, O_CREAT|O_EXCL|O_NOFOLLOW; review #1): no shell redirection ever writes under raw.
    # Deadline 120 s, 8 MiB cap (153), cwd checked (98/99); a collector failure exits 3.
    set +e
    d call "$agent" "$1" "$2" "$3" "$4" ${lay[@]+"${lay[@]}"} -- "${argv[@]}"; x=$?
    set -e
    dwait "$agent" "$1" || stop "an owned agent process outlived cleanup."
    judge "$x"
  }
  dop() { # <trial> <kind> <slot> <capture>: an offline registration, list or removal call, audited (--audit-net)
    local where=proj
    [ "$agent" = claude ] && where=cli
    nularr d argv "$agent" "$2" "$1" "$bin"
    dcall "$3" 1 "$where" "$4"
  }
  dprompt() { # <trial> <p1|p2> <prompt|prompt-allow>: one model prompt in plain in-profile (network available, never --audit-net)
    nularr d argv "$agent" "$3" "$1" "$bin"
    node "$repo/spikes/v1c-mcp-q/discover.ts" watch "$agent" "$1" "$2" 150 & # node itself, not d(): kill must reach the sampler
    spid=$!
    dcall a 0 proj "$1-$2"
    kill "$spid" 2> /dev/null || true; wait "$spid" 2> /dev/null || true; spid=""
    d l-prompt "$agent" "$1" "$2" "$x"
  }
  dcontrols() { # <r|l> <slot> <before|after>: TCP and DNS positive controls (and before: the quiet baseline) under the same combined profile
    local k q
    for k in tcp dns; do
      set +e; "${ip[@]}" --audit-net "$agent" "$2" -- "$node_bin" "$repo/spikes/s10/control.ts" "$k" > /dev/null 2>&1; q=$?; set -e
      d control "$agent" "$1" "$3" "$k" "$q"
    done
    if [ "$3" = before ]; then set +e; "${ip[@]}" --audit-net "$agent" "$2" -- "$agent" --version > /dev/null 2>&1; q=$?; set -e; d control "$agent" "$1" before quiet "$q"; fi
  }
  case "$agent" in gemini) layouts="default unset custom"; trials="dot-gemini cli-root" ;; agy) layouts="default"; trials="agy" ;; claude) layouts="mcp-json plugin-json"; trials="mcp-json plugin-json" ;; esac
  if [ -n "$only" ]; then # fix-check: one complete listed trial name only (never a list or a substring)
    pick=""; for t in $trials; do [ "$t" = "$only" ] && pick="$t"; done
    [ -n "$pick" ] || { echo "usage: run.sh discover $agent [$trials]" >&2; exit 2; }
    trials="$pick"
  fi
  d init "$agent"

  echo "== step R: reference writes on a fresh $agent-b profile (no credentials, no model call, audited)"
  "${ip[@]}" "$agent" b -- "$agent" --version > /dev/null
  d version "$agent" b pre
  dcontrols r b before
  for layout in $layouts; do
    lay=()
    if [ "$agent" = gemini ] && [ "$layout" != default ]; then lay=(--gemini-layout "$layout"); fi
    d r-snap "$agent" "$layout"
    if [ "$agent" = claude ]; then
      d market "r-$layout"
      dop "r-$layout" market-add b "r-$layout-madd"; d r-exit "$agent" "$layout" "$x"
      dop "r-$layout" install b "r-$layout-add"; d r-op "$agent" "$layout" add "$x"
      dop "r-$layout" uninstall b "r-$layout-uninstall"; d r-exit "$agent" "$layout" "$x"
      dop "r-$layout" market-remove b "r-$layout-remove"; d r-op "$agent" "$layout" remove "$x"
    else
      dop "r-$layout" add b "r-$layout-add"; d r-op "$agent" "$layout" add "$x"
      dop "r-$layout" remove b "r-$layout-remove"; d r-op "$agent" "$layout" remove "$x"
    fi
    d r-restore "$agent" "$layout"
  done
  lay=()
  dcontrols r b after
  "${ip[@]}" "$agent" b -- "$agent" --version > /dev/null
  d version "$agent" b post

  echo "== step L: load proof on the signed-in $agent-a profile"
  "${ip[@]}" "$agent" a -- "$agent" --version > /dev/null
  d version "$agent" a pre
  d snap-guard "d-$agent"
  d l-snap "$agent"
  dcontrols l a before
  for trial in $trials; do
    echo "== $trial: sole source, registration, list"
    d l-sole "$agent" "$trial" || stop "a competing xaibo registration exists in $agent-a: the step is refused."
    d l-grant "$agent" "$trial"
    if [ "$agent" = claude ]; then
      d market "$trial"
      dop "$trial" market-add a "$trial-madd"; d l-op "$agent" "$trial" madd "$x"
      dop "$trial" install a "$trial-add"; d l-op "$agent" "$trial" add "$x"
      dop "$trial" plist a "$trial-plist"; d l-op "$agent" "$trial" plist "$x"
    elif [ "$agent" = agy ] || [ "$(d l-plan "$trial")" = agent ]; then
      dop "$trial" add a "$trial-add"; d l-op "$agent" "$trial" add "$x"
    else
      d l-place "$trial"
    fi
    d l-check "$agent" "$trial"
    dop "$trial" list a "$trial-list"; d l-op "$agent" "$trial" list "$x"
    echo "== $trial: first prompt, no approval or allow flag (deadline 120 s, no typing)"
    dprompt "$trial" p1 prompt
    set +e; d l-blocked "$agent" "$trial"; bl=$?; set -e
    case "$bl" in
      0) echo "== $trial: the native confirmation blocked the call: one exact-tool allowance prompt (supplementary)"
         if [ "$agent" = agy ]; then d l-allow "$agent" "$trial"; fi
         dprompt "$trial" p2 prompt-allow ;;
      1) ;;
      *) stop "the first stream could not be judged." ;;
    esac
    echo "== $trial: the agent's removal (information only), restore"
    if [ "$agent" = claude ]; then
      dop "$trial" uninstall a "$trial-uninstall"; d l-op "$agent" "$trial" uninstall "$x"
      dop "$trial" market-remove a "$trial-remove"; d l-op "$agent" "$trial" remove "$x"
    else
      dop "$trial" remove a "$trial-remove"; d l-op "$agent" "$trial" remove "$x"
    fi
    d l-end "$agent" "$trial"
  done
  if [ "$agent" = gemini ]; then
    echo "== precedence probe: every candidate at once, conflicting registrations (one prompt; exempt from the sole-source rule)"
    d l-probe
    dprompt probe p1 prompt
    d l-end gemini probe
  fi
  dcontrols l a after
  "${ip[@]}" "$agent" a -- "$agent" --version > /dev/null
  d version "$agent" a post
  d guard-compare "d-$agent" || stop "guard did not MATCH after discovery."
  d done "$agent"
  finished=1
  exit 0
fi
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
  b q-exit "$code" # GC-2 e3: recorded before it is judged; only 0 lets start P's stream count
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
