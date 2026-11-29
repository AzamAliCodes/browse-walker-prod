import { NextResponse, type NextRequest } from "next/server";
import { authorize, TOKEN_COOKIE } from "./lib/auth";

// Node runtime so BW_DASHBOARD_TOKEN is read at request time, not baked in at build time.
export const config = { matcher: "/:path*", runtime: "nodejs" };

/** Optional token auth for every page and API route, the kill endpoint included. Off when BW_DASHBOARD_TOKEN is empty. */
export function middleware(req: NextRequest) {
  const token = process.env.BW_DASHBOARD_TOKEN;
  const verdict = authorize(token, {
    cookie: req.cookies.get(TOKEN_COOKIE)?.value,
    authorization: req.headers.get("authorization"),
    query: req.nextUrl.searchParams.get("token"),
  });
  if (verdict === "ok") return NextResponse.next();
  if (verdict === "login") {
    const clean = req.nextUrl.clone();
    clean.searchParams.delete("token");
    const res = NextResponse.redirect(clean);
    // SameSite=Strict keeps other sites from sending the cookie, so they cannot POST the kill button either.
    res.cookies.set(TOKEN_COOKIE, token!, { httpOnly: true, sameSite: "strict", path: "/" });
    return res;
  }
  return new NextResponse("Unauthorized. Open the dashboard once with ?token=<BW_DASHBOARD_TOKEN>, or send Authorization: Bearer <token>.", {
    status: 401,
    headers: { "content-type": "text/plain" },
  });
}
