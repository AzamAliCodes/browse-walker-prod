# browsewalker

An unattended browser agent that walks your critical flows through the UI, tells real bugs from flaky ones,
files a report with evidence, and stops itself when a page looks hostile. Every action the model picks passes a
policy engine in code before the browser runs it.

```sh
npm install -g browsewalker          # Node 22.13 or newer
npx playwright@1.49.1 install chromium   # once: the browser build BrowseWalker is pinned to
browsewalker init --origin http://localhost:3001
# edit browsewalker.yaml (flows, test data) and .env (secrets), then
browsewalker run
```

`browsewalker init` refuses to write a config without at least one `--origin`: the allowlist is the one thing
BrowseWalker must never guess.

Commands: `run`, `serve` (cron and signed webhook), `trap`, `kill`, `replay`, `seed` (demo sites only), `init`.
Mock mode (`MODEL_PROVIDER=mock`) is free and offline. For a live model set `MODEL_PROVIDER=anthropic` or `openai`
and the API key in `.env`.

The full project (demo sites, dashboard, Docker setup, safety notes) lives in the repository this package is built
from. License: Apache-2.0.
