# O-T06-1 Codex notify live check

Owner choice "Live check first" (2026-12-06; D-B-12 O-T06-1). Question: does the pinned Codex (0.160.0) run a root `notify` argv
with the notification JSON appended as the last argument, and with which keys, `type` value, thread id (does it name the
rollout, i.e. the session) and cwd? The V1B-T06b runtime appends every trailing argument whatever the answer; the answer decides
whether T06c lets `agent-turn-complete` drive status.

| File | Role |
|---|---|
| `recorder.mjs` | The profile's notify: one row per call of key names, an enum type, JSON types and booleans; never a value, id or message text |
| `notify.ts` | project, prepare (sentinel profile only, backup, a root notify first; an existing notify stops it), label/count, byte-identical restore, reduce |
| `notify.test.ts` | Recorder privacy and shape, fallback file, the TOML edit and its refusals, prepare/restore round trip |
| `run.sh` | The owner's block: guard, one exec prompt, the TUI only if exec ran no notify, restore, guard compare, ROW lines |
| `evidence/notify.json` | Written by reduce: rows only |

Run: `bash spikes/notify-check/run.sh` (unsandboxed, codex-a signed in). Checks: `node --test spikes/notify-check/notify.test.ts`,
`npx tsc --noEmit -p spikes`.
