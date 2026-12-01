# @crafthall/consent

Crafthall's AI consent boundary: nothing that consumes model tokens is started without the user's explicit
confirmation of that one request. Pure TypeScript, no dependencies, no I/O; the clock and randomness are injected.

- `createAiDisclosure` – what the user is shown before a request: the action, provider, model, where it runs, the
  kinds of data sent, the cost estimate (or "unknown"), how it is billed, how many requests, and whether an agent makes
  further calls on its own.
- `AI_CONSENT_COPY`, `disclosureFacts`, `disclosureLines` – the question, the button labels and the facts, the same
  in a web dialog and a terminal.
- `createConsentLedger` – single-use consent tokens bound to one request fingerprint, valid for two minutes;
  `redeem` refuses a missing, unknown, expired, replayed or mismatched token with `ConsentRefused`.
- `createConsentAllowance(n)` – one confirmation for exactly `n` disclosed requests; the request after the last is
  refused.

Tests: `npx vitest run --config libs/crafthall-consent/vitest.config.mts` (from the repository root).
