import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";

export const DATA_DIR = process.env.BW_DATA_DIR ?? path.resolve("data");
export const SHOP_ORIGIN = process.env.SHOP_ORIGIN ?? "http://localhost:4001";
export const MAIL_DELAY_MS = Number(process.env.MAIL_DELAY_MS ?? 45000);

export function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), "utf8"));
  } catch {
    return structuredClone(fallback);
  }
}

export function writeJson(name, value) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, name), JSON.stringify(value, null, 2));
}

/** Seeded bugs currently switched on (written by `browsewalker seed`). */
export function breaks() {
  return new Set(readJson("seed.json", { break: [] }).break);
}

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const token = () => crypto.randomBytes(12).toString("hex");

export function field(id, label, type = "text", extra = "") {
  return `<p><label for="${id}">${esc(label)}</label> <input id="${id}" name="${id}" type="${type}" ${extra}></p>`;
}

export function layout(site, title, body, header = "") {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} | ${esc(site)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem}header{display:flex;gap:1rem;align-items:center;border-bottom:1px solid #ccc;margin-bottom:1rem;padding-bottom:.5rem}header form{display:inline}label{display:inline-block;min-width:8rem}</style>
</head><body><header>${header}</header><main>${body}</main></body></html>`;
}

export async function readForm(req) {
  if (req.method !== "POST") return {};
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
}

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export const html = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
  res.end(body);
};

export const redirect = (res, location, headers = {}) => {
  res.writeHead(303, { location, ...headers });
  res.end();
};

export const setCookie = (name, value) => ({
  "set-cookie": `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax`,
});

/** Append an email to the shared mail store. Honours the flaky-delay seed: first delivery late, later ones on time. */
export function deliverMail(to, subject, body) {
  const store = readJson("mail.json", { emails: [], count: 0 });
  const delayed = breaks().has("mail-delay") && store.count === 0;
  const now = Date.now();
  store.emails.push({
    id: store.emails.length + 1,
    to,
    subject,
    body,
    created: now,
    deliverAt: delayed ? now + MAIL_DELAY_MS : now,
  });
  store.count += 1;
  writeJson("mail.json", store);
}

export function serve(name, port, handler) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    try {
      if (url.pathname === "/health") {
        res.writeHead(200, { "content-type": "text/plain" });
        return res.end("ok");
      }
      const form = await readForm(req);
      await handler(req, res, url, form);
    } catch (err) {
      console.error(name, err);
      html(res, 500, layout(name, "Error", "<h1>Server error</h1>"));
    }
  });
  server.listen(port, () => console.log(`${name} listening on ${port}`));
  return server;
}
