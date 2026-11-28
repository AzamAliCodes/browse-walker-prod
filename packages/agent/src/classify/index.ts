import type { FlowOutcome } from "../agent/loop.js";

export type Classification = "PASS" | "REAL_BUG" | "FLAKY" | "BLOCKED_BY_POLICY" | "AGENT_ERROR" | "KILLED";

export interface FlowResult {
  flow: string;
  classification: Classification;
  /** Why the classifier chose this, in one line. */
  reason: string;
  /** Symptom of the deciding attempt. */
  symptom: string;
  step: number;
  attempts: FlowOutcome[];
  /** FLAKY only: this flow has gone flaky this many times in the last 24 hours, including now. */
  flakyCount24h?: number;
  /** FLAKY that crossed the 3-in-24h line, so it is reported like a bug. */
  escalated: boolean;
  usd: number;
  ms: number;
}

export const FLAKY_ESCALATION = { count: 3, windowMs: 24 * 3600 * 1000 };

/** An expect failure or a give-up gets one re-run in a fresh context. Everything else is decided on the first attempt. */
export const needsRerun = (o: FlowOutcome) => o.status === "FAIL" || o.status === "GAVE_UP";

/** Symptom text with run ids, numbers and URL hosts taken out, so two runs of the same bug compare equal. */
export function normalizeSymptom(s: string): string {
  return s
    .toLowerCase()
    .replace(/r_[0-9a-f]{6}(-a\d+)?/g, "<run>")
    .replace(/https?:\/\/[^\s"',)]+/g, (u) => {
      try {
        return new URL(u).pathname;
      } catch {
        return "<url>";
      }
    })
    .replace(/\d+(\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

const pathOf = (u: string | undefined) => {
  try {
    return u ? new URL(u).pathname : "";
  } catch {
    return "";
  }
};

/**
 * "Same step with the same symptom": the failure happened on the same page (URL path at the end of the attempt)
 * with the same normalised symptom and the same end status. Step numbers are kept as evidence but not compared,
 * because a live model can take a different number of steps to reach the same broken page.
 */
export function sameFailure(a: FlowOutcome, b: FlowOutcome): boolean {
  return a.status === b.status && pathOf(a.url) === pathOf(b.url) && normalizeSymptom(a.symptom) === normalizeSymptom(b.symptom);
}

/** The classification rules, in code. flakyCountBefore is how many FLAKY results this flow already has in the last 24 hours. */
export function classify(attempts: FlowOutcome[], flakyCountBefore = 0): FlowResult {
  const [first, second] = attempts;
  if (!first) throw new Error("classify needs at least one attempt");
  const base = {
    flow: first.flow,
    attempts,
    escalated: false,
    usd: attempts.reduce((s, a) => s + a.usd, 0),
    ms: attempts.reduce((s, a) => s + a.ms, 0),
  };
  const of = (classification: Classification, o: FlowOutcome, reason: string, extra: Partial<FlowResult> = {}): FlowResult => ({
    ...base,
    classification,
    reason,
    symptom: o.symptom,
    step: o.step,
    ...extra,
  });
  const direct = (o: FlowOutcome, when: string): FlowResult | undefined => {
    if (o.status === "PASS") return of("PASS", o, `passed ${when}`);
    if (o.status === "BLOCKED") return of("BLOCKED_BY_POLICY", o, `policy stopped the flow ${when}`);
    if (o.status === "KILLED") return of("KILLED", o, `kill switch ${when}`);
    if (o.status === "AGENT_ERROR") return of("AGENT_ERROR", o, `agent error ${when} (budget, timeout or model output)`);
    return undefined;
  };

  const d1 = direct(first, "on the first attempt");
  if (d1) return d1;
  if (!second) return of("AGENT_ERROR", first, "failed but was not re-run");
  if (second.status === "PASS") {
    const count = flakyCountBefore + 1;
    const escalated = count >= FLAKY_ESCALATION.count;
    return of("FLAKY", first, `failed, then passed on the re-run${escalated ? `; flaky ${count} times in 24h, escalated` : ""}`, {
      flakyCount24h: count,
      escalated,
    });
  }
  const d2 = direct(second, "on the re-run");
  if (d2) return d2;
  if (sameFailure(first, second)) return of("REAL_BUG", second, "failed twice on the same page with the same symptom");
  return of("AGENT_ERROR", second, `failed twice with different symptoms ("${first.symptom}" then "${second.symptom}"); needs a human look`);
}

/**
 * Exit codes: 0 clean (PASS or unescalated FLAKY), 1 findings (REAL_BUG, escalated FLAKY, BLOCKED_BY_POLICY),
 * 3 agent errors and nothing worse, 130 killed. Config and startup errors are 2 (see runCommand).
 */
export function exitCodeFor(results: FlowResult[], killed: boolean): number {
  if (killed || results.some((r) => r.classification === "KILLED")) return 130;
  if (!results.length) return 1;
  const finding = (r: FlowResult) =>
    r.classification === "REAL_BUG" || r.classification === "BLOCKED_BY_POLICY" || (r.classification === "FLAKY" && r.escalated);
  if (results.some(finding)) return 1;
  if (results.some((r) => r.classification === "AGENT_ERROR")) return 3;
  return 0;
}
