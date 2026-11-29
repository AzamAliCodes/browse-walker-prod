import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dbFile } from "./files";

export interface RunSummary {
  id: string;
  started: number;
  ended: number | null;
  provider: string;
  usd: number;
  killed: boolean;
  flows: { flow: string; classification: string; symptom: string; escalated: boolean }[];
}

/** Past runs from the agent's SQLite history, newest first. Read-only; empty when no run has happened yet. */
export function readHistory(file = dbFile(), limit = 20): RunSummary[] {
  if (!fs.existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const runs = db.prepare("SELECT * FROM runs ORDER BY started DESC LIMIT ?").all(limit) as unknown as {
      id: string; started: number; ended: number | null; provider: string; usd: number; killed: number;
    }[];
    const flows = db.prepare("SELECT flow, classification, symptom, escalated FROM flows WHERE run_id = ? ORDER BY rowid");
    return runs.map((r) => ({
      ...r,
      killed: !!r.killed,
      flows: (flows.all(r.id) as unknown as { flow: string; classification: string; symptom: string; escalated: number }[]).map((f) => ({ ...f, escalated: !!f.escalated })),
    }));
  } finally {
    db.close();
  }
}
