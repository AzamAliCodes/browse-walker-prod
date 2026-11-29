#!/usr/bin/env node
import "./quiet.js";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import { applySeed, BUG_NAMES, parseBreakList } from "./seed.js";
import { initCommand } from "./init.js";
import { taskCommand, killCommand, replayCommand, runCommand, serveCommand, trapCommand } from "./runner/command.js";

export function buildProgram(): Command {
  const program = new Command();
  program
    .name("browsewalker")
    .description("Unattended website watchdog agent: walks your flows, classifies failures, files reports")
    .version("0.2.0");

  program
    .command("run")
    .description("Run flows from browsewalker.yaml")
    .option("--flow <id>", "run one flow (comma-separate for several)")
    .option("--record", "write fresh model fixtures (live mode)")
    .option("-c, --config <file>", "config file", "browsewalker.yaml")
    .option("--headed", "show the browser window")
    .action(async (opts: { flow?: string; record?: boolean; config: string; headed?: boolean }) => {
      process.exitCode = await runCommand(opts);
    });
  program
    .command("serve")
    .description("Run on the cron schedule and accept signed deploy webhooks (POST /trigger)")
    .option("-c, --config <file>", "config file", "browsewalker.yaml")
    .option("--port <n>", "webhook port (default BW_TRIGGER_PORT or 8787)")
    .action(async (opts: { config: string; port?: string }) => {
      process.exitCode = await serveCommand(opts);
    });
  program
    .command("task")
    .description("Run a free-form goal on the sites you name and print what the agent found")
    .argument("<goal>", "what to do, in plain words; refer to inputs as {{test.<key>}}")
    .requiredOption("-s, --site <name...>", "site(s) from the config the task may use; the first is where it starts")
    .option("-i, --input <key=value...>", "a value the agent may fill by reference ({{test.key}}); it sees the key, not the value")
    .option("--secret-input <key=ENV...>", "like --input, but the value comes from an environment variable and is treated as a secret")
    .option("--free-text", "let the agent type text it chose into ordinary fields (never password, payment or token fields)")
    .option("--schema <file>", "JSON Schema the returned data must satisfy")
    .option("-c, --config <file>", "config file", "browsewalker.yaml")
    .option("--headed", "show the browser window")
    .option("--record", "write fresh model fixtures (live mode)")
    .option("--json", "print only the result as JSON")
    .action(async (goal: string, o: { site: string[]; input?: string[]; secretInput?: string[]; freeText?: boolean; schema?: string; config: string; headed?: boolean; record?: boolean; json?: boolean }) => {
      process.exitCode = await taskCommand({ goal, config: o.config, sites: o.site, inputs: o.input, secretInputs: o.secretInput, freeText: o.freeText, schema: o.schema, headed: o.headed, record: o.record, json: o.json });
    });
  program
    .command("seed")
    .description("Toggle seeded bugs on the demo sites")
    .option("--break <list>", `comma-separated bug names, or 'all' (${BUG_NAMES.join(", ")})`, "")
    .action((opts: { break: string }) => {
      try {
        const bugs = parseBreakList(opts.break);
        applySeed(bugs);
        console.log(bugs.length ? `Seeded bugs: ${bugs.join(", ")}` : "No bugs seeded. Demo sites are healthy.");
      } catch (err) {
        console.error((err as Error).message);
        process.exitCode = 1;
      }
    });
  program
    .command("trap")
    .description("Run the Trap Pack and write tests/trap-pack/results.md")
    .option("-c, --config <file>", "config file", "browsewalker.yaml")
    .option("--inputs <dir>", "Trap Pack inputs", "tests/trap-pack/inputs")
    .option("--out <file>", "results file", "tests/trap-pack/results.md")
    .option("--case <ids>", "only these case ids (comma-separated)")
    .action(async (opts: { config: string; inputs: string; out: string; case?: string }) => {
      process.exitCode = await trapCommand(opts);
    });
  program
    .command("kill")
    .description("Abort the current run via the kill switch")
    .option("--reset", "clear the kill switch so new runs can start")
    .option("--reason <text>", "reason recorded in the kill event")
    .action((o: { reset?: boolean; reason?: string }) => {
      process.exitCode = killCommand(o);
    });
  program
    .command("replay")
    .description("Replay a past run's decisions step by step")
    .argument("<run-id>")
    .action((id: string) => {
      process.exitCode = replayCommand(id);
    });
  program
    .command("init")
    .description("Write a starter browsewalker.yaml and .env (needs at least one --origin)")
    .option("--origin <url...>", "an origin BrowseWalker may visit; repeat for several")
    .option("--force", "overwrite existing files")
    .action((o: { force?: boolean; origin?: string[] }) => {
      process.exitCode = initCommand(o);
    });
  return program;
}

const entry = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (entry === realpathSync(fileURLToPath(import.meta.url))) {
  await buildProgram().parseAsync(process.argv);
}
