import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";
import { buildProgram } from "../src/cli.js";
import { parseConfig } from "../src/config.js";
import { initCommand } from "../src/init.js";

describe("cli", () => {
  it("lists all required commands", () => {
    const names = buildProgram().commands.map((c) => c.name());
    for (const n of ["run", "serve", "seed", "trap", "kill", "replay", "init"]) expect(names).toContain(n);
  });
});

describe("browsewalker init", () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "bw-init-"));

  it("refuses to finish with an empty allowlist and writes nothing", () => {
    const dir = tmp();
    const errs: string[] = [];
    expect(initCommand({ dir }, () => {}, (l) => errs.push(l))).toBe(2);
    expect(errs[0]).toMatch(/the allowlist is empty. Pass --origin <url>/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("refuses an origin that is not http or https", () => {
    const dir = tmp();
    const errs: string[] = [];
    expect(initCommand({ dir, origin: ["ftp://files.example"] }, () => {}, (l) => errs.push(l))).toBe(2);
    expect(errs[0]).toMatch(/http or https/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("writes a valid config whose allowlist is exactly the given origins, and never overwrites without --force", () => {
    const dir = tmp();
    const lines: string[] = [];
    expect(initCommand({ dir, origin: ["http://localhost:3001/", "https://staging.example.com"] }, (l) => lines.push(l))).toBe(0);
    expect(lines.slice(0, 2)).toEqual(["wrote browsewalker.yaml", "wrote .env"]);
    const cfg = parseConfig(YAML.parse(fs.readFileSync(path.join(dir, "browsewalker.yaml"), "utf8")));
    expect(cfg.sites.map((s) => [s.name, s.origin, s.sandbox])).toEqual([
      ["localhost-3001", "http://localhost:3001", false],
      ["staging-example-com", "https://staging.example.com", false],
    ]);
    expect(cfg.flows.map((f) => f.start)).toEqual(["localhost-3001"]);
    expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toMatch(/^MODEL_PROVIDER=mock$/m);

    fs.writeFileSync(path.join(dir, ".env"), "MINE=1" + String.fromCharCode(10));
    lines.length = 0;
    initCommand({ dir, origin: ["http://localhost:3001"] }, (l) => lines.push(l));
    expect(lines).toEqual(["skip browsewalker.yaml: already exists (use --force to overwrite)", "skip .env: already exists (use --force to overwrite)"]);
    expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe("MINE=1" + String.fromCharCode(10));
    initCommand({ dir, origin: ["http://localhost:3001"], force: true }, () => {});
    expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toMatch(/MODEL_PROVIDER=mock/);
  });
});

describe("npm package", () => {
  it("packs only dist, README, LICENSE and package.json, with the browsewalker bin", () => {
    const pkgDir = path.resolve(import.meta.dirname, "..");
    const out = execFileSync("npm", ["pack", "--dry-run", "--json"], { cwd: pkgDir, encoding: "utf8", shell: true });
    const [info] = JSON.parse(out.slice(out.indexOf("["))) as { name: string; files: { path: string }[] }[];
    expect(info!.name).toBe("browsewalker");
    const files = info!.files.map((f) => f.path).sort();
    expect(files.every((f) => f.startsWith("dist/") || ["README.md", "LICENSE", "package.json"].includes(f))).toBe(true);
    expect(files).toEqual(expect.arrayContaining(["dist/cli.js", "dist/killfile.js", "dist/killfile.d.ts", "README.md", "LICENSE", "package.json"]));
    const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8")) as { bin: Record<string, string>; private: boolean };
    expect(pkg.bin).toEqual({ browsewalker: "dist/cli.js" });
    // Publishing stays a human decision: npm refuses to publish a private package.
    expect(pkg.private).toBe(true);
  });
});

describe("missing browser hint", () => {
  it("turns Playwright's missing-executable error into one actionable line", async () => {
    const { explain, PLAYWRIGHT_VERSION } = await import("../src/runner/command.js");
    const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies.playwright).toBe(PLAYWRIGHT_VERSION);
    expect(explain(new Error("browserType.launch: Executable doesn't exist at /opt/chrome. Looks like Playwright was just installed"))).toBe(
      `the Chromium browser is not installed. Run: npx playwright@${PLAYWRIGHT_VERSION} install chromium`,
    );
    expect(explain(new Error("something else"))).toBe("something else");
  });
});
