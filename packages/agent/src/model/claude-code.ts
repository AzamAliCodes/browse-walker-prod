import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { zodSchema } from "ai";
import { PlanDecisionSchema } from "../agent/tools.js";
import { buildUserPrompt, SYSTEM_PROMPT } from "../agent/prompt.js";
import type { ModelProvider, PlanRequest, RawPlan } from "./types.js";

/** Default model for the claude-code provider; MODEL_NAME overrides it. */
export const CLAUDE_CODE_DEFAULT_MODEL = "claude-sonnet-5-5";
/** One planning step should never take this long; the call is killed after it. */
export const CLAUDE_CODE_TIMEOUT_MS = 120_000;

/** The parts of `claude -p --output-format json` this provider reads. */
interface CliResult {
  is_error?: boolean;
  subtype?: string;
  result?: string;
  structured_output?: unknown;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
}

/**
 * Where the Claude Code CLI is. BW_CLAUDE_BIN wins. On Windows the npm shim (`claude.cmd`) cannot be spawned
 * without a shell, so look for the native `claude.exe` it launches, on PATH or in npm's global folder.
 */
export function resolveClaudeBin(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  if (env.BW_CLAUDE_BIN) return env.BW_CLAUDE_BIN;
  if (platform !== "win32") return "claude";
  const dirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter(Boolean);
  for (const d of dirs) {
    const exe = path.join(d, "claude.exe");
    if (fs.existsSync(exe)) return exe;
  }
  const npmGlobal = env.APPDATA ? path.join(env.APPDATA, "npm", "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe") : "";
  if (npmGlobal && fs.existsSync(npmGlobal)) return npmGlobal;
  return "claude";
}

/** CLI arguments: BrowseWalker's system prompt, no tools, structured output, no sessions, MCP servers or settings. */
export async function claudeCodeArgs(model: string): Promise<string[]> {
  const schema = await zodSchema(PlanDecisionSchema).jsonSchema;
  return [
    "-p",
    "--output-format", "json",
    "--model", model,
    "--system-prompt", SYSTEM_PROMPT,
    "--json-schema", JSON.stringify(schema),
    "--tools", "",
    "--no-session-persistence",
    "--strict-mcp-config",
    "--setting-sources", "",
  ];
}

/**
 * Plans through the Claude Code CLI in headless mode, using the user's existing Claude Code login.
 * No API key is involved. The prompt goes in on stdin; the decision comes back as structured output.
 */
export class ClaudeCodeProvider implements ModelProvider {
  readonly name: string;

  constructor(
    private readonly model = CLAUDE_CODE_DEFAULT_MODEL,
    private readonly bin = resolveClaudeBin(),
    private readonly timeoutMs = CLAUDE_CODE_TIMEOUT_MS,
    /** Arguments placed before the CLI flags; tests run `node fake-claude.mjs` this way. */
    private readonly prefixArgs: string[] = [],
  ) {
    this.name = `claude-code:${model}`;
  }

  async generate(req: PlanRequest, retryNote?: string): Promise<RawPlan> {
    const prompt = retryNote ? `${buildUserPrompt(req)}\n\n${retryNote}` : buildUserPrompt(req);
    const stdout = await this.run(await claudeCodeArgs(this.model), prompt, req.signal);
    let parsed: CliResult;
    try {
      parsed = JSON.parse(stdout) as CliResult;
    } catch {
      throw new Error(`claude CLI returned non-JSON output: ${stdout.slice(0, 200)}`);
    }
    if (parsed.is_error || parsed.subtype !== "success") {
      throw new Error(`claude CLI reported an error (${parsed.subtype ?? "unknown"}): ${String(parsed.result ?? "").slice(0, 200)}`);
    }
    const u = parsed.usage ?? {};
    return {
      raw: parsed.structured_output,
      usage: {
        in: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
        out: u.output_tokens ?? 0,
      },
      usd: parsed.total_cost_usd ?? 0,
    };
  }

  private run(args: string[], stdin: string, signal?: AbortSignal): Promise<string> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error("aborted"));
      const child = spawn(this.bin, [...this.prefixArgs, ...args], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      let out = "";
      let err = "";
      const timer = setTimeout(() => child.kill(), this.timeoutMs);
      const onAbort = () => child.kill();
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
      child.stderr.on("data", (c: Buffer) => (err += c.toString("utf8")));
      child.on("error", (e: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        reject(new Error(e.code === "ENOENT" ? `Claude Code CLI not found (${this.bin}). Install Claude Code or set BW_CLAUDE_BIN.` : e.message));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) return reject(new Error("aborted"));
        if (code !== 0 && !out.trim()) return reject(new Error(`claude CLI exited with code ${code}: ${err.trim().slice(0, 200)}`));
        resolve(out);
      });
      child.stdin.end(stdin);
    });
  }
}
