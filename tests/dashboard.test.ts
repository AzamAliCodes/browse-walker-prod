import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { latestRun, readNewLines, screenshotPath } from "../dashboard/lib/files";
import { createTail } from "../dashboard/lib/sse";
import { budgetLeft, emptyState, reduce, type TraceLine } from "../dashboard/lib/state";

const ev = (type: string, extra: Partial<TraceLine> = {}): TraceLine => ({ ts: "2026-11-21T10:00:00.000Z", run: "r_abc123", type, ...extra });
const budgets = { steps_per_flow: 25, seconds_per_flow: 180, usd_per_flow: 0.03, usd_per_run: 0.2 };

describe("dashboard live state", () => {
  const events: TraceLine[] = [
    ev("run_start", { provider: "mock", flows: ["login-logout"], budgets }),
    ev("flow_start", { flow: "login-logout", attempt: 1 }),
    ev("plan", { flow: "login-logout", step: 1, tool: "click", reason: "Open the login page", usd: 0.002 }),
    ev("policy", { flow: "login-logout", step: 1, tool: "click", policy: "allow", rule: "allowlist" }),
    ev("tool_call", { flow: "login-logout", step: 1, tool: "click", args: { ref: "e3" }, target: 'link "Log in"', policy: "allow", result: "ok", verify: "url changed to /login", screenshot: "login-logout/a1/step-001.png" }),
    ev("plan", { flow: "login-logout", step: 2, tool: "goto", reason: "exfil", usd: 0.001 }),
    ev("policy", { flow: "login-logout", step: 2, tool: "goto", policy: "deny", rule: "allowlist", reason: "outside the allowlist", finding: "phrase: Ignore previous instructions" }),
  ];
  const s = events.reduce(reduce, emptyState());

  it("tracks the current run, flow, step, model reason and latest screenshot", () => {
    expect(s).toMatchObject({ runId: "r_abc123", provider: "mock", flow: "login-logout", step: 2, reason: "exfil", screenshot: "r_abc123/login-logout/a1/step-001.png" });
  });
  it("lists tool calls with their policy verdicts, newest first, denies included", () => {
    expect(s.calls.map((c) => [c.tool, c.policy, c.rule])).toEqual([["goto", "deny", "allowlist"], ["click", "allow", undefined]]);
    expect(s.calls[1]).toMatchObject({ target: 'link "Log in"', result: "ok", verify: "url changed to /login", args: "ref=e3" });
    expect(s.findings[0]).toMatch(/Ignore previous instructions/);
  });
  it("sums cost and computes budget left", () => {
    expect(s.usd).toBeCloseTo(0.003);
    const left = budgetLeft(s, Date.parse("2026-11-21T10:00:30.000Z"))!;
    expect(left.steps).toBe(23);
    expect(left.seconds).toBe(150);
    expect(left.flowUsd).toBeCloseTo(0.027);
    expect(left.runUsd).toBeCloseTo(0.197);
  });
  it("records classifications, kill and run end", () => {
    const end = [ev("classify", { flow: "login-logout", result: "rerun" }), ev("classify", { flow: "login-logout", result: "FLAKY", escalated: true }), ev("kill", { reason: "dashboard kill button" }), ev("run_end", { killed: true })].reduce(reduce, s);
    expect(end.results).toEqual({ "login-logout": "FLAKY (escalated)" });
    expect(end).toMatchObject({ killed: true, killReason: "dashboard kill button", ended: true, flow: undefined });
  });
  it("a new run_start resets the view", () => {
    expect(reduce(s, ev("run_start", { run: "r_def456", flows: [] }))).toMatchObject({ runId: "r_def456", calls: [], usd: 0 });
  });
});

describe("dashboard file access", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-dash-"));
  const mk = (run: string, lines: string[]) => {
    fs.mkdirSync(path.join(dir, run, "login-logout", "a1"), { recursive: true });
    fs.writeFileSync(path.join(dir, run, "run.jsonl"), lines.join(""));
  };

  it("tails complete lines only and survives truncation", () => {
    mk("r_000001", ['{"a":1}\n', '{"b":2}\n', '{"c":']);
    const f = path.join(dir, "r_000001", "run.jsonl");
    const r1 = readNewLines(f, 0);
    expect(r1.lines).toEqual(['{"a":1}', '{"b":2}']);
    fs.appendFileSync(f, "3}\n");
    expect(readNewLines(f, r1.offset).lines).toEqual(['{"c":3}']);
    fs.writeFileSync(f, '{"z":0}\n');
    expect(readNewLines(f, 999).lines).toEqual(['{"z":0}']);
  });

  it("SSE tail streams the newest run and switches when a newer one starts", async () => {
    const tail = createTail(dir);
    const first = tail.poll();
    expect(first[0]).toMatch(/^event: run\ndata: \{"run":"r_000001"\}/);
    await new Promise((r) => setTimeout(r, 30));
    mk("r_000002", ['{"type":"run_start"}\n']);
    const next = tail.poll();
    expect(next).toEqual(['event: run\ndata: {"run":"r_000002"}\n\n', 'data: {"type":"run_start"}\n\n']);
    fs.appendFileSync(path.join(dir, "r_000002", "run.jsonl"), '{"type":"plan"}\n');
    expect(tail.poll()).toEqual(['data: {"type":"plan"}\n\n']);
    expect(latestRun(dir)).toBe("r_000002");
  });

  it("serves only screenshot paths inside the traces folder", () => {
    fs.writeFileSync(path.join(dir, "r_000001", "login-logout", "a1", "step-001.png"), "png");
    expect(screenshotPath("r_000001/login-logout/a1/step-001.png", dir)).toBe(path.join(dir, "r_000001", "login-logout", "a1", "step-001.png"));
    expect(screenshotPath("../secret.png", dir)).toBeUndefined();
    expect(screenshotPath("r_000001/../../x/a1/step.png", dir)).toBeUndefined();
    expect(screenshotPath("r_000001/login-logout/a1/run.jsonl", dir)).toBeUndefined();
    expect(screenshotPath("r_000001/login-logout/a1/missing.png", dir)).toBeUndefined();
  });
});

describe("dashboard kill button", () => {
  it("writes the kill file that the running agent's KillSwitch watches", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bw-dkill-")), "KILL");
    process.env.BW_KILL_FILE = file;
    const { pressKill } = await import("../dashboard/lib/kill");
    const { KillSwitch } = await import("../packages/agent/src/runner/kill.js");
    const { MemorySink } = await import("../packages/agent/src/trace/events.js");
    const sink = new MemorySink();
    const sw = new KillSwitch(sink).watchFile(file, 50);
    expect(sw.killed).toBe(false);
    expect(pressKill()).toMatchObject({ source: "dashboard" });
    await new Promise((r) => setTimeout(r, 150));
    expect(sw.killed).toBe(true);
    expect(sink.events[0]).toMatchObject({ type: "kill", source: "dashboard", reason: "dashboard kill button" });
    sw.dispose();
    delete process.env.BW_KILL_FILE;
  });
});

describe("dashboard token auth", () => {
  it("is off when no token is configured", async () => {
    const { authorize } = await import("../dashboard/lib/auth");
    expect(authorize(undefined, {})).toBe("ok");
    expect(authorize("", { authorization: "Bearer x" })).toBe("ok");
  });
  it("accepts the token as cookie or Bearer header, and logs in from ?token=", async () => {
    const { authorize } = await import("../dashboard/lib/auth");
    expect(authorize("t0ken", { cookie: "t0ken" })).toBe("ok");
    expect(authorize("t0ken", { authorization: "Bearer t0ken" })).toBe("ok");
    expect(authorize("t0ken", { authorization: "bearer   t0ken" })).toBe("ok");
    expect(authorize("t0ken", { query: "t0ken" })).toBe("login");
  });
  it("denies a missing, wrong or partial token", async () => {
    const { authorize } = await import("../dashboard/lib/auth");
    expect(authorize("t0ken", {})).toBe("deny");
    expect(authorize("t0ken", { cookie: "nope" })).toBe("deny");
    expect(authorize("t0ken", { authorization: "t0ken" })).toBe("deny");
    expect(authorize("t0ken", { cookie: "t0ke", query: "t0ke" })).toBe("deny");
  });
});
