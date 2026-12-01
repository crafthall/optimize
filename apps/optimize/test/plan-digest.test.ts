// The plan digest of `compare --confirm-plan`: it binds every field of the approved plan (property test), it
// is bound to the store salt, and the spent record is claimed exclusively on disk. Pure, apart from one temp folder.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createAiDisclosure } from '@crafthall/consent';
import { createFileOnce } from '../src/node-deps';
import { APPROVALS_DIR, DIGEST_PATTERN, planDigest, spentRecordPath, type ApprovedPlan } from '../src/plan-digest';

const SALT = 'ab'.repeat(32);

const fixtureArb = fc.record({
  name: fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/),
  commit: fc.stringMatching(/^[0-9a-f]{40}$/),
  promptHash: fc.stringMatching(/^sha256-salted:[0-9a-f]{64}$/),
  check: fc.string({ minLength: 1, maxLength: 20 }),
  maxBudgetUsd: fc.double({ min: 0.01, max: 100, noNaN: true }),
  timeoutMin: fc.integer({ min: 1, max: 120 }),
});

const planArb: fc.Arbitrary<ApprovedPlan> = fc
  .record({
    runs: fc.integer({ min: 2, max: 500 }),
    runsPerTask: fc.integer({ min: 1, max: 50 }),
    maxRuns: fc.integer({ min: 2, max: 10_000 }),
    fixtures: fc.array(fixtureArb, { minLength: 1, maxLength: 3 }),
    changeHash: fc.stringMatching(/^sha256-salted:[0-9a-f]{64}$/),
    costCapUsd: fc.double({ min: 0, max: 10_000, noNaN: true }),
    auth: fc.constantFrom('api-key' as const, 'subscription' as const),
    metric: fc.constantFrom('tokens' as const, 'cost' as const),
    cv: fc.option(fc.double({ min: 0.01, max: 10, noNaN: true })),
    monthlyVolume: fc.option(fc.double({ min: 1, max: 1e6, noNaN: true })),
    trustFixtureConfig: fc.boolean(),
    claudeCode: fc.constantFrom('2.1.0 (Claude Code)', '2.1.1 (Claude Code)'),
    models: fc.record({ baseline: fc.option(fc.constantFrom('opus', 'sonnet')), changed: fc.option(fc.constantFrom('opus', 'sonnet')) }),
  })
  .map((p) => ({
    ...p,
    disclosure: createAiDisclosure({
      action: `Runs your fixture tasks: ${p.runs} runs`,
      provider: 'Anthropic, through your Claude Code CLI',
      model: null,
      execution: 'remote',
      billing: p.auth === 'subscription' ? 'subscription-allowance' : 'api-charges',
      dataCategories: ["each fixture's prompt"],
      costEstimate: `at most $${p.costCapUsd.toFixed(2)}`,
      requestCount: p.runs,
      agentMakesMoreCalls: true,
    }),
  }));

/** One changed value per plan field (top-level, per fixture field, per arm model, disclosure): each is another plan. */
const MUTATIONS: Record<string, (p: ApprovedPlan) => ApprovedPlan> = {
  runs: (p) => ({ ...p, runs: p.runs + 1 }),
  runsPerTask: (p) => ({ ...p, runsPerTask: p.runsPerTask + 1 }),
  maxRuns: (p) => ({ ...p, maxRuns: p.maxRuns + 1 }),
  'fixture added': (p) => ({ ...p, fixtures: [...p.fixtures, { ...p.fixtures[0]!, name: `${p.fixtures[0]!.name}x` }] }),
  'fixture removed': (p) => ({ ...p, fixtures: p.fixtures.length > 1 ? p.fixtures.slice(1) : [] }),
  'fixture order': (p) => ({ ...p, fixtures: p.fixtures.length > 1 ? [...p.fixtures].reverse() : [p.fixtures[0]!, p.fixtures[0]!] }),
  ...Object.fromEntries(
    (['name', 'commit', 'promptHash', 'check'] as const).map((k) => [`fixture ${k}`, (p: ApprovedPlan) => ({ ...p, fixtures: [{ ...p.fixtures[0]!, [k]: `${p.fixtures[0]![k]}0` }, ...p.fixtures.slice(1)] })]),
  ),
  'fixture maxBudgetUsd': (p) => ({ ...p, fixtures: [{ ...p.fixtures[0]!, maxBudgetUsd: p.fixtures[0]!.maxBudgetUsd + 0.01 }, ...p.fixtures.slice(1)] }),
  'fixture timeoutMin': (p) => ({ ...p, fixtures: [{ ...p.fixtures[0]!, timeoutMin: p.fixtures[0]!.timeoutMin + 1 }, ...p.fixtures.slice(1)] }),
  changeHash: (p) => ({ ...p, changeHash: `${p.changeHash.slice(0, -1)}${p.changeHash.endsWith('0') ? '1' : '0'}` }),
  costCapUsd: (p) => ({ ...p, costCapUsd: p.costCapUsd + 0.01 }),
  auth: (p) => ({ ...p, auth: p.auth === 'api-key' ? 'subscription' : 'api-key' }),
  metric: (p) => ({ ...p, metric: p.metric === 'cost' ? 'tokens' : 'cost' }),
  cv: (p) => ({ ...p, cv: p.cv === null ? 0.3 : null }),
  monthlyVolume: (p) => ({ ...p, monthlyVolume: p.monthlyVolume === null ? 100 : null }),
  trustFixtureConfig: (p) => ({ ...p, trustFixtureConfig: !p.trustFixtureConfig }),
  claudeCode: (p) => ({ ...p, claudeCode: `${p.claudeCode} ` }),
  'baseline model': (p) => ({ ...p, models: { ...p.models, baseline: p.models.baseline === 'haiku' ? null : 'haiku' } }),
  'changed model': (p) => ({ ...p, models: { ...p.models, changed: p.models.changed === 'haiku' ? null : 'haiku' } }),
  'disclosure provider': (p) => ({ ...p, disclosure: { ...p.disclosure, provider: `${p.disclosure.provider} ` } }),
  'disclosure model': (p) => ({ ...p, disclosure: { ...p.disclosure, model: 'claude-opus-5-5' } }),
  'disclosure billing': (p) => ({ ...p, disclosure: { ...p.disclosure, billing: p.disclosure.billing === 'local' ? 'unknown' : 'local' } }),
  'disclosure data': (p) => ({ ...p, disclosure: { ...p.disclosure, dataCategories: [...p.disclosure.dataCategories, 'more'] } }),
  'disclosure requestCount': (p) => ({ ...p, disclosure: { ...p.disclosure, requestCount: p.disclosure.requestCount + 1 } }),
};

describe('plan digest', () => {
  it('is a well-formed, stable digest of the plan (same plan, same salt: same digest)', () => {
    fc.assert(
      fc.property(planArb, (p) => {
        const d = planDigest(p, SALT);
        expect(d).toMatch(DIGEST_PATTERN);
        expect(planDigest(structuredClone(p), SALT)).toBe(d);
      }),
    );
  });

  it('binds every plan field: changing any one gives another digest (property)', () => {
    // Every field of ApprovedPlan has a mutation here, so a new field without one fails this list first.
    const fields: (keyof ApprovedPlan)[] = ['runs', 'runsPerTask', 'maxRuns', 'fixtures', 'changeHash', 'costCapUsd', 'auth', 'metric', 'cv', 'monthlyVolume', 'trustFixtureConfig', 'claudeCode', 'models', 'disclosure'];
    fc.assert(
      fc.property(planArb, (p) => {
        expect(Object.keys(p).sort()).toEqual([...fields].sort());
        const d = planDigest(p, SALT);
        for (const [what, mutate] of Object.entries(MUTATIONS)) expect(planDigest(mutate(p), SALT), what).not.toBe(d);
      }),
      { numRuns: 200 },
    );
  });

  it('key order does not matter, the salt does (a digest from another store approves nothing here)', () => {
    fc.assert(
      fc.property(planArb, (p) => {
        const reordered = Object.fromEntries(Object.entries(p).reverse()) as unknown as ApprovedPlan;
        expect(planDigest(reordered, SALT)).toBe(planDigest(p, SALT));
        expect(planDigest(p, 'cd'.repeat(32))).not.toBe(planDigest(p, SALT));
      }),
    );
  });
});

describe('spent record', () => {
  it('lives in the store approvals folder and is created exclusively: the second claim of a digest fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'optimize-digest-'));
    try {
      const path = spentRecordPath(root, 'plan-' + '0'.repeat(32));
      expect(path.startsWith(join(root, APPROVALS_DIR))).toBe(true);
      expect(createFileOnce(path, 'first\n')).toBe(true);
      expect(createFileOnce(path, 'second\n')).toBe(false);
      expect(readFileSync(path, 'utf8')).toBe('first\n');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
