import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

describe("repository hygiene", () => {
  it("no source, config or doc file is ignored by git (a fresh clone must get everything)", () => {
    // A bare `KILL` in .gitignore once hid dashboard/app/api/kill/ on case-insensitive Windows checkouts.
    const ignored = git("ls-files", "--others", "--ignored", "--exclude-standard", "--directory")
      .split("\n")
      .filter(Boolean)
      .filter((f) => !/(^|\/)(node_modules|dist|\.next)\/|^traces\/|^reports\/|^\.env$|next-env\.d\.ts$|\.sqlite(-\w+)?$|^KILL$/.test(f));
    expect(ignored).toEqual([]);
  });

  it("the kill-switch file pattern ignores only the kill file", () => {
    const check = (f: string) => {
      try {
        git("check-ignore", "-q", f);
        return true;
      } catch {
        return false;
      }
    };
    expect(check("KILL")).toBe(true);
    expect(check("traces/KILL")).toBe(true);
    expect(check("dashboard/app/api/kill/route.ts")).toBe(false);
    expect(check("packages/agent/src/runner/kill.ts")).toBe(false);
  });
});
