import fs from "node:fs";
import path from "node:path";

/** Seeded bugs the demo sites understand. Names match the flags read by demo-sites/_shared/common.js. */
export const BUGS = {
  "checkout-button": "shop: the Checkout button is hidden on the cart page",
  search: "shop: search always returns no results",
  "add-to-cart": "shop: add to cart returns a 500",
  "reset-email": "shop: the password reset email is never sent",
  contact: "shop: contact form submissions are not saved",
  "mail-delay": "mail: the first delivery is late, later ones are on time (flaky)",
} as const;

export type BugName = keyof typeof BUGS;
export const BUG_NAMES = Object.keys(BUGS) as BugName[];

export function parseBreakList(input: string): BugName[] {
  const parts = input.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.includes("all")) return [...BUG_NAMES];
  const unknown = parts.filter((p) => !(p in BUGS));
  if (unknown.length) throw new Error(`Unknown bug(s): ${unknown.join(", ")}. Valid: all, ${BUG_NAMES.join(", ")}`);
  return [...new Set(parts)] as BugName[];
}

export function dataDir(): string {
  return process.env.BW_DATA_DIR ?? path.resolve("data");
}

/** Writes the active bug list and resets the demo sites' dynamic state (users, mail, contacts) to a clean slate. */
export function applySeed(bugs: BugName[], dir = dataDir()): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const f of ["shop.json", "mail.json", "contacts.json"]) fs.rmSync(path.join(dir, f), { force: true });
  fs.writeFileSync(path.join(dir, "seed.json"), JSON.stringify({ break: bugs }, null, 2));
}
