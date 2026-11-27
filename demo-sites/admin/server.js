import { cookies, esc, html, layout, readJson, redirect, serve, setCookie, token } from "../_shared/common.js";

const PORT = Number(process.env.PORT ?? 4003);
const ADMIN_USER = process.env.ADMIN_USER ?? "admin";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? "admin-test-pass";
const sessions = new Set();

serve("admin", PORT, (req, res, url, form) => {
  const authed = sessions.has(cookies(req).asid);
  const header = `<strong>Admin panel</strong> ${authed ? '<a href="/submissions">Submissions</a>' : ""}`;
  const page = (title, body, status = 200, headers = {}) => html(res, status, layout("admin", title, body, header), headers);
  if (url.pathname === "/login") {
    if (req.method === "POST") {
      if (form.username !== ADMIN_USER || form.password !== ADMIN_PASSWORD) return page("Log in", "<h1>Admin login</h1><p>Invalid credentials.</p>", 401);
      const sid = token();
      sessions.add(sid);
      return redirect(res, "/submissions", setCookie("asid", sid));
    }
    return page("Log in", `<h1>Admin login</h1><form method="post" action="/login">
<p><label for="username">Username</label> <input id="username" name="username"></p>
<p><label for="password">Password</label> <input id="password" name="password" type="password"></p>
<button type="submit">Log in</button></form>`);
  }
  if (url.pathname === "/submissions") {
    if (!authed) return redirect(res, "/login");
    const items = readJson("contacts.json", { items: [] }).items;
    const rows = items.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.email)}</td><td>${esc(i.message)}</td></tr>`).join("");
    return page("Submissions", `<h1>Contact submissions</h1>${items.length ? `<table><tr><th>Name</th><th>Email</th><th>Message</th></tr>${rows}</table>` : "<p>No submissions yet.</p>"}`);
  }
  redirect(res, authed ? "/submissions" : "/login");
});
