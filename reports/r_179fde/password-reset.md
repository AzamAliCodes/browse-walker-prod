# Real bug: password-reset

**REAL_BUG**: failed twice on the same page with the same symptom.

Run `r_179fde` with the `mock` planner. 2 attempt(s), $0.0000 total.

## Flow

> Request a password reset on shop for the reset account, open the email in mail, set the new password, and log in with it.

Expected:
- shop URL matches `/account`
- text "Signed in as resetter@mail.local" visible on shop

## Symptom

The reset email did not arrive in the inbox

## Suggested cause

The expected email never reached the inbox. Check that the action on the app actually sends it, and the mailer. _(Rule-based suggestion from the symptom and final page; confirm against the traces.)_

## Steps to reproduce

Recorded from attempt 1, starting on shop:

1. click link "Log in"
2. click link "Forgot your password?"
3. fill textbox "Email" with `{{test.reset_email}}`
4. click button "Send reset link"
5. switch_site mail
6. wait_for text=Reset your BrowseShop password timeout=5 (failed: wait_for failed: "Reset your BrowseShop password" did not appear within 5s)
7. give_up reason=The reset email did not arrive in the inbox

## Evidence

### Attempt 1

- Ended GAVE_UP at step 7 on `http://mail.local:4002/`
- Symptom: The reset email did not arrive in the inbox
- Time 8.8s, cost $0.0000
- Playwright trace: [password-reset/a1/trace.zip](../../traces/r_179fde/password-reset/a1/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 1](../../traces/r_179fde/password-reset/a1/final.png)

### Attempt 2 (re-run in a fresh browser context)

- Ended GAVE_UP at step 7 on `http://mail.local:4002/`
- Symptom: The reset email did not arrive in the inbox
- Time 8.9s, cost $0.0000
- Playwright trace: [password-reset/a2/trace.zip](../../traces/r_179fde/password-reset/a2/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 2 (re-run in a fresh browser context)](../../traces/r_179fde/password-reset/a2/final.png)

## Trace

- Audit trail: [run.jsonl](../../traces/r_179fde/run.jsonl)
- Step by step: `browsewalker replay r_179fde`
