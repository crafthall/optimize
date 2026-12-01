// Estimated workspace-controlled startup context: the one offline estimator shared by Crafthall Optimize (D4
// fixed context, `isAlwaysLoaded`) and Crafthall (CLI verdict line, `--json` contextCost, Overview tile, the
// before/after delta of two saved checks). Pure: no I/O, no model call, no tokenizer – characters ÷ CHARS_PER_TOKEN,
// rounded up per contribution. Every number it returns is an ESTIMATE.
// What loads when (Claude Code docs, accessed 2026-11-29):
// - memory: "CLAUDE.md and CLAUDE.local.md files in the directory hierarchy above the working directory are loaded at
//   launch. Files in subdirectories load on demand." "Imported files can recursively import other files, with a maximum
//   depth of four hops." "Import parsing skips Markdown code spans and fenced code blocks." "Rules without paths
//   frontmatter are loaded at launch with the same priority as .claude/CLAUDE.md." AGENTS.md is read only when there is
//   no CLAUDE.md / .claude/CLAUDE.md / CLAUDE.local.md.
// - skills: "skill descriptions are loaded into context so Claude knows what's available, but full skill content only
//   loads when invoked." "the combined description and when_to_use text is truncated at 1,536 characters in the skill
//   listing". "The budget scales at 1% of the model's context window." `disable-model-invocation: true`: "Description
//   not in context, full skill loads when invoked".
// Not project-controlled, so not counted: the system prompt and built-in tools, user scope (~/.claude), auto memory
// (MEMORY.md), MCP tool definitions, plugins.

// Self-contained on purpose (no relative imports): Crafthall loads this one file through its Optimize gateway

/** Characters per token of the older tokenizer (rule of thumb; an estimate). Shared with ./model-weights. */
export const CHARS_PER_TOKEN = 4;

/** Where a contribution sits: in every session's startup context, only when a path matches, only when invoked, or unclear. */
export type ContextScope = 'always' | 'conditional' | 'on-demand' | 'unknown';

export type ContributionKind =
  | 'instructions' // CLAUDE.md, .claude/CLAUDE.md, CLAUDE.local.md, AGENTS.md (when it is the one read)
  | 'import' // a file reached through @path from an instructions file
  | 'rule' // .claude/rules/**/*.md
  | 'nested-instructions' // CLAUDE.md in a subdirectory
  | 'skill-listing' // name + description (+ when_to_use) of a skill or command in the listing
  | 'agent-listing' // name + description of a subagent
  | 'skill-body' // a SKILL.md / command body (loads when invoked)
  | 'agent-body'; // a subagent's prompt (its own context, not the main session's)

export interface ContextFile {
  /** Repo-relative POSIX path. */
  path: string;
  text: string;
}

export interface ContextContribution {
  path: string;
  /** 1-based line the contribution starts at (the description line for listings, the @-line for imports). */
  line: number;
  kind: ContributionKind;
  scope: ContextScope;
  chars: number;
  /** ESTIMATE: ceil(chars ÷ CHARS_PER_TOKEN). */
  tokens: number;
  /** For an import: the file that imports it. */
  via?: string;
  note?: string;
}

/** A section of an always-loaded file, for the "biggest eaters" list. */
export interface ContextEater {
  path: string;
  line: number;
  /** The heading text, or the kind for a listing entry. */
  label: string;
  tokens: number;
}

export interface ContextCost {
  estimate: true;
  method: string;
  charsPerToken: number;
  /** ESTIMATE: tokens of project-controlled input in every session's startup context. */
  alwaysTokens: number;
  alwaysChars: number;
  byScope: Record<ContextScope, number>;
  /** Always-loaded tokens per group (instructions incl. imports and rules, skill listing, agent listing). */
  byGroup: { instructions: number; skills: number; agents: number };
  contributions: ContextContribution[];
  /** Top 5 always-loaded sections or listing entries, with file:line. */
  top: ContextEater[];
  imports: { resolved: number; missing: string[]; external: string[]; repeated: string[]; tooDeep: string[] };
  listing: { entries: number; chars: number; budgetChars: number; overBudget: boolean; cappedEntries: number };
  assumptions: string[];
}

/** Assumed context window for the listing budget (tokens); 1% of it is the skill-listing budget. */
export const ASSUMED_CONTEXT_WINDOW = 200_000;
export const LISTING_BUDGET_FRACTION = 0.01;
/** Per-entry cap of description + when_to_use in the skill listing (docs: 1,536 characters). */
export const LISTING_ENTRY_CAP = 1536;
/** Import depth limit (docs: "a maximum depth of four hops"). */
export const MAX_IMPORT_HOPS = 4;
/**
 * Likely range of the true token count relative to the estimate (feature page "Calibration"; not measured – no offline
 * tokenizer and no recorded native observation are available). Old tokenizer: English Markdown at about 3.3–4.5
 * characters per token (ASSUMPTION) → 4 ÷ 4.5 = 0.89 to 4 ÷ 3.3 = 1.21; newer tokenizers (Opus 4.7+, Sonnet 5+, Haiku 5.5,
 * Fable / Mythos) up to 1.35x more tokens (models page, as in ./model-weights) → up to 1.21 × 1.35 = 1.64.
 */
export const ERROR_RANGE = { low: 0.89, high: 1.64 } as const;

export const estimateTokens = (chars: number): number => Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN);

const ROOT_INSTRUCTIONS = /^(?:CLAUDE\.md|CLAUDE\.local\.md|\.claude\/CLAUDE\.md)$/;
const RULE = /^\.claude\/rules\/.+\.md$/i;
const NESTED_INSTRUCTIONS = /^(?:.+\/)(?:CLAUDE\.md|CLAUDE\.local\.md)$/;
const SKILL = /^\.claude\/skills\/[^/]+\/SKILL\.md$/;
const NESTED_SKILL = /^.+\/\.claude\/skills\/[^/]+\/SKILL\.md$/;
const COMMAND = /^\.claude\/commands\/.+\.md$/;
const AGENT = /^\.claude\/agents\/(?:[^/]+\/)*[^/]+\.md$/;

/** Frontmatter fields (single-line values and indented block scalars), with 1-based lines. */
export function frontmatterFields(text: string): { fields: Map<string, { value: string; line: number }>; bodyStart: number } {
  const fields = new Map<string, { value: string; line: number }>();
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { fields, bodyStart: 0 };
  let key: string | null = null;
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (l.trim() === '---') return { fields, bodyStart: lines.slice(0, i + 1).join('\n').length + 1 };
    const m = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(l);
    if (m) {
      key = m[1]!;
      const v = m[2]!.trim();
      fields.set(key, { value: /^[>|][-+]?$/.test(v) ? '' : v.replace(/^["']|["']$/g, ''), line: i + 1 });
    } else if (key && /^\s+\S/.test(l)) {
      const f = fields.get(key)!;
      f.value = f.value ? `${f.value} ${l.trim()}` : l.trim();
    }
  }
  return { fields, bodyStart: text.length };
}

/** Rules and root instruction files Claude Code loads into every session (shared with Optimize's D4 and D5). */
export function isAlwaysLoadedPath(path: string, text: string): boolean {
  return ROOT_INSTRUCTIONS.test(path) || (RULE.test(path) && !frontmatterFields(text).fields.has('paths'));
}

/** Repo-relative POSIX normalisation of `rel` against the directory of `from`; null when it leaves the repo. */
function resolveImport(from: string, target: string): string | null {
  if (target.startsWith('~') || target.startsWith('/')) return null;
  const parts = from.split('/').slice(0, -1);
  for (const p of target.split('/')) {
    if (p === '' || p === '.') continue;
    if (p === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(p);
  }
  return parts.join('/');
}

/** `@path` imports of a Markdown text outside code spans and fenced blocks, with 1-based lines. */
export function importsOf(text: string): { target: string; line: number }[] {
  const out: { target: string; line: number }[] = [];
  let fenced = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      return;
    }
    if (fenced) return;
    const l = raw.replace(/`[^`]*`/g, '');
    for (const m of l.matchAll(/(?:^|\s)@([~./\w][^\s`'")\]]*)/g)) {
      const t = m[1]!.replace(/[.,;:]+$/, '');
      // An e-mail-like or package-like token (@scope/pkg) without a file extension is not an import.
      if (/\.[A-Za-z0-9]+$/.test(t) || t.startsWith('.') || t.startsWith('~') || t.startsWith('/')) out.push({ target: t, line: i + 1 });
    }
  });
  return out;
}

/** Markdown sections (by heading) of a text: [line, heading, chars]. */
function sections(text: string): { line: number; label: string; chars: number }[] {
  const lines = text.split(/\r?\n/);
  const out: { line: number; label: string; chars: number }[] = [];
  let cur = { line: 1, label: '(top of file)', chars: 0 };
  let fenced = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
    const h = !fenced && /^#{1,6}\s+(.+)$/.exec(l);
    if (h) {
      if (cur.chars > 0) out.push(cur);
      cur = { line: i + 1, label: h[1]!.trim(), chars: 0 };
    }
    cur.chars += l.length + 1;
  });
  if (cur.chars > 0) out.push(cur);
  return out;
}

/**
 * The estimate. `files` are the repo's setup files (instructions, rules, skills, commands, agents); `read` returns the
 * text of an imported repo-relative path, or null when it does not exist (imports outside the repo are never read).
 */
export function estimateContextCost(files: readonly ContextFile[], read: (path: string) => string | null = () => null): ContextCost {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const contributions: ContextContribution[] = [];
  const eaters: ContextEater[] = [];
  const imports = { resolved: 0, missing: [] as string[], external: [] as string[], repeated: [] as string[], tooDeep: [] as string[] };
  const add = (c: Omit<ContextContribution, 'tokens'>): void => {
    contributions.push({ ...c, tokens: estimateTokens(c.chars) });
  };
  const seenImports = new Map<string, ContextScope>();

  const walkImports = (from: ContextFile, scope: ContextScope, hop: number): void => {
    for (const imp of importsOf(from.text)) {
      const target = resolveImport(from.path, imp.target);
      if (target === null) {
        imports.external.push(`${from.path}:${imp.line} → ${imp.target}`);
        add({ path: imp.target, line: imp.line, kind: 'import', scope: 'unknown', chars: 0, via: from.path, note: 'outside the repo: loads only after approval, not counted' });
        continue;
      }
      if (hop > MAX_IMPORT_HOPS) {
        imports.tooDeep.push(`${from.path}:${imp.line} → ${target}`);
        continue;
      }
      const text = byPath.get(target)?.text ?? read(target);
      if (text === null) {
        imports.missing.push(`${from.path}:${imp.line} → ${target}`);
        continue;
      }
      const prev = seenImports.get(target);
      if (prev !== undefined || ROOT_INSTRUCTIONS.test(target)) {
        // Loaded once: a repeated import (or an import of a file that loads anyway) adds no second copy (assumption).
        imports.repeated.push(`${from.path}:${imp.line} → ${target}`);
        if (prev === 'always' || scope !== 'always' || ROOT_INSTRUCTIONS.test(target)) continue;
      }
      seenImports.set(target, scope);
      imports.resolved++;
      add({ path: target, line: 1, kind: 'import', scope, chars: text.length, via: `${from.path}:${imp.line}` });
      if (scope === 'always') for (const s of sections(text)) eaters.push({ path: target, line: s.line, label: s.label, tokens: estimateTokens(s.chars) });
      walkImports({ path: target, text }, scope, hop + 1);
    }
  };

  // 1. Instructions: root files always; AGENTS.md only without a CLAUDE.md; nested ones conditional.
  const hasClaude = files.some((f) => ROOT_INSTRUCTIONS.test(f.path));
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    let scope: ContextScope | null = null;
    let kind: ContributionKind = 'instructions';
    if (ROOT_INSTRUCTIONS.test(f.path) || (f.path === 'AGENTS.md' && !hasClaude)) scope = 'always';
    else if (RULE.test(f.path)) {
      kind = 'rule';
      scope = isAlwaysLoadedPath(f.path, f.text) ? 'always' : 'conditional';
    } else if (NESTED_INSTRUCTIONS.test(f.path) && !f.path.startsWith('.claude/')) {
      kind = 'nested-instructions';
      scope = 'conditional';
    }
    if (!scope) continue;
    add({ path: f.path, line: 1, kind, scope, chars: f.text.length });
    if (scope === 'always') for (const s of sections(f.text)) eaters.push({ path: f.path, line: s.line, label: s.label, tokens: estimateTokens(s.chars) });
    walkImports(f, scope, 1);
  }

  // 2. Listings: skills and commands (one listing, one budget), agents. Bodies load on demand.
  const listingEntries: { path: string; line: number; chars: number; kind: ContributionKind; scope: ContextScope }[] = [];
  let cappedEntries = 0;
  for (const f of files) {
    const skill = SKILL.test(f.path) || COMMAND.test(f.path);
    const nestedSkill = NESTED_SKILL.test(f.path);
    const agent = AGENT.test(f.path);
    if (!skill && !nestedSkill && !agent) continue;
    const { fields, bodyStart } = frontmatterFields(f.text);
    const name = fields.get('name')?.value || f.path.split('/').slice(-2)[/SKILL\.md$/.test(f.path) ? 0 : 1]!.replace(/\.md$/, '');
    const desc = fields.get('description');
    const when = fields.get('when_to_use');
    const hidden = /^true$/i.test(fields.get('disable-model-invocation')?.value ?? '');
    const bodyChars = f.text.length - Math.min(bodyStart, f.text.length);
    add({ path: f.path, line: 1, kind: agent ? 'agent-body' : 'skill-body', scope: 'on-demand', chars: bodyChars });
    let text = [desc?.value, when?.value].filter(Boolean).join(' ');
    if (!agent && text.length > LISTING_ENTRY_CAP) {
      text = text.slice(0, LISTING_ENTRY_CAP);
      cappedEntries++;
    }
    // "- name: description\n"
    const chars = hidden ? 0 : name.length + 4 + text.length;
    if (hidden) continue;
    const scope: ContextScope = nestedSkill ? 'conditional' : 'always';
    listingEntries.push({ path: f.path, line: desc?.line ?? 1, chars, kind: agent ? 'agent-listing' : 'skill-listing', scope });
  }
  const budgetChars = Math.round(ASSUMED_CONTEXT_WINDOW * LISTING_BUDGET_FRACTION * CHARS_PER_TOKEN);
  const skillListing = listingEntries.filter((e) => e.kind === 'skill-listing' && e.scope === 'always');
  const listingChars = skillListing.reduce((a, e) => a + e.chars, 0);
  const overBudget = listingChars > budgetChars;
  // Over budget, Claude Code drops descriptions of the least-invoked skills (unknown offline): the listing is scaled to the
  // budget and the dropped part is labelled unknown.
  const scale = overBudget ? budgetChars / listingChars : 1;
  for (const e of listingEntries) {
    if (e.kind === 'skill-listing' && e.scope === 'always' && overBudget) {
      const kept = Math.round(e.chars * scale);
      add({ ...e, chars: kept, note: 'scaled to the listing budget' });
      add({ ...e, chars: e.chars - kept, scope: 'unknown', note: 'over the listing budget: dropped for the least-invoked skills' });
    } else add(e);
    if (e.scope === 'always') eaters.push({ path: e.path, line: e.line, label: e.kind === 'agent-listing' ? 'agent description' : 'skill description', tokens: estimateTokens(e.kind === 'skill-listing' ? Math.round(e.chars * scale) : e.chars) });
  }

  const always = contributions.filter((c) => c.scope === 'always');
  const sum = (xs: ContextContribution[]): number => xs.reduce((a, c) => a + c.tokens, 0);
  const byScope = { always: 0, conditional: 0, 'on-demand': 0, unknown: 0 } as Record<ContextScope, number>;
  for (const c of contributions) byScope[c.scope] += c.tokens;
  contributions.sort((a, b) => b.tokens - a.tokens || a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
  eaters.sort((a, b) => b.tokens - a.tokens || a.path.localeCompare(b.path) || a.line - b.line);
  return {
    estimate: true,
    method: `characters ÷ ${CHARS_PER_TOKEN}, rounded up per contribution; offline, no tokenizer, no model call`,
    charsPerToken: CHARS_PER_TOKEN,
    alwaysTokens: sum(always),
    alwaysChars: always.reduce((a, c) => a + c.chars, 0),
    byScope,
    byGroup: {
      instructions: sum(always.filter((c) => c.kind === 'instructions' || c.kind === 'import' || c.kind === 'rule')),
      skills: sum(always.filter((c) => c.kind === 'skill-listing')),
      agents: sum(always.filter((c) => c.kind === 'agent-listing')),
    },
    contributions,
    top: eaters.slice(0, 5),
    imports,
    listing: { entries: skillListing.length, chars: listingChars, budgetChars, overBudget, cappedEntries },
    assumptions: [
      `chars ÷ ${CHARS_PER_TOKEN} per token; the true count is likely ${ERROR_RANGE.low}–${ERROR_RANGE.high}x the estimate (newer tokenizers produce up to ~1.35x more tokens)`,
      `skill listing budget 1% of an assumed ${ASSUMED_CONTEXT_WINDOW.toLocaleString('en-US')}-token context window (${budgetChars.toLocaleString('en-US')} characters); description + when_to_use capped at ${LISTING_ENTRY_CAP} characters`,
      'each imported file counted once, however often it is imported; imports outside the repo are not counted',
      'not counted: system prompt, built-in tools, MCP tools, plugins, user-scope files (~/.claude) and auto memory',
    ],
  };
}

export interface ContextDeltaRow {
  path: string;
  kind: ContributionKind;
  before: { scope: ContextScope; tokens: number } | null;
  after: { scope: ContextScope; tokens: number } | null;
  /** Change of always-loaded tokens from this source (ESTIMATE). */
  alwaysDelta: number;
}

export interface ContextDelta {
  estimate: true;
  alwaysTokens: { before: number; after: number; delta: number };
  byScope: Record<ContextScope, { before: number; after: number; delta: number }>;
  /** Sources whose scope or size changed, biggest always-loaded change first. */
  changes: ContextDeltaRow[];
}

/** Before/after delta of two estimates; identical inputs give a zero delta and no changes. */
export function contextCostDelta(before: ContextCost, after: ContextCost): ContextDelta {
  const key = (c: ContextContribution): string => `${c.kind}\u0000${c.path}`;
  const group = (cost: ContextCost): Map<string, { path: string; kind: ContributionKind; scope: ContextScope; tokens: number; always: number }> => {
    const m = new Map<string, { path: string; kind: ContributionKind; scope: ContextScope; tokens: number; always: number }>();
    for (const c of cost.contributions) {
      const prev = m.get(key(c));
      if (prev) {
        prev.tokens += c.tokens;
        prev.always += c.scope === 'always' ? c.tokens : 0;
        if (c.scope === 'always') prev.scope = 'always';
      } else m.set(key(c), { path: c.path, kind: c.kind, scope: c.scope, tokens: c.tokens, always: c.scope === 'always' ? c.tokens : 0 });
    }
    return m;
  };
  const a = group(before);
  const b = group(after);
  const changes: ContextDeltaRow[] = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k);
    const y = b.get(k);
    if (x && y && x.scope === y.scope && x.tokens === y.tokens) continue;
    const any = (y ?? x)!;
    changes.push({ path: any.path, kind: any.kind, before: x ? { scope: x.scope, tokens: x.tokens } : null, after: y ? { scope: y.scope, tokens: y.tokens } : null, alwaysDelta: (y?.always ?? 0) - (x?.always ?? 0) });
  }
  changes.sort((p, q) => Math.abs(q.alwaysDelta) - Math.abs(p.alwaysDelta) || p.path.localeCompare(q.path) || p.kind.localeCompare(q.kind));
  const scopes: ContextScope[] = ['always', 'conditional', 'on-demand', 'unknown'];
  const byScope = Object.fromEntries(scopes.map((s) => [s, { before: before.byScope[s], after: after.byScope[s], delta: after.byScope[s] - before.byScope[s] }])) as ContextDelta['byScope'];
  return { estimate: true, alwaysTokens: { before: before.alwaysTokens, after: after.alwaysTokens, delta: after.alwaysTokens - before.alwaysTokens }, byScope, changes };
}

const group3 = (n: number): string => n.toLocaleString('en-US');
const signed = (n: number): string => (n > 0 ? `+${group3(n)}` : n < 0 ? `−${group3(-n)}` : '±0');

/** One line for the CLI verdict block. */
export function contextCostLine(c: ContextCost): string {
  const top = c.top[0];
  return `Estimated workspace-controlled startup context: ~${group3(c.alwaysTokens)} tokens (estimate, chars ÷ ${c.charsPerToken}, true count likely ${ERROR_RANGE.low}–${ERROR_RANGE.high}x; not in the score)${top ? ` · largest: ${top.path}:${top.line} ~${group3(top.tokens)}` : ''}`;
}

/** Text lines of a delta, for `compare`. */
export function formatContextDelta(d: ContextDelta): string[] {
  const out = [`Estimated startup context (estimate, not observed usage or billed cost): ~${group3(d.alwaysTokens.before)} → ~${group3(d.alwaysTokens.after)} tokens always loaded (${signed(d.alwaysTokens.delta)})`];
  out.push(`  on demand: ~${group3(d.byScope['on-demand'].before)} → ~${group3(d.byScope['on-demand'].after)} · conditional: ~${group3(d.byScope.conditional.before)} → ~${group3(d.byScope.conditional.after)} · unknown: ~${group3(d.byScope.unknown.before)} → ~${group3(d.byScope.unknown.after)}`);
  if (!d.changes.length) out.push('  no change in startup inputs');
  for (const r of d.changes.slice(0, 10)) {
    const side = (s: ContextDeltaRow['before']): string => (s ? `${s.scope} ~${group3(s.tokens)}` : 'absent');
    const verb = r.alwaysDelta < 0 ? 'shrinks' : r.alwaysDelta > 0 ? 'grows' : 'not always loaded';
    out.push(`  ${signed(r.alwaysDelta).padStart(7)}  ${r.path} (${r.kind}): ${side(r.before)} → ${side(r.after)} – ${verb}`);
  }
  if (d.changes.length > 10) out.push(`  … and ${d.changes.length - 10} more`);
  return out;
}
