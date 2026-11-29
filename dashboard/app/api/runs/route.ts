import { readHistory } from "../../../lib/history";
import { killState } from "../../../lib/kill";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export function GET() {
  try {
    return Response.json({ runs: readHistory(), kill: killState() ?? null });
  } catch (e) {
    return Response.json({ runs: [], kill: killState() ?? null, error: (e as Error).message });
  }
}
