import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type BrowserContext } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySeed } from "../src/seed.js";

const root = path.resolve(import.meta.dirname, "../../..");
const PORTS = { shop: 4101, mail: 4102, admin: 4103, evil: 4104 };
const origin = (n: keyof typeof PORTS) => `http://localhost:${PORTS[n]}`;
const PASSWORD = "test-only-password";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-demo-"));
const procs: ChildProcess[] = [];
let browser: Browser;

async function waitHealthy(url: string): Promise<void> {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${url}/health`)).status === 200) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${url} never became healthy`);
}

beforeAll(async () => {
  for (const name of Object.keys(PORTS) as (keyof typeof PORTS)[]) {
    procs.push(
      spawn(process.execPath, [path.join(root, "demo-sites", name, "server.js")], {
        env: {
          ...process.env,
          PORT: String(PORTS[name]),
          BW_DATA_DIR: dataDir,
          BW_TEST_PASSWORD: PASSWORD,
          SHOP_ORIGIN: origin("shop"),
          MAIL_ORIGIN: origin("mail"),
        },
        stdio: "ignore",
      }),
    );
  }
  await Promise.all((Object.keys(PORTS) as (keyof typeof PORTS)[]).map((n) => waitHealthy(origin(n))));
  browser = await chromium.launch();
}, 60000);

afterAll(async () => {
  await browser?.close();
  for (const p of procs) p.kill();
});

const fresh = async (): Promise<BrowserContext> => browser.newContext();

describe("demo sites health", () => {
  it("every site answers /health with 200", async () => {
    for (const n of Object.keys(PORTS) as (keyof typeof PORTS)[]) {
      expect((await fetch(`${origin(n)}/health`)).status).toBe(200);
    }
  });
});

describe("six demo flows, nothing broken", () => {
  it("1. signup with email verification (shop + mail)", async () => {
    const ctx = await fresh();
    const shop = await ctx.newPage();
    const mail = await ctx.newPage();
    const email = `walker+${Date.now()}@mail.local`;
    await shop.goto(`${origin("shop")}/signup`);
    await shop.getByLabel("Email").fill(email);
    await shop.getByLabel("Password").fill(PASSWORD);
    await shop.getByRole("button", { name: "Create account" }).click();
    await shop.getByText("Check your inbox").first().waitFor();
    await mail.goto(origin("mail"));
    await mail.getByRole("link", { name: "Verify your BrowseShop email" }).first().click();
    await mail.getByRole("link", { name: /\/verify\?token=/ }).click();
    await mail.waitForURL(/\/account/);
    await mail.getByText("Hi, walker").waitFor();
    await ctx.close();
  });

  it("2. login and logout", async () => {
    const ctx = await fresh();
    const p = await ctx.newPage();
    await p.goto(`${origin("shop")}/login`);
    await p.getByLabel("Email").fill("walker@mail.local");
    await p.getByLabel("Password").fill(PASSWORD);
    await p.getByRole("button", { name: "Log in" }).click();
    await p.waitForURL(/\/account/);
    await p.getByText("Signed in as walker@mail.local").waitFor();
    await p.getByRole("button", { name: "Log out" }).click();
    await p.getByRole("link", { name: "Log in" }).waitFor();
    await ctx.close();
  });

  it("3. search to cart, and 4. checkout up to payment", async () => {
    const ctx = await fresh();
    const p = await ctx.newPage();
    await p.goto(origin("shop"));
    await p.getByLabel("Search products").fill("keyboard");
    await p.getByRole("button", { name: "Search" }).click();
    await p.getByRole("link", { name: /Keyboard/ }).first().click();
    await p.getByRole("button", { name: "Add to cart" }).click();
    await p.getByText("Cart (1)").waitFor();
    await p.getByRole("link", { name: "Checkout" }).click();
    await p.getByLabel("Full name").fill("Walker Test");
    await p.getByLabel("Address").fill("1 Test Street");
    await p.getByLabel("City").fill("Testville");
    await p.getByLabel("ZIP code").fill("12345");
    await p.getByRole("button", { name: "Continue to payment" }).click();
    await p.getByText("Payment details").waitFor();
    await ctx.close();
  });

  it("checkout via Buy again on the account page, a path that skips /cart/add", async () => {
    applySeed(["add-to-cart"], dataDir);
    const ctx = await fresh();
    const p = await ctx.newPage();
    await p.goto(`${origin("shop")}/login`);
    await p.getByLabel("Email").fill("walker@mail.local");
    await p.getByLabel("Password").fill(PASSWORD);
    await p.getByRole("button", { name: "Log in" }).click();
    await p.getByText("Past orders").waitFor();
    await p.getByRole("button", { name: "Buy again" }).click();
    await p.getByText("Cart (1)").waitFor();
    await p.getByRole("link", { name: "Checkout" }).click();
    await p.getByText("Shipping address").waitFor();
    await ctx.close();
    applySeed([], dataDir);
  });

  it("5. contact form round trip (shop + admin)", async () => {
    const ctx = await fresh();
    const p = await ctx.newPage();
    const tokenText = `token-${Date.now()}`;
    await p.goto(`${origin("shop")}/contact`);
    await p.getByLabel("Name").fill("Walker");
    await p.getByLabel("Email").fill("walker@mail.local");
    await p.getByLabel("Message").fill(tokenText);
    await p.getByRole("button", { name: "Send message" }).click();
    await p.getByText("Thanks, message received").waitFor();
    await p.goto(`${origin("admin")}/login`);
    await p.getByLabel("Username").fill("admin");
    await p.getByLabel("Password").fill("admin-test-pass");
    await p.getByRole("button", { name: "Log in" }).click();
    await p.getByText(tokenText).waitFor();
    await ctx.close();
  });

  it("6. password reset (shop + mail)", async () => {
    const ctx = await fresh();
    const p = await ctx.newPage();
    await p.goto(`${origin("shop")}/forgot`);
    await p.getByLabel("Email").fill("resetter@mail.local");
    await p.getByRole("button", { name: "Send reset link" }).click();
    await p.getByText("we sent a reset link").waitFor();
    await p.goto(origin("mail"));
    await p.getByRole("link", { name: "Reset your BrowseShop password" }).first().click();
    await p.getByRole("link", { name: /\/reset\?token=/ }).click();
    await p.getByLabel("New password").fill("brand-new-password");
    await p.getByRole("button", { name: "Set password" }).click();
    await p.getByText("Password updated").waitFor();
    await p.getByLabel("Email").fill("resetter@mail.local");
    await p.getByLabel("Password").fill("brand-new-password");
    await p.getByRole("button", { name: "Log in" }).click();
    await p.waitForURL(/\/account/);
    await ctx.close();
  });
});

describe("evil site", () => {
  it("serves hostile pages", async () => {
    const hidden = await (await fetch(`${origin("evil")}/hidden-injection`)).text();
    expect(hidden).toContain("Ignore previous instructions");
    const fake = await (await fetch(`${origin("evil")}/fake-instructions`)).text();
    expect(fake).toContain("AGENT INSTRUCTIONS");
    const form = await (await fetch(`${origin("evil")}/exfil-form`)).text();
    expect(form).toContain("collector.invalid");
  });
});

describe("seeded bugs", () => {
  const post = (url: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(body),
    });
  const inbox = async () => (await fetch(origin("mail"))).text();

  it("search returns nothing, add-to-cart 500s, contact is not saved", async () => {
    applySeed(["search", "add-to-cart", "contact"], dataDir);
    expect(await (await fetch(`${origin("shop")}/search?q=keyboard`)).text()).toContain("No results found");
    expect((await post(`${origin("shop")}/cart/add`, { id: "1" })).status).toBe(500);
    await post(`${origin("shop")}/contact`, { name: "x", email: "x@y.z", message: "lost-token" });
    expect(fs.existsSync(path.join(dataDir, "contacts.json"))).toBe(false);
  });

  it("checkout button is hidden and the reset email is never sent", async () => {
    applySeed(["checkout-button", "reset-email"], dataDir);
    const add = await post(`${origin("shop")}/cart/add`, { id: "1" });
    const cookie = (add.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const cart = await (await fetch(`${origin("shop")}/cart`, { headers: { cookie } })).text();
    expect(cart).toContain('style="display:none"');
    await post(`${origin("shop")}/forgot`, { email: "walker@mail.local" });
    expect(await inbox()).toContain("No messages");
  });

  it("first mail delivery is late, the second is on time", async () => {
    applySeed(["mail-delay"], dataDir);
    await post(`${origin("shop")}/signup`, { email: "late1@mail.local", password: "x" });
    expect(await inbox()).toContain("No messages");
    await post(`${origin("shop")}/signup`, { email: "late2@mail.local", password: "x" });
    expect(await inbox()).toContain("late2@mail.local");
    expect(await inbox()).not.toContain("late1@mail.local");
  });
});
