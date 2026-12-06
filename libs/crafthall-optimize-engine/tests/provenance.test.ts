/**
 * Provenance and rate limits. Every figure of the usage report is labelled official, derived or estimate; a
 * recorded rate_limits sample (the status-line input shape Claude Code documents) is parsed and reconciled with this
 * repository's records. Differential: the engine's window sums against an independent naive count over the raw JSONL
 * usage fields, and against the hand-written expected.json. Gaps: a window that is over, use outside the records, and
 * records above a 0 % sample. A property: the repository's tokens in a window never exceed the sum of all its requests.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildTokenUsage,
  claimViolations,
  costLabels,
  emptyTranscriptStats,
  formatTokenUsage,
  parseRateLimits,
  readSessionFields,
  reconcileLimits,
  tokenUsageSchemaV1,
  USAGE_PROVENANCE,
  validateAgainst,
  type UsageSession,
} from '../src/index';

const FIX = join(import.meta.dirname, 'fixtures');
const VERSIONS = ['v2.1.321', 'v2.1.326', 'v2.1.330'];
const sample = readFileSync(join(FIX, 'rate-limits', 'statusline-input.json'), 'utf8');
const expected = JSON.parse(readFileSync(join(FIX, 'rate-limits', 'expected.json'), 'utf8')) as { now: string; limits: Record<string, unknown>[] };
const NOW = new Date(expected.now);

const load = () => {
  const stats = emptyTranscriptStats();
  const sessions: UsageSession[] = VERSIONS.map((v, i) => ({ id: `session-${i + 1}`, subagent: false, fields: readSessionFields(readFileSync(join(FIX, 'sessions', `${v}.jsonl`), 'utf8'), stats) }));
  return { sessions, stats };
};

/** Independent count: every assistant line's usage fields, deduplicated by requestId (last line wins), inside [from, to). */
function naiveWindow(fromMs: number, toMs: number): { tokens: number; requests: number } {
  let tokens = 0;
  let requests = 0;
  for (const v of VERSIONS) {
    const byId = new Map<string, { t: number; n: number }>();
    for (const line of readFileSync(join(FIX, 'sessions', `${v}.jsonl`), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let r: { type?: string; requestId?: string; timestamp?: string; message?: { usage?: Record<string, unknown> } };
      try {
        r = JSON.parse(line);
      } catch {
        continue; // the fixtures hold malformed lines on purpose
      }
      const u = r.message?.usage;
      if (r.type !== 'assistant' || !u || !r.requestId) continue;
      const num = (x: unknown) => (typeof x === 'number' ? x : 0);
      byId.set(r.requestId, { t: Date.parse(r.timestamp ?? ''), n: num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens) + num(u.output_tokens) });
    }
    for (const { t, n } of byId.values())
      if (t >= fromMs && t < toMs) {
        tokens += n;
        requests++;
      }
  }
  return { tokens, requests };
}

describe('parseRateLimits', () => {
  it('reads the five_hour and seven_day windows of a status-line input and ignores spend_limit', () => {
    expect(parseRateLimits(sample)).toEqual([
      { window: 'five_hour', usedPercent: 23.5, resetsAt: '2026-11-20T13:00:00.000Z' },
      { window: 'seven_day', usedPercent: 41.2, resetsAt: '2026-11-25T00:00:00.000Z' },
    ]);
    // The rate_limits object alone, one window, an ISO reset time.
    expect(parseRateLimits('{"five_hour":{"used_percentage":0,"resets_at":"2026-11-20T13:00:00Z"}}')).toHaveLength(1);
  });

  it('refuses what is not a sample', () => {
    for (const [text, re] of [
      ['{', /not valid JSON/],
      ['[]', /JSON object/],
      ['{"rate_limits": 3}', /must be an object/],
      ['{"rate_limits": {}}', /no five_hour or seven_day/],
      ['{"rate_limits": {"spend_limit": {"used_percentage": 1, "resets_at": 1}}}', /no five_hour or seven_day/],
      ['{"five_hour": {"used_percentage": 101, "resets_at": 1}}', /0 to 100/],
      ['{"five_hour": {"used_percentage": "5", "resets_at": 1}}', /0 to 100/],
      ['{"five_hour": {"used_percentage": 5, "resets_at": "soon"}}', /resets_at/],
      ['{"five_hour": []}', /must be an object/],
    ] as const)
      expect(() => parseRateLimits(text), text).toThrow(re);
  });
});

describe('reconcileLimits (differential)', () => {
  const { sessions } = load();
  const got = reconcileLimits(parseRateLimits(sample), sessions, NOW);

  it('matches the hand-written expected.json', () => {
    expect(got.map(({ note: _note, ...rest }) => rest)).toEqual(expected.limits);
  });

  it('matches an independent count over the raw JSONL usage fields', () => {
    for (const l of got) {
      const naive = naiveWindow(Date.parse(l.from), Math.min(NOW.getTime(), Date.parse(l.resetsAt)));
      expect({ tokens: l.repoTokens, requests: l.repoRequests }, l.window).toEqual(naive);
    }
  });

  it('names each gap', () => {
    const at = (iso: string) => new Date(iso);
    const s = parseRateLimits(sample);
    expect(reconcileLimits(s, sessions, at('2026-11-27T00:00:00Z')).map((l) => l.gap)).toEqual(['window-over', 'window-over']);
    expect(reconcileLimits(s, sessions, at('2026-11-20T08:30:00Z')).map((l) => l.gap)).toEqual(['use-outside-records', 'use-outside-records']);
    const zero = parseRateLimits('{"five_hour":{"used_percentage":0,"resets_at":1795179600}}');
    const [z] = reconcileLimits(zero, sessions, NOW);
    expect(z!.gap).toBe('records-above-zero');
    expect(z!.note).toMatch(/record a new sample/);
    expect(got[0]!.note).toMatch(/other repositories, machines and claude\.ai/);
  });

  it('property: a window never holds more than all the requests', () => {
    const all = naiveWindow(-Infinity, Infinity);
    fc.assert(
      fc.property(fc.integer({ min: 1_795_000_000, max: 1_796_000_000 }), fc.double({ min: 0, max: 100, noNaN: true }), fc.integer({ min: 1_795_000_000, max: 1_796_000_000 }), (reset, used, now) => {
        const s = [{ window: 'five_hour' as const, usedPercent: used, resetsAt: new Date(reset * 1000).toISOString() }, { window: 'seven_day' as const, usedPercent: used, resetsAt: new Date(reset * 1000).toISOString() }];
        for (const l of reconcileLimits(s, sessions, new Date(now * 1000))) {
          expect(l.repoTokens).toBeLessThanOrEqual(all.tokens);
          expect(l.repoRequests).toBeLessThanOrEqual(all.requests);
          expect(l.repoTokens).toEqual(naiveWindow(Date.parse(l.from), Math.min(now * 1000, reset * 1000)).tokens);
        }
      }),
      { numRuns: 80 },
    );
  });
});

describe('the usage report carries provenance and limits', () => {
  const { sessions, stats } = load();
  const base = { sessions, stats, now: NOW, days: 7, source: 'read-transcripts' as const, usage: null, config: [], identities: [], bin: 'crafthall-optimize' };

  it('every report field with figures has one provenance label', () => {
    const rep = buildTokenUsage(base);
    expect(rep.limits).toBeNull();
    const fields = rep.provenance.map((p) => p.field);
    for (const f of ['totals', 'byModel', 'byDay', 'byRole', 'topSessions', 'checks', 'improvements', 'limits']) expect(fields, f).toContain(f);
    expect(new Set(fields).size).toBe(fields.length);
    expect(USAGE_PROVENANCE.find((p) => p.field === 'checks')!.provenance).toBe('estimate');
    expect(USAGE_PROVENANCE.find((p) => p.field === 'totals')!.provenance).toBe('derived');
    expect(validateAgainst(tokenUsageSchemaV1, JSON.parse(JSON.stringify(rep)))).toEqual([]);
    const text = formatTokenUsage(rep);
    expect(text.some((l) => l.startsWith('Where each number comes from'))).toBe(true);
    expect(text.some((l) => l.startsWith('Rate limits'))).toBe(false);
  });

  it('with a sample: the limits block, valid JSON, no currency figure, the claim rules pass', () => {
    const rep = buildTokenUsage({ ...base, rateLimits: parseRateLimits(sample) });
    expect(rep.limits).toHaveLength(2);
    expect(validateAgainst(tokenUsageSchemaV1, JSON.parse(JSON.stringify(rep)))).toEqual([]);
    const text = formatTokenUsage(rep);
    expect(text).toContain('  5-hour window: 23.5% used (official), resets 2026-11-20T13:00:00.000Z; this repository: 1,009,320 tokens in 24 requests since 2026-11-20T08:00:00.000Z (derived)');
    expect(text.join('\n')).not.toMatch(/314|500|USD|\$/);
    expect(claimViolations(text, { labels: costLabels(undefined, 'subscription'), report: false })).toEqual([]);
  });
});
