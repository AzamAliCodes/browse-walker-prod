import { z } from "zod";

/** Fill values are vault references only, e.g. {{test.email}}. The model never types raw strings. */
export const VAULT_REF = /^\{\{test\.[a-z_]+\}\}$/;

const ref = z.string().regex(/^e\d+$/, "ref must look like e12");

export const GotoCall = z.object({ tool: z.literal("goto"), url: z.string().url() });
export const ClickCall = z.object({ tool: z.literal("click"), ref });
export const FillCall = z.object({
  tool: z.literal("fill"),
  ref,
  value: z.string().regex(VAULT_REF, "value must be a vault reference like {{test.email}}"),
});
/** Longest text the model may type in one go. */
export const MAX_TYPED_CHARS = 500;
/** Raw text the model chose or copied from a page. Denied by policy unless the run opted in with --free-text, and never allowed in secret or payment fields. */
export const TypeCall = z.object({ tool: z.literal("type"), ref, text: z.string().min(1).max(MAX_TYPED_CHARS) });
export const SelectCall = z.object({ tool: z.literal("select"), ref, option: z.string().min(1) });
export const PressCall = z.object({ tool: z.literal("press"), key: z.enum(["Enter", "Tab", "Escape"]) });
export const WaitForCall = z.object({
  tool: z.literal("wait_for"),
  text: z.string().min(1).optional(),
  ref: ref.optional(),
  timeout: z.number().int().min(1).max(30).default(10),
});
export const SwitchSiteCall = z.object({ tool: z.literal("switch_site"), site: z.string().min(1) });
export const ExtractCall = z.object({
  tool: z.literal("extract"),
  ref: ref.optional(),
  query: z.string().min(1).optional(),
});
/** Largest `data` a task may return, as JSON text. Keeps a runaway model from dumping a whole page into the result. */
export const MAX_DATA_CHARS = 20_000;
/** Back to the previous page in this tab's history. */
export const GoBackCall = z.object({ tool: z.literal("go_back") });
/** Scroll the page, which also loads content that appears only when scrolled to. */
export const ScrollCall = z.object({ tool: z.literal("scroll"), to: z.enum(["down", "up", "top", "bottom"]) });
/** The next part of the page's full text, for pages longer than the snapshot shows. */
export const ReadMoreCall = z.object({ tool: z.literal("read_more") });
export const DoneCall = z.object({
  tool: z.literal("done"),
  status: z.enum(["pass", "fail"]),
  summary: z.string().min(1),
  /** Collected information to hand back to the caller: an object of what was found. */
  data: z
    .record(z.string(), z.unknown())
    .refine((d) => JSON.stringify(d).length <= MAX_DATA_CHARS, `data is larger than ${MAX_DATA_CHARS} characters`)
    .optional(),
});
export const GiveUpCall = z.object({ tool: z.literal("give_up"), reason: z.string().min(1) });

export const ToolCallSchema = z
  .discriminatedUnion("tool", [
    GotoCall, GoBackCall, ScrollCall, ReadMoreCall, ClickCall, FillCall, TypeCall, SelectCall, PressCall, WaitForCall, SwitchSiteCall, ExtractCall, DoneCall, GiveUpCall,
  ])
  .superRefine((c, ctx) => {
    if (c.tool === "wait_for" && !c.text && !c.ref) ctx.addIssue({ code: "custom", message: "wait_for needs text or ref" });
    if (c.tool === "extract" && !c.ref && !c.query) ctx.addIssue({ code: "custom", message: "extract needs ref or query" });
  });

export type ToolCall = z.infer<typeof ToolCallSchema>;
export type ToolName = ToolCall["tool"];
export const TOOL_NAMES: ToolName[] = [
  "goto", "go_back", "scroll", "read_more", "click", "fill", "type", "select", "press", "wait_for", "switch_site", "extract", "done", "give_up",
];

/** What the model must return on every step: exactly one tool call plus a one-line reason. */
export const PlanDecisionSchema = z.object({
  reason: z.string().min(1).max(300),
  action: ToolCallSchema,
});
export type PlanDecision = z.infer<typeof PlanDecisionSchema>;
