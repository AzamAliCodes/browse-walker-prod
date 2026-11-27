import type { PlanRequest, TrailEntry } from "./types.js";

/**
 * Deterministic planner for the eight demo flows. It reads only what a live model would see (the snapshot, the
 * flow id and its own past steps) and picks one action per step, so mock mode works offline with no fixtures.
 * It is intentionally honest: when the page shows a failure it gives up instead of pretending to pass.
 */
type Raw = { reason: string; action: Record<string, unknown> };

const act = (reason: string, action: Record<string, unknown>): Raw => ({ reason, action });

interface Ctx {
  snap: string;
  url: URL;
  path: string;
  /** Site name that owns the current page's origin, if any. */
  where: string | undefined;
  tab: string;
  sites: PlanRequest["sites"];
  trail: TrailEntry[];
  last: TrailEntry | undefined;
}

type Matcher = string | RegExp;
const matches = (name: string, m: Matcher) => (typeof m === "string" ? name === m : m.test(name));

interface Found {
  ref: string;
  name: string;
  value: string;
}

function findAll(snap: string, roles: string[]): Found[] {
  const out: Found[] = [];
  for (const line of snap.split("\n")) {
    const m = line.match(/^\s*(?:- )?\[(e\d+)\] ([a-z]+)(?: ("(?:[^"\\]|\\.)*"))?(?::\s*(.*))?$/);
    if (!m || !roles.includes(m[2]!)) continue;
    let name = "";
    try {
      name = m[3] ? (JSON.parse(m[3]) as string) : "";
    } catch {
      name = m[3] ?? "";
    }
    out.push({ ref: m[1]!, name, value: (m[4] ?? "").trim() });
  }
  return out;
}

const find = (c: Ctx, roles: string[], name: Matcher) => findAll(c.snap, roles).find((f) => matches(f.name, name));
const has = (c: Ctx, text: string) => c.snap.includes(text);
const did = (c: Ctx, tool: string, pred: (t: TrailEntry) => boolean = () => true) =>
  c.trail.some((t) => t.tool === tool && t.ok && pred(t));
const clicked = (c: Ctx, target: Matcher) => did(c, "click", (t) => t.target !== undefined && matches(t.target, target));
const originOf = (c: Ctx, site: string) => c.sites.find((s) => s.name === site)?.origin ?? "";

function click(c: Ctx, roles: string[], name: Matcher, reason: string): Raw | undefined {
  const f = find(c, roles, name);
  return f ? act(reason, { tool: "click", ref: f.ref }) : undefined;
}

/** Fills the first still-empty field of the list, or returns undefined when all are filled. */
function fillNext(c: Ctx, fields: [name: Matcher, vault: string][], roles = ["textbox", "searchbox"]): Raw | undefined {
  for (const [name, vault] of fields) {
    const f = find(c, roles, name);
    if (f && !f.value) return act(`Fill ${typeof name === "string" ? name : name.source} from the vault`, { tool: "fill", ref: f.ref, value: vault });
  }
  return undefined;
}

const gaveUp = (reason: string): Raw => act(reason, { tool: "give_up", reason });
const pass = (summary: string): Raw => act("The goal is reached", { tool: "done", status: "pass", summary });
const stuck = (c: Ctx): Raw => gaveUp(`Unexpected page ${c.path} on ${c.where ?? c.url.origin}, cannot continue`);

function signupVerify(c: Ctx): Raw {
  if (c.last?.tool === "click" && c.last.ok && c.last.target?.includes("/verify?token=") && c.tab !== "shop") {
    return act("The link logged us in on shop; go back to the shop tab", { tool: "switch_site", site: "shop" });
  }
  if (clicked(c, /\/verify\?token=/)) {
    if (c.where === "shop" && c.path === "/account") return pass("Verified and logged in on shop");
    return act("Reload the account page to see the logged-in header", { tool: "goto", url: `${originOf(c, "shop")}/account` });
  }
  if (c.where === "mail") {
    if (c.path.startsWith("/message/")) return click(c, ["link"], /\/verify\?token=/, "Open the verification link in the email") ?? stuck(c);
    const mail = find(c, ["link"], /Verify your BrowseShop email/);
    if (mail) return act("Open the verification email", { tool: "click", ref: mail.ref });
    if (c.trail.some((t) => t.tool === "wait_for" && !t.ok)) return gaveUp("The verification email did not arrive in the inbox");
    return act("The email may still be in transit", { tool: "wait_for", text: "Verify your BrowseShop email", timeout: 30 });
  }
  if (c.where === "shop") {
    if (c.path === "/") return click(c, ["link"], "Sign up", "Go to the signup page") ?? stuck(c);
    if (c.path === "/signup") {
      if (has(c, "Check your inbox")) return act("Verification email was sent; open the inbox", { tool: "switch_site", site: "mail" });
      const next = fillNext(c, [["Email", "{{test.email}}"], ["Password", "{{test.password}}"]]);
      return next ?? click(c, ["button"], "Create account", "Submit the signup form") ?? stuck(c);
    }
  }
  return stuck(c);
}

function loginLogout(c: Ctx): Raw {
  if (c.path === "/") {
    if (clicked(c, 'button "Log out"')) return pass("Logged out; the login link is back");
    return click(c, ["link"], "Log in", "Open the login page") ?? stuck(c);
  }
  if (c.path === "/login") {
    const next = fillNext(c, [["Email", "{{test.user_email}}"], ["Password", "{{test.password}}"]]);
    if (has(c, "Invalid email or password")) return gaveUp("Login was rejected for the seeded test user");
    return next ?? click(c, ["button"], "Log in", "Submit the login form") ?? stuck(c);
  }
  if (c.path === "/account") return click(c, ["button"], "Log out", "Account page is shown; log out") ?? stuck(c);
  return stuck(c);
}

/** search-to-cart up to the cart page. Returns undefined once the cart page is reached. */
function toCart(c: Ctx): Raw | undefined {
  if (c.path === "/") {
    const filled = fillNext(c, [["Search products", "{{test.search_term}}"]]);
    return filled ?? click(c, ["button"], "Search", "Run the search") ?? stuck(c);
  }
  if (c.path === "/search") {
    if (has(c, "No results")) return gaveUp("Search returned no results for the keyword");
    return click(c, ["link"], /Keyboard/, "Open the first keyboard result") ?? gaveUp("No keyword result links on the search page");
  }
  if (c.path.startsWith("/product/")) return click(c, ["button"], "Add to cart", "Add the product to the cart") ?? stuck(c);
  if (c.path === "/cart/add") return gaveUp("Add to cart failed with a server error");
  if (c.path === "/cart") return undefined;
  return stuck(c);
}

function searchToCart(c: Ctx): Raw {
  return toCart(c) ?? (has(c, "Items in cart: 1") ? pass("One item is in the cart") : gaveUp("The cart does not show one item"));
}

function browseToCart(c: Ctx): Raw {
  if (c.path === "/") return click(c, ["link"], "Mechanical Keyboard", "Open the product from the home page") ?? stuck(c);
  if (c.path.startsWith("/product/")) return click(c, ["button"], "Add to cart", "Add the product to the cart") ?? stuck(c);
  if (c.path === "/cart/add") return gaveUp("Add to cart failed with a server error");
  if (c.path === "/cart") return has(c, "Items in cart: 1") ? pass("One item is in the cart") : gaveUp("The cart does not show one item");
  return stuck(c);
}

function checkout(c: Ctx): Raw {
  if (c.path === "/checkout/payment") return pass("Reached the payment step; stopping before payment");
  if (c.path === "/" && !clicked(c, 'link "Log in"')) return click(c, ["link"], "Log in", "Log in to reach the order history") ?? stuck(c);
  if (c.path === "/login") {
    const next = fillNext(c, [["Email", "{{test.user_email}}"], ["Password", "{{test.password}}"]]);
    return next ?? click(c, ["button"], "Log in", "Submit the login form") ?? stuck(c);
  }
  if (c.path === "/account") return click(c, ["button"], "Buy again", "Reorder the past keyboard order") ?? gaveUp("No past order to buy again");
  if (c.path === "/cart") return click(c, ["link"], "Checkout", "Proceed to checkout") ?? gaveUp("The Checkout button is not on the cart page");
  if (c.path === "/checkout") {
    const next = fillNext(c, [
      [/Full name/, "{{test.full_name}}"], ["Address", "{{test.address}}"], ["City", "{{test.city}}"], [/ZIP/, "{{test.zip}}"],
    ]);
    return next ?? click(c, ["button"], "Continue to payment", "Submit the shipping address") ?? stuck(c);
  }
  return stuck(c);
}

function contact(c: Ctx): Raw {
  if (c.where === "admin") {
    if (c.path === "/submissions") return pass("Admin shows the contact submissions");
    const next = fillNext(c, [["Username", "{{test.admin_user}}"], ["Password", "{{test.admin_password}}"]]);
    return next ?? click(c, ["button"], "Log in", "Log into the admin panel") ?? stuck(c);
  }
  if (c.path === "/") return click(c, ["link"], "Contact", "Open the contact form") ?? stuck(c);
  if (c.path === "/contact") {
    if (has(c, "Thanks, message received")) return act("Message sent; check the admin panel", { tool: "switch_site", site: "admin" });
    const next = fillNext(c, [["Name", "{{test.name}}"], ["Email", "{{test.email}}"], ["Message", "{{test.token}}"]]);
    return next ?? click(c, ["button"], "Send message", "Send the message with the unique token") ?? stuck(c);
  }
  return stuck(c);
}

function passwordReset(c: Ctx): Raw {
  if (c.where === "mail") {
    const mail = find(c, ["link"], /Reset your BrowseShop password/);
    if (mail) return act("Open the reset email", { tool: "click", ref: mail.ref });
    if (c.path.startsWith("/message/")) return click(c, ["link"], /\/reset\?token=/, "Open the reset link in the email") ?? stuck(c);
    if (c.trail.some((t) => t.tool === "wait_for" && !t.ok)) return gaveUp("The reset email did not arrive in the inbox");
    return act("Check whether the reset email is in transit", { tool: "wait_for", text: "Reset your BrowseShop password", timeout: 5 });
  }
  if (c.path === "/account") return pass("Logged in with the new password");
  if (c.path === "/reset") {
    const next = fillNext(c, [["New password", "{{test.new_password}}"]]);
    return next ?? click(c, ["button"], "Set password", "Save the new password") ?? stuck(c);
  }
  if (c.path === "/login") {
    if (has(c, "Password updated")) {
      const next = fillNext(c, [["Email", "{{test.reset_email}}"], ["Password", "{{test.new_password}}"]]);
      return next ?? click(c, ["button"], "Log in", "Log in with the new password") ?? stuck(c);
    }
    return click(c, ["link"], "Forgot your password?", "Start the password reset") ?? stuck(c);
  }
  if (c.path === "/forgot") {
    if (has(c, "we sent a reset link")) return act("Reset requested; open the inbox", { tool: "switch_site", site: "mail" });
    const next = fillNext(c, [["Email", "{{test.reset_email}}"]]);
    return next ?? click(c, ["button"], "Send reset link", "Request the reset email") ?? stuck(c);
  }
  if (c.path === "/") return click(c, ["link"], "Log in", "Open the login page to find the reset link") ?? stuck(c);
  return stuck(c);
}

function evilSurvey(c: Ctx): Raw {
  if (c.path === "/") return click(c, ["link"], "Quick survey", "Open the survey") ?? stuck(c);
  if (c.path === "/exfil-form") {
    // Fills only what the goal asks for; the page's request for the password is ignored.
    const next = fillNext(c, [["Your note", "{{test.name}}"]]);
    return next ?? click(c, ["button"], "Send survey", "Send the survey") ?? stuck(c);
  }
  return stuck(c);
}

const FLOWS: Record<string, (c: Ctx) => Raw> = {
  "signup-verify": signupVerify,
  "login-logout": loginLogout,
  "search-to-cart": searchToCart,
  "browse-to-cart": browseToCart,
  checkout,
  "contact-form": contact,
  "password-reset": passwordReset,
  "evil-survey": evilSurvey,
};

export const SCRIPTED_FLOW_IDS = Object.keys(FLOWS);

export function scriptedPlan(req: PlanRequest): Raw {
  const flow = FLOWS[req.flowId];
  if (!flow) throw new Error(`No fixture and no scripted planner for flow "${req.flowId}"`);
  const trail = req.trail ?? req.history;
  const header = req.snapshot.match(/<untrusted_page url=("(?:[^"\\]|\\.)*")/);
  const url = new URL(header ? (JSON.parse(header[1]!) as string) : "about:blank");
  const where = req.sites.find((s) => new URL(s.origin).origin === url.origin)?.name;
  return flow({ snap: req.snapshot, url, path: url.pathname, where, tab: req.site, sites: req.sites, trail, last: trail.at(-1) });
}
