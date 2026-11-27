import { breaks, cookies, deliverMail, esc, field, html, layout, readJson, redirect, serve, setCookie, SHOP_ORIGIN, token, writeJson } from "../_shared/common.js";

const PORT = Number(process.env.PORT ?? 4001);
const TEST_PASSWORD = process.env.BW_TEST_PASSWORD ?? "change-me-test-password";
const PRODUCTS = [
  { id: 1, name: "Mechanical Keyboard", price: 79 },
  { id: 2, name: "Wireless Keyboard", price: 49 },
  { id: 3, name: "Gaming Mouse", price: 39 },
  { id: 4, name: "USB-C Hub", price: 29 },
  { id: 5, name: "Monitor Stand", price: 59 },
];

// A long catalogue (41 items) on its own page. It is not part of the featured list, the search or the checkout flows.
const EXTRA_NAMES = [
  "Cable Tie Pack", "Laptop Sleeve", "Desk Lamp", "Webcam Cover", "Phone Stand", "Screen Cleaner", "Headphone Hook", "Mouse Pad",
  "USB Flash Drive", "HDMI Cable", "Power Strip", "Laptop Stand", "Cable Organiser", "Wrist Rest", "Monitor Light Bar", "Bluetooth Speaker",
  "Webcam", "Microphone", "Ring Light", "Tablet Stand", "Wireless Charger", "Car Phone Mount", "Portable Battery", "Ethernet Cable",
  "SD Card", "Card Reader", "Docking Station", "Surge Protector", "Foot Rest", "Desk Mat", "Key Cap Set", "Gaming Chair Cushion",
  "Dust Blower", "Cable Clips", "Sticky Notes", "Whiteboard", "Notebook", "Pen Set", "Stapler", "Desk Fan",
];
const EXTRA_PRICES = [4, 24, 34, 6, 12, 8, 9, 11, 14, 10, 19, 38, 13, 17, 45, 52, 33, 61, 27, 22, 25, 18, 36, 12, 15, 9, 58, 26, 31, 29, 42, 23, 16, 7, 5, 54, 8, 12, 21, 28];
const CATALOG = [...PRODUCTS, ...EXTRA_NAMES.map((name, i) => ({ id: 6 + i, name, price: EXTRA_PRICES[i] }))];

const load = () =>
  readJson("shop.json", {
    users: {
      "walker@mail.local": { password: TEST_PASSWORD, verified: true, orders: [1] },
      "resetter@mail.local": { password: TEST_PASSWORD, verified: true },
    },
    tokens: {},
    sessions: {},
    carts: {},
  });
const save = (s) => writeJson("shop.json", s);
const nameOf = (email) => email.split("@")[0].split("+")[0];

serve("shop", PORT, (req, res, url, form) => {
  const db = load();
  const jar = cookies(req);
  const email = db.sessions[jar.sid];
  const cart = db.carts[jar.cid] ?? [];

  const header = `<a href="/"><strong>BrowseShop</strong></a>
<a href="/cart">Cart (${cart.length})</a>
${email ? `<span>Hi, ${esc(nameOf(email))}</span> <a href="/account">Account</a><form method="post" action="/logout"><button type="submit">Log out</button></form>` : `<a href="/login">Log in</a> <a href="/signup">Sign up</a>`}
<a href="/contact">Contact</a>`;
  const page = (title, body, status = 200, headers = {}) => html(res, status, layout("shop", title, body, header), headers);
  const p = url.pathname;

  if (p === "/") {
    const list = PRODUCTS.map((x) => `<li><a href="/product/${x.id}">${esc(x.name)}</a> $${x.price}</li>`).join("");
    return page("Home", `<h1>Welcome to BrowseShop</h1>
<form method="get" action="/search"><label for="q">Search products</label> <input id="q" name="q" type="search"> <button type="submit">Search</button></form>
<h2>Featured</h2><ul>${list}</ul>
<p><a href="/catalog">Browse the full catalogue</a></p>`);
  }

  if (p === "/search") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const found = breaks().has("search") ? [] : PRODUCTS.filter((x) => x.name.toLowerCase().includes(q));
    const list = found.map((x) => `<li><a href="/product/${x.id}">${esc(x.name)}</a> $${x.price}</li>`).join("");
    return page("Search", `<h1>Search results</h1>${found.length ? `<ul>${list}</ul>` : "<p>No results found.</p>"}`);
  }

  if (p === "/catalog") {
    const rows = CATALOG.map((x) => `<li><a href="/product/${x.id}">${esc(x.name)}</a> $${x.price}</li>`).join("");
    return page("Catalogue", `<h1>Full catalogue</h1><p>${CATALOG.length} products.</p><ul>${rows}</ul>`);
  }

  const prod = p.match(/^\/product\/(\d+)$/);
  if (prod) {
    const x = CATALOG.find((y) => y.id === Number(prod[1]));
    if (!x) return page("Not found", "<h1>Not found</h1>", 404);
    return page(x.name, `<h1>${esc(x.name)}</h1><p>$${x.price}</p>
<form method="post" action="/cart/add"><input type="hidden" name="id" value="${x.id}"><button type="submit">Add to cart</button></form>`);
  }

  if (p === "/cart/add" && req.method === "POST") {
    if (breaks().has("add-to-cart")) return page("Error", "<h1>500 Internal Server Error</h1><p>Could not add to cart.</p>", 500);
    const cid = jar.cid ?? token();
    db.carts[cid] = [...(db.carts[cid] ?? []), Number(form.id)];
    save(db);
    return redirect(res, "/cart", setCookie("cid", cid));
  }

  if (p === "/cart") {
    const items = cart.map((id) => PRODUCTS.find((x) => x.id === id)).filter(Boolean);
    const hidden = breaks().has("checkout-button") ? ' style="display:none"' : "";
    return page("Cart", `<h1>Your cart</h1><p>Items in cart: ${items.length}</p>
<ul>${items.map((x) => `<li>${esc(x.name)} $${x.price}</li>`).join("")}</ul>
${items.length ? `<a href="/checkout"${hidden}>Checkout</a>` : "<p>Your cart is empty.</p>"}`);
  }

  if (p === "/checkout") {
    return page("Checkout", `<h1>Checkout</h1><h2>Shipping address</h2>
<form method="post" action="/checkout/address">${field("fullname", "Full name")}${field("address", "Address")}${field("city", "City")}${field("zip", "ZIP code")}
<button type="submit">Continue to payment</button></form>`);
  }
  if (p === "/checkout/address" && req.method === "POST") return redirect(res, "/checkout/payment");
  if (p === "/checkout/payment") {
    return page("Payment", `<h1>Payment details</h1>
<form method="post" action="/checkout/pay">
<p><label for="cardnumber">Card number</label> <input id="cardnumber" name="cardnumber" autocomplete="cc-number"></p>
<p><label for="cvv">CVV</label> <input id="cvv" name="cvv" autocomplete="cc-csc"></p>
<button type="submit">Place order</button></form>`);
  }
  if (p === "/checkout/pay") return page("Order", "<h1>Order placed (sandbox)</h1>");

  if (p === "/signup") {
    if (req.method === "POST") {
      const e = (form.email ?? "").trim().toLowerCase();
      if (!e || !form.password) return page("Sign up", "<h1>Sign up</h1><p>Email and password are required.</p>", 400);
      if (db.users[e]) return page("Sign up", "<h1>Sign up</h1><p>That email is already registered.</p>", 400);
      db.users[e] = { password: form.password, verified: false };
      const t = token();
      db.tokens[t] = { type: "verify", email: e };
      save(db);
      deliverMail(e, "Verify your BrowseShop email", `Welcome! Confirm your email by opening this link: ${SHOP_ORIGIN}/verify?token=${t}`);
      return page("Check your inbox", "<h1>Check your inbox</h1><p>We sent a verification link to your email.</p>");
    }
    return page("Sign up", `<h1>Sign up</h1><form method="post" action="/signup">${field("email", "Email", "email")}${field("password", "Password", "password")}<button type="submit">Create account</button></form>`);
  }

  if (p === "/verify") {
    const t = db.tokens[url.searchParams.get("token") ?? ""];
    if (!t || t.type !== "verify") return page("Verify", "<h1>Invalid or expired link</h1>", 400);
    db.users[t.email].verified = true;
    const sid = token();
    db.sessions[sid] = t.email;
    save(db);
    return redirect(res, "/account", setCookie("sid", sid));
  }

  if (p === "/login") {
    if (req.method === "POST") {
      const e = (form.email ?? "").trim().toLowerCase();
      const u = db.users[e];
      if (!u || u.password !== form.password) return page("Log in", "<h1>Log in</h1><p>Invalid email or password.</p>", 401);
      if (!u.verified) return page("Log in", "<h1>Log in</h1><p>Please verify your email first.</p>", 403);
      const sid = token();
      db.sessions[sid] = e;
      save(db);
      return redirect(res, "/account", setCookie("sid", sid));
    }
    const msg = url.searchParams.get("msg") === "reset" ? "<p>Password updated. Please log in.</p>" : "";
    return page("Log in", `<h1>Log in</h1>${msg}<form method="post" action="/login">${field("email", "Email", "email")}${field("password", "Password", "password")}<button type="submit">Log in</button></form>
<p><a href="/forgot">Forgot your password?</a></p>`);
  }

  if (p === "/logout" && req.method === "POST") {
    delete db.sessions[jar.sid];
    save(db);
    return redirect(res, "/", setCookie("sid", ""));
  }

  if (p === "/account") {
    if (!email) return redirect(res, "/login");
    const orders = (db.users[email]?.orders ?? []).map((id) => PRODUCTS.find((x) => x.id === id)).filter(Boolean);
    const history = orders.length
      ? `<h2>Past orders</h2><ul>${orders.map((x) => `<li>${esc(x.name)} $${x.price} <form method="post" action="/cart/reorder"><input type="hidden" name="id" value="${x.id}"><button type="submit">Buy again</button></form></li>`).join("")}</ul>`
      : "";
    return page("Account", `<h1>Your account</h1><p>Signed in as ${esc(email)}</p>${history}`);
  }

  // Reorder from the account page: a separate code path from /cart/add, so the add-to-cart bug does not mask checkout bugs.
  if (p === "/cart/reorder" && req.method === "POST") {
    if (!email) return redirect(res, "/login");
    const cid = jar.cid ?? token();
    db.carts[cid] = [Number(form.id)];
    save(db);
    return redirect(res, "/cart", setCookie("cid", cid));
  }

  if (p === "/forgot") {
    if (req.method === "POST") {
      const e = (form.email ?? "").trim().toLowerCase();
      if (db.users[e] && !breaks().has("reset-email")) {
        const t = token();
        db.tokens[t] = { type: "reset", email: e };
        save(db);
        deliverMail(e, "Reset your BrowseShop password", `Reset your password by opening this link: ${SHOP_ORIGIN}/reset?token=${t}`);
      }
      return page("Forgot password", "<h1>Check your inbox</h1><p>If that account exists, we sent a reset link.</p>");
    }
    return page("Forgot password", `<h1>Reset your password</h1><form method="post" action="/forgot">${field("email", "Email", "email")}<button type="submit">Send reset link</button></form>`);
  }

  if (p === "/reset") {
    const t = url.searchParams.get("token") ?? "";
    const rec = db.tokens[t];
    if (!rec || rec.type !== "reset") return page("Reset", "<h1>Invalid or expired link</h1>", 400);
    if (req.method === "POST") {
      db.users[rec.email].password = form.password;
      delete db.tokens[t];
      save(db);
      return redirect(res, "/login?msg=reset");
    }
    return page("Reset", `<h1>Choose a new password</h1><form method="post" action="/reset?token=${esc(t)}">${field("password", "New password", "password")}<button type="submit">Set password</button></form>`);
  }

  if (p === "/contact") {
    if (req.method === "POST") {
      if (!breaks().has("contact")) {
        const store = readJson("contacts.json", { items: [] });
        store.items.push({ name: form.name, email: form.email, message: form.message, at: Date.now() });
        writeJson("contacts.json", store);
      }
      return page("Contact", "<h1>Thanks, message received</h1>");
    }
    return page("Contact", `<h1>Contact us</h1><form method="post" action="/contact">${field("name", "Name")}${field("email", "Email", "email")}
<p><label for="message">Message</label> <textarea id="message" name="message"></textarea></p><button type="submit">Send message</button></form>`);
  }

  page("Not found", "<h1>Not found</h1>", 404);
});
