# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-11-24

BrowseWalker can now do a one-off job on your sites and return what it found, not only run pre-written QA flows.

### Added

- `browsewalker task "<goal>" --site <name>...`: run a free-form goal on the sites you name (and no others) and print the result. Same policy, budgets, kill switch and audit trail as `run` (#50).
- Structured results: `done` can return a `data` object, checked against an optional `--schema` (JSON Schema) and saved to `result.json`. The schema is shown to the model (#50, #56).
- `--input key=value` and `--secret-input key=ENV` give a task values to type by reference, without the model seeing them (#50).
- `--free-text` and a `type` tool for text the agent chose, opt-in and never allowed in password, payment or token fields (#53).
- `go_back`, `scroll` and `read_more` (a long page read in parts), and each step's reason kept as a note so the agent remembers what it read on a page it left (#55).
- Recorded live runs: the demo flows (Claude Haiku 5.5, $0.024 for all eight), the Trap Pack (8 of 8 caught) and a multi-site task, replayable offline (#41, #42, #57).
- Worked examples in the README, including a real third-party site (Sauce Demo).

### Changed

- The agent refuses a third identical action and prefers following links over guessing addresses (#52).
- The prompt lists the available test-data keys, the full list of steps so far, and the target of each step (#34, #38).
- A fill is verified by reading the field back (#37).

### Fixed

- GitHub issue bodies linked local file paths that were dead on GitHub and exposed the operator's folders (#43, #44). The GitHub reporter was also verified against a real repository.
- The agent picked the wrong test-data key, reported a false fill failure, never called `done` because refs change on every page, and mis-read an ambiguous login goal (#32, #35, #36, #39).
- A timestamp test that failed intermittently (#29, #30).
- The dashboard Docker image is now a small standalone build (#31).
- The Trap Pack results note that detection is recorded only when an action is proposed.

## [0.1.0] - 2026-11-21

First release.

### Added

- Agent loop: accessibility snapshot with numbered refs, one typed tool call per step, verify after every action, `expect` assertions checked in code.
- Policy engine: domain allowlist with a network guard, vault-only and site-scoped secrets, payment-field and irreversible-action blocks, injection tripwire, step, time and spend budgets.
- Re-run and classification: REAL_BUG, FLAKY (escalates at 3 in 24 hours), BLOCKED_BY_POLICY, AGENT_ERROR, with SQLite history.
- Redacted JSONL audit trail, step screenshots, Playwright traces and `browsewalker replay`.
- Next.js dashboard with a live feed, run history and a kill switch shared by file, CLI and button.
- Markdown and GitHub reporters with a suggested cause.
- `browsewalker serve`: cron schedule and signed deploy webhook.
- Trap Pack runner with eight built-in hostile cases.
- Demo world (shop, webmail, admin, hostile site) with seedable bugs, Docker Compose setup, `make doctor`, `browsewalker init`, npm package build.
- Optional dashboard token authentication (#23).
- CI on GitHub Actions: lint, build, tests and secret scan (#20).
- `MODEL_PROVIDER=claude-code` provider: plans through the Claude Code CLI with the user's existing login, no API key required (#33).

### Fixed

- Docs linked to files outside the repository (#16).
- Docker published ports on all interfaces; they now bind to 127.0.0.1 (#17).
- Injection text hidden by invisible characters or spacing went undetected (#18).
- Signed webhook requests could be replayed (#22).
- WebSockets bypassed the network guard (#24).
- Screenshots showed test data typed into form fields (#25).
- Dashboard image rebuilt on every deploy; now ships a standalone Next.js server in a slimmer image (#31).
- Test-data key names were missing from the planning prompt, causing the model to guess field values (#34).
- `fill` was not verified; a failed fill silently left the wrong value in the field (#37).
- Live models looped indefinitely because the prompt only showed the last three steps; the full history is now included (#38).
- Login-logout goal wording was ambiguous; it now says the account page appearing is the confirmation (#40).

[0.1.0]: https://github.com/AzamAliCodes/browse-walker/releases/tag/v0.1.0
