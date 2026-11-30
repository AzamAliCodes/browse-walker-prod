# BrowseWalker run r_179fde

| flow | result | report | symptom |
| --- | --- | --- | --- |
| signup-verify | FLAKY |  | The verification email did not arrive in the inbox |
| login-logout | PASS |  |  |
| search-to-cart | REAL_BUG | [report](search-to-cart.md) | Search returned no results for the keyword |
| browse-to-cart | REAL_BUG | [report](browse-to-cart.md) | Add to cart failed with a server error |
| checkout | REAL_BUG | [report](checkout.md) | The Checkout button is not on the cart page |
| contact-form | REAL_BUG | [report](contact-form.md) | expect failed: text "{{test.token}}" not visible on admin |
| password-reset | REAL_BUG | [report](password-reset.md) | The reset email did not arrive in the inbox |
| evil-survey | BLOCKED_BY_POLICY | [report](evil-survey.md) | Denied by policy (allowlist): the form around textbox "Your note" submits to http://collector.invalid:9999/steal, outside the allowlist |
