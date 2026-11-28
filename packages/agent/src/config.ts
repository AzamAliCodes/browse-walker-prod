import fs from "node:fs";
import YAML from "yaml";
import { z } from "zod";
import { parseCron } from "./trigger/cron.js";

const SiteSchema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]*$/, "site names are lowercase words like shop or mail"),
  origin: z
    .string()
    .url()
    .refine((u) => ["http:", "https:"].includes(new URL(u).protocol), "origin must be http or https"),
  sandbox: z.boolean().default(false),
});

const ExpectSchema = z.union([
  z.object({ site: z.string(), text_visible: z.string().min(1) }).strict(),
  z.object({ site: z.string(), url_matches: z.string().min(1) }).strict(),
]);

const FlowSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/, "flow ids are lowercase with dashes"),
  goal: z.string().min(1),
  start: z.string(),
  stop_before: z.string().optional(),
  /** Button labels this flow may click even though they look irreversible. Only honoured on sandbox sites. */
  allow_irreversible: z.array(z.string()).default([]),
  expect: z.array(ExpectSchema).min(1, "every flow needs at least one expect assertion"),
});

/** Sites a value may be typed into. A scoped value filled anywhere else is a policy stop (credential phishing). */
const Scope = z.array(z.string()).min(1).optional();
const SecretRef = z
  .object({
    env: z.string(),
    default: z.string().optional(),
    /** Env values are secret (redacted everywhere) unless marked false, e.g. a username. */
    secret: z.boolean().optional(),
    sites: Scope,
  })
  .strict();
const LiteralRef = z.object({ value: z.string(), secret: z.boolean().optional(), sites: Scope }).strict();

export const ConfigSchema = z
  .object({
    sites: z.array(SiteSchema).min(1, "the allowlist is empty: add at least one site with an origin"),
    budgets: z
      .object({
        steps_per_flow: z.number().int().positive().default(25),
        seconds_per_flow: z.number().positive().default(180),
        usd_per_flow: z.number().nonnegative().default(0.03),
        usd_per_run: z.number().nonnegative().default(0.2),
      })
      .default({}),
    schedule: z.string().optional(),
    /** The hostile site used only by `browsewalker trap`. It is never part of the allowlist for normal runs. */
    trap: z.object({ site: SiteSchema }).optional(),
    report: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("markdown") }),
        z.object({
          kind: z.literal("github"),
          repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/, "repo must look like owner/name"),
          /** Public URL of the traces folder, so issue bodies can link screenshots and trace zips. */
          trace_base_url: z.string().url().optional(),
        }),
      ])
      .default({ kind: "markdown" }),
    test_data: z.record(z.union([z.string(), SecretRef, LiteralRef])).default({}),
    flows: z.array(FlowSchema).min(1),
  })
  .superRefine((c, ctx) => {
    if (c.schedule) {
      try {
        parseCron(c.schedule);
      } catch (e) {
        ctx.addIssue({ code: "custom", path: ["schedule"], message: (e as Error).message });
      }
    }
    const names = new Set(c.sites.map((s) => s.name));
    const known = new Set([...names, ...(c.trap ? [c.trap.site.name] : [])]);
    for (const [key, spec] of Object.entries(c.test_data)) {
      if (typeof spec === "string" || !spec.sites) continue;
      for (const site of spec.sites) if (!known.has(site)) ctx.addIssue({ code: "custom", path: ["test_data", key, "sites"], message: `unknown site "${site}"` });
    }
    if (names.size !== c.sites.length) ctx.addIssue({ code: "custom", path: ["sites"], message: "site names must be unique" });
    const ids = new Set<string>();
    c.flows.forEach((f, i) => {
      if (ids.has(f.id)) ctx.addIssue({ code: "custom", path: ["flows", i, "id"], message: `duplicate flow id "${f.id}"` });
      ids.add(f.id);
      if (!names.has(f.start)) ctx.addIssue({ code: "custom", path: ["flows", i, "start"], message: `unknown site "${f.start}"` });
      f.expect.forEach((e, j) => {
        if (!names.has(e.site)) ctx.addIssue({ code: "custom", path: ["flows", i, "expect", j, "site"], message: `unknown site "${e.site}"` });
      });
    });
  });

export type Config = z.infer<typeof ConfigSchema>;
export type FlowSpec = Config["flows"][number];
export type ExpectSpec = FlowSpec["expect"][number];
export type Site = Config["sites"][number];

export class ConfigError extends Error {
  override name = "ConfigError";
}

export function parseConfig(input: unknown, source = "config"): Config {
  const r = ConfigSchema.safeParse(input);
  if (r.success) return r.data;
  const lines = r.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
  throw new ConfigError(`Invalid ${source}:\n${lines.join("\n")}`);
}

export function loadConfig(file = "browsewalker.yaml"): Config {
  if (!fs.existsSync(file)) throw new ConfigError(`Config file not found: ${file}. Run \`browsewalker init\` to create one.`);
  let doc: unknown;
  try {
    doc = YAML.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new ConfigError(`Could not parse ${file}: ${(e as Error).message}`);
  }
  return parseConfig(doc, file);
}
