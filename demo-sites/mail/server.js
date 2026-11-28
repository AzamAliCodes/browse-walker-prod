import { esc, html, layout, readJson, serve } from "../_shared/common.js";

const PORT = Number(process.env.PORT ?? 4002);
const linkify = (text) => esc(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');

// Webmail UI only: HTML pages, no JSON API. Mail arrives through the shared store written by the shop.
serve("mail", PORT, (req, res, url) => {
  const header = `<a href="/"><strong>BrowseMail</strong></a> <a href="/">Inbox</a>`;
  const page = (title, body, status = 200) => html(res, status, layout("mail", title, body, header));
  const delivered = readJson("mail.json", { emails: [] }).emails.filter((m) => m.deliverAt <= Date.now());
  const m = url.pathname.match(/^\/message\/(\d+)$/);
  if (m) {
    const msg = delivered.find((x) => x.id === Number(m[1]));
    if (!msg) return page("Not found", "<h1>Message not found</h1>", 404);
    return page(msg.subject, `<h1>${esc(msg.subject)}</h1><p>To: ${esc(msg.to)}</p><p>${linkify(msg.body)}</p><p><a href="/">Back to inbox</a></p>`);
  }
  const rows = [...delivered]
    .reverse()
    .map((x) => `<li><a href="/message/${x.id}">${esc(x.subject)}</a> to ${esc(x.to)}</li>`)
    .join("");
  page("Inbox", `<h1>Inbox</h1>${rows ? `<ul>${rows}</ul>` : "<p>No messages.</p>"}`);
});
