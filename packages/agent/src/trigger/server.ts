import crypto from "node:crypto";
import http from "node:http";

/**
 * Deploy webhook: POST /trigger, body (optional JSON) `{ "flows": ["login-logout"] }`.
 *
 * BrowseWalker scheme (preferred): `X-BrowseWalker-Timestamp: <unix seconds>` and
 * `X-BrowseWalker-Signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<raw body>` with BW_WEBHOOK_SECRET.
 * Requests more than MAX_SKEW_SECONDS old (or ahead) are refused, and a signature is accepted only once.
 *
 * GitHub scheme: `X-Hub-Signature-256` over the raw body plus `X-GitHub-Delivery`. GitHub signs no timestamp,
 * so each delivery id is accepted only once while the server runs.
 */
export const MAX_BODY = 64 * 1024;
export const MAX_SKEW_SECONDS = 300;
export const PLACEHOLDER_SECRET = "change-me-webhook-secret";
/** How long a GitHub delivery id is remembered. */
const DELIVERY_TTL_MS = 24 * 3600 * 1000;

/** sha256=<hex> of the body, or of `<timestamp>.<body>` when a timestamp is given. */
export function sign(body: string | Buffer, secret: string, timestamp?: number | string): string {
  const payload = timestamp === undefined ? Buffer.from(body) : Buffer.concat([Buffer.from(`${timestamp}.`), Buffer.from(body)]);
  return "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/** Constant-time check of a sha256=<hex> signature. */
export function verifySignature(body: Buffer, header: string | undefined, secret: string, timestamp?: number | string): boolean {
  if (!header || !secret) return false;
  const want = Buffer.from(sign(body, secret, timestamp));
  const got = Buffer.from(header.trim());
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Remembers keys for a while so the same signed request cannot be used twice. */
export class ReplayGuard {
  private readonly seen = new Map<string, number>();

  /** True the first time a key is seen within its lifetime, false for a replay. */
  accept(key: string, ttlMs: number, now: number): boolean {
    for (const [k, expires] of this.seen) if (expires <= now) this.seen.delete(k);
    if (this.seen.has(key)) return false;
    this.seen.set(key, now + ttlMs);
    return true;
  }
}

type AuthResult = { ok: true } | { ok: false; error: string };

/** Checks one request against both schemes. `now` is in milliseconds. */
export function authenticate(
  headers: http.IncomingHttpHeaders,
  body: Buffer,
  secret: string,
  guard: ReplayGuard,
  now: number,
): AuthResult {
  const one = (name: string) => {
    const v = headers[name];
    return typeof v === "string" ? v.trim() : undefined;
  };
  const bwSig = one("x-browsewalker-signature");
  if (bwSig) {
    const ts = one("x-browsewalker-timestamp");
    if (!ts || !/^\d{1,12}$/.test(ts)) return { ok: false, error: "missing or invalid X-BrowseWalker-Timestamp" };
    if (Math.abs(now / 1000 - Number(ts)) > MAX_SKEW_SECONDS) return { ok: false, error: "stale timestamp" };
    if (!verifySignature(body, bwSig, secret, ts)) return { ok: false, error: "bad signature" };
    if (!guard.accept(`bw:${bwSig}`, MAX_SKEW_SECONDS * 1000, now)) return { ok: false, error: "replayed request" };
    return { ok: true };
  }
  const ghSig = one("x-hub-signature-256");
  if (ghSig) {
    const delivery = one("x-github-delivery");
    if (!delivery) return { ok: false, error: "missing X-GitHub-Delivery" };
    if (!verifySignature(body, ghSig, secret)) return { ok: false, error: "bad signature" };
    if (!guard.accept(`gh:${delivery}`, DELIVERY_TTL_MS, now)) return { ok: false, error: "replayed request" };
    return { ok: true };
  }
  return { ok: false, error: "missing signature" };
}

export interface TriggerRequest {
  flows?: string[];
  source: "webhook";
}

export type TriggerHandler = (req: TriggerRequest) => { status: number; body: Record<string, unknown> };

export interface TriggerServerOptions {
  secret: string;
  onTrigger: TriggerHandler;
  /** Extra read-only status for GET /health. */
  status?: () => Record<string, unknown>;
  /** Clock in milliseconds, for tests. */
  now?: () => number;
}

const send = (res: http.ServerResponse, status: number, body: Record<string, unknown>) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

export function createTriggerServer(o: TriggerServerOptions): http.Server {
  if (!o.secret || o.secret === PLACEHOLDER_SECRET) throw new Error("BW_WEBHOOK_SECRET is not set (or still the placeholder); refusing to start the webhook");
  const guard = new ReplayGuard();
  const now = o.now ?? Date.now;
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, ...(o.status?.() ?? {}) });
    if (url.pathname !== "/trigger") return send(res, 404, { error: "not found" });
    if (req.method !== "POST") return send(res, 405, { error: "use POST" });

    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) tooBig = true;
      else chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) return send(res, 413, { error: "body too large" });
      const body = Buffer.concat(chunks);
      const auth = authenticate(req.headers, body, o.secret, guard, now());
      if (!auth.ok) return send(res, 401, { error: auth.error });
      let flows: string[] | undefined;
      if (body.length) {
        try {
          const j = JSON.parse(body.toString("utf8")) as { flows?: unknown };
          if (j.flows !== undefined) {
            if (!Array.isArray(j.flows) || !j.flows.every((f) => typeof f === "string")) return send(res, 400, { error: "flows must be an array of flow ids" });
            flows = j.flows as string[];
          }
        } catch {
          return send(res, 400, { error: "body must be JSON" });
        }
      }
      const r = o.onTrigger({ flows, source: "webhook" });
      send(res, r.status, r.body);
    });
  });
}
