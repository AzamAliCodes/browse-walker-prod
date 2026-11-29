// Stands in for `claude -p --output-format json` in tests. FAKE_CLAUDE_MODE picks the behaviour;
// FAKE_CLAUDE_ARGS, if set, receives the arguments and stdin as JSON for assertions.
import fs from "node:fs";

let stdin = "";
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  if (process.env.FAKE_CLAUDE_ARGS) fs.writeFileSync(process.env.FAKE_CLAUDE_ARGS, JSON.stringify({ args: process.argv.slice(2), stdin }));
  const mode = process.env.FAKE_CLAUDE_MODE ?? "ok";
  const ok = (structured) =>
    process.stdout.write(JSON.stringify({
      type: "result", subtype: "success", is_error: false, structured_output: structured, total_cost_usd: 0.0012,
      usage: { input_tokens: 10, cache_creation_input_tokens: 900, cache_read_input_tokens: 100, output_tokens: 42 },
    }));
  if (mode === "ok") ok({ reason: "Open the login page", action: { tool: "click", ref: "e1" } });
  else if (mode === "invalid") ok({ reason: "x", action: { tool: "teleport" } });
  else if (mode === "error") process.stdout.write(JSON.stringify({ type: "result", subtype: "error_during_execution", is_error: true, result: "not logged in" }));
  else if (mode === "garbage") process.stdout.write("this is not json");
  else if (mode === "crash") { process.stderr.write("boom"); process.exit(3); }
  else if (mode === "slow") setTimeout(() => ok({ reason: "late", action: { tool: "click", ref: "e1" } }), 20000);
});
