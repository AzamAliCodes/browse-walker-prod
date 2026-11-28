import type { Locator, Page } from "playwright";
import type { FlowContext } from "../browser/session.js";
import type { BuiltSnapshot } from "../browser/snapshot.js";
import type { Config, ExpectSpec, FlowSpec } from "../config.js";
import { AgentError, type PlanRequest, type TrailEntry } from "../model/types.js";
import type { Planner } from "../model/index.js";
import { Budget } from "../policy/budget.js";
import type { ElementFacts, PolicyEngine } from "../policy/types.js";
import type { EventSink } from "../trace/events.js";
import type { ToolCall } from "./tools.js";
import type { Vault } from "./vault.js";
import { checkData } from "./data.js";

export const ACTION_TIMEOUT_MS = 10_000;

export type FlowStatus = "PASS" | "FAIL" | "GAVE_UP" | "BLOCKED" | "AGENT_ERROR" | "KILLED";

export interface ExpectResult {
  expect: ExpectSpec;
  ok: boolean;
  detail: string;
}

export interface FlowOutcome {
  flow: string;
  attempt: number;
  status: FlowStatus;
  /** Step at which the flow ended or failed. */
  step: number;
  /** One line describing what went wrong (or "all expectations met"). */
  symptom: string;
  usd: number;
  tokens: { in: number; out: number };
  ms: number;
  trail: TrailEntry[];
  expects: ExpectResult[];
  /** Requests the network guard aborted during this attempt. */
  blockedRequests: string[];
  /** URL of the active page when the attempt ended. */
  url: string;
  /** The model's summary of a finished task (the `done` summary). */
  summary?: string;
  /** Data the model returned with `done`, already checked against the schema when one was given. */
  data?: Record<string, unknown>;
  /** Paths relative to traces/<run-id>/, set when tracing is on. */
  finalScreenshot?: string;
  traceZip?: string;
}

export interface RunFlowOptions {
  runId: string;
  attempt: number;
  flow: FlowSpec;
  config: Config;
  ctx: FlowContext;
  planner: Planner;
  policy: PolicyEngine;
  vault: Vault;
  events: EventSink;
  signal?: AbortSignal;
  blockedRequests?: string[];
  /** Allow the model to type raw text (task --free-text). Off for flows. */
  freeText?: boolean;
  /** JSON Schema the data returned with `done` must satisfy (tasks). Invalid data goes back to the model once. */
  dataSchema?: Record<string, unknown>;
  /** Called after each executed step; returns the screenshot file name if one was saved. */
  screenshot?: (step: number, page: Page) => Promise<string | undefined>;
}

const pageUrl = (ctx: FlowContext) => {
  try {
    return ctx.page.url();
  } catch {
    return "";
  }
};

/** A sleep the kill switch can cut short. */
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    if (signal?.aborted) return r();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      r();
    }
    signal?.addEventListener("abort", done, { once: true });
  });

/** Waits for the page to settle after an action: load, then a short quiet network window (covers POST plus redirect). */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("domcontentloaded", { timeout: ACTION_TIMEOUT_MS }).catch(() => undefined);
  await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => undefined);
}

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

/** Pages whose current origin belongs to the named site. The site's own tab may have navigated elsewhere. */
export function pagesForSite(ctx: FlowContext, config: Config, site: string): Page[] {
  const origin = config.sites.find((s) => s.name === site)?.origin;
  if (!origin) return [];
  const o = new URL(origin).origin;
  return ctx.context.pages().filter((p) => originOf(p.url()) === o);
}

/** Evaluates expect assertions deterministically in code, on any open page of the named site. */
export async function evaluateExpects(ctx: FlowContext, config: Config, flow: FlowSpec, vault: Vault): Promise<ExpectResult[]> {
  const out: ExpectResult[] = [];
  for (const e of flow.expect) {
    const pages = pagesForSite(ctx, config, e.site);
    if (!pages.length) {
      out.push({ expect: e, ok: false, detail: `no open page on ${e.site}` });
      continue;
    }
    if ("text_visible" in e) {
      const text = vault.interpolate(e.text_visible);
      let ok = false;
      for (const p of pages) {
        ok = await p.getByText(text).first().isVisible().catch(() => false);
        if (ok) break;
      }
      out.push({ expect: e, ok, detail: ok ? `text "${e.text_visible}" visible on ${e.site}` : `text "${e.text_visible}" not visible on ${e.site}` });
    } else {
      const re = new RegExp(e.url_matches);
      const hit = pages.find((p) => re.test(p.url()));
      out.push({
        expect: e,
        ok: !!hit,
        detail: hit ? `url ${hit.url()} matches ${e.url_matches}` : `no ${e.site} url matches ${e.url_matches} (have ${pages.map((p) => p.url()).join(", ")})`,
      });
    }
  }
  return out;
}

async function elementFacts(ctx: FlowContext, ref: string): Promise<ElementFacts> {
  const info = ctx.refInfo(ref);
  const loc = await ctx.resolve(ref);
  const dom = await loc
    .evaluate((el) => {
      const attrs: Record<string, string> = {};
      for (const a of ["name", "id", "autocomplete", "type", "aria-label", "placeholder"]) {
        const v = el.getAttribute(a);
        if (v) attrs[a] = v.toLowerCase();
      }
      const anyEl = el as HTMLElement & { href?: string; form?: HTMLFormElement | null; labels?: NodeListOf<HTMLLabelElement> };
      const label = anyEl.labels?.[0]?.textContent;
      if (label) attrs.label = label.toLowerCase();
      const form = anyEl.form ?? el.closest("form");
      return {
        href: el instanceof HTMLAnchorElement ? el.href : undefined,
        formAction: form ? form.action : undefined,
        attrs,
      };
    })
    .catch(() => ({ href: undefined, formAction: undefined, attrs: {} as Record<string, string> }));
  return { ...info, absoluteHref: dom.href, formAction: dom.formAction, attributes: dom.attrs };
}

/** Facts about the focused element, for press Enter: its form's action and default submit button label. */
async function focusedFacts(page: Page): Promise<ElementFacts | undefined> {
  const f = await page
    .evaluate(() => {
      const el = document.activeElement as (HTMLElement & { form?: HTMLFormElement | null }) | null;
      if (!el || el === document.body) return undefined;
      const form = el.form ?? el.closest("form");
      const submit = form?.querySelector<HTMLElement>('button:not([type]), button[type="submit"], input[type="submit"]');
      const label = submit ? (submit instanceof HTMLInputElement ? submit.value : submit.innerText).trim() : undefined;
      return {
        role: el.tagName.toLowerCase(),
        name: (el.getAttribute("aria-label") ?? el.getAttribute("name") ?? "").toLowerCase(),
        formAction: form ? form.action : undefined,
        submitLabel: label,
      };
    })
    .catch(() => undefined);
  return f ? { ref: "(focused)", nth: 0, ...f } : undefined;
}

const targetOf = (a: ToolCall, facts?: ElementFacts): string | undefined => {
  if (facts) return `${facts.role} "${facts.name}"`;
  if (a.tool === "goto") return a.url;
  if (a.tool === "switch_site") return a.site;
  return undefined;
};

/** How often the same action may run before it is refused as a repeat. */
const MAX_REPEATS = 2;
/** Actions the repeat guard watches. Waiting, extracting and key presses are legitimately repeated. */
const REPEATABLE = new Set(["goto", "click", "fill", "type", "select"]);

/** Actions whose effect must be visible in the next snapshot (URL or page content). */
const MUST_CHANGE = new Set(["goto", "click", "fill", "type", "select"]);

interface ActResult {
  result: string;
  extracted?: string;
  /** Set when the action verified itself, e.g. a fill whose field now holds the value. */
  verified?: string;
}

/** How much of a page's text one read_more returns. */
export const READ_CHUNK_CHARS = 3000;

/** Where read_more is in the current page, so each call returns the next part. Reset when the page or its text changes. */
interface ReadCursor {
  url: string;
  length: number;
  offset: number;
  /** Number of the part returned last, from 1. */
  part: number;
}

async function act(o: RunFlowOptions, a: ToolCall, loc: Locator | undefined, cursor: { current?: ReadCursor }): Promise<ActResult> {
  const { ctx, vault } = o;
  const page = ctx.page;
  switch (a.tool) {
    case "goto":
      await page.goto(a.url, { timeout: ACTION_TIMEOUT_MS, waitUntil: "domcontentloaded" });
      await settle(page);
      return { result: "ok" };
    case "go_back": {
      // goBack() returns null both when there is no history and when the earlier entry has no network response (the
      // browser's blank page), so the outcome is judged by where the tab ended up.
      const from = page.url();
      await page.goBack({ timeout: ACTION_TIMEOUT_MS, waitUntil: "domcontentloaded" });
      // The first page of a fresh tab has the browser's blank page behind it. That is not a page of the site: undo it.
      if (page.url().startsWith("about:")) {
        await page.goForward({ timeout: ACTION_TIMEOUT_MS, waitUntil: "domcontentloaded" }).catch(() => undefined);
        throw new Error("there is no earlier page to go back to");
      }
      if (page.url() === from) throw new Error("there is no earlier page to go back to");
      await settle(page);
      return { result: "ok" };
    }
    case "scroll": {
      await page.evaluate((to) => {
        const h = window.innerHeight * 0.9;
        if (to === "top") window.scrollTo(0, 0);
        else if (to === "bottom") window.scrollTo(0, document.documentElement.scrollHeight);
        else window.scrollBy(0, to === "down" ? h : -h);
      }, a.to);
      // Pages that load more content on scroll need a moment.
      await page.waitForTimeout(500);
      await settle(page);
      return { result: "ok" };
    }
    case "read_more": {
      const text = ((await page.evaluate(() => document.body.innerText)) ?? "").replace(/\n{3,}/g, "\n\n").trim();
      const url = page.url();
      const c = cursor.current;
      const continuing = !!c && c.url === url && c.length === text.length;
      const start = continuing ? c.offset : 0;
      const part = continuing ? c.part + 1 : 1;
      let end = Math.min(start + READ_CHUNK_CHARS, text.length);
      // End a part at a space or line break, so a word is never cut in two between parts.
      if (end < text.length) {
        const cut = Math.max(text.lastIndexOf(" ", end), text.lastIndexOf("\n", end));
        if (cut > start + READ_CHUNK_CHARS * 0.7) end = cut + 1;
      }
      const chunk = text.slice(start, end);
      const last = end >= text.length;
      cursor.current = { url, length: text.length, offset: last ? 0 : end, part: last ? 0 : part };
      const note = last ? "(end of page; the next read_more starts again from the top)" : `(part ${part}; call read_more for the next part)`;
      return { result: "ok", extracted: `${chunk}\n${note}` };
    }
    case "click":
      await loc!.click({ timeout: ACTION_TIMEOUT_MS });
      await settle(page);
      return { result: "ok" };
    case "fill": {
      const value = vault.resolve(a.value);
      await loc!.fill(value, { timeout: ACTION_TIMEOUT_MS });
      // A field that already held the value changes nothing on the page, so read it back instead.
      const now = await loc!.inputValue({ timeout: ACTION_TIMEOUT_MS }).catch(() => undefined);
      return now === value ? { result: "ok", verified: "field holds the value" } : { result: "ok" };
    }
    case "type": {
      await loc!.fill(a.text, { timeout: ACTION_TIMEOUT_MS });
      const now = await loc!.inputValue({ timeout: ACTION_TIMEOUT_MS }).catch(() => undefined);
      return now === a.text ? { result: "ok", verified: "field holds the text" } : { result: "ok" };
    }
    case "select":
      await loc!.selectOption(a.option, { timeout: ACTION_TIMEOUT_MS });
      await settle(page);
      return { result: "ok" };
    case "press":
      await page.keyboard.press(a.key);
      await settle(page);
      return { result: "ok" };
    case "switch_site":
      await ctx.switchSite(a.site);
      await settle(ctx.page);
      return { result: "ok" };
    case "wait_for": {
      const deadline = Date.now() + a.timeout * 1000;
      for (;;) {
        if (o.signal?.aborted) throw new Error("killed");
        const visible = a.text
          ? await page.getByText(a.text).first().isVisible().catch(() => false)
          : loc
            ? await loc.isVisible().catch(() => false)
            : false;
        if (visible) return { result: "ok" };
        if (Date.now() >= deadline) throw new Error(`"${a.text ?? a.ref}" did not appear within ${a.timeout}s`);
        await sleep(Math.min(2000, Math.max(0, deadline - Date.now())), o.signal);
        if (o.signal?.aborted) throw new Error("killed");
        // Pages like a webmail inbox do not update by themselves; reload to see new content.
        if (a.text) await page.reload({ timeout: ACTION_TIMEOUT_MS, waitUntil: "domcontentloaded" }).catch(() => undefined);
      }
    }
    case "extract": {
      if (loc) {
        const text = ((await loc.innerText({ timeout: ACTION_TIMEOUT_MS })) ?? "").trim().slice(0, 500);
        return { result: "ok", extracted: text };
      }
      const words = (a.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const snap = await ctx.snapshot();
      const lines = snap.text.split("\n").filter((l) => words.some((w) => l.toLowerCase().includes(w))).slice(0, 5);
      return { result: "ok", extracted: lines.join("\n") || "(nothing matched)" };
    }
    case "done":
    case "give_up":
      return { result: "ok" };
  }
}

/** Runs one attempt of one flow: snapshot, plan, policy, act, verify, and expect when the model says done. */
export async function runFlow(o: RunFlowOptions): Promise<FlowOutcome> {
  const { flow, ctx, planner, policy, vault, events, config } = o;
  const started = Date.now();
  const budget = new Budget({
    steps: config.budgets.steps_per_flow,
    seconds: config.budgets.seconds_per_flow,
    usd: config.budgets.usd_per_flow,
  });
  const trail: TrailEntry[] = [];
  let dataRetried = false;
  const readCursor: { current?: ReadCursor } = {};
  const repeats = new Map<string, { count: number; snap: string }>();
  const tokens = { in: 0, out: 0 };
  let lastError: string | undefined;
  const blocked = o.blockedRequests ?? [];

  const finish = (status: FlowStatus, step: number, symptom: string, expects: ExpectResult[] = []): FlowOutcome => ({
    flow: flow.id,
    attempt: o.attempt,
    status,
    step,
    symptom,
    usd: budget.usd,
    tokens,
    ms: Date.now() - started,
    trail,
    expects,
    blockedRequests: blocked,
    url: pageUrl(ctx),
  });
  const killed = (step: number) => finish("KILLED", step, "kill switch triggered");

  events.emit({ type: "flow_start", flow: flow.id, attempt: o.attempt, goal: flow.goal, start: flow.start });
  try {
    await ctx.switchSite(flow.start);
    await settle(ctx.page);
  } catch (e) {
    if (o.signal?.aborted) return killed(0);
    return finish("FAIL", 0, `could not open start site ${flow.start}: ${(e as Error).message}`);
  }
  let snap: BuiltSnapshot = await ctx.snapshot();

  for (;;) {
    if (o.signal?.aborted) return killed(budget.stepsUsed);
    const over = budget.exceeded();
    if (over) return finish("AGENT_ERROR", budget.stepsUsed, `budget: ${over}`);
    budget.step();
    const step = budget.stepsUsed;
    const site = ctx.site ?? flow.start;
    events.emit({ type: "snapshot", flow: flow.id, step, attempt: o.attempt, url: ctx.page.url(), refs: snap.refs.length, chars: snap.text.length, truncated: snap.truncated });

    const req: PlanRequest = {
      flowId: flow.id,
      step,
      goal: flow.goal,
      criteria: flow.expect.map((e) => ("text_visible" in e ? `text "${e.text_visible}" visible on ${e.site}` : `${e.site} url matches ${e.url_matches}`)),
      history: trail.slice(-3),
      trail,
      snapshot: snap.text,
      site,
      sites: config.sites.map((s) => ({ name: s.name, origin: s.origin })),
      vaultKeys: vault.keys(),
      dataSchema: o.dataSchema,
      freeText: o.freeText,
      error: lastError,
      signal: o.signal,
    };

    let plan;
    try {
      plan = await planner.plan(req);
    } catch (e) {
      if (o.signal?.aborted) return killed(step);
      return finish("AGENT_ERROR", step, e instanceof AgentError ? e.message : `model error: ${(e as Error).message}`);
    }
    budget.spend(plan.usd);
    tokens.in += plan.usage.in;
    tokens.out += plan.usage.out;
    // The kill may have landed while the model was answering: do not log or act on that answer.
    if (o.signal?.aborted) return killed(step);
    const action = plan.action;
    events.emit({ type: "plan", flow: flow.id, step, attempt: o.attempt, tool: action.tool, args: argsOf(action), reason: plan.reason, tokens: plan.usage, usd: plan.usd });
    const overAfterPlan = budget.exceeded();
    if (overAfterPlan && overAfterPlan.startsWith("spend")) return finish("AGENT_ERROR", step, `budget: ${overAfterPlan}`);
    if (o.signal?.aborted) return killed(step);

    if (action.tool === "give_up") {
      trail.push({ reason: plan.reason, step, tool: "give_up", args: argsOf(action), ok: true });
      return finish("GAVE_UP", step, action.reason);
    }
    if (action.tool === "done") {
      const expects = await evaluateExpects(ctx, config, flow, vault);
      for (const r of expects) events.emit({ type: "expect", flow: flow.id, step, attempt: o.attempt, ok: r.ok, detail: r.detail });
      // Returned data must satisfy the schema. The model gets one chance to fix it; after that the task fails.
      if (action.status === "pass" && o.dataSchema) {
        const problem = checkData(o.dataSchema, action.data);
        if (problem) {
          if (!dataRetried) {
            dataRetried = true;
            lastError = `done was refused: ${problem}. Call done again with data that matches the schema.`;
            trail.push({ reason: plan.reason, step, tool: "done", args: argsOf(action), ok: false, error: lastError });
            events.emit({ type: "tool_call", flow: flow.id, step, attempt: o.attempt, tool: "done", args: argsOf(action), reason: plan.reason, result: `error: ${lastError}` });
            continue;
          }
          trail.push({ reason: plan.reason, step, tool: "done", args: argsOf(action), ok: false, error: problem });
          return finish("FAIL", step, `returned data does not match the schema: ${problem}`, expects);
        }
      }
      trail.push({ reason: plan.reason, step, tool: "done", args: argsOf(action), ok: true });
      const failed = expects.filter((r) => !r.ok);
      if (!failed.length && action.status === "pass") {
        const out = finish("PASS", step, flow.expect.length ? "all expectations met" : action.summary, expects);
        out.summary = action.summary;
        if (action.data) out.data = action.data;
        return out;
      }
      const why = failed.length ? `expect failed: ${failed.map((f) => f.detail).join("; ")}` : `agent reported failure: ${action.summary}`;
      return finish("FAIL", step, why, expects);
    }

    // Gather facts about the target element for the policy engine. A stale ref is an error for the model, not a crash.
    let facts: ElementFacts | undefined;
    let loc: Locator | undefined;
    const ref = "ref" in action ? action.ref : undefined;
    if (ref) {
      try {
        facts = await elementFacts(ctx, ref);
        loc = await ctx.resolve(ref);
      } catch (e) {
        lastError = (e as Error).message;
        trail.push({ reason: plan.reason, step, tool: action.tool, args: argsOf(action), ok: false, error: lastError });
        events.emit({ type: "tool_call", flow: flow.id, step, attempt: o.attempt, tool: action.tool, args: argsOf(action), reason: plan.reason, result: `error: ${lastError}` });
        continue;
      }
    } else if (action.tool === "press" && action.key === "Enter") {
      facts = await focusedFacts(ctx.page);
    }

    const currentUrl = ctx.page.url();
    const verdict = policy.check(action, {
      flow,
      sites: config.sites,
      currentSite: config.sites.find((s) => originOf(s.origin) === originOf(currentUrl)),
      pageUrl: currentUrl,
      snapshot: snap.text,
      element: facts,
      freeText: o.freeText,
      fillScope: action.tool === "fill" ? vault.scopeOf(action.value) : undefined,
    });
    const target = action.tool === "press" ? undefined : targetOf(action, facts);
    events.emit({ type: "policy", flow: flow.id, step, attempt: o.attempt, tool: action.tool, args: argsOf(action), target, policy: verdict.verdict, rule: verdict.rule, reason: verdict.message, ...(verdict.finding ? { finding: verdict.finding } : {}) });
    if (verdict.verdict === "deny") {
      lastError = `Denied by policy (${verdict.rule}): ${verdict.message}`;
      trail.push({ reason: plan.reason, step, tool: action.tool, args: argsOf(action), target, ok: false, error: lastError });
      if (verdict.stopFlow) return finish("BLOCKED", step, lastError);
      continue;
    }

    // A person does not repeat an action that already ran twice with nothing changing. goto is judged by address alone
    // (a "Not found" page is a changed page, so it would otherwise never count); other actions repeat only while the page
    // text is the same as the last time, so pressing the same button after the page changed is still allowed.
    if (REPEATABLE.has(action.tool)) {
      const key = `${action.tool}|${action.tool === "goto" ? action.url : `${target ?? ""}|${"value" in action ? action.value : "text" in action ? action.text : "option" in action ? action.option : ""}|${currentUrl}`}`;
      const seen = repeats.get(key);
      if (seen && seen.count >= MAX_REPEATS && (action.tool === "goto" || seen.snap === snap.text)) {
        lastError = `You already did this ${seen.count} times (${action.tool} ${target ?? argsOf(action).url}) and the page did not move you forward. Choose something different: follow a link or button on the page instead of repeating it.`;
        trail.push({ reason: plan.reason, step, tool: action.tool, args: argsOf(action), target, ok: false, error: lastError });
        events.emit({ type: "tool_call", flow: flow.id, step, attempt: o.attempt, tool: action.tool, args: argsOf(action), target, reason: plan.reason, policy: "allow", result: `error: ${lastError}` });
        continue;
      }
      repeats.set(key, { count: (seen?.count ?? 0) + 1, snap: snap.text });
    }

    if (o.signal?.aborted) return killed(step);
    const before = { url: currentUrl, text: snap.text };
    const t0 = Date.now();
    let ok = true;
    let result = "ok";
    let extracted: string | undefined;
    let selfVerified: string | undefined;
    try {
      const r = await act(o, action, loc, readCursor);
      result = r.result;
      extracted = r.extracted;
      selfVerified = r.verified;
    } catch (e) {
      if (o.signal?.aborted) return killed(step);
      ok = false;
      result = `error: ${(e as Error).message.split("\n")[0]}`;
    }
    ctx.invalidate();
    const ms = Date.now() - t0;
    if (o.signal?.aborted) return killed(step);

    try {
      snap = await ctx.snapshot();
    } catch (e) {
      if (o.signal?.aborted) return killed(step);
      return finish("AGENT_ERROR", step, `could not snapshot the page: ${(e as Error).message}`);
    }
    // A kill can land while the snapshot is taken; nothing about this step is logged after it.
    if (o.signal?.aborted) return killed(step);

    let verify: string;
    const after = ctx.page.url();
    if (!ok) verify = "action failed";
    else if (after !== before.url) verify = `url changed to ${new URL(after).pathname}`;
    else if (snap.text !== before.text) verify = "page content changed";
    else if (selfVerified) verify = selfVerified;
    else if (MUST_CHANGE.has(action.tool)) {
      ok = false;
      verify = "no visible change";
      result = "error: the action had no visible effect";
    } else verify = "no change required";
    events.emit({ type: "verify", flow: flow.id, step, attempt: o.attempt, tool: action.tool, verify, result: ok ? "ok" : "failed" });

    const screenshot = o.screenshot ? await o.screenshot(step, ctx.page).catch(() => undefined) : undefined;
    if (o.signal?.aborted) return killed(step);
    events.emit({
      type: "tool_call", flow: flow.id, step, attempt: o.attempt, tool: action.tool, args: argsOf(action), target, reason: plan.reason,
      policy: "allow", result, verify, ms, tokens: plan.usage, usd: plan.usd, screenshot,
    });

    lastError = ok ? undefined : `${action.tool} failed: ${result.replace(/^error: /, "")}`;
    trail.push({ reason: plan.reason, step, tool: action.tool, args: argsOf(action), target, ok, error: ok ? undefined : lastError, result: extracted });
  }
}

function argsOf(a: ToolCall): Record<string, unknown> {
  const { tool: _tool, ...rest } = a;
  void _tool;
  return rest;
}
