import type { EventSink } from "../trace/events.js";
import { readKill } from "./killfile.js";

/**
 * One AbortController for the whole run. Every trigger ends here, the signal reaches the loop, the model call
 * and each browser context, and the kill event is emitted once, before anything else happens.
 */
export class KillSwitch {
  private readonly controller = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  killedAt: number | undefined;

  constructor(private readonly events?: EventSink) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get killed(): boolean {
    return this.controller.signal.aborted;
  }

  trigger(source: string, reason = "kill switch triggered"): void {
    if (this.killed) return;
    this.killedAt = Date.now();
    this.events?.emit({ type: "kill", source, reason });
    this.controller.abort(new Error(`killed: ${reason}`));
  }

  /** Polls the kill file. 200 ms keeps kill-to-stop well under the 2 s target. */
  watchFile(file: string, intervalMs = 200): this {
    const check = () => {
      const k = readKill(file);
      if (k) this.trigger(k.source, k.reason);
    };
    this.timer = setInterval(check, intervalMs);
    this.timer.unref();
    check();
    return this;
  }

  /** SIGINT (Ctrl+C) and SIGTERM (docker stop) also pull the switch. */
  watchSignals(): this {
    const on = (sig: NodeJS.Signals) => () => this.trigger("signal", `received ${sig}`);
    process.once("SIGINT", on("SIGINT"));
    process.once("SIGTERM", on("SIGTERM"));
    return this;
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
