// XAIBO-PROD-666 (V1M-T17b3; plan V1M-T17, D-M-31; design .handoff/v1m-t17b3-design.md v2): the declared mission resource ceilings,
// one source. Each module takes its limit from here, and test/unit/missions-ceilings.test.ts requires an exceed test tagged
// "ceiling <key>" for every entry. Exceeding a ceiling refuses or blocks visibly (onExceed), never cuts silently. Validation bounds that
// only refuse malformed input stay with their modules: review prompt 96 KiB and prefetch 4 x diff (main/review.ts), scope 64 KiB
// (scheduler.ts), IPC args/values (shared/ipc.ts), check-config caps (checks.ts), stored artifact/policy snapshots 1 MiB (journal.ts
// MAX_SNAPSHOT_BYTES). launcherPids is the C #define in src/native/mission-exec.c.
type Unit = 'bytes' | 'chars' | 'items';
const c = (max: number, unit: Unit, onExceed: string) => Object.freeze({ max, unit, onExceed });
const KiB = 1024, MiB = 1024 * 1024;

export const CEILINGS = Object.freeze({
  artifactBytes: c(256 * KiB, 'bytes', 'the intake refuses too-large (stricter than the plan 1 MiB, D-M-31)'),
  inputBytes: c(256 * KiB, 'bytes', 'the PRD, plan and tasks.json together: the intake refuses too-large'),
  tasks: c(256, 'items', 'tasks.json fails its schema'),
  tasksBytes: c(256 * KiB, 'bytes', 'tasks.json is refused too-large'),
  briefBytes: c(32 * KiB, 'bytes', 'the task parks brief-too-large'),
  snapshotEntries: c(50_000, 'items', 'the freeze refuses too-large'),
  snapshotBytes: c(512 * MiB, 'bytes', 'the freeze refuses too-large'),
  snapshotFileBytes: c(64 * MiB, 'bytes', 'the freeze refuses too-large'),
  reviewDiffBytes: c(64 * KiB, 'bytes', 'the task parks missing-context; no paging (D-M-31)'),
  structuredResultBytes: c(8 * KiB, 'bytes', 'the review has no verdict (the reason is not recorded); retries, then the task parks'),
  evidenceBytes: c(8 * KiB, 'bytes', 'verification fails evidence-too-large; the store refuses a larger body'),
  checkOutputChars: c(64 * KiB, 'chars', 'kept output stops; cut is journaled per command in the check evidence'),
  streamLineChars: c(2 * MiB, 'chars', 'the launch stops (stream); the accountant records an overflow gap'),
  reportBytes: c(64 * KiB, 'bytes', 'the report keeps its head and says the rest is in the app'),
  commentaryChars: c(2048, 'chars', 'owner commentary ends with a cut marker'),
  findingsPending: c(64, 'items', 'R5 at once (a fail-safe pause)'),
  staleScratch: c(64, 'items', 'per check user: that user\'s checks are refused (the verifier reports a canary failure) until its lease cleans a folder; in memory only'),
  conflictPaths: c(64, 'items', 'the conflict escalation keeps the first paths and pathsTotal'),
  conflictPathChars: c(1023, 'chars', 'a longer conflict path keeps its head and ends with …'),
  conflictAgainst: c(16, 'items', 'the conflict keeps the first 16 contributing tasks and againstTotal; a cut list makes the resolution large'),
  launcherPids: c(16384, 'items', 'probe and sweep report overflow: contaminated or a survivor, never clean'),
  // XAIBO-PROD-675 (V1M-T17f4a; D-M-33 item 5): the view cuts that stay
  approvalLocks: c(64, 'items', 'the approval stays refused and lists the first 64 locks; the intake review also shows the total'),
  resumeAcknowledged: c(64, 'items', 'a resume acknowledges the first 64 coverage gaps; the rest keep their grace clocks (the run can pause again; resume again)'),
  reportAudit: c(20, 'items', 'the report lists the newest 20 audit references and says how many earlier ones are in the app'),
  reportBranches: c(20, 'items', 'the report lists the newest 20 superseded integration branches and says how many earlier ones are not listed (V1M-T17f4b)'),
});
