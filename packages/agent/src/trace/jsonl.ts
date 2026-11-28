import fs from "node:fs";
import path from "node:path";
import type { EventInput, EventSink, TraceEvent } from "./events.js";
import { Redactor } from "./redact.js";

export const defaultTracesDir = (env: NodeJS.ProcessEnv = process.env) => env.BW_TRACES_DIR ?? "traces";

/** Directory for one run: traces/<run-id>/. */
export const runDir = (tracesDir: string, runId: string) => path.join(tracesDir, runId);

/** Directory for one attempt's screenshots and Playwright trace: traces/<run-id>/<flow>/a<attempt>/. */
export const attemptDir = (tracesDir: string, runId: string, flow: string, attempt: number) => path.join(tracesDir, runId, flow, `a${attempt}`);

/**
 * Appends one redacted JSON object per line to traces/<run-id>/run.jsonl.
 * Writes are synchronous so a kill or crash never loses the events before it.
 */
export class JsonlSink implements EventSink {
  readonly file: string;

  constructor(
    readonly tracesDir: string,
    readonly runId: string,
    readonly redactor = new Redactor(),
  ) {
    fs.mkdirSync(runDir(tracesDir, runId), { recursive: true });
    this.file = path.join(runDir(tracesDir, runId), "run.jsonl");
  }

  emit(e: EventInput): void {
    const ev: TraceEvent = { ts: new Date().toISOString(), run: this.runId, ...e };
    fs.appendFileSync(this.file, this.redactor.redact(JSON.stringify(ev)) + "\n");
  }
}

export function readTrace(tracesDir: string, runId: string): TraceEvent[] {
  const file = path.join(runDir(tracesDir, runId), "run.jsonl");
  if (!fs.existsSync(file)) throw new Error(`No trace for run ${runId} (looked for ${file})`);
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as TraceEvent);
}
