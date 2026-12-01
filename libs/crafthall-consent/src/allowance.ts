// A batch approval with a hard count: when one confirmation covers a disclosed number of requests (Crafthall
// Optimize's comparison plan: "N runs"), every request spends one unit right before it is dispatched, and the request
// after the last unit is refused. So no retry, fallback or extra run can ride on the approval beyond what was shown.
import { MAX_REQUESTS_PER_APPROVAL } from './disclosure.ts';
import { ConsentRefused } from './ledger.ts';

export interface ConsentAllowance {
  /** Spends one approved request, or throws ConsentRefused('replayed') when all of them were used. */
  spend(): void;
  remaining(): number;
}

export function createConsentAllowance(approvedRequests: number): ConsentAllowance {
  if (!Number.isInteger(approvedRequests) || approvedRequests < 0 || approvedRequests > MAX_REQUESTS_PER_APPROVAL) {
    throw new RangeError(`approved requests must be a whole number from 0 to ${MAX_REQUESTS_PER_APPROVAL}`);
  }
  let left = approvedRequests;
  return {
    spend() {
      if (left <= 0) throw new ConsentRefused('replayed');
      left--;
    },
    remaining: () => left,
  };
}

/** No approval at all: every request is refused (what a run without a confirmation gets). */
export const NO_CONSENT: ConsentAllowance = {
  spend() {
    throw new ConsentRefused('missing');
  },
  remaining: () => 0,
};
