/**
 * Cost per agent and per skill. A session with four subagent files (three named, one not) read through the real
 * folder reader: the per-agent rows equal the hand sums in fixtures/attribution/README.md and add up to the total
 * exactly (tolerance 0 tokens: every request has exactly one agent); the skill rows are the requests Claude Code charged
 * to a skill. Property: on generated sessions with random attribution the agent rows partition the totals and the skill
 * rows never exceed them; free text in an attribution field is never kept.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  agentOf,
  buildTokenUsage,
  emptyTranscriptStats,
  formatTokenUsage,
  MAIN_CONVERSATION,
  metaAgentType,
  readSessionFields,
  readUsageFolder,
  tokenUsageSchemaV1,
  UNNAMED_SUBAGENT,
  validateAgainst,
  type RequestFields,
  type TokenComponents,
  type UsageSession,
} from '../src/index';

const DIR = join(import.meta.dirname, 'fixtures', 'attribution');
const fs = {
  readText: (p: string) => {
    try {
      return statSync(p).isFile() ? readFileSync(p, 'utf8') : undefined;
    } catch {
      return undefined;
    }
  },
  list: (p: string) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  },
};
const NOW = new Date('2026-11-21T00:00:00Z');
const keys = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output', 'total'] as const;
const sum = (rows: readonly TokenComponents[]) => Object.fromEntries(keys.map((k) => [k, rows.reduce((n, r) => n + r[k], 0)]));
const pick = (c: TokenComponents) => Object.fromEntries(keys.map((k) => [k, c[k]]));

describe('the attribution fixture (hand sums)', () => {
  const { sessions, stats } = readUsageFolder(fs, DIR);
  const rep = buildTokenUsage({ sessions, stats, now: NOW, days: 7, source: 'read-transcripts', usage: null, config: [], identities: [], bin: 'crafthall-optimize' });

  it('reads the agent type of each subagent file from its meta file, and nothing else of it', () => {
    expect(sessions.filter((s) => s.subagent).map((s) => s.agentType ?? null)).toEqual(['docs-writer', 'code-reviewer', 'test-runner', null]);
    expect(JSON.stringify(rep)).not.toContain('fixture: never read');
  });

  it('per agent: the hand sums, sorted by tokens', () => {
    expect(rep.byAgent.map((a) => [a.agent, a.total, a.requests])).toEqual([
      ['docs-writer', 4830, 3],
      [MAIN_CONVERSATION, 4640, 4],
      ['code-reviewer', 3220, 2],
      ['test-runner', 3220, 2],
      [UNNAMED_SUBAGENT, 1110, 1],
    ]);
  });

  it('the agent rows add up to the session total exactly (tolerance 0 tokens)', () => {
    expect(rep.totals.total).toBe(17_020);
    expect(sum(rep.byAgent)).toEqual(pick(rep.totals));
    expect(rep.byAgent.reduce((n, a) => n + a.requests, 0)).toBe(rep.inputs.requests);
  });

  it('per skill: only the requests Claude Code charged to a skill', () => {
    expect(rep.bySkill.map((s) => [s.skill, s.total, s.requests])).toEqual([
      ['release-notes', 2420, 2],
      ['style-guide', 1610, 1],
    ]);
  });

  it('text, schema and provenance', () => {
    const text = formatTokenUsage(rep);
    expect(text).toContain('By agent (the agent Claude Code charged each request to; the rows add up to the total):');
    expect(text.some((l) => /^ {2}docs-writer +4,830 +28\.4% {2}3 requests$/.test(l))).toBe(true);
    expect(text.some((l) => l.startsWith('By skill (requests Claude Code charged to a skill; 23.7% of the tokens'))).toBe(true);
    expect(validateAgainst(tokenUsageSchemaV1, JSON.parse(JSON.stringify(rep)))).toEqual([]);
    expect(rep.provenance.filter((p) => p.field === 'byAgent' || p.field === 'bySkill').map((p) => p.provenance)).toEqual(['derived', 'derived']);
  });
});

describe('what is kept of attribution fields', () => {
  it('a name, never free text', () => {
    const line = (a: unknown, s: unknown) => JSON.stringify({ type: 'assistant', requestId: 'r', timestamp: '2026-11-20T00:00:00Z', attributionAgent: a, attributionSkill: s, message: { usage: { input_tokens: 1 } } });
    expect(readSessionFields(line('docs-writer', 'plugin:skill')).requests[0]).toMatchObject({ agent: 'docs-writer', skill: 'plugin:skill' });
    expect(readSessionFields(line('rewrite the whole README please', { x: 1 })).requests[0]).toMatchObject({ agent: null, skill: null });
    expect(metaAgentType('{"agentType":"reviewer","description":"secret text"}')).toBe('reviewer');
    expect(metaAgentType('{"agentType":"two words"}')).toBeNull();
    expect(metaAgentType('not json')).toBeNull();
    expect(metaAgentType(undefined)).toBeNull();
  });
});

describe('property: the agent rows partition the totals', () => {
  const name = fc.constantFrom('docs-writer', 'reviewer', 'tester', 'planner');
  const request: fc.Arbitrary<RequestFields> = fc.record({
    t: fc.integer({ min: Date.parse('2026-11-15T00:00:00Z'), max: Date.parse('2026-11-20T23:00:00Z') }),
    sidechain: fc.boolean(),
    input: fc.nat(5000),
    write5m: fc.nat(5000),
    write1h: fc.nat(5000),
    read: fc.nat(50000),
    output: fc.nat(5000),
    model: fc.constant('claude-opus-5-5'),
    agent: fc.option(name, { nil: null }),
    skill: fc.option(fc.constantFrom('a', 'b'), { nil: null }),
  });
  const session = fc.record({
    id: fc.constantFrom('s1', 's2', 's3'),
    subagent: fc.boolean(),
    fields: fc.record({ requests: fc.array(request, { maxLength: 12 }), toolResults: fc.constant([]), ttlSplit: fc.boolean() }),
    agentType: fc.option(name, { nil: undefined }),
  }).map((s): UsageSession => ({ id: s.id, subagent: s.subagent, fields: { requests: s.fields.requests, toolResults: [], ttlSplit: s.fields.ttlSplit }, ...(s.agentType === undefined ? {} : { agentType: s.agentType }) }));

  it('holds on generated sessions', () => {
    fc.assert(
      fc.property(fc.array(session, { minLength: 1, maxLength: 6 }), (sessions) => {
        const rep = buildTokenUsage({ sessions, stats: emptyTranscriptStats(), now: NOW, days: 7, source: 'read-transcripts', usage: null, config: [], identities: [], bin: 'x' });
        expect(sum(rep.byAgent)).toEqual(pick(rep.totals));
        for (const k of keys) expect(sum(rep.bySkill)[k]).toBeLessThanOrEqual(rep.totals[k]);
        expect(new Set(rep.byAgent.map((a) => a.agent)).size).toBe(rep.byAgent.length);
        for (const s of sessions) for (const r of s.fields.requests) expect(rep.byAgent.map((a) => a.agent)).toContain(agentOf(s, r));
      }),
      { numRuns: 150 },
    );
  });
});
