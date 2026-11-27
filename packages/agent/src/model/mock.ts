import fs from "node:fs";
import path from "node:path";
import { PlanDecisionSchema, type PlanDecision } from "../agent/tools.js";
import { scriptedPlan } from "./scripted.js";
import type { ModelProvider, PlanRequest, RawPlan } from "./types.js";

export const defaultFixturesDir = (env = process.env) => env.BW_FIXTURES_DIR ?? path.resolve("fixtures", "llm");

export function fixturePath(dir: string, flow: string, step: number): string {
  return path.join(dir, flow, `${step}.json`);
}

/**
 * Offline provider. Replays fixtures/llm/<flow>/<step>.json when one exists for this flow and step,
 * otherwise falls back to the deterministic scripted planner so mock mode always works.
 */
export class MockProvider implements ModelProvider {
  readonly name = "mock";

  constructor(private readonly fixturesDir = defaultFixturesDir()) {}

  async generate(req: PlanRequest): Promise<RawPlan> {
    const file = fixturePath(this.fixturesDir, req.flowId, req.step);
    const raw: unknown = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : scriptedPlan(req);
    return { raw, usage: { in: 0, out: 0 }, usd: 0 };
  }
}

/** Wraps a live provider and writes every decision it makes as a fixture for later free replay. */
export class RecordingProvider implements ModelProvider {
  constructor(
    private readonly inner: ModelProvider,
    private readonly fixturesDir = defaultFixturesDir(),
  ) {}

  get name(): string {
    return `${this.inner.name}+record`;
  }

  async generate(req: PlanRequest, retryNote?: string): Promise<RawPlan> {
    const out = await this.inner.generate(req, retryNote);
    const parsed = PlanDecisionSchema.safeParse(out.raw);
    if (parsed.success) this.write(req, parsed.data);
    return out;
  }

  private write(req: PlanRequest, decision: PlanDecision): void {
    const file = fixturePath(this.fixturesDir, req.flowId, req.step);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(decision, null, 2));
  }
}
