# Roadmap

A 45-day plan from 21 November 2026 to 5 January 2027. Each phase is a GitHub milestone with a due date, and each task is an issue, so progress is tracked in the open. This file is updated as phases complete; GitHub is the source of truth for status.

| Phase | Days | Dates | Milestone |
| --- | --- | --- | --- |
| 1. Audit | 1 | 21 to 22 Nov 2026 | Phase 1: Audit |
| 2. Stability | 2 to 10 | 22 Nov to 1 Dec | Phase 2: Stability |
| 3. Features | 11 to 22 | 2 to 13 Dec | Phase 3: Features |
| 4. Hardening | 23 to 30 | 14 to 21 Dec | Phase 4: Hardening |
| 5. Testing and docs | 31 to 38 | 22 to 29 Dec | Phase 5: Testing and docs |
| 6. Release | 39 to 45 | 30 Dec 2026 to 5 Jan 2027 | Phase 6: Release |

## Phase 1: Audit (done)

Reviewed the code, docs, Docker setup and Git history. Findings became issues #1 to #15, sorted into the phases below.

## Phase 2: Stability (done)

| Issue | Task | Status |
| --- | --- | --- |
| #1 | Docs linked to files outside the repository; add `docs/DESIGN.md` | Done in #16 |
| #2 | Docker published ports on all interfaces; bind to 127.0.0.1 (doctor port check fixed too) | Done in #17 |
| #3 | Tripwire missed injection text hidden by invisible characters or spacing | Done in #18 |
| #5 | Contributing guide, issue forms, pull request template | Done in #19 |
| #4 | CI on pull requests | Done in #20 |

## Phase 3: Features

These need an API key or external access, so they could not be done in the first pass.

| Issue | Task | Estimate or status |
| --- | --- | --- |
| #6 | Live Anthropic run of all flows, measured cost, `--record` fixtures replayed by mock mode | 3 days |
| #7 | Trap Pack against a live model, results published | 2 days |
| #8 | GitHub reporter against a real test repository | 1 day |
| #9 | Replay protection for the deploy webhook (signed timestamp) | Done in #22 |
| #10 | Optional dashboard authentication | Done in #23 |

## Phase 4: Hardening

| Issue | Task | Estimate or status |
| --- | --- | --- |
| #11 | Block off-allowlist WebSocket connections | Done in #24 |
| #12 | Mask filled fields in step screenshots | Done in #25 |
| #13 | Cut the first Docker build time (standalone Next.js output) | 2 days |

## Phase 5: Testing and docs

| Issue | Task | Estimate |
| --- | --- | --- |
| #14 | Official Trap Pack, once published | 2 days |
| | Review README, SAFETY.md and DESIGN.md against the code after phases 3 and 4 | 2 days |

## Phase 6: Release

| Issue | Task | Estimate |
| --- | --- | --- |
| #15 | v0.1.0: changelog, versions, tag, GitHub release, fresh-clone check on the tag | 3 days |

Estimates are working days and leave slack inside each phase for review and fixes found along the way.
