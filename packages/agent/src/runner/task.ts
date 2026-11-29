import fs from "node:fs";
import path from "node:path";
import { assertSchema } from "../agent/data.js";
import { Vault } from "../agent/vault.js";
import { BrowserSession } from "../browser/session.js";
import { ConfigError, loadConfig, type Config, type FlowSpec } from "../config.js";
import { createPlanner } from "../model/index.js";
import { ConsoleSink, MultiSink, RedactingSink } from "../trace/console.js";
import { defaultTracesDir, JsonlSink, runDir } from "../trace/jsonl.js";
import { Redactor } from "../trace/redact.js";
import { KillSwitch } from "./kill.js";
import { defaultKillFile, readKill } from "./killfile.js";
import { newRunId, runAttempt } from "./run.js";

export interface TaskOptions {
  goal: string;
  config: string;
  /** Sites from the config the task may use. The first one is where it starts. */
  sites: string[];
  /** key=value pairs the model can fill by reference ({{test.key}}). The model sees key names, never values. */
  inputs?: string[];
  /** key=ENV_NAME pairs: values read from the environment and treated as secrets. */
  secretInputs?: string[];
  /** Let the agent type text it chose into ordinary fields (never password, payment or token fields). */
  freeText?: boolean;
  /** Path to a JSON Schema the returned data must satisfy. */
  schema?: string;
  headed?: boolean;
  record?: boolean;
  /** Print only the result JSON on stdout (progress still goes to stderr). */
  json?: boolean;
}

export interface TaskResult {
  run: string;
  status: "PASS" | "FAIL" | "GAVE_UP" | "BLOCKED" | "AGENT_ERROR" | "KILLED";
  summary: string;
  data?: Record<string, unknown>;
  steps: number;
  usd: number;
  ms: number;
}

const KEY = /^[a-z_]+$/;

/** Adds the task's inputs to the config's test data. Keys are the {{test.key}} names the model will see. */
export function applyInputs(config: Config, inputs: string[] = [], secretInputs: string[] = [], env: NodeJS.ProcessEnv = process.env): Config {
  const testData: Config["test_data"] = { ...config.test_data };
  const split = (pair: string, flag: string) => {
    const i = pair.indexOf("=");
    const key = i < 0 ? "" : pair.slice(0, i).trim();
    if (!KEY.test(key)) throw new ConfigError(`${flag} "${pair.split("=")[0]}": the key must be lowercase letters and underscores, as in ${flag} city=Paris`);
    return [key, pair.slice(i + 1)] as const;
  };
  for (const pair of inputs) {
    const [key, value] = split(pair, "--input");
    testData[key] = { value, secret: false };
  }
  for (const pair of secretInputs) {
    const [key, name] = split(pair, "--secret-input");
    if (!env[name]) throw new ConfigError(`--secret-input ${key}=${name}: the environment variable ${name} is not set`);
    testData[key] = { env: name, secret: true };
  }
  return { ...config, test_data: testData };
}

/** Restricts the allowlist to the sites the task names, so a task can never use more than it was given. */
export function taskSites(config: Config, names: string[]): Config["sites"] {
  if (!names.length) throw new ConfigError("a task needs at least one --site, for example --site shop");
  const known = config.sites.map((s) => s.name);
  const unknown = names.filter((n) => !known.includes(n));
  if (unknown.length) throw new ConfigError(`unknown site(s): ${unknown.join(", ")}. The config allows: ${known.join(", ")}`);
  return names.map((n) => config.sites.find((s) => s.name === n)!);
}

export const exitCodeForTask = (s: TaskResult["status"]) => (s === "PASS" ? 0 : s === "AGENT_ERROR" ? 3 : s === "KILLED" ? 130 : 1);

/** `browsewalker task "<goal>"`: runs the agent loop on a free-form goal and returns what it found. */
export async function runTask(o: TaskOptions, log: (s: string) => void = console.log): Promise<{ code: number; result?: TaskResult }> {
  let kill: KillSwitch | undefined;
  try {
    const loaded = loadConfig(o.config);
    const killFile = defaultKillFile();
    if (readKill(killFile)) {
      console.error(`Kill switch is engaged (${killFile}). Run \`browsewalker kill --reset\` to clear it.`);
      return { code: 130 };
    }
    const sites = taskSites(loaded, o.sites);
    const config: Config = applyInputs({ ...loaded, sites }, o.inputs, o.secretInputs);
    const schema = o.schema ? assertSchema(JSON.parse(fs.readFileSync(o.schema, "utf8"))) : undefined;
    const flow: FlowSpec = { id: "task", goal: o.goal, start: sites[0]!.name, allow_irreversible: [], expect: [] };
    const planner = createPlanner({ record: o.record });
    const runId = newRunId();
    const tracesDir = defaultTracesDir();
    const redactor = new Redactor(new Vault(config.test_data, runId, process.env).secrets());
    const events = new MultiSink([new RedactingSink(new ConsoleSink(), redactor), new JsonlSink(tracesDir, runId, redactor)]);
    kill = new KillSwitch(events).watchFile(killFile).watchSignals();
    events.emit({ type: "run_start", flows: ["task"], provider: planner.name, budgets: config.budgets, trigger: "task" });

    const session = await BrowserSession.launch(sites, { headless: !o.headed });
    let outcome;
    try {
      outcome = await runAttempt(session, { config: { ...config, flows: [flow] }, planner, events, env: process.env, runId, tracesDir, redactor, signal: kill.signal, dataSchema: schema, freeText: o.freeText }, flow, 1);
    } finally {
      await session.close().catch(() => undefined);
    }
    const result = redactor.redactValue<TaskResult>({
      run: runId,
      status: outcome.status,
      summary: outcome.summary ?? outcome.symptom,
      ...(outcome.data ? { data: outcome.data } : {}),
      steps: outcome.step,
      usd: outcome.usd,
      ms: outcome.ms,
    });
    events.emit({ type: "run_end", ms: outcome.ms, usd: outcome.usd, killed: kill.killed, results: [{ flow: "task", result: result.status }] });
    fs.mkdirSync(runDir(tracesDir, runId), { recursive: true });
    fs.writeFileSync(path.join(runDir(tracesDir, runId), "result.json"), JSON.stringify(result, null, 2) + "\n");
    log(o.json ? JSON.stringify(result, null, 2) : [`Task ${result.status}: ${result.summary}`, ...(result.data ? [JSON.stringify(result.data, null, 2)] : []), `(${result.steps} steps, $${result.usd.toFixed(4)}, trace: browsewalker replay ${runId})`].join("\n"));
    return { code: exitCodeForTask(result.status), result };
  } catch (e) {
    console.error(e instanceof ConfigError ? e.message : `browsewalker task failed: ${(e as Error).message}`);
    return { code: 2 };
  } finally {
    kill?.dispose();
  }
}
