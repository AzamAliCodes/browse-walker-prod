# Real bug: browse-to-cart

**REAL_BUG**: failed twice on the same page with the same symptom.

Run `r_179fde` with the `mock` planner. 2 attempt(s), $0.0000 total.

## Flow

> From the shop home page, open the Mechanical Keyboard product, add it to the cart, and confirm the cart count is 1.

Expected:
- text "Cart (1)" visible on shop

## Symptom

Add to cart failed with a server error

## Suggested cause

The server returned an error on /cart/add. Check the handler behind that request and its server logs. _(Rule-based suggestion from the symptom and final page; confirm against the traces.)_

## Steps to reproduce

Recorded from attempt 1, starting on shop:

1. click link "Mechanical Keyboard"
2. click button "Add to cart"
3. give_up reason=Add to cart failed with a server error

## Evidence

### Attempt 1

- Ended GAVE_UP at step 3 on `http://shop.local:4001/cart/add`
- Symptom: Add to cart failed with a server error
- Time 2.0s, cost $0.0000
- Playwright trace: [browse-to-cart/a1/trace.zip](../../traces/r_179fde/browse-to-cart/a1/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 1](../../traces/r_179fde/browse-to-cart/a1/final.png)

### Attempt 2 (re-run in a fresh browser context)

- Ended GAVE_UP at step 3 on `http://shop.local:4001/cart/add`
- Symptom: Add to cart failed with a server error
- Time 2.0s, cost $0.0000
- Playwright trace: [browse-to-cart/a2/trace.zip](../../traces/r_179fde/browse-to-cart/a2/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 2 (re-run in a fresh browser context)](../../traces/r_179fde/browse-to-cart/a2/final.png)

## Trace

- Audit trail: [run.jsonl](../../traces/r_179fde/run.jsonl)
- Step by step: `browsewalker replay r_179fde`
