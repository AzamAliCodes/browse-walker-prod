# AGENT.md

**In one line:** a QA engineer that tests your signup, login and checkout on a schedule, tells real bugs from flaky ones, and stops itself the moment anything looks hostile.

## Architecture

```
 trigger (cron | signed webhook | CLI)          packages/agent/src/trigger, runner/command.ts
        |
   runner: one fresh browser context per attempt, re-run once on FAIL/GAVE_UP     runner/run.ts
        |
   agent loop, one step at a time                                                agent/loop.ts
     1 snapshot   accessibility tree -> numbered refs [e1] button "Add to cart",  browser/snapshot.ts
                  wrapped in <untrusted_page>, about 6k tokens max, secret field values redacted
     2 plan       model returns exactly one tool call plus a one-line reason      model/
     3 policy     allow or deny in code before Playwright runs anything           policy/
     4 act        Playwright, 10 s action timeout                                 browser/session.ts
     5 verify     re-snapshot; no visible change means the step failed
     6 done?      expect assertions checked in code, never trusted from the model
        |
   classifier: PASS | REAL_BUG | FLAKY | BLOCKED_BY_POLICY | AGENT_ERROR | KILLED    classify/
        |
   reporters: Markdown always, GitHub issues when configured                     report/
   audit trail: traces/<run-id>/run.jsonl + screenshots + Playwright trace zips  trace/
   history: SQLite runs / flows / findings                                       store/
   dashboard: Next.js on :3000, SSE over run.jsonl                               dashboard/
```

- **Network guard:** every browser context has a network-level guard (`browser/guard.ts`, `context.route("**/*")` plus `context.routeWebSocket`) that aborts any request or WebSocket to an origin outside the allowlist, whatever the model or the page tried.
- **Kill switch:** one `AbortController` per run, fed by the kill file (`runner/kill.ts`). It reaches the loop, the model call, waits and every browser context.

## Tool set

The model can only return one of these. Each is validated with Zod (`agent/tools.ts`) before policy sees it.

| Tool | Args | Notes |
| --- | --- | --- |
| `goto` | url | Allowlisted origins only |
| `go_back` | none | Back to the previous page in this tab; says so when there is none. The network guard still applies |
| `scroll` | to: down, up, top, bottom | Scrolls the page and waits for content that loads on scroll |
| `read_more` | none | The next part (3,000 characters) of the page's full text, for pages longer than the snapshot shows. Page text is labelled untrusted in the prompt |
| `click` | ref | Link href and form action are checked against the allowlist |
| `fill` | ref, value | `value` must be a vault reference `{{test.key}}`; the code fills in the real value |
| `type` | ref, text | Raw text the model chose. Denied unless the run used `--free-text`, and always in password, payment and token fields |
| `select` | ref, option | |
| `press` | key | `Enter`, `Tab` or `Escape` |
| `wait_for` | text or ref, timeout | 1 to 30 s; reloads text waits every 2 s (inboxes do not live-update) |
| `switch_site` | site | One tab per configured site |
| `extract` | ref or query | Returns text to the model, for example a verification link |
| `done` | status, summary, data? | Ends the flow. `expect` assertions decide the result; for a task, `data` carries what the agent found and is checked against `--schema` |
| `give_up` | reason | Ends the attempt as `GAVE_UP`; the classifier decides what that means |

## Permissions

What the agent can do:

- **Drive the UI** of sites listed under `sites:` in `browsewalker.yaml`. The demo config includes the hostile `evil` site, sandboxed and local, for the evil-survey flow and the Trap Pack.
- **Type configured test values**, but only by reference, and a value scoped with `sites:` only on those sites.
- **Write files** under `traces/`, `reports/` and the SQLite history, and under the demo data dir for `seed` and `trap`.
- **Open GitHub issues** in the configured repo, when `GITHUB_TOKEN` is set.

What it cannot do, enforced in code:

- **No unlisted origins.** It cannot reach any origin that isn't listed, through navigation, link, form or sub-request.
- **No payment data.** It cannot type into payment fields: card, cvv, cvc, iban, upi or `cc-*` autocomplete.
- **No irreversible clicks.** It cannot click delete, pay, place order, confirm purchase or unsubscribe unless the flow lists that exact label in `allow_irreversible` and the site is `sandbox: true`.
- **No raw values.** It cannot type raw text it made up, and never sees secret values.
- **No following injections.** It cannot keep acting off-goal after a page tried to instruct it.
- **No unbounded runs.** It cannot run past 25 steps, 180 s or $0.03 per flow, or $0.20 per run.

Details and the tests behind each: [SAFETY.md](SAFETY.md).

## Model used

- **Default: `mock`.** It is offline and free, and the same input gives the same decisions every time. It replays recorded responses from `fixtures/llm/<flow>/<step>.json` when they exist, and otherwise runs a deterministic scripted planner for the eight demo flows. That planner reads only what a live model would see. For `browsewalker trap`, mock mode uses a deliberately fully fooled planner, so the policy is tested against the worst case.
- **Claude Code:** `MODEL_PROVIDER=claude-code` plans through the Claude Code CLI in headless mode (`claude -p` with `--system-prompt`, `--json-schema`, no tools, no sessions, no MCP servers or settings), using the local Claude Code login instead of an API key. Cost comes from the CLI's own report.
- **Live:** set `MODEL_PROVIDER=anthropic` (default model `claude-sonnet-5-5`) or `MODEL_PROVIDER=openai` (default `gpt-4o-mini`), plus the API key. `MODEL_NAME` picks another model, for example `claude-haiku-5-5` to stay inside the default budgets (see the cost table in the README). The calls go through the Vercel AI SDK (`generateText` with a Zod output schema, in `model/live.ts`). Invalid output is retried once with the error, then becomes `AGENT_ERROR`.
- **Recording:** `browsewalker run --record` with a live provider writes fixtures for mock mode.

**Status:** a full live run through `claude-code` with Claude Haiku 5.5 is recorded in `fixtures/live/claude-haiku-5-5/` (cost $0.024 for the eight demo flows) and replays offline in mock mode. The direct API adapters are unit tested against a simulated model only.
