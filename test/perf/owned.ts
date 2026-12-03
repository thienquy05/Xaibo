// V1A-T08 (v1-A gate, setup traceability "M1, M11 on T0 incl. app-server/ACP paths"): Owned controls on the packaged app with the process
// fakes, per path: Codex app-server (writeFakeCodex, scenario approval) and agy over the Agent protocol (the T06 fake agent behind an agy
// wrapper, scenario permission), driven as owned-controls.spec.ts and acp-controls.spec.ts do (native dialogs stubbed: 900 ms, then the
// second button). Per path, `runs` + 1 launches (run 0 holds the native grant, not measured), then `runs` prompts on the last channel.
// M11 (launch visibility, budget as m11-launch.ts): in-page clock from the Launch with agent protocol click to two animation frames after
//   the Owned controls region is in the DOM (an upper bound on its paint). Each channel is ended through its sheet; launches 2 s apart.
// M1 (PRD M1, p95 <= 250 ms): the fake's Date.now() taken just before it writes the permission request (fake-appserver.sent /
//   acp-sent.log, timestamps on) to the renderer's performance.timeOrigin + performance.now() two frames after the new unresolved
//   Permission requested card is in the DOM (rAF polling armed before Send prompt). Two clocks of one machine (as t0.ts).
// Limits: the launch interval includes the fake's own Node start and handshake (a real agent's start differs); the probe runs the app
// unaudited (perf launch, no sandbox-exec), as owned-controls E2E must (owner 2026-12-03). Aggregates only.
//   npm run perf -- --tier T0 --only owned [--runs 20]
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { loadScenario, writeFakeCodex } from '../fixtures/fake-codex-appserver.ts';
import { close, environment, launch, sleep, stats, until } from './app.ts';

const M1_MS = 250;
const M11_MS = 300; // as m11-launch.ts
const FAKE_ACP = path.join(import.meta.dirname, '..', 'fixtures', 'acp', 'fake-agent.ts');
const PATHS = [
  { agent: 'codex', preview: "'app-server'", sent: 'fake-appserver.sent', request: 'item/commandExecution/requestApproval' },
  { agent: 'agy', preview: "'acp'", sent: 'acp-sent.log', request: 'session/request_permission' },
] as const;

/** The Owned controls region painted, timed from the Launch with agent protocol click (ms). */
async function timedLaunch(page: Page, agent: string, cwd: string, preview: string): Promise<number> {
  await page.getByRole('button', { name: 'Launch', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Launch an agent' });
  await page.waitForFunction((a) => ['claude', a].includes((document.getElementById('launch-agent') as HTMLSelectElement | null)?.value ?? ''), agent, { timeout: 30_000 });
  await dialog.getByRole('combobox', { name: 'Agent' }).selectOption(agent);
  await dialog.getByRole('textbox', { name: 'Working directory' }).fill(cwd);
  await dialog.getByRole('radio', { name: 'Agent protocol' }).check();
  await dialog.getByRole('region', { name: 'Command preview' }).filter({ hasText: preview }).waitFor({ timeout: 30_000 });
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    if (document.querySelector('section.x-owned')) { reject(new Error('a region is already shown')); return; }
    const button = [...document.querySelectorAll('dialog[open] button')].find((b) => `${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`.includes('Launch with agent protocol')) as HTMLButtonElement;
    const t0 = performance.now();
    button.click();
    const tick = () => {
      if (document.querySelector('section.x-owned')) requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t0)));
      else if (performance.now() - t0 > 30_000) reject(new Error('no Owned controls region'));
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }));
}

const unresolved = (page: Page) => page.locator('section.x-owned article', { hasText: 'Permission requested' }).filter({ hasNotText: 'Response sent' });

/** One prompt: the request's paint (epoch ms, renderer clock) minus the fake's write time (epoch ms). */
async function timedRequest(page: Page, i: number, sentFile: string, request: string): Promise<number> {
  const own = page.locator('section.x-owned');
  await page.waitForFunction(() => [...document.querySelectorAll('section.x-owned button')].some((b) => `${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`.includes('Send prompt') && b.getAttribute('aria-disabled') !== 'true'), null, { timeout: 30_000 });
  await page.evaluate(() => {
    const w = window as unknown as { m1At?: number };
    delete w.m1At;
    const open = () => [...document.querySelectorAll('section.x-owned article')].some((a) => a.textContent?.includes('Permission requested') && !a.textContent.includes('Response sent'));
    if (open()) throw new Error('a request is still open');
    const tick = () => { if (open()) requestAnimationFrame(() => requestAnimationFrame(() => { w.m1At = performance.timeOrigin + performance.now(); })); else requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await own.getByRole('textbox', { name: 'Prompt' }).fill('Synthetic perf prompt');
  await own.getByRole('button', { name: 'Send prompt' }).click();
  const paintAt = await (await page.waitForFunction(() => (window as unknown as { m1At?: number }).m1At, null, { timeout: 30_000 })).jsonValue() as number;
  const sent = await until(() => (existsSync(sentFile) ? readFileSync(sentFile, 'utf8').split('\n').filter((l) => l.endsWith(` ${request}`))[i] : undefined), 10_000);
  await page.waitForTimeout(400); // the 300 ms guard before a request is answerable
  await unresolved(page).first().getByRole('button', { name: 'Allow once' }).click();
  await unresolved(page).first().waitFor({ state: 'detached', timeout: 15_000 });
  return paintAt - Number(sent.split(' ')[0]);
}

export async function ownedProbe(runs: number) {
  const claude = mkdtempSync(path.join(tmpdir(), 'xaibo-perf-claude-'));
  mkdirSync(path.join(claude, 'projects'));
  const l = await launch(claude, { setup: (home) => {
    writeFakeCodex(path.join(home, 'bin'));
    mkdirSync(path.join(home, '.codex', 'sessions'), { recursive: true }); // Codex's default profile exists (as the E2E home)
    writeFileSync(path.join(home, 'bin', 'agy'), `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${process.execPath}' '${FAKE_ACP}' "$@"\n`);
    chmodSync(path.join(home, 'bin', 'agy'), 0o755);
    mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true }); // agy's default profile exists
  } });
  try {
    await l.app.evaluate(({ dialog: d }) => { d.showMessageBox = (async () => { await new Promise((r) => setTimeout(r, 900)); return { response: 1, checkboxChecked: false }; }) as typeof d.showMessageBox; });
    const page = l.page, paths: Record<string, unknown> = {}, checks: Record<string, boolean> = {};
    for (const p of PATHS) {
      const cwd = path.join(l.root, `owned ${p.agent}`);
      mkdirSync(cwd);
      if (p.agent === 'codex') writeFileSync(path.join(cwd, 'scenario.json'), JSON.stringify({ ...loadScenario('approval'), timestamps: true }));
      else writeFileSync(path.join(cwd, 'fake-acp.json'), JSON.stringify({ scenario: 'permission', timestamps: true }));
      const launchMs: number[] = [], m1: number[] = [];
      for (let i = 0; i <= runs; i++) {
        const t = await timedLaunch(page, p.agent, cwd, p.preview);
        if (i > 0) launchMs.push(t); // run 0 includes the native grant dialog
        if (i === runs) break; // the last channel stays for M1
        await page.locator('section.x-owned').getByRole('button', { name: 'End agent' }).click();
        await page.locator('section.x-owned').waitFor({ state: 'detached', timeout: 15_000 });
        await sleep(2_100); // the launch flow keeps launches 2 s apart
      }
      const sentFile = path.join(realpathSync(cwd), p.sent);
      for (let i = 0; i < runs; i++) m1.push(await timedRequest(page, i, sentFile, p.request));
      await page.locator('section.x-owned').getByRole('button', { name: 'End agent' }).click();
      await page.locator('section.x-owned').waitFor({ state: 'detached', timeout: 15_000 });
      await sleep(2_100);
      const m11s = stats(launchMs), m1s = stats(m1);
      paths[p.agent] = { launchToRegionPaintMs: m11s, requestToCardPaintMs: m1s };
      checks[`${p.agent}M11`] = m11s.p95 <= M11_MS;
      checks[`${p.agent}M1`] = m1s.p95 <= M1_MS;
    }
    return { metric: 'owned', runs, budgets: { m1Ms: M1_MS, m11Ms: M11_MS }, paths, checks, pass: Object.values(checks).every(Boolean),
      clocks: 'M11: renderer performance.now (monotonic). M1: fake Date.now() before its write -> renderer timeOrigin + now (two clocks, one machine)', env: await environment(l.app) };
  } finally {
    await close(l);
    rmSync(claude, { recursive: true, force: true });
  }
}
