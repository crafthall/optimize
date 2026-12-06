// Misses become checks: two property tests kept their own 30 s timeout from which overrode the
// project-wide 120 s limit set for machine load in and failed them at load average 130-270. No test in this
// project may set its own timeout below the project's limit: the limit is one wide hang guard, never a speed budget.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const limit = (text: string): number => Number(/\btestTimeout:\s*([\d_]+)/.exec(text)?.[1]?.replaceAll('_', '') ?? NaN);
/** Numeric timeouts passed as the last argument of it/test or a hook: `}, 30_000);` – each with its line number. */
export function ownTimeouts(text: string): { line: number; ms: number }[] {
  const out: { line: number; ms: number }[] = [];
  text.split('\n').forEach((l, i) => {
    const m = /^\s*\}\s*,\s*([\d_]+)\s*\)\s*;?/.exec(l);
    if (m) out.push({ line: i + 1, ms: Number(m[1]!.replaceAll('_', '')) });
  });
  return out;
}

describe('test timeouts', () => {
  it('reads a numeric timeout argument and its line', () => {
    expect(ownTimeouts("it('a', () => {\n  x();\n}, 30_000); // note\n}, cpuGuardTimeout(5));")).toEqual([{ line: 3, ms: 30_000 }]);
  });

  it('no test sets its own timeout below the project-wide limit', () => {
    const projectLimit = limit(readFileSync(join(ROOT, 'vitest.config.mts'), 'utf8'));
    expect(projectLimit).toBeGreaterThan(0);
    const dir = join(ROOT, 'tests');
    const low = readdirSync(dir)
      .filter((f) => f.endsWith('.ts'))
      .flatMap((f) => ownTimeouts(readFileSync(join(dir, f), 'utf8')).filter((t) => t.ms < projectLimit).map((t) => `tests/${f}:${t.line} ${t.ms} ms`));
    expect(low, `own timeouts below the project limit of ${projectLimit} ms`).toEqual([]);
  });
});
