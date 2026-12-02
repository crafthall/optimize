// Test kit of @crafthall/optimize-engine (never bundled into a shell): fast-check arbitraries derived from the record
// schema itself (recordSchemaV1, the object the committed JSON Schema file equals), so a contract test covers every
// record the schema allows, not a hand-picked shape (Crafthall Optimize r2 R2-02). Plus the real T1 record and
// seeded records for the fixture half of the contract test.
import fc, { type Arbitrary } from 'fast-check';
import { REPO_RELATIVE_PATH, SCHEMA_VERSION, recordSchemaV1 } from '../src/schema';
import type { ComparisonRecordV1 } from '../src/records';
import t1 from './fixtures/t1-record.json' with { type: 'json' };
import seeded from './fixtures/seeded-records.json' with { type: 'json' };

type Schema = Record<string, unknown>;
const DEFS = recordSchemaV1.$defs as unknown as Record<string, Schema>;
const OWN_MINOR = Number(SCHEMA_VERSION.split('.')[1]);

/** Longest array generated (the schema allows 10,000 runs; a few dozen exercise the same code). */
const MAX_GEN_ITEMS = 24;
/** Largest number for a bound the schema leaves open. */
const OPEN_MAX = 1e9;

const segment = fc.stringMatching(/^[A-Za-z0-9_][A-Za-z0-9._ -]{0,15}$/).filter((s) => s !== '.' && s !== '..');
/**
 * Repo-relative paths (REPO_RELATIVE_PATH has look-aheads fast-check cannot invert): any path of plain segments, plus
 * agent and skill files so a change that touches the agents is common. Filtered by the schema pattern itself.
 */
export const repoPathArb: Arbitrary<string> = fc
  .oneof(
    fc.array(segment, { minLength: 1, maxLength: 4 }).map((s) => s.join('/')),
    segment.map((n) => `.claude/agents/${n}.md`),
    segment.map((n) => `.claude/skills/${n}/SKILL.md`),
    segment.map((n) => `.claude/skills/${n}/references/notes.md`),
    fc.constantFrom('CLAUDE.md', '.claude/settings.json', '.mcp.json'),
  )
  .filter((p) => new RegExp(REPO_RELATIVE_PATH).test(p));

/** Schema versions: mostly ones this engine reads (1.0.x … 1.<own minor>.x), sometimes a newer minor the schema also allows. */
export const schemaVersionArb: Arbitrary<string> = fc.oneof(
  { weight: 9, arbitrary: fc.tuple(fc.integer({ min: 0, max: OWN_MINOR }), fc.integer({ min: 0, max: 12 })).map(([m, p]) => `1.${m}.${p}`) },
  { weight: 1, arbitrary: fc.tuple(fc.integer({ min: OWN_MINOR + 1, max: 99 }), fc.nat(99)).map(([m, p]) => `1.${m}.${p}`) },
);

const OVERRIDES: Record<string, () => Arbitrary<unknown>> = {
  '#/$defs/repoPath': () => repoPathArb,
  '#/$defs/schemaVersion': () => schemaVersionArb,
};

const bounds = (s: Schema, integer: boolean) => {
  const min = typeof s.minimum === 'number' ? s.minimum : typeof s.exclusiveMinimum === 'number' ? s.exclusiveMinimum : integer ? -OPEN_MAX : -OPEN_MAX;
  const max = typeof s.maximum === 'number' ? s.maximum : OPEN_MAX;
  return { min, max, minExcluded: typeof s.exclusiveMinimum === 'number' };
};

function ofType(type: string, s: Schema): Arbitrary<unknown> {
  switch (type) {
    case 'null':
      return fc.constant(null);
    case 'boolean':
      return fc.boolean();
    case 'integer': {
      const b = bounds(s, true);
      return fc.integer({ min: b.minExcluded ? Math.floor(b.min) + 1 : Math.ceil(b.min), max: Math.floor(b.max) });
    }
    case 'number': {
      const b = bounds(s, false);
      // Values a person would see plus the extremes: fast-check's double covers subnormals and the bounds themselves.
      return fc.double({ min: b.min, max: b.max, minExcluded: b.minExcluded, noNaN: true, noDefaultInfinity: true });
    }
    case 'string': {
      if (typeof s.pattern === 'string') return fc.stringMatching(new RegExp(s.pattern));
      return fc.string({ minLength: (s.minLength as number) ?? 0, maxLength: Math.min((s.maxLength as number) ?? 64, 120), unit: 'grapheme' });
    }
    case 'array': {
      const minLength = (s.minItems as number) ?? 0;
      const maxLength = Math.max(minLength, Math.min((s.maxItems as number) ?? MAX_GEN_ITEMS, MAX_GEN_ITEMS));
      return fc.array(arbitraryOf(s.items as Schema), { minLength, maxLength });
    }
    case 'object': {
      const props = (s.properties ?? {}) as Record<string, Schema>;
      const required = (s.required ?? []) as string[];
      const model = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, arbitraryOf(v)]));
      return fc.record(model, { requiredKeys: required });
    }
    default:
      throw new Error(`record-arb: unsupported type ${type}`);
  }
}

/** A fast-check arbitrary of every value `schema` allows (the keyword subset of the record schema). */
export function arbitraryOf(schema: Schema): Arbitrary<unknown> {
  if (typeof schema.$ref === 'string') {
    const ref = schema.$ref;
    if (OVERRIDES[ref]) return OVERRIDES[ref]();
    const def = DEFS[ref.replace('#/$defs/', '')];
    if (!def) throw new Error(`record-arb: unknown $ref ${ref}`);
    return arbitraryOf(def);
  }
  if ('const' in schema) return fc.constant(schema.const);
  if (Array.isArray(schema.enum)) return fc.constantFrom(...(schema.enum as unknown[]));
  if (Array.isArray(schema.oneOf)) return fc.oneof(...(schema.oneOf as Schema[]).map(arbitraryOf));
  if (Array.isArray(schema.type)) return fc.oneof(...(schema.type as string[]).map((t) => ofType(t, schema)));
  if (typeof schema.type === 'string') return ofType(schema.type, schema);
  throw new Error(`record-arb: schema without type: ${JSON.stringify(schema).slice(0, 80)}`);
}

/** Every comparison record the schema allows (generated from `$defs.comparison`). */
export const comparisonArb = (): Arbitrary<ComparisonRecordV1> => arbitraryOf(DEFS.comparison!) as Arbitrary<ComparisonRecordV1>;

/** The real T1 record (share-safe copy, also on crafthall.dev/optimize/t1-record.json; attempt 2, 2026-11-27). */
export const T1_RECORD = t1 as unknown as ComparisonRecordV1;

/**
 * Seeded records (r2 R2-02: "or seeded records"; fixtures/seeded-records.json, also read by the Crafthall E2E): one per state a
 * shell must draw – an old 1.0.0 record without labels, a not-enough-evidence result whose interval contains 1.0 (an
 * agent change), an interrupted incomplete record (a skill change), a tokens-metric record on credits billing. Each
 * passes the schema (tests/reader.test.ts).
 */
export const seededRecords = (): ComparisonRecordV1[] => structuredClone(seeded) as unknown as ComparisonRecordV1[];
