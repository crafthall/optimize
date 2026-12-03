import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/libs/crafthall-consent',
  test: {
    // Per checkout: the default node_modules/.vitest-cache is shared by worktrees that link node_modules.
    fsModuleCachePath: `${import.meta.dirname}/../../.vitest-cache`,
    name: 'crafthall-consent',
    watch: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Load-calibrated default timeout (hang guard, #4 /), as in the other Crafthall projects.
    testTimeout: 120_000,
    reporters: ['default'],
  },
});
