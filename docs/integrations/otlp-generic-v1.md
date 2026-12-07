# Generic OTLP telemetry v1

Xaibo can receive OpenTelemetry (OTLP/HTTP JSON) telemetry from a GenAI tool that Xaibo does not read natively. This page is
the producer contract: how to register, where to send, what Xaibo keeps and what it never claims. Claude Code and Codex
telemetry are set up from the agent's Integration panel (Telemetry row), not here.

Everything stays on your machine. The receiver listens on the IPv4 loopback address only and makes no outbound connection.

## 1. Register the producer

A registration binds one agent id and one profile key to a token. The agent and profile always come from the registration;
nothing in a payload (`service.name` included) can choose another one.

```sh
XAIBO_DATA_DIR=<appdata> node src/service/config/dev-cli.ts register --agent acme-agent --profile-key acme-1 --channel otlp
# Type yes to register an OTLP producer for agent acme-agent, profile acme-1: yes
# registered 00000000-0000-4000-8000-0000000000a2 agent=acme-agent profile=acme-1 channel=otlp
# token: <shown once>
```

- The token is shown once. Xaibo keeps only its hash. Save it in a private file (mode 0600) that your producer's exporter
  configuration reads; never put it in argv or the environment.
- `--channel otlp` is refused for `claude`, `codex` (use their Telemetry row), `agy` and `gemini` (no verified telemetry
  contract).
- An OTLP token never authenticates the report socket, and a report token never authenticates the OTLP receiver.
- Restart Xaibo after registering: the receiver decides whether to listen at startup and after a Telemetry row change.
- To revoke: `dev-cli.ts revoke --id <registration>`. Telemetry already received stays in history. Claude and Codex
  telemetry registrations are refused here; remove them from their Telemetry row.
- Both commands take Xaibo's operation lock; if Xaibo is applying a change, try again after it finishes.
- The dev CLI is operator tooling, as for [report events v1](report-v1.md).

## 2. Send telemetry

- Endpoint: `http://127.0.0.1:<port>/v1/logs`, `/v1/metrics` or `/v1/traces`. The receiver takes the first free of eight
  fixed loopback ports and listens only while at least one OTLP registration exists. The port can change after a restart.
  The Details of the agent's Generic Telemetry row (Integration panel) show the current port, together with whether data
  arrived. The row appears for an agent Xaibo lists, such as an imported agent, when the registration's profile key is that
  agent profile's id. Endpoint discovery for a producer Xaibo does not list is unavailable: register it against a listed agent
  profile and read the port in that profile's Generic Telemetry row Details.
  With several OTLP registrations for one profile, the row follows the newest; register again only after revoking the old one.
- Protocol: OTLP/HTTP with JSON bodies only (`content-type: application/json`, optionally `; charset=utf-8`). No protobuf, no
  gzip.
- Header: `x-xaibo-token: <token>`, exactly once.
- Request rules: `POST` only; exact paths without a query; exactly one `Host` equal to `127.0.0.1:<port>`; no `Origin` header
  (browser requests are refused); a body of at most 1,000,000 bytes; headers and body within 5 seconds.
- Answers: `200` with `{}` means the payload was queued, not that every record was stored. Refusals have an empty body:
  `401` token, `403` Host or Origin, `404` path, `405` method, `408` too slow, `413` too large, `415` media type or encoding,
  `400` invalid JSON or OTLP structure, `503` busy or queue full. Do not rely on retries: a refused batch is a coverage gap.

## 3. What Xaibo keeps

- Log records and spans are kept. Of metrics, only `gen_ai.client.token.usage` and `gen_ai.client.operation.duration` are kept
  (OpenTelemetry GenAI semantic convention names; the conventions are in development and Xaibo follows the names last
  published in semantic-conventions v1.41.0).
- Per record: its name (log `eventName`, `event.name` or a name-shaped body; span name; metric name; otherwise `log`, `span`
  or `metric`), time,
  attributes (resource, scope and record, the record's winning), the log body and the metric point value. Span events,
  links, exemplars and trace or span ids are not kept.
- Identity attributes are removed at every depth before anything is stored: `user.*`, `enduser.*`, `organization.*`,
  `host.name`, `host.id`, `host.ip`, `host.mac`, `process.owner`. A string attribute that is itself a URL loses its
  username and password part; a URL inside longer text is kept as sent.
- Content that your producer sends (for example `gen_ai.input.messages`) is kept in Xaibo's private local history under the
  normal history retention and deletion rules. It is never written to logs, diagnostics or error answers.
- Limits: 2,000 records and 4 MiB of record data per payload, 64 KiB per record, 64 MiB per registration per local day;
  records past a limit are dropped.

## 4. What Xaibo does not claim

- **No session correlation.** Generic telemetry is stored unmatched, even with `gen_ai.conversation.id`: no generic producer
  has been qualified yet, and Xaibo never matches telemetry to a session by time.
- **Content incomplete.** Telemetry does not complete conversation history. For full sessions and content, send
  [report events v1](report-v1.md) (`content.upsert`).
- **No status.** Telemetry never drives a session's lifecycle status.
- **No totals.** Token counts are stored as received and are not added to usage totals.
