// P4-T17 (plan §3.5 M5, M4 re-measure; PRD M4/M5). Packaged app on the T1 mixed corpus (imported first) plus 50 seeded
// live sessions (30 Claude, 20 Codex: the T2 session count; the T2 event rate stays in the scale-up stage, D-P4-07),
// idle after one record each. Three phases of `seconds` each, sampled as M4 (P3-T16b): window open on the Dashboard's
// Live sessions view (M5), window open with one session's workspace in the Session area (M5), window closed (M4).
// Checks: M5 phases footprint <= 450 MB, M4 footprint <= 250 MB with mean CPU <= 1%, 5 minutes each. Aggregates only.
// G5-N1: the phases outlast the app's first retention run (10 min after the backfill) and the corpus is dated early 2026,
// so session retention is set to Never through Settings first; the runs that still happen (quota only) are reported and
// none may purge a session.
// V1A-T08 (--pty; v1-A gate "M4, M5 with one live PTY"): one embedded PTY (the E2E route XAIBO_PTY_STUB, /bin/sh -i bound to row 1)
// stays live through all three phases, printing a line every 5 s. The PTY subtree is an agent child: it is excluded from the app
// figures and checks and reported separately per phase (`pty`); main's PTY host, its output path and its ps refreshes stay in the app.
// ponytail: the terminal panel is not on screen (the workspace phase opens a seeded live session, not row 1), so the M5 figures
// carry no xterm view cost; add it when a probe can open the PTY's own session.
import { randomUUID } from 'node:crypto';
import { appendFileSync, constants, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { agyRoot, close, environment, launch, retentionNever, retentionRuns, sleep, waitForEvent, type Launched } from './app.ts';
import { M4_CPU, M4_MB, mib, sampleTree, TREE_NOTES } from './m16.ts';
import { claudeLine, codexLine, CWD, PROFILES, seedSessions } from './t2.ts';

const M5_MB = 450;

export async function m4m5Probe(corpus: string, seconds: number, pty = false) {
  const root = mkdtempSync(path.join(tmpdir(), 'xaibo-perf-m5-'));
  let l: Launched | undefined;
  try {
    const home = path.join(root, 'home');
    cpSync(path.join(corpus, 'home'), home, { recursive: true, mode: constants.COPYFILE_FICLONE_FORCE, preserveTimestamps: true });
    const sessions = seedSessions(home, PROFILES.T2.sessions, PROFILES.T2.codexShare);
    l = await launch(path.join(home, '.claude'), { codex: path.join(home, '.codex'), agy: agyRoot(home), ...(pty ? { env: { XAIBO_PTY_STUB: '1' } } : {}) });
    const { app, page, dataDir } = l;
    const tree = pty ? { ptyOf: app.process().pid! } : {};
    const env = await environment(app);
    await retentionNever(l);
    if (await waitForEvent(dataDir, 'backfill_done', 30 * 60_000) === null) throw new Error('import never finished');
    // one live record each after the import (a backfill never loads the status engine, D-P3-09), then idle
    for (const s of sessions) appendFileSync(s.file, s.agent === 'codex' ? codexLine(400) : claudeLine(s.sid, randomUUID(), 400, 1));

    await page.getByRole('navigation', { name: 'Areas' }).getByRole('link', { name: 'Dashboard', exact: true }).click();
    await page.getByRole('group', { name: 'Dashboard view' }).getByRole('button', { name: 'Live sessions' }).click();
    const liveRows = async () => Number(await page.locator('[aria-label="Live sessions"][data-count]').getAttribute('data-count', { timeout: 1000 }).catch(() => '0'));
    const end = Date.now() + 120_000;
    let live = await liveRows();
    while (live < sessions.length && Date.now() < end) { await sleep(500); live = await liveRows(); }
    // V1A-T08: the ticker goes in through the renderer's own bridge (the stub terminal is Controlled here, so input is allowed)
    const ticker = pty ? await page.evaluate(async () => {
      const x = (window as unknown as { xaibo: { pty(r: unknown): Promise<{ terminals?: { handle: string; running: boolean }[]; result?: string }> } }).xaibo;
      const t = (await x.pty({ op: 'list' })).terminals?.find((e) => e.running);
      return t ? (await x.pty({ op: 'write', handle: t.handle, data: 'while :; do echo tick; sleep 5; done\r' })).result ?? null : null;
    }) : null;
    await sleep(10_000); // the delta flush and paint settle
    const overview = await sampleTree(app, seconds, tree);

    // XAIBO-PROD-694: the record's primary button (title, agent · folder label)
    await page.locator('[aria-label="Live sessions"] button[data-open-id]').filter({ hasText: `${path.basename(CWD)}-` }).first().click({ timeout: 10_000 });
    const workspaceOpen = await page.getByRole('group', { name: 'Session section' }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
    await sleep(10_000);
    const workspace = await sampleTree(app, seconds, tree);

    await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.close(); }); // hides (tray app)
    const visible = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some((w) => w.isVisible()));
    await sleep(10_000); // the close settles
    const closed = await sampleTree(app, seconds, tree);

    const retention = retentionRuns(dataDir, l.created).map(({ atS, sessions: s, trash, quota }) => ({ atS, sessions: s, trash, quota }));
    const under = (fp: { max: number } | null, mb: number) => fp !== null && fp.max <= mib(mb);
    const checks = {
      fiveMinutes: seconds >= 300, liveSessions: live >= sessions.length, workspaceOpen, windowHidden: !visible,
      m5Overview: under(overview.footprintMiB, M5_MB), m5Workspace: under(workspace.footprintMiB, M5_MB),
      m4Footprint: under(closed.footprintMiB, M4_MB), m4Cpu: closed.cpuPercent.mean <= M4_CPU,
      corpusKept: retention.every((r) => r.sessions === 0 && r.trash === 0),
      ...(pty ? { ptyLive: ticker === 'ok' && [overview, workspace, closed].every((p) => p.pty?.liveSamples === p.pty?.samples) } : {}),
    };
    // the live-PTY Quit warning answers Quit (its second button), as embedded-terminal.spec.ts does
    if (pty) await app.evaluate(({ dialog: d }) => { d.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as typeof d.showMessageBox; });
    const quit = await close(l);
    l = undefined;
    return { metric: pty ? 'm4-m5-pty' : 'm4-m5', seconds, targets: { m5FootprintMB: M5_MB, m4FootprintMB: M4_MB, m4CpuPercentMean: M4_CPU }, liveRows: live,
      overview, workspace, closed, retentionRan: retention.length > 0, retentionRuns: retention, notes: TREE_NOTES, checks, pass: Object.values(checks).every(Boolean), quitTimedOut: quit.timedOut, env };
  } finally {
    if (l) await close(l);
    rmSync(root, { recursive: true, force: true });
  }
}
