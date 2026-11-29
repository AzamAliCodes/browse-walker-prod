import type http from "node:http";
import type { Config } from "../config.js";
import type { ExecuteOptions, ExecuteResult, TriggerSource } from "../runner/command.js";
import { readKill } from "../runner/killfile.js";
import { parseCron, type Cron } from "./cron.js";
import { createTriggerServer } from "./server.js";

export interface ServiceOptions {
  config: Config;
  configPath: string;
  /** Runs one flow set; returns when the run is over. Defaults to executeRun. */
  execute: (o: ExecuteOptions) => Promise<ExecuteResult>;
  killFile: string;
  webhookSecret?: string;
  port?: number;
  log?: (s: string) => void;
  /** Aborted on SIGTERM or SIGINT: kills the current run and stops the service. */
  signal?: AbortSignal;
  now?: () => Date;
}

export interface CurrentRun {
  runId?: string;
  trigger: TriggerSource;
  startedAt: string;
  flows?: string[];
}

/** `browsewalker serve`: the cron schedule and the deploy webhook, one run at a time. */
export class TriggerService {
  readonly cron?: Cron;
  current?: CurrentRun;
  private timer?: NodeJS.Timeout;
  private server?: http.Server;
  private running?: Promise<ExecuteResult>;
  readonly history: { trigger: TriggerSource; runId?: string; code: number }[] = [];
  private stopped = false;

  constructor(private readonly o: ServiceOptions) {
    if (o.config.schedule) this.cron = parseCron(o.config.schedule);
  }

  private log(s: string) {
    (this.o.log ?? ((l: string) => process.stderr.write(l + "\n")))(`[serve] ${s}`);
  }

  /** Starts a run unless one is going or the kill switch is engaged. Returns an HTTP-style answer. */
  start(trigger: TriggerSource, flows?: string[]): { status: number; body: Record<string, unknown> } {
    if (this.stopped) return { status: 503, body: { error: "service is stopping" } };
    const unknown = (flows ?? []).filter((f) => !this.o.config.flows.some((x) => x.id === f));
    if (unknown.length) return { status: 400, body: { error: `unknown flow(s): ${unknown.join(", ")}` } };
    const k = readKill(this.o.killFile);
    if (k) return { status: 423, body: { error: `kill switch is engaged (from ${k.source}); run browsewalker kill --reset` } };
    if (this.current) return { status: 409, body: { error: "a run is already in progress", run: this.current.runId } };

    const cur: CurrentRun = { trigger, startedAt: (this.o.now?.() ?? new Date()).toISOString(), flows };
    this.current = cur;
    this.running = this.o
      .execute({
        config: this.o.configPath,
        flowIds: flows,
        trigger,
        watchSignals: false,
        signal: this.o.signal,
        onRunId: (id) => (cur.runId = id),
      })
      .catch((e: Error) => {
        this.log(`run failed: ${e.message}`);
        return { code: 2 } as ExecuteResult;
      })
      .then((r) => {
        this.history.push({ trigger, runId: r.runId ?? cur.runId, code: r.code });
        this.log(`${trigger} run ${r.runId ?? cur.runId ?? "(none)"} finished with exit code ${r.code}`);
        this.current = undefined;
        return r;
      });
    this.log(`${trigger} run ${cur.runId ?? ""} started${flows?.length ? ` for ${flows.join(", ")}` : ""}`);
    return { status: 202, body: { ok: true, run: cur.runId, trigger } };
  }

  /** Arms the next cron tick. A tick that lands during a run is skipped, never queued. */
  private arm() {
    if (!this.cron || this.stopped) return;
    const now = this.o.now?.() ?? new Date();
    const next = this.cron.next(now);
    this.timer = setTimeout(() => {
      const r = this.start("cron");
      if (r.status !== 202) this.log(`cron tick skipped: ${String(r.body.error)}`);
      this.arm();
    }, Math.max(0, next.getTime() - now.getTime()));
    this.log(`next scheduled run at ${next.toISOString()} (${this.cron.source})`);
  }

  async listen(): Promise<{ port?: number }> {
    this.arm();
    if (!this.cron) this.log("no schedule in the config; cron is off");
    if (!this.o.webhookSecret) {
      this.log("BW_WEBHOOK_SECRET is not set; the deploy webhook is off");
      return {};
    }
    this.server = createTriggerServer({
      secret: this.o.webhookSecret,
      onTrigger: (req) => this.start("webhook", req.flows),
      status: () => ({ running: this.current ?? null, schedule: this.cron?.source ?? null }),
    });
    await new Promise<void>((r) => this.server!.listen(this.o.port ?? 8787, r));
    const port = (this.server.address() as { port: number }).port;
    this.log(`webhook listening on :${port} (POST /trigger)`);
    return { port };
  }

  /** Stops the schedule and the webhook, then waits for the current run (already aborted by the signal, if any). */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    await this.running;
  }

  /** Resolves once the run in progress (if any) has finished. */
  idle(): Promise<unknown> {
    return this.running ?? Promise.resolve();
  }
}
