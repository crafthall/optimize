// Read helpers for a second shell (Crafthall Optimize release 2, R2-01; ADR-0002 of
// `<repo>/.crafthall/optimize/records/`, read only. Pure: the file port has no write method, so a reader cannot change
// the store. Every record goes through the same schema check, read rule (ADR-0001: own major, minor up to its own),
// claim rules and four cost labels as the CLI's `report` (formatReport, recordVerdictText, recordLabels) – Crafthall adds no
// rule and no wording of its own to a result. Never throws: an unreadable record is an entry with a state and a message.

import { capVerdictForStop, formatReport, measurementCost, modelByArmText, printedCi, printedVerdictCode, recordLabels, recordMetric, runTokens, taskValues } from './compare';
import { COST_LABEL_NAMES, costLabelText, savingMeaning, type BillingMode, type CostLabelCode, type CostLabels } from './labels';
import { parseRecord, type Arm, type ComparisonRecordV1, type Metric, type StopReason } from './records';
import { SCHEMA_VERSION } from './schema';
import { STORE_DIR, readBilling, storeLayout, type StoreFs } from './store';
import type { VerdictCode } from './stats';

/** Version of the payload `readStore` returns; a shell refuses a format it does not know. */
export const STORE_READ_FORMAT = 1;
/** At most this many records are read (newest first); the rest is counted in `truncated`. */
export const MAX_READ_RECORDS = 500;

/** The read-only part of the store port: no write, mkdir or remove. */
export type ReadStoreFs = Pick<StoreFs, 'readText' | 'list'>;

const RECORD_ID = /^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$/;
const OWN = SCHEMA_VERSION.split('.').map(Number) as [number, number, number];

/**
 * Whether this engine reads a record of `version` (ADR-0001 read rule): `ok`, `newer` (a later major, or a later minor
 * of its own major, which may carry a field this engine cannot check) or `older` (an earlier major). Anything that is not
 * `<major>.<minor>.<patch>` is `invalid`.
 */
export function schemaSupport(version: unknown): 'ok' | 'newer' | 'older' | 'invalid' {
  if (typeof version !== 'string' || !/^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(version)) return 'invalid';
  const [major, minor] = version.split('.').map(Number) as [number, number];
  if (major > OWN[0] || (major === OWN[0] && minor > OWN[1])) return 'newer';
  if (major < OWN[0]) return 'older';
  return 'ok';
}

/** The update message of a record this engine does not read (R2-01: shown instead of the record, never parsed further). */
export function updateMessage(support: 'newer' | 'older', version: string): string {
  const reads = `${OWN[0]}.0 to ${OWN[0]}.${OWN[1]}`;
  return support === 'newer'
    ? `Record made by a newer Crafthall Optimize (record schema ${version}); this reader reads ${reads}. Update to see it.`
    : `Record made by an older Crafthall Optimize (record schema ${version}); this reader reads ${reads}. Update Crafthall Optimize and run the comparison again.`;
}

/** One run of a comparison as the detail view shows it. */
export interface RunRow {
  seq: number;
  fixture: string;
  arm: Arm;
  /** Success command result: true = exit code 0, false = another code, null = not run (timeout or error). */
  passed: boolean | null;
  /** Why the run does not count, when it is excluded. */
  excluded: ComparisonRecordV1['exclusions'][number]['reason'] | null;
  /** Token use of the run as the record's metric counts it (`runTokens`). */
  tokens: number;
  costUsd: number;
  model: string;
  durationApiMs: number;
}

/** What a shell shows of one comparison record. Every text is the engine's own. */
export interface ComparisonSummary {
  id: string;
  createdAt: string;
  schemaVersion: string;
  status: ComparisonRecordV1['status'];
  stop: StopReason | null;
  metric: Metric;
  /** Repo-relative paths the change touched. */
  changedFiles: string[];
  fixtures: string[];
  /** Counted runs per arm (not excluded, positive value under the metric). */
  countedPerArm: Record<Arm, number>;
  runsTotal: number;
  /** Ratio and interval as printed (3 decimals); null when not computable. */
  ratio: number | null;
  ci95: [number, number] | null;
  /** The verdict of the printed values, capped for an interrupted record – the code behind `verdictText`. */
  verdictCode: VerdictCode;
  /** The first line of `crafthall-optimize report`, re-derived from the result (same text as the CLI). */
  verdictText: string;
  /** True when the printed interval contains 1.0 (the verdict then starts with "Not enough evidence"). */
  ciContainsOne: boolean;
  passes: ComparisonRecordV1['result']['passes'];
  labels: CostLabels;
  /** The saving's label name and the measurement cost's full label text (one of the four labels each). */
  savingLabel: { code: CostLabelCode; name: string };
  measurementLabel: { code: CostLabelCode; name: string; text: string };
  /** What a saving means for this billing mode (the report's "saving counts as" line). */
  savingMeaning: string;
  /** Total tokens and cost of every run the comparison made, excluded runs included. */
  measurement: { usd: number; tokens: number; runs: number };
  pinned: { optimize: string; claudeCode: string; model: string; effort: string | null; modelByArm: string | null };
  plan: ComparisonRecordV1['plan'];
  exclusions: ComparisonRecordV1['exclusions'];
  runs: RunRow[];
  /** The full report, line for line as `crafthall-optimize report <id>` prints it (claim rules enforced). */
  report: string[];
}

export type StoreEntry =
  | { id: string; state: 'ok'; summary: ComparisonSummary }
  | { id: string; state: 'unsupported'; schemaVersion: string; support: 'newer' | 'older'; message: string }
  | { id: string; state: 'invalid'; message: string };

export interface StoreRead {
  format: typeof STORE_READ_FORMAT;
  /** Store directory, repo-relative. */
  store: string;
  /** False when the store or its records folder does not exist (nothing was ever measured here). */
  exists: boolean;
  /** The stored billing mode (`config set billing`), or `unset`. */
  billing: BillingMode | 'unset';
  /** Newest first. */
  entries: StoreEntry[];
  /** Records not read because of MAX_READ_RECORDS. */
  truncated: number;
  /** The engine's record schema version (what this reader reads up to). */
  schemaVersion: string;
}

const counted = (record: ComparisonRecordV1): Record<Arm, number> => {
  const out = { baseline: 0, changed: 0 };
  for (const t of taskValues(record.runs, record.exclusions, recordMetric(record))) {
    out.baseline += t.baseline.length;
    out.changed += t.changed.length;
  }
  return out;
};

/**
 * The summary of a validated comparison record. `billing` is the user's stored billing mode, used only for a record
 * written before cost labels were stored (schema < 1.2.0), exactly as `report` does. Throws ClaimViolationError when
 * the report would break a claim rule (never for a record the schema allows; `readStore` turns it into an entry).
 */
export function comparisonSummary(record: ComparisonRecordV1, billing: BillingMode | 'unset' | null = null): ComparisonSummary {
  const labels = recordLabels(record, billing);
  const report = formatReport({ ...record, labels }, { billing });
  const ci = printedCi(record.result.ci95);
  const ratio = record.result.costRatio === null ? null : Number(record.result.costRatio.toFixed(3));
  const excluded = new Map(record.exclusions.map((e) => [e.seq, e.reason]));
  const metric = recordMetric(record);
  return {
    id: record.id,
    createdAt: record.createdAt,
    schemaVersion: record.schemaVersion,
    status: record.status,
    stop: record.stop ?? null,
    metric,
    changedFiles: [...record.change.changedFiles],
    fixtures: record.fixtures.map((f) => f.name),
    countedPerArm: counted(record),
    runsTotal: record.runs.length,
    ratio,
    ci95: ci,
    verdictCode: capVerdictForStop(printedVerdictCode(record.result.costRatio, record.result.ci95), record.stop ?? (record.status === 'incomplete' ? 'interrupted' : undefined)),
    verdictText: report[0]!,
    ciContainsOne: !!ci && ci[0] <= 1 && ci[1] >= 1,
    passes: record.result.passes,
    labels,
    savingLabel: { code: labels.saving, name: COST_LABEL_NAMES[labels.saving] },
    measurementLabel: { code: labels.measurementCost, name: COST_LABEL_NAMES[labels.measurementCost], text: costLabelText(labels.measurementCost) },
    savingMeaning: savingMeaning(labels),
    measurement: measurementCost(record),
    pinned: { optimize: record.versions.optimize, claudeCode: record.versions.claudeCode, model: record.versions.model, effort: record.versions.effort ?? null, modelByArm: modelByArmText(record.versions.modelByArm) },
    plan: record.plan,
    exclusions: record.exclusions,
    runs: record.runs.map((r) => ({
      seq: r.seq,
      fixture: r.fixture,
      arm: r.arm,
      passed: r.oracleExitCode === null ? null : r.oracleExitCode === 0,
      excluded: excluded.get(r.seq) ?? null,
      tokens: runTokens(r.metrics),
      costUsd: r.metrics.totalCostUsd,
      model: r.metrics.model,
      durationApiMs: r.metrics.durationApiMs,
    })),
    report,
  };
}

/** One stored record file → an entry. Never throws. */
export function readEntry(id: string, text: string, billing: BillingMode | 'unset' | null): StoreEntry {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { id, state: 'invalid', message: 'not valid JSON' };
  }
  // The major (and newer minor) check comes before anything else: a record of another major is not parsed further.
  const version = value && typeof value === 'object' ? (value as { schemaVersion?: unknown }).schemaVersion : undefined;
  const support = schemaSupport(version);
  if (support === 'newer' || support === 'older') return { id, state: 'unsupported', schemaVersion: version as string, support, message: updateMessage(support, version as string) };
  const parsed = parseRecord(text);
  if (!parsed.ok) return { id, state: 'invalid', message: `does not match record schema ${SCHEMA_VERSION}: ${parsed.errors.slice(0, 3).map((e) => `${e.path || '/'} ${e.message}`).join('; ')}` };
  if (parsed.record.kind !== 'comparison') return { id, state: 'invalid', message: 'a fixture, not a comparison record' };
  if (parsed.record.id !== id) return { id, state: 'invalid', message: 'the file name does not match the record id' };
  try {
    return { id, state: 'ok', summary: comparisonSummary(parsed.record, billing) };
  } catch (e) {
    // The CLI's `report` fails on the same record (e.g. more passes than runs, which the schema does not forbid): Crafthall says
    // so instead of drawing a partial result.
    return { id, state: 'invalid', message: `the report cannot be built for this record (${e instanceof Error ? e.message : String(e)})` };
  }
}

/**
 * Reads every comparison record of the store at `repoRoot`, newest first (record ids start with the UTC start time).
 * Only file names that are record ids are read; fixtures, the salt and other files are not touched.
 */
export function readStore(fs: ReadStoreFs, repoRoot: string): StoreRead {
  const layout = storeLayout(repoRoot);
  const ids = fs
    .list(layout.recordsDir)
    .filter((f) => f.endsWith('.json') && RECORD_ID.test(f.slice(0, -5)))
    .map((f) => f.slice(0, -5))
    .sort()
    .reverse();
  const exists = fs.list(layout.root).length > 0 || ids.length > 0;
  const billing = readBilling(fs, repoRoot) ?? 'unset';
  const entries: StoreEntry[] = [];
  for (const id of ids.slice(0, MAX_READ_RECORDS)) {
    const text = fs.readText(`${layout.recordsDir}/${id}.json`);
    entries.push(text === undefined ? { id, state: 'invalid', message: 'the file could not be read' } : readEntry(id, text, billing));
  }
  return { format: STORE_READ_FORMAT, store: STORE_DIR, exists, billing, entries, truncated: Math.max(0, ids.length - MAX_READ_RECORDS), schemaVersion: SCHEMA_VERSION };
}
