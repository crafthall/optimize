/**
 * Usage across selected Git worktrees, on tests/fixtures/worktrees (README there): worktree A holds 100 tokens,
 * worktree B 60 with one 20-token request also in A, and an unrelated repository whose path starts the same holds 999.
 * Both worktrees selected give 140 from A or from B; each checkout alone keeps its own total; the unrelated folder is
 * never opened; the output carries no prompt, absolute path or branch name; sources and coverage are reported.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeUsage, type UsageSourceFs } from '../src/usage-source';
import { formatTokenUsage, tokenUsageSchemaV1 } from '../src/token-usage';
import { formatSources, parseWorktreeBranches, parseWorktreeList, projectFolders, readUsageFolders } from '../src/worktrees';
import { validateAgainst as validate } from '../src/validate';

const FIX = join(import.meta.dirname, 'fixtures', 'worktrees', 'projects');
const HOME = '/home/zelda';
const A = '/work/shop';
const B = '/work/shop-wt-b';
const PORCELAIN = `worktree ${A}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/main\n\nworktree ${B}\nHEAD ${'b'.repeat(40)}\nbranch refs/heads/feature/acme-checkout\n\n`;

/** The fixture as the home folder's ~/.claude/projects, recording every path opened or listed. */
function fixtureFs(): UsageSourceFs & { touched: string[] } {
  const touched: string[] = [];
  const real = (p: string): string | null => (p.startsWith(`${HOME}/.claude/projects/`) ? join(FIX, p.slice(`${HOME}/.claude/projects/`.length)) : null);
  return {
    touched,
    readText(p) {
      touched.push(p);
      const r = real(p);
      try {
        return r && statSync(r).isFile() ? readFileSync(r, 'utf8') : undefined;
      } catch {
        return undefined;
      }
    },
    list(p) {
      touched.push(p);
      const r = real(p);
      try {
        return r ? readdirSync(r) : [];
      } catch {
        return [];
      }
    },
  };
}

const run = (start: string, worktrees: boolean, fs = fixtureFs()) => ({
  fs,
  report: analyzeUsage({
    fs,
    repoRoot: start,
    sessionsDir: projectFolders(HOME, [start])[0],
    ...(worktrees ? { sessionsDirs: projectFolders(HOME, parseWorktreeList(PORCELAIN)) } : {}),
    source: 'project-folder',
    days: 7,
    now: new Date('2026-12-05T12:00:00Z'),
    usageText: null,
    identities: ['main', ...parseWorktreeBranches(PORCELAIN)],
    home: HOME,
    bin: 'crafthall-optimize',
  }),
});

describe('usage across worktrees', () => {
  it('parses git worktree list: paths and branch names', () => {
    expect(parseWorktreeList(PORCELAIN)).toEqual([A, B]);
    expect(parseWorktreeBranches(PORCELAIN)).toEqual(['main', 'feature/acme-checkout']);
    expect(projectFolders(HOME, [A, B, A])).toEqual([`${HOME}/.claude/projects/-work-shop`, `${HOME}/.claude/projects/-work-shop-wt-b`]);
  });

  it('A and B selected: 140 from either side; the shared request counts once', () => {
    for (const start of [A, B]) {
      const { report } = run(start, true);
      expect(report.totals.total, start).toBe(140);
      expect(report.sources).toEqual({ scope: 'worktrees', selected: 2, read: 2, missing: 0, duplicateRequests: 1, unkeyedRequests: 0, coverage: 'full' });
    }
  });

  it('one checkout alone keeps its own total (100 for A, 60 for B), as before', () => {
    expect(run(A, false).report.totals.total).toBe(100);
    expect(run(B, false).report.totals.total).toBe(60);
    expect(run(A, false).report.sources).toEqual({ scope: 'repository', selected: 1, read: 1, missing: 0, duplicateRequests: 0, unkeyedRequests: 0, coverage: 'full' });
    expect(formatSources(run(A, false).report.sources)).toEqual([]);
  });

  it('the unrelated repository with the same path prefix is never opened and adds nothing', () => {
    const { fs, report } = run(A, true);
    expect(fs.touched.some((p) => p.includes('-work-shop-tools'))).toBe(false);
    expect(report.totals.total).toBe(140);
  });

  it('a selected worktree without records makes coverage partial and says so', () => {
    const fs = fixtureFs();
    const r = readUsageFolders(fs, projectFolders(HOME, [A, '/work/shop-gone']), 'worktrees');
    expect(r.sources).toMatchObject({ selected: 2, read: 1, missing: 1, coverage: 'partial' });
    expect(formatSources(r.sources)).toEqual(['Sources: 1 of 2 worktrees of this repository had session records; 1 without records, so the totals may be partial.']);
  });

  it('the output has no prompt, absolute path or branch name; the JSON matches the schema', () => {
    const { report } = run(A, true);
    const json = JSON.stringify(report);
    const text = formatTokenUsage(report).join('\n');
    for (const out of [json, text]) {
      expect(out).not.toContain('(fixture)');
      expect(out).not.toContain('/work/');
      expect(out).not.toContain(HOME);
      expect(out).not.toContain('acme-checkout');
      expect(out).not.toContain('req_');
    }
    expect(text).toContain('Sources: 2 of 2 worktrees of this repository had session records; 1 request found in two folders counted once.');
    expect(validate(tokenUsageSchemaV1 as never, JSON.parse(json))).toEqual([]);
  });
});
