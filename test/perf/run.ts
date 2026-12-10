// `npm run perf` (P1-T14): perf cases against the unpacked packaged app on seeded synthetic corpora (generate them with
// scripts/gen-perf-corpus.ts first). Prints aggregates as JSON, keeps a copy under .cache/perf/, exits 1 on a miss or a
// missing mark (Q19: the owner decides any miss).
//   npm run perf -- --tier T1 --metric m3-first-list --runs 20 [--seed 1] [--no-import]
//   npm run perf -- --tier T1 --metric m3-full --runs 5 [--seed 1]   (P2-T14; mixed corpus from --case t1mix)
//   npm run perf -- --case ec15 [--seed 1]
//   npm run perf -- --tier T0 --only notify   (P3-T11; no corpus)
//   npm run perf -- --tier T0 --only live     (P3-T16a: M1, M11, M2 per path and missed-watch recovery; no corpus)
//   npm run perf -- --tier T0 --only tee --runs 200 [--packaged]   (P3-T14 dev / P3-T16b packaged tee added wait; no app, no corpus)
//   npm run perf -- --tier T1 --with-live-probes [--seed 1]   (P3-T16d: M1 and M2 per path while the t1mix corpus imports)
//   npm run perf -- --tier T0 --only m11-launch [--runs 20]   (XAIBO-PROD-624: Launch in terminal → provisional row painted, stub spawner)
//   npm run perf -- --tier T0 --only owned [--runs 20]   (V1A-T08: M11 launch → Owned controls painted, M1 request → card painted; Codex app-server and agy ACP fakes)
//   npm run perf -- --tier T0 --only wt-copy   (V1A-T10, App. E #29: worktree add and ignored-file copy/clone/link cost on synthetic trees
//     up to the 2 GiB / 50,000-entry cap; no app, temp dir only)
//   npm run perf -- --tier T0 --only import-hold   (XAIBO-PROD-321 M1: one 6 MiB record holds the event loop < 400 ms; no app, no corpus)
//   npm run perf -- --tier T0 --only m16 --runs 200   (P3-T16b: shim added wait and forwarder own time per fault mode)
//   npm run perf -- --tier T0 --only m4 [--seconds 300] [--seed 1]   (P3-T16b: idle footprint, window closed, on the T1 corpus)
//   npm run perf -- --tier T0 --only cold --runs 20 [--seed 1]   (P4-T13: M12 cold start, tray -> painted, M13 200 MB session; ec15 corpus)
//   npm run perf -- --tier TP [--seconds 600] [--seed 1]   (P4-T11: live load at the personal profile, t1mix backfill, service kill)
//   npm run perf -- --tier T2 [--seconds 600] [--seed 1]   (P4-T11 at plan scale: deferred scale-up stage only, D-P0-26/36)
//   npm run perf -- --tier M5 [--seconds 300] [--seed 1]   (P4-T17: M5 window open, 50 idle live sessions, Dashboard then workspace; M4 window closed)
//   npm run perf -- --tier M5 --pty [--seconds 300] [--seed 1]   (V1A-T08: the same with one live embedded PTY; its subtree reported apart, outside M4/M5)
//   npm run perf -- --tier TP --usage [--no-disk-full] [--seconds 600] [--seed 1]   (P4-T12b, EC-100: statusLine tee, Codex token_count, live
//     cost, disk-full fault, M4/M5/M7/M16 figures; mounts a disk image: run outside the command sandbox)
//   npm run perf -- --tier TP --otlp [--seconds 600] [--seed 1]   (V1B-T11: the live load with a generic OTLP producer and category jobs)
//   npm run perf -- --tier TP --retention [--seconds 600] [--seed 1]   (G5g-1: live load while the app's first retention run purges the
//     t1mix sessions, retention at its 45-day default, no kill; M1/M2 of events emitted during the run)
//   npm run perf -- --tier TP --only quota [--seed 1]   (P5-T11, EC-99: quota-history paging, row counts and bytes, quota expiry; tp corpus)
//   npm run perf -- --tier TP --only m13 [--runs 20] [--seed 1]   (P5-T20: M13 selection, rare and common search, cold and warm, UI path,
//     then during the app's first retention run: ~11 min more; tp corpus)
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { REPO } from './app.ts';
import { ec15Huge } from './ec15-huge.ts';
import { m3FirstList } from './m3-first-list.ts';
import { m3Full } from './m3-full.ts';
import { m16Probe, m4Probe } from './m16.ts';
import { m4m5Probe } from './m4-m5.ts';
import { coldStartProbe, importProbe, liveProbe, notifyProbe } from './t0.ts';
import { liveLoad } from './t2.ts';
import { quotaProbe } from './quota.ts';
import { m13Probe } from './m13.ts';
import { teeWait } from './tee-wait.ts';
import { m11Launch } from './m11-launch.ts';
import { ownedProbe } from './owned.ts';
import { worktreeCopy } from './worktree-copy.ts';
import { importHold } from './import-hold.ts';

const { values } = parseArgs({ allowNegative: true, options: {
  tier: { type: 'string', default: 'T1' }, metric: { type: 'string' }, only: { type: 'string' }, case: { type: 'string' }, runs: { type: 'string', default: '20' }, seed: { type: 'string', default: '1' },
  import: { type: 'boolean', default: true }, // --no-import skips the full-import timing run
  packaged: { type: 'boolean', default: false }, seconds: { type: 'string' }, 'with-live-probes': { type: 'boolean', default: false },
  usage: { type: 'boolean', default: false }, 'disk-full': { type: 'boolean', default: true }, retention: { type: 'boolean', default: false },
  otlp: { type: 'boolean', default: false }, // V1B-T11: --tier TP --otlp: OTLP ingestion and category jobs during the live load // --no-disk-full: usage without the volume
  // D-P5-20 control (Codex plan): the data dir on the disk image, but the image is never filled
  'image-only': { type: 'boolean', default: false },
  missions: { type: 'boolean', default: false }, // XAIBO-PROD-669 (V1M-T17c1): seed the declared mission load before launch (live, cold, m16 up)
  pty: { type: 'boolean', default: false }, // V1A-T08: --tier M5 with one live embedded PTY
} });
const corpusRoot = path.join(REPO, '.cache', 'perf-corpus');
const corpus = (name: string) => {
  const dir = path.join(corpusRoot, `${name}-${values.seed}`);
  if (!existsSync(path.join(dir, 'summary.json'))) throw new Error(`corpus ${name}-${values.seed} missing: node scripts/gen-perf-corpus.ts --seed ${values.seed}${name === 't1' ? '' : ` --case ${name}`}`);
  return dir;
};

let result: { pass: boolean } & Record<string, unknown>;
if (values.case === 'ec15') result = await ec15Huge(corpus('ec15'));
else if (values.tier === 'T1' && values.metric === 'm3-first-list') result = { tier: 'T1', seed: Number(values.seed), ...await m3FirstList(corpus('t1'), Number(values.runs), values.import) };
else if (values.tier === 'T1' && values['with-live-probes']) result = { tier: 'T1', seed: Number(values.seed), ...await importProbe(corpus('t1mix')) };
else if (values.tier === 'T1' && values.metric === 'm3-full') result = { tier: 'T1', seed: Number(values.seed), ...await m3Full(corpus('t1mix'), Number(values.runs)) };
else if (values.tier === 'T0' && values.only === 'notify') result = { tier: 'T0', ...await notifyProbe() };
else if (values.tier === 'T0' && values.only === 'live') result = { tier: 'T0', ...await liveProbe({ missions: values.missions }) };
else if (values.tier === 'T0' && values.only === 'tee') result = { tier: 'T0', ...await teeWait(Number(values.runs), values.packaged) };
else if (values.tier === 'T0' && values.only === 'm11-launch') result = { tier: 'T0', ...await m11Launch(Number(values.runs)) }; // XAIBO-PROD-624
else if (values.tier === 'T0' && values.only === 'owned') result = { tier: 'T0', ...await ownedProbe(Number(values.runs)) }; // V1A-T08
else if (values.tier === 'T0' && values.only === 'wt-copy') result = { tier: 'T0', ...await worktreeCopy() }; // V1A-T10, App. E #29
else if (values.tier === 'T0' && values.only === 'import-hold') result = { tier: 'T0', ...await importHold() }; // XAIBO-PROD-321 M1, out of the unit suite 2026-12-08
else if (values.tier === 'T0' && values.only === 'm16') result = { tier: 'T0', ...await m16Probe(Number(values.runs), { missions: values.missions }) };
else if (values.tier === 'T0' && values.only === 'cold') result = { seed: Number(values.seed), ...await coldStartProbe(corpus('ec15'), Number(values.runs), { missions: values.missions }) };
else if (values.tier === 'T0' && values.only === 'm4') result = { tier: 'T0', seed: Number(values.seed), ...await m4Probe(corpus('t1'), Number(values.seconds ?? '300')) };
else if (values.tier === 'M5') result = { tier: 'M5', seed: Number(values.seed), ...await m4m5Probe(corpus('t1mix'), Number(values.seconds ?? '300'), values.pty) };
else if (values.tier === 'TP' && values.only === 'quota') result = { seed: Number(values.seed), ...await quotaProbe(corpus('tp')) };
else if (values.tier === 'TP' && values.only === 'm13') result = { seed: Number(values.seed), ...await m13Probe(corpus('tp'), Number(values.runs)) };
else if (values.tier === 'TP' || values.tier === 'T2') result = await liveLoad(values.tier, corpus('t1mix'), Number(values.seed), values.seconds ? Number(values.seconds) : undefined, values.usage, values['disk-full'], values.retention, values['image-only'], values.otlp);
else throw new Error('usage: --tier T1 --metric m3-first-list|m3-full [--runs n] | --tier T0 --only notify|live|tee|m11-launch|owned|wt-copy|import-hold|m16|m4|cold [--runs n] | --tier TP --only quota|m13 [--runs n] | --tier TP|T2 [--usage | --retention] [--seconds n] | --tier M5 [--pty] [--seconds n] | --case ec15');

const out = path.join(REPO, '.cache', 'perf');
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, `${values.case ?? values.metric ?? values.only ?? (values['with-live-probes'] ? 'live-import' : values.usage ? 'live-usage' : values.retention ? 'live-retention' : values.otlp ? 'live-otlp' : 'run')}-${values.seed}-${Date.now()}.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.pass ? 0 : 1;
