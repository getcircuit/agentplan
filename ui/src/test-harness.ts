// Shared browser-test harness for the dashboard. Every *.browser.test.ts file
// must mock the api module, expose the same two captors, load the global
// stylesheet, import the singleton store after the mock, and reset that store
// before each test. This module centralizes the captors, the mock factory, and
// the reset so each test file is a thin wrapper.
//
// The api mock must still be registered per file: `vi.mock('./api', ...)` is
// hoisted to the top of the file that calls it. Because the call is hoisted
// above the test file's own imports, its factory must not reference an imported
// binding by name. Each test file therefore registers the mock with a fully
// inline, self-importing factory:
//
//   vi.mock('./api', async () => (await import('./test-harness')).buildApiMock())
//
// The inner `import('./test-harness')` runs lazily when `./api` is first
// imported, well after this module has loaded, so `buildApiMock` resolves fine.
import { vi, beforeEach } from 'vitest'
import { seedState } from './test-fixtures'
import type { ConfigOp } from './types'

// One in-flight mutation captor, shared across tests. Each test inspects the
// last op it received. `applyConfigOp` resolves with the current seed so the
// store re-renders from authoritative state, mirroring the real server.
export const applyConfigOp = vi.fn<(op: ConfigOp) => Promise<unknown>>()
// Captor for the no-body regenerate resync, mirroring applyConfigOp so tests can
// assert the Regenerate action fired and stub its returned state.
export const regenerate = vi.fn<() => Promise<unknown>>()
// Captor for the native folder/file picker so Browse tests can stub the chosen path.
export const pickPath = vi.fn<(kind: 'folder' | 'file') => Promise<string | null>>()

// The mock surface for `./api`, wired to the shared captors. Each test file
// registers it via the inline self-importing factory described above.
export function buildApiMock() {
  return {
    applyConfigOp: (op: ConfigOp) => applyConfigOp(op),
    regenerate: () => regenerate(),
    fetchState: vi.fn(),
    pickPath: (kind: 'folder' | 'file') => pickPath(kind),
    ApiError: class extends Error {},
  }
}

// The store is a singleton; importing it through this helper gives every test the
// same instance the components read from. It is imported after the mock so the
// store wires to the stubbed api module. Call once at module scope in each file.
export async function importStore() {
  const { store } = await import('./store.svelte')

  return store
}

// Register the standard per-test reset against the singleton store. Resets the
// captors and every piece of store state the tests touch, so order never matters.
export function setupStore(store: Awaited<ReturnType<typeof importStore>>) {
  beforeEach(() => {
    applyConfigOp.mockReset()
    regenerate.mockReset()
    pickPath.mockReset()
    pickPath.mockResolvedValue(null)
    // Default: resolve immediately with the current authoritative state so the
    // optimistic map clears and the UI reconciles. Individual tests override.
    applyConfigOp.mockImplementation(async () => ({
      state: store.state ?? seedState(),
      warnings: [],
    }))
    regenerate.mockImplementation(async () => ({
      state: store.state ?? seedState(),
      warnings: [],
    }))
    // Reset every piece of store state tests touch, so order never matters.
    store.state = seedState()
    store.section = 'skills'
    store.busy = false
    store.error = null
    store.notices = []
    store.expandedRows = new Set()
    store.collapsedGroups = new Set()
    store.selected = {}
    store.optimistic = new Map()
    store.skillFilter = ''
  })
}
