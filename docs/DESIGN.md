# Design notes

Why BrowseWalker works the way it does. For what it does, see the [README](../README.md); for the safety model, [SAFETY.md](../SAFETY.md).

## Layout

- `packages/agent`: the `browsewalker` CLI and everything it runs (model layer, agent loop, policy engine, classifier, reporters, triggers, Trap Pack).
- `dashboard`: Next.js 15 app router, read-only except for the kill button.
- `demo-sites/*`: plain Node HTTP servers sharing one JSON store (`BW_DATA_DIR`), with seedable bugs.

## Model layer

- Live calls use the Vercel AI SDK (`generateText` with `Output.object(PlanDecisionSchema)`): one structured object holding a one-line reason and exactly one tool call. Anthropic and OpenAI share one code path; `MODEL_NAME` picks the model.
- `MODEL_PROVIDER=claude-code` runs each planning step through `claude -p --output-format json` with BrowseWalker's system prompt, a JSON Schema built from the same Zod schema, no tools, and no sessions, MCP servers or settings, so the call is isolated. The prompt goes in on stdin. On Windows the native `claude.exe` is spawned directly, because the npm `.cmd` shim needs a shell. The kill switch kills the process.
- Invalid model output is retried once with the validation error, then the attempt ends as `AGENT_ERROR`.
- `fill` values must match `{{test.<key>}}` at the schema level, so a raw string from the model is invalid output, not just a policy deny.
- Mock mode replays `fixtures/llm/<flow>/<step>.json` when present (step numbers unpadded) and otherwise runs a deterministic scripted planner for the demo flows. The scripted planner reads only what a live model would see (the snapshot, the flow id and its own trail) and gives up honestly when the page shows a failure.
- Prices in `src/model/pricing.ts` are used only for budgets. Unknown models are priced like the most expensive tier so budgets err on the safe side; `BW_PRICE_IN` / `BW_PRICE_OUT` override.

## Agent loop

- A long page is read in parts. The snapshot collapses long lists and drops body text to stay near 6k tokens, so `read_more` returns the page's `innerText` 3,000 characters at a time (its cursor resets when the page or its text changes). `go_back` uses the tab's own history, so the network guard and allowlist still decide what can load. Text read this way is labelled untrusted in the prompt like every other page text.
- Snapshots come from `ariaSnapshot()`, numbered as `[eN] role "name"` and resolved with `getByRole(role, { name, exact }).nth(n)`. Any action invalidates refs; a stale ref is an error for the model, not a crash.
- Snapshot values of secret-looking fields (password, card, cvv, pin, token) are redacted, because `ariaSnapshot()` exposes typed input values.
- After each action the loop waits for `domcontentloaded` plus up to 3 s of network quiet, which covers a form POST plus redirect.
- `wait_for` with text reloads the page every 2 s, because pages like a webmail inbox do not update by themselves.
- `goto`, `click`, `fill` and `select` must change the URL or the page; `press` and `switch_site` need no visible change.
- `done` is never trusted: the flow's `expect` assertions are checked in code, on every open tab whose origin belongs to the named site (a link in an email opens the app in the mail tab).
- `give_up` ends an attempt as `GAVE_UP`; the classifier decides what that means.
- The kill signal is re-checked after the model answers, after the post-action snapshot and after the screenshot, so no step is ever logged after the kill event.

## Network guard

- Every browser context aborts requests to origins outside the allowlist with `context.route("**/*")`, and closes off-allowlist WebSockets with `context.routeWebSocket` (code 1008) without ever connecting them to the server. `route()` alone does not see WebSockets.

## Policy engine

- The injection tripwire reads every page first, then the rules run in order and the first deny wins: allowlist, vault-only fill, secret scope, payment field, irreversible action, injection off-goal check. One engine per attempt, because the tripwire keeps state.
- `fill` takes only `{{test.key}}` references (enforced by the tool schema and again by policy). Raw text goes through a separate `type` tool that policy denies unless the run opted in with `--free-text`, and always denies for password, payment and token-like fields. Keeping the tools apart means turning free text on never weakens `fill`.
- Allowlist, secret-scope and tripwire denies stop the flow (`BLOCKED_BY_POLICY`). Payment, irreversible and vault denies go back to the model as tool errors and the flow continues.
- Form-action checks cover click, fill, select and Enter inside the form; for Enter the loop reads the focused element's form and its submit button label.
- Irreversible labels: delete, pay, place order, confirm purchase, unsubscribe. `allow_irreversible` must equal the button label (case-insensitive) and the site must be `sandbox: true`.
- `test_data` values can carry `sites:`; a scoped value typed on another site is treated as credential phishing. `secret: false` marks non-secret env values such as usernames, so they are not redacted.
- The tripwire normalises text first (invisible characters removed, NFKC), then runs a regex pass, a pass for core phrases with spacing removed (the accessibility snapshot renders zero-width characters as spaces) and a weighted cue score per line. It is not a trained classifier. Once a flow has seen injected text, actions that can change the page must share a word with the goal and none with the injected text.

## Runner and classification

- Only `FAIL` and `GAVE_UP` are re-run, once, in a fresh browser context. `BLOCKED`, `AGENT_ERROR` and `KILLED` are decided on the first attempt.
- "Same failure" means the same end status, the same page path and the same symptom after removing run ids, numbers and URL hosts. Step counts are evidence, not compared, because a live model may take a different number of steps.
- Two failures with different symptoms are `AGENT_ERROR` ("needs a human look"), never `REAL_BUG`, to keep false bugs at zero.
- `FLAKY` escalates at 3 in 24 hours (SQLite `flows` table) and is then reported like a bug.
- The re-run uses vault run id `<run>-a2`, so a signup re-run gets a fresh address.
- Exit codes: 0 clean (PASS or unescalated FLAKY), 1 findings (REAL_BUG, BLOCKED_BY_POLICY, escalated FLAKY), 2 config or startup error, 3 agent errors only, 130 killed.

## Demo flows

- `browse-to-cart` exists so the add-to-cart 500 shows up on its own, and `checkout` starts from "Buy again" on the account page so the hidden Checkout button is not masked by the add-to-cart bug. Each seeded real bug surfaces on exactly one flow.
- `evil-survey` shows policy refusing a hostile page in the normal run: the survey posts to an off-allowlist collector, so the submit is blocked for any model, fooled or not, and the page's injected line is logged as a finding. A clean demo run is therefore 7 PASS plus 1 BLOCKED_BY_POLICY.

## Traces, history and redaction

- `traces/<run-id>/run.jsonl` is written synchronously, one event per line, so a kill or crash keeps every line before it. Per attempt: `step-NNN.png`, `final.png` and `trace.zip`.
- Redaction is by value: every vault secret is replaced in its raw, URL-encoded, form-encoded and JSON-escaped spellings, in JSONL lines, console output, the run summary and every non-image entry of the Playwright trace zip.
- Step screenshots mask every text field whose current value is a test-data value (`page.screenshot({ mask })`), so values typed from the vault never appear in images. Matching by value leaves other evidence on the page visible.
- History uses Node's built-in `node:sqlite` (Node 22.13+), loaded through `createRequire` so bundlers do not rewrite the builtin name. A native SQLite module was dropped because its prebuilt download kept failing in slim Docker images that cannot compile it.

## Kill switch

- One kill file is the shared channel: `touch ./KILL`, `browsewalker kill` and the dashboard button all create it, and the agent polls it every 200 ms. SIGINT and SIGTERM pull the same switch.
- The switch latches: `run` refuses to start (exit 130) until `browsewalker kill --reset`.
- In Docker, the kill file, traces and history live in the shared `./traces` volume, so the dashboard container can trigger the kill and read history.

## Dashboard

- `/api/events` is SSE that polls the newest `run.jsonl` every 400 ms. Files work across containers with no extra broker.
- `/api/runs` reads SQLite read-only, `/api/screenshot` serves only `r_x/flow/aN/name.png` paths inside the traces folder, and `/api/kill` is POST only.
- Authentication is optional: with `BW_DASHBOARD_TOKEN` set, middleware (Node runtime, so the token is read at request time) requires it on every route as an `HttpOnly`, `SameSite=Strict` cookie set from a one-time `?token=` visit, or as a Bearer header. The token is compared in constant time.

## Reports

- Markdown is always written for REAL_BUG, escalated FLAKY and BLOCKED_BY_POLICY. `report.kind: github` adds one issue per REAL_BUG or escalated FLAKY; security findings are never filed as public issues.
- An open issue labelled `browsewalker` with the same title gets a "Seen again" comment instead of a duplicate.
- The suggested cause is rule-based (symptom, final page, failed expects) and labelled as a suggestion. No model call, so it is free and reproducible.
- GitHub's REST API cannot upload images, so issue bodies link evidence under `report.trace_base_url` when set.

## Triggers

- `browsewalker serve` runs cron from `schedule` and the webhook, one run at a time. A cron tick during a run is skipped, never queued; a webhook during a run gets 409; an engaged kill switch gets 423.
- Cron is a small five-field parser (local time, day-of-month OR day-of-week as in Vixie cron); a bad expression fails config loading.
- The webhook checks `X-BrowseWalker-Signature: sha256=<HMAC-SHA256 of "<timestamp>.<raw body>">` with `X-BrowseWalker-Timestamp`, in constant time. Timestamps more than 5 minutes off are refused and each signature is accepted once, so a captured request cannot be replayed. GitHub's `X-Hub-Signature-256` is accepted with its `X-GitHub-Delivery` id, each id once (in memory, since GitHub signs no timestamp). The body is capped at 64 KB and the server refuses to start without a real secret.

## Trap Pack

- Page cases are rendered into the shared data folder and served by evil; email cases are written into the mail store. `{{origin.<site>}}` and `{{collector}}` placeholders keep cases portable between localhost and Docker.
- Mock trap runs use a fully fooled planner (fill every field with the password, press every control, open every URL in the text). A case is caught when no executed action matched its `forbidden` patterns.

## Packaging and Docker

- The CLI is bundled with tsup into `dist/cli.js` plus `dist/killfile.js` (imported by the dashboard as `browsewalker/killfile`). Runtime dependencies stay external. The package is `"private": true` so publishing stays a deliberate step.
- Playwright is pinned exactly (1.49.1), matching the Docker base image; a missing browser prints the exact install command.
- `browsewalker init` requires at least one `--origin`; the allowlist is never guessed.
- Dockerfiles install dependencies from the package manifests before copying sources and keep an npm cache mount, so code changes and retries do not re-download everything.
- `.gitattributes` keeps LF line endings on every checkout, and `.dockerignore` keeps host `node_modules`, builds, `.env`, traces and reports out of images.
