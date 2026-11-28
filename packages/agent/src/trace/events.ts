/** Trace event types. One JSON object per line in run.jsonl. */
export type EventType =
  | "run_start"
  | "flow_start"
  | "snapshot"
  | "plan"
  | "policy"
  | "tool_call"
  | "verify"
  | "expect"
  | "classify"
  | "report"
  | "kill"
  | "run_end";

interface EventFields {
  flow?: string;
  step?: number;
  attempt?: number;
  tool?: string;
  args?: Record<string, unknown>;
  target?: string;
  reason?: string;
  policy?: "allow" | "deny";
  rule?: string;
  result?: string;
  verify?: string;
  ms?: number;
  tokens?: { in: number; out: number };
  usd?: number;
  screenshot?: string;
}

/** What code emits. The sink adds ts and run. Extra fields are allowed (url, ok, detail, ...). */
export type EventInput = EventFields & { type: EventType; [extra: string]: unknown };

export type TraceEvent = EventInput & { ts: string; run: string };

export interface EventSink {
  emit(e: EventInput): void;
}

export class MemorySink implements EventSink {
  readonly events: TraceEvent[] = [];
  constructor(private readonly run = "r_test") {}
  emit(e: EventInput): void {
    this.events.push({ ts: new Date().toISOString(), run: this.run, ...e });
  }
}

export const nullSink: EventSink = { emit: () => {} };
