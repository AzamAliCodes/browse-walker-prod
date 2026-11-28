import fs from "node:fs";
import path from "node:path";
import type { FlowResult } from "../classify/index.js";
import type { Config } from "../config.js";
import type { Store } from "../store/index.js";
import type { EventSink } from "../trace/events.js";
import { GitHubReporter, type IssueClient } from "./github.js";
import { issueTitle, renderReport, reportKind, writeMarkdownReport } from "./markdown.js";

export { suggestCause } from "./cause.js";
export { GitHubReporter, type IssueClient } from "./github.js";
export { issueTitle, renderReport, reportFile, writeMarkdownReport } from "./markdown.js";

export const defaultReportsDir = (env: NodeJS.ProcessEnv = process.env) => env.BW_REPORTS_DIR ?? "reports";

/** What gets reported. PASS, unescalated FLAKY, AGENT_ERROR and KILLED file nothing. */
export const isBug = (r: FlowResult) => r.classification === "REAL_BUG" || (r.classification === "FLAKY" && r.escalated);
export const isSecurity = (r: FlowResult) => r.classification === "BLOCKED_BY_POLICY";

export interface ReportOptions {
  config: Config;
  runId: string;
  provider: string;
  results: FlowResult[];
  tracesDir: string;
  reportsDir: string;
  events: EventSink;
  store?: Store;
  env?: NodeJS.ProcessEnv;
  /** Injected in tests; otherwise built from config.report and GITHUB_TOKEN. */
  github?: IssueClient;
  log?: (line: string) => void;
}

export interface ReportSummary {
  files: string[];
  issues: { flow: string; url: string; action: string }[];
  skipped: string[];
}

/**
 * Writes a Markdown report for every REAL_BUG, escalated FLAKY and security finding, and when the config says
 * `kind: github`, opens one GitHub issue per bug (security findings stay local). Never throws: a reporting
 * failure is logged and the run result stands.
 */
export async function reportRun(o: ReportOptions): Promise<ReportSummary> {
  const log = o.log ?? ((l: string) => process.stderr.write(l + "\n"));
  const env = o.env ?? process.env;
  const out: ReportSummary = { files: [], issues: [], skipped: [] };
  const reportable = o.results.filter((r) => isBug(r) || isSecurity(r));

  let github = o.github;
  if (!github && o.config.report.kind === "github") {
    if (env.GITHUB_TOKEN) github = new GitHubReporter(o.config.report.repo, env.GITHUB_TOKEN, env.GITHUB_API_URL);
    else if (reportable.some(isBug)) log("report: GITHUB_TOKEN is not set, skipping GitHub issues (Markdown reports are still written)");
  }
  const baseUrl = o.config.report.kind === "github" ? o.config.report.trace_base_url : undefined;

  for (const r of reportable) {
    const flow = o.config.flows.find((f) => f.id === r.flow);
    if (!flow) continue;
    const ctx = { runId: o.runId, provider: o.provider, flow, result: r, tracesDir: o.tracesDir };
    const file = writeMarkdownReport(o.reportsDir, ctx);
    out.files.push(file);
    o.events.emit({ type: "report", flow: r.flow, result: "markdown", target: file, kind: reportKind(r) });
    o.store?.recordFinding(o.runId, r.flow, `${isSecurity(r) ? "security" : "bug"}-report`, r.symptom, file);

    if (!isBug(r) || !github) continue;
    try {
      const body = renderReport({ ...ctx, traceBaseUrl: baseUrl, extra: baseUrl ? [] : ["_Screenshots and traces are stored with the agent that ran this. Set `report.trace_base_url` to link them here._"] });
      const issue = await github.fileIssue(issueTitle(ctx), body, [r.classification === "REAL_BUG" ? "bug" : "flaky"]);
      out.issues.push({ flow: r.flow, ...issue });
      o.events.emit({ type: "report", flow: r.flow, result: `github ${issue.action}`, link: issue.url });
      o.store?.recordFinding(o.runId, r.flow, "github-issue", r.symptom, issue.url);
    } catch (e) {
      log(`report: GitHub issue for ${r.flow} failed: ${(e as Error).message}`);
      out.skipped.push(r.flow);
      o.events.emit({ type: "report", flow: r.flow, result: "github failed", reason: (e as Error).message });
    }
  }
  if (out.files.length) {
    const index = path.join(o.reportsDir, o.runId, "README.md");
    const rows = o.results.map((r) => `| ${r.flow} | ${r.classification}${r.escalated ? " (escalated)" : ""} | ${isBug(r) || isSecurity(r) ? `[report](${r.flow}.md)` : ""} | ${r.classification === "PASS" ? "" : r.symptom.replace(/\|/g, "\\|")} |`);
    fs.writeFileSync(index, [`# BrowseWalker run ${o.runId}`, "", "| flow | result | report | symptom |", "| --- | --- | --- | --- |", ...rows, ""].join("\n"));
    out.files.push(index);
  }
  return out;
}
