# Gate C record (v1-C Xaibo MCP server)

The frozen tree is the gate SHA; this file is the only change in the gate-record commit.

| Item | Value |
|---|---|
| Gate SHA | `0c76449` (branch `feat/v1c-mcp`; tree `3309370`) |
| Baseline | `master` at `070713e` (PR #36 merge; merge-base and review baseline) |
| Freezes | `cbb2220` (first, after step 0; was `24d3d0e` before the D-C-17 reword; Codex round 1), `7f3abc7` (GC-1), `0c76449` (docs: commit citations after the reword); after the approval: `ec6488a` (GC-2, spikes only, Codex round 2) |
| Fix commits | GC-1 `7f3abc7` (hotfix run 416; RED 1720 -> GREEN 1721, 4390/4390); GC-2 `ec6488a` (`spikes/v1c-mcp-q` only, not harness-gated; each fix test-first, spike tests 109 pass, 1 skip needs `ps`); step 0 `cbb2220` (version and terms checks, ponytail findings carried, harness status, graphify; D-C-16) |
| History | Message-only reword of `070713e..HEAD` removing `Claude-Session:` lines (D-C-17; trees unchanged; local backup branch `backup/v1c-pre-reword` to delete after the gate with the owner's OK) |
| Scope approved | v1-C per the V1C-T01 phase setup (D-C-01), design §6.17 (D-C-02), records A-N (D-C-03..D-C-15): legacy MCP stdio server (2025-11-25, 2025-06-18) as a rolldown-bundled SEA with the `xaibo-mcp` shim, read-only DB, grants checked per call, four read tools + interrupt-only control (D1), live/offline state, labeled results (EC-36), MCP egress canaries, registration for Codex, agy and Claude (disposable profiles; `MCP_PLUGIN_REAL` false), Gemini CLI Unavailable (D-C-11) |
| Owner decision | **Approved** 2026-12-10 on `0c76449` ("yes, go ahead"), with the proposed dispositions below; Codex round 2 deferred to after its quota reset, before push/PR (D-C-18), then run 2026-12-10 (D-C-20) |
| Push / PR | Owner request 2026-12-10 (D-C-20): Codex round 2, then PR to `master`, merge on green |

Environment: Apple Silicon, 10 cores, 16 GiB, Darwin 27.2.0, Electron 45.2.3 (Chrome 156.0.8078.80). Clean clone outside the repo (`DARWIN_USER_TEMP_DIR`), `npm ci`, every cache in the repo `.cache/`, run unsandboxed.

## Full suite on the gate code

Clone at `68391c2` (= `7f3abc7` before the reword, same tree) for ci..gate-audit --missions; the machine slept overnight mid-run (wall-clock jumps ~1,000 s in timed tests; NetLog logged 7 `NETWORK_MAC_OS_CONFIG_CHANGED` events on wake, failing that gate-audit --mcp run), so every step from `test:electron` and `gate-audit --mcp` onward was re-run on `0c76449` (docs-only over the same code; checked: no non-docs diff) in the same clone under `caffeinate -i` (`.cache/gateC-resume.sh`).

| Check | Result |
|---|---|
| ci, lint, typecheck, build, `dist:mac` | pass |
| `npm test` | 4390/4390 in the clone; harness GREEN 1721, 4390/4390 |
| `test:electron` | 1450/1450 (the slept run had one EC-11 timing failure) |
| `test:e2e` | 135/135 on the packaged app (incl. MCP opt-in, MCP control, agents-panel baselines with the Xaibo MCP row) |
| `gate-audit`, `--pty`, `--missions` (M6) | pass: 0 non-loopback attempts; NetLog 0 non-loopback events |
| `gate-audit --mcp` (M6 with the MCP process, S10 re-run Part A) | pass on `0c76449`: A1-A8, whole, killed, lsof (0 non-loopback samples), controls before/quit/after fired, service exit 0 at quit; helpers unverified at quit 4 (DL-C2) |
| `mission-audit` | pass on re-run (0 attempts both layers); the first run had one seatbelt-layer test failure with 0 attempts at load ~5.5 (DL-C5) |
| `helper-audit` | pass: 44 cases, 0 attempts |
| `privacy:scan -- --all`; `fixtures:lint` | pass |
| `privacy:scan -- --history` (single-branch clone, so local backup refs are not scanned) | one finding: the email in the message of `82d78b3` (`master` dependabot commit; DL-A13 class) |
| `spike:test` (250/250), `spike:test:unsandboxed` (21/21) | pass |
| Coverage (`src/**`) | 94.62 % lines, 90.16 % branches, 90.52 % functions (threshold 80); 47 coverage-only failures (DL-A14 class: `NODE_V8_COVERAGE` in child environments) |
| import-hold (6 MiB guard), corpora t1mix, ec15 | pass / generated |
| perf T0 live | M1 p95 ~134 ms, M2 pass, M11 hook pass; **M11 file-only: accepted miss (D-P3-19)** |
| m16 (200 runs), cold (M12 p95 ~479 ms, tray ~45 ms, M13 ~83 ms) | pass |
| M4/M5 | pass (incl. m4Footprint) |
| TP | pass, every check |
| Packages | `rolldown` 1.2.18 MIT (D-C-02); no other change since the baseline |
| Caches | no new Electron or Xaibo cache outside the repo (only Claude Code's own MCP logs) |

Logs: `.cache/gateC-results-<sha>/`, `.cache/gateC-codex-r*.out` (local).

## v1-C gate checklist (plan V1C-T12)

- [x] S10 re-run with the MCP process clean: V1C-T11 Part A (`gate-audit --mcp`, above) and Part B (Codex 0.160.0, Claude 2.1.341, agy 1.5.6; `phase0_spikes.md` S10-MCP).
- [x] MCP path in `sanitize()` and the canary set (V1C-T05a, V1C-T10: `canary: mcp`, 0 leaks); M6 (above) and M9 re-measured with it.
- [x] EC-34, EC-36, EC-37, EC-65, EC-75: unit and integration suites above, incl. cost metadata, coverage and history grants (GC-1 adds the EC-34 boundary and EC-75 usage-kind tests).
- [x] M10: 4 read tools (+ `control` only when enabled); every response <= 8 KiB (cap suite and fuzz); tool-definition overhead `~est` shown before opt-in. Measured per-agent token delta: **unavailable** for all three agents (DL-C1).
- [x] MCP opt-in E2E green with disclosure visible; baselines added.
- [x] GS complete for this stage: Codex round 1 (6 of 7 chunks; chunk e cut by the usage limit), GC-1, Claude second review (round 1), Claude stand-in first review of chunk e, license recorded (`rolldown`), owner stop. Codex round 2 (D-C-18) run 2026-12-10 (D-C-20): chunk e reject -> GC-2 `ec6488a` -> fix-check approve; GC-1 fix-only approve with fixes (DL-C12).

## Reviews

| Step | Reviewer | Scope | Verdict |
|---|---|---|---|
| Round 1 (7 chunks a, b1, b2, c, d1, d2, e) | Codex | `070713e..24d3d0e` (now `cbb2220`) | approve with fixes on a, b2, c, d1, d2; reject on b1; e cut by the usage limit |
| Second review | Claude (fresh reviewers per area) | `070713e..24d3d0e` | findings R-ab2-1/2, R-b1-1/2, R-c-1..5 |
| Triage | two fresh opus verifiers | round 1 + second review | 21 findings held (minor or nit after verification), b11 not a defect; see `.handoff/gateC-r1-triage.md` |
| Fixes 1 | Claude, GC-1 (run 416) | every held finding, E2E baselines | RED-first; code review fixes 1/2/3/5 in, nits 4/6/7 carried (DL-C7) |
| Chunk e stand-in | Claude (fresh opus security reviewer, D-C-18) | `070713e..0c76449 -- spikes/v1c-mcp-q` | approve with fixes: e1 minor (T11 Codex `credential-changed` row reported verified/no but never measured: block journal never sets it), e2 minor (b2 `search` grant check vacuous: seeds hold no 'alpha' text), e3 minor (`block.ts` restore deletes added entries without the credential check), e4 minor (`setup-plans.ts:186,189` cite pre-reword `cd153e4`/`9953d17`, should be `086ed4e`/`1eacae6`; the J-Q Claude evidence file now holds only the 2.1.341 run), e5/e6 nits; e1 and e4 confirmed by Claude |
| Round 2: chunk e | Codex | `070713e..0c76449 -- spikes/v1c-mcp-q` | **reject**: e1 major (`block.ts` inventory read credential-file content), e2 major (C1 restore and the final cleanup could delete credential files), e3 minor (prompt exit codes ignored by Q-P1/Q-P2/Q-L and Part Q start P), e4 minor (Part Q audit reduced a partial or duplicated exchange), e5 nit (`prompts` count in the jq-claude evidence) |
| Round 2: GC-1 fix-only | Codex | `cbb2220..7f3abc7` | **approve with fixes**: 18 of 22 ids closed; r2-1 minor (`mcp-scopes.ts:51`: skipped over-long identities can stall candidate paging); c1, R-c-4, R-c-5 fixed but their regression tests missing (DL-C12) |
| Fixes 2 | Claude, GC-2 `ec6488a` | e1-e5 | test-first per finding; spike tests 109 pass, 1 skip |
| Round 2 fix-check | Codex | GC-2 diff | **approve**: e1-e5 closed, no new findings |

## Finding dispositions (approved 2026-12-10)

- Fixed: every held round-1 and second-review finding (GC-1).
- DL-C1 M10 measured token delta unavailable for Codex, Claude and agy (context drift in b0/b1: Codex plugin skills, Claude account connector loading; agy has no verified usage source). Shown `~est` stands. Proposed: accept; re-measure when a drift-free profile exists.
- DL-C2 Electron helpers ending at quit unverified (4 at quit; service exit 0). Proposed: accept, same as T11.
- DL-C3 `MCP_PLUGIN_REAL` false: Claude MCP Unavailable on real profiles (P6-T12 item 2 (a) negative, Q-M3); D-C-12 exception (Claude's plugin commands write .claude.json and leave removal residue). Decided; recorded here.
- DL-C4 Gemini CLI MCP Unavailable (D-C-11). Decided.
- DL-C5 load-sensitive timings: EC-11 never-acks (`test:electron`), EC-63/M7 and sanitize S5-1 (`npm test` at load ~16-20), one mission-audit seatbelt test (0 attempts); each passes alone or on re-run. Proposed: accept (DL-A class).
- DL-C6 38 /ponytail-review simplification items (~181 lines) and the Claude plugin-route scope note: post-gate cleanup unit.
- DL-C7 GC-1 code review nits 4, 6, 7: same cleanup unit.
- DL-C9 Codex round 2 deferred (D-C-18, owner 2026-12-10: "skip its review for this stage and we will come back later"); a reject then reopens the gate with RED-first fixes. **Closed** 2026-12-10 (D-C-20): run before push; chunk e reject fixed by GC-2 (fix-check approve).
- DL-C11 Part Q committed evidence (`spikes/v1c-mcp-q/evidence/v1c-mcp-q.json`, verified h2, D-C-09) was reduced by the pre-GC-2 judge. The retained raw records neither start P's exit nor exchange validity, so under the GC-2 judges C-Q2, C-Q3 and C-Q4a cannot be re-confirmed from it (re-reduced in memory: `negative:C-Q3`; the committed file is left as produced). Codex 0.160.0 with the MCP process is corroborated by T11 Part B (`6052249`, every row verified). Proposed: accept; a fresh Part Q live run (`run.sh codex`, codex-a) re-confirms it when the owner wants.
- DL-C12 GC-1 leftovers from Codex round 2 (approve with fixes): r2-1 `src/service/mcp-scopes.ts:51` enforce the UTF-16 cursor eligibility before the SQL `LIMIT` and add an all-skipped boundary regression; regression tests for c1 (reload that never replies), R-c-4 (file sheets counted in modals), R-c-5 (checkbox interaction with details outside the label). Post-gate cleanup unit.
- DL-C10 Chunk e stand-in findings e1-e6 (spike judges and evidence, not shipped code): carried to the post-gate cleanup unit; e1 recorded here: the T11 Codex `credential-changed` row is **not measured** (the committed `verified no` is not evidence; the raw runs were deleted after review, so it cannot be re-reduced); e4 fixes the `setup-plans.ts` citations to `086ed4e`/`1eacae6` in the same unit.
- DL-C8 `backup/v1c-pre-reword` and `refs/original`: delete after the gate with the owner's OK.
- Known, unchanged: M11 file-only (D-P3-19); coverage-only failures (DL-A14); `82d78b3` history email (DL-A13); DL-B9 owner reducer re-run open.
- Owner-deferred to the production stage, unchanged: T05 provisioning, V1M-T17d/T17e, R-class Gate M parts, Q41 disclosure (D-M-39); US-8, OQ-P6-1 (D-P7-10).
