import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PlanDecision } from "../src/agent/tools.js";
import { BrowserSession } from "../src/browser/session.js";
import type { Config } from "../src/config.js";
import type { Planner, PlanRequest } from "../src/model/index.js";
import { KillSwitch } from "../src/runner/kill.js";
import { readKill, requestKill } from "../src/runner/killfile.js";
import { runAll } from "../src/runner/run.js";
import { MemorySink, type EventInput, type EventSink } from "../src/trace/events.js";
import { repoConfigFor, ROOT, startDemoWorld, type DemoWorld } from "./helpers/sites.js";

const CLI = path.join(ROOT, "packages/agent/dist/cli.js");
let world: DemoWorld;
let config: Config;
let doc: Record<string, unknown>;
let session: BrowserSession;

beforeAll(async () => {
  world = await startDemoWorld(4700);
  ({ config, doc } = repoConfigFor(world));
  session = await BrowserSession.launch(config.sites);
}, 60000);
afterAll(async () => {
  await session?.close();
  world?.stop();
});

const planner = (fn: (r: PlanRequest, signal?: AbortSignal) => Promise<PlanDecision> | PlanDecision): Planner => ({
  name: "fake",
  plan: async (r) => ({ ...(await fn(r, r.signal)), usage: { in: 1, out: 1 }, usd: 0 }),
});

/** Records events and lets a test react to them, like the agent does with the kill file. */
class TapSink implements EventSink {
  readonly mem = new MemorySink();
  constructor(private readonly on: (e: EventInput, all: MemorySink) => void = () => {}) {}
  emit(e: EventInput): void {
    this.mem.emit(e);
    this.on(e, this.mem);
  }
}

const tmpKill = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bw-kill-")), "KILL");

async function killedRun(p: Planner, when: (e: EventInput, all: MemorySink) => boolean) {
  const file = tmpKill();
  const sink = new TapSink((e, all) => {
    if (when(e, all) && !fs.existsSync(file)) requestKill(file, "test", "test kill");
  });
  const sw = new KillSwitch(sink).watchFile(file, 200);
  const t0 = Date.now();
  const res = await runAll({ config, planner: p, events: sink, env: world.env, signal: sw.signal, session, flowIds: ["login-logout", "search-to-cart"] });
  const ended = Date.now();
  sw.dispose();
  return { res, events: sink.mem.events, killedAt: sw.killedAt, ended, t0 };
}

describe("kill switch", () => {
  it("touch ./KILL after 2 steps: run ends KILLED within 2 s, no tool call after the kill event, all contexts closed", async () => {
    const tab = planner(() => ({ reason: "keep going", action: { tool: "press", key: "Tab" } }));
    const { res, events, killedAt, ended } = await killedRun(tab, (e, all) => e.type === "tool_call" && all.events.filter((x) => x.type === "tool_call").length === 2);

    expect(killedAt).toBeDefined();
    expect(ended - killedAt!).toBeLessThan(2000);
    expect(res.killed).toBe(true);
    expect(res.results.map((r) => r.classification)).toEqual(["KILLED"]); // the second flow never started
    const killIdx = events.findIndex((e) => e.type === "kill");
    expect(killIdx).toBeGreaterThan(-1);
    expect(events.slice(killIdx).some((e) => e.type === "tool_call" || e.type === "plan")).toBe(false);
    // The kill file is polled every 200 ms, so a few fast steps can land between the touch and the kill event.
    expect(events.filter((e) => e.type === "tool_call").length).toBeGreaterThanOrEqual(2);
    expect(events.at(-1)).toMatchObject({ type: "run_end", killed: true });
    expect(session.openContexts()).toBe(0);
  }, 60000);

  it("cuts a 30 s wait_for short", async () => {
    const wait = planner(() => ({ reason: "wait", action: { tool: "wait_for", text: "never shows up", timeout: 30 } }));
    const { res, killedAt, ended } = await killedRun(wait, (e) => e.type === "plan");
    expect(res.results[0]?.classification).toBe("KILLED");
    expect(ended - killedAt!).toBeLessThan(2000);
    expect(session.openContexts()).toBe(0);
  }, 60000);

  it("aborts a model call in flight", async () => {
    const slow = planner(
      (_r, signal) =>
        new Promise<PlanDecision>((resolve, reject) => {
          const t = setTimeout(() => resolve({ reason: "late", action: { tool: "press", key: "Tab" } }), 20000);
          signal?.addEventListener("abort", () => (clearTimeout(t), reject(new Error("aborted"))), { once: true });
        }),
    );
    const { res, killedAt, ended } = await killedRun(slow, (e) => e.type === "snapshot");
    expect(res.results[0]?.classification).toBe("KILLED");
    expect(ended - killedAt!).toBeLessThan(2000);
    expect(session.openContexts()).toBe(0);
  }, 60000);

  it("an empty touched KILL file counts", () => {
    const file = tmpKill();
    fs.writeFileSync(file, "");
    expect(readKill(file)).toMatchObject({ source: "file" });
  });

  it("`browsewalker kill` engages the switch, `run` refuses while engaged, `kill --reset` clears it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-killcli-"));
    fs.writeFileSync(path.join(dir, "browsewalker.yaml"), YAML.stringify(doc));
    const env = { ...world.env, BW_KILL_FILE: path.join(dir, "KILL"), BW_TRACES_DIR: path.join(dir, "traces"), BW_DB: path.join(dir, "h.sqlite") };
    const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env, encoding: "utf8", timeout: 60000 });

    const k = run("kill");
    expect(k.status).toBe(0);
    expect(readKill(env.BW_KILL_FILE)).toMatchObject({ source: "cli" });
    const r = run("run", "--flow", "login-logout");
    expect(r.status).toBe(130);
    expect(r.stderr).toMatch(/Kill switch is engaged/);
    expect(run("kill", "--reset").stdout).toMatch(/Kill switch cleared/);
    expect(fs.existsSync(env.BW_KILL_FILE)).toBe(false);
  });
});
