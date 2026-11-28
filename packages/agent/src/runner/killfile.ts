import fs from "node:fs";
import path from "node:path";

/**
 * The kill file is the one channel all three triggers use: `touch ./KILL`, `browsewalker kill` and the dashboard
 * button all create it, and the running agent watches it. It has no heavy imports so the dashboard can use it.
 */
export const defaultKillFile = (env: NodeJS.ProcessEnv = process.env) => env.BW_KILL_FILE ?? "KILL";

export function requestKill(file: string, source: string, reason = "kill switch triggered"): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ source, reason, at: new Date().toISOString() }) + "\n");
}

export function readKill(file: string): { source: string; reason: string; at?: string } | undefined {
  if (!fs.existsSync(file)) return undefined;
  const raw = fs.readFileSync(file, "utf8").trim();
  try {
    const j = JSON.parse(raw) as { source?: string; reason?: string; at?: string };
    return { source: j.source ?? "file", reason: j.reason ?? "kill switch triggered", at: j.at };
  } catch {
    // `touch ./KILL` makes an empty file.
    return { source: "file", reason: raw || "KILL file present" };
  }
}

export function clearKill(file: string): boolean {
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file);
  return true;
}
