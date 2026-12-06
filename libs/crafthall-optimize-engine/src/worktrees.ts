// Usage across explicitly selected Git worktrees. One repository checked out in several worktrees has one Claude
// Code project folder per worktree (~/.claude/projects/<path with every non-alphanumeric character as ->). The user
// chooses to include the repository's registered worktrees (`git worktree list`); only those exact folders are read –
// never a folder found by a prefix, so another repository whose path starts the same is never opened. The same request
// read from two folders (a session resumed in another worktree) counts once, by its `requestId`; requests without one
// cannot be matched and are counted and named. The result says which sources were read and which were missing.
// Pure: the folder reads go through UsageSourceFs; the worktree list comes in as text.

import { claudeProjectFolder, readUsageFolder, type UsageSourceFs } from './usage-source';
import type { UsageSession } from './token-usage';
import { emptyTranscriptStats, type TranscriptStats } from './transcripts';

export type UsageScope = 'repository' | 'worktrees' | 'read-transcripts';

/** Which session folders a usage report covers; counts only (no path, no branch). */
export interface UsageSources {
  scope: UsageScope;
  /** Folders selected: 1 for the current repository folder, every registered worktree with `worktrees`. */
  selected: number;
  /** Folders that held session records. */
  read: number;
  /** Folders with no session record (never used with Claude Code, or the records were deleted). */
  missing: number;
  /** Requests found in more than one folder and counted once. */
  duplicateRequests: number;
  /** Requests without a request id: they cannot be matched across folders, so a copy would count twice. */
  unkeyedRequests: number;
  /** `partial` when a selected folder held no records. */
  coverage: 'full' | 'partial';
}

/** The worktree paths of `git worktree list --porcelain` (the main working tree first, as git lists it). */
export function parseWorktreeList(porcelain: string): string[] {
  const out: string[] = [];
  for (const line of porcelain.split(/\r?\n/)) if (line.startsWith('worktree ')) out.push(line.slice('worktree '.length));
  return [...new Set(out)];
}

/** Branch names of `git worktree list --porcelain` (`branch refs/heads/<name>`), for the privacy guard. */
export function parseWorktreeBranches(porcelain: string): string[] {
  const out: string[] = [];
  for (const line of porcelain.split(/\r?\n/)) if (line.startsWith('branch refs/heads/')) out.push(line.slice('branch refs/heads/'.length));
  return [...new Set(out)];
}

/** The Claude Code project folders of the given working trees, in the same order, without repeats. */
export const projectFolders = (home: string, roots: readonly string[]): string[] => [...new Set(roots.map((r) => claudeProjectFolder(home, r)))];

/**
 * Reads each folder and merges them: session ids stay as read (UUIDs) or get the folder's number (`w2-session-1`), and
 * a request whose id was already read from an earlier folder is dropped. Folders are read one at a time.
 */
export function readUsageFolders(fs: UsageSourceFs, dirs: readonly string[], scope: UsageScope): { sessions: UsageSession[]; stats: TranscriptStats; sources: UsageSources } {
  const stats = emptyTranscriptStats();
  const sessions: UsageSession[] = [];
  const seen = new Set<string>();
  let read = 0;
  let duplicateRequests = 0;
  let unkeyedRequests = 0;
  dirs.forEach((dir, k) => {
    const one = readUsageFolder(fs, dir);
    if (!one.sessions.length) return;
    read++;
    for (const key of Object.keys(stats) as (keyof TranscriptStats)[]) stats[key] += one.stats[key];
    for (const s of one.sessions) {
      const requests = s.fields.requests.filter((r) => {
        if (!r.key) {
          unkeyedRequests++;
          return true;
        }
        if (seen.has(r.key)) {
          duplicateRequests++;
          return false;
        }
        return true;
      });
      // Keys are added after the whole file: a request repeated inside one file was already counted once by the reader.
      for (const r of requests) if (r.key) seen.add(r.key);
      sessions.push({ ...s, id: k > 0 && s.id.startsWith('session-') ? `w${k + 1}-${s.id}` : s.id, fields: { ...s.fields, requests } });
    }
  });
  const missing = dirs.length - read;
  return { sessions, stats, sources: { scope, selected: dirs.length, read, missing, duplicateRequests, unkeyedRequests, coverage: missing ? 'partial' : 'full' } };
}

/** The text line of the sources (empty for one repository folder read in full with no duplicate: the report as before). */
export function formatSources(s: UsageSources | undefined): string[] {
  if (!s || (s.scope !== 'worktrees' && s.coverage === 'full' && !s.duplicateRequests)) return [];
  const what = s.scope === 'worktrees' ? `${s.read} of ${s.selected} worktree${s.selected === 1 ? '' : 's'} of this repository had session records` : `${s.read} of ${s.selected} session folder${s.selected === 1 ? '' : 's'} read`;
  const parts = [what];
  if (s.missing) parts.push(`${s.missing} without records, so the totals may be partial`);
  if (s.duplicateRequests) parts.push(`${s.duplicateRequests} request${s.duplicateRequests === 1 ? '' : 's'} found in two folders counted once`);
  if (s.unkeyedRequests && s.scope === 'worktrees') parts.push(`${s.unkeyedRequests} request${s.unkeyedRequests === 1 ? '' : 's'} without a request id could not be matched across folders`);
  return [`Sources: ${parts.join('; ')}.`];
}

// JSON schema part (validate.ts subset).
export const sourcesSchema = {
  type: 'object',
  required: ['scope', 'selected', 'read', 'missing', 'duplicateRequests', 'unkeyedRequests', 'coverage'],
  additionalProperties: false,
  properties: {
    scope: { enum: ['repository', 'worktrees', 'read-transcripts'] },
    selected: { type: 'integer', minimum: 0 },
    read: { type: 'integer', minimum: 0 },
    missing: { type: 'integer', minimum: 0 },
    duplicateRequests: { type: 'integer', minimum: 0 },
    unkeyedRequests: { type: 'integer', minimum: 0 },
    coverage: { enum: ['full', 'partial'] },
  },
} as const;
