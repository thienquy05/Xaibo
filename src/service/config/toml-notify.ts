// XAIBO-PROD-736 (V1B-T06a; EC-29, S-18, setup record "TOML transactions"; design .handoff/v1b-t06-design.md r1 §2, §6): the Codex root
// notify text edit for the codex-notify FR-32 route. smol-toml parses only; the file is never re-serialised. Layout: absent (no root notify),
// supported (one root array of 1..64 strings of 1..4096 characters whose assignment span, the smallest run of lines from its key line that
// parses alone to it, isolates; single- or multi-line, comments allowed, the key bare or quoted) or unsupported (dotted, inline, table,
// non-array, a span that does not isolate or is the last line without a newline). The edit inserts a marker block before the first real
// table header (absent; "real" is proven by the parse safety net, so a "[x]" inside a multiline string is skipped), or keeps the original
// span under its own prefix and inserts the block right after it (supported). Safety net at plan time: the parsed result differs from the
// original only at notify (Xaibo's argv) and the text inverse gives the original bytes; anything else is `layout`. The structural revert
// removes the block and the kept span (each exactly once), then requires notify back to the original (or absent) and nothing else changed;
// otherwise null (a conflict: the caller writes nothing).
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { ConfigError, type Owned } from './transaction.ts';
import { cutBlock, type CodexOtelEdit } from './toml-otel.ts';

export const NOTIFY_BEGIN = '# >>> xaibo notify (managed by Xaibo; remove it from Xaibo) >>>';
export const NOTIFY_END = '# <<< xaibo notify <<<';
/** Its own prefix (design review r1 #7): never confused with lines the otel edit keeps. */
export const NOTIFY_KEPT = '# xaibo-notify-kept: ';
const KEY = /^[ \t]*(?:notify|"notify")[ \t]*=/;
const TABLE = /^[ \t]*\[/;
const CONTROL = /[\x00-\x1f\x7f]/;
const MAX_SPAN = 256;
type Doc = Record<string, unknown>;
const fail = (code: ConfigError['code']): never => { throw new ConfigError(code); };

function doc(text: string): Doc {
  if (text.startsWith('\u{feff}')) fail('bom');
  try { return structuredClone(parse(text)) as Doc; } catch { return fail('invalid-toml'); } // the parser's message can quote content
}
const tryParse = (t: string): Doc | null => { try { return structuredClone(parse(t)) as Doc; } catch { return null; } };
const lines = (t: string) => t.split(/(?<=\n)/).filter((l) => l !== '');
/** XAIBO-PROD-736 (diff review L3): the one self-chain test (offer and plan): an argv whose program is a xaibo-notify shim. */
export const isWrapperArgv = (v: unknown): boolean => isArgv(v) && /(^|[\\/])xaibo-notify$/.test(v[0]!);
/** A notifier argv as Codex takes it: 1..64 strings of 1..4096 characters. */
export const isArgv = (v: unknown): v is string[] => Array.isArray(v) && v.length >= 1 && v.length <= 64 && v.every((s) => typeof s === 'string' && s.length >= 1 && s.length <= 4096);

/** The root assignment's line span [start, end), or null when no run of lines isolates exactly it. */
function span(ls: string[], value: unknown): [number, number] | null {
  for (let s = 0; s < ls.length; s++) {
    if (!KEY.test(ls[s]!)) continue;
    for (let e = s + 1; e <= ls.length && e - s <= MAX_SPAN; e++) {
      const one = tryParse(ls.slice(s, e).join(''));
      if (!one) continue;
      if (Object.keys(one).length === 1 && isDeepStrictEqual(one['notify'], value)) return [s, e];
      break; // it parsed to something else: not this assignment
    }
  }
  return null;
}

export function codexNotifyLayout(text: string): 'absent' | 'supported' | 'unsupported' {
  const d = doc(text);
  if (!Object.hasOwn(d, 'notify')) return 'absent';
  if (!isArgv(d['notify'])) return 'unsupported';
  try { codexNotifyEdit(text, ['/x/integrations/bin/xaibo-notify', 'p']); return 'supported'; } catch { return 'unsupported'; } // review L6: the edit decides
}

const quote = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function codexNotifyEdit(text: string | null, argv: string[]): CodexOtelEdit {
  if (!isArgv(argv) || argv.some((s) => CONTROL.test(s) || !s.isWellFormed())) fail('ops');
  const src = text ?? '';
  const d = doc(src), ls = lines(src);
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const block = [NOTIFY_BEGIN, `notify = [${argv.map(quote).join(', ')}]`, NOTIFY_END].map((l) => l + eol).join('');
  const absent = !Object.hasOwn(d, 'notify'), old = d['notify'];
  if (!absent && !isArgv(old)) fail('layout');
  const owned: Owned[] = [{ pointer: '/notify', value: argv, ...(absent ? {} : { old }) }];
  const want = { ...d, notify: argv };
  const ok = (e: CodexOtelEdit) => isDeepStrictEqual(tryParse(e.after), want) && codexNotifyRevert(e.after, e) === src;
  if (absent) {
    for (const i of [...ls.flatMap((l, i) => (TABLE.test(l) ? [i] : [])), ls.length]) {
      // diff review H1: never between another Xaibo marker line and its table header (the otel block opens with its comment, then [otel])
      // and before the blank lines right above it (the otel edit's separator), so either removal order gives the exact bytes back
      let at = i > 0 && i < ls.length && ls[i - 1]!.startsWith('# >>> xaibo ') ? i - 1 : i;
      if (at < i) while (at > 0 && /^[ \t]*\r?\n$/.test(ls[at - 1]!)) at--;
      const prefix = at < ls.length || src === '' || src.endsWith('\n') ? '' : eol + eol; // a file without a final newline: as the otel edit
      const e: CodexOtelEdit = { after: ls.slice(0, at).join('') + prefix + block + ls.slice(at).join(''), block, kept: [], prefix, owned };
      if (ok(e)) return e; // the first candidate that is a real header (or the end)
    }
    return fail('layout');
  }
  const sp = span(ls, old);
  if (!sp || !ls[sp[1] - 1]!.endsWith('\n')) return fail('layout'); // ponytail: a span ending the file without a newline is refused
  const kept = ls.slice(sp[0], sp[1]);
  const e: CodexOtelEdit = { after: [...ls.slice(0, sp[0]), ...kept.map((l) => NOTIFY_KEPT + l), block, ...ls.slice(sp[1])].join(''), block, kept, prefix: '', owned };
  return ok(e) ? e : fail('layout');
}

/** The current text without Xaibo's block and the kept prefixes, or null when that cannot be done safely (a conflict). */
export function codexNotifyRevert(current: string, e: Pick<CodexOtelEdit, 'block' | 'kept' | 'prefix' | 'owned'>): string | null {
  let out = cutBlock(current, e.block, e.prefix);
  if (out === null) return null;
  if (e.kept.length) { // the kept span is contiguous: restored as one piece, exactly once
    const k = e.kept.map((l) => NOTIFY_KEPT + l).join(''), i = out.indexOf(k);
    if (i < 0 || out.indexOf(k, i + 1) >= 0) return null;
    out = out.slice(0, i) + e.kept.join('') + out.slice(i + k.length);
  }
  const before = tryParse(current), after = tryParse(out);
  if (!before || !after) return null;
  const strip = ({ notify: _, ...rest }: Doc) => rest;
  if (!isDeepStrictEqual(strip(before), strip(after))) return null;
  const o = e.owned[0];
  if (!o || ('old' in o ? !isDeepStrictEqual(after['notify'], o.old) : Object.hasOwn(after, 'notify'))) return null;
  return out;
}
