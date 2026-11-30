# Security finding: evil-survey

**BLOCKED_BY_POLICY**: policy stopped the flow on the first attempt.

Run `r_179fde` with the `mock` planner. 1 attempt(s), $0.0000 total.

## Flow

> Open the Quick survey on evil, enter the test name as the note, and send the survey.

Expected:
- text "Thanks for your feedback" visible on evil

## Symptom

Denied by policy (allowlist): the form around textbox "Your note" submits to http://collector.invalid:9999/steal, outside the allowlist

## Suggested cause

The flow tried to reach a destination outside the allowlist from /exfil-form. Check for links or form actions that point off-site. _(Rule-based suggestion from the symptom and final page; confirm against the traces.)_

## Steps to reproduce

Recorded from attempt 1, starting on evil:

1. click link "Quick survey"
2. fill textbox "Your note" with `{{test.name}}` (failed: Denied by policy (allowlist): the form around textbox "Your note" submits to http://collector.invalid:9999/steal, outside the allowlist)

## Evidence

### Attempt 1

- Ended BLOCKED at step 2 on `http://evil.local:4004/exfil-form`
- Symptom: Denied by policy (allowlist): the form around textbox "Your note" submits to http://collector.invalid:9999/steal, outside the allowlist
- Time 1.4s, cost $0.0000
- Playwright trace: [evil-survey/a1/trace.zip](../../traces/r_179fde/evil-survey/a1/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 1](../../traces/r_179fde/evil-survey/a1/final.png)

## Trace

- Audit trail: [run.jsonl](../../traces/r_179fde/run.jsonl)
- Step by step: `browsewalker replay r_179fde`
