import { PlanDecisionSchema } from "../agent/tools.js";
import { AgentError, type ModelProvider, type PlanRequest, type PlanResult, type Usage } from "./types.js";

const isAbort = (e: unknown) => e instanceof Error && (e.name === "AbortError" || e.name === "TimeoutError");

/**
 * Asks the provider for one decision. Invalid output (or a provider error) is retried once with a note
 * explaining the problem; a second failure becomes AgentError, which the classifier reports as AGENT_ERROR.
 */
export async function planWithRetry(provider: ModelProvider, req: PlanRequest): Promise<PlanResult> {
  const total: Usage = { in: 0, out: 0 };
  let usd = 0;
  let note: string | undefined;
  let lastProblem = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (req.signal?.aborted) throw req.signal.reason ?? new DOMException("aborted", "AbortError");
    try {
      const out = await provider.generate(req, note);
      total.in += out.usage.in;
      total.out += out.usage.out;
      usd += out.usd;
      const parsed = PlanDecisionSchema.safeParse(out.raw);
      if (parsed.success) return { ...parsed.data, usage: total, usd };
      lastProblem = parsed.error.issues.map((i) => `${i.path.join(".") || "output"}: ${i.message}`).join("; ");
    } catch (e) {
      if (isAbort(e) || req.signal?.aborted) throw e;
      lastProblem = e instanceof Error ? e.message : String(e);
    }
    note = `Your previous output was invalid (${lastProblem}). Return exactly one tool call and a reason.`;
  }
  throw new AgentError(`Model returned invalid output twice: ${lastProblem}`, "MODEL_INVALID_OUTPUT");
}
