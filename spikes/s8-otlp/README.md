# S8 OTLP spike (V1B-S8-T1)

Design: Codex, `.handoff/s8-design.md` (not in git), with Claude's review R1-R4. Binding: plan v1-B "Phase setup record"
(D-B-01) "Entry and producers", PRD SEC2/P2, §5.5 OTel rows, EC-30/31/77/89, App. E #9/#10/#15/#21, D-13.
Question: which OTLP/HTTP JSON contract (config syntax, signal paths, auth header, Host, payload shapes, batching and
exit flush, retry on 5xx/4xx/down, exporter preservation, cost field status) do the pinned Claude and Codex versions
actually deliver to a loopback receiver? Every agent behaviour is UNVERIFIED until a valid start shows it.

| File | Role |
|---|---|
| `criteria.test.ts` | S-tests written first: every criterion branch over synthetic captures, the evidence projection (no value, id, email, number or prompt), the receiver's request checks, port choice and down/rebind |
| `criteria.ts` | Pure `evaluate(CaptureSet)`: one row per criterion per surface (verified / negative / not-run / invalid + reason enum) and payload schemas (key paths and JSON types) |
| `receiver.ts` | `node:http` on 127.0.0.1 only, first free of eight candidates; Origin, exact Host, token header, JSON media type, 1,000,000-byte streamed limit, envelope; scripted fail503 / fail400 / down |
| `collect.ts` | init, profile config prepare / byte-identical restore (sentinel profiles only; an existing exporter stops it), marks, start manifests, reduce |
| `collect.test.ts` | Candidate config merge and refusals (existing exporter, symlinks incl. dangling, malformed config text never echoed), start loading and malformed captures, project README behind link checks, prepare/restore round trip, reduce without the token |
| `collect.unsandboxed-test.ts` | `waitsup` fails closed on damaged records and unidentifiable live pids (needs ps(1)) |
| `run.sh` | The owner's live block, one agent per call |
| `evidence/s8.json` | Written by reduce: rows, names and key paths only |

Checks: `npm run spike:test` (pure criteria and collector) and `npm run spike:test:unsandboxed` (the receiver binds
127.0.0.1; `waitsup` needs ps(1) for other processes), plus `npx tsc --noEmit -p spikes`.

## Matrix and budget

| Surface | Starts (one prompt each) |
|---|---|
| Claude CLI (2.1.x as pinned by the run) | hold (tool prompt, about 75 s open), quick exit, 503 for 30 s, 400 for 30 s, receiver down for 30 s, existing console exporter |
| Codex exec (0.160.x as pinned) | tool prompt, quick exit, 503, 400, down; exporter not-run (one exporter key) |
| Codex app-server | one OK turn through `spikes/s6/app-server-probe.ts basic` |
| Codex IDE | not-run (UNVERIFIED) |
| Gemini, agy | not-run: deferred (setup record) / no telemetry contract |

Prompts: "Reply with the single word OK." and, for the first start only, "Read README.txt using a file-reading tool, then
reply with the single word OK." (synthetic file in `.cache/spike-projects/s8`). 12 prompts in total on the signed-in
subscription profiles; no retries, no paid API use. Candidate config (UNVERIFIED): Claude user-settings `env` with
`CLAUDE_CODE_ENABLE_TELEMETRY`, logs and metrics exporters `otlp`, protocol `http/json`, loopback endpoint and
`x-xaibo-token` header; content switches left unset (documented default off) and checked by the content-off criterion.
Codex `[otel]` with `log_user_prompt = false` and `exporter` / `metrics_exporter` = `otlp-http`, protocol `json`. No
traces exporter for either (Claude's traces need an unconfirmed beta switch; Codex's trace key is unconfirmed): traces
rows read not-run, not-configured. Names were checked against the installed binaries' strings before the run; delivery
is what the run verifies.

## Owner runbook

Run from the repo root in your own terminal, with every Claude Code / Codex session for that agent closed.

1. **Profiles signed in?** `claude-a` and `codex-a` in `~/.xaibo-spike-profiles/` were signed in during Phase 0. If an
   agent shows a login screen, stop and run `bash spikes/shared/signin.sh claude` (or `codex`); it must end with MATCH.
2. **Claude:** `bash spikes/s8-otlp/run.sh claude`. Start 1 opens Claude with the prompt sent: press Enter if it asks
   to trust the folder, wait for OK, keep it open, and type `/exit` at or after the time the script printed. Starts
   2-6 run on their own (about 4 minutes). Every guard compare must print MATCH. The script stops by itself on a guard
   DIFF, an agent version change, a start that passes its deadline (120 s; 300 s for start 1) or a runner refusal, and
   Ctrl-C is safe: either way it restores the profile config and prints no rows.
3. **Codex:** `bash spikes/s8-otlp/run.sh codex` (about 5 minutes, no typing).
4. **Send Claude** the MATCH lines and the rows printed after "reduce" (surface, version, criterion, result, reason,
   bucket enums and structural names only). Do not paste terminal output from the starts.
5. After Claude's review, delete `.cache/spike-results/s8/raw`.

## Privacy

Raw captures (`.cache/spike-results/s8/raw`, dirs 0700 / files 0600) hold full OTLP payloads from the signed-in
disposable profiles, which can include account identifiers and session ids; they stay local, only the owner runs the
reducer, and they are deleted after review. Evidence keeps attribute KEYS, event/metric names that pass `nameOk`, key
paths, JSON types, enums and exact versions: no value, id, email, timestamp, count, port, path or cost. The per-run token
lives only in the raw dir and the disposable profile config, which is restored byte for byte. The receiver and the
collector make no outbound connection; the agents' own traffic is outside Xaibo's P2/M6 guarantee. Nothing reads real
agent stores; the guard's config-hash and credential-stat checks are the approved detection control (D-P0-01).
