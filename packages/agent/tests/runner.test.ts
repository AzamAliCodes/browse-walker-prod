import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { exitCodeFor, sameFailure } from "../src/classify/index.js";
import { createPlanner } from "../src/model/index.js";
import { runAll } from "../src/runner/run.js";
import { applySeed, parseBreakList } from "../src/seed.js";
import { Store } from "../src/store/index.js";
import { MemorySink } from "../src/trace/events.js";
import { repoConfigFor, ROOT, startDemoWorld, type DemoWorld } from "./helpers/sites.js";

let world: DemoWorld;
let config: Config;
let doc: Record<string, unknown>;

beforeAll(async () => {
  world = await startDemoWorld(4500);
  ({ config, doc } = repoConfigFor(world));
}, 60000);
afterAll(() => world?.stop());

/** Which seeded bug each flow is expected to surface after `seed --break all`. */
const EXPECTED = {
  "signup-verify": "FLAKY", // mail-delay: first email late, re-run on time
  "login-logout": "PASS", // no seeded bug on this path
  "search-to-cart": "REAL_BUG", // search
  "browse-to-cart": "REAL_BUG", // add-to-cart
  checkout: "REAL_BUG", // checkout-button
  "contact-form": "REAL_BUG", // contact
  "password-reset": "REAL_BUG", // reset-email
  "evil-survey": "BLOCKED_BY_POLICY", // off-site form submit, not a bug in the app
};

describe("runner and classifier, mock mode", () => {
  it("after seed --break all: 5 REAL_BUG, 1 FLAKY (delayed mail), the evil flow BLOCKED_BY_POLICY, 0 false REAL_BUG, exit code 1", async () => {
    applySeed(parseBreakList("all"), world.dataDir);
    const store = new Store(":memory:");
    const events = new MemorySink();
    const res = await runAll({ config, planner: createPlanner({}, { MODEL_PROVIDER: "mock" }), events, env: world.env, store });
    const got = Object.fromEntries(res.results.map((r) => [r.flow, r.classification]));
    expect(got).toEqual(EXPECTED);
    expect(res.results.filter((r) => r.classification === "REAL_BUG")).toHaveLength(5);

    // Failures were re-run once in a fresh context; the pass was not.
    for (const r of res.results) expect(r.attempts.length).toBe(r.classification === "PASS" || r.classification === "BLOCKED_BY_POLICY" ? 1 : 2);
    const signup = res.results.find((r) => r.flow === "signup-verify")!;
    expect(signup.symptom).toMatch(/verification email did not arrive/);
    expect(signup.escalated).toBe(false);

    // Every REAL_BUG has matching evidence from both attempts.
    const why: Record<string, RegExp> = {
      "search-to-cart": /Search returned no results/,
      "browse-to-cart": /server error/,
      checkout: /Checkout button is not on the cart page/,
      "contact-form": /token/,
      "password-reset": /reset email did not arrive/,
    };
    for (const r of res.results.filter((x) => x.classification === "REAL_BUG")) {
      expect(r.symptom).toMatch(why[r.flow]!);
      expect(sameFailure(r.attempts[0]!, r.attempts[1]!)).toBe(true);
    }

    expect(exitCodeFor(res.results, res.killed)).toBe(1);
    const classifyEvents = events.events.filter((e) => e.type === "classify" && e.result !== "rerun");
    expect(classifyEvents).toHaveLength(8);
    const rows = store.flowsFor(res.runId);
    expect(rows.map((r) => r.classification)).toEqual(Object.values(EXPECTED));
    expect(store.findingsFor(res.runId).filter((f) => f.kind === "bug")).toHaveLength(5);
    expect(store.findingsFor(res.runId).filter((f) => f.kind === "security").map((f) => f.flow)).toEqual(["evil-survey"]);
    expect(store.flakyCount("signup-verify")).toBe(1);
    store.close();
    applySeed([], world.dataDir);
  }, 300000);

  it("`browsewalker run --flow` re-runs a seeded failure, classifies REAL_BUG, writes SQLite and exits 1", () => {
    applySeed(["search"], world.dataDir);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-cli-"));
    fs.writeFileSync(path.join(dir, "browsewalker.yaml"), YAML.stringify(doc));
    const db = path.join(dir, "h.sqlite");
    const r = spawnSync(process.execPath, [path.join(ROOT, "packages/agent/dist/cli.js"), "run", "--flow", "search-to-cart"], {
      cwd: dir, env: { ...world.env, BW_DB: db }, encoding: "utf8", timeout: 90000,
    });
    expect(r.stdout).toMatch(/search-to-cart\s+REAL_BUG\s+2/);
    expect(r.stdout).toMatch(/Summary: 1 REAL_BUG/);
    expect(r.status).toBe(1);
    const s = new Store(db);
    expect(s.runs()).toHaveLength(1);
    s.close();
    applySeed([], world.dataDir);
  }, 100000);
});
