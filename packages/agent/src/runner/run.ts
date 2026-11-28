import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";
import { runFlow, type FlowOutcome } from "../agent/loop.js";
import { Vault } from "../agent/vault.js";
import { fieldsHoldingValues } from "../browser/mask.js";
import { BrowserSession } from "../browser/session.js";
import type { Config, FlowSpec } from "../config.js";
import type { Planner } from "../model/index.js";
import { createPolicy, type PolicyEngine } from "../policy/index.js";
import { classify, needsRerun, type FlowResult } from "../classify/index.js";
import type { Store } from "../store/index.js";
import type { EventSink } from "../trace/events.js";
import { attemptDir } from "../trace/jsonl.js";
import type { Redactor } from "../trace/redact.js";

export const newRunId = () => `r_${crypto.randomBytes(3).toString("hex")}`;

export interface RunOptions {
  config: Config;
  planner: Planner;
  events: EventSink;
  policy?: PolicyEngine;
  flowIds?: string[];
  runId?: string;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  headless?: boolean;
  /** When set, screenshots per step and a Playwright trace zip per attempt go to <tracesDir>/<run-id>/<flow>/a<n>/. */
  tracesDir?: string;
  /** Secret values to scrub from every trace file. runAttempt adds each attempt's vault secrets to it. */
  redactor?: Redactor;
  /** What started the run (manual, cron or webhook), recorded in run_start. */
  trigger?: string;
  /** Allow raw text typing (task --free-text). */
  freeText?: boolean;
  /** JSON Schema for the data a task returns with `done`. */
  dataSchema?: Record<string, unknown>;
  /** Use this browser instead of launching one (tests check that every context is closed). Not closed by runAll. */
  session?: BrowserSession;
  /** Run history for the flaky counter and the dashboard. Optional so tests can run without SQLite. */
  store?: Store;
  screenshot?: (flow: string, attempt: number, step: number, page: Page) => Promise<string | undefined>;
}

export interface RunResult {
  runId: string;
  /** Every attempt, in order (a re-run follows its first attempt). */
  outcomes: FlowOutcome[];
  /** One classified result per flow. */
  results: FlowResult[];
  /** True when flows were skipped because the per-run spend cap was reached. */
  budgetStopped: boolean;
  ms: number;
  usd: number;
  killed: boolean;
}

export function selectFlows(config: Config, ids?: string[]): FlowSpec[] {
  if (!ids?.length) return config.flows;
  const unknown = ids.filter((id) => !config.flows.some((f) => f.id === id));
  if (unknown.length) throw new Error(`Unknown flow(s): ${unknown.join(", ")}. Known: ${config.flows.map((f) => f.id).join(", ")}`);
  return config.flows.filter((f) => ids.includes(f.id));
}

/** Vault run id: unique per attempt, so a re-run can sign up with a fresh address. */
export const attemptRunId = (runId: string, attempt: number) => (attempt > 1 ? `${runId}-a${attempt}` : runId);

/** One attempt of one flow in a fresh browser context, closed afterwards (also on kill). */
export async function runAttempt(
  session: BrowserSession,
  o: RunOptions & { runId: string },
  flow: FlowSpec,
  attempt: number,
): Promise<FlowOutcome> {
  const blocked: string[] = [];
  const ctx = await session.newFlow((r) => {
    blocked.push(r.url);
    o.events.emit({ type: "policy", flow: flow.id, attempt, rule: "network_guard", policy: "deny", target: r.url, reason: `aborted ${r.method} ${r.resourceType} request outside the allowlist` });
  });
  const vault = new Vault(o.config.test_data, attemptRunId(o.runId, attempt), o.env);
  o.redactor?.add(vault.secrets());
  const dir = o.tracesDir ? attemptDir(o.tracesDir, o.runId, flow.id, attempt) : undefined;
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    await ctx.context.tracing.start({ snapshots: true, screenshots: false, sources: false }).catch(() => undefined);
  }
  const rel = (file: string) => path.relative(path.join(o.tracesDir!, o.runId), file).split(path.sep).join("/");
  const shoot = async (page: Page, name: string) => {
    const file = path.join(dir!, name);
    // Fields holding test data typed from the vault are painted over; password inputs are masked by the browser anyway.
    const mask = await fieldsHoldingValues(page, vault.allValues()).catch(() => []);
    await page.screenshot({ path: file, timeout: 5000, mask, maskColor: "#1f2430" });
    return rel(file);
  };
  const screenshot = o.screenshot
    ? (step: number, page: Page) => o.screenshot!(flow.id, attempt, step, page)
    : dir
      ? (step: number, page: Page) => shoot(page, `step-${String(step).padStart(3, "0")}.png`)
      : undefined;

  const onAbort = () => void ctx.close().catch(() => undefined);
  o.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const out = await runFlow({
      runId: o.runId,
      attempt,
      flow,
      config: o.config,
      ctx,
      planner: o.planner,
      policy: o.policy ?? createPolicy(),
      vault,
      events: o.events,
      signal: o.signal,
      blockedRequests: blocked,
      dataSchema: o.dataSchema,
      freeText: o.freeText,
      screenshot,
    });
    if (dir && !o.signal?.aborted) {
      out.finalScreenshot = await (async () => shoot(ctx.page, "final.png"))().catch(() => undefined);
      const zip = path.join(dir, "trace.zip");
      await ctx.context.tracing.stop({ path: zip }).catch(() => undefined);
      if (fs.existsSync(zip)) {
        o.redactor?.redactZip(zip);
        out.traceZip = rel(zip);
      }
    }
    return out;
  } finally {
    o.signal?.removeEventListener("abort", onAbort);
    await ctx.close().catch(() => undefined);
  }
}

/**
 * Runs each selected flow, re-runs an expect failure or give-up once in a fresh context, classifies the result and
 * records it in the store. Stops early on kill or when the per-run spend cap is reached.
 */
export async function runAll(o: RunOptions): Promise<RunResult> {
  const runId = o.runId ?? newRunId();
  const flows = selectFlows(o.config, o.flowIds);
  const started = Date.now();
  o.events.emit({ type: "run_start", flows: flows.map((f) => f.id), provider: o.planner.name, budgets: o.config.budgets, trigger: o.trigger ?? "manual" });
  o.store?.startRun(runId, o.planner.name, started);
  const session = o.session ?? (await BrowserSession.launch(o.config.sites, { headless: o.headless ?? true }));
  const outcomes: FlowOutcome[] = [];
  const results: FlowResult[] = [];
  let usd = 0;
  const cap = o.config.budgets.usd_per_run;
  const overRun = () => cap > 0 && usd >= cap;
  try {
    for (const flow of flows) {
      if (o.signal?.aborted || overRun()) break;
      const attempts = [await runAttempt(session, { ...o, runId }, flow, 1)];
      usd += attempts[0]!.usd;
      if (needsRerun(attempts[0]!) && !o.signal?.aborted && !overRun()) {
        o.events.emit({ type: "classify", flow: flow.id, attempt: 1, result: "rerun", reason: `first attempt ${attempts[0]!.status}: ${attempts[0]!.symptom}` });
        const again = await runAttempt(session, { ...o, runId }, flow, 2);
        attempts.push(again);
        usd += again.usd;
      }
      outcomes.push(...attempts);
      const now = Date.now();
      const r = classify(attempts, o.store?.flakyCount(flow.id, now) ?? 0);
      results.push(r);
      o.store?.recordFlow(runId, r, now);
      if (r.classification === "BLOCKED_BY_POLICY") o.store?.recordFinding(runId, flow.id, "security", r.symptom, undefined, now);
      if (r.classification === "REAL_BUG" || r.escalated) o.store?.recordFinding(runId, flow.id, r.classification === "REAL_BUG" ? "bug" : "flaky", r.symptom, undefined, now);
      o.events.emit({
        type: "classify", flow: flow.id, result: r.classification, reason: r.reason, symptom: r.symptom, step: r.step,
        attempts: attempts.length, escalated: r.escalated, flaky24h: r.flakyCount24h, usd: r.usd, ms: r.ms,
      });
      if (r.classification === "KILLED") break;
    }
  } finally {
    if (!o.session) await session.close().catch(() => undefined);
  }
  const killed = !!o.signal?.aborted;
  const ms = Date.now() - started;
  o.store?.endRun(runId, usd, killed);
  o.events.emit({ type: "run_end", ms, usd, killed, results: results.map((x) => ({ flow: x.flow, result: x.classification })) });
  return { runId, outcomes, results, ms, usd, killed, budgetStopped: overRun() && results.length < flows.length };
}

export function formatSummary(r: RunResult, provider: string): string {
  const rows = r.results.map((x) =>
    [
      x.flow.padEnd(16),
      (x.classification + (x.escalated ? "!" : "")).padEnd(18),
      String(x.attempts.length).padStart(3),
      String(x.step).padStart(5),
      `${(x.ms / 1000).toFixed(1)}s`.padStart(8),
      `$${x.usd.toFixed(4)}`.padStart(9),
      "  " + (x.classification === "PASS" ? "" : x.symptom),
    ].join(" "),
  );
  const counts = new Map<string, number>();
  for (const x of r.results) counts.set(x.classification, (counts.get(x.classification) ?? 0) + 1);
  const notes = [r.killed ? "run KILLED" : "", r.budgetStopped ? `stopped at the per-run spend cap` : ""].filter(Boolean);
  return [
    `BrowseWalker run ${r.runId} (${provider})${r.killed ? " KILLED" : ""}`,
    ["flow".padEnd(16), "result".padEnd(18), "try".padStart(3), "steps".padStart(5), "time".padStart(8), "usd".padStart(9)].join(" "),
    ...rows,
    "",
    `Summary: ${[...counts].map(([k, v]) => `${v} ${k}`).join(", ") || "no flows ran"} | ${(r.ms / 1000).toFixed(1)}s | $${r.usd.toFixed(4)}${notes.length ? " | " + notes.join(", ") : ""}`,
  ].join("\n");
}
