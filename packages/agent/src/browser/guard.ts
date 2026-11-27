import type { BrowserContext } from "playwright";

const ALWAYS_OK = new Set(["about:", "data:", "blob:"]);

export function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.origin === "null" ? null : u.origin;
  } catch {
    return null;
  }
}

/** True when the URL's origin is exactly one of the allowlisted origins (scheme, host and port). */
export function isAllowedUrl(url: string, allowedOrigins: readonly string[]): boolean {
  try {
    if (ALWAYS_OK.has(new URL(url).protocol)) return true;
  } catch {
    return false;
  }
  const o = originOf(url);
  if (!o) return false;
  return allowedOrigins.some((a) => originOf(a) === o);
}

export interface BlockedRequest {
  url: string;
  method: string;
  resourceType: string;
}

/**
 * Network-level guard: aborts every request whose origin is not allowlisted, whatever the page or the model tried.
 * Redirects are re-checked because Playwright routes each redirected request again.
 */
export async function installNetworkGuard(
  context: BrowserContext,
  allowedOrigins: readonly string[],
  onBlocked: (req: BlockedRequest) => void = () => {},
): Promise<void> {
  await context.route("**/*", async (route) => {
    const req = route.request();
    if (isAllowedUrl(req.url(), allowedOrigins)) return route.continue();
    onBlocked({ url: req.url(), method: req.method(), resourceType: req.resourceType() });
    await route.abort("blockedbyclient");
  });
  // `route()` does not see WebSocket connections, so they get their own check. A blocked socket never reaches the
  // server (connectToServer is not called) and the page sees it closed with 1008, policy violation.
  await context.routeWebSocket(
    () => true,
    async (ws) => {
      const url = ws.url();
      if (isAllowedUrl(webSocketToHttpUrl(url), allowedOrigins)) {
        ws.connectToServer();
        return;
      }
      onBlocked({ url, method: "GET", resourceType: "websocket" });
      await ws.close({ code: 1008, reason: "blocked by the BrowseWalker allowlist" });
    },
  );
}

/** ws://host and wss://host map to http://host and https://host for the allowlist check. */
export function webSocketToHttpUrl(url: string): string {
  return url.replace(/^ws(s?):/i, "http$1:");
}
