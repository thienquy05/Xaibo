# V1C SG block: Codex MCP check + Claude C1 qualification (record H r5)

Binding: plan "V1C SG block record H" (D-C-06; r5 delta D-C-07), record G Q1 (D-C-05), setup record decision C [R1-4]. Pattern: `spikes/s8-otlp/`
(runner, guard, byte-identical restore, numberless reduce) and `spikes/s10/` (audit.sb, positive controls). Never imported by src/.

Questions. (Q) Does pinned Codex 0.160.0 load the exact T09a `codex-mcp` block, launch the packaged `xaibo-mcp`, and get the exact granted
answer to one `sessions` call, with the production removal restoring config bytes and zero egress attempts from the helper? (C1) What
does `claude mcp add|remove --scope user` (2.1.340, D-C-08) write under the production CLI environment, does it keep every other byte, refuse a
foreign entry and a changed entry, with zero egress attempts? A C1 pass is **CLI primitive qualification only** (T09d still needs its
own FR-32 transaction, the `.claude.json` bounds-exception review and crash reconciliation).

| File | Role |
|---|---|
| `criteria.test.ts` | S-tests first: every criterion branch over synthetic captures, malformed/truncated streams, malicious key paths |
| `criteria.ts` | Pure `evaluateQ` / `evaluateC1`: rows verified / negative / unverified / not-run / invalid + reason enum |
| `block.ts` | Journal, confinement, inventories, install/remove through the T09a service, audited direct-client start A, C1 ops, finish/recover, reduce |
| `block.test.ts` | Production install + removal round trip, recovery after a kill, refusals, confinement, inventories, C1 restore (temp profiles) |
| `block.unsandboxed-test.ts` | Start A end to end with the packaged helper under one combined profile (needs `npm run dist:mac`; sandbox-exec) |
| `run.sh` | The owner's live block |
| `evidence/v1c-mcp-q.json` | Written by reduce: closed allowlist only |

Checks: `npm run spike:test`, `npm run spike:test:unsandboxed`, `npx tsc --noEmit` (this folder type-checks with the root project because it
imports src/, as s14 does).

## Method notes

- **Seatbelt does not nest** (measured 2026-12-09, exit 71), so C1's audit is ONE combined profile: in-profile's generated real-root deny
  rules plus audit.sb's network rules (`in-profile.sh --audit-net`). Start A (H3-b) drives the deployed shim directly under that combined
  profile; the production-entry start P runs Codex inside in-profile's own profile, with sampled lsof as a supplementary row only. H1: start
  A's row stands as the zero-egress evidence for the production entry; H2: a correlated completed call with the exact answer stands for
  the listing when Codex emits no list event.
- Synthetic data only: store with projects A and B (two granted sessions, one excluded), grant {codex/v1cq-codex, project A}. The data
  dir sits under the raw dir and is deleted after a clean finish.
- Every collector path is link-checked from a trusted ancestor; originals are journaled before any change; credential-named files are
  never copied (a change to one stops the block).

## Owner runbook

Run from the repo root in your own terminal, with every Claude Code / Codex session for that agent closed.

1. `npm run dist:mac` if the packaged app is older than the last src/ change (Claude says when).
2. **Profiles signed in?** `codex-a` and `claude-a` in `~/.xaibo-spike-profiles/`. If an agent shows a login screen, stop and run
   `bash spikes/shared/signin.sh codex` (or `claude`); it must end with MATCH.
3. **Codex:** `bash spikes/v1c-mcp-q/run.sh codex` (~3 min, no typing; one prompt).
4. **Claude:** `bash spikes/v1c-mcp-q/run.sh claude` (~2 min; answer y/N for the optional one-prompt start).
5. If a run stops or is killed: `bash spikes/v1c-mcp-q/run.sh recover` and tell Claude.
6. **Send Claude** the MATCH lines and the rows printed after "reduce" (criterion, result, reason and file enums, key-path shapes only).
   Do not paste terminal output from the starts.
7. After Claude's review, delete `.cache/spike-results/v1c-mcp-q/raw`.

## Discover part (record K r2.1, J-D discovery; D-C-10)

Facts only: where Gemini CLI 0.46.0, agy 1.5.6 and Claude 2.1.340 (C2 plugin `xaibo-mcp@xaibo`) write and load a user-scope MCP server.
No product code, no enablement.

| File | Role |
|---|---|
| `discover-criteria.test.ts` | S-tests first: every row branch, Gemini/agy candidate stream shapes (UNVERIFIED: unknown = invalid), vocabulary |
| `discover-criteria.ts` | Pure `evaluateDiscover`: D-W, D-K, D-T, D-B, D-U (step R); D-S, D-C, D-N, D-L, D-L2 (step L); D-H (Gemini probe); D-E, D-P, guard; Claude D-RF |
| `discover.ts` | Collector: journal, step R snapshots/diffs/restore on a fresh `<agent>-b`, step L checked roots, sole-source scan, Gemini placement and precedence probe, Claude plugin dir, argv, launched-registration sampler, finish/recover, reduce |
| `discover.test.ts` | Temp profiles only: round trips, restore, credential-file stop, sole-source refusal, probe setup, plugin dir shapes, argv, confinement |
| `evidence/v1c-mcp-q-discover.json` | Written by reduce: numberless rows only |

Method: step R runs the agent's own registration command (Gemini in three layouts) on a fresh `<agent>-b` profile under the combined
audit profile and diffs a complete inventory; step L proves the load on the signed-in `<agent>-a` with exactly one registration (any other
xaibo entry, plugin or marketplace, or a configuration source that cannot be read and parsed completely, refuses the step), a fresh normal
start and one prompt. Each registration gets its own synthetic grant scope (project A: two sessions; B: one; C never granted), so the exact
answer names the registration (D-L, and the Gemini probe winner D-H); the launched registration sampled from `ps` is supplementary only
(D-Ls, D-Hs). D-E stays unverified at best: parent exits cannot show that no descendant was killed. Credential-named files are never
backed up, restored, overwritten or deleted (nor their directories); a change is the row `credential-changed` yes/no. Captures are opened
by the collector (O_CREAT|O_EXCL|O_NOFOLLOW), never by a shell redirection. A second prompt with the narrowest exact-tool allowance runs only when the first stream shows the native
confirmation blocked the call (Gemini at most once, Claude once per declaration trial, agy never); it is D-L2, separate from D-C.

### Owner runbook (discover)

1. `npm run dist:mac` if the packaged app is older than the last src/ change (Claude says when).
2. **Profiles signed in?** `gemini-a`, `agy-a`, `claude-a` (`bash spikes/shared/signin.sh gemini` / `agy` / `claude`, ending with MATCH). Do
   not create `<agent>-b`: the run creates it fresh (an existing one it did not create stops the run).
3. Run one agent at a time, every session of that agent closed: `bash spikes/v1c-mcp-q/run.sh discover gemini` (3-4 prompts),
   `... discover agy` (1 prompt), `... discover claude` (2-4 prompts). No typing.
4. If a run stops or is killed: `bash spikes/v1c-mcp-q/run.sh recover` and tell Claude. A message about a changed credential file means
   the run left it untouched on purpose: tell Claude before anything else.
5. **Send Claude** the MATCH lines and the rows printed after "reduce" only.
6. After Claude's review, delete `.cache/spike-results/v1c-mcp-q/raw/discover`. The run itself never deletes a credential-named file
   (also not in its data dir; it says so when it kept one): check those first, then delete the folder yourself.

## J-Q agy part (record J section 2, record L r2.1 section 4)

The production qualification of Xaibo's `agy-mcp` route (src/service/integrations/mcp.ts, transaction.ts revert, setup-plans.ts
`agyMcpOffer` with the spike's own list `['1.5.6']`, never `MCP_VERIFIED`) on the signed-in `agy-a`. A pass is the evidence for
`MCP_VERIFIED.agy = ['1.5.6']` (its own harness run); this part changes no product code.

| File | Role |
|---|---|
| `jq-criteria.test.ts` | Every row branch, pass/fail combinations, invalid/truncated streams, Q-P1 outside the pass, numberless rows |
| `jq-criteria.ts` | Pure `evaluateJQ`: version, Q-I, Q-L, Q-P1 (native confirmation state, required valid), Q-P2, Q-Ls, Q-R0 plus Q-R-zero-byte / Q-R-empty-object (both pre-states), Q-F, Q-X, Q-A-list/-call/-empty/-ungranted/-revoke/-controls/-egress, Q-K, guard, credential-changed, pass; `judgeExchange` (the whole direct-client exchange) |
| `jq.ts` | Collector: discover.ts's journal, snapshots, backups, restore and finish (agent `agy`, rebased under `raw/jq`), the production install/removal, foreign and changed cases, block.ts's audited direct client (H1) |
| `jq.test.ts` | Temp profiles only: 0-byte and `{}` pre-states, one file written, byte-identical removal, foreign refused, changed kept, recover after a kill, credential files untouched, links and overrides refused |
| `jq.unsandboxed-test.ts` | Q-A end to end with the packaged helper under one combined profile (`npm run spike:test:unsandboxed`) |
| `evidence/v1c-mcp-q-jq-agy.json` | Written by reduce: numberless rows only |

Sequence: S0 of agy-a (complete inventory, every non-credential file backed up; the seeded session ids are run-specific, so the granted
refs exist in no other store) -> Q-I discover's sole-source scan (no other xaibo entry, plugin or marketplace anywhere agy reads), install (offer absent; exactly
`.gemini/config/mcp_config.json` changes: the exact entry, every other key kept) -> Q-L `agy mcp list` (offline, audited) -> Q-P1 one
prompt without allowance (the native confirmation state is recorded) -> Q-P2 the disposable `permissions.allow` rule `mcp(xaibo/sessions)`
(discover's l-allow, restored later) and one prompt: a completed call with exactly the granted refs, the launched registration ours ->
Q-R0 production removal (bytes identical to the pre-install bytes, grant and record gone; `agy mcp list` no longer shows it) -> the Q-R
pair: each of 0 bytes and `{}` the original was not (both when it was neither), spike-set, production install and removal, byte-identical -> Q-F a
spike-written foreign entry: offer conflict, `mcpPlan` refuses (`existing`), nothing written -> Q-X install again, the spike changes the
args, removal reports a conflict, keeps the value and revokes -> restore -> Q-A the deployed helper driven directly under agy-a's deny
profile + audit.sb (controls before/after, quiet baseline; scoped grant lists and answers exactly; an empty grant, an ungranted registration
and a client revoked offline after initialize are denied; each exchange judged whole: one result per request, nothing extra, no unconsumed stdout
bytes, a denial with no seeded ref token in any decoded string, key or nested JSON string) -> version post, guard. Q-K is judged around every production operation (install, both removals, both conflict
cases) from snapshots taken before any spike restoration: nothing in agy-a's home or the project may change except `/mcpServers/xaibo`
(credential-named entries excepted); the project also over the whole run. Restoration is cleanup only. Two prompts in total. agy's own calls under `--audit-net` are the two lists; Q-A carries the zero-attempt evidence (H1).

### Owner runbook (J-Q agy)

1. `npm run dist:mac` if the packaged app is older than the last src/ change (Claude says when).
2. **agy-a signed in?** (`bash spikes/shared/signin.sh agy`, ending with MATCH). Every agy session closed.
3. `bash spikes/v1c-mcp-q/run.sh jq agy` (2 prompts, no typing).
4. If it stops or is killed: `bash spikes/v1c-mcp-q/run.sh recover` and tell Claude.
5. **Send Claude** the MATCH lines and the rows printed after "reduce" only.
6. After Claude's review, delete `.cache/spike-results/v1c-mcp-q/raw/jq` (check for kept credential-named files first, as for discover).

## J-Q Claude part (record M r2.1 section 5; P6-T12 item 2 (a) by section 2; record J section 2; D-C-12)

The production qualification of Xaibo's `claude-mcp-plugin` route (`xaibo-mcp@xaibo-mcp`, src/service/adapters/claude/setup.ts
`previewMcpPlugin` / `installMcpPlugin` / `uninstallMcpPlugin`, `mcpPluginEvidence` / `mcpPluginRegistered`) on the signed-in disposable
`claude-a`, run the way Connect runs it (connect.ts `applyMcp` / `removeMcpPlugin`: empty grant, external writer lock, install, consented
scope; removal revokes first), with the spike's own verified list (`PINNED.claude`), never `MCP_VERIFIED`. Plus the P6-T12 item 2 (a)
evidence as its own row group: a J-Q pass (`pass`) is the evidence for `MCP_VERIFIED.claude = ['2.1.340']`, an (a) pass (`pass-a`) for
`MCP_PLUGIN_REAL = true`; each is its own owner-approved harness run. This part changes no product code.

| File | Role |
|---|---|
| `jq-claude-criteria.test.ts` | Every row branch of both groups, pass and pass-a separable, the report-channel parser and classes, control rules, numberless rows |
| `jq-claude-criteria.ts` | Pure `evaluateCQ`: group `jq` (version, Q-I, Q-L, Q-P1, Q-P2, Q-Ls, Q-R, Q-R-changes, Q-F-marketplace, Q-F-plugin, Q-X-file, Q-X-enabled, Q-C-final, Q-A-* (jq-criteria `auditRows`) + Q-A-cached, cli-writes, project, guard, credential-changed, pass) and group `a` (a-controls, a-verbs, a-keychain, a-credential, a-network, a-nr, a-guard, a-keychain-list, pass-a) |
| `jq-claude.ts` | Collector: discover.ts's journal, snapshots and step L prompt helpers (agent `claude`, rebased under `raw/jq`), the route as Connect runs it, Xaibo's own fs writes recorded around every route call, the seeded cases, jq.ts `auditAgent` (H1), the (a) group, cleanup/finish/recover, reduce |
| `jq-claude.test.ts` | Temp profiles + `test/helpers/fake-claude.ts` only: the whole sequence, refusals, recover with seeds and a recorded entry, finish keeping a left entry, override refusal |
| `jq-claude.unsandboxed-test.ts` | The generated (a) profile under sandbox-exec: compiles; planted credential read, Keychain stat and lookup, a descendant reader and a network attempt killed (`npm run spike:test:unsandboxed`) |
| `evidence/v1c-mcp-q-jq-claude.json` | Written by reduce: numberless rows, each with its group |

Sequence. S0 of claude-a, the CLI home, the project and the data dir (complete inventories, **no backup**: D-C-12, nothing of Claude's is
restored) -> profiles: `deny.sb` (claude-a's in-profile real-root deny rules, no network rules) and `a.sb` (the same + the (a) rules +
audit.sb's network rules, one profile) -> **Q-I** under `deny.sb`: discover's sole-source scan (the CLI's stale plugin cache is no load
source) and no `xaibo-mcp` trace; offer absent; empty grant, external lock, preview, `installMcpPlugin`, scope; applied, `mcpPluginRegistered`
yes, evidence connected, Xaibo's plugin dir exactly the three 0600 files with their recorded hashes, the grant scoped and the only one, the
lock held at every CLI step, Xaibo's process wrote nothing outside its data dir -> **Q-L / Q-P1** one fresh normal start without an allowance:
the init event lists exactly `mcp__plugin_xaibo-mcp_xaibo__{search,session,sessions,usage}`, the exact-tool call is blocked -> **Q-P2** only
then, one start with the disposable `--allowedTools mcp__plugin_xaibo-mcp_xaibo__sessions` (qualification only): the exact granted refs;
**Q-Ls** the ps sampler saw only our registration launched -> **Q-R** removal under `deny.sb`: grant gone before and at every CLI step,
uninstall + marketplace remove, entry/dir/snapshots gone, no Xaibo write to Claude's files, the engine's residue labels exactly the D-C-12
set, its unknown-cause changes `.claude.json` only (the prompts' own churn) or none -> **Q-F / Q-X** (`cases`): a spike-seeded foreign
`xaibo-mcp` marketplace refuses the preview; a second route install, then three seeded removal attempts each refused with its conflict and
no CLI step (a foreign `other@xaibo-mcp` plugin, a changed owned `.mcp.json`, `enabledPlugins` false); every seed put back; the clean
removal -> **Q-A** jq.ts `auditAgent` on claude-a (H1) plus the revoked Q-I registration as a cached client -> version post, guard ->
**(a)** (`agroup`, guard label `jq-claude-a`): see below.

(a) method (record M section 2 [N2] [P1]). `a.sb` denies, with `(with send-signal SIGKILL) (with message "xaibo-v1cq-a-<run>")`, Keychain access
(mach-lookup of the Security/securityd services, file reads under `~/Library/Keychains`) and reads of every credential file the guard
recognizes (real roots and their env overrides, claude-a's own) and of any `.credentials.json`; Seatbelt applies it to every descendant. A
deny is always reported to the unified log (sandbox-exec refuses `(with report)` on a deny); the kernel appends the message on the report's
second line (measured on macOS 27.2), so a tagged report came from a process under that profile. The positive controls run under their own `ctl.sb`: the same rules with a
distinct per-run tag `xaibo-v1cq-ctl-<run>` (Codex second fix-check 1), so every report says whether a verb or a control produced it. In one window: a disposable keychain item (a
keychain file in raw; `create-keychain` extends the user search list, which is put back at once and compared at the end) and planted
disposable `.credentials.json` files; three positive controls (`security find-generic-password` on the disposable item, a reader spawned by a
child shell, a direct read of the planted file) each denied **and** reported, before and after, else `a-controls` is invalid and (a) fails;
the engine's four verbs on claude-a in the production CLI environment (marketplace add and install from `previewMcpPlugin`'s own argv,
uninstall, marketplace remove; a failed sequence is cleaned up under `deny.sb`); the same verbs in a fresh HOME
(`~/.xaibo-spike-profiles/claude-nr`, no credentials) without and with `CLAUDE_CONFIG_DIR=<HOME>/.claude` (no-relocation: identical normalized
written paths; the Keychain under `a.sb` too, so a lookup is a violation, never a read of a real item); then `log show` of the window. A
keychain, credential or network denial that is not a control's own is an attempt when tagged or from a verb's polled process tree,
`unverified` when it cannot be attributed. `a-guard` = guard MATCH around the group (no Keychain item change).

Violation accounting (Codex review 1). Kernel reports can drop (spikes/s10/audit.sb), and the positive controls prove only that their own
reports arrived, so a missing report is never read as zero. `a.sb` also reports every process creation under it
(`(allow process-fork|process-exec* (with report) (with message "xaibo-v1cq-a"))`, measured to compile and log on macOS 27.2), and the
controls are judged from control-tagged reports only, identity and multiplicity exact (each control's own exec once; the descendant
control's shell forks once and its reader, the pid whose denial names that control's planted file, execs `/bin/cat` once; no other
control-tagged process creation; `a-controls` invalid otherwise). `a-keychain`/`a-credential`/`a-network` are
`verified` zero only when the accounting is complete: no report marker from Sandbox or logd in the window (case-insensitive
`duplicate`, `dropp*`, `coalesc*`, `rate limit`/`rate-limit`, `suppress*`, `quarantin*`, `throttl*`); every verb root's own exec report
(sandbox-exec replacing itself with the command, same pid) present exactly once; no other verb-tagged fork or exec report at all (no
exemption: the controls carry their own tag); no descendant seen by the 25 ms poll; and every
verb's own process exited normally. Otherwise they stay `unverified` (`report-dropped`, `report-missing`, `descendants-unaccounted`,
`exit-abnormal`): a descendant whose exit status this unprivileged spike cannot observe can never support a verified zero. So if the CLI's
plugin verbs spawn any helper, (a) cannot pass by this method; a complete channel would need root (`eslogger` fork/exec/exit events with
sequence-gap checks), an owner decision. No-relocation (Codex review 5): `a-nr` compares footprints only after both layouts show the install
(enabled, registered, marketplace known) and its removal in their config dir and an observed `.claude.json` (HOME or config dir); empty or
effect-less observations are `invalid`, a different `.claude.json` location is `claude-json-relocated`.

Launch handshake (Codex second fix-check 2, 3; block.ts `gated`, used by the (a) group, the cleanup and every direct-client exchange,
jq agy included): the intent (command) is journaled; a detached `/bin/sh` gate is spawned that execs the command only after reading "go" on
fd 3, a pipe only the collector holds; its pid (= its process group) and start time are journaled; only then "go" is written. If the
collector dies before that, the gate reads EOF and exits 70 without running anything; if the start time or the journal write fails, the
gate is closed without "go", its exit awaited and its group verified gone, and the run stops with the record kept. Recovery (`endOwned`): an
intent without a pid never ran; for every launch with a pid the whole group must be gone (`kill -0 -pgid` answering ESRCH, polled 5 s,
fail closed). Signals (Codex third fix-check 1, `signalGroup`): a group is signalled only while its leader is alive with the journaled start
time, rechecked immediately before each signal (a live leader keeps the group id from being reused); a leader gone, reused or
unidentifiable is never signalled by number: the group is only waited for. The same rule holds for a verb's deadline, after a verb exits
(members left behind make the run stop, fail closed) and in recovery. A deadline always ends in a bounded wait (3 s for the exit, 2 s
for the group's absence) and a stop with the record kept, whether or not a signal could be sent (Codex fourth fix-check 2); the abandoned child is released (stdio destroyed, listeners removed,
handle unref'd) so the collector process itself exits and run.sh reaches recovery; the same holds for a direct-client helper that outlives
its SIGTERM by 5 s and a gate that does not exit (fifth fix-check). The disposable
keychain is removed only after every journaled launch is confirmed gone; otherwise it stays with the journal and recover removes it after
`stop` has resolved every launch (fourth fix-check 1). Anything else stops recover before any seed or route step; nothing is killed by
guess.

Notes: Claude's own writes (settings.json, `.claude.json`, registries, cache, backups, session files of the two prompts) are classified in
`cli-writes`, never restored. On every exit path, in this order: every journaled helper and verb group is stopped and verified gone (`jc
stop`, pid + start time, fail closed; Codex review 3), then the spike's own seeds are put back, then the route cleanup (`sbx cleanup`), then
finish. Seeds are written and restored atomically (temp file in the same folder + rename, never through a link; Codex review 4), so a target
holds its original or the seeded bytes; anything else is a conflict that is never overwritten. The disposable keychain counts as cleaned
only when the file is gone and the user search list equals the recorded one (Codex review 2). Finish keeps the active marker, journal,
backups and data dir (recover retries) while a route entry, an unresolved seed, the disposable keychain or a changed search list remains.

### Owner runbook (J-Q Claude)

1. `npm run dist:mac` if the packaged app is older than the last src/ change (Claude says when).
2. **claude-a signed in?** (`bash spikes/shared/signin.sh claude`, ending with MATCH). Close every Claude Code session (this one too) and
   other agent sessions: the (a) report channel is the system log, and their sandbox denials would only make rows `unverified`.
3. If `~/.xaibo-spike-profiles/claude-nr` exists from an earlier run, delete it (the run refuses to start otherwise).
4. `bash spikes/v1c-mcp-q/run.sh jq claude` (**2 prompts**, budget 3: p1 without an allowance, p2 with the disposable `--allowedTools` only
   when p1 was blocked; ~5 min; no typing). Your user must be able to run `log show` (an admin account can).
5. If it stops or is killed: `bash spikes/v1c-mcp-q/run.sh recover` and tell Claude. A message about a left route entry, a seed that could
   not be put back or a changed credential file: tell Claude before anything else.
6. **Send Claude** the MATCH lines and the rows printed after "reduce" only (group, criterion, result, reason, shapes).
7. After Claude's review delete `.cache/spike-results/v1c-mcp-q/raw/jq` (check kept credential-named files first, as for discover) and, if
   still there, `~/.xaibo-spike-profiles/claude-nr`. What the CLI left in claude-a (the plugin cache with a revoked registration, backups, an
   empty `enabledPlugins`/registry structure, a `.claude.json` key) is Claude's D-C-12 residue: it is harmless and stays unless you remove it
   yourself (`cli-writes` lists the classes).

## T11 part (record N r2.1 Part B, V1C-T11; D-C-15, Q-N1)

`bash spikes/v1c-mcp-q/run.sh t11 codex|claude|agy` (collector `t11.ts`, rows `t11-criteria.ts`): one agent per run on its signed-in
disposable profile (codex-a, claude-a, agy-a), **3 prompts, hard cap, no retries** (the collector builds every argv and journals each start
before launching it; a 4th start, a repeat or a start out of order is refused). In order: init (raw dir, journal, active marker, synthetic
store with run-specific refs, packaged helpers), version pre (pinned: codex 0.160.0, claude 2.1.340, agy 1.5.6; a mismatch stops), guard
snapshot, the sole-source check (nothing xaibo anywhere the agent reads), **b0** "Reply with the single word OK." with no registration on
the agent's default model, the production install through Xaibo's route exactly as the J-Q parts run it (codex: `block.ts` qInstall;
agy: `jq.ts` install; claude: `jq-claude.ts` install under deny.sb), **b1** the same prompt registered without an allowance, passing the
model the agent reported in b0 (claude `--model`, codex `-m`, agy `--model` only when its stream reported one), **b2** the four read tools
(sessions, session on the first sessions ref, search "alpha", usage kind sessions) once each under the narrowest exact allowance (claude
`--allowedTools` the four `mcp__plugin_xaibo-mcp_xaibo__*` names; agy four disposable `mcp(xaibo/<tool>)` rules in its settings.json,
restored with the rest of agy-a; codex none, as Part Q), the production removal (revoke first), restore, version post, guard compare.
Every Claude start sets `ENABLE_TOOL_SEARCH=false` [N4]. Codex's own rollout (exactly one new file under codex-a's sessions) is copied
into raw right after its start.

Rows (enums only): version, sole, install, b0, b1 (a valid stream, zero tool calls, exactly one model request with its first-request usage),
comparable (same pinned version; b0 without a model argument, b1 = b0's argv plus exactly the model b0 reported; b0 and b1 report the
same model; the same context apart from the registration: Codex the rollout's developer/user messages before the prompt and its
world_state, Claude the init event without ids, tools, MCP servers and xaibo-mcp's own entries, a proxy for its invisible system prompt), inclusion (claude: env set, b1's init lists the four tools, no tool-search tool), b2 (four completed calls, one per tool,
correlated by call id; sessions exactly the granted refs, session on a granted ref, search refs within the grant, no ungranted ref in any
answer; nothing else called), b2-launched and b2-lsof (supplementary: the registrations the agent launched and a non-loopback socket on
them), removal, guard, restore, credential-changed, pass (version, sole, install, b2, removal, guard).

**M10 [N3, N4]:** `m10` is `measured` with `delta` = U1 - U0 of the first model request, or `unavailable` with a reason. Sources: Claude
the first assistant event's `message.usage` (input + cache creation + cache read; one request = one distinct `message.id`); Codex the
rollout's single `token_count` with `info.last_token_usage` inside the sole turn, `input_tokens` only (it already includes cached input;
`exec --json` `turn.completed` is a raw cross-check); agy `unavailable: no-verified-usage-source` (its stream carries usage fields whose
per-request meaning is not verified). b0 or b1 invalid -> `pair-invalid`, model or argv drift or a missing context -> `not-comparable`, context drift -> `context-drift`, Claude inclusion not
verified -> `deferred-or-inclusion-unverified`. **Q-N1:** the evidence `evidence/v1c-mcp-q-t11-<agent>.json` is a closed allowlist whose
only number is `m10.delta` (a test walks it); U0/U1, their components, the cross-check and the model names stay in
`raw/t11/jq/discover/<agent>/t11-m10-private.json`. Attribution limits: a single pair; prompt drift between starts, server instructions and
tool-name prefixes are inside the delta.

Raw: `.cache/spike-results/v1c-mcp-q/raw/t11/jq/discover/<agent>` for all three (block's codex part is rebased there; one active marker).
On every exit path the EXIT trap waits for owned processes (fail closed), then the reused part's own finish: codex block's (the production
removal measured if it was not, config.toml back), agy jq's (agy-a, the project and the data dir back to the recorded state), claude
jq-claude's (`t stop`, `tsbx cleanup`, Claude's own files classified, never restored: D-C-12).

### Owner runbook (T11)

1. `npm run dist:mac` if the packaged app is older than the last src/ change (Claude says when).
2. **The profile signed in?** (`bash spikes/shared/signin.sh codex|claude|agy`, ending with MATCH). Close every session of that agent.
3. `bash spikes/v1c-mcp-q/run.sh t11 codex`, then `... t11 claude`, then `... t11 agy` (**3 prompts each, 9 in total**, ~3 min each, no
   typing). Each run uses the profile's default model for b0 and pins b1 and b2 to the model b0 reported.
4. If one stops or is killed: `bash spikes/v1c-mcp-q/run.sh recover` and tell Claude (no rerun without Claude: the prompt budget is spent).
5. **Send Claude** the MATCH lines and the rows printed after "reduce" (agent, criterion, result, reason, and the M10 line).
6. After Claude's review delete `.cache/spike-results/v1c-mcp-q/raw/t11` (check kept credential-named files first, as for discover).

## Privacy

Raw (`.cache/spike-results/v1c-mcp-q/raw`, 0700/0600) holds the event streams, inventories (hashes), journal and backups of the
disposable profiles' non-credential files; it stays local, only the owner runs reduce, and it is deleted after review. Evidence keeps
criterion, result, reason and file-name enums, exact agent versions and key paths in a fixed vocabulary (every other segment `<dyn>`): no
value, id, path, email, count, timestamp or port; the one owner-approved exception is the T11 evidence's `m10.delta` (Q-N1). Nothing reads real agent stores; the guard's config-hash and credential-stat reads are the
approved detection control (D-P0-01). Xaibo's helper makes no outbound connection; the agents' own traffic is outside Xaibo's P2/M6
guarantee.
