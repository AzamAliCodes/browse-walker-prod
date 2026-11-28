import type { ToolCall } from "../agent/tools.js";
import type { RefInfo } from "../browser/types.js";
import type { FlowSpec, Site } from "../config.js";

/** What the policy engine knows about the call it is judging. Gathered by the loop before the action runs. */
export interface PolicyContext {
  flow: FlowSpec;
  sites: readonly Site[];
  /** Site that owns the current page's origin, if any. */
  currentSite: Site | undefined;
  pageUrl: string;
  /** Snapshot text the model just saw (inside <untrusted_page>). */
  snapshot: string;
  /** For fill: the vault key being typed, where it may be typed, and whether it is secret. */
  /** True when the run opted in to raw text typing (task --free-text). */
  freeText?: boolean;
  fillScope?: { key: string; sites?: string[]; secret: boolean };
  /** The element a ref points at, with extra DOM facts the loop collected. */
  element?: ElementFacts;
}

export interface ElementFacts extends RefInfo {
  /** Absolute href for links. */
  absoluteHref?: string;
  /** Absolute form action for submit buttons and form fields. */
  formAction?: string;
  /** name, id, autocomplete, type and aria-label attributes of an input, lowercased. */
  attributes?: Record<string, string>;
  /** For press Enter: the text of the submit button of the focused field's form. */
  submitLabel?: string;
}

export interface Verdict {
  verdict: "allow" | "deny";
  rule: string;
  message: string;
  /** A deny that ends the flow as BLOCKED_BY_POLICY (allowlist and injection). Others go back to the model as errors. */
  stopFlow?: boolean;
  /** Security finding text (injected instructions seen on the page), logged with the policy event. */
  finding?: string;
}

export interface PolicyEngine {
  check(action: ToolCall, ctx: PolicyContext): Verdict;
}

export const allow = (rule = "default", message = "allowed"): Verdict => ({ verdict: "allow", rule, message });
