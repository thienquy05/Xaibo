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

## Privacy

Raw (`.cache/spike-results/v1c-mcp-q/raw`, 0700/0600) holds the event streams, inventories (hashes), journal and backups of the
disposable profiles' non-credential files; it stays local, only the owner runs reduce, and it is deleted after review. Evidence keeps
criterion, result, reason and file-name enums, exact agent versions and key paths in a fixed vocabulary (every other segment `<dyn>`): no
value, id, path, email, count, timestamp or port. Nothing reads real agent stores; the guard's config-hash and credential-stat reads are the
approved detection control (D-P0-01). Xaibo's helper makes no outbound connection; the agents' own traffic is outside Xaibo's P2/M6
guarantee.
