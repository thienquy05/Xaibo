# Gate M record (v1-M Missions)

Post-freeze evidence for Gate M (plan §2.4 step 6, V1M-T18). The frozen tree is the gate SHA; this file is the only change in the gate-record commit.

| Item | Value |
|---|---|
| Gate SHA | `48fd3ee` (branch `feat/v1m-missions`) |
| Baseline | `master` at `08cac84` (PR #26 merge; review baseline) |
| Freezes | `d648d63` (first, D-M-48; Codex round 1 reject), `da86391` (GM-1..GM-6, D-M-49; Codex round 2 reject on three remainders), `3e6df0d` (GM-7; Codex round 3 approve), `b6d9a33` (GM-8, D-M-50; full suite below), `48fd3ee` (GM-9, test-only) |
| Fix commits | GM-1 `bb722b6`, GM-2 `5fd681e`, GM-3 `2e002af`, GM-4 `fd4db1f`, GM-5 `47f4983` (runs 315-319), GM-6 `b651b6b` (test-only), GM-7 `a01f097` (run 320), GM-8 `ae025ef` (run 321), GM-9 `397259f` (test-only) |
| Scope approved | The narrowed Gate M on the S evidence only (D-M-39, DL-4): pinned Claude Code 2.1.332 author and reviewer; dispatch stays unavailable until T05 provisioning; every R-class part deferred to the production stage |
| Owner decision | **Approved** 2026-12-01 on `48fd3ee` ("approve gate M"), with the proposed dispositions of the ledger below |
| Push / PR | _pending owner request_ |

Environment: Apple Silicon, 10 cores, 16 GiB, Darwin 27.2.0. Clean clone of the frozen SHA under the repo `.cache/`, `npm ci`, every cache in the repo `.cache/`, run unsandboxed with the machine kept awake and no external CPU load.

## Full suite on `b6d9a33` (GM-8 freeze), plus E2E on `48fd3ee`

`48fd3ee` differs from `b6d9a33` only by GM-9 (two E2E specs wait for ready states) and the docs re-freeze, so the node, Electron, audit and perf results carry over; the E2E suite was re-run on `48fd3ee`.

| Check | Result |
|---|---|
| ci, lint, typecheck, build, `dist:mac` | pass |
| `npm test` | 2856/2856 |
| `test:electron` | 1110/1110 |
| `test:e2e` on `b6d9a33` | 101/103: add-agent.spec.ts:167 and grants.spec.ts:41, two pre-existing timing races (pressed before the ready state; both fail before and after GM-8), fixed test-only in GM-9 (5/5 runs each) |
| `test:e2e` on `48fd3ee` | 102/103: usage-access "wide x complete" flake, passes 9/9 twice alone |
| `gate-audit`, `gate-audit --missions`, `mission-audit`, `helper-audit` (M6) | pass: 0 non-loopback attempts |
| `privacy:scan -- --all`, `--history`; `fixtures:lint`; `spike:test` | pass |
| Coverage (`src/**`) | 95.14 % lines, 90.15 % branches, 92.26 % functions (threshold 80); the one failure is the known `claude-plugin-setup` 2b env test that sees `NODE_V8_COVERAGE` (passes in `npm test`) |
| perf T0 `live --missions` (declared mission load) | M1 p95 132 ms, M2 p95 82-96 ms, M11 hook pass, missions processed at boot; **M11 file-only: accepted miss (D-P3-19)**, the only failed check |
| perf `cold --missions` | pass: M12 p95 415 ms, tray 27 ms, M13 80 ms, a running run reconciled at every measured boot |
| perf `m16 --missions` | pass, 0 output bytes |
| `git status` after the suite (clone and repo); new `~/Library/Caches` entries | 0 lines; 0 entries |
| Packages | none added since the baseline |

Earlier freezes (`d648d63`, `da86391`, `3e6df0d`) ran the same suite; their logs are in `.cache/gateM-results-<sha>/` (local). Not run on this branch: the MVP perf matrix (T1, TP, M5, usage tiers), whose paths mission code does not touch (DL-23).

## Gate M checklist (plan v1-M), on `48fd3ee`

- [x] Scope: only the pinned Claude author and reviewer qualify; Codex and agy have no launch route and show as disabled; no automatic merge (GM-EC123, GM-EC128, GM-M19).
- [x] S-39 split: GM-EC111 pass; interactive, copy and link cases and S-40 are v1-A.
- [x] Authority: GM-EC121, GM-EC122, GM-EC136 pass; external edits pause; storage errors halt and Stop is still answered.
- [x] Verifier, S part: deny-default check profile, canary controls, content-complete snapshots (GM-EC124); refuses as `verifier-unavailable` without the containment record. **R part deferred** (separate check principal, escape controls on real principals; D-M-39).
- [x] Supervision, S part: leases, quarantine, M20 harness 0.07-2.3 s to a confirmed stop, hung service 2.08 s (D-M-35), takeover pauses the run (GM-EC127, V1M-T18a). **R part deferred** (real uids, daemon exceptions, packaged 5 s stop; T17d).
- [x] Evidence and accounting: every EC-121..136 and M19..M22 row has a disposition (progress §3e); GM-EC133 accepted (D-M-47); GM-EC134 pass.
- [x] Publication: no host transport, publication journal or merge route; PR preparation is local.
- [x] MIS7 threat model and independent security review: threat model below; the independent review is this gate's Codex and Claude review; privacy and secret scans pass on the full history; no new packages.
- [x] Packaged regressions: clean-checkout suite above.
- [x] Process audit, S part: M6 audits pass; M7/M16 unchanged. Provider transport under M21 with live agents: T17e (deferred).
- [x] Interference at rest: M1, M2, M12 with the declared mission load; GM-M12 "run active" needs provisioned principals (T17d, deferred).
- [x] Real-browser acceptance: Missions E2E specs, the full approval sheet (missions-approval.spec), Missions visual baselines (light, dark, 1440x900, 640x560, 320 px, 200 % text).
- [x] Freeze and reviews: Codex first review, Claude second review, owner stop (below).
- [x] Honest outcome: disabled and deferred items listed below; no full-scope PRD completion claim.

## MIS7 threat model (summary)

The full model (23 threats, from the security-reviewed unit designs and S18) was part of the review package and is not committed. Status at the gate:

- Mitigated on the S evidence: TM-01..TM-03, TM-05, TM-06 (takeover by V1M-T18a), TM-07..TM-14, TM-16..TM-21, TM-23 (GM-EC133 accepted gap).
- Accepted: TM-04 same-family review (D-M-03, D-M-04); TM-15 retention over-retention (D-M-12, D-M-42), with the Q41 approval-time disclosure still to build (DL-5).
- TM-22 supply chain: no new packages since the baseline; the launcher is built from in-repo source; the Claude binary is pinned by hash; secret and privacy scans pass on the full history. The installed Claude copy is trusted once pinned (D-M-17).
- Deferred to the production stage (R class, D-M-39): the real-uid M20 stop and GUI-session negative controls, the launcher-path control matrix, GM-M6 R and GM-M21 R with live traffic, GM-M12 "run active", the Record baseline E2E, live R1-R5, the D-M-19/D-M-20 live behaviour questions. Dispatch is unavailable until then.
- Not claimed: freedom from vulnerabilities; isolation from same-user fully trusted code; any containment, egress or stop guarantee on real principals before the R class runs; confidentiality from the provider; automatic merge, publication or Codex/agy/lead/research/integrator qualification; a hard spend budget; complete secret masking; Windows or Linux behaviour.

## Reviews

| Step | Reviewer | Scope | Verdict |
|---|---|---|---|
| Round 1 (13 chunks a-m) | Codex | `08cac84..d648d63` | b, c, d, e, h reject; a, f, g, i, j, k, l approve with fixes; m not run (usage limit). 27 code and test findings, each verified by fresh agents (none refuted) |
| Fixes 1 | Claude, GM-1..GM-6 (runs 315-319 + test-only) | every round-1 finding (D-M-49) | fresh code and security reviews per unit, fixes RED-first |
| Round 2 | Codex | fix diff `d648d63..da86391` + chunk m | reject: 27/29 fixed, b3 (target moved) and f3 (tasks-only Retry) partly; chunk m one minor (spike process listing) |
| Fixes 2 | Claude, GM-7 (run 320) | b3, f3, chunk m | code and security review approve with fixes, adopted; fix-only re-review approve |
| Round 3 | Codex | `da86391..3e6df0d` | approve: b3, f3, chunk m fixed; no new findings |
| Second review | Claude (three fresh reviewers: service, main/native, renderer) | `08cac84..3e6df0d` + Codex findings | service approve; main/native approve; renderer approve with fixes: one major (approval sheet and native consent printed policy values as raw JSON; the GM-EC134 stub could not catch it) |
| Fixes 3 | Claude, GM-8 (run 321, D-M-50) | the second-review major | plain-word policy values; code and security review approve with fixes (quote non-token strings), adopted |
| GM-8 check | Codex | `3e6df0d..b6d9a33` | approve, no findings |
| GM-9 | Claude (fresh root-cause investigation) | two E2E specs, test-only | pre-existing timing races, not GM-8; test waits fixed; no product change, no separate Codex check |

## Finding dispositions

- Fixed: all 27 round-1 findings (GM-1..GM-6), the round-2 remainders b3, f3 and chunk m (GM-7), the second-review major (GM-8), the two E2E races (GM-9), and every review fix adopted inside those units.
- Owner, decided at this gate (proposed dispositions):
  - DL-5 Q41 approval-time expiry disclosure: build before dispatch is enabled, with T05 provisioning.
  - DL-6 Q41 reading (evidence can outlive 45 days while the app is off): accepted.
  - DL-7 the binding consent is main's native message box, the renderer sheet a read-only preview: accepted.
  - DL-19 S18 spike leftovers (per-user `distnoted`; Codex trusts exec repositories): spike evidence only; Codex stays disabled.
  - DL-20 timing tests under external CPU load: accepted; gate suites run on a quiet machine.
  - DL-22 lead-role qualification (V1M-T19): skipped.
  - DL-23 MVP perf matrix not re-run on this branch: accepted.
  - DL-24 threat model: summarized above.
  - DL-25 focus after a cancelled native consent lands on Close: known Low, carried to the next renderer unit.
  - DL-26 a prepared PR whose target the owner later moved still counts as PR ready in the views (integrate refuses target-moved): accepted as disclosed.
- Owner, decided before the freeze (D-M-47): DL-1 fixed (V1M-T18a), DL-2 accepted, DL-3 fixed, DL-4 confirmed (S evidence only).
- Agent rows DL-8..DL-18 (D-M-06, D-M-39): post-gate cleanup unit, T17d/T17e, or accepted, as listed in progress §3f.
- Disabled, never passed: automatic merge and the integrator resolution worker (DL-21, D-M-03).
- Second-review notes carried to the post-gate cleanup unit: Missions page tokens lack "at least"; the shown uninstall commands leave locked worktree entries; `measureResolution` skips `open()` (no production caller); a forBase supersede parks dependents built on the old chain (fails closed).
- Owner-deferred to the production stage (D-M-39): T05 provisioning, V1M-T17d, V1M-T17e and every R-class Gate M part; earlier US-8 and OQ-P6-1 (D-P7-10).
