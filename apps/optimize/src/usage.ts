// `usage` (R1-20): token usage of this repository's Claude Code sessions – totals by component, model, day,
// main conversation vs subagents, top sessions – the share behind each non-native check D1–D6, and the ranked fixes
// of import-usage. Default source: this repository's project folder under ~/.claude/projects/ (the repo path with every
// character that is not a letter or digit replaced by `-`, the way Claude Code names it); `--read-transcripts <dir>`
// reads another folder; `--worktrees` reads the project folder of every registered worktree of this repository
// and counts a request found in two of them once. Reads usage fields only (transcripts.ts), stores nothing, makes no network call.
import { isAbsolute, resolve } from 'node:path';
import {
  analyzeUsage,
  branchIdentities,
  claudeProjectFolder,
  DEFAULT_USAGE_DAYS,
  formatTokenUsage,
  MAX_USAGE_DAYS,
  parseWorktreeBranches,
  parseWorktreeList,
  projectFolderName,
  projectFolders,
  RateLimitsError,
  readUsageFolder as readUsageFolderFrom,
  UsageParseError,
  UsageSourceError,
  type TokenUsageReport,
  type TranscriptStats,
  type UsageSession,
} from '@crafthall/optimize-engine';
import { BIN_NAME } from './brand';
import type { CliDeps } from './deps';
import { EXIT } from './exit';
import { guarded, parse, repoRootOf, UsageError, type Handler } from './fixture';

/** Name of a repository's folder under ~/.claude/projects/ (the engine's rule, re-exported for the tests). */
export { projectFolderName };

/** The CLI ports as the engine's read-only file port. */
const usageFs = (deps: CliDeps) => ({ readText: (p: string) => deps.readFile(p), list: (p: string) => deps.fs.list(p) });

/** Usage fields of the session files in `dir` (the engine's reader over the CLI ports). */
export function readUsageFolder(deps: CliDeps, dir: string): { sessions: UsageSession[]; stats: TranscriptStats } {
  return readUsageFolderFrom(usageFs(deps), dir);
}

function parseDays(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_USAGE_DAYS;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > MAX_USAGE_DAYS) throw new UsageError(`--days must be a whole number from 1 to ${MAX_USAGE_DAYS}, got "${raw}"`);
  return Number(raw);
}

/** The report for the given argv; exported for the unit tests (no output). */
export function usageReport(args: readonly string[], deps: CliDeps): { report: TokenUsageReport; json: boolean } {
  const { values, positionals } = parse(args, {
    'read-transcripts': { type: 'string' },
    days: { type: 'string' },
    'usage-file': { type: 'string' },
    'rate-limits': { type: 'string' },
    worktrees: { type: 'boolean' },
    json: { type: 'boolean' },
  });
  if (positionals.length) throw new UsageError(`unexpected argument "${positionals[0]}"`);
  const days = parseDays(values.days);
  const repoRoot = repoRootOf(deps);
  const abs = (p: string): string => (isAbsolute(p) ? p : resolve(deps.cwd, p));

  let usageText: string | null = null;
  const usageFile = values['usage-file'];
  if (usageFile !== undefined) {
    const text = usageFile === '-' ? (deps.readStdin?.() ?? '') : deps.readFile(abs(usageFile));
    if (text === undefined) throw new UsageError('the --usage-file was not found or is not a file');
    usageText = text;
  }

  //: a recorded rate_limits sample (the JSON Claude Code passes to a status-line command), shown beside the totals.
  let rateLimitsText: string | null = null;
  const rateFile = values['rate-limits'];
  if (rateFile !== undefined) {
    const text = rateFile === '-' ? (deps.readStdin?.() ?? '') : deps.readFile(abs(rateFile));
    if (text === undefined) throw new UsageError('the --rate-limits file was not found or is not a file');
    rateLimitsText = text;
  }

  const given = values['read-transcripts'];
  //: --worktrees reads the project folder of every registered worktree of this repository (git worktree list).
  const withWorktrees = values.worktrees === true;
  if (withWorktrees && given !== undefined) throw new UsageError('--worktrees and --read-transcripts cannot be used together');
  let dirs: string[] | undefined;
  let worktreeBranches: string[] = [];
  if (withWorktrees) {
    const home = deps.homeDir?.() ?? null;
    if (!home) throw new UsageError('cannot find your home directory, so the worktrees\' session folders cannot be found');
    const list = deps.git.worktreeList?.(repoRoot) ?? '';
    const roots = parseWorktreeList(list);
    if (!roots.length) throw new UsageError('git could not list the worktrees of this repository');
    dirs = projectFolders(home, roots);
    worktreeBranches = parseWorktreeBranches(list).flatMap(branchIdentities);
  }
  let dir: string;
  if (given !== undefined) dir = abs(given);
  else {
    const home = deps.homeDir?.() ?? null;
    if (!home) throw new UsageError('cannot find your home directory; pass --read-transcripts <dir> (a folder under ~/.claude/projects/)');
    dir = claudeProjectFolder(home, repoRoot);
  }

  try {
    const report = analyzeUsage({
      fs: usageFs(deps),
      repoRoot,
      sessionsDir: dir,
      source: given !== undefined ? 'read-transcripts' : 'project-folder',
      days,
      now: deps.now(),
      usageText,
      identities: [...deps.git.identities(repoRoot), ...worktreeBranches, ...deps.machineIdentities()],
      home: deps.homeDir?.() ?? undefined,
      bin: BIN_NAME,
      rateLimitsText,
      ...(dirs ? { sessionsDirs: dirs } : {}),
    });
    return { report, json: values.json === true };
  } catch (e) {
    if (e instanceof UsageParseError || e instanceof RateLimitsError) throw new UsageError(e.message);
    if (e instanceof UsageSourceError)
      throw new UsageError(
        given !== undefined
          ? 'no session records (*.jsonl) in the folder given to --read-transcripts; pass a folder under ~/.claude/projects/'
          : "no session records for this repository in Claude Code's project folder (~/.claude/projects/); run Claude Code here first or pass --read-transcripts <dir>",
      );
    throw e;
  }
}

export const usage: Handler = (args, io, deps) =>
  guarded(io, () => {
    const { report, json } = usageReport(args, deps);
    if (json) io.out(JSON.stringify(report, null, 2));
    else formatTokenUsage(report).forEach((l) => io.out(l));
    return EXIT.ok;
  });
