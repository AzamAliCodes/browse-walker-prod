import fs from "node:fs";
import path from "node:path";

/** Where the agent writes traces, the kill file and the SQLite history. Same env names as the agent. */
export const tracesDir = () => path.resolve(process.env.BW_TRACES_DIR ?? path.join(process.cwd(), "..", "traces"));
export const killFile = () => path.resolve(process.env.BW_KILL_FILE ?? path.join(process.cwd(), "..", "KILL"));
export const dbFile = () => path.resolve(process.env.BW_DB ?? path.join(process.cwd(), "..", "browsewalker.sqlite"));

/** The run whose run.jsonl changed most recently, or undefined when there are none. */
export function latestRun(dir = tracesDir()): string | undefined {
  if (!fs.existsSync(dir)) return undefined;
  let best: { id: string; t: number } | undefined;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!d.isDirectory() || !/^r_[0-9a-f]+$/.test(d.name)) continue;
    const f = path.join(dir, d.name, "run.jsonl");
    if (!fs.existsSync(f)) continue;
    const t = fs.statSync(f).mtimeMs;
    if (!best || t > best.t) best = { id: d.name, t };
  }
  return best?.id;
}

/** Reads complete lines added since offset. A partial last line is left for the next read. */
export function readNewLines(file: string, offset: number): { lines: string[]; offset: number } {
  if (!fs.existsSync(file)) return { lines: [], offset };
  const size = fs.statSync(file).size;
  if (size < offset) offset = 0; // truncated or replaced
  if (size === offset) return { lines: [], offset };
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    const text = buf.toString("utf8");
    const end = text.lastIndexOf("\n");
    if (end < 0) return { lines: [], offset };
    const lines = text.slice(0, end).split("\n").filter((l) => l.trim());
    return { lines, offset: offset + Buffer.byteLength(text.slice(0, end + 1)) };
  } finally {
    fs.closeSync(fd);
  }
}

/** Resolves a screenshot path like r_abc123/login-logout/a1/step-003.png inside the traces dir, or undefined. */
export function screenshotPath(rel: string, dir = tracesDir()): string | undefined {
  if (!/^r_[0-9a-f]+\/[a-z0-9-]+\/a\d+\/[a-z0-9-]+\.png$/.test(rel)) return undefined;
  const full = path.resolve(dir, rel);
  if (!full.startsWith(path.resolve(dir) + path.sep)) return undefined;
  return fs.existsSync(full) ? full : undefined;
}
