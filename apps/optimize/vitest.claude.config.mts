import { defineConfig } from 'vitest/config';

// The plugin-install check (R1-02; pattern of Crafthall's `crafthall:e2e-plugin`): needs the real
// `claude` binary, so it is outside `optimize:test`, `optimize:e2e` and `optimize:verify` (: no test there may run
export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/optimize-claude',
  test: {
    // Per checkout: the default node_modules/.vitest-cache is shared by worktrees that link node_modules.
    fsModuleCachePath: `${import.meta.dirname}/../../.vitest-cache`,
    name: 'optimize-claude',
    watch: false,
    environment: 'node',
    include: ['test/**/*.claude.test.ts'],
    testTimeout: 120_000,
    reporters: ['default'],
  },
});
