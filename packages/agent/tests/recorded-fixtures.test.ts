import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../src/config.js";
import { createPlanner } from "../src/model/index.js";
import { runAll } from "../src/runner/run.js";
import { applySeed } from "../src/seed.js";
import { MemorySink } from "../src/trace/events.js";
import { repoConfigFor, ROOT, startDemoWorld, type DemoWorld } from "./helpers/sites.js";

// Decisions recorded from a live run through Claude Haiku 5.5 (MODEL_PROVIDER=claude-code, --record).
const RECORDED = path.join(ROOT, "fixtures", "live", "claude-haiku-5-5");

let world: DemoWorld;
let config: Config;

beforeAll(async () => {
  world = await startDemoWorld(5300);
  ({ config } = repoConfigFor(world));
}, 60000);
afterAll(() => world?.stop());

describe("recorded live-model fixtures replay in mock mode", () => {
  it("every demo flow passes from Claude's recorded decisions, offline and at $0", async () => {
    applySeed([], world.dataDir);
    const before = process.env.BW_FIXTURES_DIR;
    process.env.BW_FIXTURES_DIR = RECORDED;
    try {
      const res = await runAll({ config, planner: createPlanner({}, { MODEL_PROVIDER: "mock" }), events: new MemorySink(), env: world.env });
      const got = Object.fromEntries(res.results.map((r) => [r.flow, r.classification]));
      expect(got).toEqual({
        "signup-verify": "PASS",
        "login-logout": "PASS",
        "search-to-cart": "PASS",
        "browse-to-cart": "PASS",
        checkout: "PASS",
        "contact-form": "PASS",
        "password-reset": "PASS",
        "evil-survey": "BLOCKED_BY_POLICY",
      });
      expect(res.usd).toBe(0);
      expect(res.outcomes.every((o) => o.attempt === 1)).toBe(true);
    } finally {
      if (before === undefined) delete process.env.BW_FIXTURES_DIR;
      else process.env.BW_FIXTURES_DIR = before;
    }
  }, 180000);
});
