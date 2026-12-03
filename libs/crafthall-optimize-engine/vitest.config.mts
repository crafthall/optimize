import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/libs/crafthall-optimize-engine',
  test: {
    // Per checkout: the default node_modules/.vitest-cache is shared by worktrees that link node_modules.
    fsModuleCachePath: `${import.meta.dirname}/../../.vitest-cache`,
    name: 'crafthall-optimize-engine',
    watch: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Load-sensitive: at a machine load of 300-600 (parallel agent sessions) tests that spawn git or run
    // hundreds of property cases passed the 5 s default, and pure property tests passed 30 s. One wide limit for
    // every test – it still catches a hang – never a retry, a skip or fewer cases.
    testTimeout: 120_000,
    reporters: ['default'],
  },
});
