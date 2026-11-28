import fs from "node:fs";
import path from "node:path";
import type { FlowOutcome } from "../agent/loop.js";
import type { FlowResult } from "../classify/index.js";
import type { FlowSpec } from "../config.js";
import type { TrailEntry } from "../model/types.js";
import { suggestCause } from "./cause.js";

export interface ReportContext {
  runId: string;
  provider: string;
  flow: FlowSpec;
  result: FlowResult;
  /** Folder that holds traces/<run-id>/. */
  tracesDir: string;
  /** Folder the report file is written in, used to make relative links. Omit for absolute-URL bodies. */
  reportDir?: string;
  /** Public base URL for the traces folder (for GitHub issues), e.g. https://github.com/you/repo/blob/main/traces */
  traceBaseUrl?: string;
  /** Lines added by the caller, e.g. security findings text. */
  extra?: string[];
}

export const reportKind = (r: FlowResult) =>
  r.classification === "BLOCKED_BY_POLICY" ? "Security finding" : r.classification === "FLAKY" ? "Escalated flaky flow" : "Real bug";

export const issueTitle = (c: ReportContext) => `[BrowseWalker] ${c.result.classification} in ${c.flow.id}: ${c.result.symptom.slice(0, 90)}`;

const stepLine = (t: TrailEntry) => {
  const args = Object.entries(t.args)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" ");
  // fill values are vault references like {{test.email}}, never the secret itself, so they are safe to show.
  const extra = t.tool === "fill" ? ` with \`${String(t.args.value)}\`` : t.tool === "select" ? ` option "${String(t.args.option)}"` : "";
  const what = t.target ? `${t.tool} ${t.target}${extra}` : `${t.tool} ${args}`;
  return `${what}${t.ok ? "" : ` (failed: ${t.error ?? "error"})`}`;
};

/**
 * Link to a file under traces/<run-id>/: under the public base URL, or relative to the report file on disk.
 * With neither (a GitHub issue body without trace_base_url) there is nothing that would resolve, so it returns
 * undefined and the caller names the file instead. An absolute path is never produced: it would be dead on
 * GitHub and would expose the operator's folder layout.
 */
function linker(c: ReportContext): (rel: string) => string | undefined {
  return (rel: string) => {
    if (c.traceBaseUrl) return `${c.traceBaseUrl.replace(/\/$/, "")}/${c.runId}/${rel}`;
    if (!c.reportDir) return undefined;
    const abs = path.join(c.tracesDir, c.runId, rel);
    return path.relative(c.reportDir, abs).split(path.sep).join("/");
  };
}

/** A markdown link when the target resolves, else the file named relative to the traces folder. */
const evidence = (text: string, url: string | undefined, rel: string, runId: string) =>
  url ? `[${text}](${url})` : `\`traces/${runId}/${rel}\` (stored with the agent)`;

function attemptSection(o: FlowOutcome, link: (rel: string) => string | undefined, label: string, runId: string): string[] {
  const out = [`### ${label}`, "", `- Ended ${o.status} at step ${o.step} on \`${o.url || "(no page)"}\``, `- Symptom: ${o.symptom}`, `- Time ${(o.ms / 1000).toFixed(1)}s, cost $${o.usd.toFixed(4)}`];
  if (o.blockedRequests.length) out.push(`- Network guard blocked: ${o.blockedRequests.map((u) => `\`${u}\``).join(", ")}`);
  if (o.traceZip) out.push(`- Playwright trace: ${evidence(o.traceZip, link(o.traceZip), o.traceZip, runId)} (open with \`npx playwright show-trace\`)`);
  if (o.finalScreenshot) {
    const shot = link(o.finalScreenshot);
    out.push("", shot ? `![Final screen of ${label.toLowerCase()}](${shot})` : `- Final screenshot: ${evidence("", undefined, o.finalScreenshot, runId)}`);
  }
  return out;
}

/** The report body. The same Markdown is written to disk and used as the GitHub issue body. */
export function renderReport(c: ReportContext): string {
  const r = c.result;
  const first = r.attempts[0]!;
  const link = linker(c);
  const lines = [
    `# ${reportKind(r)}: ${c.flow.id}`,
    "",
    `**${r.classification}${r.escalated ? " (escalated)" : ""}**: ${r.reason}.`,
    "",
    `Run \`${c.runId}\` with the \`${c.provider}\` planner. ${r.attempts.length} attempt(s), $${r.usd.toFixed(4)} total.`,
    "",
    "## Flow",
    "",
    `> ${c.flow.goal}`,
    "",
    "Expected:",
    ...c.flow.expect.map((e) => `- ${"text_visible" in e ? `text "${e.text_visible}" visible on ${e.site}` : `${e.site} URL matches \`${e.url_matches}\``}`),
    "",
    "## Symptom",
    "",
    r.symptom,
    "",
    "## Suggested cause",
    "",
    `${suggestCause(r)} _(Rule-based suggestion from the symptom and final page; confirm against the traces.)_`,
    "",
    "## Steps to reproduce",
    "",
    `Recorded from attempt 1, starting on ${c.flow.start}:`,
    "",
    ...(first.trail.length ? first.trail.map((t, i) => `${i + 1}. ${stepLine(t)}`) : ["1. (no steps were taken)"]),
    "",
    "## Evidence",
    "",
    ...r.attempts.flatMap((o, i) => [...attemptSection(o, link, i === 0 ? "Attempt 1" : `Attempt ${i + 1} (re-run in a fresh browser context)`, c.runId), ""]),
    "## Trace",
    "",
    `- Audit trail: ${evidence("run.jsonl", link("run.jsonl"), "run.jsonl", c.runId)}`,
    `- Step by step: \`browsewalker replay ${c.runId}\``,
    ...(c.extra?.length ? ["", ...c.extra] : []),
    "",
  ];
  return lines.join("\n");
}

export const reportFile = (reportsDir: string, runId: string, flow: string) => path.join(reportsDir, runId, `${flow}.md`);

export function writeMarkdownReport(reportsDir: string, c: Omit<ReportContext, "reportDir">): string {
  const file = reportFile(reportsDir, c.runId, c.flow.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, renderReport({ ...c, reportDir: path.dirname(file) }));
  return file;
}
