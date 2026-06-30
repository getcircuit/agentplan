import { defineConfig } from 'vitest/config'

// Browser-mode UI tests run under their own config
// (features/agentplan/ui/vitest.config.ts) in real Chromium.
const sharedExclude = [
  '**/node_modules/**',
  '**/dist/**',
  '**/*.browser.test.ts',
]

export default defineConfig({
  test: {
    watch: false,
    projects: [
      {
        // Pure unit tests: no subprocess spawning, safe to run in parallel.
        test: {
          name: 'unit',
          include: ['**/*.test.ts'],
          exclude: [...sharedExclude, '**/*.integration.test.ts'],
        },
      },
      {
        // Integration tests: spawn real subprocesses (git, /bin/sh, node cli.ts).
        // Must run serially to avoid disk/process contention.
        test: {
          name: 'integration',
          include: ['**/*.integration.test.ts'],
          exclude: sharedExclude,
          fileParallelism: false,
          // Build dist/ once for the whole integration suite (see the setup file).
          globalSetup: ['./test/build-dist.setup.ts'],
          testTimeout: 30000,
          hookTimeout: 30000,
        },
      },
    ],
  },
})
