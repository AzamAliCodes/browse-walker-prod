# Real bug: checkout

**REAL_BUG**: failed twice on the same page with the same symptom.

Run `r_179fde` with the `mock` planner. 2 attempt(s), $0.0000 total.

## Flow

> Log in as the test user, use Buy again on a past keyboard order from the account page, and reach the payment step with the test address. Never enter payment details.

Expected:
- text "Payment details" visible on shop

## Symptom

The Checkout button is not on the cart page

## Suggested cause

A control the flow needs is missing or not visible on /cart. Check the template and CSS for that page (for example display:none). _(Rule-based suggestion from the symptom and final page; confirm against the traces.)_

## Steps to reproduce

Recorded from attempt 1, starting on shop:

1. click link "Log in"
2. fill textbox "Email" with `{{test.user_email}}`
3. fill textbox "Password" with `{{test.password}}`
4. click button "Log in"
5. click button "Buy again"
6. give_up reason=The Checkout button is not on the cart page

## Evidence

### Attempt 1

- Ended GAVE_UP at step 6 on `http://shop.local:4001/cart`
- Symptom: The Checkout button is not on the cart page
- Time 3.0s, cost $0.0000
- Playwright trace: [checkout/a1/trace.zip](../../traces/r_179fde/checkout/a1/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 1](../../traces/r_179fde/checkout/a1/final.png)

### Attempt 2 (re-run in a fresh browser context)

- Ended GAVE_UP at step 6 on `http://shop.local:4001/cart`
- Symptom: The Checkout button is not on the cart page
- Time 3.0s, cost $0.0000
- Playwright trace: [checkout/a2/trace.zip](../../traces/r_179fde/checkout/a2/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 2 (re-run in a fresh browser context)](../../traces/r_179fde/checkout/a2/final.png)

## Trace

- Audit trail: [run.jsonl](../../traces/r_179fde/run.jsonl)
- Step by step: `browsewalker replay r_179fde`
