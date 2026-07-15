import { defineConfig } from 'vitest/config'
import { playwright } from '@vitest/browser-playwright'
import { svelte } from '@sveltejs/vite-plugin-svelte'

// Browser-mode tests for the dashboard. They mount real Svelte 5 components in
// headless Chromium via Playwright and assert rendered DOM plus interaction, so
// the educative behaviors (optimistic toggles, secret-blind MCP edits, flagged
// sources) are verified the way a user sees them. The node test suite excludes
// these files; run them with `npm run test:ui`.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [svelte()],
  test: {
    include: ['src/**/*.browser.test.ts'],
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      viewport: { width: 1280, height: 1000 },
      instances: [{ browser: 'chromium' }],
    },
  },
})
