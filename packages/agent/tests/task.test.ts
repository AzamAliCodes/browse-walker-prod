import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkData, assertSchema } from "../src/agent/data.js";
import { buildUserPrompt, MAX_SCHEMA_PROMPT_CHARS, SYSTEM_PROMPT } from "../src/agent/prompt.js";
import { runFlow } from "../src/agent/loop.js";
import type { PlanDecision } from "../src/agent/tools.js";
import { Vault } from "../src/agent/vault.js";
import { BrowserSession } from "../src/browser/session.js";
import { ConfigError, type Config } from "../src/config.js";
import type { Planner, PlanRequest } from "../src/model/index.js";
import { createPolicy } from "../src/policy/index.js";
import { applyInputs, exitCodeForTask, taskSites } from "../src/runner/task.js";
import { MemorySink } from "../src/trace/events.js";
import { repoConfigFor, ROOT, startDemoWorld, type DemoWorld } from "./helpers/sites.js";

const CLI = path.join(ROOT, "packages/agent/dist/cli.js");
let world: DemoWorld;
let config: Config;
let doc: Record<string, unknown>;
let session: BrowserSession;

beforeAll(async () => {
  world = await startDemoWorld(5400);
  ({ config, doc } = repoConfigFor(world));
  session = await BrowserSession.launch(config.sites);
}, 60000);
afterAll(async () => {
  await session?.close();
  world?.stop();
});

const fake = (fn: (r: PlanRequest) => PlanDecision): Planner & { seen: PlanRequest[] } => {
  const seen: PlanRequest[] = [];
  return { name: "fake", seen, plan: async (r) => (seen.push(r), { ...fn(r), usage: { in: 1, out: 1 }, usd: 0 }) };
};

/** A free-form task: no expect assertions, optionally a schema for the returned data. */
async function task(planner: Planner, dataSchema?: Record<string, unknown>) {
  const flow = { id: "task", goal: "Find the Mechanical Keyboard price", start: "shop", allow_irreversible: [], expect: [] };
  const ctx = await session.newFlow();
  try {
    return await runFlow({
      runId: "r_task", attempt: 1, flow, config, ctx, planner, policy: createPolicy(),
      vault: new Vault(config.test_data, "r_task", world.env), events: new MemorySink(), dataSchema,
    });
  } finally {
    await ctx.close();
  }
}

const PRICE_SCHEMA = { type: "object", properties: { product: { type: "string" }, price: { type: "number" } }, required: ["product", "price"], additionalProperties: false };
const done = (data?: Record<string, unknown>): PlanDecision => ({ reason: "found it", action: { tool: "done", status: "pass", summary: "Read the price", ...(data ? { data } : {}) } });

describe("data returned with done", () => {
  it("a task with no expect assertions passes on done and returns its data", async () => {
    const out = await task(fake(() => done({ product: "Mechanical Keyboard", price: 79 })));
    expect(out.status).toBe("PASS");
    expect(out.summary).toBe("Read the price");
    expect(out.data).toEqual({ product: "Mechanical Keyboard", price: 79 });
    expect(out.symptom).toBe("Read the price");
  });

  it("data that matches the schema is accepted", async () => {
    expect((await task(fake(() => done({ product: "Mechanical Keyboard", price: 79 })), PRICE_SCHEMA)).status).toBe("PASS");
  });

  it("data that does not match goes back to the model once; a corrected answer passes", async () => {
    const p = fake((r) => (r.step === 1 ? done({ product: "Mechanical Keyboard", price: "$79" }) : done({ product: "Mechanical Keyboard", price: 79 })));
    const out = await task(p, PRICE_SCHEMA);
    expect(p.seen[1]?.error).toMatch(/done was refused: \/price must be number/);
    expect(out).toMatchObject({ status: "PASS", data: { price: 79 } });
  });

  it("data that is still wrong after one retry fails the task", async () => {
    const out = await task(fake(() => done({ product: 1 })), PRICE_SCHEMA);
    expect(out.status).toBe("FAIL");
    expect(out.symptom).toMatch(/returned data does not match the schema/);
    expect(out.data).toBeUndefined();
  });

  it("missing data fails a schema that needs it", async () => {
    const out = await task(fake(() => done()), PRICE_SCHEMA);
    expect(out.status).toBe("FAIL");
    expect(out.symptom).toMatch(/no data was returned/);
  });

  it("checkData and assertSchema give one-line reasons", () => {
    expect(checkData(PRICE_SCHEMA, { product: "x", price: 1 })).toBeUndefined();
    expect(checkData(PRICE_SCHEMA, { product: "x" })).toMatch(/must have required property 'price'/);
    expect(() => assertSchema({ type: "nonsense" })).toThrow(/not a valid JSON Schema/);
    expect(() => assertSchema([])).toThrow(/must be a JSON object/);
  });
});

describe("prompt rules for tasks", () => {
  const base = { flowId: "task", step: 1, goal: "g", criteria: [], history: [], snapshot: "s", site: "shop", sites: [{ name: "shop", origin: "http://shop.local:4001" }] };
  it("a task prompt says how to finish: answer from what was read and state limits, give up only if nothing was found", () => {
    const prompt = buildUserPrompt(base);
    expect(prompt).toContain("free-form task");
    expect(prompt).toContain("put anything you were asked to find or collect in data");
    expect(prompt).toContain("answer from it and state any limit in the summary");
    expect(prompt).toContain("give_up only when you found none of what was asked for");
  });
  it("a flow prompt (with criteria) does not get the task wording", () => {
    expect(buildUserPrompt({ ...base, criteria: ["text 'x' visible"] })).not.toContain("free-form task");
  });
  it("the system prompt tells the model to follow the page and never guess addresses", () => {
    expect(SYSTEM_PROMPT).toContain("never guess addresses");
    expect(SYSTEM_PROMPT).toContain("Do not repeat an action that already failed or changed nothing");
  });
});

describe("schema shown to the model", () => {
  it("the loop puts the schema in the prompt, and a run without one has no schema text", async () => {
    const p = fake(() => done({ product: "Mechanical Keyboard", price: 79 }));
    await task(p, PRICE_SCHEMA);
    const prompt = buildUserPrompt(p.seen[0]!);
    expect(prompt).toContain("must match this JSON Schema exactly");
    expect(prompt).toContain('"required":["product","price"]');
    expect(prompt).toContain("numbers as JSON numbers");

    const q = fake(() => done({ anything: 1 }));
    await task(q);
    expect(buildUserPrompt(q.seen[0]!)).not.toContain("JSON Schema");
  });

  it("an oversized schema is cut for the prompt, and says so", () => {
    const big = { type: "object", properties: Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`field_number_${i}`, { type: "string", description: "x".repeat(20) }])) };
    const prompt = buildUserPrompt({ flowId: "task", step: 1, goal: "g", criteria: [], history: [], snapshot: "s", site: "shop", sites: [], dataSchema: big });
    expect(prompt).toContain("(schema cut for length)");
    expect(prompt.length).toBeLessThan(MAX_SCHEMA_PROMPT_CHARS + 3000);
  });
});

describe("task options", () => {
  it("only the named sites are usable, and unknown or missing ones are refused", () => {
    expect(taskSites(config, ["shop", "mail"]).map((s) => s.name)).toEqual(["shop", "mail"]);
    expect(() => taskSites(config, ["nope"])).toThrow(/unknown site\(s\): nope. The config allows: shop, mail, admin, evil/);
    expect(() => taskSites(config, [])).toThrow(/needs at least one --site/);
  });

  it("--input becomes a non-secret vault entry and --secret-input reads the environment", () => {
    const c = applyInputs(config, ["city=Paris"], ["token=MY_TOKEN"], { MY_TOKEN: "abc12345" });
    const v = new Vault(c.test_data, "r_1", { MY_TOKEN: "abc12345" });
    expect(v.resolve("{{test.city}}")).toBe("Paris");
    expect(v.resolve("{{test.token}}")).toBe("abc12345");
    expect(v.secrets()).toContain("abc12345");
    expect(v.secrets()).not.toContain("Paris");
  });

  it("bad keys and missing environment variables are readable errors", () => {
    expect(() => applyInputs(config, ["City=Paris"])).toThrow(ConfigError);
    expect(() => applyInputs(config, ["novalue"])).toThrow(/--input "novalue"/);
    expect(() => applyInputs(config, [], ["token=NOT_SET_ANYWHERE"], {})).toThrow(/environment variable NOT_SET_ANYWHERE is not set/);
  });

  it("exit codes", () => {
    expect(["PASS", "FAIL", "GAVE_UP", "BLOCKED", "AGENT_ERROR", "KILLED"].map((s) => exitCodeForTask(s as never))).toEqual([0, 1, 1, 1, 3, 130]);
  });
});

describe("`browsewalker task` (CLI, recorded decisions as the model)", () => {
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-task-"));
    fs.writeFileSync(path.join(dir, "browsewalker.yaml"), YAML.stringify(doc));
    const fx = path.join(dir, "fx", "task");
    fs.mkdirSync(fx, { recursive: true });
    const step = (n: number, d: object) => fs.writeFileSync(path.join(fx, `${n}.json`), JSON.stringify(d));
    step(1, { reason: "open the product", action: { tool: "goto", url: `${world.origins.shop}/product/1` } });
    step(2, { reason: "read the price", action: { tool: "extract", query: "price" } });
    step(3, { reason: "done", action: { tool: "done", status: "pass", summary: "The keyboard costs 79", data: { product: "Mechanical Keyboard", price: 79 } } });
    const schema = path.join(dir, "schema.json");
    fs.writeFileSync(schema, JSON.stringify(PRICE_SCHEMA));
    const env = { ...world.env, BW_FIXTURES_DIR: path.join(dir, "fx"), BW_TRACES_DIR: path.join(dir, "traces"), BW_KILL_FILE: path.join(dir, "KILL"), BW_DB: path.join(dir, "h.sqlite") };
    return { dir, schema, env };
  };
  const run = (dir: string, env: NodeJS.ProcessEnv, ...args: string[]) => spawnSync(process.execPath, [CLI, "task", ...args], { cwd: dir, env, encoding: "utf8", timeout: 90000 });

  it("runs a goal on the named site, validates the data against the schema and writes result.json", () => {
    const { dir, schema, env } = setup();
    const r = run(dir, env, "Find the price of the Mechanical Keyboard", "--site", "shop", "--schema", schema, "--json");
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { run: string; status: string; data: unknown; steps: number };
    expect(out).toMatchObject({ status: "PASS", data: { product: "Mechanical Keyboard", price: 79 }, steps: 3 });
    const saved = JSON.parse(fs.readFileSync(path.join(env.BW_TRACES_DIR!, out.run, "result.json"), "utf8"));
    expect(saved.data).toEqual({ product: "Mechanical Keyboard", price: 79 });
    expect(fs.existsSync(path.join(env.BW_TRACES_DIR!, out.run, "run.jsonl"))).toBe(true);
  }, 100000);

  it("prints a readable result without --json", () => {
    const { dir, env } = setup();
    const r = run(dir, env, "Find the price", "--site", "shop");
    expect(r.stdout).toMatch(/^Task PASS: The keyboard costs 79\n\{/);
    expect(r.stdout).toMatch(/\(3 steps, \$0\.0000, trace: browsewalker replay r_/);
  }, 100000);

  it("--free-text lets the agent type its own search text; without it the same step is refused", () => {
    const { dir, env } = setup();
    const fx = path.join(dir, "fx", "task");
    const step = (n: number, d: object) => fs.writeFileSync(path.join(fx, `${n}.json`), JSON.stringify(d));
    // Refs on the shop home page: [e6] is the search box and [e7] the Search button, the same in every run.
    step(1, { reason: "type the query", action: { tool: "type", ref: "e6", text: "keyboard" } });
    step(2, { reason: "search", action: { tool: "click", ref: "e7" } });
    step(3, { reason: "done", action: { tool: "done", status: "pass", summary: "Searched for keyboard", data: { searched: "keyboard" } } });
    const on = run(dir, env, "Search for keyboards", "--site", "shop", "--free-text", "--json");
    expect(on.status, on.stderr).toBe(0);
    expect(JSON.parse(on.stdout)).toMatchObject({ status: "PASS", data: { searched: "keyboard" } });
    // The search page really showed keyboard results, so the typed text reached the site.
    const trace = fs.readdirSync(env.BW_TRACES_DIR!).find((d) => d.startsWith("r_"))!;
    expect(fs.readFileSync(path.join(env.BW_TRACES_DIR!, trace, "run.jsonl"), "utf8")).toContain('"text":"keyboard"');

    const off = run(dir, env, "Search for keyboards", "--site", "shop", "--json");
    // Recorded decisions replay by step number, so the later steps still run; what matters is that type itself was denied.
    expect(off.stderr).toMatch(/POLICY DENY free_text: typing free text is not enabled for this run/);
    const runs = fs.readdirSync(env.BW_TRACES_DIR!).filter((d) => d.startsWith("r_"));
    const offTrace = JSON.parse(off.stdout).run as string;
    expect(runs).toContain(offTrace);
    const events = fs.readFileSync(path.join(env.BW_TRACES_DIR!, offTrace, "run.jsonl"), "utf8").split(String.fromCharCode(10)).filter(Boolean).map((l) => JSON.parse(l) as { type: string; tool?: string });
    expect(events.filter((e) => e.type === "tool_call" && e.tool === "type")).toHaveLength(0);
  }, 200000);

  it("the recorded multi-site demo (read a price on shop, send it by contact form, confirm in admin) replays offline", () => {
    const { dir, env } = setup();
    const schema = path.join(dir, "schema5.json");
    fs.writeFileSync(schema, JSON.stringify({ type: "object", properties: { product: { type: "string" }, price: { type: "number" }, submitted_message: { type: "string" }, seen_in_admin: { type: "boolean" } }, required: ["product", "price", "submitted_message", "seen_in_admin"] }));
    const r = run(dir, { ...env, BW_FIXTURES_DIR: path.join(ROOT, "fixtures", "live", "task-demo") }, "On the shop, find the price of the Gaming Mouse and send it through the contact form, then confirm it in admin.", "--site", "shop", "--site", "admin", "--free-text", "--schema", schema, "--json");
    expect(r.status, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { status: string; data: unknown; usd: number };
    expect(out).toMatchObject({ status: "PASS", usd: 0, data: { product: "Gaming Mouse", price: 39, submitted_message: "Gaming Mouse costs $39", seen_in_admin: true } });
  }, 200000);

  it("refuses a site that is not in the config, exit 2, before any browser starts", () => {
    const { dir, env } = setup();
    const r = run(dir, env, "Do something", "--site", "bank.example");
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/unknown site\(s\): bank.example/);
  });

  it("the task cannot leave the sites it was given: goto to a configured but unlisted site is stopped by policy", () => {
    const { dir, env } = setup();
    fs.writeFileSync(path.join(dir, "fx", "task", "1.json"), JSON.stringify({ reason: "go to admin", action: { tool: "goto", url: `${world.origins.admin}/submissions` } }));
    const r = run(dir, env, "Look around", "--site", "shop", "--json");
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).status).toBe("BLOCKED");
  }, 100000);
});
