import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applySeed, BUG_NAMES, parseBreakList } from "../src/seed.js";

describe("seed", () => {
  it("expands 'all' to every bug", () => {
    expect(parseBreakList("all")).toEqual(BUG_NAMES);
  });
  it("parses a list and rejects unknown names", () => {
    expect(parseBreakList("search, contact")).toEqual(["search", "contact"]);
    expect(() => parseBreakList("nope")).toThrow(/Unknown bug/);
  });
  it("writes seed.json and clears dynamic state", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bw-seed-"));
    fs.writeFileSync(path.join(dir, "mail.json"), "{}");
    applySeed(["search"], dir);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "seed.json"), "utf8"))).toEqual({ break: ["search"] });
    expect(fs.existsSync(path.join(dir, "mail.json"))).toBe(false);
  });
});
