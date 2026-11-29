import path from "node:path";
import { latestRun, readNewLines, tracesDir } from "./files";

/**
 * Follows the newest run.jsonl and yields SSE frames: `event: run` when a newer run appears (the client resets),
 * then one `data:` frame per trace line. Pure polling over files, so it works across Docker containers.
 */
export function createTail(dir = tracesDir()) {
  let run: string | undefined;
  let offset = 0;
  return {
    poll(): string[] {
      const frames: string[] = [];
      const newest = latestRun(dir);
      if (newest && newest !== run) {
        run = newest;
        offset = 0;
        frames.push(`event: run\ndata: ${JSON.stringify({ run })}\n\n`);
      }
      if (!run) return frames;
      const r = readNewLines(path.join(dir, run, "run.jsonl"), offset);
      offset = r.offset;
      for (const l of r.lines) frames.push(`data: ${l}\n\n`);
      return frames;
    },
  };
}
