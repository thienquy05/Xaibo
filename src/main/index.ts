// Main process (P1-T04): private data dir, single instance, locked-down window, tray, the service process.
// Close hides the window and collection continues; Quit stops the service, then exits. The service is supervised
// (P1-T06): restarted with backoff, a fresh port brokered to the renderer after every start and every page load.
import { app, BrowserWindow, dialog, ipcMain, Menu, MessageChannelMain, Notification, powerMonitor, shell, utilityProcess } from 'electron';
import type { MessageBoxOptions, MessagePortMain, Tray } from 'electron';
import { randomUUID } from 'node:crypto';
import { appendFileSync, lstatSync, readFileSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { release, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { installCrashPolicy } from '../shared/crash.ts';
import { AGENT_ID, IPC_VERSION, parseApplyAsk, parseGrantAsk, parseMcpControlAsk, parseLaunchAsk, parseMissionAsk, parsePaintStats, parseWorktreeAsk, type MissionAsk, type MissionReply, type ApplyOutcome, type GrantOutcome, type LaunchAgentInfo, type LaunchOptionsReply, type LaunchPreviewReply, type LaunchReply, type ResumeOptionsReply, type ResumeTarget, type VsCodeReply, type RevealResult, type ServiceMetrics, type ServiceCommand, type StartupReply, type MetricsReply } from '../shared/ipc.ts';
import { launchFlow, type NativeThread } from './launch/flow.ts';
import { worktreeFlow } from './launch/worktree.ts';
import { launchEmbedded } from './launch/embed.ts';
import { exactVersion } from './launch/version.ts';
import { sweepLaunchScripts, terminalSpawner } from './launch/terminal.ts';
import { linuxTerminalSpawner } from './launch/terminal-linux.ts';
import { grantFlow } from './grants.ts';
import { applyFlow } from './apply-confirm.ts';
import { appendQuiet, createLogger, loadInstallSecret } from '../shared/log.ts';
import { initDataDir, sandboxRefusal, serviceEnv, trustedEnv } from './app-paths.ts';
import { answerMetrics, buildBundle, foldMetrics, readLogTail, writeBundle } from './diagnostics.ts';
import { PAGE_MAX, readMetrics } from '../shared/metrics.ts';
import { notificationText, showNotification } from './notifications.ts';
import { forwardPower } from './power.ts';
import { fromOurWindow, revealOverride } from './reveal.ts';
import { answerStartup, stubLoginItems, type LoginItems } from './startup.ts';
import { APP_ORIGIN, devOrigin } from './policy.ts';
import { lockDown, quietResolver, quietSessions, registerAppScheme, webPreferences } from './security.ts';
import { Supervisor } from './service-supervisor.ts';
import { createTray } from './tray.ts';
import { hideWindow, showWindow } from './window.ts';
import { createRemotePort } from './missions/remote-port.ts';
import { createPtyHost, nodePtySpawn, psSnapshot, queuedBytes } from './pty/host.ts';
import { createTermBinder, createTermStatus } from './pty/osc7501.ts';
import { composeQuit, createQuitFlow, failedDetail } from './pty/quit.ts';
import { acpAgent, acpProfile, acpStored, bundledAcp, createAcpRegistry, NO_LOAD } from './acp.ts';
import { createOwnedControl, homeOf } from './appserver/control.ts';
import { createMcpControl, type McpControl } from './mcp-control.ts';
import { busy, sheets } from './modals.ts';
import { createPtyBridge, ptyStubRow } from './pty/bridge.ts';
import { ptyEnv } from './pty/env.ts';
import { createMissionRuntime } from './missions/runtime.ts';
import { createApprovalFlow } from './missions/approve.ts';
import { createProvision, setupPlan } from './missions/provision.ts';
import { resolveTool, secureChain } from './missions/checks.ts';
import type { Check } from '../service/missions/tasks.ts';
import { admit, parseProbe, serviceLabels, systemDeps } from './missions/admission.ts';
import { createSupervisor } from './missions/supervisor.ts';
import { managedState, readContract } from './missions/claude.ts';
import { CHECK_PROFILE, CONFIG_PATH, LAUNCHER_PATH, MISSION_ROOT, SANDBOX_EXEC } from './missions/setup.ts';
import { runEvidence } from './missions/evidence.ts';
import { hold, runSync } from '../service/spawn.ts';
import { createLiveSpend, createPendingEnds, createRunWatches, createStopMarks, loseAuthority, type RunWatches } from './missions/authority.ts';
import { cleanSnapshots, createMainFinisher, createMainReviewer, createMainVerifier, createRunLoop, type LoopSupervisor } from './missions/loop.ts';
import { infraDigest, pairDigest, runCheckDigest, splitConfig } from '../service/missions/checks.ts';
import { CEILINGS } from '../service/missions/ceilings.ts';
import { createAces } from './missions/aces.ts';
import { containmentState, containmentSummary, createCheckRunner, readContainment, verifierReady } from './missions/checks.ts';
import { CONTRACT_IDS, bindLaunch, contractLineDigest, startAuthor, type Binding } from './missions/claude.ts';
import { loadModels } from '../service/usage/models.ts';

const SERVICE_QUIT_MS = 2_000;
const here = import.meta.dirname;

const trusted = trustedEnv(process.env, app.isPackaged); // XAIBO-PROD-611: every env read below goes through it
// XAIBO-PROD-792 (decision F): on Linux, no sandbox = no start, before anything is written
const refused = sandboxRefusal(process.platform, (s) => (app.commandLine.hasSwitch(s) ? app.commandLine.getSwitchValue(s) : null), trusted);
if (refused !== null) process.stderr.write(refused);
const dataDir = refused === null ? initDataDir({ env: trusted, packaged: app.isPackaged, appData: app.getPath('appData') }, (s) => process.stderr.write(s)) : null;
if (dataDir === null) app.exit(1);
else {
  app.setPath('userData', dataDir);
  app.setPath('sessionData', dataDir);
  app.setPath('logs', path.join(dataDir, 'logs'));
  registerAppScheme();
  quietSessions();
  quietResolver(); // XAIBO-PROD-797: before ready, so the network service starts with it
  if (!app.requestSingleInstanceLock()) app.exit(0); // second instance; the first gets 'second-instance'
  else start(dataDir);
}

function start(dataDir: string) {
  const log = createLogger({ dir: app.getPath('logs'), secret: loadInstallSecret(dataDir) });
  installCrashPolicy(process, log); // P1-T13: error codes only; main keeps running
  const dev = devOrigin(trusted, app.isPackaged);
  let win: BrowserWindow | null = null;
  let tray: Tray | null = null; // held so it is not garbage-collected
  let quitting = false;
  let stopped = false;
  let blocked = 0;
  let serviceMetrics: ServiceMetrics | null = null;

  const show = () => showWindow(win);
  // V1C-T08b (security review M1), R-c-4: every native sheet is counted (modals.ts), so an MCP interrupt dialog never queues behind another one
  const { box, openSheet, saveSheet } = sheets(dialog);
  let pageReady = false; // a port sent to a loading page is lost; did-finish-load sends one
  const sendPort = () => {
    if (!win || !pageReady) return;
    const port = supervisor.connect();
    if (port) win.webContents.postMessage('port', null, [port]);
  };
  // XAIBO-PROD-597 (P6-T08a slice B; D-P6-20, security review): main owns the grant confirmation (grants.ts). The picker and the
  // message box are sheets on our window and are refused while it does not exist; only the grant button sends the binding.
  const grants = grantFlow({
    pickExecutable: async () => {
      if (!win || win.isDestroyed()) return null;
      const r = await openSheet(win, { title: 'Choose the agent executable to grant', properties: ['openFile'] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    realpath: (p) => realpathSync.native(p),
    confirm: (d) => sheet(d, false),
    send: (c) => supervisor.send(c),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    now: () => performance.now(),
  });
  // XAIBO-PROD-600 (P6-T12 slice 2; D-P6-21): main owns the confirmation of a real-profile apply (apply-confirm.ts); the message
  // box is a sheet on our window and refused while it does not exist; only the apply button sends the binding.
  const applies = applyFlow({
    confirm: (d) => sheet(d, false),
    send: (c) => supervisor.send(c),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    now: () => performance.now(),
  });
  // XAIBO-PROD-623 (P7-T04, design §6.7): main owns the launch (launch/flow.ts): the service supplies the launch info (one reply per
  // request id, 10 s, none after a service restart); the grant dialog is a sheet on our window and refused while it does not exist;
  // the provisional row goes to the service. XAIBO_LAUNCH_STUB=1 (E2E, behind the XAIBO_E2E marker) records the script instead of
  // opening Terminal, then removes it as Terminal's run would.
  const infoWaits = new Map<number, (agents: LaunchAgentInfo[] | null) => void>();
  let infoId = 0;
  // XAIBO-PROD-626: resume targets (same correlation as the launch info); Open in VS Code through shell.openExternal, or (E2E,
  // XAIBO_EXTERNAL_STUB=1 behind the marker) a record of the allowlisted URL
  const targetWaits = new Map<number, (t: ResumeTarget | null) => void>();
  const ackWaits = new Map<string, (ok: boolean) => void>(); // G7-3: a provisional row is registered (acknowledged) before Terminal opens
  const externalStub = trusted.XAIBO_EXTERNAL_STUB === '1' ? path.join(app.getPath('logs'), 'external-stub.jsonl') : null;
  const launchStub = trusted.XAIBO_LAUNCH_STUB === '1' ? path.join(app.getPath('logs'), 'launch-stub.jsonl') : null;
  // XAIBO-PROD-708 (D-A-15 Part B): the Agent protocol registry's rows take the executable, names, login PATH and profiles from the
  // latest launch info (the flow reads it right before every preview and launch); the declarations only from the bundled catalog.
  let lastInfo: LaunchAgentInfo[] | null = null;
  const acpDecls = bundledAcp();
  // XAIBO-PROD-718 #14: one parent-channel request (launch info, resume target, worktree ask) under the shared infoId counter; the
  // waiter answers once (a reply, or null from a service restart); the timeout resolves fallback without it, so onReply never runs then
  const parentAsk = <T>(waits: Map<number, (r: T) => void>, msg: (id: number) => ServiceCommand, ms: number, fallback: T, onReply?: (r: T) => void): Promise<T> => new Promise((resolve) => {
    const id = ++infoId;
    const timer = setTimeout(() => { waits.delete(id); resolve(fallback); }, ms);
    waits.set(id, (r) => { clearTimeout(timer); waits.delete(id); onReply?.(r); resolve(r); });
    supervisor.send(msg(id));
  });
  const launchInfo = () => parentAsk<LaunchAgentInfo[] | null>(infoWaits, (id) => ({ v: IPC_VERSION, type: 'launchInfo', id }), 10_000, null, (agents) => { lastInfo = agents; });
  const resumeTarget = (session: number) => parentAsk<ResumeTarget | null>(targetWaits, (id) => ({ v: IPC_VERSION, type: 'resumeTarget', id, session }), 10_000, null);
  // XAIBO-PROD-718 #13: a Cancel-default sheet on our window (options exactly as given); no window is answered as Cancel
  const sheet = async (o: MessageBoxOptions, showFirst = true) => {
    if (showFirst) show();
    return win && !win.isDestroyed() ? (await box(win, o)).response === 1 : false;
  };
  // XAIBO-PROD-707 (D-A-15 C-M2, C-M3): one EC-20 lock for the embedded terminal, ACP, app-server channels (also by thread id) and
  // the launch flow's reservation (an embedded resume between its last check and its registration); the flow, ACP and app-server
  // all ask this one function.
  const controlled = (session: number, native?: NativeThread): boolean =>
    bridge.controlled(session) || acp.controlled(session, native) || owned.controlled(session, native) || launches.reserved(session);
  const launches = launchFlow({
    dataDir: dataDir!,
    info: launchInfo,
    uuid: randomUUID, now: Date.now, mono: () => performance.now(),
    confirm: (d) => sheet(d, false),
    // XAIBO-PROD-791 (V1D-T04b): Linux opens x-terminal-emulator; XAIBO_LAUNCH_STUB=no-terminal shows the Unavailable state (visual check)
    spawner: trusted.XAIBO_LAUNCH_STUB === 'no-terminal' ? { open: async () => false, available: () => false }
      : launchStub ? { open: async (file) => { appendQuiet(launchStub, `${JSON.stringify({ script: readFileSync(file, 'utf8') })}\n`); unlinkSync(file); return true; } }
      : process.platform === 'linux' ? linuxTerminalSpawner({ trusted, dataDir: dataDir! }) : terminalSpawner,
    register: (row) => new Promise((resolve) => {
      const timer = setTimeout(() => { ackWaits.delete(row.key); resolve(false); }, 5_000);
      ackWaits.set(row.key, (ok) => { clearTimeout(timer); ackWaits.delete(row.key); resolve(ok); });
      supervisor.send({ v: IPC_VERSION, type: 'provisional', row });
    }),
    remove: (key, spawned) => supervisor.send({ v: IPC_VERSION, type: 'removeProvisional', key, ...(spawned === false ? { spawned } : {}) }), // GA-3 d4: settled before spawn
    target: resumeTarget,
    openExternal: async (url) => { if (externalStub) appendQuiet(externalStub, `${JSON.stringify({ url })}\n`); else await shell.openExternal(url); },
    // XAIBO-PROD-699 (V1A-T07): embedded launches start in a main-owned PTY, registered unbound under their provisional row; the
    // service's binding of that row makes them Controlled here (onProvisionalBound), which also locks a second resume (EC-20)
    embed: async (r) => {
      const res = await launchEmbedded(r, { trusted, start: (q) => ptys.start(q), version: exactVersion }); // XAIBO-PROD-706: probe answer by exact version
      if (res.status === 'started') {
        bridge.register(res.handle, { title: r.title, detail: r.detail, session: null, authority: 'unbound', cols: 80, rows: 24, launch: r.key, lock: r.lock ?? null });
        // XAIBO-PROD-704 (V1A-T11): the terminal status binds with control (embedded needs the session id: D-A-11)
        if (r.nativeId) termBinder.add(r.key, res.handle, { agent: r.agent, profile: r.profileId, sid: r.nativeId });
      }
      return res;
    },
    controlled,
    // XAIBO-PROD-701: shown beside Launch, Load and Resume; XAIBO-PROD-709: a Codex start is main's own app-server; XAIBO-PROD-710 (D-A-16,
    // review L2): so are its Resume and Fork; Codex has no Agent protocol Load
    protocol: (agent, op) => (agent === 'codex' ? (op === 'load' ? NO_LOAD : owned.available()) : acp.reason(agent, op)),
    worktreeBlocked: (cwd) => worktrees.blocksLaunch(cwd), // XAIBO-PROD-702 (review M9)
    acp: { args: (agent) => acpDecls.get(agent)?.args ?? null, start: (q) => acp.start(q) }, // XAIBO-PROD-708 (review B-M1): only from launch()
    // XAIBO-PROD-709 (V1A-T05b; review H1, M1, L5): main issues the single-use token for its own window and starts at once (the renderer
    // never holds one); home is the chosen profile (default, or its variable and root), never the default by omission
    appserver: {
      start: async (q) => {
        if (!win || win.isDestroyed()) return { ok: false, reason: 'closed' };
        const window = win.webContents.id;
        const home = homeOf(q.envKeys, q.profileRoot);
        // XAIBO-PROD-710 (C-L4): from is the flow's, built in main from the stored target only
        const r = await owned.op(window, { op: 'start', launchToken: owned.issue({ window, profile: q.profileId, profileLabel: q.profileLabel, cwd: q.cwd, envKeys: q.envKeys, home, loginPath: q.loginPath, ...(q.from ? { from: q.from } : {}) }) });
        return r.status === 'started' ? { ok: true, handle: r.handle } : { ok: false, reason: r.status === 'refused' ? r.reason : r.status };
      },
    },
  });
  // XAIBO-PROD-702/703 (V1A-T09/T10): New worktree. Main mints the ids, keeps digests and the picked parent, and confirms creation
  // (M7) and removal (M6) in native sheets; the service runs git. One reply per request id; none after a service restart.
  const worktreeWaits = new Map<number, (r: unknown) => void>();
  const worktrees = worktreeFlow({
    // ponytail: a 2 GiB copy at the cap fits 15 min; a timeout or no reply is unavailable
    send: async (c) => (await parentAsk<unknown>(worktreeWaits, (id) => ({ v: IPC_VERSION, type: 'worktree', id, ask: c }), c.op === 'create' ? 15 * 60_000 : 120_000, null)) ?? { status: 'refused', code: 'unavailable' },
    uuid: randomUUID, mono: () => performance.now(),
    confirm: (d) => sheet(d, false),
    pickFolder: async () => {
      if (!win || win.isDestroyed()) return null;
      const r = await openSheet(win, { properties: ['openDirectory', 'createDirectory'] });
      return r.canceled ? null : r.filePaths[0] ?? null;
    },
    // ponytail: protocol channels block removal only while main runs (live cwds, no durable reservation for protocol launches);
    // a durable record like the PTY launch store if a crash between launch and removal matters
    ptyCwds: () => [...ptys.cwds(), ...acp.cwds(), ...owned.cwds()], // GA-3 d1: protocol channels hold a worktree too
    log: (event) => log.log(event),
  });
  const notifyStub = trusted.XAIBO_NOTIFY_STUB === '1' ? path.join(app.getPath('logs'), 'notify-stub.jsonl') : null;
  // XAIBO-PROD-647 (V1M-T15b; design v2 D): the mission port to the service over the parent channel and main's mission lifecycle.
  // ponytail: unprovisioned (no mission supervisor) until the owner's T05 provisioning is admitted; T15c/T16 build the supervisor and
  // send the real admission. Nothing can launch meanwhile; Stop and Quit still journal through the service.
  const missionDir = path.join(dataDir!, 'missions');
  const remoteMissions = createRemotePort({ send: (c) => supervisor.send(c) });
  // XAIBO-PROD-652 (V1M-T15g; design v2 B, review M9): the run watchdog and the run loop exist once provisioning made the supervisor;
  // until then nothing can launch, so a watch before it is a no-op by design.
  const missionLive = createLiveSpend();
  const missionPending = createPendingEnds(missionDir);
  let missionSup: ReturnType<typeof createSupervisor> | null = null;
  let realWatches: RunWatches | null = null;
  const watches: RunWatches = { watch: (id) => realWatches?.watch(id), unwatch: (id) => realWatches?.unwatch(id), watching: () => realWatches?.watching() ?? [] };
  const readConfigText = () => { try { return readFileSync(CONFIG_PATH, 'utf8'); } catch { return null; } };
  let evidenceBusy = false;
  // XAIBO-PROD-654 (V1M-T15i review L9): an allow entry in the path's ACL (the launcher's acl_allows); an ls that fails counts as one
  // ponytail: a 5 s per-path cache bounds the synchronous ls calls while a draft resolves (code review L4); names with spaces match (L9)
  const aclSeen = new Map<string, { at: number; v: boolean }>();
  const hasAllowAcl = (p: string) => {
    const hit = aclSeen.get(p);
    if (hit && Date.now() - hit.at < 5_000) return hit.v;
    const b = runSync('/bin/ls', ['-led', '--', p], { timeoutMs: 2_000, maxBytes: 1 << 16, env: {} });
    const v = !b || /^\s*\d+: .+ allow /m.test(b.toString('utf8'));
    if (aclSeen.size > 256) aclSeen.clear();
    aclSeen.set(p, { at: Date.now(), v });
    return v;
  };
  const currentContainment = () => containmentState({ read: (p) => { try { return readFileSync(p); } catch { return null; } }, run: systemDeps().run });
  const aces = createAces({ dataDir: dataDir!, run: systemDeps().run, owner: userInfo().username, ownerUid: process.getuid?.() ?? -1, missionRoot: MISSION_ROOT });
  const startClaude = ((s: Record<string, unknown>) => { try { modelTable ??= loadModels(); } catch { return { ok: false, code: 'models' }; } return startAuthor({ ...s, table: modelTable } as never); }) as never;
  // XAIBO-PROD-653 (V1M-T15h review M4): the installed author and reviewer contract lines must still be the granted ones
  const contractsReady = (c?: { author: string; reviewer: string }) => !!c && ([['author', CONTRACT_IDS.author], ['reviewer', CONTRACT_IDS.reviewer]] as const)
    .every(([k, id]) => { const l = readContract(CONFIG_PATH, id); return !!l && contractLineDigest(l.line) === c[k]; });
  let modelTable: ReturnType<typeof loadModels> | null = null; // ponytail: loaded on first launch; a missing table refuses the launch (T17 checks the packaged path)
  const missionReviewer = createMainReviewer({ port: remoteMissions.port, supervisor: () => missionSup as unknown as LoopSupervisor | null, aces, start: startClaude,
    startOptions: () => ({ configPath: CONFIG_PATH, launcherPath: LAUNCHER_PATH }),
    bind: (c) => bindLaunch({ configPath: CONFIG_PATH, launcherPath: LAUNCHER_PATH, approvedManaged: c.managed, contract: CONTRACT_IDS.reviewer, role: 'reviewer', cwd: c.cwd, paths: [], prompt: c.prompt, binding: c.binding as unknown as Binding }),
    pending: missionPending, live: missionLive, now: Date.now, newSession: randomUUID });
  const loop = createRunLoop({
    port: remoteMissions.port, supervisor: () => missionSup as unknown as LoopSupervisor | null, aces, watches,
    preflight: async (plan) => (contractsReady(plan.contracts) ? verifierReady({ record: readContainment(dataDir!), current: await currentContainment(), config: readConfigText(), plan }) : 'contract-changed'),
    bind: (c) => bindLaunch({ configPath: CONFIG_PATH, launcherPath: LAUNCHER_PATH, approvedManaged: c.managed, contract: CONTRACT_IDS.author, cwd: c.cwd, paths: c.paths, prompt: c.prompt, binding: c.binding as unknown as Binding }),
    start: startClaude,
    cleanSnapshots: () => cleanSnapshots(MISSION_ROOT),
    reviewer: missionReviewer,
    // XAIBO-PROD-655 (V1M-T15j): the run finish; the candidate's checks use the verifier's runner and bound digests
    finisher: createMainFinisher({ port: remoteMissions.port, root: MISSION_ROOT, reviewer: missionReviewer,
      gate: async (runId) => (await remoteMissions.port.authorize({ runId, action: 'check' }).catch(() => null))?.ok === true && !(missionSup?.blocked(runId) ?? true),
      containment: async () => ({ record: readContainment(dataDir!), current: await currentContainment() }),
      readyRunner: async (c) => {
        const plan = await remoteMissions.port.checkPlan(c.runId).catch(() => null) as { ok?: boolean; ids?: string[] } | null;
        const text = readConfigText();
        if (!plan?.ok || !Array.isArray(plan.ids) || typeof text !== 'string') return 'contract-changed';
        const sp = splitConfig(text);
        const pairs = plan.ids.map((id) => sp.pairs.get(id));
        return sp.problem || pairs.some((p) => !p) || c.checks.some((k) => !sp.pairs.has(k.id)) || runCheckDigest(infraDigest(text), pairs as never) !== c.checkDigest ? 'contract-changed' : null;
      },
      makeRunner: (c) => {
        const text = readConfigText() ?? '';
        const sp = splitConfig(text);
        return createCheckRunner({ supervisor: missionSup as never, root: MISSION_ROOT, runId: c.runId, readConfig: readConfigText, allowed: c.checkPrincipals,
          bound: { infra: infraDigest(text), pairs: Object.fromEntries(c.checks.filter((k) => sp.pairs.has(k.id)).map((k) => [k.id, pairDigest(sp.pairs.get(k.id)!)])) } });
      } }),
    startOptions: () => ({ configPath: CONFIG_PATH, launcherPath: LAUNCHER_PATH }),
    verifier: (c) => {
      const s = missionSup;
      if (!s) return Promise.resolve({ ok: false as const, reason: 'unprovisioned' });
      return createMainVerifier({ port: remoteMissions.port, supervisor: s as never, dataDir: dataDir!, root: MISSION_ROOT, readConfig: readConfigText, containment: currentContainment,
        ownerUid: process.getuid?.() ?? -1,
        uidOf: async (u) => { const r = await systemDeps().run('/usr/bin/id', ['-u', u]); const t = r && r.code === 0 ? r.stdout.toString('utf8').trim() : ''; return /^\d+$/.test(t) ? Number(t) : null; } })(c);
    },
    pending: missionPending, live: missionLive, now: Date.now, newSession: randomUUID,
  });
  const missions = createMissionRuntime({ port: remoteMissions.port, reset: (why) => remoteMissions.reset(why), supervisor: null, pending: missionPending,
    stops: createStopMarks(missionDir), live: missionLive, watches, now: Date.now, recover: () => loop.recover(),
    drive: (id) => { void loop.drive(id).then((r) => log.log('mission_drive_' + r.code)); } }); // code review M4: the end code is logged (an enum, never ids)
  // XAIBO-PROD-648 (V1M-T15c): main owns the run approval and resume consent (approve.ts); the dialog is a sheet on our window.
  // Facts come from provisioning (V1M-T15e): null until admitted with every contract, so approvals refuse 'unprovisioned' meanwhile.
  // XAIBO-PROD-650 (V1M-T15e; design .handoff/v1m-t15e-design.md v2, D-M-16): provisioning. Xaibo only drafts the config and shows the
  // commands; the owner installs them. The account name and paths stay in the local UI and are never logged.
  const readBytes = (p: string) => { try { return readFileSync(p); } catch { return null; } };
  // code review 5: the Claude binary is large; hashed once per file identity, not on every ready
  const inspected = new Map<string, { key: string; v: { sha: string; macho: boolean; rootOwned: boolean } }>();
  const inspect = (p: string) => {
    try {
      const st = statSync(p);
      const key = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`; // re-review 4: ctime cannot be set from user space
      const hit = inspected.get(p);
      if (hit?.key === key) return hit.v;
      const b = readFileSync(p);
      const l = lstatSync(p);
      const v = { sha: createHash('sha256').update(b).digest('hex'), macho: b.length >= 4 && [0xcffaedfe, 0xcafebabe, 0xfeedfacf, 0xbebafeca].includes(b.readUInt32BE(0)),
        rootOwned: l.isFile() && l.uid === 0 && (l.mode & 0o022) === 0 };
      if (inspected.size > 8) inspected.clear();
      inspected.set(p, { key, v });
      return v;
    } catch { return null; }
  };
  const provision = createProvision({
    dataDir: dataDir!, ownerUid: process.getuid?.() ?? -1,
    plan: async () => { const me = userInfo(); const c = (await launchInfo())?.find((a) => a.agent === 'claude-code');
      return setupPlan({ home: me.homedir, dataDir: dataDir!, resources: process.resourcesPath, owner: me.username, claude: c ? { executable: c.executable, version: c.version } : null, read: readBytes, inspect, realpath: (p) => realpathSync.native(p) }); },
    launcherPresent: () => { try { lstatSync(LAUNCHER_PATH); return true; } catch { return false; } },
    readConfig: () => { try { return readFileSync(CONFIG_PATH, 'utf8'); } catch { return null; } },
    inspect,
    admit: (s) => admit(s, systemDeps()),
    probeLabels: async (p) => {
      const all: string[] = [];
      for (const u of [...p.author, ...p.reviewer, ...p.check]) {
        const r = await systemDeps().run('/usr/bin/sudo', ['-n', '-u', u, LAUNCHER_PATH, 'probe']);
        const pr = r && r.code === 0 ? parseProbe(r.stdout) : null;
        const labels = pr ? serviceLabels(pr) : null;
        if (!labels) return null;
        all.push(...labels);
      }
      return all;
    },
    makeSupervisor: ({ principals, services }) => {
      const s = createSupervisor({ dataDir: dataDir!, launcher: LAUNCHER_PATH, principals, services, hold, run: systemDeps().run });
      missionSup = s; // XAIBO-PROD-652: the loop, the verifier and the watchdog use the one supervisor provisioning made
      realWatches = createRunWatches({ port: remoteMissions.port, supervisor: s, live: missionLive,
        onLose: (runId, reason) => { void loseAuthority({ port: remoteMissions.port, supervisor: s, runId, reason, detectedAt: Date.now(), now: Date.now }).catch(() => null); } });
      return s;
    },
    runtime: missions,
    send: (admission) => supervisor.send({ v: IPC_VERSION, type: 'missionAdmission', admission }),
    confirm: (d) => sheet(d, false),
    now: () => performance.now(),
    readContract: (id) => readContract(CONFIG_PATH, id),
    managed: () => managedState(),
    secure: (p) => secureChain(p, (x) => { try { return lstatSync(x); } catch { return null; } }, MISSION_ROOT, hasAllowAcl), // XAIBO-PROD-651 review L1
    resolve: (name) => resolveTool(name, (x) => { try { lstatSync(x); return true; } catch { return false; } }, (x) => realpathSync.native(x),
      (p) => secureChain(p, (x) => { try { return lstatSync(x); } catch { return null; } }, MISSION_ROOT, hasAllowAcl)),
  });
  const missionApprovals = createApprovalFlow({ port: remoteMissions.port, facts: () => provision.facts(),
    confirm: (d) => sheet(d, false),
    now: () => performance.now(), uuid: randomUUID, runtime: missions });
  let mcpCtl: McpControl | null = null; // V1C-T08b: created with the channel registries below
  const supervisor = new Supervisor<MessagePortMain>({
    fork: () => utilityProcess.fork(path.join(here, '..', 'service', 'index.js'), [], {
      serviceName: 'xaibo-service', env: serviceEnv(trusted, { dataDir, packaged: app.isPackaged, resourcesPath: process.resourcesPath }),
    }),
    channel: () => new MessageChannelMain(),
    onHealth: (h) => {
      win?.webContents.send('health', h);
      // review M3: the admission reaches the service before boot reconciles (the parent channel keeps order)
      if (h.state === 'running') void provision.ready().catch(() => null); // V1M-T15e: NO_ADMISSION first (synchronously), then reconcile and admit
      if (h.state === 'running') term.resend((x) => bridge.inputAllowed(x)); // XAIBO-PROD-704 review L4: a new service rebuilds the facets of controlled terminals (code review L-1)
      if (h.state === 'running') acp.serviceBack(); // XAIBO-PROD-701 review M3: stale channels bind again under a new generation
      if (h.state === 'running') void owned.service(true); // V1A-T05 threat 13: control binds again for threads still loaded
    },
    onMission: (m) => remoteMissions.receive(m),
    onExit: () => { void missions.serviceExit(); bridge.lost(); acp.serviceLost(); void owned.service(false); mcpCtl?.serviceExit(); }, // review H1 (T11): a service exit stops every lease before any respawn; T07 review M1: terminal control is lost (input off); XAIBO-PROD-701 review M3: Agent protocol control is stale
    onSpawn: () => { remoteMissions.reset('restart'); serviceMetrics = null; grants.reset(); applies.reset(); for (const w of [...infoWaits.values()]) w(null); for (const w of [...targetWaits.values()]) w(null); for (const w of [...worktreeWaits.values()]) w(null); for (const w of [...ackWaits.values()]) w(false); for (const w of [...ownedAcks.values()]) w(false); sendPort(); }, // a new service process: no stale metrics (review L1), grant or apply flow
    onGrant: (g) => grants.receive(g),
    onMcpControl: (e) => mcpCtl?.receive(e), // V1C-T08b
    onApply: (a) => applies.receive(a),
    onLaunchInfo: (l) => infoWaits.get(l.id)?.(l.agents),
    onWorktree: (w) => worktreeWaits.get(w.id)?.(w.result),
    onResumeTarget: (r) => targetWaits.get(r.id)?.(r.target),
    onProvisionalAck: (a) => ackWaits.get(a.key)?.(true),
    onProvisionalBound: (b) => { for (const x of b.bound) { bridge.bind(x.key, x.session); bindTerm(x.key); } },
    onAcpAck: (a) => { acp.acknowledge(a.generation, a.ok); ownedAcks.get(a.generation)?.(a.ok); }, // XAIBO-PROD-701; V1A-T05 app-server control
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    now: Date.now,
    quitMs: SERVICE_QUIT_MS,
    log: (event, fields) => log.log(event, fields),
    // P3-T11 (EC-59): the text is built from agent, label and state only; test mode records it with an hrtime stamp.
    onMetrics: (m) => { serviceMetrics = foldMetrics(serviceMetrics, m.metrics); }, // P4-T10c2: for the diagnostics bundle
    onNotify: (n) => {
      const title = notificationText(n.agent, n.label, n.state);
      if (notifyStub) appendFileSync(notifyStub, `${JSON.stringify({ title, t: process.hrtime.bigint().toString() })}\n`);
      else showNotification(Notification, title, (event, fields) => log.log(event, fields));
    },
  });

  app.on('second-instance', show);
  app.on('activate', show);
  app.on('window-all-closed', () => { /* tray app: keep running */ });
  // XAIBO-PROD-688 (V1A-T03a): main owns the PTYs. Input follows the registered authority (XAIBO-PROD-689): nothing in product
  // registers a terminal as controlled until T04 binds it to its session, so product input stays denied (review M4).
  // XAIBO-PROD-704 (V1A-T11): terminal program status: main parses PTY output; the service gets enums keyed by main's binding only
  const term = createTermStatus({ send: (m) => supervisor.send(m), now: Date.now, mono: () => performance.now() }); // XAIBO-PROD-706 code review L2
  // An embedded launch's PTY binds its terminal status once the bridge made it Controlled here (code review M-2: osc7501.ts)
  const termBinder = createTermBinder({ term, controlled: (h) => bridge.inputAllowed(h) });
  const bindTerm = termBinder.bound;
  const kill = (pid: number, signal: 'SIGHUP' | 'SIGKILL') => { try { process.kill(pid, signal); return true; } catch { return false; } };
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const ptys = createPtyHost({ spawn: nodePtySpawn, ps: psSnapshot, uuid: randomUUID, inputAllowed: (h) => bridge.inputAllowed(h), pending: queuedBytes, term, kill, sleep });
  // XAIBO-PROD-689 (V1A-T03b): the renderer's side of the PTYs: opaque handles, bounded ops, End confirmed here (Cancel default).
  const bridge = createPtyBridge({
    host: ptys,
    send: (m) => { if (win && !win.isDestroyed()) win.webContents.send('pty', m); },
    confirmEnd: (title, signal) => sheet({ type: 'warning', message: 'End this terminal and its child processes? Unsaved work may be lost.', detail: title, buttons: ['Cancel', 'End terminal'], defaultId: 0, cancelId: 0, signal }),
  });
  // Quit (design §6.15.6; review H4, M3): one Cancel-default warning while terminals live, before anything stops; `quitting` (the
  // window really closes) is set only once the quit is confirmed. SIGTERM and OS shutdown cannot answer a dialog: teardown directly.
  // ponytail: the warning names a count only; it lists each terminal by agent, profile and cwd once T07 records launch metadata.
  // XAIBO-PROD-701 (V1A-T06; design .handoff/v1a-t06-design.md): Agent protocol channels main owns (acp.ts): real hold, ps and
  // teardown; dialogs are sheets on our window. XAIBO-PROD-708 (D-A-15 Part B): the bundled catalog declares agy 1.5.6 only (main reads
  // it itself); start, Load and Resume run only from the launch flow's previews (review B-M1). XAIBO-PROD-710 (V1A-T06b): the channel
  // list is pushed to our window on every change.
  const acp = createAcpRegistry({
    dataDir: dataDir!, trusted,
    agent: (id) => acpAgent(id, acpDecls, lastInfo),
    version: exactVersion, // D-A-15: the exact release of the granted bytes, read with the launch environment
    profile: (profileId, agent) => acpProfile(lastInfo, agent, profileId),
    profileLabel: (profileId, agent) => lastInfo?.find((x) => x.agent === agent)?.profiles.find((x) => x.id === profileId)?.label ?? null, // GA-2 f5
    mono: () => performance.now(),
    confirmGrant: (d, signal) => sheet({ ...d, signal }, false), // GA-6 R-M2
    confirmEnd: (detail, signal) => sheet({ type: 'warning', message: 'End this agent and its child processes? Unsaved work may be lost.', detail, buttons: ['Cancel', 'End agent'], defaultId: 0, cancelId: 0, signal }),
    stored: async (session) => acpStored(await resumeTarget(session)), // D-A-15 Part B: acp = the service's kv mark; liveness as classified there
    locked: controlled, // C-M2: the shared lock (its own channels included; code review L3: by session id too) // C-M2: the shared lock (its own channels included)
    send: (c) => supervisor.send(c),
    ended: (generation, lost) => supervisor.send({ v: IPC_VERSION, type: 'acpEnd', generation, lost }),
    log: (event, fields) => log.log(event, fields),
    ps: psSnapshot, kill, sleep,
    uuid: randomUUID,
    push: (list) => { if (win && !win.isDestroyed()) win.webContents.send('acp', list); mcpCtl?.changed(); }, // XAIBO-PROD-710 (review M4); V1C-T08b
  });
  // XAIBO V1A-T05 (design .handoff/v1a-t05-design.md): Codex app-server channels main owns (appserver/control.ts): real hold, ps and
  // teardown; Deny and End are sheets on our window; the service acknowledges each control generation (its acpAck reply).
  // XAIBO-PROD-709 (V1A-T05b): Codex detection is the latest launch info main cached (the flow reads it right before every preview and
  // launch); only the launch flow issues tokens (review L5). E2E runs this real path with a fake codex on PATH (no stub route).
  const ownedAcks = new Map<string, (ok: boolean) => void>();
  const owned = createOwnedControl({
    dataDir: dataDir!, trusted, spawn: hold, ps: psSnapshot, uuid: randomUUID, now: () => performance.now(), version: app.getVersion(),
    codex: () => { const a = lastInfo?.find((x) => x.agent === 'codex'); return a?.executable ? { executable: a.executable, version: a.version, names: a.names } : null; }, // XAIBO-PROD-709
    exactVersion, target: resumeTarget, locked: controlled, worktreeBlocked: (cwd) => worktrees.blocksLaunch(cwd), // D-A-15 C-M1, C-M2, C-L4
    kill, sleep,
    publish: (c) => {
      if (c.type !== 'control' || !c.live) { supervisor.send(c); return true; }
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => { ownedAcks.delete(c.gen); resolve(false); }, 10_000);
        ownedAcks.set(c.gen, (ok) => { clearTimeout(timer); ownedAcks.delete(c.gen); resolve(ok); });
        supervisor.send(c);
      });
    },
    push: (list) => { if (win && !win.isDestroyed()) win.webContents.send('owned', list); mcpCtl?.changed(); }, // V1C-T08b: bindings re-checked on every change
    log: (event, fields) => log.log(event, fields),
    // XAIBO-PROD-709 (T05b review L3): the sheet names its destination and closes with Quit's signal (as ACP's End)
    confirm: (kind, detail, signal) => {
      const o = kind === 'deny' ? { message: 'Deny this request?', detail: `${detail}\nThe agent is told the request was denied.`, buttons: ['Cancel', 'Deny'] }
        : { message: 'End this agent and its child processes? Unsaved work may be lost.', detail, buttons: ['Cancel', 'End agent'] };
      return sheet({ type: 'warning', ...o, defaultId: 0, cancelId: 0, signal });
    },
  });
  // V1C-T08b (plan V1C-T08 record F r4 section 4): MCP interrupt requests the service admitted; Review reaches it from the renderer (T08c).
  mcpCtl = createMcpControl({
    channels: { 'app-server': owned.mcp, acp: acp.mcp },
    send: (c) => supervisor.send(c),
    confirm: (d, signal) => sheet({ ...d, signal }),
    push: (list) => { if (win && !win.isDestroyed()) win.webContents.send('mcpControl', list); },
    busy,
    now: () => performance.now(),
    log: (event) => log.log(event),
  });
  const quitFlow = createQuitFlow({
    ...composeQuit([{ pending: () => ptys.pending(), admission: (open) => { ptys.admission(open); if (!open) bridge.abort(); else bridge.reopen(); }, endAll: async () => { const r = await ptys.endAll(); return { failed: r.failed, unresolved: r.left.map((h) => bridge.title(h) ?? 'Terminal') }; } }, acp,
      { pending: () => owned.quitCount(), admission: (open) => owned.admission(open), endAll: () => owned.endAll() },
      { pending: () => 0, admission: (open) => mcpCtl?.admission(open), endAll: async () => ({ failed: false }) }]), // V1C-T08b: Quit expires pending MCP requests // V1A-T05 review L8 // T03b review L11: End sheets close while Quit runs; XAIBO-PROD-701: one warning, PTYs and channels
    ask: async (n, signal) => {
      const o = { type: 'warning' as const, message: 'Quit with live terminals?', detail: `Quitting ends ${n} terminal${n === 1 ? '' : 's'} and their child processes. Unsaved work may be lost.`, buttons: ['Cancel', 'Quit Xaibo'], defaultId: 0, cancelId: 0 };
      // code review M-h, fix re-review H-1: always a sheet on the shown window (an app-modal box blocks main on macOS and cannot be
      // closed by a takeover); no window at all is answered as Cancel
      return sheet({ ...o, signal });
    },
    // GA-1 a3 (§6.15.6): a teardown failure is visible before the shutdown: a fixed reason and the unresolved names (a sheet, as ask)
    failed: async (names, signal) => {
      show();
      if (win && !win.isDestroyed()) await box(win, { type: 'warning', message: 'Some terminals could not be ended', detail: failedDetail(names), buttons: ['Quit Xaibo'], defaultId: 0, signal });
    },
    // V1M-T15b review H2: the mission stops always finish (bounded by the supervisor budget) before the service is stopped
    shutdown: async () => { quitting = true; await owned.endAll().catch(() => null); await missions.quit().catch(() => null); await supervisor.stop(); }, // V1A-T05: idle channels too
    exit: () => { stopped = true; app.quit(); },
    log: (event) => log.log(event),
  });
  app.on('before-quit', (e) => {
    if (stopped) return;
    e.preventDefault();
    quitFlow.request(true);
  });
  // code review M-g: interactivity per request, no sticky flag; a non-interactive request while the warning is open takes over
  process.on('SIGTERM', () => quitFlow.request(false));
  // fix re-review L-6: Electron 45 types this listener without an event (its d.ts text says e.preventDefault() can delay shutdown;
  // unverified at runtime), so teardown races the OS shutdown: a documented limit. ponytail: with no window at all an interactive Quit
  // answers Cancel (only SIGTERM still quits); the window is only ever hidden, never destroyed, while the app runs.
  powerMonitor.on('shutdown', () => quitFlow.request(false));
  // "Save diagnostics…" (P1-T13): sanitized bundle, 0600, to the file the user picks.
  const termCounters = () => { const c = term.counters(); return { osc7501Reports: c.osc7501Reports, osc7501ProbesUnanswered: c.osc7501ProbesUnanswered, ...Object.fromEntries(Object.entries(c.osc7501Dropped).map(([k, v]) => [`osc7501Dropped_${k}`, v])) }; };
  // XAIBO-PROD-721 (V1B-T12b): returns its outcome (the Diagnostics view's Export masked bundle). One save at a time (review #12):
  // while a save dialog is open (tray, menu or view) another request is answered canceled (review r2 #8), never a failure.
  let saving = false;
  // XAIBO-PROD-721 (security review M2): Export from the view needs a real mouse or key press in our window within the last
  // 2 s, so the page cannot open the save dialog on its own; the tray and menu items are native clicks.
  let lastInput = 0;
  const saveDiagnostics = async (): Promise<'saved' | 'canceled'> => {
    if (saving) return 'canceled';
    saving = true;
    try {
      const opts = { title: 'Save diagnostics', defaultPath: 'xaibo-diagnostics.json' };
      const r = await saveSheet(win, opts);
      if (r.canceled || !r.filePath) return 'canceled';
      writeBundle(r.filePath, buildBundle({
        app: { version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
        os: { platform: process.platform, release: release(), arch: process.arch },
        health: supervisor.health,
        counters: { requestsBlocked: blocked, ipcDropped: supervisor.dropped, ...termCounters() }, // XAIBO-PROD-704 code review L-5: counts only
        serviceMetrics,
        logTail: readLogTail(app.getPath('logs'), { lines: 200, bytes: 256 * 1024 }),
        localMetrics: readMetrics(path.join(dataDir, 'metrics'), { now: Date.now(), limit: PAGE_MAX }), // V1B-T12a: last 24 h, numbers only
      }));
      log.log('diagnostics_saved');
      return 'saved';
    } finally { saving = false; }
  };
  // XAIBO-PROD-721 (V1B-T12b; design §6.16.5): the Diagnostics view's query channel. Our window's main frame only; the request
  // is parsed in answerMetrics (page before a t1, or export); pages of METRICS_PAGE samples from the private day files; the
  // paused reason comes from the latest service report (null before one).
  ipcMain.handle('metrics', (e, request: unknown): Promise<MetricsReply> => (!win || win.isDestroyed() || !fromOurWindow(e, win) ? Promise.resolve({ status: 'invalid' }) : answerMetrics(request, {
    read: (before, limit) => readMetrics(path.join(dataDir, 'metrics'), { now: Date.now(), limit, ...(before === undefined ? {} : { before }) }),
    save: saveDiagnostics, // XAIBO-PROD-742 (GB-2 5): the recent-input check is answerMetrics' (lastInput below), canceled without it
    lastInput: () => lastInput,
    paused: () => (serviceMetrics ? Math.min(2, serviceMetrics.metricsPaused) as 0 | 1 | 2 : null),
    now: () => Date.now(),
    log: (code) => log.log(code),
  })));
  // Perf trace (P3-T10, XAIBO_PERF_TRACE=1 only): the renderer acks a painted delta id; stamped first, so the time is an
  // upper bound that includes this one IPC hop. Only from our window, only a positive integer, IDs only.
  const trace = trusted.XAIBO_PERF_TRACE === '1' ? path.join(app.getPath('logs'), 'perf-trace-main.jsonl') : null;
  ipcMain.on('paint-ack', (e, delta: unknown) => {
    const t = process.hrtime.bigint();
    if (!trace || !win || e.sender !== win.webContents || !Number.isSafeInteger(delta) || (delta as number) <= 0) return;
    appendQuiet(trace, `${JSON.stringify({ ev: 'paint', delta, t: t.toString() })}\n`); // XAIBO-PROD-430: never throws
  });
  // V1B-T12a (XAIBO-PROD-720, review r1 #1): the renderer's 5 s paint-stage summary; our window's main frame only, exact keys and
  // finite numbers (parsePaintStats), forwarded to the service as a typed command.
  ipcMain.on('paint-stats', (e, stats: unknown) => {
    const p = win && fromOurWindow(e, win) ? parsePaintStats(stats) : null;
    if (p) supervisor.send({ v: IPC_VERSION, type: 'paintStats', ...p });
  });
  // "Set path…" (P1-T08/T12): only from our window, only an agent id; the user picks the file, the service validates it.
  // XAIBO-PROD-595 (P6-T08 slice E part 2; D-P6-19 1a): Import catalog entry. Only from our window, no argument; the user picks a
  // JSON file and the service reads and validates it (bounded). Importing grants nothing.
  ipcMain.on('import-catalog', (e) => {
    if (!win || !fromOurWindow(e, win)) return; // import review L2: our window's main frame only
    void openSheet(win, { title: 'Choose an agent catalog entry', properties: ['openFile'], filters: [{ name: 'Agent catalog entry', extensions: ['json'] }] }).then((r) => {
      const file = r.filePaths[0];
      if (!r.canceled && file) supervisor.send({ v: IPC_VERSION, type: 'importCatalog', path: file });
    });
  });
  // XAIBO-PROD-597: Approve root / Grant probe / Grant setup. Our window's main frame only, ids only (parsed here); the outcome
  // carries no path or binding, and the log only the action and outcome (review L13).
  ipcMain.handle('grant', async (e, request: unknown): Promise<GrantOutcome> => {
    const ask = parseGrantAsk(request);
    if (!win || win.isDestroyed() || !fromOurWindow(e, win) || !ask) return { status: 'refused', code: 'invalid' };
    const out = await grants.ask(ask);
    log.log(`grant_${ask.action}_${out.status === 'refused' ? out.code : out.status}`);
    return out;
  });
  // XAIBO-PROD-600: Apply / Disconnect / Clean up on a real profile. Our window's main frame only, a kind and a preview id only
  // (parsed here); the outcome is the service's bound-checked reply; the log names only the kind and outcome.
  ipcMain.handle('confirm-apply', async (e, request: unknown): Promise<ApplyOutcome> => {
    const ask = parseApplyAsk(request);
    if (!win || win.isDestroyed() || !fromOurWindow(e, win) || !ask) return { status: 'refused', code: 'invalid' };
    const out = await applies.ask(ask);
    log.log(`apply_${ask.kind}_${out.status === 'refused' ? out.code : out.status}`);
    return out;
  });
  // XAIBO-PROD-623: Launch (options, preview, launch). Our window's main frame only, parsed here; the log names only the outcome.
  ipcMain.handle('launch', async (e, request: unknown): Promise<LaunchOptionsReply | LaunchPreviewReply | LaunchReply | ResumeOptionsReply | VsCodeReply> => {
    const ask = parseLaunchAsk(request);
    if (!win || win.isDestroyed() || !fromOurWindow(e, win) || !ask) return { status: 'refused', code: 'invalid' };
    if (ask.op === 'options') return launches.options();
    if (ask.op === 'preview') return launches.preview(ask);
    if (ask.op === 'resumeOptions') return launches.resumeOptions(ask.session);
    if (ask.op === 'resumePreview') return launches.resumePreview(ask.session, ask.mode, ask.confirmed, ask.destination);
    if (ask.op === 'protocolPreview') return launches.protocolPreview(ask.session, ask.mode); // XAIBO-PROD-708
    if (ask.op === 'vscode') { const v = await launches.openVsCode(ask.session); log.log(`vscode_${v.status === 'refused' ? v.code : v.status}`); return v; }
    const out = await launches.launch(ask.previewId);
    log.log(`launch_${out.status === 'refused' ? out.code : out.status}`);
    return out;
  });
  // XAIBO-PROD-702/703: New worktree asks. Our window's main frame only, parsed here; the flow logs only the op and a fixed outcome code.
  ipcMain.handle('worktree', async (e, request: unknown): Promise<unknown> => {
    const ask = parseWorktreeAsk(request);
    if (!win || win.isDestroyed() || !fromOurWindow(e, win) || !ask) return { status: 'refused', code: 'invalid' };
    const out = await (ask.op === 'options' ? worktrees.options(ask) : ask.op === 'pickParent' ? worktrees.pickParent() : ask.op === 'list' ? worktrees.list()
      : ask.op === 'preview' ? worktrees.preview(ask) : ask.op === 'page' ? worktrees.page(ask) : ask.op === 'measure' ? worktrees.measure(ask)
      : ask.op === 'create' ? worktrees.create(ask) : ask.op === 'removalPreview' ? worktrees.removalPreview(ask) : worktrees.remove(ask));
    return out;
  });
  // XAIBO-PROD-648 (V1M-T15c): mission reads and operations. Our window's main frame only, parsed here; run ids only reach the service,
  // inside commands main builds; approve and resume need main's native consent; Stop needs none (design §6.14.5). Mutations log op and outcome.
  let intakeBusy = false;
  // XAIBO-PROD-658 (T16c security review L2): the setup status's containment state is read once at a time and reused for 5 s (it hashes
  // three files and runs sw_vers); the record itself is read fresh every time
  let containmentCache: { at: number; p: ReturnType<typeof currentContainment> } | null = null;
  const containmentNow = () => { const t = Date.now(); if (!containmentCache || t - containmentCache.at > 5_000) containmentCache = { at: t, p: currentContainment() }; return containmentCache.p; };
  // XAIBO-PROD-649 (V1M-T15d): the repository is picked here in a native folder sheet (never a renderer path) and realpathed; the slug is parsed.
  const intakeOp = async (ask: MissionAsk, read: (p: Promise<unknown>) => Promise<MissionReply>): Promise<MissionReply> => {
    const port = remoteMissions.port;
    switch (ask.op) {
      case 'intakeOpen': {
        if (!win || win.isDestroyed()) return { status: 'refused', code: 'unavailable' };
        const r = await openSheet(win, { title: 'Choose the repository for this mission', properties: ['openDirectory'] });
        const pick = r.filePaths[0];
        if (r.canceled || !pick) return { status: 'cancelled' };
        let worktree: string;
        try { worktree = realpathSync.native(pick); } catch { return { status: 'refused', code: 'not-repository' }; }
        return read(port.intakeOpen({ worktree, slug: ask.slug }));
      }
      case 'intakeReview': return read(port.intakeReview(ask.intakeId));
      case 'intakeQuestions': return read(port.intakeQuestions({ intakeId: ask.intakeId, cursor: ask.cursor }));
      case 'intakeText': return read(port.intakeText({ intakeId: ask.intakeId, name: ask.name, offset: ask.offset }));
      case 'intakeAnswer': return read(port.intakeAnswer({ intakeId: ask.intakeId, questionId: ask.questionId, text: ask.text }));
      case 'intakeDefault': return read(port.intakeDefault({ intakeId: ask.intakeId, questionId: ask.questionId }));
      case 'intakeApprove': return read(port.intakeApprove(ask.intakeId));
      case 'intakeClose': return read(port.intakeClose(ask.intakeId));
      default: return { status: 'refused', code: 'invalid' };
    }
  };
  ipcMain.handle('mission', async (e, request: unknown): Promise<MissionReply> => {
    const ask = parseMissionAsk(request);
    if (!win || win.isDestroyed() || !fromOurWindow(e, win) || !ask) return { status: 'refused', code: 'invalid' };
    const read = async (p: Promise<unknown>): Promise<MissionReply> => {
      try {
        const v = await p as { ok?: unknown; code?: unknown; locks?: unknown };
        if (v && v.ok === false && v.code === 'locked' && Array.isArray(v.locks)) return { status: 'locked', locks: (v.locks as { code?: unknown; at?: unknown }[]).slice(0, CEILINGS.approvalLocks.max).map((l) => String(l?.code) + (typeof l?.at === 'string' ? ':' + l.at : '')) };
        return v && v.ok === false ? { status: 'refused', code: typeof v.code === 'string' ? v.code : 'failed' } : { status: 'ok', value: v };
      }
      catch (err) { return { status: 'refused', code: err instanceof Error && /^[a-z-]{1,32}$/.test(err.message) ? err.message : 'failed' }; }
    };
    const port = remoteMissions.port;
    let out: MissionReply;
    if (ask.op.startsWith('intake')) { // XAIBO-PROD-649 (V1M-T15d review 4, code review 4): one folder picker at a time; reads stay parallel
      if (ask.op === 'intakeOpen') {
        if (intakeBusy) return { status: 'refused', code: 'busy' };
        intakeBusy = true;
        try { out = await intakeOp(ask, read); } finally { intakeBusy = false; }
      } else out = await intakeOp(ask, read);
      if (ask.op !== 'intakeReview' && ask.op !== 'intakeQuestions' && ask.op !== 'intakeText') log.log(`mission_${ask.op}_${out.status === 'refused' ? out.code : out.status}`);
      return out;
    }
    switch (ask.op) {
      case 'list': return read(port.missionList({ cursor: ask.cursor, limit: ask.limit }));
      case 'view': return read(port.missionView(ask.runId));
      case 'tasks': return read(port.missionTasks({ runId: ask.runId, cursor: ask.cursor, limit: ask.limit }));
      case 'audit': return read(port.missionAudit({ runId: ask.runId, after: ask.after, limit: ask.limit }));
      case 'artifact': return read(port.missionArtifact({ runId: ask.runId, name: ask.name, offset: ask.offset }));
      case 'autonomy': return read(port.autonomy());
      // XAIBO-PROD-658 (V1M-T16c): the setup page also shows whether the containment record matches this Mac (names and a time only)
      case 'missionSetup': return { status: 'ok', value: { ...await provision.status(), ...containmentSummary(readContainment(dataDir!), await containmentNow()) } };
      case 'missionSetupRecheck': containmentCache = null; await provision.recheck(); return { // T16c re-review: Recheck reads the installed files fresh
        status: 'ok', value: { ...await provision.status(), ...containmentSummary(readContainment(dataDir!), await containmentNow()) } };
      case 'missionContainment': { // XAIBO-PROD-654 (V1M-T15i): the owner-started evidence run; one at a time; names and booleans only
        if (evidenceBusy) { out = { status: 'refused', code: 'busy' }; break; }
        if (process.platform === 'linux') { out = { status: 'refused', code: 'unavailable' }; break; } // XAIBO-PROD-796 review 2: no check containment on Linux
        evidenceBusy = true;
        try {
          // T15i security review M1: the run removes any old record first, so only a native owner confirmation starts it
          const yes = win && !win.isDestroyed() ? (await box(win, { type: 'question', buttons: ['Cancel', 'Run check'], defaultId: 0, cancelId: 0,
            message: 'Run the mission containment check?', detail: 'Xaibo runs each sandbox control on this Mac and records the result. Mission checks stay off until it passes.' })).response === 1 : false;
          if (!yes) { out = { status: 'cancelled' }; break; }
          const r = await runEvidence({ dataDir: dataDir!, profilePath: CHECK_PROFILE, sandboxExec: SANDBOX_EXEC, probe: path.join(process.resourcesPath, 'bin', 'mission-probe'),
            read: (p) => { try { return readFileSync(p); } catch { return null; } }, run: systemDeps().run, current: currentContainment, now: Date.now });
          log.log('mission_containment_' + (r.ok ? 'ok' : r.code ?? 'failed')); // code review N8: an enum, never paths
          out = { status: 'ok', value: r };
        } finally { evidenceBusy = false; }
        break;
      }
      case 'missionSetupBaseline': out = await provision.baseline(); break;
      case 'missionChecks': { // XAIBO-PROD-651 (V1M-T15f): the service names the run's checks; main computes the lines and the install command
        const r = await port.missionChecks(ask.runId).catch(() => null) as { ok?: unknown; checks?: unknown; code?: unknown } | null;
        const isCheck = (k: unknown) => { const c = k as Check; return !!c && typeof c === 'object' && typeof c.executable === 'string' && typeof c.cwd === 'string' && Array.isArray(c.args) && c.args.every((a) => typeof a === 'string') && Number.isSafeInteger(c.timeoutSec); };
        out = r?.ok === true && Array.isArray(r.checks) && r.checks.length <= 256 && r.checks.every(isCheck) ? { status: 'ok', value: provision.checkDraft(r.checks as Check[]) }
          : { status: 'refused', code: typeof r?.code === 'string' && /^[a-z-]{1,32}$/.test(r.code) ? r.code : 'unavailable' };
        break;
      }
      case 'setAutonomy': { // code review 4: the rejected fields reach Settings (codes and field names only, capped)
        const r = await port.setAutonomy(ask.policy).catch(() => null) as { ok?: unknown; problems?: unknown } | null;
        const problems = Array.isArray(r?.problems) ? (r.problems as { code?: unknown; at?: unknown }[]).slice(0, 32)
          .filter((x) => typeof x?.code === 'string' && /^[a-z-]{1,40}$/.test(x.code)).map((x) => ({ code: x.code as string, ...(typeof x.at === 'string' && /^[\w.[\]-]{1,80}$/.test(x.at) ? { at: x.at } : {}) })) : null;
        out = r?.ok === true ? { status: 'ok', value: null } : problems ? { status: 'invalid', problems } : { status: 'refused', code: 'unavailable' };
        break;
      }
      case 'stop': out = await read(missions.stop(ask.runId)); break;
      case 'approvalPreview': return missionApprovals.preview(ask.runId); // XAIBO-PROD-657: read only, not logged (as the other reads)
      // XAIBO-PROD-652; XAIBO-PROD-657 (design review 4): an unknown outcome may still have granted; drive refuses a draft ('not-running')
      // ponytail: a grant landing after this one check is driven at the next boot or resume; a run-state watch if that gap matters
      case 'approve': out = await missionApprovals.approve(ask.runId); if (out.status === 'approved' || out.status === 'unknown') void loop.drive(ask.runId).then((r) => log.log('mission_drive_' + r.code)); break;
      case 'resume': out = await missionApprovals.resume(ask.runId); break;
      default: return { status: 'refused', code: 'invalid' };
    }
    log.log(`mission_${ask.op}_${out.status === 'refused' ? out.code : out.status}`);
    return out;
  });
  ipcMain.on('set-agent-path', (e, agent: unknown) => {
    if (!win || e.sender !== win.webContents || typeof agent !== 'string' || !AGENT_ID.test(agent)) return;
    void openSheet(win, { title: 'Choose the agent executable', properties: ['openFile'] }).then((r) => {
      const file = r.filePaths[0];
      if (!r.canceled && file) supervisor.send({ v: IPC_VERSION, type: 'setPath', agent, path: file });
    });
  });

  // XAIBO-PROD-568 (P6-T11, SEC1; review R1-R3): Reveal override file. Our window's main frame only, no argument read; the
  // path is fixed in reveal.ts; Finder only selects. XAIBO_REVEAL_STUB=1 (E2E) records the kind only, never calls Finder.
  const revealStub = trusted.XAIBO_REVEAL_STUB === '1' ? path.join(app.getPath('logs'), 'reveal-stub.jsonl') : null;
  ipcMain.handle('reveal-price-override', (e): RevealResult => {
    if (!fromOurWindow(e, win)) return 'failed';
    const kind = revealOverride(dataDir, revealStub ? () => {} : (p) => shell.showItemInFolder(p));
    if (revealStub) appendQuiet(revealStub, `${JSON.stringify({ kind })}\n`);
    return kind;
  });

  // XAIBO-PROD-569 (P6-T10 unit 1, design §6.6 Startup): read or save Start at login for our main frame only; the request is
  // parsed in startup.ts. XAIBO_LOGIN_ITEM_STUB=1 (every E2E run) keeps it in a file, never the machine's login items.
  const loginItems: LoginItems = trusted.XAIBO_LOGIN_ITEM_STUB === '1' ? stubLoginItems(path.join(app.getPath('logs'), 'login-item-stub.json'))
    : { get: () => app.getLoginItemSettings().openAtLogin, set: (on) => app.setLoginItemSettings({ openAtLogin: on }) };
  ipcMain.handle('pty', (e, request: unknown) => (win && fromOurWindow(e, win) ? bridge.handle(request) : { ok: false, code: 'invalid' })); // XAIBO-PROD-689
  // V1C-T08c (record F r4 section 5): MCP interrupt requests from our window only; the page sends a request id, main runs the T08b flow
  ipcMain.handle('mcp-control', async (e, request: unknown) => {
    const a = win && fromOurWindow(e, win) ? parseMcpControlAsk(request) : null;
    if (!a || !mcpCtl) return { status: 'refused' };
    if (a.op === 'list') return { status: 'list', entries: mcpCtl.list() };
    if (a.op === 'dismiss') return { status: mcpCtl.dismiss(a.req) ? 'dismissed' : 'refused' };
    return { status: await mcpCtl.review(a.req) };
  });
  ipcMain.handle('owned', (e, request: unknown) => (win && fromOurWindow(e, win) ? owned.fromRenderer(e.sender.id, request) : { status: 'refused', reason: 'invalid' })); // V1A-T05: our window only; XAIBO-PROD-709 (review L5, code review L4): never 'start' from the renderer
  ipcMain.handle('acp', (e, request: unknown) => (win && fromOurWindow(e, win) ? acp.handle(request, e.sender.id) : { ok: false, code: 'invalid' })); // XAIBO-PROD-701: current window only
  ipcMain.handle('startup', (e, request: unknown): StartupReply => (fromOurWindow(e, win) ? answerStartup(request, loginItems) : { status: 'failed', code: 'invalid', enabled: null }));

  void app.whenReady().then(async () => {
    sweepLaunchScripts(dataDir!); // XAIBO-PROD-623: scripts Terminal never ran
    // XAIBO-PROD-794: no window without the WebRTC dead-end proxy in effect (fail closed)
    // a lockDown that never settles exits too (implementation review L2)
    const locked = lockDown(path.join(here, '..', '..', 'dist', 'renderer'), dev, (count) => { blocked = count; log.log('request_blocked', { count }); });
    let timer: NodeJS.Timeout | undefined;
    try { await Promise.race([locked, new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), 5_000); })]); } catch (e) {
      log.log('lockdown_failed', { error: (e as Error).message }); app.exit(1); return;
    } finally { clearTimeout(timer); }
    if (quitting || stopped) return; // a quit that arrived while lockDown waited: start nothing (implementation review L1)
    const save = () => void saveDiagnostics().catch(() => log.log('diagnostics_failed'));
    tray = createTray({ show, saveDiagnostics: save, quit: () => app.quit() });
    Menu.setApplicationMenu(Menu.buildFromTemplate([ // no View menu: no reload or devtools items
      { role: 'appMenu' },
      { label: 'File', submenu: [{ id: 'save-diagnostics', label: 'Save Diagnostics…', click: save }, { type: 'separator' }, { role: 'close' }] },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]));
    win = new BrowserWindow({ width: 960, height: 640, show: false, title: 'Xaibo', webPreferences: webPreferences(path.join(here, 'preload.cjs')) });
    win.once('ready-to-show', show);
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideWindow(win); } });
    win.webContents.on('did-start-loading', () => { pageReady = false; });
    win.webContents.on('input-event', (_e, ev) => { if (ev.type === 'mouseDown' || ev.type === 'keyDown' || ev.type === 'rawKeyDown') lastInput = Date.now(); }); // XAIBO-PROD-721
    win.webContents.on('did-finish-load', () => { pageReady = true; win?.webContents.send('health', supervisor.health); sendPort(); if (win) acp.window(win.webContents.id); }); // XAIBO-PROD-701: a page load reissues tokens
    void win.loadURL(dev ? `${dev}/` : `${APP_ORIGIN}/index.html`);
    // XAIBO-PROD-689 (E2E only; T03b review L7): the test terminal route, honoured only under the XAIBO_E2E marker with an explicit data
    // dir; /bin/sh bound to the given session row as controlled. The only place a PTY is registered controlled before T04.
    const stubRow = ptyStubRow(trusted);
    if (stubRow !== null) {
      const env = ptyEnv({ trusted, envKeys: [], profile: { default: true } });
      const r = env.ok ? ptys.start({ file: '/bin/sh', args: ['-i'], cwd: tmpdir(), env: env.env, cols: 80, rows: 24 }) : null;
      if (r?.ok) bridge.register(r.handle, { title: 'Test terminal', session: stubRow, authority: 'controlled', cols: 80, rows: 24 });
    }
    forwardPower(powerMonitor, (c) => supervisor.send(c), Date.now); // P3-T12
    supervisor.start();
    log.log('app_ready', { packaged: app.isPackaged, trayReady: tray !== null });
  });
}
