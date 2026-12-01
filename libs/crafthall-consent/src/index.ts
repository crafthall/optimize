// @crafthall/consent: explicit user consent before every token-consuming model request Crafthall starts.
export { createAiDisclosure, InvalidDisclosure, MAX_REQUESTS_PER_APPROVAL, type AiBilling, type AiDisclosure, type AiExecution } from './disclosure.ts';
export { AI_CONSENT_COPY, BILLING_LABEL, EXECUTION_LABEL, disclosureFacts, disclosureLines, type DisclosureFact } from './copy.ts';
export { CONSENT_TTL_MS, ConsentRefused, createConsentLedger, dispatchWithConsent, requestFingerprint, type ConsentGrant, type ConsentLedger, type ConsentLedgerOptions, type ConsentRefusal } from './ledger.ts';
export { createConsentAllowance, NO_CONSENT, type ConsentAllowance } from './allowance.ts';
