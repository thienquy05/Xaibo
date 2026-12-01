// XAIBO-PROD-663 (V1M-T17a3; design .handoff/v1m-t17a3-design.md v2 and its review): R1-R5 over one author attempt's stream-json,
// reusing the status rules (status/rules.ts). Only the bound session's own events count (child work already stops the launch through
// the limit guard); each rule is reported at most once per attempt (the store counts across attempts and decides the action). Only
// signatures are kept, never content.
// ponytail: wall-clock time, so a machine sleep counts toward R1/R5 (main passes no suspend intervals here); the result is a fail-safe
// pause the owner resumes. Upgrade: feed powerMonitor suspend/resume intervals and use awake().
import { RULE_DEFAULTS, freshPatterns, onCall, sig, type RuleSettings } from '../status/rules.ts';
import { isObj } from '../../shared/ipc.ts';
import { CEILINGS } from './ceilings.ts';

export type Rule = 'R1' | 'R2' | 'R3' | 'R4' | 'R5';
const MAX_PENDING = CEILINGS.findingsPending.max;
const blocks = (e: Record<string, unknown>) => (isObj(e.message) && Array.isArray(e.message.content) ? e.message.content.filter(isObj) : []);

export function createFindingDetector(o: { session: string; rules?: RuleSettings; now: () => number }) {
  const r = o.rules ?? RULE_DEFAULTS;
  const p = freshPatterns();
  const pending = new Map<string, { name: string; args: string; at: number }>();
  const reported = new Set<Rule>();
  let last = o.now();
  const report = (rule: Rule): Rule | null => { if (reported.has(rule)) return null; reported.add(rule); return rule; };
  return {
    line(s: string): Rule | null {
      let e: unknown;
      try { e = JSON.parse(s); } catch { return null; }
      if (!isObj(e) || e.session_id !== o.session || (e.parent_tool_use_id !== null && e.parent_tool_use_id !== undefined)) return null;
      last = o.now();
      let found: Rule | null = null;
      if (e.type === 'assistant') {
        for (const b of blocks(e)) {
          if (b.type !== 'tool_use' || typeof b.id !== 'string') continue;
          if (pending.size >= MAX_PENDING) { found ??= report('R5'); continue; } // XAIBO-PROD-666: a call it cannot time is never dropped silently
          pending.set(b.id, { name: String(b.name), args: sig(b.input ?? null), at: last });
        }
      } else if (e.type === 'user') {
        for (const b of blocks(e)) {
          if (b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue;
          const c = pending.get(b.tool_use_id);
          if (!c) continue; // review L9: a result with no pending call never counts
          pending.delete(b.tool_use_id);
          const out = sig(b.content ?? null);
          onCall(p, r, sig(c.name, c.args, out), b.is_error === true ? sig(c.name, out) : null);
          for (const rule of ['R2', 'R3', 'R4'] as const) if (p.found.has(rule)) found ??= report(rule);
        }
      }
      return found;
    },
    tick(): Rule | null {
      const t = o.now();
      for (const c of pending.values()) if (t - c.at >= r.longToolMs) return report('R5');
      // review L7: R1 only while nothing is in flight; a long call is R5's
      return pending.size === 0 && t - last >= r.noProgressMs ? report('R1') : null;
    },
  };
}
