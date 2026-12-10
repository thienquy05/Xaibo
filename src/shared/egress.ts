// Egress registry (P1-T13, EC-35): every shipped path that carries data out of the private store, each with its
// canary test (`canary: <id>` in the named file; test/unit/egress-coverage.test.ts enforces it). Export joins when it
// ships (V1C-T10: MCP joined).
export const EGRESS = [
  { id: 'logs', what: 'app and service logs under <data>/logs: content-free codes, rotated, 0600', test: 'test/unit/log.test.ts' },
  { id: 'diagnostics', what: '"Save diagnostics…" bundle to a user-chosen file, sanitized, 0600', test: 'test/unit/diagnostics.test.ts' },
  { id: 'error-records', what: 'uncaught exceptions and rejections as error-code log entries; no crash reporter', test: 'test/unit/diagnostics.test.ts' },
  { id: 'test-artifacts', what: 'text written under test-results/, through sanitize(); no screenshots, videos or traces', test: 'test/unit/diagnostics.test.ts' },
  { id: 'mission-artifacts', what: 'V1M-T02: the five consented mission docs in the target repo; secrets and private identifiers rejected, not masked', test: 'test/integration/missions-artifacts.test.ts' },
  { id: 'mission-report', what: 'GM-2 (V1M-T14): report.md checkpoints in the target repo and the private copy: journal facts only, free text through field() (secret-shaped values withheld)', test: 'test/integration/missions-report.test.ts' },
  { id: 'local-metrics', what: 'V1B-T12a: the diagnostics bundle\'s localMetrics section from <data>/metrics day files (private store): allowlisted numbers only, invalid lines skipped by readMetrics, 30 d / 16 MiB, through sanitize()', test: 'test/unit/metrics.test.ts' },
  { id: 'otlp', what: 'V1B-T10: the loopback OTLP receiver\'s responses (fixed status and headers, empty body; 200 answers {}), its otlp_* code-only service log lines and so the diagnostics bundle\'s log tail; accepted records are kept in the private store only, with no export path (XAIBO-PROD-742, GB-2 7)', test: 'test/unit/egress/otlp-canary.test.ts' },
  { id: 'mcp', what: 'V1C-T10: xaibo-mcp tool results, tool errors and protocol frames on its stdout (stored text sanitize()d whole, then cut; minimal forms omit all text; errors are fixed strings); its stderr is one fixed code line', test: 'test/unit/egress/mcp-canary.test.ts' },
  { id: 'usage-account', what: 'usage, context and cost snapshots (P3-T15): no account identifiers, emails or credentials; the Codex marker is a salted HMAC', test: 'test/integration/usage-account-canary.test.ts' },
] as const;
