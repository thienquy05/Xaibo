# Gate A record (v1-A embedded terminal, owned controls, ACP, interactive worktrees, terminal status)

Post-freeze evidence for the v1-A gate (plan §2.4 step 6, V1A-T08). The frozen tree is the gate SHA; this file is the only change in the gate-record commit.

| Item | Value |
|---|---|
| Gate SHA | `aaadca2` (branch `feat/v1a-embedded-terminal`) |
| Baseline | `master` at `54c1ef3` (PR #29 merge; review baseline) |
| Freezes | `0bb16c7` (first; Codex round 1 reject), `3daa1fe` (GA-1..GA-5; Codex round 2 reject), `53e2582` (GA-6; Codex round 3 reject on one major; full suite below), `6130307` (GA-7; Codex round 4 reject), `aaadca2` (GA-8; Codex round 5 approve) |
| Fix commits | GA-1..GA-5 `df35e8d` (runs 347-350 + test-only GA-5), GA-6 `8920e22` (run 351), GA-7 `d96656b` (run 352), GA-8 `997b002` (run 353); step 0 probes and drift fixes `9c6c1ba`, `ee22efa`, `a049036` (test-only) |
| Scope approved | v1-A per the V1A-T00 phase setup (D-A-01) and D-A-10: S2 embedded terminal, Codex app-server control (S-29), ACP for agy 1.5.6 only (S-30), interactive worktree launch with ignored-file copy (S-39 interactive part, S-40), terminal status facet (EC-112) |
| Owner decision | **Approved** 2026-12-03 on `aaadca2` ("approve"), with the proposed dispositions of the ledger below |
| Push / PR | _pending owner request_ |

Environment: Apple Silicon, 10 cores, 16 GiB, Darwin 27.2.0, Electron 45.2.3. Clean clone of the frozen SHA under the repo `.cache/`, `npm ci`, every cache in the repo `.cache/`, run unsandboxed with the machine kept awake.

## Full suite on `53e2582`, plus targeted checks on `aaadca2`

`aaadca2` differs from `53e2582` by GA-7 and GA-8 (a few lines in `generic/acp.ts` and the renderer refusal texts, with tests) and docs, so the audit and perf results carry over; the checks the delta can affect were re-run on the final tree.

| Check | Result |
|---|---|
| ci, lint, typecheck, build, `dist:mac` | pass (`53e2582`); lint, typecheck, `dist:mac` pass again on the final tree |
| `npm test` | 3594/3594 (`53e2582`); harness GREEN 1549 on the final tree |
| `test:electron` | 1275/1277 on both trees: load-sensitive timing tests (6 MiB event-loop hold; EC-11 never-acks on `53e2582`, EC-71 tail move on the final tree), which pass alone (10/10) |
| `test:e2e` | 122/122 (`53e2582`); `worktree-launch`, `acp-controls`, `owned-controls` 12/12 on the final tree |
| `gate-audit`, `gate-audit --pty`, `gate-audit --missions`, `helper-audit` (M6) | pass: Xaibo processes 0 non-loopback attempts; the PTY control's attempt killed and attributed to the agent subtree; NetLog 0 non-loopback events |
| `mission-audit` | seatbelt layer pass; channel layer one v1-M load-sensitive test failure with 0 recorded attempts (DL-A22) |
| `privacy:scan -- --all`; `fixtures:lint`; `spike:test`, `spike:test:unsandboxed` | pass; `--history` one finding outside this branch (DL-A13) |
| Coverage (`src/**`) | 94.38 % lines, 90.16 % branches, 90.60 % functions (threshold 80); the failures are the coverage-only fake-agent cases (DL-A14) |
| perf T0 live | M1 p95 ~135 ms, M2 pass, M11 hook pass; **M11 file-only: accepted miss (D-P3-19)** |
| Owned paths (20 runs each) | Codex app-server launch -> region p95 ~195 ms, request -> card ~47 ms; agy ACP ~201 ms and ~47 ms (budgets 300 / 250 ms) |
| m11-launch, m16, wt-copy, cold (M12, tray, M13) | pass |
| M4/M5 with one live PTY (300 s phases, 50 live sessions) | overview ~217 MiB, window closed ~229 MiB (pass), workspace footprint unavailable this run (DL-A17); across six v1-A runs window closed ~224-256 MiB against ~238 MiB (DL-A21) |
| TP (M14, 600 s) | pass |
| Packages | `node-pty` 1.1.0 MIT, `node-addon-api` 7.1.1 MIT, `@xterm/xterm` 6.0.0 MIT, `@xterm/addon-fit` 0.11.0 MIT, `@xterm/addon-unicode11` 0.9.0 MIT, `lucide-react` 1.85.0 ISC; no other change since the baseline |

Logs: `.cache/gateA-results-<sha>/` and `.cache/gateA-final-*.log` (local).

## v1-A gate checklist (plan v1-A), on `aaadca2`

- [x] S2 passed and recorded (D-A-02); S2 packaged criteria pass (input, resize, Unicode, Ctrl-C, exit, close/reopen, Quit).
- [x] EC-68, EC-69, EC-88: integration against the pinned app-server schema and the fake ACP agent, the T05 live check (D-A-14), E2E `owned-controls`, `acp-controls`, `embedded-terminal`.
- [x] MVP regressions incl. EC-20, EC-76, EC-84 with embedded spawns: full E2E above.
- [x] M6 by process tree: `gate-audit --pty`; app-server and ACP paths per DL-A1.
- [x] Visual baselines and A11Y for the terminal panel (T03c, T12c, D-A-13).
- [x] T02 design delta 4 and 5 approved (D-A-05).
- [x] EC-111 interactive and copy cases, EC-112: integration and E2E `worktree-launch`; App. E #29 measured (DL-A5).
- [x] GS complete: Codex first review, Claude second review, owner stop (below); licenses above.

## Reviews

| Step | Reviewer | Scope | Verdict |
|---|---|---|---|
| Round 1 (11 chunks a-k) | Codex | `54c1ef3..0bb16c7` | reject on 10, approve with fixes on 1; 36 findings (26 major); verified by three fresh agents: 34 hold, h1 refuted, c1 to the owner (DL-A15) |
| Fixes 1 | Claude, GA-1..GA-5 (runs 347-350 + test-only) | the 34 findings | RED-first; fresh review approve with fixes (1 major, 7 minor), adopted |
| Round 2 | Codex | `0bb16c7..3daa1fe` | reject: d2, e2, f3, k3 open; b2, d1 to the owner (DL-A18, DL-A19) |
| Second review | Claude (three fresh reviewers: main, service, renderer) | `54c1ef3..3daa1fe` | all approve with fixes: 4 major (stale ACP control after a slow load; Quit waiting on an unanswered grant sheet; removal refused forever with a false reason; New worktree broken after 8 preview changes) and minors |
| Fixes 2 | Claude, GA-6 (run 351) | round 2 and the second review | RED-first; fresh review approve with fixes, adopted; R-S7 reverted (broke EC-88; `ponytail:` limit), R-S1 policy part DL-A20 |
| Round 3 | Codex | `3daa1fe..53e2582` | reject: d2, e2, f3, k3 fixed; R-S6 incomplete for `rawInput: null` |
| Fixes 3 | Claude, GA-7 (run 352) | R-S6 null case; honest in-use text from the Claude delta re-review | RED-first |
| Round 4 | Codex | `53e2582..6130307` | reject: R-S6 still partial with a non-null `rawInput`; minor: a GA-7 comment cut three refusal texts |
| Fixes 4 | Claude, GA-8 (run 353) | both round-4 findings | RED-first |
| Round 5 | Codex | `6130307..aaadca2` | approve, no findings |
| Final delta review | Claude (fresh reviewer, diff only) | `53e2582..aaadca2` (src, test) | approve; one low carried: non-array `toolCall.content` from a schema-breaking agent is not counted as content |

## Finding dispositions

- Fixed: every verified round-1 finding (GA-1..GA-5), the round-2 remainders and the second-review findings (GA-6) except R-S7 (reverted, `ponytail:` limit), the R-S6 remainders and the honesty items (GA-7, GA-8).
- Owner, decided at this gate (proposed dispositions):
  - DL-A1 M6 for the app-server and ACP paths by canaries and NetLog, not the kill profile: accepted.
  - DL-A2 Claude 2.1.335 no longer gets the probe answer (fail closed): accepted until a re-qualification unit after the gate.
  - DL-A4 25 simplification findings: first post-gate cleanup unit.
  - DL-A6 ACP for agy 1.5.6 only: accepted. DL-A7 EC-68 coverage limits as labelled: accepted. DL-A9 owner look at New worktree; test gap to the cleanup unit; residual accepted (D-A-12).
  - DL-A12 "No verified agent protocol support" in every Details: accepted; trimming is a cleanup option.
  - DL-A13 history finding outside the branch: noted; history not rewritten.
  - DL-A15 ACP content not stored: accepted.
  - DL-A18 permission cards answerable after a service restart: kept.
  - DL-A19 protocol launches block removal only while main runs: accepted.
  - DL-A20 uncertain-session removals stay refused: kept.
  - DL-A21 M4 with a live PTY borderline (~224-256 MiB against ~238 MiB): accepted with this evidence; a memory follow-up before production stays open.
  - DL-A23 honest in-use wording: kept; design line updated at the next design pass.
  - DL-A24 requests carrying `toolCall.content` cannot be allowed from Xaibo: accepted for v1-A; showing bounded, escaped content is a follow-up.
- Agent rows: DL-A3 done, DL-A5 cap unchanged, DL-A8, DL-A10, DL-A11, DL-A14 accepted, DL-A16 not seen again (0 events on later runs), DL-A17 unavailable readings, DL-A22 carried to the v1-M cleanup.
- Known lows carried: a post-copy scan cut short by its time bound is partial with no item saying why (`copy.ts`); non-array `toolCall.content` (final delta review).
- Owner-deferred to the production stage, unchanged: T05 provisioning, V1M-T17d/T17e, R-class Gate M parts, Q41 disclosure (D-M-39); US-8, OQ-P6-1 (D-P7-10).
