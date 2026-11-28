// Read helpers of a second shell (r2 R2-01, R2-02; ADR-0002): major-version rule, store listing, never throws, and the
// summary equals the CLI's report for every record the schema allows (property, generated from the JSON Schema).
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  COST_LABEL_NAMES,
  FORBIDDEN_CLAIMS,
  MAX_READ_RECORDS,
  SCHEMA_VERSION,
  comparisonSummary,
  formatReport,
  readEntry,
  readStore,
  recordLabels,
  recordVerdictText,
  schemaSupport,
  serializeRecord,
  storeLayout,
  validateRecord,
  writeBilling,
  type ComparisonRecordV1,
} from '../src/index';
import { comparisonArb, seededRecords, T1_RECORD } from '../test-kit/record-arb';
import { memoryFs, validComparison, validFixture } from './samples';

const ROOT = '/repo';
const put = (fs: ReturnType<typeof memoryFs>, r: { id?: string } & object, name = `${(r as { id: string }).id}.json`) => fs.files.set(`${storeLayout(ROOT).recordsDir}/${name}`, typeof r === 'string' ? r : JSON.stringify(r));

describe('schemaSupport (ADR-0001 read rule)', () => {
  const [major, minor] = SCHEMA_VERSION.split('.').map(Number) as [number, number];
  it('reads its own major up to its own minor', () => {
    expect(schemaSupport('1.0.0')).toBe('ok');
    expect(schemaSupport(SCHEMA_VERSION)).toBe('ok');
    expect(schemaSupport(`${major}.${minor}.99`)).toBe('ok');
  });
  it('a newer minor or major is newer, an earlier major older, anything else invalid', () => {
    expect(schemaSupport(`${major}.${minor + 1}.0`)).toBe('newer');
    expect(schemaSupport(`${major + 1}.0.0`)).toBe('newer');
    expect(schemaSupport('0.9.0')).toBe('older');
    for (const v of [undefined, null, 2, '2', '1.x.0', '01.0.0', '']) expect(schemaSupport(v)).toBe('invalid');
  });
});

describe('readEntry: unsupported major → update message, never parsed further, never throws (R2-01)', () => {
  it('a major-2 record (which the v1 schema would reject) is "unsupported" with the update message', () => {
    const e = readEntry('20261126T101500Z-0123abcd', JSON.stringify({ ...validComparison(), schemaVersion: '2.0.0', newField: { anything: true } }), null);
    expect(e.state).toBe('unsupported');
    if (e.state !== 'unsupported') return;
    expect(e.support).toBe('newer');
    expect(e.message).toMatch(/^Record made by a newer Crafthall Optimize \(record schema 2\.0\.0\).*Update/);
  });
  it('an older major says so', () => {
    const e = readEntry('20261126T101500Z-0123abcd', JSON.stringify({ schemaVersion: '0.3.0', kind: 'comparison' }), null);
    expect(e).toMatchObject({ state: 'unsupported', support: 'older' });
  });
  it('broken JSON, a fixture, a wrong id and a schema error are "invalid", not thrown', () => {
    expect(readEntry('x', '{', null)).toMatchObject({ state: 'invalid', message: 'not valid JSON' });
    expect(readEntry('x', JSON.stringify(validFixture()), null)).toMatchObject({ state: 'invalid', message: 'a fixture, not a comparison record' });
    expect(readEntry('20261126T101500Z-ffffffff', JSON.stringify(validComparison()), null)).toMatchObject({ state: 'invalid' });
    expect(readEntry('20261126T101500Z-0123abcd', JSON.stringify({ ...validComparison(), runs: 'x' }), null).state).toBe('invalid');
  });
  it('property: any JSON value at all gives an entry, never an exception', () => {
    fc.assert(fc.property(fc.jsonValue(), (v) => void expect(['ok', 'unsupported', 'invalid']).toContain(readEntry('20261126T101500Z-0123abcd', JSON.stringify(v), null).state)));
  });
});

describe('readStore: the local store, read only, newest first', () => {
  it('no store → exists false and no entries', () => {
    const r = readStore(memoryFs(), ROOT);
    expect(r).toMatchObject({ format: 1, store: '.crafthall/optimize', exists: false, billing: 'unset', entries: [], truncated: 0 });
  });
  it('lists only record-id file names, newest first, with the stored billing mode', () => {
    const fs = memoryFs();
    writeBilling(fs, ROOT, 'subscription');
    for (const r of seededRecords()) put(fs, r);
    put(fs, validFixture(), 'not-a-record.json');
    fs.files.set(`${storeLayout(ROOT).recordsDir}/notes.txt`, 'x');
    const r = readStore(fs, ROOT);
    expect(r.exists).toBe(true);
    expect(r.billing).toBe('subscription');
    expect(r.entries.map((e) => e.id)).toEqual(seededRecords().map((s) => s.id).sort().reverse());
    expect(r.entries.every((e) => e.state === 'ok')).toBe(true);
  });
  it('the port has no write method: readStore works on readText and list alone', () => {
    const fs = memoryFs();
    put(fs, T1_RECORD);
    const r = readStore({ readText: fs.readText, list: fs.list }, ROOT);
    expect(r.entries[0]).toMatchObject({ id: T1_RECORD.id, state: 'ok' });
  });
  it(`reads at most ${MAX_READ_RECORDS} records and counts the rest`, () => {
    const fs = memoryFs();
    for (let i = 0; i < MAX_READ_RECORDS + 3; i++) fs.files.set(`${storeLayout(ROOT).recordsDir}/20261126T${String(100000 + i).padStart(6, '0')}Z-0123abcd.json`, '{');
    const r = readStore(fs, ROOT);
    expect(r.entries).toHaveLength(MAX_READ_RECORDS);
    expect(r.truncated).toBe(3);
  });
});

/** The summary must say exactly what `crafthall-optimize report` says (same claim rules, same four labels). */
function sameAsCli(record: ComparisonRecordV1, billing: 'api' | 'subscription' | 'credits' | 'unset' | null) {
  const s = comparisonSummary(record, billing);
  const labels = recordLabels(record, billing);
  expect(s.report).toEqual(formatReport({ ...record, labels }, { billing }));
  expect(s.verdictText).toBe(recordVerdictText(record));
  expect(Object.values(COST_LABEL_NAMES)).toContain(s.savingLabel.name);
  expect(Object.values(COST_LABEL_NAMES)).toContain(s.measurementLabel.name);
  if (s.ciContainsOne) expect(s.verdictText).toMatch(/^Not enough evidence/);
  for (const re of FORBIDDEN_CLAIMS) expect(s.report.join('\n')).not.toMatch(re);
  return s;
}

describe('comparisonSummary equals the CLI report', () => {
  it('the real T1 record and the seeded records', () => {
    const t1 = sameAsCli(T1_RECORD, null);
    expect(t1.verdictText).toBe(T1_RECORD.verdict.text);
    expect(t1.countedPerArm).toEqual({ baseline: 12, changed: 12 });
    for (const r of seededRecords()) {
      expect(validateRecord(r)).toEqual([]);
      sameAsCli(r, 'unset');
    }
  });

  it('property (R2-02): every record generated from the JSON Schema reads to an entry; a readable one equals the CLI', () => {
    const billing = fc.constantFrom('api' as const, 'subscription' as const, 'credits' as const, 'unset' as const);
    fc.assert(
      fc.property(comparisonArb(), billing, (record, b) => {
        expect(validateRecord(record)).toEqual([]);
        const e = readEntry(record.id, serializeRecord(record), b);
        if (schemaSupport(record.schemaVersion) === 'newer') return void expect(e.state).toBe('unsupported');
        // Differential with the CLI: an entry is "invalid" only when `crafthall-optimize report` fails on the record too.
        let cliError: unknown = null;
        try {
          formatReport({ ...record, labels: recordLabels(record, b) }, { billing: b });
        } catch (err) {
          cliError = err;
        }
        expect(e.state).toBe(cliError ? 'invalid' : 'ok');
        if (e.state === 'invalid') expect(e.message).toMatch(/^the report cannot be built for this record/);
        if (e.state === 'ok') {
          expect(e.summary.verdictText).toBe(recordVerdictText(record));
          sameAsCli(record, b);
        }
      }),
      { numRuns: 1000 },
    );
  });
});
