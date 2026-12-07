# Gate B record (v1-B OTLP receiver and OTel setup, Codex notify wrapper, Compare, context categories, Tools and skills inspector, local metrics)

Post-freeze evidence for the v1-B gate (plan §2.4 GS, V1B-T11; scope D-B-16). The frozen tree is the gate SHA; this file is the only change in the gate-record commit.

| Item | Value |
|---|---|
| Gate SHA | `c9e0439` (branch `feat/v1b-otlp-compare`) |
| Baseline | `master` at `d6ccac0` (PR #34 merge; merge-base and review baseline) |
| Freezes | `e85d4c1` (first, after step 0; Codex round 1 reject), `9b132d0` (GB-1; round 2 reject), `a8de489` (GB-2; round 3 reject), `cf84b25` (GB-3; round 4 reject), `ed82148` (GB-4; round 5 approve), `69ac8bf` (GB-5; round 6 reject), `77336b8` (GB-6; round 7 reject), `23695dc` (GB-7; round 8 reject), `c9e0439` (GB-8, revert of GB-7; round 9 approve; full suite below) |
| Fix commits | GB-1 `9b132d0` (run 380), GB-2 `a8de489` (run 381), GB-3 `cf84b25` (run 382), GB-4 `ed82148` (run 383), GB-5 `69ac8bf` (run 384), GB-6 `77336b8` (run 385), GB-7 `23695dc` (run 386, reverted), GB-8 `c9e0439` (run 387); step 0 `eec2d25` (version and terms checks, simplification findings carried, graphify), `e85d4c1` (Claude 2.1.337 `api-request-route` known, no false EC-04 drift; run 379), `1e63f81` (perf TP `--otlp` probe, test-only) |
| Scope approved | v1-B per the V1B-T00 phase setup (D-B-01) with design delta 6 (D-B-03) and S8 Pass-narrowed (D-B-08): loopback OTLP receiver and registration channels (S-19, EC-77), OTel exporter setup through Connect (EC-30), OTLP ingest with identity strip (EC-89), Codex notify wrapper (S-18, EC-29; contract verified D-B-13), Dashboard Compare (S-16), context category composition (S-33, EC-98), Tools and skills inspector, local metrics and Diagnostics (S-44); Gemini OTLP deferred; owner defaults D-B-05 and D-B-11 O1-O3 kept (D-B-15) |
| Owner decision | **Approved** 2026-12-07 on `c9e0439` ("approved"), with the proposed dispositions of the ledger below |
| Push / PR | _pending owner request_ |

Environment: Apple Silicon, 10 cores, 16 GiB, Darwin 27.2.0, Electron 45.2.3 (Chrome 156.0.8078.80). Clean clone of the frozen SHA under the repo `.cache/`, `npm ci`, every cache in the repo `.cache/`, run unsandboxed with the machine kept awake and no other heavy load.

## Full suite on `c9e0439`

`c9e0439` differs from `ed82148` (round 5 approve, full suite with the same known failures) by GB-5, GB-6 and the net-zero GB-7/GB-8 pair: the forwarder spool append (`forwarder.ts`), the perf TP harness (disk-full reopen click, gap and missing-hook diagnostics) and tests. The whole suite was re-run on the final tree.

| Check | Result |
|---|---|
| ci, lint, typecheck, build, `dist:mac` | pass |
| `npm test` | 3908 (3907 pass, 1 skipped, 0 fail) in the clone; harness GREEN 1637, 3908/3908 |
| `test:electron` | 1358 (1357 pass, 1 skipped, 0 fail) |
| `test:e2e` | 129/129 on the packaged app (incl. Compare, Context, inspector, integrations telemetry and notify rows, Diagnostics, visual baselines) |
| `gate-audit`, `gate-audit --pty`, `gate-audit --missions` (M6) | pass: Xaibo processes 0 non-loopback attempts; NetLog 0 non-loopback events; the PTY control's attempt killed and attributed to the agent subtree |
| `helper-audit` (M6, helpers incl. notify) | pass on `c9e0439` (main checkout, `dist:mac`, unsandboxed, run at the owner's request after the approval): 40 cases, 0 attempts, positive controls seatbelt TCP, seatbelt DNS and channel TCP fired, 0 failed; the clean-clone suite could not run it (official Node build missing in the clone's `.cache`) |
| `privacy:scan -- --all`; `fixtures:lint`; `spike:test` (146/146), `spike:test:unsandboxed` (18/18) | pass; `--history` one finding (an email in the message of `82d78b3`, a `master` commit before this branch; DL-A13 class) |
| Coverage (`src/**`) | 94.25 % lines, 90.23 % branches, 90.53 % functions (threshold 80); the 47 failures are the coverage-only cases (DL-A14 class): 14 Codex app-server and 32 ACP fake-agent cases, and one `claude-plugin-setup` case that sees `NODE_V8_COVERAGE` in the child environment |
| corpora t1mix, ec15 | generated |
| perf T0 live | M1 p95 ~133 ms, M2 pass (~83 ms), M11 hook pass (~149 ms); **M11 file-only: accepted miss (D-P3-19)** |
| m16, cold (M12 ~508 ms, tray ~45 ms, M13 ~82 ms) | pass |
| TP with OTLP ingestion and category jobs (`--otlp`, M14 600 s, EC-100 conditions) | pass, every check incl. `otlpStored`, `otlpAccepted`, `categoryJobs`; M1 steady p95 ~162 ms, M2 ~169 ms (restart window ~2.5 s each) |
| TP usage | **fails** m1 (steady p95 ~41 s), m2, queueAge, m5UnderLoad (max ~528 MiB vs 450 MB), statuslineStored, diskFullFaulted, hooksOnce; see DL-B1..DL-B3 |
| M4/M5 (300 s phases, 50 live sessions, receiver idle) | overview max ~246 MiB, workspace ~245 MiB (pass); **window closed max ~247 MiB against the 250 MB (~238 MiB) budget: m4Footprint fails** (DL-B4); CPU pass |
| Packages | `smol-toml` 1.9.1 BSD-3-Clause (D-B-02); no other change since the baseline |

Logs: `.cache/gateB-results-<sha>/`, `.cache/gateB-bisect-results/`, `.cache/gateB-codex-r*.out` (local).

## v1-B gate checklist (plan V1B-T11), on `c9e0439`

- [x] S8 passed and recorded: Pass-narrowed (D-B-08, `phase0_spikes.md` S8); S8-C11 evidence re-run by the owner open (DL-B9).
- [x] EC-29, EC-30, EC-31, EC-77, EC-89, EC-98: unit and integration suites above (`npm test`, `test:electron`), E2E integrations rows.
- [x] Egress canaries cover OTLP (M9, V1B-T10, EGRESS `otlp`); inspector evidence rules tested (V1B-T09a).
- [x] Compare E2E green with baselines (full E2E above).
- [x] Config round trip byte-identical for OTel and notify transactions (V1B-T04a, V1B-T06a safety nets and tests).
- [x] Receiver binds loopback only (bind address asserted, V1B-T03); M6 = 0 (`gate-audit` above).
- [x] GS complete: Codex first review (round 9 approve), Claude second review (below), license for `smol-toml` recorded, owner stop (approved 2026-12-07); `helper-audit` pass (above).

## Reviews

| Step | Reviewer | Scope | Verdict |
|---|---|---|---|
| Round 1 (6 chunks a-f) | Codex | `d6ccac0..e85d4c1` | reject on a-e, approve with fixes on f; 17 findings (14 major, 3 minor as filed); verified by three fresh agents: all 17 hold (c4, e2 partly), a2, a3 major after verification, the rest minor or nit |
| Fixes 1 | Claude, GB-1 (run 380) | the 17 findings, plus four E2E failures the clean-clone suite found (E1 Add agent startup race, E2 sign-in reflow CSS; stale usage-access test, Agent Map 2 px visual flake) | RED-first; fresh review pass with fixes, adopted |
| Round 2 | Codex | `e85d4c1..9b132d0` | reject: 16 of 19 closed; c3 (metrics read budget), e1 (notify-check allowlists), e3 (category jobs check) partly |
| Second review | Claude (three fresh reviewers: service, renderer and IPC, main and forwarder) | `d6ccac0..9b132d0` | renderer approve; main approve with fixes (M1 export without physical input fails instead of canceling; M2 `readDay` could block on a FIFO); service approve with fixes (S1 major: OTLP losses after admission not disclosed as coverage, S8 §2.6; S2 Claude logs accepted under any name; S3 Codex `trace_exporter` left active under the replace text); minors R2 (400-day range across DST rejected), R3 (stale egress text) |
| Fixes 2 | Claude, GB-2 (run 381) | c3, e1, e3, S1-S3, M1, M2, R2, R3 | RED-first; fresh review pass (one low fixed) |
| Round 3 | Codex | `9b132d0..a8de489` | reject: e1, S2, S3, M1, M2, R2, R3 closed; c3, e3, S1 open; new N1 major (GB-2 omitted S8-verified Claude events) |
| Fixes 3 | Claude, GB-3 (run 382) | N1, S1 (bounded pending loss per registration, flushed on the next write), c3 (descriptor-bounded reads, one budget), e3 (category successes in each third of the load) | RED-first; fresh review pass with fixes (L1-L3 fixed) |
| Round 4 | Codex | `a8de489..cf84b25` | reject: N1, e3 closed; S1 partly; new N2 major (pending loss double-counted by the writer recovery flush); c3 minor (oldest scan dropped `skipped`) |
| Fixes 4 | Claude, GB-4 (run 383) | N2 (in-flight guard per ledger entry, regression through the real Writer recovery), c3; two E2E test fixes from the `cf84b25` suite | RED-first |
| Round 5 | Codex | `cf84b25..ed82148` | approve, no findings (N2, c3 closed; S1 closed with N2) |
| Fixes 5 | Claude, GB-5 (run 384) | silent hook loss under TP load found by the TP-usage investigation: a spool replay removing the file a forwarder still writes; perf harness disk-full reopen click and diagnostics | RED-first |
| Round 6 | Codex | `ed82148..69ac8bf` | reject (medium): GB-5 misses a removal before the first `fstat` and a take between write and check |
| Fixes 6 | Claude, GB-6 (run 385) | inode check of the plain path against the descriptor after the write, one re-append | RED-first |
| Round 7 | Codex | `69ac8bf..77336b8` | reject (medium): GB-5/GB-6 single-take races closed; a forwarder stalled across two replay takes still loses the record |
| Fixes 7 | Claude, GB-7 (run 386) | staged publish under a replay-read name after a take | RED-first |
| Round 8 | Codex | `77336b8..23695dc` | reject (medium): double-take loss closed, but an orphaned staging file keeps session content outside purge and the byte cap (FR-11) |
| Fixes 8 | Claude, GB-8 (run 387) | owner option A: revert GB-7, keep the GB-6 retry, carry the stalled-forwarder double take as an accepted residual (`ponytail:` comment); FR-11 test kept (no staging file left) | RED-first |
| Round 9 | Codex | `77336b8..c9e0439` | approve, no findings; the owner-accepted stalled-forwarder residual noted |

## Finding dispositions

- Fixed: every verified round-1 finding and the two E2E product fixes (GB-1), the round-2 remainders and the second-review findings (GB-2, GB-3), N1 (GB-3), N2 and the c3 remainder (GB-4), the TP silent hook-loss path and the round-6 race (GB-5, GB-6). GB-7 (round 7 double take) was reverted by GB-8 after round 8; its residual is DL-B5.
- Owner, decided at this gate (the proposed dispositions, approved 2026-12-07):
  - DL-B1 TP usage perf regressions predating v1-B: m1 (steady p95 ~41 s this run; very noisy, ~1.9-41 s across runs), m2, queueAge and m5UnderLoad fail the same way on `d6ccac0` (bisect run), D-P5-20/D-P5-22 class; TP usage was last run at Gate 5. Proposed: accept for this gate; carry to its own unit (bisect over `75e04ae..d6ccac0`, statusLine storage under load, the socket deadline reject path `socket.ts` ~184-199 as a disk-full fault-window improvement).
  - DL-B2 statuslineStored: 1489 stored of 1549 storable outside faults; also seen on `e85d4c1`; the statusLine tee is untouched by the gate fixes. Proposed: carry into the DL-B1 unit.
  - DL-B3 TP usage fault-window results: diskFullFaulted fails because the fill did not reach the store this run (storeFull false; workspace reopen now ~1.3 s after the harness fix); hooksOnce lost one hook inside the disk-full fault window, the documented unrecordable loss when the forwarder cannot spool on a full disk. Proposed: accept; improvement in the DL-B1 unit.
  - DL-B4 M4 window closed ~247 MiB against ~238 MiB (250 MB), previous v1-B runs ~236 and ~227 MiB; the gate fixes do not touch idle memory; same borderline as DL-A21. Proposed: accept with this evidence; the memory follow-up before production stays open.
  - DL-B5 stalled-forwarder double take (owner option A, GB-8): a forwarder stalled across two replay takes can still lose that record; documented at `forwarder.ts` with the `spool-replay.ts` `GRACE_MS` residual. Accepted by the owner's option A; record here.
  - DL-B6 pending OTLP losses (GB-3) are held in memory only (`ponytail:`): a service exit before the next successful write loses the pending count. Proposed: accept.
  - DL-B7 one store write per queue-full 503 (needs a valid token; loopback only). Proposed: accept.
  - DL-B8 a transaction text revert leaves `config.toml` at 0600 (tighter than before). Proposed: accept; cleanup unit.
  - DL-B9 S8 content-off evidence (S8-C11): the owner re-runs the reducer over the raw captures with the GB-1 `criteria.ts` keys. Open, owner.
  - DL-B10 /ponytail-review simplification findings (~18, ~87 lines, step 0): first post-gate cleanup unit.
  - D-B-05, D-B-11 O1-O3 defaults: kept by the owner (D-B-15), gate dispositions, not defects.
- Agent rows: superseded harness runs 372, 374, 378 (replaced by the runs named in the progress ledger); full E2E had not run since v1-A, so its four failures came to light at the first suite (fixed in GB-1); the TP-usage bisect and diagnostics (`.cache/gateB-bisect-results/`, `.cache/gateB-diag/`) did not reproduce the loss after GB-5.
- Known lows carried: the round-9 FR-11 test covers staging names only, not an end-to-end purge; the carried lows in the V1B-T03..T12 rows of the progress ledger.
- Owner-deferred to the production stage, unchanged: T05 provisioning, V1M-T17d/T17e, R-class Gate M parts, Q41 disclosure (D-M-39); US-8, OQ-P6-1 (D-P7-10).
