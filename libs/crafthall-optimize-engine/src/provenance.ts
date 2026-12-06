// Provenance of every figure in `usage` and reconciliation with Claude Code's own rate limits.
// Every number the usage report prints is one of three kinds:
// - official: a value Claude Code itself reports (the `rate_limits` of its status-line input), passed through unchanged;
// - derived: computed from official per-request values by plain arithmetic (sums of the usage fields Claude Code
//   recorded for each request, shares of those sums);
// - estimate: a model of where tokens go (the shares behind the checks D1–D6, the effect of a fix).
// The rate limits cover your whole Claude plan: they count every repository, every machine and claude.ai, so this repository's
// records can only ever be a part of them. The reconciliation puts both side by side for the same window and says when
// they cannot agree (the sample's window is over, or the limit shows use the records read do not hold). It never turns
// a percentage into tokens: Claude Code does not publish the limit in tokens. Pure: the sample text comes in as a value.

import type { RequestFields } from './transcripts';
import type { UsageSession } from './token-usage';

export type Provenance = 'official' | 'derived' | 'estimate';
export const PROVENANCES: readonly Provenance[] = ['official', 'derived', 'estimate'];

/** One part of the usage report and where its numbers come from. */
export interface FigureProvenance {
  /** The report field (`--json`) the figures are in. */
  field: string;
  /** The heading the text output prints them under. */
  section: string;
  provenance: Provenance;
  basis: string;
}

const SUMS = "sums of the per-request usage fields Claude Code recorded in your session files (deduplicated by request id)";

/** Where every figure of the usage report comes from; the same list for every report. */
export const USAGE_PROVENANCE: readonly FigureProvenance[] = [
  { field: 'totals', section: 'Tokens by component', provenance: 'derived', basis: SUMS },
  { field: 'byModel', section: 'By model', provenance: 'derived', basis: SUMS },
  { field: 'byDay', section: 'By day (UTC)', provenance: 'derived', basis: SUMS },
  { field: 'byRole', section: 'Main conversation vs subagents', provenance: 'derived', basis: SUMS },
  { field: 'topSessions', section: 'Top sessions', provenance: 'derived', basis: SUMS },
  { field: 'byAgent', section: 'By agent', provenance: 'derived', basis: `${SUMS}, grouped by the agent Claude Code recorded for each request (attributionAgent, or the subagent file's agent type)` },
  { field: 'bySkill', section: 'By skill', provenance: 'derived', basis: `${SUMS}, grouped by the skill Claude Code recorded for each request (attributionSkill)` },
  { field: 'checks', section: 'Where the tokens go', provenance: 'estimate', basis: 'a model of which tokens each check is about (counted characters ÷ characters per token for text the records do not count)' },
  { field: 'improvements', section: 'How to improve', provenance: 'estimate', basis: 'the expected effect of each change, until compare measures it' },
  { field: 'limits', section: 'Rate limits', provenance: 'official', basis: "Claude Code's own rate_limits (used percentage and reset time), passed through unchanged; the repository's tokens beside them are derived" },
];

// ---------------------------------------------------------------------------------------------------------------
// The rate_limits sample

export type LimitWindow = 'five_hour' | 'seven_day';
export const LIMIT_WINDOWS: readonly LimitWindow[] = ['five_hour', 'seven_day'];
const WINDOW_MS: Readonly<Record<LimitWindow, number>> = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000 };
const WINDOW_NAME: Readonly<Record<LimitWindow, string>> = { five_hour: '5-hour', seven_day: '7-day' };

export interface RateLimitSample {
  window: LimitWindow;
  /** Claude Code's used percentage, 0..100 (official). */
  usedPercent: number;
  /** When the window resets (official), ISO 8601. */
  resetsAt: string;
}

export class RateLimitsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitsError';
  }
}

/**
 * Parses a recorded `rate_limits` sample: the JSON Claude Code passes to a status-line command (with a `rate_limits`
 * key), or the `rate_limits` object alone. Each window has `used_percentage` (0–100) and `resets_at` (Unix seconds or
 * an ISO time). Windows Claude Code did not send are left out; a sample with none, or with a bad value, throws.
 */
export function parseRateLimits(text: string): RateLimitSample[] {
  let json: unknown;
  try {
    json = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new RateLimitsError('the --rate-limits file is not valid JSON');
  }
  const root = json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  if (!root) throw new RateLimitsError('the --rate-limits file must be a JSON object');
  const limits = (root.rate_limits ?? root) as unknown;
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new RateLimitsError('"rate_limits" must be an object');
  const out: RateLimitSample[] = [];
  for (const window of LIMIT_WINDOWS) {
    const w = (limits as Record<string, unknown>)[window];
    if (w === undefined || w === null) continue;
    if (typeof w !== 'object' || Array.isArray(w)) throw new RateLimitsError(`rate_limits.${window} must be an object`);
    const { used_percentage: used, resets_at: resets } = w as Record<string, unknown>;
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) throw new RateLimitsError(`rate_limits.${window}.used_percentage must be a number from 0 to 100`);
    const ms = typeof resets === 'number' && Number.isFinite(resets) && resets > 0 ? resets * 1000 : typeof resets === 'string' ? Date.parse(resets) : NaN;
    if (!Number.isFinite(ms)) throw new RateLimitsError(`rate_limits.${window}.resets_at must be Unix seconds or an ISO time`);
    out.push({ window, usedPercent: used, resetsAt: new Date(ms).toISOString() });
  }
  if (!out.length) throw new RateLimitsError('the --rate-limits file has no five_hour or seven_day window (Claude Code sends rate_limits to the status line only on a Claude subscription)');
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Reconciliation

export type LimitGap = 'none' | 'window-over' | 'use-outside-records' | 'records-above-zero';

export interface LimitReconciliation {
  window: LimitWindow;
  /** Official. */
  usedPercent: number;
  /** Official. */
  resetsAt: string;
  /** Start of the window: resetsAt minus its length. */
  from: string;
  /** Derived: tokens of this repository's records inside [from, min(now, resetsAt)). */
  repoTokens: number;
  repoRequests: number;
  gap: LimitGap;
  note: string;
}

const requestTokens = (r: RequestFields): number => r.input + r.write5m + r.write1h + r.read + r.output;
const group = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * This repository's tokens in each sampled window, beside Claude Code's used percentage. Uses every request of the
 * sessions (not the --days window). Pure and deterministic for the same input.
 */
export function reconcileLimits(samples: readonly RateLimitSample[], sessions: readonly UsageSession[], now: Date): LimitReconciliation[] {
  const nowMs = now.getTime();
  return samples.map((s) => {
    const resetMs = Date.parse(s.resetsAt);
    const fromMs = resetMs - WINDOW_MS[s.window];
    const toMs = Math.min(nowMs, resetMs);
    let repoTokens = 0;
    let repoRequests = 0;
    for (const session of sessions)
      for (const r of session.fields.requests)
        if (Number.isFinite(r.t) && r.t >= fromMs && r.t < toMs) {
          repoTokens += requestTokens(r);
          repoRequests++;
        }
    const name = WINDOW_NAME[s.window];
    let gap: LimitGap = 'none';
    let note = `this repository's records hold ${group(repoTokens)} tokens of the ${name} window; the limit also counts other repositories, machines and claude.ai`;
    if (nowMs >= resetMs) {
      gap = 'window-over';
      note = `the sample's ${name} window ended at ${s.resetsAt}, so its percentage no longer describes now – record a new sample`;
    } else if (s.usedPercent > 0 && repoRequests === 0) {
      gap = 'use-outside-records';
      note = `Claude Code counts ${s.usedPercent}% of the ${name} limit used, but this repository's records hold no request in that window – the use is elsewhere (another repository, machine or claude.ai)`;
    } else if (s.usedPercent === 0 && repoRequests > 0) {
      gap = 'records-above-zero';
      note = `this repository's records hold ${group(repoTokens)} tokens in the ${name} window but Claude Code reports 0% used – the sample was probably taken before those requests; record a new sample`;
    }
    return { window: s.window, usedPercent: s.usedPercent, resetsAt: s.resetsAt, from: new Date(fromMs).toISOString(), repoTokens, repoRequests, gap, note };
  });
}

/** Text lines of the reconciliation (empty without a sample). */
export function formatLimits(limits: readonly LimitReconciliation[] | null): string[] {
  if (!limits?.length) return [];
  const lines = ["Rate limits (official: Claude Code's rate_limits sample, for your whole Claude plan; this repository's tokens beside them are derived):"];
  for (const l of limits) {
    lines.push(`  ${WINDOW_NAME[l.window]} window: ${l.usedPercent}% used (official), resets ${l.resetsAt}; this repository: ${group(l.repoTokens)} tokens in ${group(l.repoRequests)} requests since ${l.from} (derived)`);
    lines.push(`     ${l.gap === 'none' ? '' : 'gap: '}${l.note}`);
  }
  lines.push('');
  return lines;
}

/** The "where each number comes from" block of the text output. */
export function formatProvenance(withLimits: boolean): string[] {
  return [
    'Where each number comes from (official = reported by Claude Code; derived = arithmetic on official values; estimate = a model):',
    ...USAGE_PROVENANCE.filter((p) => withLimits || p.field !== 'limits').map((p) => `  ${p.section}: ${p.provenance} – ${p.basis}`),
  ];
}

// JSON schema parts (validate.ts subset).
export const provenanceSchema = {
  type: 'array',
  items: {
    type: 'object',
    required: ['field', 'section', 'provenance', 'basis'],
    additionalProperties: false,
    properties: { field: { type: 'string' }, section: { type: 'string' }, provenance: { enum: [...PROVENANCES] }, basis: { type: 'string' } },
  },
} as const;

export const limitsSchema = {
  type: ['array', 'null'],
  items: {
    type: 'object',
    required: ['window', 'usedPercent', 'resetsAt', 'from', 'repoTokens', 'repoRequests', 'gap', 'note'],
    additionalProperties: false,
    properties: {
      window: { enum: [...LIMIT_WINDOWS] },
      usedPercent: { type: 'number', minimum: 0, maximum: 100 },
      resetsAt: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T' },
      from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T' },
      repoTokens: { type: 'number', minimum: 0 },
      repoRequests: { type: 'integer', minimum: 0 },
      gap: { enum: ['none', 'window-over', 'use-outside-records', 'records-above-zero'] },
      note: { type: 'string' },
    },
  },
} as const;
