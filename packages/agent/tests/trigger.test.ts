import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import YAML from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import type { ExecuteOptions, ExecuteResult } from "../src/runner/command.js";
import { requestKill } from "../src/runner/killfile.js";
import { CronError, parseCron } from "../src/trigger/cron.js";
import { createTriggerServer, sign, verifySignature } from "../src/trigger/server.js";
import { TriggerService } from "../src/trigger/service.js";
import { readTrace } from "../src/trace/jsonl.js";
import { applySeed } from "../src/seed.js";
import { repoConfigFor, ROOT, startDemoWorld, type DemoWorld } from "./helpers/sites.js";

const at = (s: string) => new Date(s); // local time, as cron uses

describe("cron", () => {
  it("*/30 runs on the hour and half hour", () => {
    const c = parseCron("*/30 * * * *");
    expect(c.next(at("2026-11-21T10:07:00")).getTime()).toBe(at("2026-11-21T10:30:00").getTime());
    expect(c.next(at("2026-11-21T10:30:00")).getTime()).toBe(at("2026-11-21T11:00:00").getTime());
  });
  it("weekday mornings skip the weekend (2026-11-21 is a Saturday)", () => {
    expect(parseCron("0 9 * * 1-5").next(at("2026-11-21T08:00:00")).getTime()).toBe(at("2026-11-23T09:00:00").getTime());
  });
  it("supports lists, ranges with steps, and 7 as Sunday", () => {
    const c = parseCron("5,10-20/5 0 * * 7");
    expect([...Array(4)].reduce<Date[]>((acc) => [...acc, c.next(acc.at(-1) ?? at("2026-11-21T23:00:00"))], []).map((d) => d.getMinutes())).toEqual([5, 10, 15, 20]);
    expect(c.next(at("2026-11-21T23:00:00")).getDay()).toBe(0);
  });
  it("matches either day field when both are restricted", () => {
    const c = parseCron("0 0 1 * 1");
    expect(c.next(at("2026-11-21T00:00:00")).getTime()).toBe(at("2026-11-23T00:00:00").getTime()); // Monday before Dec 1
  });
  it.each(["* * * *", "60 * * * *", "* 24 * * *", "*/0 * * * *", "a * * * *", "5-1 * * * *", "0 0 31 2 *"])("rejects %s", (e) => {
    expect(() => parseCron(e).next(at("2026-01-01T00:00:00"))).toThrow(CronError);
  });
  it("a bad schedule fails config loading readably", () => {
    const base = { sites: [{ name: "shop", origin: "http://shop.local:4001" }], flows: [{ id: "f", goal: "g", start: "shop", expect: [{ site: "shop", text_visible: "x" }] }] };
    expect(() => parseConfig({ ...base, schedule: "every 30 minutes" })).toThrow(/schedule: cron "every 30 minutes" needs 5 fields/);
    expect(parseConfig({ ...base, schedule: "*/30 * * * *" }).schedule).toBe("*/30 * * * *");
  });
});

describe("webhook signature and server", () => {
  const secret = "test-secret-123";
  const calls: { flows?: string[] }[] = [];
  let url: string;
  const server = createTriggerServer({ secret, onTrigger: (r) => (calls.push(r), { status: 202, body: { ok: true, run: "r_123456" } }) });

  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  const post = (body: string, headers: Record<string, string> = {}) => fetch(`${url}/trigger`, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
  const nowS = () => Math.floor(Date.now() / 1000);
  /** Headers for the BrowseWalker scheme: timestamp plus HMAC of "<timestamp>.<body>". */
  const signed = (body: string, opts: { ts?: number; key?: string } = {}) => {
    const ts = opts.ts ?? nowS();
    return { "x-browsewalker-timestamp": String(ts), "x-browsewalker-signature": sign(body, opts.key ?? secret, ts) };
  };

  it("verifies HMAC-SHA256 in constant time and rejects tampering", () => {
    const body = Buffer.from('{"flows":["login-logout"]}');
    expect(verifySignature(body, sign(body, secret, 1700000000), secret, 1700000000)).toBe(true);
    expect(verifySignature(Buffer.from('{"flows":["checkout"]}'), sign(body, secret, 1700000000), secret, 1700000000)).toBe(false);
    expect(verifySignature(body, sign(body, secret, 1700000000), secret, 1700000001)).toBe(false);
    expect(verifySignature(body, sign(body, "other", 1700000000), secret, 1700000000)).toBe(false);
    expect(verifySignature(body, undefined, secret)).toBe(false);
    expect(verifySignature(body, "sha256=short", secret)).toBe(false);
  });

  it("a bad or missing signature gets 401 and does not trigger", async () => {
    const body = '{"flows":["login-logout"]}';
    const r = await post(body, signed(body, { key: "wrong-secret" }));
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: "bad signature" });
    expect(await (await post(body)).json()).toEqual({ error: "missing signature" });
    expect(calls).toHaveLength(0);
  });

  it("a good signature triggers the run (also with GitHub's header and a delivery id)", async () => {
    const body = '{"flows":["login-logout"]}';
    const r = await post(body, signed(body));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ ok: true, run: "r_123456" });
    expect((await post("", { "x-hub-signature-256": sign("", secret), "x-github-delivery": "d-1" })).status).toBe(202);
    expect(calls).toEqual([{ flows: ["login-logout"], source: "webhook" }, { flows: undefined, source: "webhook" }]);
  });

  it("refuses a missing, malformed or stale timestamp", async () => {
    const body = '{"flows":["login-logout"]}';
    const sigOnly = { "x-browsewalker-signature": sign(body, secret, nowS()) };
    expect(await (await post(body, sigOnly)).json()).toEqual({ error: "missing or invalid X-BrowseWalker-Timestamp" });
    expect(await (await post(body, { ...sigOnly, "x-browsewalker-timestamp": "soon" })).json()).toEqual({ error: "missing or invalid X-BrowseWalker-Timestamp" });
    const old = await post(body, signed(body, { ts: nowS() - 301 }));
    expect(old.status).toBe(401);
    expect(await old.json()).toEqual({ error: "stale timestamp" });
    expect((await post(body, signed(body, { ts: nowS() + 360 }))).status).toBe(401);
    expect((await post(body, signed(body, { ts: nowS() - 240 }))).status).toBe(202);
  });

  it("refuses a replayed request: same signature, or same GitHub delivery id", async () => {
    const body = '{"flows":["checkout"]}';
    const headers = signed(body);
    expect((await post(body, headers)).status).toBe(202);
    const again = await post(body, headers);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ error: "replayed request" });
    const gh = { "x-hub-signature-256": sign(body, secret), "x-github-delivery": "d-2" };
    expect((await post(body, gh)).status).toBe(202);
    expect(await (await post(body, gh)).json()).toEqual({ error: "replayed request" });
    expect(await (await post(body, { "x-hub-signature-256": sign(body, secret) })).json()).toEqual({ error: "missing X-GitHub-Delivery" });
  });

  it("rejects wrong methods, bad bodies and oversize bodies", async () => {
    expect((await fetch(`${url}/trigger`)).status).toBe(405);
    expect((await fetch(`${url}/nope`, { method: "POST" })).status).toBe(404);
    const bad = '{"flows":"login-logout"}';
    expect((await post(bad, signed(bad))).status).toBe(400);
    const big = "x".repeat(70 * 1024);
    expect((await post(big, signed(big))).status).toBe(413);
  });

  it("refuses to start without a real secret", () => {
    expect(() => createTriggerServer({ secret: "", onTrigger: () => ({ status: 202, body: {} }) })).toThrow(/BW_WEBHOOK_SECRET/);
    expect(() => createTriggerServer({ secret: "change-me-webhook-secret", onTrigger: () => ({ status: 202, body: {} }) })).toThrow(/placeholder/);
  });
});

describe("trigger service", () => {
  const config = parseConfig({
    sites: [{ name: "shop", origin: "http://shop.local:4001" }],
    schedule: "* * * * *",
    flows: [{ id: "login-logout", goal: "g", start: "shop", expect: [{ site: "shop", text_visible: "x" }] }],
  });
  const fakeExecute = (ms: number, seen: ExecuteOptions[]) => (o: ExecuteOptions) => {
    seen.push(o);
    o.onRunId?.(`r_00000${seen.length}`);
    return new Promise<ExecuteResult>((r) => setTimeout(() => r({ code: 0, runId: `r_00000${seen.length}` }), ms));
  };
  const killFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bw-svc-")), "KILL");

  it("one run at a time: a second trigger gets 409, unknown flows 400, an engaged kill switch 423", async () => {
    const seen: ExecuteOptions[] = [];
    const kf = killFile();
    const s = new TriggerService({ config: { ...config, schedule: undefined }, configPath: "x.yaml", execute: fakeExecute(200, seen), killFile: kf, log: () => {} });
    expect(s.start("webhook", ["login-logout"])).toEqual({ status: 202, body: { ok: true, run: "r_000001", trigger: "webhook" } });
    expect(s.start("webhook").status).toBe(409);
    expect(s.start("webhook", ["nope"]).status).toBe(400);
    await s.idle();
    expect(s.history).toEqual([{ trigger: "webhook", runId: "r_000001", code: 0 }]);
    requestKill(kf, "test");
    expect(s.start("webhook").status).toBe(423);
    expect(seen.map((o) => [o.trigger, o.flowIds, o.watchSignals])).toEqual([["webhook", ["login-logout"], false]]);
  });

  it("cron from `schedule` starts a run at the next matching minute", async () => {
    const seen: ExecuteOptions[] = [];
    // A clock frozen 150 ms before a minute boundary, so the "* * * * *" tick fires 150 ms from now.
    const frozen = new Date(Math.ceil(Date.now() / 60000) * 60000 - 150);
    const lines: string[] = [];
    const s = new TriggerService({ config, configPath: "x.yaml", execute: fakeExecute(50, seen), killFile: killFile(), now: () => frozen, log: (l) => lines.push(l) });
    await s.listen();
    await new Promise((r) => setTimeout(r, 400));
    await s.stop();
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen[0]!.trigger).toBe("cron");
    expect(lines.some((l) => l.includes("next scheduled run at"))).toBe(true);
    expect(lines.some((l) => l.includes("BW_WEBHOOK_SECRET is not set"))).toBe(true);
  });
});

describe("`browsewalker serve` end to end (mock mode)", () => {
  let world: DemoWorld;
  let proc: ChildProcess | undefined;
  beforeAll(async () => {
    world = await startDemoWorld(4900);
    applySeed([], world.dataDir);
  }, 60000);
  afterAll(() => {
    proc?.kill();
    world?.stop();
  });

  it("a signed POST /trigger runs the flow and the trace records trigger=webhook; a bad signature gets 401", async () => {
    const { doc } = repoConfigFor(world);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-serve-"));
    fs.writeFileSync(path.join(dir, "browsewalker.yaml"), YAML.stringify({ ...doc, schedule: undefined }));
    const secret = "serve-test-secret";
    const port = 4950;
    const env = { ...world.env, BW_WEBHOOK_SECRET: secret, BW_TRIGGER_PORT: String(port), BW_TRACES_DIR: path.join(dir, "traces"), BW_DB: path.join(dir, "h.sqlite"), BW_KILL_FILE: path.join(dir, "KILL") };
    proc = spawn(process.execPath, [path.join(ROOT, "packages/agent/dist/cli.js"), "serve"], { cwd: dir, env, stdio: "pipe" });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) {
      if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const body = JSON.stringify({ flows: ["login-logout"] });
    const ts = Math.floor(Date.now() / 1000);
    expect((await fetch(`${base}/trigger`, { method: "POST", body, headers: { "x-browsewalker-timestamp": String(ts), "x-browsewalker-signature": sign(body, "nope", ts) } })).status).toBe(401);
    const r = await fetch(`${base}/trigger`, { method: "POST", body, headers: { "x-browsewalker-timestamp": String(ts), "x-browsewalker-signature": sign(body, secret, ts) } });
    expect(r.status).toBe(202);
    const { run } = (await r.json()) as { run: string };
    expect(run).toMatch(/^r_[0-9a-f]{6}$/);
    for (let i = 0; i < 300; i++) {
      const h = (await fetch(`${base}/health`).then((x) => x.json())) as { running: unknown };
      if (!h.running) break;
      await new Promise((res) => setTimeout(res, 200));
    }
    const events = readTrace(env.BW_TRACES_DIR, run);
    expect(events[0]).toMatchObject({ type: "run_start", trigger: "webhook", flows: ["login-logout"] });
    expect(events.find((e) => e.type === "classify")).toMatchObject({ flow: "login-logout", result: "PASS" });
  }, 90000);
});
