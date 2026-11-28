import type { PlanDecision } from "../agent/tools.js";

export interface TrailEntry {
  step: number;
  tool: string;
  args: Record<string, unknown>;
  /** Human-readable target such as: link "Sign up" */
  target?: string;
  ok: boolean;
  error?: string;
  /** The model's own one-line reason for this step. It is how the model keeps notes: what it read on a page it has left. */
  reason?: string;
  /** Text returned by extract. */
  result?: string;
}

export interface PlanRequest {
  flowId: string;
  step: number;
  goal: string;
  criteria: string[];
  /** The last 3 steps, as sent to a live model. */
  history: TrailEntry[];
  /** Every step so far. Only the mock planner reads this. */
  trail?: TrailEntry[];
  /** Snapshot text, already wrapped in <untrusted_page>. */
  snapshot: string;
  site: string;
  sites: { name: string; origin: string }[];
  /** Names of the test-data keys the model may fill, as {{test.<key>}}. Never the values. */
  vaultKeys?: string[];
  /** JSON Schema the data returned with `done` must satisfy (task --schema). Shown to the model. */
  dataSchema?: Record<string, unknown>;
  /** True when the run allows the `type` tool (raw text into ordinary fields). */
  freeText?: boolean;
  /** Set when the previous action was denied or failed. */
  error?: string;
  signal?: AbortSignal;
}

export interface Usage {
  in: number;
  out: number;
}

export interface RawPlan {
  raw: unknown;
  usage: Usage;
  usd: number;
}

export interface ModelProvider {
  readonly name: string;
  /** Returns unvalidated output. Validation and the single retry happen in planWithRetry. */
  generate(req: PlanRequest, retryNote?: string): Promise<RawPlan>;
}

export interface PlanResult extends PlanDecision {
  usage: Usage;
  usd: number;
}

/** Counts as AGENT_ERROR in the classifier. */
export class AgentError extends Error {
  constructor(
    message: string,
    readonly code: "MODEL_INVALID_OUTPUT" | "MODEL_ERROR" | "BUDGET" | "TIMEOUT" = "MODEL_ERROR",
  ) {
    super(message);
    this.name = "AgentError";
  }
}
