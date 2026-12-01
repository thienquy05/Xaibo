// XAIBO-PROD-686 (Gate M second review, design §6.14.7 "no JSON; structured readouts"): a policy value, which the service sends as canonical
// JSON, in plain words for the approval sheet and the native consent: numbers and strings as is, lists joined, objects as key value pairs
// (nested ones in parentheses), empty or null as none. Never throws: a value that is not JSON is shown as it came.
export function policyWords(json: string): string {
  let v: unknown;
  try { v = JSON.parse(json); } catch { return json; }
  // an object, or a list of more than one item, is grouped so its commas never blur into the enclosing list
  const nested = (x: unknown) => (x !== null && typeof x === 'object' && !(Array.isArray(x) && x.length <= 1) ? '(' + words(x) + ')' : words(x));
  const words = (x: unknown): string => {
    if (x === null) return 'none';
    if (Array.isArray(x)) return x.length ? x.map(nested).join(', ') : 'none';
    if (typeof x === 'object') { const e = Object.entries(x as Record<string, unknown>); return e.length ? e.map(([k, y]) => k + ' ' + nested(y)).join(', ') : 'none'; }
    // GM-8 review: a string that is not a plain token is quoted (as the sheet quotes values), so it never blurs into structure or into none
    if (typeof x === 'string') return /^[\w.@+/-]+$/.test(x) && x !== 'none' ? x : JSON.stringify(x);
    return String(x);
  };
  return words(v);
}
