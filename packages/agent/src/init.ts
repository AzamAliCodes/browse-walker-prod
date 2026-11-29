import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { ConfigError, parseConfig } from "./config.js";

export const STARTER_ENV = `# mock is free and offline. Other values: anthropic, openai
MODEL_PROVIDER=mock
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
MODEL_NAME=
GITHUB_TOKEN=
BW_TEST_PASSWORD=change-me-test-password
BW_WEBHOOK_SECRET=change-me-webhook-secret
BW_TRIGGER_PORT=8787
`;

/** A site name from an origin: lowercase word, unique within the config ("localhost-3001", "shop-example-com"). */
function siteName(origin: string, taken: Set<string>): string {
  const u = new URL(origin);
  let base = `${u.hostname}${u.port ? `-${u.port}` : ""}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!/^[a-z]/.test(base)) base = `site-${base}`;
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  taken.add(name);
  return name;
}

/** The starter config for the given origins. Validated before anything is written. */
export function starterConfig(origins: string[]): string {
  const taken = new Set<string>();
  const sites = origins.map((o) => ({ name: siteName(o, taken), origin: o.replace(/\/$/, ""), sandbox: false }));
  const first = sites[0]?.name ?? "app";
  const header = [
    "# BrowseWalker config. Only the origins under sites: can ever be reached.",
    "# Set sandbox: true only for test environments; irreversible clicks are never allowed elsewhere.",
  ].join("\n");
  const body = YAML.stringify({
    sites,
    budgets: { steps_per_flow: 25, seconds_per_flow: 180, usd_per_flow: 0.03, usd_per_run: 0.2 },
    schedule: "*/30 * * * *",
    report: { kind: "markdown" },
    test_data: { user_email: "tester@example.com", password: { env: "BW_TEST_PASSWORD", sites: [first] } },
    flows: [
      {
        id: "login-logout",
        goal: "Log in with the test user, confirm the account page, then log out.",
        start: first,
        expect: [{ site: first, text_visible: "Log in" }],
      },
    ],
  });
  return `${header}\n${body}`;
}

export interface InitOptions {
  dir?: string;
  force?: boolean;
  /** Origins BrowseWalker may visit. At least one is required: the allowlist is never guessed. */
  origin?: string[];
}

/**
 * `browsewalker init --origin <url> [--origin <url>...]`: writes a starter browsewalker.yaml and .env.
 * Refuses (exit 2, nothing written) without an origin or with an invalid one. Never overwrites without --force.
 */
export function initCommand(opts: InitOptions, log: (s: string) => void = console.log, err: (s: string) => void = console.error): number {
  const origins = (opts.origin ?? []).map((o) => o.trim()).filter(Boolean);
  if (!origins.length) {
    err("browsewalker init: the allowlist is empty. Pass --origin <url> for each site BrowseWalker may visit, e.g. --origin http://localhost:3001");
    return 2;
  }
  let config: string;
  try {
    config = starterConfig(origins);
    parseConfig(YAML.parse(config));
  } catch (e) {
    err(`browsewalker init: ${e instanceof ConfigError ? e.message : (e as Error).message}`);
    return 2;
  }
  const dir = path.resolve(opts.dir ?? ".");
  let wrote = 0;
  for (const [name, body] of [["browsewalker.yaml", config], [".env", STARTER_ENV]] as const) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && !opts.force) {
      log(`skip ${name}: already exists (use --force to overwrite)`);
      continue;
    }
    fs.writeFileSync(file, body);
    log(`wrote ${name}`);
    wrote++;
  }
  if (wrote) log("Next: describe your flows in browsewalker.yaml, put secrets in .env, then run `browsewalker run`.");
  return 0;
}
