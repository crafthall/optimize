// Consent tokens: the request boundary's proof that the user approved exactly this request, just now. A token
// is issued when the user clicks "Continue with AI", is bound to one request fingerprint, expires after a short time
// and is spent by the first redeem – whatever happens to the request afterwards. A failed dispatch is never retried
// with the same token: a retry is a new request and needs a new approval. Clock and randomness are injected, so the
// ledger stays pure enough to test every edge (expiry, replay, concurrency) deterministically.

/**
 * How long an approval stays valid: long enough for the page to send the request right after the click, short enough
 * that an approval forgotten in an open tab cannot start a request later (owner decision 2026-11-29: no standing consent).
 */
export const CONSENT_TTL_MS = 2 * 60_000;

/** Why a request was refused at the boundary. */
export type ConsentRefusal = 'missing' | 'unknown' | 'expired' | 'replayed' | 'mismatch';

const REFUSAL_TEXT: Record<ConsentRefusal, string> = {
  missing: 'This request uses an AI model and was sent without your confirmation, so nothing was sent.',
  unknown: 'The AI confirmation is not valid, so nothing was sent. Confirm again.',
  expired: 'The AI confirmation expired before the request was sent, so nothing was sent. Confirm again.',
  replayed: 'This AI confirmation was already used for one request, so nothing more was sent. Confirm again for a new request.',
  mismatch: 'The AI confirmation was given for a different request, so nothing was sent. Confirm again.',
};

export class ConsentRefused extends Error {
  readonly reason: ConsentRefusal;
  // A plain field, not a parameter property: the source runs under Node's type stripping (Crafthall source runs).
  constructor(reason: ConsentRefusal) {
    super(REFUSAL_TEXT[reason]);
    this.name = 'ConsentRefused';
    this.reason = reason;
  }
}

export interface ConsentGrant {
  readonly token: string;
  readonly expiresAt: number;
}

export interface ConsentLedgerOptions {
  now: () => number;
  /** A fresh unguessable token (e.g. 24 random bytes as hex); must never repeat. */
  newToken: () => string;
  ttlMs?: number;
}

interface Entry {
  fingerprint: string;
  expiresAt: number;
}

export interface ConsentLedger {
  /** Issues a token for one request with this fingerprint. */
  grant(fingerprint: string): ConsentGrant;
  /** Spends the token for a request with this fingerprint, or throws ConsentRefused. Synchronous: no two callers can spend one token. */
  redeem(token: unknown, fingerprint: string): void;
  /** Tokens issued and not yet spent or expired (for tests and status). */
  pending(): number;
}

export function createConsentLedger({ now, newToken, ttlMs = CONSENT_TTL_MS }: ConsentLedgerOptions): ConsentLedger {
  const open = new Map<string, Entry>();
  // Spent tokens are remembered until they would have expired, so a replay is reported as one, not as "unknown".
  const spent = new Map<string, number>();
  // Entries are kept one more TTL after they expire, so a late redeem is told "expired" or "replayed", not "unknown".
  const prune = (at: number) => {
    for (const [token, entry] of open) if (entry.expiresAt + ttlMs <= at) open.delete(token);
    for (const [token, expiresAt] of spent) if (expiresAt + ttlMs <= at) spent.delete(token);
  };
  return {
    grant(fingerprint) {
      const at = now();
      prune(at);
      const token = newToken();
      const grant = { token, expiresAt: at + ttlMs };
      open.set(token, { fingerprint, expiresAt: grant.expiresAt });
      return grant;
    },
    redeem(token, fingerprint) {
      if (typeof token !== 'string' || !token) throw new ConsentRefused('missing');
      const at = now();
      const entry = open.get(token);
      if (!entry) throw new ConsentRefused(spent.has(token) ? 'replayed' : 'unknown');
      open.delete(token);
      spent.set(token, entry.expiresAt);
      if (entry.expiresAt <= at) throw new ConsentRefused('expired');
      if (entry.fingerprint !== fingerprint) throw new ConsentRefused('mismatch');
      prune(at);
    },
    pending() {
      const at = now();
      prune(at);
      return [...open.values()].filter((entry) => entry.expiresAt > at).length;
    },
  };
}

/** A stable text of a request (object keys sorted), so a token binds to its content and not to key order. */
export function requestFingerprint(request: unknown): string {
  return JSON.stringify(request, (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  });
}

/**
 * The one way a consented request is sent: spend the token, then dispatch exactly once. A refused token dispatches
 * nothing; a failing dispatch is not retried (the token is already spent).
 */
export async function dispatchWithConsent<T>(ledger: ConsentLedger, approval: { token: unknown; fingerprint: string }, dispatch: () => Promise<T>): Promise<T> {
  ledger.redeem(approval.token, approval.fingerprint);
  return dispatch();
}
