import { ClaudeCodeProvider, CLAUDE_CODE_DEFAULT_MODEL, resolveClaudeBin } from "./claude-code.js";
import { createLiveProvider } from "./live.js";
import { MockProvider, RecordingProvider } from "./mock.js";
import { planWithRetry } from "./retry.js";
import type { ModelProvider, PlanRequest, PlanResult } from "./types.js";

export * from "./types.js";
export { MockProvider, RecordingProvider } from "./mock.js";
export { planWithRetry } from "./retry.js";
export { costUsd } from "./pricing.js";

export type ProviderKind = "anthropic" | "openai" | "claude-code" | "mock";

export function providerKind(env = process.env): ProviderKind {
  const v = (env.MODEL_PROVIDER ?? "mock").toLowerCase();
  if (v === "anthropic" || v === "openai" || v === "claude-code" || v === "mock") return v;
  throw new Error(`MODEL_PROVIDER must be anthropic, openai, claude-code or mock (got "${env.MODEL_PROVIDER}")`);
}

export function createProvider(opts: { record?: boolean } = {}, env = process.env): ModelProvider {
  const kind = providerKind(env);
  if (kind === "mock") {
    if (opts.record) throw new Error("--record needs a live provider: set MODEL_PROVIDER=anthropic, openai or claude-code");
    return new MockProvider();
  }
  const live = kind === "claude-code" ? new ClaudeCodeProvider(env.MODEL_NAME || CLAUDE_CODE_DEFAULT_MODEL, resolveClaudeBin(env)) : createLiveProvider(kind, env);
  return opts.record ? new RecordingProvider(live) : live;
}

export interface Planner {
  readonly name: string;
  plan(req: PlanRequest): Promise<PlanResult>;
}

export function createPlanner(opts: { record?: boolean } = {}, env = process.env): Planner {
  const provider = createProvider(opts, env);
  return { name: provider.name, plan: (req) => planWithRetry(provider, req) };
}
