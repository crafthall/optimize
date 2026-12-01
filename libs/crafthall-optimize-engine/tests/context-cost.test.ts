// Estimated startup context: counting on fixtures of known sizes, scopes, imports, listing limits, the delta,
// and properties (identical → zero delta; adding text never lowers the estimate; a skill body is never always loaded).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CHARS_PER_TOKEN,
  LISTING_ENTRY_CAP,
  contextCostDelta,
  contextCostLine,
  estimateContextCost,
  estimateTokens,
  formatContextDelta,
  importsOf,
  isAlwaysLoadedPath,
  type ContextFile,
} from '../src/context-cost';

const x = (n: number): string => 'x'.repeat(n);
const skill = (name: string, desc: string, body: string, extra = ''): ContextFile => ({
  path: `.claude/skills/${name}/SKILL.md`,
  text: `---\nname: ${name}\ndescription: ${desc}\n${extra}---\n${body}`,
});
const agent = (name: string, desc: string, body: string): ContextFile => ({ path: `.claude/agents/${name}.md`, text: `---\nname: ${name}\ndescription: ${desc}\n---\n${body}` });
const of = (c: ReturnType<typeof estimateContextCost>, path: string, kind?: string) => c.contributions.filter((k) => k.path === path && (!kind || k.kind === kind));

describe('counting on fixtures of known sizes', () => {
  it('chars ÷ 4 rounded up', () => {
    expect(CHARS_PER_TOKEN).toBe(4);
    expect([0, 1, 4, 5, 400, 401].map(estimateTokens)).toEqual([0, 1, 1, 2, 100, 101]);
  });

  it('CLAUDE.md 4,000 chars + rule 800 + one agent listing → exact always-loaded tokens', () => {
    const c = estimateContextCost([
      { path: 'CLAUDE.md', text: x(4000) },
      { path: '.claude/rules/style.md', text: x(800) },
      { path: '.claude/rules/api.md', text: `---\npaths: src/api/**\n---\n${x(1000)}` },
      agent('dev', x(36), x(2000)),
      { path: 'docs/notes.md', text: x(9999) },
    ]);
    // listing entry "- dev: " = name 3 + 4 + 36 = 43 chars → 11 tokens
    expect(c.alwaysTokens).toBe(1000 + 200 + 11);
    expect(c.byGroup).toEqual({ instructions: 1200, skills: 0, agents: 11 });
    expect(of(c, '.claude/rules/api.md')[0]!.scope).toBe('conditional');
    expect(of(c, '.claude/agents/dev.md', 'agent-body')[0]!.scope).toBe('on-demand');
    expect(c.contributions.some((k) => k.path === 'docs/notes.md')).toBe(false);
    expect(c.estimate).toBe(true);
    expect(contextCostLine(c)).toMatch(/^Estimated workspace-controlled startup context: ~1,211 tokens \(estimate/);
  });

  it('skill: listing always, body on demand; disable-model-invocation removes the listing entry', () => {
    const c = estimateContextCost([skill('release', x(100), x(8000)), skill('deploy', x(100), x(400), 'disable-model-invocation: true\n')]);
    expect(of(c, '.claude/skills/release/SKILL.md', 'skill-listing')[0]).toMatchObject({ scope: 'always', chars: 7 + 4 + 100 });
    expect(of(c, '.claude/skills/release/SKILL.md', 'skill-body')[0]).toMatchObject({ scope: 'on-demand', chars: 8000 });
    expect(of(c, '.claude/skills/deploy/SKILL.md', 'skill-listing')).toHaveLength(0);
    expect(c.alwaysTokens).toBe(estimateTokens(111));
  });

  it('description + when_to_use capped at 1,536 characters per entry', () => {
    const c = estimateContextCost([skill('big', x(5000), 'b', `when_to_use: ${x(100)}\n`)]);
    expect(of(c, '.claude/skills/big/SKILL.md', 'skill-listing')[0]!.chars).toBe(3 + 4 + LISTING_ENTRY_CAP);
    expect(c.listing.cappedEntries).toBe(1);
  });

  it('a listing over the 1% budget is scaled to the budget, the rest is unknown', () => {
    const files = Array.from({ length: 20 }, (_, i) => skill(`s${String(i).padStart(2, '0')}`, x(1000), 'b'));
    const c = estimateContextCost(files);
    expect(c.listing.overBudget).toBe(true);
    expect(c.listing.budgetChars).toBe(8000);
    expect(c.byGroup.skills).toBeLessThanOrEqual(estimateTokens(8000) + 20);
    expect(c.byScope.unknown).toBeGreaterThan(0);
  });

  it('AGENTS.md counts only without a CLAUDE.md; nested CLAUDE.md is conditional', () => {
    expect(estimateContextCost([{ path: 'AGENTS.md', text: x(400) }]).alwaysTokens).toBe(100);
    expect(estimateContextCost([{ path: 'AGENTS.md', text: x(400) }, { path: 'CLAUDE.md', text: x(40) }]).alwaysTokens).toBe(10);
    const c = estimateContextCost([{ path: 'packages/a/CLAUDE.md', text: x(400) }]);
    expect(c.alwaysTokens).toBe(0);
    expect(c.byScope.conditional).toBe(100);
  });

  it('Optimize and Crafthall share one always-loaded classification', () => {
    expect(isAlwaysLoadedPath('CLAUDE.md', '')).toBe(true);
    expect(isAlwaysLoadedPath('.claude/CLAUDE.md', '')).toBe(true);
    expect(isAlwaysLoadedPath('.claude/rules/a.md', 'plain')).toBe(true);
    expect(isAlwaysLoadedPath('.claude/rules/a.md', '---\npaths:\n  - src/**\n---\n')).toBe(false);
    expect(isAlwaysLoadedPath('docs/CLAUDE.md', '')).toBe(false);
  });

  it('top 5 eaters are sections with file:line', () => {
    const text = `# Intro\n${x(100)}\n## Release procedure\n${x(3000)}\n## Style\n${x(200)}\n`;
    const c = estimateContextCost([{ path: 'CLAUDE.md', text }]);
    expect(c.top[0]).toMatchObject({ path: 'CLAUDE.md', line: 3, label: 'Release procedure' });
    expect(c.top.length).toBeLessThanOrEqual(5);
  });
});

// One line per argument: the public export's e-mail scan reads a newline escape before an @import as an address.
const lines = (...l: string[]) => l.join('\n');

describe('imports', () => {
  it('parses @path outside code spans and fences, ignores e-mails and @scope packages', () => {
    const t = 'See @docs/a.md and `@docs/b.md`.\n```\n@docs/c.md\n```\nmail me@example.com, use @acme/ui, @./d.md';
    expect(importsOf(t).map((i) => i.target)).toEqual(['docs/a.md', './d.md']);
  });

  it('follows imports (relative to the importing file), counts a repeated import once, stops after four hops', () => {
    const disk: Record<string, string> = {
      'docs/a.md': lines(x(400), '@b.md', '@b.md'),
      'docs/b.md': lines(x(400), '@c.md'),
      'docs/c.md': lines(x(40), '@d.md'),
      'docs/d.md': lines(x(40), '@e.md'),
      'docs/e.md': x(4000),
    };
    const c = estimateContextCost([{ path: 'CLAUDE.md', text: lines('@docs/a.md', '@docs/a.md', '@~/private.md', '@missing.md') }], (p) => disk[p] ?? null);
    expect(of(c, 'docs/a.md')).toHaveLength(1);
    expect(of(c, 'docs/b.md')).toHaveLength(1);
    expect(of(c, 'docs/d.md')[0]!.scope).toBe('always');
    expect(of(c, 'docs/e.md')).toHaveLength(0); // fifth hop
    expect(c.imports.tooDeep).toEqual(['docs/d.md:2 → docs/e.md']);
    expect(c.imports.repeated.length).toBe(2);
    expect(c.imports.external).toEqual(['CLAUDE.md:3 → ~/private.md']);
    expect(c.imports.missing).toEqual(['CLAUDE.md:4 → missing.md']);
    expect(of(c, '~/private.md')[0]!.scope).toBe('unknown');
  });

  it('imports of a path-scoped rule are conditional', () => {
    const c = estimateContextCost([{ path: '.claude/rules/r.md', text: '---\npaths: src/**\n---\n@../../docs/x.md' }], (p) => (p === 'docs/x.md' ? x(400) : null));
    expect(of(c, 'docs/x.md')[0]!.scope).toBe('conditional');
    expect(c.alwaysTokens).toBe(0);
  });
});

describe('delta', () => {
  it('moving a long release procedure from CLAUDE.md into an on-demand skill', () => {
    const verify = '## Verification\nRun `npm test` and `npm run verify` before every commit.\n';
    const procedure = `## Release procedure\n${Array.from({ length: 60 }, (_, i) => `${i + 1}. Step ${i + 1} of the release: check the changelog, tag, build and publish the artefact.`).join('\n')}\n`;
    const before = estimateContextCost([{ path: 'CLAUDE.md', text: `# Project\n${verify}${procedure}` }, agent('dev', 'Builds features.', 'body')]);
    const after = estimateContextCost([
      { path: 'CLAUDE.md', text: `# Project\n${verify}Releases: use the release skill.\n` },
      agent('dev', 'Builds features.', 'body'),
      skill('release', 'Release procedure: changelog, tag, build, publish. Use when cutting a release.', procedure),
    ]);
    const d = contextCostDelta(before, after);
    expect(d.alwaysTokens.delta).toBeLessThan(0);
    const claude = d.changes.find((r) => r.path === 'CLAUDE.md')!;
    expect(claude.alwaysDelta).toBeLessThan(0);
    const listing = d.changes.find((r) => r.kind === 'skill-listing')!;
    expect(listing.alwaysDelta).toBeGreaterThan(0);
    const body = d.changes.find((r) => r.kind === 'skill-body')!;
    expect(body).toMatchObject({ before: null, after: { scope: 'on-demand' }, alwaysDelta: 0 });
    expect(after.contributions.find((k) => k.kind === 'skill-body')!.scope).toBe('on-demand');
    const text = formatContextDelta(d).join('\n');
    expect(text).toContain('CLAUDE.md (instructions): always');
    expect(text).toContain('shrinks');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Properties

const pathArb = fc.constantFrom('CLAUDE.md', '.claude/CLAUDE.md', '.claude/rules/a.md', '.claude/rules/b.md', 'AGENTS.md', 'pkg/CLAUDE.md', '.claude/agents/a.md', '.claude/skills/s/SKILL.md', '.claude/skills/t/SKILL.md', '.claude/commands/c.md');
const textArb = fc.string({ maxLength: 600 }).map((s) => s.replace(/@/g, ''));
const filesArb = fc.uniqueArray(fc.record({ path: pathArb, text: fc.oneof(textArb, textArb.map((t) => `---\nname: n\ndescription: ${t.replace(/\n/g, ' ')}\n---\n${t}`)) }), { selector: (f) => f.path, maxLength: 8 });

describe('properties', () => {
  it('identical snapshots → zero delta and no changes', () => {
    fc.assert(
      fc.property(filesArb, (files) => {
        const d = contextCostDelta(estimateContextCost(files), estimateContextCost(files.map((f) => ({ ...f }))));
        expect(d.alwaysTokens.delta).toBe(0);
        expect(d.changes).toEqual([]);
        for (const s of Object.values(d.byScope)) expect(s.delta).toBe(0);
      }),
    );
  });

  it('appending text to an always-loaded instructions file never lowers the estimate', () => {
    fc.assert(
      fc.property(filesArb, textArb, fc.constantFrom('CLAUDE.md', '.claude/CLAUDE.md'), (files, extra, target) => {
        const base = files.some((f) => f.path === target) ? files : [...files, { path: target, text: '' }];
        const grown = base.map((f) => (f.path === target ? { ...f, text: f.text + extra } : f));
        expect(estimateContextCost(grown).alwaysTokens).toBeGreaterThanOrEqual(estimateContextCost(base).alwaysTokens);
      }),
    );
  });

  it('a skill body is never always loaded, whatever its size', () => {
    fc.assert(
      fc.property(filesArb, fc.string({ maxLength: 5000 }), (files, body) => {
        const withSkill: ContextFile[] = [...files, skill('z', 'Does z.', body)];
        const c = estimateContextCost(withSkill);
        expect(c.contributions.filter((k) => k.kind === 'skill-body').every((k) => k.scope === 'on-demand')).toBe(true);
        // growing only the body leaves the always-loaded estimate unchanged
        const bigger = withSkill.map((f) => (f.path === '.claude/skills/z/SKILL.md' ? { ...f, text: f.text + 'more body text' } : f));
        expect(estimateContextCost(bigger).alwaysTokens).toBe(c.alwaysTokens);
      }),
    );
  });
});
