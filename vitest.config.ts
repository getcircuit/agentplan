import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    fileParallelism: false,
    watch: false,
    // Browser-mode UI tests run under their own config (features/agentplan/ui/
    // vitest.config.ts) in real Chromium; keep them out of this node run.
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.browser.test.ts'],
    // Many tests are real-subprocess integration tests (git init/commit/push/
    // clone, the agentplan CLI). Those legitimately run several seconds and tip
    // past vitest's 5s default under any disk/process contention, which is the
    // sole cause of the intermittent timeouts. One generous, uniform budget
    // removes that flakiness without per-file overrides; fast unit tests finish
    // far under it.
    testTimeout: 30000,
    hookTimeout: 30000,
  },
})
