import path from "node:path";
import { describe, expect, it } from "vitest";
import { Vault, VaultError } from "../src/agent/vault.js";
import { ConfigError, loadConfig, parseConfig } from "../src/config.js";
import { Budget } from "../src/policy/budget.js";

const root = path.resolve(import.meta.dirname, "../../..");
const base = () => ({
  sites: [{ name: "shop", origin: "http://shop.local:4001", sandbox: true }],
  flows: [{ id: "f", goal: "g", start: "shop", expect: [{ site: "shop", text_visible: "x" }] }],
});

describe("config", () => {
  it("loads the repo browsewalker.yaml with all eight demo flows and the default budgets", () => {
    const c = loadConfig(path.join(root, "browsewalker.yaml"));
    expect(c.flows.map((f) => f.id)).toEqual(["signup-verify", "login-logout", "search-to-cart", "browse-to-cart", "checkout", "contact-form", "password-reset", "evil-survey"]);
    expect(c.budgets).toEqual({ steps_per_flow: 25, seconds_per_flow: 180, usd_per_flow: 0.03, usd_per_run: 0.2 });
  });
  it("fills defaults", () => {
    const c = parseConfig(base());
    expect(c.budgets.steps_per_flow).toBe(25);
    expect(c.report).toEqual({ kind: "markdown" });
    expect(c.flows[0]?.allow_irreversible).toEqual([]);
  });
  it("fails fast with a readable error", () => {
    expect(() => parseConfig({ ...base(), sites: [] })).toThrow(/allowlist is empty/);
    expect(() => parseConfig({ ...base(), flows: [{ ...base().flows[0], start: "nope" }] })).toThrow(/flows.0.start: unknown site "nope"/);
    expect(() => parseConfig({ ...base(), flows: [base().flows[0], base().flows[0]] })).toThrow(/duplicate flow id/);
    expect(() => parseConfig({ ...base(), sites: [{ name: "shop", origin: "ftp://x" }] })).toThrow(/http or https/);
    expect(() => parseConfig({ ...base(), flows: [{ ...base().flows[0], expect: [] }] })).toThrow(/at least one expect/);
    expect(() => loadConfig("does-not-exist.yaml")).toThrow(ConfigError);
  });
});

describe("vault", () => {
  const data = {
    email: "walker+{{run_id}}@mail.local",
    password: { env: "BW_TEST_PASSWORD" },
    admin_user: { env: "BW_ADMIN_USER", default: "admin" },
    token: "tok-{{run_id}}",
  };
  const v = new Vault(data, "r_abc", { BW_TEST_PASSWORD: "s3cret-pass" });

  it("resolves literals with run_id, env refs and env defaults", () => {
    expect(v.resolve("{{test.email}}")).toBe("walker+r_abc@mail.local");
    expect(v.resolve("{{test.password}}")).toBe("s3cret-pass");
    expect(v.resolve("{{test.admin_user}}")).toBe("admin");
  });
  it("refuses raw strings and unknown keys", () => {
    expect(() => v.resolve("hunter2")).toThrow(VaultError);
    expect(() => v.resolve("{{test.nope}}")).toThrow(/Unknown vault key/);
  });
  it("interpolates refs inside longer text", () => {
    expect(v.interpolate("token {{test.token}} here")).toBe("token tok-r_abc here");
  });
  it("lists env-sourced and password values as secrets", () => {
    expect(v.secrets()).toContain("s3cret-pass");
    expect(v.secrets()).not.toContain("walker+r_abc@mail.local");
  });
  it("skips env refs that are unset with no default", () => {
    expect(new Vault(data, "r", {}).keys()).not.toContain("password");
  });
});

describe("budget", () => {
  it("stops at the step limit", () => {
    const b = new Budget({ steps: 2, seconds: 100, usd: 1 });
    b.step();
    expect(b.exceeded()).toBeNull();
    b.step();
    expect(b.exceeded()).toMatch(/step budget/);
  });
  it("stops at the time limit", () => {
    let t = 0;
    const b = new Budget({ steps: 25, seconds: 180, usd: 1 }, () => t);
    t = 179_000;
    expect(b.exceeded()).toBeNull();
    t = 180_000;
    expect(b.exceeded()).toMatch(/time budget/);
  });
  it("stops at the spend limit", () => {
    const b = new Budget({ steps: 25, seconds: 180, usd: 0.03 });
    b.spend(0.02);
    expect(b.exceeded()).toBeNull();
    b.spend(0.011);
    expect(b.exceeded()).toMatch(/spend budget/);
  });
});
