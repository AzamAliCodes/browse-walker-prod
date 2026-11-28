import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// Loaded with require so bundlers (Vitest) do not rewrite the node:-only builtin name.
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
import type { FlowResult } from "../classify/index.js";

export interface RunRow {
  id: string;
  started: number;
  ended: number | null;
  provider: string;
  usd: number;
  killed: number;
}

export const defaultDbPath = (env: NodeJS.ProcessEnv = process.env) => env.BW_DB ?? "browsewalker.sqlite";

/**
 * SQLite history: runs, flows and findings. The flaky counter reads flows from the last 24 hours.
 * Uses Node's built-in node:sqlite (no native module to download or compile; needs Node 22.13+, or
 * --experimental-sqlite on 22.5 to 22.12, which the agent Docker image sets).
 */
export class Store {
  readonly db: DatabaseSyncType;

  constructor(file = defaultDbPath()) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    if (file !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY, started INTEGER NOT NULL, ended INTEGER, provider TEXT NOT NULL,
        usd REAL NOT NULL DEFAULT 0, killed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS flows (
        run_id TEXT NOT NULL, flow TEXT NOT NULL, classification TEXT NOT NULL, reason TEXT NOT NULL, symptom TEXT NOT NULL,
        step INTEGER NOT NULL, attempts INTEGER NOT NULL, escalated INTEGER NOT NULL DEFAULT 0, usd REAL NOT NULL,
        ms INTEGER NOT NULL, ts INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS flows_by_name ON flows (flow, classification, ts);
      CREATE TABLE IF NOT EXISTS findings (
        run_id TEXT NOT NULL, flow TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL, link TEXT, ts INTEGER NOT NULL);
    `);
  }

  startRun(id: string, provider: string, now = Date.now()): void {
    this.db.prepare("INSERT OR REPLACE INTO runs (id, started, provider) VALUES (?, ?, ?)").run(id, now, provider);
  }

  endRun(id: string, usd: number, killed: boolean, now = Date.now()): void {
    this.db.prepare("UPDATE runs SET ended = ?, usd = ?, killed = ? WHERE id = ?").run(now, usd, killed ? 1 : 0, id);
  }

  /** FLAKY results for this flow in the window before now. */
  flakyCount(flow: string, now = Date.now(), windowMs = 24 * 3600 * 1000): number {
    const r = this.db
      .prepare("SELECT COUNT(*) AS n FROM flows WHERE flow = ? AND classification = 'FLAKY' AND ts > ? AND ts <= ?")
      .get(flow, now - windowMs, now) as unknown as { n: number };
    return r.n;
  }

  recordFlow(runId: string, r: FlowResult, now = Date.now()): void {
    this.db
      .prepare(
        "INSERT INTO flows (run_id, flow, classification, reason, symptom, step, attempts, escalated, usd, ms, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(runId, r.flow, r.classification, r.reason, r.symptom, r.step, r.attempts.length, r.escalated ? 1 : 0, r.usd, Math.round(r.ms), now);
  }

  recordFinding(runId: string, flow: string, kind: string, summary: string, link?: string, now = Date.now()): void {
    this.db.prepare("INSERT INTO findings (run_id, flow, kind, summary, link, ts) VALUES (?, ?, ?, ?, ?, ?)").run(runId, flow, kind, summary, link ?? null, now);
  }

  runs(limit = 50): RunRow[] {
    return this.db.prepare("SELECT * FROM runs ORDER BY started DESC LIMIT ?").all(limit) as unknown as RunRow[];
  }

  flowsFor(runId: string): Record<string, unknown>[] {
    return this.db.prepare("SELECT * FROM flows WHERE run_id = ? ORDER BY rowid").all(runId) as unknown as Record<string, unknown>[];
  }

  findingsFor(runId: string): Record<string, unknown>[] {
    return this.db.prepare("SELECT * FROM findings WHERE run_id = ? ORDER BY rowid").all(runId) as unknown as Record<string, unknown>[];
  }

  close(): void {
    this.db.close();
  }
}
