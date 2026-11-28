import type { EventInput, EventSink } from "./events.js";
import type { Redactor } from "./redact.js";

/** Short human-readable progress lines on stderr. */
export class ConsoleSink implements EventSink {
  constructor(private readonly out: (line: string) => void = (l) => process.stderr.write(l + "\n")) {}

  emit(e: EventInput): void {
    const where = e.flow ? `[${e.flow}${e.attempt && e.attempt > 1 ? ` #${e.attempt}` : ""}${e.step ? ` s${e.step}` : ""}]` : "";
    switch (e.type) {
      case "flow_start":
        return this.out(`${where} start: ${String(e.goal ?? "")}`);
      case "plan":
        return this.out(`${where} ${e.tool} ${JSON.stringify(e.args)}  (${e.reason})`);
      case "policy":
        if (e.policy === "deny") this.out(`${where} POLICY DENY ${e.rule}: ${e.reason}`);
        return;
      case "tool_call":
        if (e.result && e.result !== "ok") this.out(`${where}   -> ${e.result}`);
        return;
      case "expect":
        return this.out(`${where} expect ${e.ok ? "ok" : "FAILED"}: ${String(e.detail)}`);
      case "kill":
        return this.out(`KILL: ${String(e.reason ?? "kill switch triggered")}`);
      default:
        return;
    }
  }
}

export class MultiSink implements EventSink {
  constructor(private readonly sinks: EventSink[]) {}
  emit(e: EventInput): void {
    for (const s of this.sinks) s.emit(e);
  }
}

/** Scrubs secrets from every event before passing it on. */
export class RedactingSink implements EventSink {
  constructor(
    private readonly inner: EventSink,
    private readonly redactor: Redactor,
  ) {}
  emit(e: EventInput): void {
    this.inner.emit(this.redactor.redactValue(e));
  }
}
