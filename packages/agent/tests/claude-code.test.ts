import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ClaudeCodeProvider, claudeCodeArgs, resolveClaudeBin } from "../src/model/claude-code.js";
import { AgentError, createPlanner, planWithRetry, providerKind, type PlanRequest } from "../src/model/index.js";

const FAKE = path.join(import.meta.dirname, "fixtures", "fake-claude.mjs");
const fake = (timeoutMs = 120_000) => new ClaudeCodeProvider("claude-haiku-5-5", process.execPath, timeoutMs, [FAKE]);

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

afterEach(() => {
  delete process.env.FAKE_CLAUDE_MODE;
  delete process.env.FAKE_CLAUDE_ARGS;
});

describe("claude-code provider (fake CLI, no model calls)", () => {
  it("returns the structured decision with usage and the CLI's cost", async () => {
    const r = await planWithRetry(fake(), req);
    expect(r.action).toEqual({ tool: "click", ref: "e1" });
    expect(r.reason).toBe("Open the login page");
    expect(r.usage).toEqual({ in: 1010, out: 42 });
    expect(r.usd).toBe(0.0012);
  });

  it("isolates the CLI: own system prompt, no tools, structured output, no sessions, MCP or settings", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bw-cc-")), "args.json");
    process.env.FAKE_CLAUDE_ARGS = file;
    await fake().generate(req);
    const { args, stdin } = JSON.parse(fs.readFileSync(file, "utf8")) as { args: string[]; stdin: string };
    const flag = (name: string) => args[args.indexOf(name) + 1];
    expect(args).toContain("-p");
    expect(flag("--output-format")).toBe("json");
    expect(flag("--model")).toBe("claude-haiku-5-5");
    expect(flag("--system-prompt")).toMatch(/untrusted_page/);
    expect(flag("--tools")).toBe("");
    expect(flag("--setting-sources")).toBe("");
    expect(args).toEqual(expect.arrayContaining(["--no-session-persistence", "--strict-mcp-config"]));
    const schema = JSON.parse(flag("--json-schema")!) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(expect.arrayContaining(["reason", "action"]));
    // The page snapshot goes in on stdin, wrapped as untrusted data, never as a flag.
    expect(stdin).toContain('[e1] link "Log in"');
  });

  it("invalid output is retried once, then becomes AGENT_ERROR", async () => {
    process.env.FAKE_CLAUDE_MODE = "invalid";
    await expect(planWithRetry(fake(), req)).rejects.toBeInstanceOf(AgentError);
  });

  it.each([
    ["error", /claude CLI reported an error \(error_during_execution\): not logged in/],
    ["garbage", /non-JSON output/],
    ["crash", /exited with code 3: boom/],
  ])("reports a CLI %s as a readable error", async (mode, message) => {
    process.env.FAKE_CLAUDE_MODE = mode;
    await expect(fake().generate(req)).rejects.toThrow(message);
  });

  it("the kill switch aborts a call in flight", async () => {
    process.env.FAKE_CLAUDE_MODE = "slow";
    const ac = new AbortController();
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 300);
    await expect(fake().generate({ ...req, signal: ac.signal })).rejects.toThrow(/aborted/);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  it("a hung CLI is killed at the timeout", async () => {
    process.env.FAKE_CLAUDE_MODE = "slow";
    await expect(fake(500).generate(req)).rejects.toThrow(/exited/);
  });

  it("a missing CLI gives an install hint", async () => {
    await expect(new ClaudeCodeProvider("m", path.join(os.tmpdir(), "no-such-claude-bin")).generate(req)).rejects.toThrow(/Claude Code CLI not found/);
  });
});

describe("claude-code provider wiring", () => {
  it("is selected by MODEL_PROVIDER=claude-code and needs no API key", () => {
    expect(providerKind({ MODEL_PROVIDER: "claude-code" })).toBe("claude-code");
    expect(createPlanner({}, { MODEL_PROVIDER: "claude-code", BW_CLAUDE_BIN: "claude" }).name).toBe("claude-code:claude-sonnet-5-5");
    expect(createPlanner({}, { MODEL_PROVIDER: "claude-code", MODEL_NAME: "claude-haiku-5-5", BW_CLAUDE_BIN: "claude" }).name).toBe("claude-code:claude-haiku-5-5");
    expect(createPlanner({ record: true }, { MODEL_PROVIDER: "claude-code", BW_CLAUDE_BIN: "claude" }).name).toMatch(/claude-code/);
  });

  it("resolves the binary: BW_CLAUDE_BIN, then claude.exe on Windows, else claude", () => {
    expect(resolveClaudeBin({ BW_CLAUDE_BIN: "/opt/claude" }, "win32")).toBe("/opt/claude");
    expect(resolveClaudeBin({ PATH: "" }, "linux")).toBe("claude");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-bin-"));
    fs.writeFileSync(path.join(dir, "claude.exe"), "");
    expect(resolveClaudeBin({ PATH: dir }, "win32")).toBe(path.join(dir, "claude.exe"));
  });

  it("builds the JSON schema from the tool schema", async () => {
    const args = await claudeCodeArgs("m");
    const schema = JSON.parse(args[args.indexOf("--json-schema") + 1]!) as { required: string[] };
    expect(schema.required).toEqual(expect.arrayContaining(["reason", "action"]));
  });
});
