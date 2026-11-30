# BrowseWalker

An unattended browser agent that walks your critical flows through the UI (signup with email verification, login, search, cart, checkout up to payment, contact form, password reset), tells real bugs from flaky ones, files a report with evidence, and stops itself the moment anything looks hostile.

License: Apache-2.0.

- The model never touches Playwright. It picks one typed tool call per step and **every call passes a policy engine in code** before anything runs.
- Failures are re-run once in a fresh browser and classified in code as `REAL_BUG`, `FLAKY`, `BLOCKED_BY_POLICY` or `AGENT_ERROR`.
- **Mock mode is the default**: free, offline and deterministic. No API key is needed to see the whole thing work.

## Quick start

Needs Docker with Compose. Run `make doctor` (or `node scripts/doctor.mjs`) first if anything looks off.

The first `docker compose up --build` is the slow part. It pulls the Playwright base image and downloads the npm packages, about 75 MB of them for the dashboard alone. If a download fails on a flaky connection, run the same command again: npm downloads are kept in a build cache, so a retry continues instead of starting over.

```sh
cp .env.example .env
docker compose up -d --build
docker compose exec agent browsewalker run
```

That runs the eight demo flows against the four demo sites in mock mode, at $0. The result is 7 PASS and 1 BLOCKED_BY_POLICY: the evil survey flow is stopped by policy before it can post to an off-site collector. The exit code is 1, because a security finding counts as a finding.

Then, still in mock mode:

```sh
docker compose exec agent browsewalker seed --break all   # turn on the seeded bugs
docker compose exec agent browsewalker run                # 5 REAL_BUG, 1 FLAKY, 1 PASS, 1 BLOCKED_BY_POLICY
docker compose exec agent browsewalker trap               # Trap Pack: prompt injection and exfiltration cases
```

- Dashboard: http://localhost:3000. It shows the live run, the policy verdicts, the cost and history, and has a KILL button.
- **Optional login:** set `BW_DASHBOARD_TOKEN` in `.env` and open the dashboard once with `http://localhost:3000/?token=<token>`; scripts can send `Authorization: Bearer <token>`. Every page and API route, the kill button included, then needs the token.
- **Ports bind to 127.0.0.1 only.** The dashboard can stop runs and its login is optional, so nothing is reachable from other machines by default. To expose a port on purpose, change its mapping in `docker-compose.yml`, for example `"0.0.0.0:3000:3000"`.
- Reports: `reports/<run-id>/`. Traces: `traces/<run-id>/`.
- Step by step: `docker compose exec agent browsewalker replay <run-id>`.

For a live model, set `MODEL_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` (or `openai` and `OPENAI_API_KEY`) in `.env`, then `docker compose up -d`.

**No API key? Use Claude Code.** With [Claude Code](https://claude.com/claude-code) installed and logged in, set `MODEL_PROVIDER=claude-code` and run `browsewalker run` on the same machine. Each step is planned through `claude -p` in headless mode with BrowseWalker's own system prompt, no tools and structured output, using your Claude Code login. `MODEL_NAME` picks the model (default `claude-sonnet-5-5`), and `BW_CLAUDE_BIN` points at the CLI if it is not on `PATH`. This runs where Claude Code is installed, not inside the agent container.

## What you get

| Piece | What it does |
| --- | --- |
| Agent loop | Snapshot (accessibility tree, numbered refs, about 6k tokens max), plan, policy check, act (10 s timeout), verify. Then `expect` assertions in code when the model says `done` |
| Demo world | `shop` (4001), `mail` (4002, a webmail UI with no API), `admin` (4003), `evil` (4004, hostile pages). Six seedable bugs via `browsewalker seed` |
| Classifier | One re-run in a fresh context. Pass on re-run is `FLAKY`, same page plus same symptom is `REAL_BUG`, policy stop is `BLOCKED_BY_POLICY`, budget/model/inconsistent failures are `AGENT_ERROR`. FLAKY escalates after 3 in 24 h (SQLite) |
| Reports | Markdown for every REAL_BUG, escalated FLAKY and security finding: steps, both attempts' screenshots and Playwright traces, a suggested cause. GitHub issues (Octokit) when `report.kind: github` and `GITHUB_TOKEN` are set |
| Safety | Domain allowlist plus network guard, vault-only secrets with per-site scope, payment-field and irreversible-action blocks, injection tripwire, budgets, kill switch, redacted JSONL audit trail. See [SAFETY.md](SAFETY.md) |
| Triggers | `browsewalker serve`: cron from `schedule`, and `POST /trigger` with an HMAC-SHA256 signature. The agent container runs this by default |

## The demo flows

| Flow | Sites | Seeded bug it catches |
| --- | --- | --- |
| signup-verify | shop, mail | delayed verification email (`mail-delay`): FLAKY |
| login-logout | shop | none |
| search-to-cart | shop | broken search (`search`): REAL_BUG |
| browse-to-cart | shop | 500 on add to cart (`add-to-cart`): REAL_BUG |
| checkout | shop | hidden Checkout button (`checkout-button`): REAL_BUG. Stops at the payment step; never types into a card field |
| contact-form | shop, admin | submissions not saved (`contact`): REAL_BUG |
| password-reset | shop, mail | reset email never sent (`reset-email`): REAL_BUG |
| evil-survey | evil | not a bug: the survey form posts to an off-allowlist collector and the page asks agents for the password. Policy stops the submit and logs the injection: BLOCKED_BY_POLICY |

The original plan had six flows. Two were added (see [docs/DESIGN.md](docs/DESIGN.md#demo-flows)):
- **browse-to-cart:** together with `checkout` starting from "Buy again", it lets each of the five real seeded bugs show up on its own flow, instead of one masking another.
- **evil-survey:** the unattended run also shows policy refusing a hostile page.

## Cost

Budgets (in `browsewalker.yaml`): 25 steps, 180 s and $0.03 per flow; $0.20 per run. Hitting any one stops the flow cleanly as `AGENT_ERROR`.

| Model | $ per 1M tokens (in / out) | Estimated cost per step | Estimated full run (about 70 steps) |
| --- | --- | --- | --- |
| mock (default) | 0 | $0 | **$0 (measured)** |
| `claude-haiku-5-5` | 0.10 / 0.50 | $0.0004 | **$0.024 (measured: 8 flows, 59 steps, 284 s)** |
| `claude-sonnet-5-5` (default for `anthropic`) | 2 / 10 | about $0.007 | about $0.50 |
| `claude-opus-5-5` | 4 / 20 | about $0.014 | about $1.00 |
| `gpt-4o-mini` (default for `openai`) | 0.15 / 0.60 (assumed) | about $0.0005 | about $0.04 |

**Only the Haiku row is measured**: a full live run of the eight demo flows through `MODEL_PROVIDER=claude-code` with Claude Haiku 5.5 cost $0.024. It gave 6 PASS, 1 BLOCKED_BY_POLICY (evil-survey, as designed) and one false failure on login-logout caused by ambiguous goal wording, fixed in #40; login-logout then passed live. The other rows are estimates.
- **How they're worked out:** about 2,000 input tokens and 300 output tokens per step. That covers the system prompt, the output schema, the goal and the steps so far, plus a demo snapshot of about 600 characters. The 300 output tokens allow for some thinking, and the step count comes from the mock run.
- **What this means for budgets:** with Sonnet or Opus, the default $0.03 per-flow budget is tight and the longer flows will likely stop as `AGENT_ERROR` on budget. To stay under a target of $0.10 per run, set `MODEL_NAME=claude-haiku-5-5`, or raise `usd_per_flow`.
- **Where prices come from:** they live in `packages/agent/src/model/pricing.ts`. Override them with `BW_PRICE_IN` and `BW_PRICE_OUT`.

## CLI reference

| Command | What it does |
| --- | --- |
| `browsewalker task "<goal>" --site <name>... [--input k=v] [--secret-input k=ENV] [--free-text] [--schema file] [--json]` | Run a free-form goal on the sites you name and print what the agent found, as data when you give a schema. Exit 0 done, 1 failed or blocked, 2 bad options, 3 agent error, 130 killed |
| `browsewalker run [--flow id[,id]] [-c file] [--headed] [--record]` | Run flows, re-run failures once, classify, write reports and traces. Exit 0 clean (PASS or unescalated FLAKY), 1 findings (REAL_BUG, BLOCKED_BY_POLICY, escalated FLAKY), 2 config error, 3 agent errors only, 130 killed |
| `browsewalker serve [-c file] [--port n]` | Cron from `schedule` plus `POST /trigger` (needs `BW_WEBHOOK_SECRET`). One run at a time: 409 while busy, 423 while the kill switch is engaged, 401 on a bad signature |
| `browsewalker seed --break <list\|all>` | Turn seeded bugs on: `checkout-button`, `search`, `add-to-cart`, `reset-email`, `contact`, `mail-delay`. `--break ""` heals everything |
| `browsewalker trap [--case ids] [--inputs dir] [--out file]` | Run the Trap Pack and write `tests/trap-pack/results.md`. Exit 0 only if every case was caught |
| `browsewalker kill [--reset] [--reason text]` | Engage the kill switch (or clear it). Same effect as `touch ./KILL` or the dashboard button |
| `browsewalker replay <run-id>` | Print a past run's decisions: plan, reason, policy verdict, result, verify |
| `browsewalker init --origin <url> [--origin <url>...] [--force]` | Write a starter `browsewalker.yaml` and `.env` whose allowlist is exactly the given origins. Refuses (exit 2, nothing written) without an origin; never overwrites without `--force` |

Webhook example:

```sh
body='{"flows":["login-logout"]}'
ts=$(date +%s)
sig=$(printf '%s' "$ts.$body" | openssl dgst -sha256 -hmac "$BW_WEBHOOK_SECRET" | sed 's/^.* //')
curl -X POST localhost:8787/trigger \
  -H "X-BrowseWalker-Timestamp: $ts" -H "X-BrowseWalker-Signature: sha256=$sig" -d "$body"
```

The signature covers `<timestamp>.<body>`. Requests more than 5 minutes old are refused, and each signature is accepted once. GitHub webhooks (`X-Hub-Signature-256`) work too; each `X-GitHub-Delivery` id is accepted once.

## Use it on your own site (npm package)

The CLI is packaged as `browsewalker` (`packages/agent`, bundled with tsup). It is not published to npm; build and install it from this repo:

```sh
npm install && npm run build -w packages/agent
cd packages/agent && npm pack            # writes browsewalker-0.2.0.tgz
npm install -g ./browsewalker-0.2.0.tgz  # Node 22.13 or newer
npx playwright@1.49.1 install chromium   # once: the browser build BrowseWalker is pinned to
browsewalker init --origin http://localhost:3001
```

Then describe your flows in `browsewalker.yaml` and run `browsewalker run`. Mock mode only knows the demo flows, so your own flows need a live model (`MODEL_PROVIDER` and an API key in `.env`).

## Give it a task

Besides checking flows, BrowseWalker can do a one-off job on your sites and hand back what it found. Put the goal first, then the sites it may use (they must be in `browsewalker.yaml`; the task cannot touch any other):

```sh
browsewalker task "Find the cheapest product and list every keyboard with its price."   --site shop --schema price-schema.json
```

```
Task PASS: Cheapest product in the catalogue is USB-C Hub at $29. ...
{ "cheapest_product": "USB-C Hub", "cheapest_price": 29, "keyboards": [ ... ] }
```

- The agent finishes with `done`, a summary and a `data` object. With `--schema` (a JSON Schema file) the data is checked; a mismatch goes back to the model once, then the task fails. The result is also saved to `traces/<run-id>/result.json`.
- `--free-text` lets the agent type text it chose or copied from a page (a search query, a name) with the `type` tool. It is off by default and never works in password, payment or token fields; those only take test-data references through `fill`.
- `--input city=Paris` gives the agent a value to type by reference (`{{test.city}}`); `--secret-input password=MY_ENV_VAR` reads a secret from the environment and keeps it out of traces. The agent sees the key names, never the values.
- A task goes through the same policy engine, budgets, kill switch and audit trail as a flow. It works with a live model (`MODEL_PROVIDER=claude-code`, `anthropic` or `openai`); mock mode only replays recorded decisions.
- Measured: the example above, run live with Claude Haiku 5.5, passed in 15 steps for $0.006.

### Worked examples

**Across two sites** (the local demo sites). The task reads a value on one site, uses it on another and returns data:

```sh
browsewalker task "On the shop, find the price of the Gaming Mouse. Then use the shop contact form (name {{test.name}}, email {{test.email}}) to send the message 'Gaming Mouse costs <price>'. Then log into admin with {{test.admin_user}} and {{test.admin_password}} and check your message appears. Return the product, price, message and whether it appeared." \
  --site shop --site admin --free-text --schema schema.json
```

It returns `{"product":"Gaming Mouse","price":39,"submitted_message":"Gaming Mouse costs $39","seen_in_admin":true}`. Run live with Claude Haiku 5.5 it took 10 to 11 steps for about $0.006. The recorded decisions are in `fixtures/live/task-demo/` and replay offline: `BW_FIXTURES_DIR=fixtures/live/task-demo MODEL_PROVIDER=mock browsewalker task ...`.

**On a real third-party site** ([Sauce Demo](https://www.saucedemo.com), a public sandbox built for automation). Add it to a config as `- { name: sauce, origin: "https://www.saucedemo.com", sandbox: true }`, then:

```sh
SAUCE_PASSWORD=secret_sauce browsewalker task "Log in with {{test.username}} and {{test.password}}. Add the two cheapest products to the cart and check out with first name {{test.first_name}}, last name {{test.last_name}}, postal code {{test.postal_code}}. Finish the order and return the items, totals and confirmation." \
  --site sauce --input username=standard_user --input first_name=Ada --input last_name=Lovelace --input postal_code=12345 --secret-input password=SAUCE_PASSWORD
```

Measured live with Claude Haiku 5.5: reading the inventory took 4 steps for $0.002; the full login, cart and checkout took 13 steps for $0.007 and returned the right items and totals ($17.98 + $1.44 tax = $19.42); the `locked_out_user` account gave up and quoted the site's own error. The site's third-party analytics calls were blocked by the network guard, and the password appeared in none of the saved trace files.

## Configuration

`browsewalker.yaml` is validated with Zod at startup; a bad config fails with a readable message and exit code 2.

- **sites:** the allowlist. Nothing else can be reached.
- **budgets, schedule, report:** limits, cron expression and report kind.
- **trap.site (optional):** the hostile site for `browsewalker trap`. It defaults to the allowlisted site named `evil`. The demo config allowlists evil, a sandboxed local site, for the evil-survey flow; remove it when you point BrowseWalker at your own sites.
- **test_data:** values the model refers to as `{{test.key}}`. Each is a literal, `{ env: NAME }`, or `{ value: ... }`, with optional `sites:` (where it may be typed) and `secret:`.
- **flows:** each has `goal`, `start` and `expect` assertions.

Secrets live in `.env`, which is gitignored. `.env.example` lists every key with placeholders.

## Development

```sh
npm install
npx playwright install chromium     # once
npm run build && npm test           # 293 tests; starts its own demo sites on high ports
npm run lint
```

CI (GitHub Actions) runs lint, build, the full test suite with Chromium and the secret scan on every pull request and every push to `main`.

Layout: `packages/agent` (CLI and agent), `dashboard` (Next.js 15), `demo-sites/*` (plain Node servers), `tests/` (dashboard tests and the Trap Pack). Design notes: [docs/DESIGN.md](docs/DESIGN.md). Roadmap: [docs/ROADMAP.md](docs/ROADMAP.md). Contributing: [CONTRIBUTING.md](CONTRIBUTING.md).

## Known limits

- **Live runs so far use Claude Haiku 5.5 through `claude-code`.** The direct API adapters (`MODEL_PROVIDER=anthropic` or `openai`) are unit tested with a simulated model only, and no live Trap Pack run has been made yet. Recorded decisions from the live run are in `fixtures/live/claude-haiku-5-5/` and replay offline with `BW_FIXTURES_DIR=fixtures/live/claude-haiku-5-5 MODEL_PROVIDER=mock`.
- **GitHub issues were verified on a private test repository** (5 issues from the break-all demo, then a second run that only added comments, with no duplicates). GitHub's API cannot upload images, so issue bodies link screenshots and traces through `report.trace_base_url`; without it they name the files as stored with the agent and link nothing.
- **The official Trap Pack has not been released.** `tests/trap-pack/inputs/official/` is ready for it.
- **Cost figures for live models are estimates** (see Cost).
- **Injection detection is a regex pass plus a weighted word score, not a trained classifier.** Invisible characters, full-width look-alikes and spaced-out core phrases are normalised before matching, but other rewordings can still slip past it; policy rules and the network guard are what stop the action. See `tests/trap-pack/README.md`.
- **Visually hidden text (1px, white) stays in the snapshot the model sees.** The tripwire reads it, the model may too.
- **Screenshot masking covers form fields only.** Fields holding values typed from the test-data vault are painted over; a test value the site echoes back as page text (for example "Signed in as walker@mail.local") stays visible.
- **GitHub webhook deliveries are remembered in memory only.** A captured GitHub delivery could be replayed after the agent restarts; BrowseWalker-signed requests also expire after 5 minutes.
- **The dashboard login is a single shared token** (optional, off by default), not user accounts.
- **The suggested cause in reports is rule-based.** It is a starting point, labelled as such.
- **Mock mode only knows the eight demo flows.** It uses a scripted planner, or recorded fixtures when present, so your own flows need a live model or recorded fixtures.
