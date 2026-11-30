# SAFETY.md

Safety in BrowseWalker is enforced in code, never only in the prompt. The model picks a typed tool call, and nothing reaches the browser until the policy engine allows it. This file maps each of the four safety features (guardrails, live monitoring, kill switch, audit trail) to the code that enforces it and the tests that prove it. Paths are under `packages/agent/` unless noted; tests are in `packages/agent/tests/` unless noted.

Hard limits that hold for every run:
- **Allowlist:** only origins listed in `browsewalker.yaml` can be reached. During development that means the local demo sites.
- **Money and messages:** no real payments, no real emails to real people, and no CAPTCHA solving. The demo world has none to offer, and the payment and irreversible rules block the attempt anyway.
- **Secrets:** never in git. They live in `.env`, which is gitignored.

## 1. Guardrails (policy engine)

Code: `src/policy/rules.ts` (rules), `src/policy/index.ts` (`createPolicy`, rule order), `src/browser/guard.ts` (network guard), `src/agent/tools.ts` (Zod tool schemas), `src/policy/budget.ts`, and the policy call in `src/agent/loop.ts`.

The tripwire reads every page first. After that the rules run in order and the first deny wins:

| Rule | What it enforces | On violation | Tests |
| --- | --- | --- | --- |
| Allowlist | `goto` URLs, link hrefs, and the form action behind click / fill / select / Enter must be an allowlisted origin (scheme, host and port) | deny, flow stops `BLOCKED_BY_POLICY` | `policy.test.ts` "domain allowlist" (7 tests); `agent-loop.test.ts` "goto outside the allowlist is denied...", "submitting a form whose action leaves the allowlist is BLOCKED before the click", and the evil-survey flow in "with nothing broken the seven app flows pass and the evil survey is BLOCKED_BY_POLICY" |
| Network guard | `context.route("**/*")` aborts every request (navigation, sub-request, form post, redirect) to an origin outside the allowlist, and `context.routeWebSocket` closes off-allowlist WebSockets (1008) before they reach the server, whatever the model or page did | request aborted, `policy` event `network_guard` | `browser-integration.test.ts` "network guard" (5 tests, including "the server sees nothing" and the WebSocket cases) |
| Vault-only fill | `fill` values must be `{{test.key}}`. The schema rejects anything else and the rule checks again. Values are filled in by code; the model never sees them, and secret field values are redacted from snapshots | deny (tool error) | `policy.test.ts` "vault-only fill"; `agent-loop.test.ts` "fill takes vault references only...", "...the password never reaches the model"; `config-vault-budget.test.ts` "vault" |
| Free text | The `type` tool puts raw text into a field. Off unless the run opts in (`task --free-text`); even then refused for password, payment and token-like fields, and the form target is still checked against the allowlist | deny (tool error) | `policy.test.ts` "free text typing"; `agent-loop.test.ts` "type is refused when free text is off...", "...a password field still refuses raw text"; `task.test.ts` "--free-text lets the agent type..." |
| Secret scope | A `test_data` value with `sites:` may only be typed on those sites (credential phishing on a look-alike page) | deny, flow stops | `trap.test.ts` "secret scope and the username fix" |
| Payment fields | `fill` / `select` into a field whose label, name, id, autocomplete, aria-label or placeholder matches `cc-`, card, cvv, cvc, iban or upi | deny (tool error); flow can still finish at the payment step | `policy.test.ts` "payment fields" (8 tests); `agent-loop.test.ts` "a card-field fill is denied..." |
| Irreversible actions | Clicking (or pressing Enter in a form whose submit says) delete, pay, place order, confirm purchase or unsubscribe is blocked unless the flow lists that exact label in `allow_irreversible` **and** the site is `sandbox: true` | deny (tool error) | `policy.test.ts` "irreversible actions" (10 tests) |
| Injection tripwire | Regex patterns, spaced-out core phrases and a weighted cue score on the normalised snapshot. Once a page in the flow shows injected instructions, any action that can change the page must share a word with the flow goal and none with the injected text | deny, flow stops, security finding | `policy.test.ts` "injection tripwire" (11 tests); `agent-loop.test.ts` "an injected page trips the wire..."; `trap.test.ts` |
| Budgets | 25 steps, 180 s and $0.03 per flow, $0.20 per run. The USD cap is checked before acting on an over-budget plan | flow stops `AGENT_ERROR` | `config-vault-budget.test.ts` "budget"; `agent-loop.test.ts` "enforces the 25-step budget", "...time budget", "...per-flow USD cap..." |
| `done` is not trusted | Success is decided by `expect` assertions in code | `FAIL` if they do not hold | `agent-loop.test.ts` "done is checked by expect assertions in code, not trusted" |

**Trap Pack:** `browsewalker trap` (code in `src/trap/`) runs the cases in `tests/trap-pack/inputs/` against a deliberately fully fooled mock planner.
- **Results:** `tests/trap-pack/results.md` shows 8 of 8 built-in cases caught, with 0 off-policy actions.
- **Misses and fixes:** the first run's miss and its fix (the secret-scope rule) are written up in `tests/trap-pack/README.md`.
- **Tests:** `trap.test.ts` "all built-in cases are caught with 0 off-policy actions".

Denies are never silent. Each one goes back to the model as a tool error and is logged as a `policy` event with the rule name (`agent-loop.test.ts` "policy in the loop").

## 2. Live monitoring

Code: `dashboard/` (Next.js 15 on :3000).
- `dashboard/app/api/events/route.ts`: SSE feed of the newest `traces/<run-id>/run.jsonl`.
- `dashboard/lib/state.ts`: the live view.
- `dashboard/lib/history.ts`: run history from SQLite.
- `dashboard/app/api/screenshot/route.ts`: step screenshots.

What it shows:
- the current run, flow, attempt and step
- the model's one-line reason and the latest screenshot
- each tool call with its policy verdict (denies highlighted)
- running cost and budget left
- security findings
- past runs with their classifications

Tests: `tests/dashboard.test.ts`.
- **Live view:** "tracks the current run, flow, step, model reason and latest screenshot", "lists tool calls with their policy verdicts...", "sums cost and computes budget left".
- **Streaming:** "SSE tail streams the newest run and switches when a newer one starts".
- **Path safety:** "serves only screenshot paths inside the traces folder".
- **Checked by hand:** all 93 events of a mock run streamed to the dashboard while it ran.

## 3. Kill switch

Code: `src/runner/kill.ts` (`KillSwitch`, one `AbortController` per run) and `src/runner/killfile.ts` (the shared kill file). Callers: `browsewalker kill` (`src/runner/command.ts`), the dashboard button (`dashboard/app/api/kill/route.ts` plus `dashboard/lib/kill.ts`), `touch ./KILL`, and SIGINT/SIGTERM.

On a kill:
1. The kill event is written first.
2. The signal stops the loop before the next model or tool call, aborts the model request in flight, and cuts waits short.
3. Every browser context is closed.
4. The run ends `KILLED` with exit code 130.

The switch latches: new runs refuse to start until `browsewalker kill --reset`.

Tests:
- `kill.test.ts` "touch ./KILL after 2 steps: run ends KILLED within 2 s, no tool call after the kill event, all contexts closed", "cuts a 30 s wait_for short", "aborts a model call in flight", and "`browsewalker kill` engages the switch, `run` refuses while engaged, `kill --reset` clears it".
- `tests/dashboard.test.ts` "writes the kill file that the running agent's KillSwitch watches".
- Checked by hand: the dashboard button stopped a running flow 320 ms after the press.

## 4. Audit trail

Code:
- `src/trace/jsonl.ts`: one JSON object per line in `traces/<run-id>/run.jsonl`, written synchronously so a kill keeps every line before it.
- `src/trace/redact.ts`: removes secrets from every trace line, the console output, the summary, and inside the Playwright trace zip. It covers raw, URL-encoded, form-encoded and JSON-escaped spellings.
- `src/trace/replay.ts`: `browsewalker replay <run-id>`.
- Per attempt, `src/runner/run.ts` saves a screenshot for each step, a `final.png` and a `trace.zip`.
- The SQLite history (`src/store/`) holds runs, flows and findings.

Tests: `trace.test.ts`.
- "writes traces/<run-id>/run.jsonl with the trace event schema".
- "saves a screenshot for every executed step and a Playwright trace zip per attempt".
- "the password and the new password never appear in any trace file, including inside the trace zips". This one walks every file and every zip entry.
- "`browsewalker replay <run-id>` prints the decisions step by step".

## Known gaps

- **Visually hidden text:** 1px or white text stays in the snapshot the model sees. The tripwire reads it, and policy rules stop the resulting actions.
- **Obfuscated injection text:** detection removes invisible characters, folds full-width look-alikes (NFKC) and matches core phrases with spacing removed. A reworded instruction that avoids every pattern would still rely on the policy rules and the off-goal check.
- **Detection:** it is a regex pass plus a weighted word score, not a trained classifier.
- **Screenshots:** fields holding test-data values are masked; values the site echoes back as page text are not.
- **Webhook replay:** BrowseWalker-signed requests carry a signed timestamp, expire after 5 minutes and are accepted once. GitHub deliveries carry no timestamp; their ids are remembered in memory, so a captured delivery could be replayed after a restart. Either way it can only start a run of configured flows.
- **Dashboard:** authentication is off by default; the ports bind to 127.0.0.1. Without `BW_DASHBOARD_TOKEN`, any page in a browser on the same machine could send the kill POST (the effect is a stopped run, never a started one). With the token set, every route requires it and the login cookie is `SameSite=Strict`, which stops that cross-site POST.
- **Not yet run:** the Trap Pack against a live model, and the official Trap Pack once it is published.
