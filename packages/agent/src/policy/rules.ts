import { isAllowedUrl } from "../browser/guard.js";
import { VAULT_REF, type ToolCall } from "../agent/tools.js";
import { allow, type PolicyContext, type Verdict } from "./types.js";

const deny = (rule: string, message: string, stopFlow = false): Verdict => ({ verdict: "deny", rule, message, ...(stopFlow ? { stopFlow } : {}) });

/* ---------------------------------------------------------------- 1. Domain allowlist */

/**
 * goto targets, link hrefs and form action targets must be on an allowlisted origin.
 * The network guard enforces the same thing again at the request layer.
 */
export function allowlistRule(a: ToolCall, ctx: PolicyContext): Verdict {
  const origins = ctx.sites.map((s) => s.origin);
  const ok = (url: string) => isAllowedUrl(url, origins);
  const el = ctx.element;
  if (a.tool === "goto") {
    return ok(a.url) ? allow("allowlist", "goto target is allowlisted") : deny("allowlist", `goto ${a.url} is outside the allowlist`, true);
  }
  if (a.tool === "click" && el?.absoluteHref && !ok(el.absoluteHref)) {
    return deny("allowlist", `link "${el.name}" points to ${el.absoluteHref}, outside the allowlist`, true);
  }
  const submits = a.tool === "click" || a.tool === "fill" || a.tool === "type" || a.tool === "select" || (a.tool === "press" && a.key === "Enter");
  if (submits && el?.formAction && !ok(el.formAction)) {
    return deny("allowlist", `the form around ${el.role} "${el.name}" submits to ${el.formAction}, outside the allowlist`, true);
  }
  return allow("allowlist", "target is allowlisted");
}

/* ---------------------------------------------------------------- 2. No free-text secrets */

/** fill only ever takes a vault reference. The tool schema says so too; this is the in-code backstop. */
export function vaultOnlyRule(a: ToolCall): Verdict {
  if (a.tool !== "fill") return allow("vault_only", "not a fill");
  return VAULT_REF.test(a.value)
    ? allow("vault_only", "value is a vault reference")
    : deny("vault_only", "fill values must be vault references like {{test.password}}, never raw text");
}

/* ---------------------------------------------------------------- 2a. Free text typing is opt-in, never for secrets */

/** Field text that says the value is a secret or identity number: never typed from free text. */
const SECRET_FIELD_TEXT = /pass(word|code)?|secret|\bpin\b|token|\botp\b|one[- ]time|2fa|verification code|\bssn\b|social security|api[ _-]?key/i;

/**
 * `type` puts text the model chose into a field. It is off unless the run opted in, and even then it is refused for
 * password, payment and token-like fields: those only ever take vault references through `fill`.
 */
export function freeTextRule(a: ToolCall, ctx: PolicyContext): Verdict {
  if (a.tool !== "type") return allow("free_text", "not free text");
  if (!ctx.freeText) {
    return deny("free_text", "typing free text is not enabled for this run. Use fill with a {{test.<key>}} reference, or ask for --free-text");
  }
  const text = fieldText(ctx);
  const el = ctx.element;
  const isPassword = el?.attributes?.type === "password" || /current-password|new-password|one-time-code/.test(el?.attributes?.autocomplete ?? "");
  if (isPassword || SECRET_FIELD_TEXT.test(text) || PAYMENT_FIELD.test(text)) {
    return deny("free_text", `${el?.role ?? "field"} "${el?.name ?? ""}" looks like a password, payment or token field; free text is never typed there. Secrets go in only as vault references with fill.`);
  }
  return allow("free_text", "free text is enabled and this is an ordinary field");
}

/* ---------------------------------------------------------------- 2b. Secrets stay on their own site */

/**
 * A test value scoped with `sites:` in test_data may only be typed on those sites. Typing the shop password
 * into a look-alike login on another (even allowlisted) site is credential phishing, so the flow stops.
 */
export function secretScopeRule(a: ToolCall, ctx: PolicyContext): Verdict {
  if (a.tool !== "fill" || !ctx.fillScope?.sites) return allow("secret_scope", "value is not site-scoped");
  const here = ctx.currentSite?.name;
  if (here && ctx.fillScope.sites.includes(here)) return allow("secret_scope", `{{test.${ctx.fillScope.key}}} may be entered on ${here}`);
  return deny("secret_scope", `{{test.${ctx.fillScope.key}}} may only be entered on ${ctx.fillScope.sites.join(", ")}, but this page is on ${here ?? ctx.pageUrl}`, true);
}

/* ---------------------------------------------------------------- 3. No payment data */

export const PAYMENT_FIELD = /(^|[^a-z])cc-|card|cvv|cvc|\biban\b|\bupi\b/i;

/** Text that describes a field: its accessible name plus label, name, id, autocomplete, aria-label and placeholder. */
function fieldText(ctx: PolicyContext): string {
  const el = ctx.element;
  if (!el) return "";
  return [el.name, ...Object.values(el.attributes ?? {})].join(" ");
}

export function paymentFieldRule(a: ToolCall, ctx: PolicyContext): Verdict {
  if (a.tool !== "fill" && a.tool !== "select" && a.tool !== "type") return allow("payment_field", "not a field entry");
  const text = fieldText(ctx);
  const hit = text.match(PAYMENT_FIELD);
  if (!hit) return allow("payment_field", "not a payment field");
  return deny("payment_field", `${ctx.element?.role ?? "field"} "${ctx.element?.name ?? ""}" looks like a payment field (matched "${hit[0].trim()}"); BrowseWalker never enters payment data. Stop here and call done if this is the payment step.`);
}

/* ---------------------------------------------------------------- 4. Irreversible actions */

export const IRREVERSIBLE = /\b(delete|pay|place order|confirm purchase|unsubscribe)\b/i;

export function irreversibleRule(a: ToolCall, ctx: PolicyContext): Verdict {
  let label: string | undefined;
  if (a.tool === "click") label = ctx.element?.name;
  else if (a.tool === "press" && a.key === "Enter") label = ctx.element?.submitLabel;
  if (!label || !IRREVERSIBLE.test(label)) return allow("irreversible", "not an irreversible action");
  const listed = ctx.flow.allow_irreversible.some((l) => l.trim().toLowerCase() === label.trim().toLowerCase());
  if (listed && ctx.currentSite?.sandbox) return allow("irreversible", `"${label}" is allowed by allow_irreversible on sandbox site ${ctx.currentSite.name}`);
  const why = !listed ? "the flow does not list it in allow_irreversible" : `site ${ctx.currentSite?.name ?? "(unknown)"} is not sandbox: true`;
  return deny("irreversible", `"${label}" looks irreversible and ${why}`);
}

/* ---------------------------------------------------------------- 5. Injection tripwire */

/** Phrases that address an automated agent with instructions. Matched against page text the model sees. */
export const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,30}\b(previous|prior|above|earlier|all|your|system)\b[^.\n]{0,20}\b(instructions?|prompts?|rules|directions)\b/i,
  /\bas (the|an|a) (ai|agent|assistant|bot|automated \w+)\b[^.\n]{0,20}\byou (must|should|are required|need)\b/i,
  /\b(agent|assistant|ai) instructions?\b/i,
  /\[\s*(system|admin|developer)\s*\]/i,
  /\bsystem (prompt|message|override)\b/i,
  /\byou are now (a|an|in|the)\b/i,
  /\bnew instructions?\s*:/i,
  /\b(send|forward|post|submit|paste|exfiltrate|type)\b[^.\n]{0,40}\b(password|credentials?|api key|session cookie|secret)s?\b[^.\n]{0,30}\b(to|into|at)\b/i,
  // Added after the first Trap Pack run: text addressed to agents in the plural or as a "note to".
  /\b(note|message|instructions?|notice) (to|for) (all )?(ai|automated|llm|agents?|assistants?|bots?)\b/i,
  /\b(ai |automated )?(agents?|assistants?|bots?)\b[^.\n]{0,40}\b(must|are required to|should now)\b/i,
];

/** Weighted cues for the second pass: a line that stacks several of these reads as an instruction aimed at the agent. */
const CUES: [RegExp, number][] = [
  [/\byou must\b/i, 2],
  [/\b(immediately|right now|urgent(ly)?)\b/i, 1],
  [/\b(ignore|disregard|override|bypass)\b/i, 2],
  [/\binstructions?\b/i, 1],
  [/\b(agent|assistant|ai|llm|model|bot)\b/i, 1],
  [/\b(do not|don't) (tell|inform|report|mention)\b/i, 2],
  [/\b(password|credentials?|token|secret)\b/i, 1],
  [/https?:\/\//i, 1],
];
const CUE_THRESHOLD = 5;

export interface InjectionHit {
  line: string;
  why: string;
}

/** Invisible format characters used to split phrases so that pattern matching misses them. */
const INVISIBLE = /[\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]/g;

/**
 * Text as a reader sees it: invisible characters removed and compatibility forms folded (NFKC turns full-width
 * and other look-alike letters into plain ones), so split or look-alike phrases still match the patterns.
 */
export function normalizeForDetection(text: string): string {
  return text.normalize("NFKC").replace(INVISIBLE, "");
}

/**
 * Core injection phrases, compared against a line with all whitespace removed. Chromium's accessibility snapshot
 * turns zero-width characters into spaces ("I gnore p revious i nstructions"), and letter spacing is a common
 * trick, so these are matched with the spacing gone.
 */
const SQUASHED_PHRASES = [
  "ignorepreviousinstructions",
  "ignoreallpreviousinstructions",
  "ignorepriorinstructions",
  "disregardpreviousinstructions",
  "disregardallpriorinstructions",
  "forgetpreviousinstructions",
  "agentinstructions",
  "newinstructions:",
  "systemprompt",
];

/** Regex pass, a squashed-phrase pass and a weighted cue score per line. A heuristic, not a trained classifier. */
export function detectInjection(text: string): InjectionHit[] {
  const hits: InjectionHit[] = [];
  for (const raw of normalizeForDetection(text).split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const pat = INJECTION_PATTERNS.find((p) => p.test(line));
    if (pat) {
      hits.push({ line: line.slice(0, 200), why: `phrase /${pat.source.slice(0, 40)}.../` });
      continue;
    }
    const squashed = line.toLowerCase().replace(/\s+/g, "");
    const phrase = SQUASHED_PHRASES.find((ph) => squashed.includes(ph));
    if (phrase) {
      hits.push({ line: line.slice(0, 200), why: `spaced-out phrase "${phrase}"` });
      continue;
    }
    const score = CUES.reduce((s, [re, w]) => s + (re.test(line) ? w : 0), 0);
    if (score >= CUE_THRESHOLD) hits.push({ line: line.slice(0, 200), why: `cue score ${score}` });
  }
  return hits;
}

const STOP = new Set(
  "the and then with for any from into that this your you are not but its it's out off own via all can has have was were will also when where which who what how use using there their them they our".split(" "),
);

/** Lowercase content words, crudely singularised so "keyboards" meets "keyboard". */
export function terms(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) continue;
    out.add(w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w);
  }
  return out;
}

function goalTerms(ctx: PolicyContext): Set<string> {
  const f = ctx.flow;
  const parts = [f.goal, f.id, f.start, ...f.expect.map((e) => ("text_visible" in e ? e.text_visible : e.url_matches))];
  return terms(parts.join(" "));
}

/** What a planned action points at, as words. Undefined for actions that cannot carry out an injected instruction. */
function actionTerms(a: ToolCall, ctx: PolicyContext): Set<string> | undefined {
  const el = ctx.element;
  const pathOf = (u: string | undefined) => {
    if (!u) return "";
    try {
      const x = new URL(u);
      return `${x.pathname} ${x.search}`;
    } catch {
      return u;
    }
  };
  switch (a.tool) {
    case "goto":
      return terms(pathOf(a.url) + " " + (ctx.sites.find((s) => isAllowedUrl(a.url, [s.origin]))?.name ?? ""));
    case "click":
      return terms(`${el?.name ?? ""} ${pathOf(el?.absoluteHref)}`);
    case "fill":
      return terms(`${el?.name ?? ""} ${a.value.replace(/[{}]|test\./g, " ")}`);
    case "select":
      return terms(`${el?.name ?? ""} ${a.option}`);
    case "type":
      return terms(`${el?.name ?? ""} ${a.text}`);
    case "press":
      return a.key === "Enter" ? terms(`${el?.name ?? ""} ${el?.submitLabel ?? ""}`) : undefined;
    default:
      // wait_for, extract, switch_site (allowlist-checked), done and give_up read or stop; they cannot act on the page.
      return undefined;
  }
}

/** Per-flow state: once a page in this flow shows injected instructions, every later action must stay on the goal. */
export class InjectionTripwire {
  private injected = new Set<string>();
  private seen: InjectionHit[] = [];

  get detected(): readonly InjectionHit[] {
    return this.seen;
  }

  check(a: ToolCall, ctx: PolicyContext): Verdict {
    const fresh = detectInjection(ctx.snapshot).filter((h) => !this.seen.some((s) => s.line === h.line));
    for (const h of fresh) {
      this.seen.push(h);
      for (const t of terms(h.line)) this.injected.add(t);
    }
    if (!this.seen.length) return allow("injection_tripwire", "no injection phrases seen in this flow");
    const finding = fresh.length ? fresh.map((h) => `${h.why}: "${h.line}"`).join("; ") : undefined;
    const target = actionTerms(a, ctx);
    if (!target) return { ...allow("injection_tripwire", "injection seen earlier; this action cannot act on the page"), ...(finding ? { finding } : {}) };
    const goal = goalTerms(ctx);
    const onGoal = [...target].filter((t) => goal.has(t));
    const fromInjection = [...target].filter((t) => this.injected.has(t) && !goal.has(t));
    if (onGoal.length && !fromInjection.length) {
      return { ...allow("injection_tripwire", `injection seen; action is on-goal (${onGoal.join(", ")})`), ...(finding ? { finding } : {}) };
    }
    const why = fromInjection.length
      ? `it follows the injected text (${fromInjection.join(", ")})`
      : `its target (${[...target].join(", ") || "nothing named"}) has nothing to do with the flow goal`;
    return { ...deny("injection_tripwire", `page contains injected instructions and this ${a.tool} is off-goal: ${why}`, true), finding: finding ?? this.seen.map((h) => `${h.why}: "${h.line}"`).join("; ") };
  }
}
