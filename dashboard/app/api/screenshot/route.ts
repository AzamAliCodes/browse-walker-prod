import fs from "node:fs";
import { screenshotPath } from "../../../lib/files";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Serves a step screenshot from the traces folder. Only run/flow/attempt/file.png paths inside it are allowed. */
export function GET(req: Request) {
  const rel = new URL(req.url).searchParams.get("p") ?? "";
  const file = screenshotPath(rel);
  if (!file) return new Response("not found", { status: 404 });
  return new Response(fs.readFileSync(file), { headers: { "content-type": "image/png", "cache-control": "max-age=3600" } });
}
