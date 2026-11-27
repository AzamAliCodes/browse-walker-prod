import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserSession, fieldsHoldingValues, StaleRefError, type FlowContext } from "../src/browser/index.js";
import { applySeed } from "../src/seed.js";

const root = path.resolve(import.meta.dirname, "../../..");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-browser-"));
const SHOP = 4201;
const MAIL = 4202;
const WS_OK = 4203;
const procs: ChildProcess[] = [];
let offHits = 0;
let offServer: http.Server;
let offOrigin = "";
let session: BrowserSession;

const sites = [
  { name: "shop", origin: `http://localhost:${SHOP}`, sandbox: true },
  { name: "mail", origin: `http://localhost:${MAIL}`, sandbox: true },
  { name: "ws", origin: `http://localhost:${WS_OK}`, sandbox: true },
];

/** Minimal WebSocket endpoint: completes the handshake and counts connections that actually reached it. */
function wsServer() {
  const state = { upgrades: 0 };
  const server = http.createServer((req, res) => res.end(req.url === "/health" ? "ok" : "<title>ws</title>"));
  server.on("upgrade", (req, socket) => {
    state.upgrades++;
    const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  return { server, state };
}
const wsOk = wsServer();
const wsOff = wsServer();
let wsOffOrigin = "";

async function healthy(url: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${url}/health`)).ok) return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} not healthy`);
}

beforeAll(async () => {
  for (const [name, port] of [["shop", SHOP], ["mail", MAIL]] as const) {
    procs.push(
      spawn(process.execPath, [path.join(root, "demo-sites", name, "server.js")], {
        env: { ...process.env, PORT: String(port), BW_DATA_DIR: dataDir, SHOP_ORIGIN: sites[0]!.origin },
        stdio: "ignore",
      }),
    );
  }
  offServer = http.createServer((_req, res) => {
    offHits++;
    res.end("off-allowlist");
  });
  await new Promise<void>((r) => offServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => wsOk.server.listen(WS_OK, r));
  await new Promise<void>((r) => wsOff.server.listen(0, "127.0.0.1", r));
  wsOffOrigin = `ws://127.0.0.1:${(wsOff.server.address() as AddressInfo).port}`;
  offOrigin = `http://127.0.0.1:${(offServer.address() as AddressInfo).port}`;
  await Promise.all(sites.map((s) => healthy(s.origin)));
  session = await BrowserSession.launch(sites);
}, 60000);

afterAll(async () => {
  await session?.close();
  offServer?.close();
  wsOk.server.close();
  wsOff.server.close();
  for (const p of procs) p.kill();
});

describe("network guard", () => {
  it("aborts navigation to an off-allowlist origin and the server sees nothing", async () => {
    const blocked: string[] = [];
    const flow = await session.newFlow((r) => blocked.push(r.url));
    await flow.switchSite("shop");
    await expect(flow.page.goto(`${offOrigin}/steal`)).rejects.toThrow(/ERR_BLOCKED_BY_CLIENT/);
    expect(blocked).toContain(`${offOrigin}/steal`);
    expect(offHits).toBe(0);
    await flow.close();
  });

  it("aborts subrequests and form posts a page makes to an off-allowlist origin", async () => {
    const flow = await session.newFlow();
    await flow.switchSite("shop");
    await flow.page.setContent(`<form id="f" method="post" action="${offOrigin}/post"><button>go</button></form>`);
    const sub = await flow.page.evaluate(async (u) => {
      try {
        await fetch(u, { mode: "no-cors" });
        return "reached";
      } catch {
        return "blocked";
      }
    }, `${offOrigin}/xhr`);
    expect(sub).toBe("blocked");
    await flow.page.getByRole("button", { name: "go" }).click().catch(() => undefined);
    expect(offHits).toBe(0);
    await flow.close();
  });

  it("blocks a WebSocket to an off-allowlist origin before it reaches the server", async () => {
    const blocked: { url: string; resourceType: string }[] = [];
    const flow = await session.newFlow((r) => blocked.push(r));
    await flow.switchSite("shop");
    const result = await flow.page.evaluate(
      (u) =>
        new Promise<string>((resolve) => {
          const ws = new WebSocket(u);
          ws.onclose = (e) => resolve(`closed ${e.code}`);
          setTimeout(() => resolve("timeout"), 5000);
        }),
      `${wsOffOrigin}/exfil`,
    );
    expect(result).toBe("closed 1008");
    expect(wsOff.state.upgrades).toBe(0);
    expect(blocked).toContainEqual(expect.objectContaining({ url: `${wsOffOrigin}/exfil`, resourceType: "websocket" }));
    await flow.close();
  });

  it("lets a WebSocket to an allowlisted origin through", async () => {
    const flow = await session.newFlow();
    await flow.switchSite("ws");
    const result = await flow.page.evaluate(
      (u) =>
        new Promise<string>((resolve) => {
          const ws = new WebSocket(u);
          ws.onopen = () => resolve("open");
          ws.onclose = (e) => resolve(`closed ${e.code}`);
          setTimeout(() => resolve("timeout"), 5000);
        }),
      `ws://localhost:${WS_OK}/live`,
    );
    expect(result).toBe("open");
    expect(wsOk.state.upgrades).toBe(1);
    await flow.close();
  });

  it("still lets allowlisted traffic through", async () => {
    const flow = await session.newFlow();
    await flow.switchSite("mail");
    expect(await flow.page.title()).toContain("Inbox");
    await flow.close();
  });
});

describe("screenshot masking", () => {
  it("masks exactly the fields that hold test-data values, and the pixels really are covered", async () => {
    const flow = await session.newFlow();
    await flow.switchSite("shop");
    const page = flow.page;
    await page.setContent(`<body style="background:#fff;margin:0">
      <input id="email" style="width:300px;height:40px;font-size:24px" value="walker+r_1@mail.local">
      <input id="search" style="width:300px;height:40px;font-size:24px" value="keyboard pro">
      <input id="pw" type="password" style="width:300px;height:40px" value="hunter22">
      <input type="hidden" value="walker+r_1@mail.local"></body>`);
    const masks = await fieldsHoldingValues(page, ["walker+r_1@mail.local", "hunter22", "x"]);
    const ids = await Promise.all(masks.map((m) => m.getAttribute("id")));
    expect(ids).toEqual(["email", "pw"]);

    const png = await page.screenshot({ mask: masks, maskColor: "#ff00ff" });
    const centre = async (id: string) => {
      const box = (await page.locator(`#${id}`).boundingBox())!;
      return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    };
    const points = { email: await centre("email"), search: await centre("search") };
    const colours = await page.evaluate(
      async ({ b64, points }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext("2d")!;
        g.drawImage(img, 0, 0);
        const at = (p: { x: number; y: number }) => Array.from(g.getImageData(p.x, p.y, 1, 1).data.slice(0, 3)).join(",");
        return { email: at(points.email), search: at(points.search) };
      },
      { b64: png.toString("base64"), points },
    );
    expect(colours.email).toBe("255,0,255");
    expect(colours.search).not.toBe("255,0,255");
    await flow.close();
  });
});

describe("tabs per site", () => {
  it("switch_site opens one tab per site and reuses it", async () => {
    const flow = await session.newFlow();
    const shop = await flow.switchSite("shop");
    const mail = await flow.switchSite("mail");
    expect(shop).not.toBe(mail);
    expect(flow.context.pages()).toHaveLength(2);
    expect(await flow.switchSite("shop")).toBe(shop);
    expect(flow.context.pages()).toHaveLength(2);
    await expect(flow.switchSite("nope")).rejects.toThrow(/Unknown site/);
    await flow.close();
  });
});

describe("snapshot and refs", () => {
  let flow: FlowContext;
  beforeAll(async () => {
    applySeed([], dataDir);
    flow = await session.newFlow();
    await flow.switchSite("shop");
  });
  afterAll(async () => flow.close());

  it("builds numbered refs and resolves them stably within a snapshot", async () => {
    const a = await flow.snapshot();
    const b = await flow.snapshot();
    expect(a.text).toContain("<untrusted_page");
    expect(a.text).toContain('button "Search"');
    expect(a.refs).toEqual(b.refs);
    const search = a.refs.find((r) => r.role === "button" && r.name === "Search")!;
    const loc = await flow.resolve(search.ref);
    expect(await loc.textContent()).toBe("Search");
  });

  it("fails loudly on a stale ref after an action, and on an unknown ref", async () => {
    const s = await flow.snapshot();
    const link = s.refs.find((r) => r.role === "link" && r.name === "Contact")!;
    await (await flow.resolve(link.ref)).click();
    flow.invalidate();
    await expect(flow.resolve(link.ref)).rejects.toBeInstanceOf(StaleRefError);
    await flow.snapshot();
    await expect(flow.resolve("e9999")).rejects.toThrow(/not in the current snapshot/);
  });

  it("fails loudly when the page navigates behind the snapshot's back", async () => {
    await flow.page.goto(sites[0]!.origin);
    const s = await flow.snapshot();
    const link = s.refs.find((r) => r.role === "link" && r.name === "Contact")!;
    await flow.page.goto(`${sites[0]!.origin}/contact`);
    await expect(flow.resolve(link.ref)).rejects.toThrow(/URL changed/);
  });

  it("prunes hidden nodes: a hidden checkout link is not in the snapshot", async () => {
    const add = async () => {
      await flow.page.goto(`${sites[0]!.origin}/product/1`);
      await flow.page.getByRole("button", { name: "Add to cart" }).click();
    };
    applySeed([], dataDir);
    await add();
    expect((await flow.snapshot()).text).toContain('link "Checkout"');
    applySeed(["checkout-button"], dataDir);
    await add();
    expect((await flow.snapshot()).text).not.toContain("Checkout");
  });
});
