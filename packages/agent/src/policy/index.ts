import type { ToolCall } from "../agent/tools.js";
import { allowlistRule, freeTextRule, InjectionTripwire, irreversibleRule, paymentFieldRule, secretScopeRule, vaultOnlyRule } from "./rules.js";
import { allow, type PolicyContext, type PolicyEngine, type Verdict } from "./types.js";

export * from "./types.js";
export * from "./rules.js";
export { Budget, type BudgetLimits } from "./budget.js";

/** goto allowlist only. Kept for callers that want the bare rule. */
export function checkGoto(action: ToolCall, ctx: PolicyContext): Verdict {
  return action.tool === "goto" ? allowlistRule(action, ctx) : allow();
}

/**
 * The full engine for one flow attempt. Rules run in order and the first deny wins:
 * allowlist, vault-only fill, secret scope, payment fields, irreversible clicks, injection tripwire.
 * The tripwire always reads the page first, even when a later-listed rule denies, so injected text is never
 * missing from the findings. It keeps state, so create one engine per attempt.
 */
export function createPolicy(): PolicyEngine & { tripwire: InjectionTripwire } {
  const tripwire = new InjectionTripwire();
  const rules: ((a: ToolCall, c: PolicyContext) => Verdict)[] = [allowlistRule, vaultOnlyRule, freeTextRule, secretScopeRule, paymentFieldRule, irreversibleRule];
  return {
    tripwire,
    check(action, ctx) {
      const wire = tripwire.check(action, ctx);
      const finding = wire.finding;
      let last: Verdict = allow();
      for (const r of rules) {
        const v = r(action, ctx);
        if (v.verdict === "deny") return finding ? { ...v, finding } : v;
        last = v;
      }
      if (wire.verdict === "deny") return wire;
      if (tripwire.detected.length) last = wire;
      const rule = action.tool === "goto" || action.tool === "click" ? "allowlist" : last.rule;
      return { verdict: "allow", rule: finding ? "injection_tripwire" : rule, message: finding ? last.message : "all rules passed", ...(finding ? { finding } : {}) };
    },
  };
}
