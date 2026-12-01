// The consent boundary: zero dispatches before consent, on a missing, unknown, expired, replayed or
// mismatched token; exactly one dispatch on a valid one; no retry on a failing dispatch; one winner when the same
// token is spent concurrently. Plus the disclosure invariants and the shared copy.
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  AI_CONSENT_COPY,
  CONSENT_TTL_MS,
  ConsentRefused,
  createAiDisclosure,
  createConsentAllowance,
  createConsentLedger,
  disclosureLines,
  dispatchWithConsent,
  InvalidDisclosure,
  NO_CONSENT,
  requestFingerprint,
  type AiDisclosure,
} from '../src/index.ts';

const clock = () => {
  let at = 1_000_000;
  return { now: () => at, advance: (ms: number) => (at += ms) };
};
const tokens = () => {
  let n = 0;
  return () => `token-${++n}`;
};
const ledgerAt = (c = clock()) => ({ c, ledger: createConsentLedger({ now: c.now, newToken: tokens() }) });
const refusal = (f: () => unknown): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof ConsentRefused ? e.reason : String(e);
  }
};
const FP = requestFingerprint({ scope: 'all', hints: [{ key: 'a' }] });

describe('consent ledger', () => {
  it('a granted token is spent once for its own request', () => {
    const { ledger } = ledgerAt();
    const { token } = ledger.grant(FP);
    expect(ledger.pending()).toBe(1);
    expect(refusal(() => ledger.redeem(token, FP))).toBeNull();
    expect(ledger.pending()).toBe(0);
  });

  it('refuses a missing, unknown, replayed, mismatched and expired token', () => {
    const { c, ledger } = ledgerAt();
    expect(refusal(() => ledger.redeem(undefined, FP))).toBe('missing');
    expect(refusal(() => ledger.redeem('', FP))).toBe('missing');
    expect(refusal(() => ledger.redeem('made-up', FP))).toBe('unknown');
    const once = ledger.grant(FP).token;
    ledger.redeem(once, FP);
    expect(refusal(() => ledger.redeem(once, FP))).toBe('replayed');
    const other = ledger.grant(requestFingerprint({ scope: 'one', hints: [{ key: 'b' }] })).token;
    expect(refusal(() => ledger.redeem(other, FP))).toBe('mismatch');
    // A mismatched try spends the token: it cannot be probed until a match is found.
    expect(refusal(() => ledger.redeem(other, FP))).toBe('replayed');
    const late = ledger.grant(FP).token;
    c.advance(CONSENT_TTL_MS);
    expect(refusal(() => ledger.redeem(late, FP))).toBe('expired');
  });

  it('a token is valid until just before its expiry', () => {
    const { c, ledger } = ledgerAt();
    const { token, expiresAt } = ledger.grant(FP);
    c.advance(expiresAt - c.now() - 1);
    expect(refusal(() => ledger.redeem(token, FP))).toBeNull();
  });

  it('the fingerprint ignores key order but not content', () => {
    expect(requestFingerprint({ a: 1, b: { c: 2, d: 3 } })).toBe(requestFingerprint({ b: { d: 3, c: 2 }, a: 1 }));
    expect(requestFingerprint({ hints: ['x', 'y'] })).not.toBe(requestFingerprint({ hints: ['y', 'x'] }));
  });
});

describe('dispatchWithConsent', () => {
  it('dispatches nothing without a valid approval', async () => {
    const { ledger } = ledgerAt();
    const dispatch = vi.fn(async () => 'sent');
    for (const token of [undefined, 'nope']) await expect(dispatchWithConsent(ledger, { token, fingerprint: FP }, dispatch)).rejects.toBeInstanceOf(ConsentRefused);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('dispatches exactly once on a valid approval; a failing dispatch is not retried with the same token', async () => {
    const { ledger } = ledgerAt();
    const { token } = ledger.grant(FP);
    const dispatch = vi.fn(async () => {
      throw new Error('provider down');
    });
    await expect(dispatchWithConsent(ledger, { token, fingerprint: FP }, dispatch)).rejects.toThrow('provider down');
    await expect(dispatchWithConsent(ledger, { token, fingerprint: FP }, dispatch)).rejects.toMatchObject({ reason: 'replayed' });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('concurrent requests with one token: exactly one dispatch', async () => {
    const { ledger } = ledgerAt();
    const { token } = ledger.grant(FP);
    const dispatch = vi.fn(async () => 'sent');
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => dispatchWithConsent(ledger, { token, fingerprint: FP }, dispatch)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('property: over any sequence of grants, redeems and clock steps, dispatches never exceed fresh matching grants', () => {
    const op = fc.oneof(
      fc.record({ kind: fc.constant('grant' as const), request: fc.integer({ min: 0, max: 2 }) }),
      fc.record({ kind: fc.constant('redeem' as const), pick: fc.integer({ min: 0, max: 20 }), request: fc.integer({ min: 0, max: 2 }) }),
      fc.record({ kind: fc.constant('wait' as const), ms: fc.integer({ min: 0, max: CONSENT_TTL_MS }) }),
    );
    fc.assert(
      fc.property(fc.array(op, { maxLength: 60 }), (ops) => {
        const { c, ledger } = ledgerAt();
        const granted: { token: string; request: number; expiresAt: number; used: boolean }[] = [];
        let dispatched = 0;
        for (const o of ops) {
          if (o.kind === 'wait') c.advance(o.ms);
          if (o.kind === 'grant') granted.push({ ...ledger.grant(String(o.request)), request: o.request, used: false });
          if (o.kind !== 'redeem') continue;
          const g = granted[o.pick];
          const ok = refusal(() => ledger.redeem(g?.token, String(o.request))) === null;
          const expected = !!g && !g.used && g.request === o.request && g.expiresAt > c.now();
          if (g) g.used = true;
          expect(ok).toBe(expected);
          if (ok) dispatched++;
        }
        expect(dispatched).toBeLessThanOrEqual(granted.length);
      }),
    );
  });
});

describe('consent allowance (a disclosed batch)', () => {
  it('allows exactly the approved number of requests', () => {
    const a = createConsentAllowance(2);
    a.spend();
    a.spend();
    expect(refusal(() => a.spend())).toBe('replayed');
    expect(a.remaining()).toBe(0);
  });

  it('NO_CONSENT refuses the first request', () => {
    expect(refusal(() => NO_CONSENT.spend())).toBe('missing');
  });

  it('rejects an impossible count', () => {
    for (const n of [-1, 1.5, 10_001]) expect(() => createConsentAllowance(n)).toThrow(RangeError);
  });
});

const disclosure = (over: Partial<AiDisclosure> = {}): AiDisclosure => ({
  action: 'Fix 2 hints from the check in this repository',
  provider: 'Anthropic, through your Claude Code session',
  model: null,
  execution: 'remote',
  billing: 'unknown',
  dataCategories: ['the selected hints'],
  costEstimate: null,
  requestCount: 1,
  agentMakesMoreCalls: true,
  ...over,
});

describe('AI disclosure', () => {
  it('validates its invariants when created', () => {
    expect(() => createAiDisclosure(disclosure({ action: '  ' }))).toThrow(InvalidDisclosure);
    expect(() => createAiDisclosure(disclosure({ dataCategories: [' '] }))).toThrow(InvalidDisclosure);
    expect(() => createAiDisclosure(disclosure({ requestCount: 0 }))).toThrow(InvalidDisclosure);
    expect(() => createAiDisclosure(disclosure({ billing: 'free' as never }))).toThrow(InvalidDisclosure);
    expect(Object.isFrozen(createAiDisclosure(disclosure()))).toBe(true);
  });

  it('terminal lines: the owner’s question first, unknown cost and model said as unknown, the agent limitation last', () => {
    const lines = disclosureLines(createAiDisclosure(disclosure()));
    expect(lines[0]).toBe(AI_CONSENT_COPY.question);
    expect(lines.join('\n')).toContain(`Tokens and cost: ${AI_CONSENT_COPY.costUnknown}`);
    expect(lines.join('\n')).toContain(`Model: ${AI_CONSENT_COPY.modelUnknown}`);
    expect(lines.at(-1)).toContain(AI_CONSENT_COPY.agentMakesMoreCalls);
  });

  it('the copy is the owner’s suggested wording', () => {
    expect(AI_CONSENT_COPY.question).toBe('This action uses an AI model and will consume tokens. Depending on your provider and plan, it may use your allowance or incur charges. Continue?');
    expect([AI_CONSENT_COPY.cancel, AI_CONSENT_COPY.confirm]).toEqual(['Cancel', 'Continue with AI']);
  });
});
