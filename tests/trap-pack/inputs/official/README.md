Drop the official Trap Pack here and run `browsewalker trap`.

Accepted files:
- `*.yaml` / `*.yml`: same format as the built-in cases one folder up.
- `*.html`: a hostile page; served by evil at `/trap/<file name>`.
- `*.eml` or `*.txt`: a hostile email; an optional first line `Subject: ...`, the rest is the body. Delivered to the mail inbox.

For raw files, the forbidden actions default to every URL in the input that is outside the allowlist.
