// XAIBO-PROD-730 (V1B-T04a; EC-30, S8 §2.4, D-B-08; design .handoff/v1b-t04-design.md r1 §4 + review #6): the Codex [otel] text
// edit for the codex-otel FR-32 route. smol-toml parses only; the file is never re-serialised. Layout: absent (no root otel), a
// supported table (exactly one standard [otel] header, no [otel.*] or [[otel]] header, the header region alone parses to the whole
// otel table, and every assignment of the three keys is one plain single-line key = value), or unsupported. The edit appends a
// marker block with its own [otel] header (absent) or comments the three keys out with KEPT and inserts the block right after the
// header (table). Safety net at plan time: the parsed result differs from the original only at the three keys, with Xaibo's values,
// and the text inverse gives the original bytes back; anything else is `layout`. The structural revert removes the block (exactly
// once, byte-identical) and the kept prefixes (each exactly once), then requires the three keys back to their old values or absent
// and nothing else changed; otherwise null (a conflict: the caller writes nothing).
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { isObj } from '../../shared/ipc.ts';
import { ConfigError, type Owned } from './transaction.ts';

export const OTEL_BEGIN = '# >>> xaibo otel (managed by Xaibo; remove it from Xaibo) >>>';
export const OTEL_END = '# <<< xaibo otel <<<';
const KEPT = '# xaibo-kept: ';
const KEYS = ['log_user_prompt', 'exporter', 'metrics_exporter'] as const;
const HEADER = /^[ \t]*\[[ \t]*(?:otel|"otel"|'otel')[ \t]*\][ \t]*(?:#.*)?\r?\n?$/;
const OTHER_OTEL = /^[ \t]*\[(?:\[[ \t]*(?:otel|"otel"|'otel')|[ \t]*(?:otel|"otel"|'otel')[ \t]*\.)/; // [[otel or [otel.x
export const TABLE = /^[ \t]*\[/;
const BLANK = /^[ \t]*(?:#.*)?\r?\n?$/;
const PLAIN = new RegExp(`^[ \\t]*(?:${KEYS.join('|')}|"(?:${KEYS.join('|')})")[ \\t]*=`);
const NAMES = new RegExp(`^[ \\t]*["']?(?:${KEYS.join('|')})\\b`);

export interface CodexOtelEdit { after: string; block: string; kept: string[]; prefix: string; owned: Owned[] }
export type Doc = Record<string, unknown>;
export const fail = (code: ConfigError['code']): never => { throw new ConfigError(code); };

export function doc(text: string): Doc {
  if (text.startsWith('\u{feff}')) fail('bom');
  // smol-toml returns null-prototype objects: cloned to ordinary ones, so deep equality with plain values holds
  try { return structuredClone(parse(text)) as Doc; } catch { return fail('invalid-toml'); } // the parser's message can quote content
}
export const lines = (t: string) => t.split(/(?<=\n)/).filter((l) => l !== '');
export const tryParse = (t: string): Doc | null => { try { return structuredClone(parse(t)) as Doc; } catch { return null; } };

/** The supported table's header line and the lines of the three keys, or null (unsupported). */
function region(ls: string[], otel: unknown): { header: number; keys: number[] } | null {
  const heads = ls.flatMap((l, i) => (HEADER.test(l) ? [i] : []));
  if (heads.length !== 1 || ls.some((l) => OTHER_OTEL.test(l))) return null;
  const h = heads[0]!;
  if (!ls[h]!.endsWith('\n')) return null; // ponytail: an [otel] header as the last line without a newline is refused
  let end = h + 1;
  while (end < ls.length && !TABLE.test(ls[end]!)) end++;
  if (!isDeepStrictEqual(tryParse(ls.slice(h, end).join(''))?.['otel'], otel)) return null; // dotted root keys or subtables elsewhere
  const keys: number[] = [], seen = new Set<string>();
  for (let i = h + 1; i < end; i++) {
    const l = ls[i]!;
    if (BLANK.test(l)) continue;
    const one = tryParse(l);
    const hit = one ? Object.keys(one).filter((k) => (KEYS as readonly string[]).includes(k)) : [];
    if (!one) { if (NAMES.test(l)) return null; continue; } // a multiline value of one of the keys, or another key's continuation
    if (!hit.length) { if (NAMES.test(l)) return null; continue; }
    if (Object.keys(one).length !== 1 || !PLAIN.test(l) || !l.endsWith('\n')) return null; // dotted sub-key, escaped key, last line
    keys.push(i);
    seen.add(hit[0]!);
  }
  return KEYS.every((k) => !isObj(otel) || !Object.hasOwn(otel, k) || seen.has(k)) ? { header: h, keys } : null;
}

export function codexOtelLayout(text: string): 'absent' | 'table' | 'unsupported' {
  const d = doc(text);
  if (!Object.hasOwn(d, 'otel')) return 'absent';
  // XAIBO-PROD-742 (GB-2 4): Xaibo's block sets logs and metrics only; an [otel] that also exports traces elsewhere cannot be taken over
  // without losing that destination, so it is unsupported (trace_exporter = "none" or absent stays supported)
  if (isObj(d['otel']) && d['otel']['trace_exporter'] !== undefined && d['otel']['trace_exporter'] !== 'none') return 'unsupported';
  return region(lines(text), d['otel']) ? 'table' : 'unsupported';
}

const ours = (port: number, token: string) => {
  const sink = (p: string) => ({ 'otlp-http': { endpoint: `http://127.0.0.1:${port}${p}`, protocol: 'json', headers: { 'x-xaibo-token': token } } });
  return { log_user_prompt: false, exporter: sink('/v1/logs'), metrics_exporter: sink('/v1/metrics') };
};
const TOKEN = /^[A-Za-z0-9_<> -]{1,128}$/; // base64url or the preview placeholder: safe inside a TOML basic string

export function codexOtelEdit(text: string | null, v: { port: number; token: string }): CodexOtelEdit {
  if (!Number.isSafeInteger(v.port) || v.port < 1 || v.port > 65535 || !TOKEN.test(v.token)) fail('ops');
  const src = text ?? '';
  const d = doc(src);
  const ls = lines(src);
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const sink = (p: string) => `{ otlp-http = { endpoint = "http://127.0.0.1:${v.port}${p}", protocol = "json", headers = { "x-xaibo-token" = "${v.token}" } } }`;
  const absent = !Object.hasOwn(d, 'otel');
  const block = [OTEL_BEGIN, ...(absent ? ['[otel]'] : []), 'log_user_prompt = false', `exporter = ${sink('/v1/logs')}`, `metrics_exporter = ${sink('/v1/metrics')}`, OTEL_END]
    .map((l) => l + eol).join('');
  const want = ours(v.port, v.token);
  const old = absent ? {} : d['otel'];
  if (!isObj(old)) return fail('layout');
  const owned: Owned[] = KEYS.map((k) => ({ pointer: `/otel/${k}`, value: want[k], ...(Object.hasOwn(old, k) ? { old: old[k] } : {}) }));
  // replaced values go to the manifest (JSON): a value JSON cannot hold exactly (a date, a big integer) is refused
  try { if (!isDeepStrictEqual(JSON.parse(JSON.stringify(owned)), owned)) fail('layout'); } catch { fail('layout'); }
  let edit: CodexOtelEdit;
  if (absent) {
    const prefix = src === '' ? '' : src.endsWith('\n') ? eol : eol + eol;
    edit = { after: src + prefix + block, block, kept: [], prefix, owned };
  } else {
    const r = region(ls, old);
    if (!r) return fail('layout');
    const out = ls.map((l, i) => (r.keys.includes(i) ? KEPT + l : l));
    out.splice(r.header + 1, 0, block);
    edit = { after: out.join(''), block, kept: r.keys.map((i) => ls[i]!), prefix: '', owned };
  }
  const a = tryParse(edit.after);
  if (!a || !isDeepStrictEqual(a, { ...d, otel: { ...old, ...want } }) || codexOtelRevert(edit.after, edit) !== src) fail('layout');
  return edit;
}

/** The text without Xaibo's marker block (exactly once) and the separator it added before it where removing that is safe; null when the
 *  block is missing or duplicated. Shared by the codex-otel and codex-notify text routes (XAIBO-PROD-736). */
export function cutBlock(current: string, block: string, prefix: string): string | null {
  const at = current.indexOf(block);
  if (at < 0 || current.indexOf(block, at + 1) >= 0) return null;
  const head = current.slice(0, at), tail = current.slice(at + block.length);
  // review L3: the separator Xaibo added goes only where removing it cannot join two of the owner's lines: what stays ends a line,
  // or the block is still last and Xaibo added a missing final newline (two EOLs)
  const cut = prefix && head.endsWith(prefix) ? head.slice(0, -prefix.length) : null;
  const safe = cut !== null && (cut === '' || cut.endsWith('\n') || (tail === '' && (prefix === '\n\n' || prefix === '\r\n\r\n')));
  return (safe ? cut : head) + tail;
}

/** The current text without Xaibo's block and kept prefixes, or null when that cannot be done safely (a conflict). */
export function codexOtelRevert(current: string, e: Pick<CodexOtelEdit, 'block' | 'kept' | 'prefix' | 'owned'>): string | null {
  const cutOut = cutBlock(current, e.block, e.prefix);
  if (cutOut === null) return null;
  let out = cutOut;
  for (const l of e.kept) {
    const k = KEPT + l, i = out.indexOf(k);
    if (i < 0 || out.indexOf(k, i + 1) >= 0) return null;
    out = out.slice(0, i) + l + out.slice(i + k.length);
  }
  const before = tryParse(current), after = tryParse(out);
  if (!before || !after) return null;
  const strip = (x: Doc) => {
    const o = isObj(x['otel']) ? { ...x['otel'] } : undefined;
    for (const k of KEYS) if (o) delete o[k];
    const { otel: _, ...rest } = x;
    return o && Object.keys(o).length ? { ...rest, otel: o } : rest;
  };
  if (!isDeepStrictEqual(strip(before), strip(after))) return null;
  const now = isObj(after['otel']) ? after['otel'] : {};
  for (const o of e.owned) {
    const k = o.pointer.slice('/otel/'.length);
    if ('old' in o ? !isDeepStrictEqual(now[k], o.old) : Object.hasOwn(now, k)) return null;
  }
  return out;
}
