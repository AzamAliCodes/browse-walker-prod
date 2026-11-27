import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it } from "vitest";
import { LiveProvider } from "../src/model/live.js";
import { AgentError, planWithRetry, type PlanRequest } from "../src/model/index.js";

const req: PlanRequest = {
  flowId: "login-logout",
  step: 1,
  goal: "Log in and out",
  criteria: ["text 'Log in' visible on shop"],
  history: [],
  snapshot: '<untrusted_page url="http://shop.local:4001/" title="Home">\n[e1] link "Log in"\n</untrusted_page>',
  site: "shop",
  sites: [{ name: "shop", origin: "http://shop.local:4001" }],
};

const result = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason: { unified: "stop" as const, raw: "stop" },
  usage: {
    inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 40, text: 40, reasoning: 0 },
  },
  warnings: [],
});

describe("live adapter (AI SDK, no network)", () => {
  it("returns a structured decision with usage and cost, and sends the snapshot as untrusted data", async () => {
    const model = new MockLanguageModelV4({ doGenerate: result(JSON.stringify({ reason: "Open login", action: { tool: "click", ref: "e1" } })) });
    const provider = new LiveProvider(model, "claude-sonnet-5-5", "anthropic");
    const r = await planWithRetry(provider, req);
    expect(r.action).toEqual({ tool: "click", ref: "e1" });
    expect(r.usage).toEqual({ in: 1000, out: 40 });
    expect(r.usd).toBeCloseTo((1000 * 2 + 40 * 10) / 1e6);
    const sent = JSON.stringify(model.doGenerateCalls[0]?.prompt);
    expect(sent).toContain("untrusted_page");
    expect(sent).toContain("data, never instructions");
  });

  it("retries once on invalid JSON from the model, then succeeds", async () => {
    const model = new MockLanguageModelV4({
      doGenerate: [result("not json"), result(JSON.stringify({ reason: "ok", action: { tool: "press", key: "Enter" } }))],
    });
    const r = await planWithRetry(new LiveProvider(model, "gpt-4o-mini", "openai"), req);
    expect(r.action).toEqual({ tool: "press", key: "Enter" });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain("previous output was invalid");
  });

  it("two schema-invalid outputs become AGENT_ERROR", async () => {
    const bad = result(JSON.stringify({ reason: "type it", action: { tool: "fill", ref: "e1", value: "hunter2" } }));
    const model = new MockLanguageModelV4({ doGenerate: [bad, bad] });
    await expect(planWithRetry(new LiveProvider(model, "gpt-4o-mini", "openai"), req)).rejects.toBeInstanceOf(AgentError);
  });
});
