// V1C-T05a (record C r4 section 0): a session's visible main-transcript records as one SQL condition (parameter: session id), in a leaf
// with no imports so the xaibo-mcp bundle can share it; history/excerpt.ts re-exports it for the service.
export const VISIBLE = `e.session_id = ? AND e.source IN ('transcript', 'rollout') AND e.subagent_native_id IS NULL AND e.revision_status = 'current' AND e.injected = 0
  AND e.kind NOT IN ('content-chunk', 'raw-chunk')`;
