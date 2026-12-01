// Scripted approval of a comparison (owner decision A on). The plan block prints a digest of exactly what
// one approval covers – the runs, the fixtures, the change, the caps, the provider and models. `compare --confirm-plan
// <digest>` approves that plan without a terminal, and only that plan: any changed input gives another digest, which
// is refused. "Once" is enforced by a local spent-digest record in the store folder (`STORE_DIR/approvals/`), claimed
// before the first run; a replayed digest is refused even when the plan is unchanged.
import { join } from 'node:path';
import { sha256Hex, STORE_DIR, type AuthMode, type Metric } from '@crafthall/optimize-engine';
import { requestFingerprint, type AiDisclosure } from '@crafthall/consent';

/** One fixture as it runs: what is replayed, what is checked, and its caps. */
export interface ApprovedFixture {
  name: string;
  commit: string;
  promptHash: string;
  check: string;
  maxBudgetUsd: number;
  timeoutMin: number;
}

/** Everything one approval of a comparison covers. A change to any field is another plan with another digest. */
export interface ApprovedPlan {
  /** The disclosed number of `claude -p` runs: the approval covers exactly these. */
  runs: number;
  runsPerTask: number;
  maxRuns: number;
  fixtures: readonly ApprovedFixture[];
  /** Salted hash of the patch file: the one change between the arms. */
  changeHash: string;
  costCapUsd: number;
  auth: AuthMode;
  metric: Metric;
  cv: number | null;
  monthlyVolume: number | null;
  trustFixtureConfig: boolean;
  /** Claude Code version the runs use, and the configured model of each arm (null: the Claude Code default). */
  claudeCode: string;
  models: { baseline: string | null; changed: string | null };
  disclosure: AiDisclosure;
}

/** Prefix of a plan digest, so it is not mistaken for a record id or a content hash. */
export const DIGEST_PREFIX = 'plan-';
/** 32 hex characters (128 bits) of the salted sha256: long enough that no other plan shares it by chance. */
const DIGEST_HEX_LENGTH = 32;
export const DIGEST_PATTERN = new RegExp(`^${DIGEST_PREFIX}[0-9a-f]{${DIGEST_HEX_LENGTH}}$`);
/** Folder of the spent-digest records, inside the git-ignored store. */
export const APPROVALS_DIR = `${STORE_DIR}/approvals`;

/**
 * The digest of a plan: the salted sha256 of its canonical text (sorted keys). The store salt binds it to this
 * repository's store, so a digest from another clone approves nothing here.
 */
export function planDigest(plan: ApprovedPlan, salt: string): string {
  return DIGEST_PREFIX + sha256Hex(`${salt}\u0000${requestFingerprint(plan)}`).slice(0, DIGEST_HEX_LENGTH);
}

/** Path of the spent record of a digest. */
export const spentRecordPath = (repoRoot: string, digest: string): string => join(repoRoot, APPROVALS_DIR, `${digest}.spent`);

export const CONFIRM_PLAN_MISMATCH = (given: string, expected: string): string =>
  `refused: --confirm-plan ${given} does not match this plan (digest ${expected}). The fixtures, the change, the caps, the model or another input changed since that digest was printed, or it belongs to another plan. Check the plan above and approve it with its own digest. Nothing was run and nothing was spent.`;
export const CONFIRM_PLAN_SPENT = (digest: string): string =>
  `refused: --confirm-plan ${digest} was already used; one digest approves its plan once. Run \`compare --plan-only\` again, check the plan and approve it again. Nothing was run and nothing was spent.`;
export const CONFIRM_PLAN_MALFORMED = `--confirm-plan needs the plan digest printed by the plan block (${DIGEST_PREFIX} followed by ${DIGEST_HEX_LENGTH} hex characters)`;
