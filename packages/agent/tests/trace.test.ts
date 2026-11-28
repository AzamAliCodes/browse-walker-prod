import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import AdmZip from "adm-zip";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TraceEvent } from "../src/trace/events.js";
import { readTrace } from "../src/trace/jsonl.js";
import { Redactor } from "../src/trace/redact.js";
import { formatReplay } from "../src/trace/replay.js";
import { applySeed } from "../src/seed.js";
import { repoConfigFor, ROOT, startDemoWorld, TEST_PASSWORD, type DemoWorld } from "./helpers/sites.js";

const CLI = path.join(ROOT, "packages/agent/dist/cli.js");
const EVENT_TYPES = ["run_start", "flow_start", "snapshot", "plan", "policy", "tool_call", "verify", "expect", "classify", "report", "kill", "run_end"];

describe("redactor", () => {
  const r = new Redactor(["p@ss word&1", "abc"]);
  it("replaces raw, URL-encoded, form-encoded and JSON-escaped spellings", () => {
    const s = `raw p@ss word&1 url p%40ss%20word%261 form p%40ss+word%261`;
    expect(r.redact(s)).toBe("raw [redacted] url [redacted] form [redacted]");
  });
  it("ignores values shorter than 4 characters", () => expect(r.redact("abc")).toBe("abc"));
  it("rewrites matching entries inside a zip and leaves images alone", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-zip-"));
    const file = path.join(dir, "t.zip");
    const z = new AdmZip();
    z.addFile("trace.trace", Buffer.from('{"params":{"value":"p@ss word&1"}}'));
    z.addFile("resources/body", Buffer.from("email=a&password=p%40ss+word%261"));
    z.addFile("clean.txt", Buffer.from("nothing here"));
    z.writeZip(file);
    expect(r.redactZip(file)).toBe(2);
    const back = new AdmZip(file);
    expect(back.readAsText("trace.trace")).toBe('{"params":{"value":"[redacted]"}}');
    expect(back.readAsText("resources/body")).toBe("email=a&password=[redacted]");
    expect(back.readAsText("clean.txt")).toBe("nothing here");
  });
});

describe("trace files and replay (CLI, mock mode)", () => {
  let world: DemoWorld;
  let dir: string;
  let traces: string;
  let runId: string;
  let stdout: string;

  beforeAll(async () => {
    world = await startDemoWorld(4600);
    applySeed([], world.dataDir);
    const { doc } = repoConfigFor(world);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-trace-"));
    traces = path.join(dir, "out-traces");
    fs.writeFileSync(path.join(dir, "browsewalker.yaml"), YAML.stringify(doc));
    const r = spawnSync(process.execPath, [CLI, "run", "--flow", "login-logout,password-reset"], {
      cwd: dir, env: { ...world.env, BW_TRACES_DIR: traces, BW_DB: path.join(dir, "h.sqlite") }, encoding: "utf8", timeout: 120000,
    });
    stdout = r.stdout;
    expect(r.status, r.stderr).toBe(0);
    runId = /Trace: .*run\.jsonl\s+\(browsewalker replay (r_[0-9a-f]+)\)/.exec(stdout)![1]!;
  }, 150000);
  afterAll(() => world?.stop());

  const events = (): TraceEvent[] => readTrace(traces, runId);

  it("writes traces/<run-id>/run.jsonl with the trace event schema", () => {
    const evs = events();
    for (const e of evs) {
      expect(EVENT_TYPES).toContain(e.type);
      expect(e.run).toBe(runId);
      expect(Number.isNaN(Date.parse(e.ts))).toBe(false);
    }
    expect(evs[0]?.type).toBe("run_start");
    expect(evs.at(-1)?.type).toBe("run_end");
    const call = evs.find((e) => e.type === "tool_call" && e.tool === "click")!;
    for (const k of ["flow", "step", "tool", "args", "target", "reason", "policy", "result", "verify", "ms", "tokens", "usd", "screenshot"]) expect(call).toHaveProperty(k);
    expect(evs.filter((e) => e.type === "classify").map((e) => e.result)).toEqual(["PASS", "PASS"]);
  });

  it("saves a screenshot for every executed step and a Playwright trace zip per attempt", () => {
    const calls = events().filter((e) => e.type === "tool_call" && e.screenshot);
    expect(calls.length).toBeGreaterThan(10);
    for (const c of calls) expect(fs.existsSync(path.join(traces, runId, c.screenshot!))).toBe(true);
    for (const f of ["login-logout", "password-reset"]) {
      expect(fs.existsSync(path.join(traces, runId, f, "a1", "trace.zip"))).toBe(true);
      expect(fs.existsSync(path.join(traces, runId, f, "a1", "final.png"))).toBe(true);
    }
  });

  it("the password and the new password never appear in any trace file, including inside the trace zips", () => {
    // The flows really did type them: login-logout fills the password, password-reset fills the new one.
    const fills = events().filter((e) => e.type === "tool_call" && e.tool === "fill").map((e) => String(e.args?.value));
    expect(fills).toContain("{{test.password}}");
    expect(fills).toContain("{{test.new_password}}");

    const secrets = [TEST_PASSWORD, `Reset-${runId}-pw`];
    const spellings = secrets.flatMap((s) => [s, encodeURIComponent(s)]);
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : [path.join(d, x.name)]));
    const files = walk(path.join(traces, runId));
    let zips = 0;
    let redactedInZip = false;
    for (const f of files) {
      if (f.endsWith(".zip")) {
        zips++;
        for (const e of new AdmZip(f).getEntries()) {
          const data = e.getData();
          for (const s of spellings) expect(data.includes(Buffer.from(s)), `${s} in ${f}!${e.entryName}`).toBe(false);
          if (data.includes(Buffer.from("[redacted]"))) redactedInZip = true;
        }
      } else {
        const data = fs.readFileSync(f);
        for (const s of spellings) expect(data.includes(Buffer.from(s)), `${s} in ${f}`).toBe(false);
      }
    }
    expect(zips).toBe(2);
    // Playwright recorded the typed values, and redaction replaced them.
    expect(redactedInZip).toBe(true);
    for (const s of spellings) expect(stdout).not.toContain(s);
  });

  it("`browsewalker replay <run-id>` prints the decisions step by step", () => {
    const r = spawnSync(process.execPath, [CLI, "replay", runId], { cwd: dir, env: { ...world.env, BW_TRACES_DIR: traces }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/== login-logout: /);
    expect(r.stdout).toMatch(/s01 plan {4}click ref=/);
    expect(r.stdout).toMatch(/why {5}Open the login page/);
    expect(r.stdout).toMatch(/policy {2}allow/);
    expect(r.stdout).toMatch(/did {5}on link "Log in", result ok, verify: url changed to \/login/);
    expect(r.stdout).toMatch(/=> PASS: passed on the first attempt/);
    expect(r.stdout).toMatch(/Run ended after/);
    expect(r.stdout).toBe(formatReplay(events()) + "\n");
  });

  it("replay of an unknown run exits 2 with a readable error", () => {
    const r = spawnSync(process.execPath, [CLI, "replay", "r_nope00"], { cwd: dir, env: { ...world.env, BW_TRACES_DIR: traces }, encoding: "utf8" });
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/No trace for run r_nope00/);
  });
});
