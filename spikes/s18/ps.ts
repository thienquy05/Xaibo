// Gate M round 2 (Codex chunk m): the S18 spike's process listing fails closed. macOS ps -U exits 1 with no output when the user has
// no process; any other failure (spawn error, signal, a non-zero exit with stderr or output) is unknown, never "zero processes".
// Spike code, never imported by src/.
export function psLines(r: { error?: Error; signal: NodeJS.Signals | null; status: number | null; stdout: string; stderr: string }): string[] {
  if (r.error || r.signal || r.status === null || (r.status !== 0 && (r.status !== 1 || r.stderr.trim() !== '' || r.stdout.trim() !== ''))) throw new Error('process enumeration failed');
  return r.stdout.split('\n');
}
