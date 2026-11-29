import crypto from "node:crypto";

/** Cookie that holds the dashboard token after the first visit with ?token=. */
export const TOKEN_COOKIE = "bw_dashboard_token";

export interface Presented {
  cookie?: string;
  /** Value of the Authorization header. */
  authorization?: string | null;
  /** Value of the ?token= query parameter. */
  query?: string | null;
}

/**
 * What to do with a request when BW_DASHBOARD_TOKEN is set:
 * - "ok": a valid cookie or Bearer header; let it through.
 * - "login": a valid ?token=; set the cookie and redirect to the same URL without the token.
 * - "deny": anything else.
 * With no token configured, everything is "ok".
 */
export function authorize(token: string | undefined, presented: Presented): "ok" | "login" | "deny" {
  if (!token) return "ok";
  const same = (value: string | null | undefined) => {
    if (!value) return false;
    const a = Buffer.from(value);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const bearer = presented.authorization?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  if (same(presented.cookie) || same(bearer)) return "ok";
  if (same(presented.query)) return "login";
  return "deny";
}
