import { describe, expect, it } from "vitest";
import type { FlowOutcome, FlowStatus } from "../src/agent/loop.js";
import { classify, exitCodeFor, needsRerun, normalizeSymptom, sameFailure } from "../src/classify/index.js";
import { Store } from "../src/store/index.js";

const out = (status: FlowStatus, symptom = "x", url = "http://shop.local:4001/search", step = 3): FlowOutcome => ({
  flow: "f", attempt: 1, status, step, symptom, usd: 0.01, tokens: { in: 1, out: 1 }, ms: 1000, trail: [], expects: [], blockedRequests: [], url,
});

describe("classifier", () => {
  it("re-runs only expect failures and give-ups", () => {
    expect(needsRerun(out("FAIL"))).toBe(true);
    expect(needsRerun(out("GAVE_UP"))).toBe(true);
    for (const s of ["PASS", "BLOCKED", "AGENT_ERROR", "KILLED"] as FlowStatus[]) expect(needsRerun(out(s))).toBe(false);
  });
  it("PASS on the first attempt is PASS", () => expect(classify([out("PASS")]).classification).toBe("PASS"));
  it("fail then pass is FLAKY, not escalated below 3 in 24h", () => {
    const r = classify([out("GAVE_UP", "mail did not arrive"), out("PASS")], 1);
    expect(r).toMatchObject({ classification: "FLAKY", flakyCount24h: 2, escalated: false, symptom: "mail did not arrive" });
    expect(r.usd).toBeCloseTo(0.02);
  });
  it("the third FLAKY in 24h escalates", () => {
    expect(classify([out("FAIL"), out("PASS")], 2)).toMatchObject({ classification: "FLAKY", flakyCount24h: 3, escalated: true });
  });
  it("same page and same symptom twice is REAL_BUG", () => {
    expect(classify([out("GAVE_UP", "Search returned no results"), out("GAVE_UP", "Search returned no results", undefined, 4)]).classification).toBe("REAL_BUG");
  });
  it("two different failures are AGENT_ERROR, not a false REAL_BUG", () => {
    const r = classify([out("GAVE_UP", "Search returned no results"), out("GAVE_UP", "Unexpected page", "http://shop.local:4001/cart")]);
    expect(r.classification).toBe("AGENT_ERROR");
    expect(r.reason).toMatch(/different symptoms/);
    expect(classify([out("FAIL", "a"), out("GAVE_UP", "a")]).classification).toBe("AGENT_ERROR");
  });
  it("a policy stop is BLOCKED_BY_POLICY on either attempt", () => {
    expect(classify([out("BLOCKED")]).classification).toBe("BLOCKED_BY_POLICY");
    expect(classify([out("FAIL"), out("BLOCKED")]).classification).toBe("BLOCKED_BY_POLICY");
  });
  it("budget or model errors are AGENT_ERROR; kill is KILLED", () => {
    expect(classify([out("AGENT_ERROR", "budget: step budget of 25 reached")]).classification).toBe("AGENT_ERROR");
    expect(classify([out("FAIL"), out("AGENT_ERROR")]).classification).toBe("AGENT_ERROR");
    expect(classify([out("FAIL"), out("KILLED")]).classification).toBe("KILLED");
  });
  it("normalises run ids, numbers and URL hosts out of symptoms", () => {
    expect(normalizeSymptom("text \"walker+r_1a2b3c-a2@mail.local\" not visible after 12.5s at http://localhost:4401/account?x=1"))
      .toBe(normalizeSymptom("text \"walker+r_ffffff@mail.local\" not visible after 30s at http://shop.local:4001/account?x=2"));
    expect(sameFailure(out("FAIL", "a", "http://localhost:4401/cart"), out("FAIL", "a", "http://shop.local:4001/cart"))).toBe(true);
    expect(sameFailure(out("FAIL", "a", "http://shop.local:4001/cart"), out("FAIL", "a", "http://shop.local:4001/"))).toBe(false);
  });
});

describe("exit codes", () => {
  const r = (classification: string, escalated = false) => ({ ...classify([out("PASS")]), classification, escalated }) as ReturnType<typeof classify>;
  it("0 for PASS and unescalated FLAKY", () => expect(exitCodeFor([r("PASS"), r("FLAKY")], false)).toBe(0));
  it("1 for REAL_BUG, BLOCKED_BY_POLICY or escalated FLAKY", () => {
    expect(exitCodeFor([r("PASS"), r("REAL_BUG")], false)).toBe(1);
    expect(exitCodeFor([r("BLOCKED_BY_POLICY")], false)).toBe(1);
    expect(exitCodeFor([r("FLAKY", true)], false)).toBe(1);
  });
  it("3 when the worst is an agent error, 130 when killed", () => {
    expect(exitCodeFor([r("PASS"), r("AGENT_ERROR")], false)).toBe(3);
    expect(exitCodeFor([r("REAL_BUG")], true)).toBe(130);
  });
});

describe("store", () => {
  it("counts FLAKY results per flow inside the 24h window only", () => {
    const s = new Store(":memory:");
    const day = 24 * 3600 * 1000;
    const now = 10 * day;
    s.startRun("r_a", "mock", now - 2 * day);
    const flaky = { ...classify([out("FAIL"), out("PASS")]), flow: "signup-verify" };
    s.recordFlow("r_a", flaky, now - 2 * day); // too old
    s.recordFlow("r_b", flaky, now - day + 1000);
    s.recordFlow("r_c", flaky, now - 1000);
    s.recordFlow("r_c", { ...flaky, flow: "other" }, now - 1000);
    s.recordFlow("r_c", { ...flaky, classification: "REAL_BUG" }, now - 1000);
    expect(s.flakyCount("signup-verify", now)).toBe(2);
    // The next flaky result here is the third in 24h and escalates.
    expect(classify([out("FAIL"), out("PASS")], s.flakyCount("signup-verify", now)).escalated).toBe(true);
    s.endRun("r_a", 0.05, false, now);
    expect(s.runs()[0]).toMatchObject({ id: "r_a", usd: 0.05, killed: 0 });
    s.close();
  });
});
