// The Optimize engine is the domain layer of the Optimize context (ADR-0001): it does no I/O of its
// own. The local store helpers (store.ts) and the store reader (reader.ts) take a StoreFs port and the repo root as
// parameters; the node:fs adapter lives in the CLI shell (apps/optimize/src/node-store.ts, node-deps.ts). This test keeps it that way:
// no source file imports a Node built-in or a network or process API.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '..', 'src');
const sources = readdirSync(SRC)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => ({ file: f, code: readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') }));

const FORBIDDEN: { what: string; re: RegExp }[] = [
  { what: 'a Node built-in import', re: /\bfrom\s+['"](node:|fs['"]|path['"]|os['"]|child_process['"]|crypto['"])/ },
  { what: 'a dynamic Node built-in import', re: /\bimport\(\s*['"]node:/ },
  { what: 'require()', re: /\brequire\(/ },
  { what: 'fetch()', re: /\bfetch\(/ },
  { what: 'process.*', re: /\bprocess\.\w/ },
];

describe('optimize engine does no I/O', () => {
  it('has source files to check', () => {
    expect(sources.map((s) => s.file)).toEqual(expect.arrayContaining(['store.ts', 'reader.ts', 'index.ts']));
  });

  it.each(FORBIDDEN)('no source file uses $what', ({ re }) => {
    expect(sources.filter((s) => re.test(s.code)).map((s) => s.file)).toEqual([]);
  });

  it('the store helpers take their file system as a port', () => {
    const store = sources.find((s) => s.file === 'store.ts')!.code;
    expect(store).toMatch(/export interface StoreFs\b/);
    expect(store).toMatch(/export function initStore\(fs: StoreFs, repoRoot: string\)/);
  });
});
