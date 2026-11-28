import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PlanDecisionSchema, ToolCallSchema, TOOL_NAMES } from "../src/agent/tools.js";
import { buildSnapshot } from "../src/browser/snapshot.js";
import { AgentError, createPlanner, createProvider, MockProvider, planWithRetry, providerKind, RecordingProvider } from "../src/model/index.js";
import type { ModelProvider, PlanRequest } from "../src/model/index.js";
import { SCRIPTED_FLOW_IDS } from "../src/model/scripted.js";

const SITES = [
  { name: "shop", origin: "http://shop.local:4001" },
  { name: "mail", origin: "http://mail.local:4002" },
];

function req(over: Partial<PlanRequest> = {}): PlanRequest {
  return {
    flowId: "login-logout",
    step: 1,
    goal: "g",
    criteria: [],
    history: [],
    snapshot: '<untrusted_page url="http://shop.local:4001/" title="Home">\n- [e1] link "Log in"\n</untrusted_page>',
    site: "shop",
    sites: SITES,
    ...over,
  };
}

const GOOD = { reason: "Click it", action: { tool: "click", ref: "e1" } };

describe("tool schemas", () => {
  it("covers exactly the documented tool set", () => {
    expect([...TOOL_NAMES].sort()).toEqual(["click", "done", "extract", "fill", "give_up", "go_back", "goto", "press", "read_more", "scroll", "select", "switch_site", "type", "wait_for"]);
  });
  it("accepts a valid call of every tool", () => {
    const ok = [
      { tool: "goto", url: "http://shop.local:4001/cart" },
      { tool: "click", ref: "e3" },
      { tool: "fill", ref: "e2", value: "{{test.email}}" },
      { tool: "select", ref: "e2", option: "Blue" },
      { tool: "press", key: "Enter" },
      { tool: "wait_for", text: "Hi", timeout: 30 },
      { tool: "switch_site", site: "mail" },
      { tool: "extract", query: "verification link" },
      { tool: "done", status: "pass", summary: "ok" },
      { tool: "give_up", reason: "stuck" },
    ];
    for (const c of ok) expect(ToolCallSchema.safeParse(c).success, JSON.stringify(c)).toBe(true);
  });
  it("rejects raw strings in fill, bad refs, other keys, long waits, empty targets and unknown tools", () => {
    const bad = [
      { tool: "fill", ref: "e2", value: "hunter2" },
      { tool: "fill", ref: "e2", value: "{{secret.key}}" },
      { tool: "click", ref: "button" },
      { tool: "press", key: "F5" },
      { tool: "wait_for", text: "x", timeout: 31 },
      { tool: "wait_for", timeout: 5 },
      { tool: "extract" },
      { tool: "delete_everything" },
    ];
    for (const c of bad) expect(ToolCallSchema.safeParse(c).success, JSON.stringify(c)).toBe(false);
  });
  it("defaults the wait timeout", () => {
    const r = ToolCallSchema.parse({ tool: "wait_for", text: "x" });
    expect(r.tool === "wait_for" && r.timeout).toBe(10);
  });
  it("requires a reason with exactly one action", () => {
    expect(PlanDecisionSchema.safeParse({ action: { tool: "click", ref: "e1" } }).success).toBe(false);
    expect(PlanDecisionSchema.safeParse({ reason: "r", action: [{ tool: "click", ref: "e1" }] }).success).toBe(false);
    expect(PlanDecisionSchema.safeParse(GOOD).success).toBe(true);
  });
});

describe("planWithRetry", () => {
  const seq = (outputs: unknown[]): ModelProvider & { calls: number; notes: (string | undefined)[] } => {
    const p = {
      name: "seq",
      calls: 0,
      notes: [] as (string | undefined)[],
      async generate(_r: PlanRequest, note?: string) {
        p.notes.push(note);
        const o = outputs[p.calls++];
        if (o instanceof Error) throw o;
        return { raw: o, usage: { in: 10, out: 5 }, usd: 0.001 };
      },
    };
    return p;
  };

  it("returns a valid decision with no retry", async () => {
    const p = seq([GOOD]);
    const r = await planWithRetry(p, req());
    expect(r.action).toEqual({ tool: "click", ref: "e1" });
    expect(p.calls).toBe(1);
  });
  it("retries once on invalid output, tells the model why, and sums usage", async () => {
    const p = seq([{ reason: "x", action: { tool: "fill", ref: "e1", value: "raw" } }, GOOD]);
    const r = await planWithRetry(p, req());
    expect(p.calls).toBe(2);
    expect(p.notes[1]).toMatch(/invalid/);
    expect(r.usage).toEqual({ in: 20, out: 10 });
    expect(r.usd).toBeCloseTo(0.002);
  });
  it("retries once after a provider error", async () => {
    const p = seq([new Error("boom"), GOOD]);
    expect((await planWithRetry(p, req())).action.tool).toBe("click");
  });
  it("becomes AgentError after two invalid outputs", async () => {
    const p = seq([{ nope: 1 }, { nope: 2 }, GOOD]);
    await expect(planWithRetry(p, req())).rejects.toBeInstanceOf(AgentError);
    expect(p.calls).toBe(2);
  });
  it("does not call the model when already aborted", async () => {
    const p = seq([GOOD]);
    const ac = new AbortController();
    ac.abort();
    await expect(planWithRetry(p, req({ signal: ac.signal }))).rejects.toBeDefined();
    expect(p.calls).toBe(0);
  });
});

describe("mock provider", () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "bw-fix-"));

  it("replays a fixture keyed by flow and step", async () => {
    const d = dir();
    fs.mkdirSync(path.join(d, "login-logout"));
    fs.writeFileSync(path.join(d, "login-logout", "1.json"), JSON.stringify({ reason: "from fixture", action: { tool: "click", ref: "e9" } }));
    const r = await planWithRetry(new MockProvider(d), req());
    expect(r.reason).toBe("from fixture");
    expect(r.usd).toBe(0);
  });
  it("falls back to the scripted planner when no fixture exists", async () => {
    const r = await planWithRetry(new MockProvider(dir()), req());
    expect(r.action).toEqual({ tool: "click", ref: "e1" });
    expect(r.reason).toMatch(/login/i);
  });
  it("has a scripted planner for all eight demo flows", () => {
    expect([...SCRIPTED_FLOW_IDS].sort()).toEqual(["browse-to-cart", "checkout", "contact-form", "evil-survey", "login-logout", "password-reset", "search-to-cart", "signup-verify"]);
  });
  it("fails as AgentError for an unknown flow with no fixture", async () => {
    await expect(planWithRetry(new MockProvider(dir()), req({ flowId: "mystery" }))).rejects.toBeInstanceOf(AgentError);
  });
  it("an invalid fixture is retried then fails as AgentError", async () => {
    const d = dir();
    fs.mkdirSync(path.join(d, "login-logout"));
    fs.writeFileSync(path.join(d, "login-logout", "1.json"), "{\"reason\":\"x\"}");
    await expect(planWithRetry(new MockProvider(d), req())).rejects.toBeInstanceOf(AgentError);
  });
  it("scripted planner gives up instead of faking a pass when search is empty", async () => {
    const snap = '<untrusted_page url="http://shop.local:4001/search?q=keyboard" title="Search">\n- heading "Search results"\n- paragraph: No results found.\n</untrusted_page>';
    const r = await planWithRetry(new MockProvider(dir()), req({ flowId: "search-to-cart", snapshot: snap }));
    expect(r.action.tool).toBe("give_up");
  });
  it("scripted planner only fills vault references", async () => {
    const snap = '<untrusted_page url="http://shop.local:4001/login" title="Log in">\n- [e1] textbox "Email"\n- [e2] textbox "Password"\n- [e3] button "Log in"\n</untrusted_page>';
    const r = await planWithRetry(new MockProvider(dir()), req({ snapshot: snap }));
    expect(r.action).toEqual({ tool: "fill", ref: "e1", value: "{{test.user_email}}" });
  });
});

describe("recording", () => {
  it("writes fixtures for valid decisions only", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "bw-rec-"));
    let n = 0;
    const inner: ModelProvider = {
      name: "fake-live",
      async generate() {
        return { raw: n++ === 0 ? GOOD : { bad: true }, usage: { in: 1, out: 1 }, usd: 0 };
      },
    };
    const rec = new RecordingProvider(inner, d);
    await rec.generate(req({ step: 4 }));
    expect(JSON.parse(fs.readFileSync(path.join(d, "login-logout", "4.json"), "utf8"))).toEqual(GOOD);
    await rec.generate(req({ step: 5 }));
    expect(fs.existsSync(path.join(d, "login-logout", "5.json"))).toBe(false);
    // The recorded fixture replays through the mock provider.
    expect((await planWithRetry(new MockProvider(d), req({ step: 4 }))).action).toEqual(GOOD.action);
  });
});

describe("provider selection", () => {
  it("defaults to mock and accepts the three kinds", () => {
    expect(providerKind({})).toBe("mock");
    expect(providerKind({ MODEL_PROVIDER: "Anthropic" })).toBe("anthropic");
    expect(providerKind({ MODEL_PROVIDER: "openai" })).toBe("openai");
  });
  it("rejects unknown providers, missing keys, and --record with mock", () => {
    expect(() => providerKind({ MODEL_PROVIDER: "llama" })).toThrow(/anthropic, openai, claude-code or mock/);
    expect(() => createProvider({}, { MODEL_PROVIDER: "anthropic" })).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => createProvider({}, { MODEL_PROVIDER: "openai" })).toThrow(/OPENAI_API_KEY/);
    expect(() => createProvider({ record: true }, { MODEL_PROVIDER: "mock" })).toThrow(/live provider/);
  });
  it("builds live providers when keys are present, and wraps them when recording", () => {
    const a = createPlanner({}, { MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "k" });
    expect(a.name).toMatch(/^anthropic:/);
    const o = createPlanner({ record: true }, { MODEL_PROVIDER: "openai", OPENAI_API_KEY: "k" });
    expect(o.name).toMatch(/^openai:.*\+record$/);
  });
});

describe("snapshot secret redaction", () => {
  it("never shows the value of a password field", () => {
    const s = buildSnapshot('- textbox "Email": a@b.c\n- textbox "Password": hunter2\n- textbox "Card number": 4111', {
      url: "http://x/",
      title: "t",
    });
    expect(s.text).toContain("a@b.c");
    expect(s.text).not.toContain("hunter2");
    expect(s.text).not.toContain("4111");
    expect(s.text).toContain('[e2] textbox "Password": [redacted]');
  });
});
