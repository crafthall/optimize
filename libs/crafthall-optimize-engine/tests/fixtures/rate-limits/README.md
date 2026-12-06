# rate_limits sample

`statusline-input.json` is a status-line input in the shape Claude Code documents for status-line commands
(https://code.claude.com/docs/en/statusline, "Full JSON schema", read 2026-12-05): the same keys and units
(`used_percentage` 0–100, `resets_at` Unix seconds), with the reset times moved so the windows cover the session
fixtures in `../sessions/` (requests on 2026-11-20, 09:00–11:00 UTC):

- `five_hour` resets 2026-11-20T13:00:00Z (window from 08:00), 23.5 % used;
- `seven_day` resets 2026-11-25T00:00:00Z (window from 2026-11-18), 41.2 % used;
- `spend_limit` (a Claude apps gateway's spend limit, in US dollars) is present and must be ignored: Optimize prints no
  currency figure from it.

The paths, session id and other values are placeholders. `expected.json` is the reconciliation by hand, at
`now = 2026-11-20T12:00:00Z`, of this sample with the three session fixtures.
