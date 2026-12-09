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

## Privacy

Raw (`.cache/spike-results/v1c-mcp-q/raw`, 0700/0600) holds the event streams, inventories (hashes), journal and backups of the
disposable profiles' non-credential files; it stays local, only the owner runs reduce, and it is deleted after review. Evidence keeps
criterion, result, reason and file-name enums, exact agent versions and key paths in a fixed vocabulary (every other segment `<dyn>`): no
value, id, path, email, count, timestamp or port. Nothing reads real agent stores; the guard's config-hash and credential-stat reads are the
approved detection control (D-P0-01). Xaibo's helper makes no outbound connection; the agents' own traffic is outside Xaibo's P2/M6
guarantee.
