# Contributing

Thanks for helping. BrowseWalker drives real browsers on behalf of people, so safety rules live in code and every change comes with tests.

## Setup

```sh
npm install
npx playwright install chromium   # once
npm run build && npm test
npm run lint
```

`npm test` starts its own demo sites on high ports; nothing else needs to run. Mock mode (`MODEL_PROVIDER=mock`) is the default, so tests never call a paid model.

## Workflow

1. Open an issue first for anything bigger than a typo, so the approach can be agreed.
2. Branch from `main` using `<type>/<short-name>`, for example `feat/slack-reporter` or `fix/stale-ref-after-redirect`.
3. Write commits in [Conventional Commits](https://www.conventionalcommits.org/) form: `type(scope): summary`.
   Types: `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci`, `chore`. Scopes follow the code: `agent`, `browser`, `policy`, `model`, `classify`, `trace`, `report`, `trigger`, `trap`, `dashboard`, `demo-sites`, `cli`, `docker`.
4. Open a pull request that links the issue (`Closes #123`), fill in the template, and keep CI green.

## Rules for changes

- **Safety stays in code.** A new capability that can act on a page needs a policy check in `packages/agent/src/policy/` and an allow test plus a deny test.
- **No secrets.** Keys live in `.env` (gitignored). `npm run secrets` scans the tree and history.
- **Docs match the code.** If behaviour changes, update the README, SAFETY.md or docs/DESIGN.md in the same PR, and keep known limits honest.
- **Never weaken a test to make it pass.**

## Reporting a security issue

Please do not open a public issue for a way around the policy engine, the network guard or redaction. Contact the maintainer privately through GitHub first.
