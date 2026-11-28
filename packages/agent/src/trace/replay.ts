import type { TraceEvent } from "./events.js";

const short = (v: unknown, n = 100) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n - 3) + "..." : s;
};

const argText = (args: unknown) => {
  if (!args || typeof args !== "object") return "";
  return Object.entries(args as Record<string, unknown>)
    .map(([k, v]) => `${k}=${short(v, 60)}`)
    .join(" ");
};

/** Turns a run.jsonl event list into a readable step-by-step account of what the agent decided and why. */
export function formatReplay(events: TraceEvent[]): string {
  const out: string[] = [];
  const pad = (step: unknown) => `  s${String(step ?? "?").padStart(2, "0")}`;
  for (const e of events) {
    switch (e.type) {
      case "run_start":
        out.push(`Run ${e.run} started ${e.ts} (${String(e.provider ?? "?")}), flows: ${(e.flows as string[] | undefined)?.join(", ") ?? "?"}`);
        break;
      case "flow_start":
        out.push("", `== ${e.flow}${e.attempt && e.attempt > 1 ? ` (re-run #${e.attempt})` : ""}: ${String(e.goal ?? "")}`);
        break;
      case "plan":
        out.push(`${pad(e.step)} plan    ${e.tool} ${argText(e.args)}`, `        why     ${short(e.reason, 200)}`);
        break;
      case "policy":
        if (e.rule === "network_guard") out.push(`        GUARD   aborted request to ${e.target}`);
        else if (e.policy === "deny") out.push(`        POLICY  DENY ${e.rule}: ${short(e.reason, 200)}`);
        else out.push(`        policy  allow (${e.rule})`);
        if (e.finding) out.push(`        FINDING ${short(e.finding, 200)}`);
        break;
      case "tool_call": {
        const bits = [e.target ? `on ${e.target}` : "", `result ${e.result}`, e.verify ? `verify: ${e.verify}` : "", e.ms !== undefined ? `${e.ms}ms` : "", e.usd ? `$${e.usd.toFixed(4)}` : "", e.screenshot ? `[${e.screenshot}]` : ""];
        out.push(`        did     ${bits.filter(Boolean).join(", ")}`);
        break;
      }
      case "expect":
        out.push(`        expect  ${e.ok ? "ok" : "FAILED"}: ${String(e.detail)}`);
        break;
      case "classify":
        if (e.result === "rerun") out.push(`  -> re-running once in a fresh context (${short(e.reason, 160)})`);
        else out.push(`  => ${e.result}${e.escalated ? " (escalated)" : ""}: ${String(e.reason)}${e.result !== "PASS" ? ` | ${short(e.symptom, 160)}` : ""}`);
        break;
      case "report":
        out.push(`  report ${String(e.result ?? "")} ${String(e.link ?? e.target ?? "")}`);
        break;
      case "kill":
        out.push(`KILL ${String(e.reason ?? "kill switch triggered")}`);
        break;
      case "run_end": {
        const results = (e.results as { flow: string; result: string }[] | undefined) ?? [];
        out.push("", `Run ended after ${((e.ms ?? 0) / 1000).toFixed(1)}s, $${(e.usd ?? 0).toFixed(4)}${e.killed ? ", KILLED" : ""}`);
        for (const r of results) out.push(`  ${r.flow.padEnd(16)} ${r.result}`);
        break;
      }
      default:
        break;
    }
  }
  return out.join("\n");
}
