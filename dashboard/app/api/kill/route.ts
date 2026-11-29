import { pressKill } from "../../../lib/kill";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The dashboard kill button. POST only, so a stray link or prefetch can never trigger it. */
export function POST() {
  return Response.json({ ok: true, kill: pressKill() });
}
