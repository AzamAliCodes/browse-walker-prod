#!/usr/bin/env node
// `npm run secrets`: scans every tracked file and the whole git history for credential patterns.
// A lightweight stand-in for gitleaks. Exit 1 on any hit.
import { execFileSync } from "node:child_process";

const PATTERNS = [
  ["Anthropic API key", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI API key", /\bsk-(proj-)?[A-Za-z0-9]{32,}/],
  ["GitHub token", /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["Private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  // A filled-in key in an env file; obvious placeholders (your-..., change-me, example) are fine.
  ["Filled-in .env secret", /^(ANTHROPIC_API_KEY|OPENAI_API_KEY|GITHUB_TOKEN)=(?!\s*$)(?!.*(your-|change-me|example|placeholder|<)).+/m],
];

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
const hits = [];

const tracked = git("ls-files").split("\n").filter(Boolean);
if (tracked.some((f) => f === ".env" || f.endsWith("/.env"))) hits.push(["tracked file", ".env is tracked by git"]);

for (const file of tracked) {
  if (/\.(png|jpe?g|zip|ico|woff2?)$/i.test(file) || file === "package-lock.json") continue;
  let text;
  try {
    text = git("show", `HEAD:${file}`);
  } catch {
    continue;
  }
  for (const [name, re] of PATTERNS) if (re.test(text)) hits.push([name, file]);
}

// Every added line in history, so a secret committed and later removed is still caught.
const history = git("log", "-p", "--all", "--no-color", "--unified=0");
for (const line of history.split("\n")) {
  if (!line.startsWith("+") || line.startsWith("+++")) continue;
  for (const [name, re] of PATTERNS) if (re.test(line.slice(1))) hits.push([name, `history: ${line.slice(0, 80)}`]);
}

if (hits.length) {
  for (const [name, where] of hits) console.log(`FOUND ${name}: ${where}`);
  process.exit(1);
}
console.log(`No secrets found in ${tracked.length} tracked files or in git history (${PATTERNS.length} patterns).`);
