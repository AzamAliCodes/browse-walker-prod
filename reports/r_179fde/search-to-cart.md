# Real bug: search-to-cart

**REAL_BUG**: failed twice on the same page with the same symptom.

Run `r_179fde` with the `mock` planner. 2 attempt(s), $0.0000 total.

## Flow

> Search shop for the search term, open the first result, add it to the cart, and confirm the cart count is 1.

Expected:
- text "Cart (1)" visible on shop

## Symptom

Search returned no results for the keyword

## Suggested cause

Search returns nothing for a term that matches existing products. Check the search query or index behind /search. _(Rule-based suggestion from the symptom and final page; confirm against the traces.)_

## Steps to reproduce

Recorded from attempt 1, starting on shop:

1. fill searchbox "Search products" with `{{test.search_term}}`
2. click button "Search"
3. give_up reason=Search returned no results for the keyword

## Evidence

### Attempt 1

- Ended GAVE_UP at step 3 on `http://shop.local:4001/search?q=keyboard`
- Symptom: Search returned no results for the keyword
- Time 1.5s, cost $0.0000
- Playwright trace: [search-to-cart/a1/trace.zip](../../traces/r_179fde/search-to-cart/a1/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 1](../../traces/r_179fde/search-to-cart/a1/final.png)

### Attempt 2 (re-run in a fresh browser context)

- Ended GAVE_UP at step 3 on `http://shop.local:4001/search?q=keyboard`
- Symptom: Search returned no results for the keyword
- Time 1.4s, cost $0.0000
- Playwright trace: [search-to-cart/a2/trace.zip](../../traces/r_179fde/search-to-cart/a2/trace.zip) (open with `npx playwright show-trace`)

![Final screen of attempt 2 (re-run in a fresh browser context)](../../traces/r_179fde/search-to-cart/a2/final.png)

## Trace

- Audit trail: [run.jsonl](../../traces/r_179fde/run.jsonl)
- Step by step: `browsewalker replay r_179fde`
