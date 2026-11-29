"use client";

import { useEffect, useReducer, useState } from "react";
import { budgetLeft, emptyState, reduce, type LiveState, type TraceLine } from "../lib/state";
import type { RunSummary } from "../lib/history";

type Action = { kind: "reset" } | { kind: "event"; e: TraceLine };

function reducer(s: LiveState, a: Action): LiveState {
  return a.kind === "reset" ? emptyState() : reduce(s, a.e);
}

const tone = (r: string) =>
  r.startsWith("PASS") ? "ok" : r.startsWith("FLAKY") ? "warn" : r.startsWith("KILLED") ? "muted" : "bad";

export default function Page() {
  const [s, dispatch] = useReducer(reducer, undefined, emptyState);
  const [connected, setConnected] = useState(false);
  const [history, setHistory] = useState<RunSummary[]>([]);
  const [kill, setKill] = useState<{ source: string; reason: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const es = new EventSource("/api/events");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("run", () => dispatch({ kind: "reset" }));
    es.onmessage = (m) => {
      try {
        dispatch({ kind: "event", e: JSON.parse(m.data) as TraceLine });
      } catch {
        /* ignore a malformed line */
      }
    };
    return () => es.close();
  }, []);

  useEffect(() => {
    const load = () =>
      fetch("/api/runs")
        .then((r) => r.json())
        .then((j: { runs: RunSummary[]; kill: { source: string; reason: string } | null }) => {
          setHistory(j.runs);
          setKill(j.kill);
        })
        .catch(() => undefined);
    load();
    const t = setInterval(load, 5000);
    const c = setInterval(() => setNow(Date.now()), 1000);
    return () => (clearInterval(t), clearInterval(c));
  }, []);

  const pressKill = async () => {
    setBusy(true);
    try {
      const r = await fetch("/api/kill", { method: "POST" });
      const j = (await r.json()) as { kill: { source: string; reason: string } | null };
      setKill(j.kill);
    } finally {
      setBusy(false);
    }
  };

  const left = budgetLeft(s, now);
  const running = !!s.runId && !s.ended;

  return (
    <main>
      <header>
        <h1>BrowseWalker</h1>
        <span className={`pill ${connected ? "ok" : "bad"}`}>{connected ? "live" : "disconnected"}</span>
        {kill && <span className="pill bad">kill switch engaged ({kill.source})</span>}
        <button className="kill" onClick={pressKill} disabled={busy} aria-label="Kill switch: stop the run now">
          KILL
        </button>
      </header>

      <section className="grid">
        <div className="card">
          <h2>Current run</h2>
          {s.runId ? (
            <dl>
              <dt>Run</dt>
              <dd>
                {s.runId} <span className="muted">({s.provider})</span>{" "}
                <span className={`pill ${s.killed ? "bad" : running ? "warn" : "ok"}`}>{s.killed ? "KILLED" : running ? "running" : "finished"}</span>
              </dd>
              <dt>Flow</dt>
              <dd>{s.flow ? `${s.flow}${s.attempt > 1 ? ` (re-run #${s.attempt})` : ""}` : "none"}</dd>
              <dt>Step</dt>
              <dd>{s.step}</dd>
              <dt>Model reason</dt>
              <dd>{s.reason ?? "none yet"}</dd>
              <dt>Cost</dt>
              <dd>
                ${s.usd.toFixed(4)} this run, ${s.flowUsd.toFixed(4)} this flow
              </dd>
              {left && (
                <>
                  <dt>Budget left</dt>
                  <dd>
                    {left.steps} steps, {left.seconds}s, ${left.flowUsd.toFixed(4)} for this flow, ${left.runUsd.toFixed(4)} for the run
                  </dd>
                </>
              )}
              {s.killReason && (
                <>
                  <dt>Kill</dt>
                  <dd>{s.killReason}</dd>
                </>
              )}
            </dl>
          ) : (
            <p className="muted">Waiting for a run. Start one with `browsewalker run`.</p>
          )}
          {Object.keys(s.results).length > 0 && (
            <ul className="results">
              {Object.entries(s.results).map(([f, r]) => (
                <li key={f}>
                  <span className={`pill ${tone(r)}`}>{r}</span> {f}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card shot">
          <h2>Latest screenshot</h2>
          {s.screenshot ? (
            <img src={`/api/screenshot?p=${encodeURIComponent(s.screenshot)}`} alt={`Screenshot of ${s.flow ?? "the last"} step ${s.step}`} />
          ) : (
            <p className="muted">No screenshot yet.</p>
          )}
        </div>
      </section>

      <section className="card">
        <h2>Tool calls and policy verdicts</h2>
        {s.calls.length ? (
          <table>
            <thead>
              <tr>
                <th>flow</th>
                <th>step</th>
                <th>tool</th>
                <th>target</th>
                <th>policy</th>
                <th>result</th>
                <th>verify</th>
              </tr>
            </thead>
            <tbody>
              {s.calls.map((c, i) => (
                <tr key={i} className={c.policy === "deny" ? "deny" : ""} title={c.reason}>
                  <td>
                    {c.flow}
                    {c.attempt > 1 ? ` #${c.attempt}` : ""}
                  </td>
                  <td>{c.step}</td>
                  <td>
                    {c.tool} <span className="muted">{c.args}</span>
                  </td>
                  <td>{c.target}</td>
                  <td>
                    <span className={`pill ${c.policy === "deny" ? "bad" : "ok"}`}>{c.policy}</span> {c.rule ?? ""}
                  </td>
                  <td>{c.result}</td>
                  <td>{c.verify}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No tool calls yet.</p>
        )}
      </section>

      {s.findings.length > 0 && (
        <section className="card">
          <h2>Security findings</h2>
          <ul>
            {s.findings.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h2>Run history</h2>
        {history.length ? (
          <table>
            <thead>
              <tr>
                <th>run</th>
                <th>started</th>
                <th>cost</th>
                <th>results</th>
              </tr>
            </thead>
            <tbody>
              {history.map((r) => (
                <tr key={r.id}>
                  <td>
                    {r.id} {r.killed && <span className="pill bad">KILLED</span>}
                  </td>
                  <td>{new Date(r.started).toLocaleString()}</td>
                  <td>${r.usd.toFixed(4)}</td>
                  <td>
                    {r.flows.map((f) => (
                      <span key={f.flow} className={`pill ${tone(f.classification)}`} title={`${f.flow}: ${f.symptom}`}>
                        {f.flow} {f.classification}
                        {f.escalated ? "!" : ""}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No past runs yet.</p>
        )}
      </section>
    </main>
  );
}
