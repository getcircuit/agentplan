import { defineConfig } from 'vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'

// The UI source lives here; the committed bundle the server ships ends up in
// features/agentplan/src/ui-dist. Vite's default base of '/' is correct: the
// server serves /assets/* straight from ui-dist/assets/*.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [svelte()],
  build: {
    outDir: '../src/ui-dist',
    emptyOutDir: true,
  },
})
