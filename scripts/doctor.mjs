#!/usr/bin/env node
// `make doctor` / `npm run doctor`: checks Node, Docker, the ports and .env before a first run.
// Exit 0 when nothing blocks a run; warnings do not fail it.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTS = { 3000: "dashboard", 4001: "shop", 4002: "mail", 4003: "admin", 4004: "evil", 8787: "webhook" };
const PLACEHOLDERS = /^change-me/;
let failed = 0;
let warned = 0;

const ok = (m) => console.log(`  ok    ${m}`);
const warn = (m) => (warned++, console.log(`  warn  ${m}`));
const fail = (m) => (failed++, console.log(`  FAIL  ${m}`));
const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 }).trim();
  } catch {
    return undefined;
  }
};

console.log("BrowseWalker doctor\n");

console.log("Node");
const [major, minor] = process.versions.node.split(".").map(Number);
if (major > 22 || (major === 22 && minor >= 13)) ok(`node ${process.versions.node}`);
else fail(`node ${process.versions.node}; BrowseWalker needs Node 22.13 or newer (node:sqlite)`);

console.log("Docker");
const docker = run("docker", ["--version"]);
if (!docker) fail("docker is not installed or not on PATH");
else {
  ok(docker);
  const server = run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  if (server) ok(`docker daemon running (server ${server})`);
  else fail("docker daemon is not running; start Docker Desktop or the docker service");
  const compose = run("docker", ["compose", "version", "--short"]);
  if (compose) ok(`docker compose ${compose}`);
  else fail("docker compose plugin missing");
  if (compose) {
    const valid = run("docker", ["compose", "-f", path.join(root, "docker-compose.yml"), "config", "-q"]);
    if (valid !== undefined) ok("docker-compose.yml is valid");
    else fail("docker compose config failed; run it to see the error");
  }
}

console.log("Ports");
// Ports this compose project already publishes. `docker compose ps --format json` prints one object per line
// (or one array, depending on the Compose version).
const psJson = run("docker", ["compose", "-f", path.join(root, "docker-compose.yml"), "ps", "--format", "json"]) ?? "";
const containers = psJson.startsWith("[") ? JSON.parse(psJson) : psJson.split("\n").filter(Boolean).map((l) => JSON.parse(l));
const ours = new Set(containers.flatMap((c) => (c.Publishers ?? []).map((p) => String(p.PublishedPort))));
const free = (port) =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
for (const [port, name] of Object.entries(PORTS)) {
  if (await free(Number(port))) ok(`${port} free (${name})`);
  else if (ours.has(port)) ok(`${port} in use by this compose project (${name})`);
  else fail(`${port} is in use by another program; BrowseWalker's ${name} needs it`);
}

console.log(".env");
const parse = (f) =>
  Object.fromEntries(
    fs.readFileSync(f, "utf8").split(/\r?\n/).filter((l) => /^\s*[A-Z0-9_]+\s*=/.test(l)).map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
    }),
  );
const example = path.join(root, ".env.example");
const envFile = path.join(root, ".env");
if (!fs.existsSync(envFile)) warn("no .env; copy .env.example to .env (mock mode works without it, but test passwords stay placeholders)");
else {
  const want = parse(example);
  const have = parse(envFile);
  const missing = Object.keys(want).filter((k) => !(k in have));
  if (missing.length) warn(`.env is missing ${missing.join(", ")} (see .env.example)`);
  else ok(".env has every key from .env.example");
  const placeholders = Object.entries(have).filter(([, v]) => PLACEHOLDERS.test(v)).map(([k]) => k);
  if (placeholders.length) warn(`still placeholders: ${placeholders.join(", ")}`);
  const provider = (have.MODEL_PROVIDER || "mock").toLowerCase();
  if (!["mock", "anthropic", "openai"].includes(provider)) fail(`MODEL_PROVIDER=${provider}; use mock, anthropic or openai`);
  else if (provider === "anthropic" && !have.ANTHROPIC_API_KEY) fail("MODEL_PROVIDER=anthropic but ANTHROPIC_API_KEY is empty");
  else if (provider === "openai" && !have.OPENAI_API_KEY) fail("MODEL_PROVIDER=openai but OPENAI_API_KEY is empty");
  else ok(`MODEL_PROVIDER=${provider}${provider === "mock" ? " (free, offline)" : ""}`);
  if (have.BW_WEBHOOK_SECRET && PLACEHOLDERS.test(have.BW_WEBHOOK_SECRET)) warn("BW_WEBHOOK_SECRET is the placeholder, so the deploy webhook stays off");
}
const kill = path.join(root, "traces", "KILL");
if (fs.existsSync(kill) || fs.existsSync(path.join(root, "KILL"))) warn("the kill switch is engaged; runs refuse to start until `browsewalker kill --reset`");

console.log(`\n${failed ? `${failed} problem(s) to fix` : "Ready"}${warned ? `, ${warned} warning(s)` : ""}.`);
process.exit(failed ? 1 : 0);
