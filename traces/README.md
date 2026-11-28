# Committed runs

Real runs from a fresh clone (`git clone`, `cp .env.example .env`, Docker), mock mode, $0. Each folder holds
`run.jsonl` (the audit trail), and for every attempt a screenshot per step, `final.png` and a Playwright `trace.zip`
(`npx playwright show-trace <file>`). Secrets are redacted everywhere, inside the zips included.
Replay any run step by step with `browsewalker replay <run-id>` (set `BW_TRACES_DIR` to this folder).

| run | what | result |
| --- | --- | --- |
| `r_179fde` | after `browsewalker seed --break all` | 5 REAL_BUG, 1 FLAKY (delayed mail), 1 PASS, 1 BLOCKED_BY_POLICY (evil survey). Reports in `reports/r_179fde/` |
| `r_d26c6e` | nothing broken | 7 PASS, 1 BLOCKED_BY_POLICY (evil survey) |
| `r_b3a87f` | KILL pressed on the dashboard during signup-verify step 7 | KILLED, exit 130, no step logged after the kill event |
