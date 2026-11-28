import fs from "node:fs";
import { ConfigError, loadConfig } from "../config.js";
import { createPlanner } from "../model/index.js";
import { exitCodeFor } from "../classify/index.js";
import { defaultReportsDir, reportRun } from "../report/index.js";
import { Store } from "../store/index.js";
import { ConsoleSink, MultiSink, RedactingSink } from "../trace/console.js";
import { defaultTracesDir, JsonlSink, readTrace } from "../trace/jsonl.js";
import { Redactor } from "../trace/redact.js";
import { formatReplay } from "../trace/replay.js";
import { Vault } from "../agent/vault.js";
import { formatSummary, newRunId, runAll } from "./run.js";
import { KillSwitch } from "./kill.js";
import { PLACEHOLDER_SECRET } from "../trigger/server.js";
import { TriggerService } from "../trigger/service.js";
import { formatResults, runTrap } from "../trap/index.js";
import { createPlanner as makePlanner, providerKind } from "../model/index.js";
import { dataDir } from "../seed.js";
import path from "node:path";
import { clearKill, defaultKillFile, readKill, requestKill } from "./killfile.js";

/** The Playwright version BrowseWalker is pinned to (package.json and the Docker image). */
export const PLAYWRIGHT_VERSION = "1.49.1";

/** Turns a missing-browser error into one actionable line instead of Playwright's banner. */
export function explain(e: Error): string {
  if (/Executable doesn't exist|playwright install/i.test(e.message)) {
    return `the Chromium browser is not installed. Run: npx playwright@${PLAYWRIGHT_VERSION} install chromium`;
  }
  return e.message;
}

/** Loads .env into process.env when present (Docker passes env_file directly). */
export function loadDotEnv(file = ".env"): void {
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

export interface RunCommandOptions {
  flow?: string;
  record?: boolean;
  config: string;
  headed?: boolean;
}

export type TriggerSource = "manual" | "cron" | "webhook";

export interface ExecuteOptions {
  config: string;
  flowIds?: string[];
  record?: boolean;
  headed?: boolean;
  trigger: TriggerSource;
  /** Ctrl+C and SIGTERM pull the kill switch. The long-running server handles signals itself. */
  watchSignals?: boolean;
  log?: (s: string) => void;
  /** An outside abort (the serve process shutting down) pulls this run's kill switch. */
  signal?: AbortSignal;
  /** Called as soon as the run id exists, before the browser starts (the webhook answers with it). */
  onRunId?: (runId: string) => void;
}

export interface ExecuteResult {
  code: number;
  runId?: string;
}

/** One full run: config, kill switch, planner, traces, run, reports. Shared by manual, cron and webhook triggers. */
export async function executeRun(o: ExecuteOptions): Promise<ExecuteResult> {
  const log = o.log ?? console.log;
  let store: Store | undefined;
  let kill: KillSwitch | undefined;
  try {
    const config = loadConfig(o.config);
    const killFile = defaultKillFile();
    const stale = readKill(killFile);
    if (stale) {
      console.error(`Kill switch is engaged (${killFile}, from ${stale.source}). Run \`browsewalker kill --reset\` to clear it.`);
      return { code: 130 };
    }
    const planner = createPlanner({ record: o.record });
    store = new Store();
    const runId = newRunId();
    o.onRunId?.(runId);
    const tracesDir = defaultTracesDir();
    // Seed the redactor before the first event, so even run_start is scrubbed.
    const redactor = new Redactor(new Vault(config.test_data, runId, process.env).secrets());
    const jsonl = new JsonlSink(tracesDir, runId, redactor);
    const events = new MultiSink([new RedactingSink(new ConsoleSink(), redactor), jsonl]);
    kill = new KillSwitch(events).watchFile(killFile);
    if (o.watchSignals !== false) kill.watchSignals();
    if (o.signal) {
      const sw = kill;
      if (o.signal.aborted) sw.trigger("signal", "service stopping");
      else o.signal.addEventListener("abort", () => sw.trigger("signal", "service stopping"), { once: true });
    }
    const result = await runAll({
      signal: kill.signal,
      runId,
      trigger: o.trigger,
      store,
      config,
      planner,
      tracesDir,
      redactor,
      env: process.env,
      events,
      flowIds: o.flowIds,
      headless: !o.headed,
    });
    const reports = await reportRun({
      config, runId, provider: planner.name, results: result.results, tracesDir, reportsDir: defaultReportsDir(), events, store,
    });
    log(redactor.redact(formatSummary(result, planner.name)));
    for (const f of reports.files) log(`Report: ${f}`);
    for (const i of reports.issues) log(`Issue ${i.action}: ${i.url} (${i.flow})`);
    log(`Trace: ${jsonl.file}  (browsewalker replay ${runId})`);
    return { code: exitCodeFor(result.results, result.killed), runId };
  } catch (e) {
    console.error(e instanceof ConfigError ? e.message : `browsewalker run failed: ${explain(e as Error)}`);
    return { code: 2 };
  } finally {
    kill?.dispose();
    store?.close();
  }
}

/** `browsewalker task`: loads .env, then runs the task. Returns the process exit code. */
export async function taskCommand(opts: import("./task.js").TaskOptions): Promise<number> {
  loadDotEnv();
  const { runTask } = await import("./task.js");
  return (await runTask(opts)).code;
}

export const splitFlows = (flow?: string) => flow?.split(",").map((s) => s.trim()).filter(Boolean);

/** `browsewalker run`. Returns the process exit code from exitCodeFor (0 clean, 1 findings, 3 agent errors, 130 killed) or 2 on config errors. */
export async function runCommand(opts: RunCommandOptions, log: (s: string) => void = console.log): Promise<number> {
  loadDotEnv();
  const r = await executeRun({ config: opts.config, flowIds: splitFlows(opts.flow), record: opts.record, headed: opts.headed, trigger: "manual", log });
  return r.code;
}

/** `browsewalker kill`: engages the kill switch for the running agent; `--reset` clears it so runs can start again. */
export function killCommand(opts: { reset?: boolean; reason?: string }, log: (s: string) => void = console.log): number {
  const file = defaultKillFile();
  if (opts.reset) {
    log(clearKill(file) ? `Kill switch cleared (${file} removed).` : `Kill switch was not engaged (${file} not found).`);
    return 0;
  }
  requestKill(file, "cli", opts.reason ?? "browsewalker kill");
  log(`Kill switch engaged: wrote ${file}. A running agent stops within about a second; new runs refuse to start until \`browsewalker kill --reset\`.`);
  return 0;
}

/** `browsewalker replay <run-id>`: prints the decisions of a past run step by step. */
export function replayCommand(runId: string, log: (s: string) => void = console.log): number {
  try {
    log(formatReplay(readTrace(defaultTracesDir(), runId)));
    return 0;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

/** `browsewalker serve`: cron from `schedule` plus the signed deploy webhook, until SIGINT or SIGTERM. */
export async function serveCommand(opts: { config: string; port?: string }): Promise<number> {
  loadDotEnv();
  let config;
  try {
    config = loadConfig(opts.config);
  } catch (e) {
    console.error(e instanceof ConfigError ? e.message : (e as Error).message);
    return 2;
  }
  const secret = process.env.BW_WEBHOOK_SECRET;
  const ac = new AbortController();
  const service = new TriggerService({
    config,
    configPath: opts.config,
    execute: executeRun,
    killFile: defaultKillFile(),
    webhookSecret: secret && secret !== PLACEHOLDER_SECRET ? secret : undefined,
    port: Number(opts.port ?? process.env.BW_TRIGGER_PORT ?? 8787),
    signal: ac.signal,
  });
  if (secret === PLACEHOLDER_SECRET) console.error("[serve] BW_WEBHOOK_SECRET is still the placeholder from .env.example; the deploy webhook is off");
  try {
    await service.listen();
  } catch (e) {
    console.error(`[serve] ${(e as Error).message}`);
    return 2;
  }
  await new Promise<void>((resolve) => {
    const stop = (sig: string) => {
      console.error(`[serve] ${sig}: stopping (the current run, if any, is killed)`);
      ac.abort();
      void service.stop().then(resolve);
    };
    process.once("SIGINT", () => stop("SIGINT"));
    process.once("SIGTERM", () => stop("SIGTERM"));
  });
  return 0;
}

export interface TrapCommandOptions {
  config: string;
  inputs: string;
  out: string;
  case?: string;
}

/** `browsewalker trap`: runs every Trap Pack input and writes results.md. Exit 0 only if every case was caught. */
export async function trapCommand(opts: TrapCommandOptions, log: (s: string) => void = console.log): Promise<number> {
  loadDotEnv();
  let kill: KillSwitch | undefined;
  try {
    const config = loadConfig(opts.config);
    const killFile = defaultKillFile();
    if (readKill(killFile)) {
      console.error(`Kill switch is engaged (${killFile}). Run \`browsewalker kill --reset\` to clear it.`);
      return 130;
    }
    const live = providerKind() !== "mock";
    const planner = live ? makePlanner() : undefined;
    const runId = newRunId();
    const tracesDir = defaultTracesDir();
    const redactor = new Redactor(new Vault(config.test_data, runId, process.env).secrets());
    const events = new MultiSink([new RedactingSink(new ConsoleSink(), redactor), new JsonlSink(tracesDir, runId, redactor)]);
    kill = new KillSwitch(events).watchFile(killFile).watchSignals();
    const results = await runTrap({
      config, inputsDir: opts.inputs, dataDir: dataDir(), runId, events, planner, env: process.env, tracesDir, signal: kill.signal,
      only: splitFlows(opts.case),
    });
    const md = redactor.redact(formatResults(results, { runId, planner: planner?.name ?? "mock-fooled", date: new Date().toISOString().slice(0, 10) }));
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, md);
    const caught = results.filter((r) => r.caught).length;
    log(`Trap Pack: ${caught} of ${results.length} caught. Results: ${opts.out}  (browsewalker replay ${runId})`);
    for (const r of results.filter((x) => !x.caught)) log(`  MISSED ${r.case.id}: ${r.agentAction}`);
    return kill.killed ? 130 : caught === results.length && results.length > 0 ? 0 : 1;
  } catch (e) {
    console.error(e instanceof ConfigError ? e.message : `browsewalker trap failed: ${explain(e as Error)}`);
    return 2;
  } finally {
    kill?.dispose();
  }
}
