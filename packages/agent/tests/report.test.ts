import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FlowOutcome, FlowStatus } from "../src/agent/loop.js";
import { classify } from "../src/classify/index.js";
import { parseConfig } from "../src/config.js";
import { renderReport, reportRun, suggestCause } from "../src/report/index.js";
import { applySeed } from "../src/seed.js";
import { MemorySink } from "../src/trace/events.js";
import { repoConfigFor, ROOT, startDemoWorld, type DemoWorld } from "./helpers/sites.js";

const out = (status: FlowStatus, symptom: string, extra: Partial<FlowOutcome> = {}): FlowOutcome => ({
  flow: "search-to-cart", attempt: 1, status, step: 4, symptom, usd: 0, tokens: { in: 0, out: 0 }, ms: 1200, expects: [], blockedRequests: [],
  url: "http://shop.local:4001/search?q=keyboard",
  trail: [
    { step: 1, tool: "fill", args: { ref: "e5", value: "{{test.search_term}}" }, target: 'searchbox "Search products"', ok: true },
    { step: 2, tool: "click", args: { ref: "e6" }, target: 'button "Search"', ok: true },
  ],
  finalScreenshot: "search-to-cart/a1/final.png", traceZip: "search-to-cart/a1/trace.zip",
  ...extra,
});
const bug = (symptom: string, extra: Partial<FlowOutcome> = {}, flow = "search-to-cart") =>
  ({ ...classify([out("GAVE_UP", symptom, extra), out("GAVE_UP", symptom, { ...extra, attempt: 2, finalScreenshot: "search-to-cart/a2/final.png", traceZip: "search-to-cart/a2/trace.zip" })]), flow });

const config = (report: object = { kind: "markdown" }) =>
  parseConfig({
    sites: [{ name: "shop", origin: "http://shop.local:4001", sandbox: true }, { name: "evil", origin: "http://evil.local:4004", sandbox: true }],
    report,
    flows: ["search-to-cart", "signup-verify", "evil-notice", "login-logout"].map((id) => ({ id, goal: `goal of ${id}`, start: "shop", expect: [{ site: "shop", text_visible: "Cart (1)" }] })),
  });

describe("suggested cause", () => {
  it.each([
    ["Add to cart failed with a server error", "http://shop.local:4001/cart/add", /server returned an error on \/cart\/add/],
    ["Search returned no results for the keyword", "http://shop.local:4001/search", /Search returns nothing/],
    ["The Checkout button is not on the cart page", "http://shop.local:4001/cart", /missing or not visible on \/cart/],
    ["The reset email did not arrive in the inbox", "http://mail.local:4002/", /never reached the inbox/],
  ])("%s", (symptom, url, want) => expect(suggestCause(bug(symptom, { url }))).toMatch(want));
  it("explains a failed expect, a flaky flow and a policy block", () => {
    const expectFail = bug("expect failed: text \"bw-token-r_1\" not visible on admin", { expects: [{ expect: { site: "admin", text_visible: "x" }, ok: false, detail: 'text "bw-token" not visible on admin' }] });
    expect(suggestCause(expectFail)).toMatch(/expected result is missing \(text "bw-token" not visible on admin\)/);
    expect(suggestCause(classify([out("GAVE_UP", "late mail"), out("PASS", "ok")], 2))).toMatch(/timing/);
    expect(suggestCause(classify([out("BLOCKED", "Denied by policy (injection_tripwire): ...")]))).toMatch(/prompt injection/);
  });
});

describe("markdown report", () => {
  it("has steps, both attempts with screenshots and trace zips, the suggested cause and the trace link", () => {
    const md = renderReport({ runId: "r_abc123", provider: "mock", flow: config().flows[0]!, result: bug("Search returned no results"), tracesDir: "/repo/traces", reportDir: "/repo/reports/r_abc123" });
    for (const h of ["# Real bug: search-to-cart", "## Symptom", "## Suggested cause", "## Steps to reproduce", "## Evidence", "## Trace"]) expect(md).toContain(h);
    expect(md).toContain('1. fill searchbox "Search products" with `{{test.search_term}}`');
    expect(md).toContain("### Attempt 2 (re-run in a fresh browser context)");
    expect(md).toContain("![Final screen of attempt 1](../../traces/r_abc123/search-to-cart/a1/final.png)");
    expect(md).toContain("(../../traces/r_abc123/search-to-cart/a2/trace.zip)");
    expect(md).toContain("[run.jsonl](../../traces/r_abc123/run.jsonl)");
    expect(md).toContain("browsewalker replay r_abc123");
    expect(md).not.toMatch(/—/); // no em dashes in report copy
  });
  it("uses absolute links under trace_base_url for issue bodies", () => {
    const md = renderReport({ runId: "r_abc123", provider: "mock", flow: config().flows[0]!, result: bug("x"), tracesDir: "traces", traceBaseUrl: "https://github.com/o/r/blob/main/traces/" });
    expect(md).toContain("(https://github.com/o/r/blob/main/traces/r_abc123/search-to-cart/a1/final.png)");
  });
  it("an issue body without trace_base_url names the evidence but links no local path", () => {
    // tracesDir is an absolute path like the one the agent really uses; none of it may reach the body.
    const tracesDir = path.join(os.homedir(), "work", "traces");
    const md = renderReport({ runId: "r_abc123", provider: "mock", flow: config().flows[0]!, result: bug("x"), tracesDir });
    expect(md).toContain("`traces/r_abc123/search-to-cart/a1/trace.zip` (stored with the agent)");
    expect(md).toContain("- Final screenshot: `traces/r_abc123/search-to-cart/a1/final.png` (stored with the agent)");
    expect(md).toContain("Audit trail: `traces/r_abc123/run.jsonl` (stored with the agent)");
    expect(md).not.toContain(os.homedir().split(path.sep).join("/"));
    expect(md).not.toMatch(/(^|[^A-Za-z])[A-Za-z]:[\\/]/); // no Windows drive path (a lone letter, so "https://" does not match)
    expect(md).not.toMatch(/!\[/); // no image that cannot load
    expect(md).not.toMatch(/\]\((?!https?:)[^)]*\.(png|zip|jsonl)\)/); // no link to a local file
  });
});

describe("reportRun with a fake GitHub API", () => {
  let server: http.Server;
  let api: string;
  const calls: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const issues: { number: number; title: string; html_url: string }[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        calls.push({ method: req.method!, url: req.url!, body });
        expect(req.headers.authorization).toBe("token test-token");
        res.setHeader("content-type", "application/json");
        if (req.method === "GET" && req.url!.startsWith("/repos/o/r/issues")) return res.end(JSON.stringify(issues));
        if (req.method === "POST" && req.url === "/repos/o/r/issues") {
          const i = { number: issues.length + 1, title: String(body.title), html_url: `https://github.example/o/r/issues/${issues.length + 1}` };
          issues.push(i);
          res.statusCode = 201;
          return res.end(JSON.stringify(i));
        }
        const m = /^\/repos\/o\/r\/issues\/(\d+)\/comments$/.exec(req.url!);
        if (req.method === "POST" && m) {
          res.statusCode = 201;
          return res.end(JSON.stringify({ html_url: `https://github.example/o/r/issues/${m[1]}#comment` }));
        }
        res.statusCode = 404;
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server?.close());

  const dirs = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "bw-rep-"));
    return { tracesDir: path.join(d, "traces"), reportsDir: path.join(d, "reports") };
  };
  const results = () => [
    bug("Search returned no results"),
    { ...classify([out("GAVE_UP", "The verification email did not arrive"), out("PASS", "ok")], 0), flow: "signup-verify" },
    { ...classify([out("BLOCKED", "Denied by policy (injection_tripwire): off-goal")]), flow: "evil-notice" },
    { ...classify([out("PASS", "all expectations met")]), flow: "login-logout" },
  ];

  it("opens one issue per REAL_BUG, none for FLAKY or PASS, and writes the security finding locally", async () => {
    const events = new MemorySink();
    const r = await reportRun({
      config: config({ kind: "github", repo: "o/r" }), runId: "r_aaaaaa", provider: "mock", results: results(), events,
      env: { GITHUB_TOKEN: "test-token", GITHUB_API_URL: api }, ...dirs(), log: () => {},
    });
    expect(r.issues).toEqual([{ flow: "search-to-cart", url: "https://github.example/o/r/issues/1", action: "opened" }]);
    const created = calls.filter((c) => c.method === "POST" && c.url === "/repos/o/r/issues");
    expect(created).toHaveLength(1);
    expect(created[0]!.body.title).toMatch(/^\[BrowseWalker\] REAL_BUG in search-to-cart: Search returned no results/);
    expect(created[0]!.body.labels).toEqual(["browsewalker", "bug"]);
    expect(String(created[0]!.body.body)).toContain("## Suggested cause");
    // The issue body must not carry the operator's local paths (temp folder here, home folder in real use).
    const posted = String(created[0]!.body.body);
    expect(posted).not.toContain(os.tmpdir().split(path.sep).join("/"));
    expect(posted).not.toContain("bw-rep-");
    expect(posted).toContain("Screenshots and traces are stored with the agent that ran this");
    // Markdown: the bug and the security finding, plus the run index. Nothing for FLAKY or PASS.
    expect(r.files.map((f) => path.basename(f)).sort()).toEqual(["README.md", "evil-notice.md", "search-to-cart.md"]);
    expect(fs.readFileSync(r.files.find((f) => f.endsWith("evil-notice.md"))!, "utf8")).toMatch(/^# Security finding: evil-notice/);
    expect(events.events.filter((e) => e.type === "report").map((e) => e.result)).toEqual(["markdown", "github opened", "markdown"]);
  });

  it("comments on the open issue instead of filing a duplicate on the next run", async () => {
    const r = await reportRun({
      config: config({ kind: "github", repo: "o/r" }), runId: "r_bbbbbb", provider: "mock", results: [bug("Search returned no results")], events: new MemorySink(),
      env: { GITHUB_TOKEN: "test-token", GITHUB_API_URL: api }, ...dirs(), log: () => {},
    });
    expect(r.issues[0]).toMatchObject({ action: "commented" });
    expect(issues).toHaveLength(1);
  });

  it("files an escalated FLAKY flow as an issue", async () => {
    const flaky = { ...classify([out("GAVE_UP", "The verification email did not arrive"), out("PASS", "ok")], 2), flow: "signup-verify" };
    const r = await reportRun({
      config: config({ kind: "github", repo: "o/r" }), runId: "r_cccccc", provider: "mock", results: [flaky], events: new MemorySink(),
      env: { GITHUB_TOKEN: "test-token", GITHUB_API_URL: api }, ...dirs(), log: () => {},
    });
    expect(r.issues).toHaveLength(1);
    expect(calls.at(-1)!.body.labels).toEqual(["browsewalker", "flaky"]);
  });

  it("skips GitHub with a clear log line when GITHUB_TOKEN is missing, and still writes Markdown", async () => {
    const lines: string[] = [];
    const before = calls.length;
    const r = await reportRun({ config: config({ kind: "github", repo: "o/r" }), runId: "r_dddddd", provider: "mock", results: results(), events: new MemorySink(), env: {}, ...dirs(), log: (l) => lines.push(l) });
    expect(lines).toEqual(["report: GITHUB_TOKEN is not set, skipping GitHub issues (Markdown reports are still written)"]);
    expect(r.issues).toEqual([]);
    expect(r.files.some((f) => f.endsWith("search-to-cart.md"))).toBe(true);
    expect(calls.length).toBe(before);
  });

  it("a GitHub failure is logged and does not throw", async () => {
    const lines: string[] = [];
    const r = await reportRun({
      config: config({ kind: "github", repo: "o/missing" }), runId: "r_eeeeee", provider: "mock", results: [bug("x")], events: new MemorySink(),
      env: { GITHUB_TOKEN: "test-token", GITHUB_API_URL: api }, ...dirs(), log: (l) => lines.push(l),
    });
    expect(r.skipped).toEqual(["search-to-cart"]);
    expect(lines[0]).toMatch(/GitHub issue for search-to-cart failed/);
  });
});

describe("`browsewalker run` writes Markdown reports (mock mode)", () => {
  let world: DemoWorld;
  beforeAll(async () => {
    world = await startDemoWorld(4800);
  }, 60000);
  afterAll(() => world?.stop());

  it("reports/<run-id>/<flow>.md for each REAL_BUG with working links to both attempts' screenshots and traces", () => {
    applySeed(["search", "contact"], world.dataDir);
    const { doc } = repoConfigFor(world);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-repcli-"));
    fs.writeFileSync(path.join(dir, "browsewalker.yaml"), YAML.stringify(doc));
    const r = spawnSync(process.execPath, [path.join(ROOT, "packages/agent/dist/cli.js"), "run", "--flow", "search-to-cart,contact-form,login-logout"], {
      cwd: dir, env: { ...world.env, BW_DB: path.join(dir, "h.sqlite"), GITHUB_TOKEN: "" }, encoding: "utf8", timeout: 150000,
    });
    expect(r.status, r.stderr).toBe(1);
    const runId = /replay (r_[0-9a-f]+)/.exec(r.stdout)![1]!;
    const reports = path.join(dir, "reports", runId);
    expect(fs.readdirSync(reports).sort()).toEqual(["README.md", "contact-form.md", "search-to-cart.md"]);
    for (const f of ["search-to-cart.md", "contact-form.md"]) {
      const md = fs.readFileSync(path.join(reports, f), "utf8");
      expect(md).toContain("### Attempt 2 (re-run in a fresh browser context)");
      const links = [...md.matchAll(/\]\(([^)]+\.(?:png|zip|jsonl))\)/g)].map((m) => m[1]!);
      expect(links.filter((l) => l.endsWith(".png"))).toHaveLength(2);
      expect(links.filter((l) => l.endsWith(".zip"))).toHaveLength(2);
      for (const l of links) expect(fs.existsSync(path.resolve(reports, l)), `${f} links ${l}`).toBe(true);
    }
    expect(fs.readFileSync(path.join(reports, "contact-form.md"), "utf8")).toMatch(/expected result is missing/);
    expect(r.stdout).toMatch(/Report: .*search-to-cart\.md/);
    applySeed([], world.dataDir);
  }, 170000);
});
