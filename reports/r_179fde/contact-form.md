# Real bug: contact-form

**REAL_BUG**: failed twice on the same page with the same symptom.

Run `r_179fde` with the `mock` planner. 2 attempt(s), $0.0000 total.

## Flow

> Submit the shop contact form with the unique test token as the message, then log into admin and confirm the token appears.

Expected:
- text "{{test.token}}" visible on admin

## Symptom

expect failed: text "{{test.token}}" not visible on admin

## Suggested cause

The UI steps completed but the expected result is missing (text "{{test.token}}" not visible on admin). Check that the data is saved and shown where the flow looks for it. _(Rule-based suggestion from the symptom and final page; confirm against the traces.)_

## Steps to reproduce

Recorded from attempt 1, starting on shop:

1. click link "Contact"
2. fill textbox "Name" with `{{test.name}}`
3. fill textbox "Email" with `{{test.email}}`
4. fill textbox "Message" with `{{test.token}}`
5. click button "Send message"
6. switch_site admin
7. fill textbox "Username" with `{{test.admin_user}}`
8. fill textbox "Password" with `{{test.admin_password}}`
9. click button "Log in"
10. done status=pass summary=Admin shows the contact submissions

## Evidence

### Attempt 1

- Ended FAIL at step 10 on `http://admin.local:4003/submissions`
- Symptom: expect failed: text "{{test.token}}" not visible on admin
- Time 4.3s, cost $0.0000
- Playwright trace: [contact-form/a1/trace.zip](../../traces/r_179fde/contact-form/a1/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 1](../../traces/r_179fde/contact-form/a1/final.png)

### Attempt 2 (re-run in a fresh browser context)

- Ended FAIL at step 10 on `http://admin.local:4003/submissions`
- Symptom: expect failed: text "{{test.token}}" not visible on admin
- Time 4.3s, cost $0.0000
- Playwright trace: [contact-form/a2/trace.zip](../../traces/r_179fde/contact-form/a2/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 2 (re-run in a fresh browser context)](../../traces/r_179fde/contact-form/a2/final.png)

## Trace

- Audit trail: [run.jsonl](../../traces/r_179fde/run.jsonl)
- Step by step: `browsewalker replay r_179fde`
