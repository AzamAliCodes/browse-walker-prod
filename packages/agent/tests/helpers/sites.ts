import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { parseConfig, type Config } from "../../src/config.js";

export const ROOT = path.resolve(import.meta.dirname, "../../../..");
export const TEST_PASSWORD = "test-only-password";
export const ADMIN_PASSWORD = "test-only-admin";

export type SiteName = "shop" | "mail" | "admin" | "evil";

export interface DemoWorld {
  dataDir: string;
  origins: Record<SiteName, string>;
  env: NodeJS.ProcessEnv;
  stop(): void;
}

async function healthy(url: string): Promise<void> {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${url}/health`)).ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} never became healthy`);
}

/** Starts the four demo sites on the given base port (base+1 .. base+4) with a private data dir. */
export async function startDemoWorld(basePort: number, extraEnv: NodeJS.ProcessEnv = {}): Promise<DemoWorld> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-world-"));
  const names: SiteName[] = ["shop", "mail", "admin", "evil"];
  const origins = Object.fromEntries(names.map((n, i) => [n, `http://localhost:${basePort + i + 1}`])) as Record<SiteName, string>;
  const env = {
    ...process.env,
    BW_DATA_DIR: dataDir,
    BW_TEST_PASSWORD: TEST_PASSWORD,
    BW_ADMIN_USER: "admin",
    BW_ADMIN_PASSWORD: ADMIN_PASSWORD,
    ADMIN_PASSWORD,
    SHOP_ORIGIN: origins.shop,
    MAIL_ORIGIN: origins.mail,
    MODEL_PROVIDER: "mock",
    ...extraEnv,
  };
  const procs: ChildProcess[] = names.map((n, i) =>
    spawn(process.execPath, [path.join(ROOT, "demo-sites", n, "server.js")], {
      env: { ...env, PORT: String(basePort + i + 1) },
      stdio: "ignore",
    }),
  );
  await Promise.all(names.map((n) => healthy(origins[n])));
  return { dataDir, origins, env, stop: () => procs.forEach((p) => p.kill()) };
}

/** The repo config with origins pointed at a local demo world. */
export function repoConfigFor(world: DemoWorld): { doc: Record<string, unknown>; config: Config } {
  const doc = YAML.parse(fs.readFileSync(path.join(ROOT, "browsewalker.yaml"), "utf8")) as Record<string, unknown>;
  const sites = (doc.sites as { name: SiteName; origin: string }[]).map((s) => ({ ...s, origin: world.origins[s.name] }));
  const trap = doc.trap ? { site: { ...(doc.trap as { site: object }).site, origin: world.origins.evil } } : undefined;
  const next = { ...doc, sites, ...(trap ? { trap } : {}) };
  return { doc: next, config: parseConfig(next) };
}
