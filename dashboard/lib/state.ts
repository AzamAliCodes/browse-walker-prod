/** Live view of one run, rebuilt from trace events. Pure, so the browser and the tests share it. */

export interface TraceLine {
  ts: string;
  run: string;
  type: string;
  flow?: string;
  step?: number;
  attempt?: number;
  tool?: string;
  args?: Record<string, unknown>;
  target?: string;
  reason?: string;
  policy?: "allow" | "deny";
  rule?: string;
  result?: string;
  verify?: string;
  ms?: number;
  usd?: number;
  screenshot?: string;
  [k: string]: unknown;
}

export interface Budgets {
  steps_per_flow: number;
  seconds_per_flow: number;
  usd_per_flow: number;
  usd_per_run: number;
}

export interface CallRow {
  flow: string;
  attempt: number;
  step: number;
  tool: string;
  args: string;
  target?: string;
  policy: "allow" | "deny";
  rule?: string;
  result: string;
  verify?: string;
  reason?: string;
}

export interface LiveState {
  runId?: string;
  provider?: string;
  startedAt?: string;
  flows: string[];
  budgets?: Budgets;
  flow?: string;
  attempt: number;
  step: number;
  flowStartedAt?: string;
  reason?: string;
  screenshot?: string;
  usd: number;
  flowUsd: number;
  calls: CallRow[];
  results: Record<string, string>;
  findings: string[];
  killed: boolean;
  killReason?: string;
  ended: boolean;
  endedAt?: string;
}

export const emptyState = (): LiveState => ({
  flows: [],
  attempt: 1,
  step: 0,
  usd: 0,
  flowUsd: 0,
  calls: [],
  results: {},
  findings: [],
  killed: false,
  ended: false,
});

const MAX_CALLS = 60;
const argText = (a?: Record<string, unknown>) =>
  a ? Object.entries(a).map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ") : "";

export function reduce(s: LiveState, e: TraceLine): LiveState {
  const push = (row: CallRow) => ({ ...s, calls: [row, ...s.calls].slice(0, MAX_CALLS) });
  switch (e.type) {
    case "run_start":
      return {
        ...emptyState(),
        runId: e.run,
        provider: String(e.provider ?? ""),
        startedAt: e.ts,
        flows: (e.flows as string[] | undefined) ?? [],
        budgets: e.budgets as Budgets | undefined,
      };
    case "flow_start":
      return { ...s, runId: s.runId ?? e.run, flow: e.flow, attempt: e.attempt ?? 1, step: 0, flowUsd: 0, flowStartedAt: e.ts, reason: undefined };
    case "plan":
      return { ...s, step: e.step ?? s.step, reason: e.reason, usd: s.usd + (e.usd ?? 0), flowUsd: s.flowUsd + (e.usd ?? 0) };
    case "policy":
      if (e.finding) s = { ...s, findings: [`${e.flow}: ${String(e.finding)}`, ...s.findings].slice(0, 20) };
      if (e.policy !== "deny") return s;
      return push({
        flow: e.flow ?? "", attempt: e.attempt ?? 1, step: e.step ?? 0, tool: e.tool ?? (e.rule === "network_guard" ? "request" : ""),
        args: argText(e.args), target: e.target, policy: "deny", rule: e.rule, result: "denied", reason: e.reason,
      });
    case "tool_call":
      return {
        ...push({
          flow: e.flow ?? "", attempt: e.attempt ?? 1, step: e.step ?? 0, tool: e.tool ?? "", args: argText(e.args), target: e.target,
          policy: e.policy ?? "allow", rule: e.rule, result: e.result ?? "", verify: e.verify, reason: e.reason,
        }),
        screenshot: e.screenshot ? `${e.run}/${e.screenshot}` : s.screenshot,
      };
    case "classify":
      if (e.result === "rerun") return s;
      return { ...s, results: { ...s.results, [e.flow ?? "?"]: `${e.result}${e.escalated ? " (escalated)" : ""}` } };
    case "kill":
      return { ...s, killed: true, killReason: String(e.reason ?? "kill switch") };
    case "run_end":
      return { ...s, ended: true, endedAt: e.ts, killed: s.killed || !!e.killed, flow: undefined };
    default:
      return s;
  }
}

/** Budget left for the current flow and run. Seconds use the given clock so the view can tick. */
export function budgetLeft(s: LiveState, now = Date.now()) {
  if (!s.budgets) return undefined;
  const elapsed = s.flowStartedAt ? (now - Date.parse(s.flowStartedAt)) / 1000 : 0;
  return {
    steps: Math.max(0, s.budgets.steps_per_flow - s.step),
    seconds: Math.max(0, Math.round(s.budgets.seconds_per_flow - (s.ended ? 0 : elapsed))),
    flowUsd: Math.max(0, s.budgets.usd_per_flow - s.flowUsd),
    runUsd: Math.max(0, s.budgets.usd_per_run - s.usd),
  };
}
