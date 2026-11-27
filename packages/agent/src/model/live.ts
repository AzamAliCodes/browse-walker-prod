import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { generateText, Output, type LanguageModel } from "ai";
import { PlanDecisionSchema } from "../agent/tools.js";
import { buildUserPrompt, SYSTEM_PROMPT } from "../agent/prompt.js";
import { costUsd } from "./pricing.js";
import type { ModelProvider, PlanRequest, RawPlan } from "./types.js";

export const DEFAULT_MODELS = { anthropic: "claude-sonnet-5-5", openai: "gpt-4o-mini" } as const;

/** Live provider through the Vercel AI SDK. Anthropic and OpenAI share one code path. */
export class LiveProvider implements ModelProvider {
  readonly name: string;

  constructor(
    private readonly model: LanguageModel,
    private readonly modelId: string,
    kind: string,
  ) {
    this.name = `${kind}:${modelId}`;
  }

  async generate(req: PlanRequest, retryNote?: string): Promise<RawPlan> {
    const prompt = retryNote ? `${buildUserPrompt(req)}\n\n${retryNote}` : buildUserPrompt(req);
    const res = await generateText({
      model: this.model,
      system: SYSTEM_PROMPT,
      prompt,
      output: Output.object({ schema: PlanDecisionSchema }),
      abortSignal: req.signal,
      maxRetries: 1,
    });
    const usage = { in: res.usage.inputTokens ?? 0, out: res.usage.outputTokens ?? 0 };
    return { raw: res.output, usage, usd: costUsd(this.modelId, usage) };
  }
}

export function createLiveProvider(kind: "anthropic" | "openai", env = process.env): LiveProvider {
  const modelId = env.MODEL_NAME || DEFAULT_MODELS[kind];
  if (kind === "anthropic") {
    if (!env.ANTHROPIC_API_KEY) throw new Error("MODEL_PROVIDER=anthropic needs ANTHROPIC_API_KEY in .env");
    return new LiveProvider(createAnthropic({ apiKey: env.ANTHROPIC_API_KEY })(modelId), modelId, kind);
  }
  if (!env.OPENAI_API_KEY) throw new Error("MODEL_PROVIDER=openai needs OPENAI_API_KEY in .env");
  return new LiveProvider(createOpenAI({ apiKey: env.OPENAI_API_KEY })(modelId), modelId, kind);
}
