// The inputs of `usage` and `import-usage`, read through a file port, and the whole `usage` analysis in one call, so
// every shell (the CLI, a local dashboard) reads the same files and gives the same answer. Reads only: the session
// records of one Claude Code project folder (usage fields only, one file at a time) and the repository's Claude Code
// config files. Nothing is written, nothing is sent, no model is called.

import { costLabels, enforceClaims } from './labels';
import { outputLeaks, type ConfigFile } from './hypotheses';
import { readBilling } from './store';
import { parseRateLimits } from './provenance';
import { readUsageFolders } from './worktrees';
import { buildTokenUsage, formatTokenUsage, printableSessionId, type TokenUsageReport, type UsageSession } from './token-usage';
import { ATTRIBUTION_ID, emptyTranscriptStats, readSessionFields, type TranscriptStats } from './transcripts';
import { parseUsageText, type ParsedUsage } from './usage-rows';

/** The reads the usage inputs need: a file's text (undefined when it is not a readable file) and a folder's names. */
export interface UsageSourceFs {
  readText(path: string): string | undefined;
  /** File names (not paths) in a folder; [] when it does not exist. */
  list(path: string): string[];
}

/** Name of a repository's folder under ~/.claude/projects/: every character that is not a letter or digit becomes `-`. */
export const projectFolderName = (repoRoot: string): string => repoRoot.replace(/[^A-Za-z0-9]/g, '-');

/** The Claude Code project folder of a repository in a home folder. */
export const claudeProjectFolder = (home: string, repoRoot: string): string => `${home.replace(/[\\/]+$/, '')}/.claude/projects/${projectFolderName(repoRoot)}`;

/**
 * Usage fields of the session files (`*.jsonl`) in `dir` and of their `<session>/subagents/*.jsonl` files, one file at
 * a time (its text is dropped before the next is read). A file is named by its session id when that is a UUID, else
 * `session-N` (a file name is never printed as it is).
 */
export function readUsageFolder(fs: UsageSourceFs, dir: string): { sessions: UsageSession[]; stats: TranscriptStats } {
  const stats = emptyTranscriptStats();
  const sessions: UsageSession[] = [];
  const names = new Map<string, string>();
  let unnamed = 0;
  const idOf = (name: string): string => {
    let id = names.get(name);
    if (!id) names.set(name, (id = printableSessionId(name) ?? `session-${++unnamed}`));
    return id;
  };
  const read = (path: string, id: string, subagent: boolean): void => {
    const text = fs.readText(path);
    if (text === undefined) return;
    //: a subagent file's `<file>.meta.json` names its agent type; only that field is kept.
    const agentType = subagent ? metaAgentType(fs.readText(`${path.slice(0, -'.jsonl'.length)}.meta.json`)) : null;
    sessions.push({ id, subagent, fields: readSessionFields(text, stats), ...(agentType ? { agentType } : {}) });
  };
  for (const name of fs.list(dir).sort()) {
    if (name.endsWith('.jsonl')) read(`${dir}/${name}`, idOf(name.slice(0, -'.jsonl'.length)), false);
    else for (const sub of fs.list(`${dir}/${name}/subagents`).sort()) if (sub.endsWith('.jsonl')) read(`${dir}/${name}/subagents/${sub}`, idOf(name), true);
  }
  stats.sessions = sessions.length;
  return { sessions, stats };
}

/** The `agentType` of a subagent's meta file, when it is a name; nothing else of the file is kept. */
export function metaAgentType(text: string | undefined): string | null {
  if (text === undefined) return null;
  try {
    const v = (JSON.parse(text) as { agentType?: unknown } | null)?.agentType;
    return typeof v === 'string' && ATTRIBUTION_ID.test(v) ? v : null;
  } catch {
    return null;
  }
}

/** Config files read from the repository root (repo-relative). */
const ROOT_FILES = ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', '.claude/settings.json', '.claude/settings.local.json', '.mcp.json', 'package.json', 'pytest.ini', 'pyproject.toml', 'go.mod', 'Cargo.toml'];
/** Larger config files are skipped (a setup file this size is an outlier). */
const MAX_CONFIG_BYTES = 1024 * 1024;

/** The Claude Code config of a repository: root files, rules, agents, commands and skills. */
export function collectConfig(fs: UsageSourceFs, repoRoot: string): ConfigFile[] {
  const out: ConfigFile[] = [];
  const add = (rel: string): void => {
    const text = fs.readText(`${repoRoot}/${rel}`);
    if (text !== undefined && text.length <= MAX_CONFIG_BYTES) out.push({ path: rel, text });
  };
  ROOT_FILES.forEach(add);
  const mdIn = (dir: string, depth: number): void => {
    for (const name of fs.list(`${repoRoot}/${dir}`).sort()) {
      if (name.endsWith('.md')) add(`${dir}/${name}`);
      else if (depth > 0 && !name.startsWith('.')) mdIn(`${dir}/${name}`, depth - 1);
    }
  };
  mdIn('.claude/rules', 1);
  mdIn('.claude/agents', 0);
  mdIn('.claude/commands', 1);
  for (const name of fs.list(`${repoRoot}/.claude/skills`).sort()) if (!name.startsWith('.')) add(`.claude/skills/${name}/SKILL.md`);
  return out;
}

/** Trunk branch names that identify nobody. */
const COMMON_BRANCHES = new Set(['main', 'master', 'develop', 'dev', 'trunk', 'HEAD']);
/** Branch-type prefixes that name no person, ticket or customer. */
const BRANCH_PREFIXES = new Set(['feature', 'feat', 'fix', 'bugfix', 'hotfix', 'release', 'chore', 'docs', 'refactor', 'test', 'tests', 'users', 'user']);

/**
 * Identity strings of a branch name: the whole name and each `/`-segment that is not a branch-type prefix, so
 * `feature/acme-ticket-42` blocks both the full name and `acme-ticket-42`. Common trunk names block nothing.
 */
export function branchIdentities(branch: string): string[] {
  if (!branch || COMMON_BRANCHES.has(branch)) return [];
  const segments = branch.split('/').filter((s) => s && !BRANCH_PREFIXES.has(s.toLowerCase()) && !COMMON_BRANCHES.has(s));
  return [...new Set([branch, ...segments])];
}

/** Why the analysis has nothing to show; the shell words it for its own users. */
export type UsageSourceProblem = 'no-sessions';

/** The analysis found no session record to count (not a bug: Claude Code has not run in the repository yet). */
export class UsageSourceError extends Error {
  constructor(readonly problem: UsageSourceProblem) {
    super('no session records (*.jsonl) in the session folder');
    this.name = 'UsageSourceError';
  }
}

export interface UsageAnalysisInput {
  fs: UsageSourceFs;
  repoRoot: string;
  /** The folder of session records to read (usually claudeProjectFolder(home, repoRoot)). */
  sessionsDir: string;
  source: 'project-folder' | 'read-transcripts';
  days: number;
  now: Date;
  /** Pasted `/usage` rows, or null. A text that is not `/usage` output is ignored; a malformed one throws UsageParseError. */
  usageText: string | null;
  /** Names, e-mails, host and branch names that must never appear in the result (privacy guard). */
  identities: readonly string[];
  home?: string;
  /** Binary name used in the suggested `compare` commands. */
  bin: string;
  /**: a recorded rate_limits sample (the text of the file), or none. A bad sample throws RateLimitsError. */
  rateLimitsText?: string | null;
  /**: several session folders (the selected worktrees' project folders) instead of `sessionsDir`. */
  sessionsDirs?: readonly string[];
}

/**
 * The `usage` report of a repository: reads the session folder and the config, builds the report, then runs the
 * privacy guard and the claim rules on it. Throws UsageSourceError when there is no session record, UsageParseError for
 * malformed `/usage` rows and a plain Error when the privacy guard stops the output.
 */
export function analyzeUsage(input: UsageAnalysisInput): TokenUsageReport {
  let usage: ParsedUsage | null = null;
  if (input.usageText !== null) {
    const parsed = parseUsageText(input.usageText);
    usage = parsed.recognized ? parsed : null;
  }
  const rateLimits = input.rateLimitsText != null ? parseRateLimits(input.rateLimitsText) : null;
  //: one folder or the selected worktrees' folders, merged with requests read twice counted once.
  const dirs = input.sessionsDirs?.length ? input.sessionsDirs : [input.sessionsDir];
  const scope = input.sessionsDirs?.length ? 'worktrees' : input.source === 'read-transcripts' ? 'read-transcripts' : 'repository';
  const { sessions, stats, sources } = readUsageFolders(input.fs, dirs, scope);
  if (!sessions.length) throw new UsageSourceError('no-sessions');
  const report = buildTokenUsage({
    sessions,
    stats,
    now: input.now,
    days: input.days,
    source: input.source,
    usage,
    config: collectConfig(input.fs, input.repoRoot),
    identities: input.identities,
    repoRoot: input.repoRoot,
    home: input.home,
    bin: input.bin,
    rateLimits,
  });
  report.sources = sources;
  const leaks = outputLeaks(report, input.identities);
  if (leaks.length) throw new Error(`privacy guard stopped the output (${leaks.map((l) => `${l.kind} at ${l.path}`).join(', ')})`);
  // Claim rules: every line written by Optimize itself passes; pasted /usage wording is the user's and is left out.
  const own: TokenUsageReport = {
    ...report,
    improvements: report.improvements.map((h) => (h.nativeRow ? { ...h, change: 'native /usage row', patch: 'the change the row describes' } : h)),
  };
  enforceClaims(formatTokenUsage(own), { labels: costLabels(undefined, readBilling(input.fs, input.repoRoot)), report: false });
  return report;
}
