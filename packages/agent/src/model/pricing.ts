/**
 * USD per million tokens, used for the per-flow and per-run spend budgets.
 * Anthropic rows are first-party list prices as of November 2026 (Haiku 5.5: prompts up to 100K tokens).
 * OpenAI rows are assumptions, not checked against a current price list.
 * Override with BW_PRICE_IN and BW_PRICE_OUT for any model.
 */
const TABLE: Record<string, { in: number; out: number }> = {
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  "gpt-4o-mini": { in: 0.15, out: 0.6 },
  "gpt-4.1-mini": { in: 0.4, out: 1.6 },
};
/** Unknown models are priced like Opus so budgets err on the safe side. */
const FALLBACK = { in: 4, out: 20 };

export function costUsd(model: string, usage: { in: number; out: number }, env = process.env): number {
  const p = TABLE[model] ?? FALLBACK;
  const pin = env.BW_PRICE_IN ? Number(env.BW_PRICE_IN) : p.in;
  const pout = env.BW_PRICE_OUT ? Number(env.BW_PRICE_OUT) : p.out;
  return (usage.in * pin + usage.out * pout) / 1_000_000;
}
